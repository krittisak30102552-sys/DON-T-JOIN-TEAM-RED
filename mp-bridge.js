/* Online co-op bridge — injected into the game iframe by App.tsx.
 *
 * The game exposes two hooks we can build on without touching its code:
 *   window.__cam  -> the active THREE.PerspectiveCamera (its .parent is the scene)
 *   window.__CS   -> the character studio: { Rig, makeHero, makeNpc, ... }
 *
 * This script wraps Rig.prototype.update to observe every rig the game animates,
 * works out which one is the local player (the one that tracks the camera),
 * broadcasts that transform + animation state to the parent window, and renders
 * remote players as real game characters inside the same scene.
 *
 * It also doubles as the lobby: while the game sits in its menus, remote players
 * are parked next to the local player's character instead of being driven by
 * network positions, and the parent can ask us to click menu buttons so the whole
 * room can start a run together.
 *
 * Everything is defensive: if a hook is missing or throws, the game keeps playing
 * exactly as it did before. */
(function () {
  "use strict";

  var SEND_HZ = 20; /* self-state updates per second */
  var POS_SMOOTH = 14; /* remote position smoothing (per second) */
  var YAW_SMOOTH = 12; /* remote facing smoothing (per second) */
  var MAX_REMOTE = 8;
  var TAG_RISE = 2.05; /* metres above a rig's origin for its name tag */
  var STALE_MS = 12000; /* drop remotes that stopped sending */
  var SNAP_METRES = 6; /* beyond this gap a correction is a teleport, not a move */
  var SCREEN_MS = 200; /* how often to re-check which menu screen is up */
  var LOBBY_GAP = 1.5; /* metres between parked avatars in the lobby */

  var enabled = false;
  var wrapped = false;
  var CS = null;
  var cam = null;
  var scene = null;
  var overlay = null;
  var styleEl = null;

  var samples = []; /* { rig, dt, st } collected during the current game frame */
  var scores = new Map(); /* rig -> smoothed camera distance */
  var selfRig = null;
  var remotes = new Map(); /* id -> record */
  var lastSend = 0;
  var lastCharSig = "";
  var lastPrune = 0;
  var lastScreenCheck = 0;
  var screen = "unknown";
  var clock = 0;
  var prevNow = 0;

  /* idle pose for avatars parked in the lobby — mirrors the game's own
   * rigState defaults so nothing twitches or holds a gun in the menu */
  var IDLE = {
    speed: 0,
    grounded: true,
    aim: 0,
    pitch: 0,
    twoHand: false,
    crouch: false,
    attack: -1,
    melee: false,
    hurt: 0,
    dead: -1,
    t: 0,
    holdGun: false,
    reload: -1,
    interact: -1,
    talk: 0,
    pose: null
  };

  /* ------------------------------------------------------------------ utils */

  function post(msg) {
    try {
      parent.postMessage(msg, "*");
    } catch (e) {}
  }

  function num(v, d) {
    var n = typeof v === "number" ? v : d === undefined ? 0 : d;
    return isFinite(n) ? Math.round(n * 1000) / 1000 : d === undefined ? 0 : d;
  }

  function clampAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function norm(s) {
    return String(s == null ? "" : s)
      .replace(/\s+/g, " ")
      .trim()
      .toUpperCase();
  }

  /* ------------------------------------------------------------- game hooks */

  function refreshHooks() {
    try {
      if (window.__CS) CS = window.__CS;
      if (window.__cam) cam = window.__cam;
      if (cam && cam.parent) scene = cam.parent;
    } catch (e) {}
    wrapRig();
    return !!(CS && cam && scene);
  }

  function wrapRig() {
    if (wrapped || !CS || !CS.Rig || !CS.Rig.prototype) return;
    var proto = CS.Rig.prototype;
    if (typeof proto.update !== "function") return;
    var orig = proto.update;
    proto.update = function (dt, st) {
      try {
        var ud = this.root && this.root.userData;
        /* skip menu previews and our own remote avatars (we animate those
         * ourselves through this very wrapper, so they must never be mistaken
         * for the local player) */
        if (enabled && this.root && ud && !ud.preview && !ud.__mpRemote) {
          samples.push({ rig: this, dt: dt, st: st });
          if (samples.length > 64) samples.shift();
        }
      } catch (e) {}
      return orig.call(this, dt, st);
    };
    wrapped = true;
  }

  /* Which rig is the local player? In third person the camera always sits a few
   * metres from the player body, so the rig with the smallest smoothed distance
   * to the camera is the player. Menu previews and remote avatars are excluded. */
  function pickSelf() {
    var best = null;
    var bestScore = Infinity;
    for (var i = 0; i < samples.length; i++) {
      var s = samples[i];
      var root = s.rig && s.rig.root;
      if (!root || !root.parent || !root.position) continue;
      var d;
      try {
        d = root.position.distanceTo(cam.position);
      } catch (e) {
        continue;
      }
      if (!isFinite(d)) continue;
      var prev = scores.has(s.rig) ? scores.get(s.rig) : d;
      var next = prev + (d - prev) * 0.18;
      scores.set(s.rig, next);
      if (next < bestScore) {
        bestScore = next;
        best = s;
      }
    }
    samples.length = 0;
    if (scores.size > 96) scores.clear();
    return best;
  }

  /* ------------------------------------------------------- menu / screen map */

  function detectScreen() {
    try {
      if (document.querySelector(".cs-root")) return "char";
      if (document.querySelector(".mm-list")) return "main";
      var ca = document.querySelector(".ca-root");
      if (ca) {
        var t = ca.querySelector(".ca-title");
        var label = norm(t && t.textContent);
        if (label.indexOf("SELECT MODE") >= 0 || label.indexOf("เลือกโหมด") >= 0) return "mode";
        return "panel";
      }
      return "playing";
    } catch (e) {
      return "playing";
    }
  }

  function isLobby() {
    return screen === "main" || screen === "mode" || screen === "char" || screen === "panel";
  }

  function checkScreen(now) {
    if (now - lastScreenCheck < SCREEN_MS) return;
    lastScreenCheck = now;
    var next = detectScreen();
    if (next !== screen) {
      screen = next;
      post({ t: "mp-screen", screen: screen });
    }
  }

  /* Click a menu button by its visible label. Labels are matched against both
   * the English source text and whatever the runtime translator turned it into,
   * and the most specific match wins (a mode card, not the grid holding all
   * three). React 19 listens at the root, so a bubbling native click works. */
  function clickByLabels(labels) {
    var wanted = [];
    for (var i = 0; i < labels.length; i++) {
      var n = norm(labels[i]);
      if (n) wanted.push(n);
    }
    if (!wanted.length) return null;

    var nodes;
    try {
      nodes = document.querySelectorAll("button, [role='button']");
    } catch (e) {
      return null;
    }

    var best = null;
    var bestLen = Infinity;
    for (var k = 0; k < nodes.length; k++) {
      var el = nodes[k];
      try {
        if (!el.getClientRects().length) continue; /* not rendered / hidden */
        if (el.disabled) continue;
      } catch (e) {
        continue;
      }
      var text = norm(el.textContent);
      if (!text || text.length > 400) continue;
      for (var w = 0; w < wanted.length; w++) {
        if (text.indexOf(wanted[w]) >= 0) {
          if (text.length < bestLen) {
            bestLen = text.length;
            best = el;
          }
          break;
        }
      }
    }
    if (!best) return null;
    try {
      best.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      return best;
    } catch (e) {
      return null;
    }
  }

  /* --------------------------------------------------------- self broadcast */

  function sendSelf(now, self) {
    if (!self || !self.rig || !self.rig.root) return;
    if (now - lastSend < 1000 / SEND_HZ) return;
    lastSend = now;

    var root = self.rig.root;
    var st = self.st || {};
    var charId = "dell";
    var color = 0;
    var weapon = null;
    try {
      if (self.rig.kind) charId = String(self.rig.kind);
    } catch (e) {}
    try {
      if (self.rig.matMain && self.rig.matMain.color) color = self.rig.matMain.color.getHex();
    } catch (e) {}
    try {
      if (self.rig.curWeapon) weapon = String(self.rig.curWeapon);
    } catch (e) {}

    var msg = {
      t: "mp-self",
      p: [num(root.position.x), num(root.position.y), num(root.position.z)],
      ry: num(root.rotation.y),
      s: {
        speed: num(st.speed),
        grounded: !!st.grounded,
        aim: num(st.aim),
        pitch: num(st.pitch),
        crouch: !!st.crouch,
        twoHand: !!st.twoHand,
        melee: !!st.melee,
        holdGun: st.holdGun !== false,
        attack: num(st.attack, -1),
        hurt: num(st.hurt),
        dead: num(st.dead, -1),
        reload: num(st.reload, -1),
        interact: num(st.interact, -1),
        talk: num(st.talk),
        pose: typeof st.pose === "string" ? st.pose : null
      }
    };

    var sig = charId + "|" + color + "|" + weapon;
    if (sig !== lastCharSig) {
      lastCharSig = sig;
      msg.char = { id: charId, color: color, weapon: weapon };
    }
    post(msg);
  }

  /* --------------------------------------------------------- remote players */

  function ensureStyle() {
    if (styleEl || !document.head) return;
    styleEl = document.createElement("style");
    styleEl.textContent =
      ".mp-overlay{position:fixed;inset:0;pointer-events:none;z-index:900000;overflow:hidden}" +
      ".mp-tag{position:absolute;transform:translate(-50%,-100%);white-space:nowrap;" +
      "font:600 12px/1.25 'Kanit','Noto Sans Thai',sans-serif;color:#fff;" +
      "text-shadow:0 1px 3px #000,0 0 8px rgba(0,0,0,.9);padding:1px 7px;" +
      "background:rgba(10,6,6,.55);border:1px solid rgba(190,40,40,.55);border-radius:3px;" +
      "letter-spacing:.02em;transition:opacity .2s;text-align:center}" +
      ".mp-tag i{display:inline-block;width:6px;height:6px;border-radius:50%;" +
      "background:#e23b3b;margin-right:5px;vertical-align:1px;box-shadow:0 0 6px #e23b3b}" +
      ".mp-tag em{display:block;font:400 10px/1.3 'Kanit',sans-serif;font-style:normal;" +
      "color:#ffd7a8;opacity:.9}";
    document.head.appendChild(styleEl);
  }

  function ensureOverlay() {
    if (overlay || !document.body) return;
    ensureStyle();
    overlay = document.createElement("div");
    overlay.className = "mp-overlay";
    overlay.setAttribute("data-i18n-skip", "");
    document.body.appendChild(overlay);
  }

  function makeTag(name) {
    ensureOverlay();
    var el = document.createElement("div");
    el.className = "mp-tag";
    el.setAttribute("data-i18n-skip", "");
    var dot = document.createElement("i");
    var span = document.createElement("span");
    span.textContent = name || "ผู้เล่น";
    var sub = document.createElement("em");
    el.appendChild(dot);
    el.appendChild(span);
    el.appendChild(sub);
    el.style.display = "none";
    if (overlay) overlay.appendChild(el);
    return el;
  }

  function setName(rec, name) {
    rec.name = name || "ผู้เล่น";
    if (rec.tag && rec.tag.children[1]) rec.tag.children[1].textContent = rec.name;
  }

  function setSub(rec, sub) {
    rec.sub = sub || "";
    if (rec.tag && rec.tag.children[2]) {
      rec.tag.children[2].textContent = rec.sub;
      rec.tag.children[2].style.display = rec.sub ? "block" : "none";
    }
  }

  function applyChar(rec, ch) {
    if (!ch || !rec.rig) return;
    rec.char = ch;
    try {
      if (ch.weapon) rec.rig.setWeapon(ch.weapon);
    } catch (e) {}
  }

  function buildRig(ch) {
    var id = (ch && ch.id) || "dell";
    var color = ch && typeof ch.color === "number" && ch.color ? ch.color : 12073019;
    try {
      return CS.makeHero(id, {}, color);
    } catch (e) {
      try {
        return CS.makeHero("dell", {}, color);
      } catch (e2) {
        return null;
      }
    }
  }

  function addRemote(id, info) {
    if (remotes.has(id)) return remotes.get(id);
    if (!CS || remotes.size >= MAX_REMOTE) return null;
    var rig = buildRig(info && info.char);
    if (!rig || !rig.root) return null;
    try {
      rig.root.userData.__mpRemote = true;
    } catch (e) {}
    try {
      rig.root.traverse(function (o) {
        o.castShadow = true;
      });
    } catch (e) {}
    var rec = {
      id: id,
      rig: rig,
      name: (info && info.name) || "ผู้เล่น",
      sub: (info && info.sub) || "",
      char: (info && info.char) || null,
      tx: null,
      tRy: 0,
      st: null,
      glide: 0,
      tag: makeTag((info && info.name) || "ผู้เล่น"),
      seen: performance.now()
    };
    setSub(rec, rec.sub);
    try {
      if (rec.char && rec.char.weapon) rig.setWeapon(rec.char.weapon);
    } catch (e) {}
    if (scene && rig.root.parent !== scene) {
      try {
        scene.add(rig.root);
      } catch (e) {}
    }
    remotes.set(id, rec);
    return rec;
  }

  function removeRemote(id) {
    var rec = remotes.get(id);
    if (!rec) return;
    remotes.delete(id);
    try {
      if (rec.rig && rec.rig.root && rec.rig.root.parent) rec.rig.root.parent.remove(rec.rig.root);
    } catch (e) {}
    try {
      if (rec.rig && rec.rig.dispose) rec.rig.dispose();
    } catch (e) {}
    try {
      if (rec.tag && rec.tag.parentNode) rec.tag.parentNode.removeChild(rec.tag);
    } catch (e) {}
  }

  function clearRemotes() {
    Array.from(remotes.keys()).forEach(removeRemote);
  }

  /* Park the avatars beside the local player while everyone is still in the
   * menus, so the main menu doubles as a 3D lobby. */
  function lobbyPlace(rec, index) {
    if (!selfRig || !selfRig.root || !cam) return false;
    var sp = selfRig.root.position;
    var rx = 1;
    var rz = 0;
    try {
      var e = cam.matrixWorld.elements; /* column-major: first column = right */
      rx = e[0];
      rz = e[2];
    } catch (err) {}
    var len = Math.sqrt(rx * rx + rz * rz) || 1;
    rx /= len;
    rz /= len;

    var side = index % 2 === 0 ? -1 : 1;
    var slot = Math.floor(index / 2) + 1;
    var dist = LOBBY_GAP * slot;

    var p = rec.rig.root.position;
    p.x = sp.x + rx * dist * side;
    p.z = sp.z + rz * dist * side;
    p.y = sp.y;
    try {
      rec.rig.root.rotation.y = Math.atan2(cam.position.x - p.x, cam.position.z - p.z);
    } catch (err) {}
    return true;
  }

  function orderedIds() {
    return Array.from(remotes.keys()).sort();
  }

  function updateRemotes(dt, now) {
    if (!scene || !cam) return;
    var kp = 1 - Math.exp(-POS_SMOOTH * dt);
    var kr = 1 - Math.exp(-YAW_SMOOTH * dt);
    var w = window.innerWidth;
    var h = window.innerHeight;
    var lobby = isLobby();
    var ids = lobby ? orderedIds() : null;

    remotes.forEach(function (rec) {
      var rig = rec.rig;
      if (!rig || !rig.root) return;

      /* the game can rebuild its world (menu -> mission); keep our rig attached */
      if (rig.root.parent !== scene) {
        try {
          scene.add(rig.root);
        } catch (e) {}
      }

      var st;
      if (lobby) {
        var idx = ids ? ids.indexOf(rec.id) : 0;
        if (idx < 0) idx = 0;
        lobbyPlace(rec, idx);
        st = {};
        for (var q in IDLE) st[q] = IDLE[q];
        rec.glide = 0;
      } else if (rec.tx) {
        var p = rig.root.position;
        var ox = p.x, oy = p.y, oz = p.z;
        var dx = rec.tx[0] - ox, dy = rec.tx[1] - oy, dz = rec.tx[2] - oz;
        var gap = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (gap > SNAP_METRES) {
          /* a big correction means a teleport or a re-sync, not a run: snap
           * instead of sprinting across the map */
          p.set(rec.tx[0], rec.tx[1], rec.tx[2]);
          rec.glide = 0;
        } else {
          p.x += dx * kp;
          p.y += dy * kp;
          p.z += dz * kp;
          var moved = Math.sqrt((p.x - ox) * (p.x - ox) + (p.y - oy) * (p.y - oy) + (p.z - oz) * (p.z - oz));
          rec.glide = dt > 0 ? Math.min(9, moved / dt) : 0;
        }
        rig.root.rotation.y += clampAngle(rec.tRy - rig.root.rotation.y) * kr;
        st = {};
        if (rec.st) for (var k in rec.st) st[k] = rec.st[k];
        /* Packets arrive unevenly, so the reported speed and the speed the
         * avatar is actually gliding at disagree — that mismatch is what makes
         * remote characters look like they are moonwalking. Drive the gait from
         * the measured movement instead. */
        if (typeof rec.glide === "number") st.speed = Math.round(rec.glide * 100) / 100;
      } else {
        st = {};
        if (rec.st) for (var k2 in rec.st) st[k2] = rec.st[k2];
      }

      st.t = clock;
      try {
        rig.update(dt, st);
      } catch (e) {}
      /* Only show co-op avatars once the local player is really there — during a
       * loading screen no playable rig is animated and the scene is not ours. */
      var show = !!selfRig;
      try {
        rig.root.visible = show;
      } catch (e) {}

      /* name tag */
      var el = rec.tag;
      if (!el) return;
      if (!show || (lobby ? false : !rec.tx)) {
        el.style.display = "none";
        return;
      }
      var v;
      try {
        v = rig.root.position.clone();
        v.y += TAG_RISE;
        v.project(cam);
      } catch (e) {
        el.style.display = "none";
        return;
      }
      if (!isFinite(v.x) || !isFinite(v.y) || v.z > 1 || v.z < -1) {
        el.style.display = "none";
        return;
      }
      var dist = 0;
      try {
        dist = rig.root.position.distanceTo(cam.position);
      } catch (e) {}
      el.style.display = "block";
      el.style.left = (v.x * 0.5 + 0.5) * w + "px";
      el.style.top = (-v.y * 0.5 + 0.5) * h + "px";
      el.style.opacity = dist > 70 ? "0" : dist > 45 ? "0.5" : "0.95";
    });

    if (now - lastPrune > 3000) {
      lastPrune = now;
      remotes.forEach(function (rec, id) {
        if (now - rec.seen > STALE_MS) removeRemote(id);
      });
    }
  }

  /* -------------------------------------------------------------- main loop */

  function frame(nowMs) {
    try {
      var dt = prevNow ? Math.min(0.1, (nowMs - prevNow) / 1000) : 0.016;
      prevNow = nowMs;
      clock += dt;

      if (enabled) {
        if (!cam || !scene || !CS) refreshHooks();
        if (CS && cam && scene) {
          var self = pickSelf();
          selfRig = self ? self.rig : null;
          if (self) sendSelf(nowMs, self);
          checkScreen(nowMs);
          updateRemotes(dt, nowMs);
        }
      }
    } catch (e) {
      post({ t: "mp-error", msg: String((e && e.message) || e) });
    }
    requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------- messaging */

  window.addEventListener("message", function (ev) {
    var d = ev && ev.data;
    if (!d || typeof d !== "object" || typeof d.t !== "string") return;
    if (d.t.indexOf("mp-") !== 0) return;

    try {
      switch (d.t) {
        case "mp-init":
          enabled = true;
          refreshHooks();
          screen = detectScreen();
          post({ t: "mp-ready", hooks: !!(CS && cam && scene), screen: screen });
          break;
        case "mp-disable":
          enabled = false;
          clearRemotes();
          scores.clear();
          lastCharSig = "";
          break;
        case "mp-peer":
          if (CS) addRemote(d.id, { name: d.name, char: d.char, sub: d.sub });
          break;
        case "mp-name":
          var rn = remotes.get(d.id);
          if (rn) setName(rn, d.name);
          break;
        case "mp-sub":
          var rs = remotes.get(d.id);
          if (rs) setSub(rs, d.sub);
          break;
        case "mp-char":
          var rc = remotes.get(d.id);
          if (rc) {
            if (d.name) setName(rc, d.name);
            if (d.sub !== undefined) setSub(rc, d.sub);
            applyChar(rc, d.char);
          } else if (CS) {
            var made = addRemote(d.id, { name: d.name, char: d.char, sub: d.sub });
            if (made) applyChar(made, d.char);
          }
          break;
        case "mp-state":
          var rec = remotes.get(d.id);
          if (!rec && CS) rec = addRemote(d.id, { name: d.name, char: d.char });
          if (rec) {
            if (Array.isArray(d.p) && d.p.length === 3) {
              if (!rec.tx) {
                try {
                  rec.rig.root.position.set(d.p[0], d.p[1], d.p[2]);
                  rec.rig.root.rotation.y = num(d.ry);
                } catch (e) {}
              }
              rec.tx = [num(d.p[0]), num(d.p[1]), num(d.p[2])];
              rec.tRy = num(d.ry);
            }
            if (d.s) rec.st = d.s;
            if (d.char) applyChar(rec, d.char);
            rec.seen = performance.now();
          }
          break;
        case "mp-click":
          var hit = clickByLabels(d.labels || []);
          post({
            t: "mp-click-result",
            req: d.req || null,
            ok: !!hit,
            screen: detectScreen()
          });
          break;
        case "mp-screen":
          post({ t: "mp-screen", screen: detectScreen() });
          break;
        case "mp-leave":
          removeRemote(d.id);
          break;
      }
    } catch (e) {
      post({ t: "mp-error", msg: String((e && e.message) || e) });
    }
  });

  /* ------------------------------------------------------------------- boot */

  function boot() {
    refreshHooks();
    requestAnimationFrame(frame);
    post({ t: "mp-bridge-loaded" });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
