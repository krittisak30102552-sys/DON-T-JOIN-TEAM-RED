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
  var coOp = false; /* inside a room: never let the world freeze on its own */
  var CS = null;
  var cam = null;
  var scene = null;
  var overlay = null;
  var styleEl = null;
  var previewRec = null; /* your own avatar, standing in the lobby */
  var alliesArr = null; /* the game's own AI squad, captured so co-op can hide it */
  var pushWatch = false;
  var pushOrig = null;
  var fxPool = []; /* muzzle flashes / tracers for friends' shots */
  var fxCtors = null;
  var gameRef = null; /* the live game instance, caught through the squad list */
  var gameHooked = false;
  var hostTime = null; /* the room timeline exactly as the host's game reports it */
  var hostTimeAt = 0;
  var lastTimePost = 0;
  var spotCtorCache = null;
  var mpSeq = 0; /* spawn order of this run — the same on every machine */
  var lastAlive = new Map(); /* seq -> was alive last frame (death sharing) */
  var enSnaps = new Map(); /* seq -> host's transform of that monster */
  var enListAt = 0;
  var enLastPost = 0;
  var prevPlaying = false;
  var voteBtn = null; /* the room's "skip ahead together" button */
  var myVote = 0;
  var voteId = -1;
  var voteMap = new Map(); /* peer -> {vid, v} */
  var peerCount = 0;
  var lastTidy = 0;
  var shotBudget = 4; /* tracers posted per frame, so a shotgun never floods */
  var seqSnap = new Map(); /* seq -> [kind, last position] for kill matching */
  var skipGrace = 0; /* let the game's own wave-end flow finish after a skip */
  var lastNpcPost = 0;
  var lastMountPost = 0;
  var lastLabel = 0;
  var slotLabels = [];
  var cfg = { tags: true, slots: true, tidy: true, move: false, qual: null, pos: {}, fx: true, big: false };
  try {
    var rawCfg = window.localStorage && window.localStorage.getItem("djtr_cfg_v1");
    if (rawCfg) {
      var parsedCfg = JSON.parse(rawCfg);
      if (parsedCfg && typeof parsedCfg === "object") {
        cfg = Object.assign(cfg, parsedCfg);
        if (!cfg.pos || typeof cfg.pos !== "object") cfg.pos = {};
      }
    }
  } catch (e) {}
  var gearEl = null;
  var setPanel = null;
  var setRows = {};
  var moveDrag = null;
  var moveSwallow = 0;
  var lastPosApply = 0;
  var pauseBtn = null; /* our row inside the game's pause menu */
  var lastPauseDress = 0;
  var layoutEditor = null; /* the game's EDIT BUTTON LAYOUT overlay, while open */
  var lastAbilCd = -1;
  var lastFirePost = 0;
  var foreignGlows = new Map(); /* key -> flickering fire glow mesh */
  var kitMats = null; /* one material per colour, shared by every rig */
  var sparkAt = new Map(); /* seq -> last hit-spark time */
  var clockNode = null; /* the game's own "wave in mm:ss" banner text */
  var clockDiv = null; /* our host-authoritative replacement for it */
  var clockIsHost = false;
  var clockLeft = -1; /* seconds left, as the host sees them */
  var clockLeftAt = 0;
  var lastClockTick = 0;
  var clockClean = true;
  var menuUiHidden = false;
  var menuUiWant = false; /* what the parent asked for, even before it was possible */
  var menuUiEl = null; /* the menu chrome we hid, so we can bring it back */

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
      /* no menu chrome: either a run is under way, or the game is still loading
       * (while loading, no rig of ours is being animated yet) */
      return selfRig ? "playing" : "loading";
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
      var wasLobby = isLobby();
      screen = next;
      /* the run started: put the game's own menus back and let it drive input */
      if (wasLobby && !isLobby()) menuUiWant = false;
      post({ t: "mp-screen", screen: screen, camOk: camOk() });
    }
    /* the parent may have asked for the chrome to be hidden before the menus
     * existed (joining a room during the loading screen) — keep trying */
    if (menuUiWant !== menuUiHidden) setMenuUi(menuUiWant);
  }

  function gameCanvas() {
    try {
      return document.querySelector("canvas");
    } catch (e) {
      return null;
    }
  }

  /* Hide the game's own menu chrome so the parent can draw a lobby on top of the
   * live 3D scene (your character and your friends are standing right there).
   * The canvas branch is never touched, and everything is restored as soon as a
   * run starts. */
  function menuChrome() {
    try {
      var mm = document.querySelector(".mm-list");
      if (mm && mm.parentNode && mm.parentNode.nodeType === 1) return mm.parentNode;
    } catch (e) {}
    return null;
  }

  function setMenuUi(hide) {
    /* always re-find the chrome when hiding (React may have rebuilt it), but
     * restore the exact element we hid, even after the menus are gone */
    var el = hide ? menuChrome() : menuUiEl || menuChrome();
    if (!el) {
      menuUiHidden = false;
      menuUiEl = null;
      return false;
    }
    try {
      var canvas = gameCanvas();
      if (canvas && el.contains(canvas)) return false; /* never hide the 3D view */
      el.style.visibility = hide ? "hidden" : "";
      menuUiHidden = !!hide;
      menuUiWant = !!hide;
      menuUiEl = hide ? el : null;
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ------------------------------------------------- keeping time running */

  /* Losing the pointer lock makes the game pause the whole world. In co-op that
   * means: press L or click the co-op panel and your night freezes while your
   * friends keep fighting. While a room is open we swallow that one event, so
   * time, monsters and the base keep running — and we take care of the two side
   * effects ourselves (the game still believes the mouse is locked, so we block
   * stray look-deltas and re-lock on the next click instead of firing a shot).
   * A deliberate pause (Esc) or any menu/panel still works: those clicks land on
   * the overlay, not on the canvas. */
  function onLockChange(ev) {
    if (!enabled || !coOp || screen !== "playing") return;
    if (document.pointerLockElement) return; /* regaining the lock: pass it on */
    try {
      ev.stopPropagation();
    } catch (e) {}
  }

  function onLookMove(ev) {
    if (!enabled || !coOp || screen !== "playing") return;
    if (document.pointerLockElement) return;
    try {
      ev.stopPropagation();
    } catch (e) {}
  }

  function onRelockDown(ev) {
    if (!enabled || !coOp || screen !== "playing") return;
    if (document.pointerLockElement) return;
    var canvas = gameCanvas();
    if (!canvas || ev.target !== canvas) return; /* a menu/panel is on top */
    try {
      ev.stopPropagation();
      ev.preventDefault();
    } catch (e) {}
    try {
      if (canvas.requestPointerLock) canvas.requestPointerLock();
    } catch (e) {}
  }

  /* ------------------------------------------------ the game's own AI squad */

  /* The single-player game fills your squad with AI members that wear exactly
   * the same bodies as playable characters. In co-op those read as duplicate
   * players/NPCs (every peer sees their own private copy), so while a room is
   * open we park them: invisible, silent, not shooting, not walking. The engine
   * instance is unreachable, but the squad list is a plain array the engine
   * pushes into — a short-lived Array.prototype.push watch hands it to us. */
  function installPushWatch() {
    if (pushWatch || alliesArr) return;
    pushWatch = true;
    var orig = (pushOrig = Array.prototype.push);
    Array.prototype.push = function (a) {
      try {
        if (!alliesArr && arguments.length === 1 && a && a.actor && a.home && a.charId && a.speakT !== undefined) {
          alliesArr = this;
        }
      } catch (e) {}
      var r = orig.apply(this, arguments);
      if (alliesArr) {
        Array.prototype.push = orig; /* job done: give the hot path back */
        pushWatch = false;
      }
      return r;
    };
  }

  function stopPushWatch() {
    if (pushWatch && pushOrig) Array.prototype.push = pushOrig;
    pushWatch = false;
    pushOrig = null;
  }

  function releaseAllies() {
    if (!alliesArr) return;
    try {
      for (var i = 0; i < alliesArr.length; i++) {
        var a = alliesArr[i];
        if (a && a.actor && a.actor.root) a.actor.root.visible = true;
      }
    } catch (e) {}
  }

  function parkAllies() {
    if (!alliesArr) return;
    if (clockIsHost) {
      /* the host's squad IS the room's NPCs: let them live, and stream them */
      releaseAllies();
      for (var d = 0; d < alliesArr.length; d++) {
        if (alliesArr[d] && alliesArr[d].actor) dressKit(alliesArr[d].actor);
      }
      return;
    }
    try {
      for (var i = 0; i < alliesArr.length; i++) {
        var a = alliesArr[i];
        if (!a || a.removed) continue;
        if (a.actor && a.actor.root) a.actor.root.visible = false;
        a.fireCd = 1e9; /* no shooting … */
        a.speakT = 1e9; /* … no radio chatter … */
        a.revealT = 1e9; /* … no impostor reveal … */
        a.goal = null;
        a.wait = 5; /* … and no wandering */
      }
    } catch (e) {}
  }

  /* ---------------------------------------------------- friends' gunshots */

  /* Remote players' shots are invisible by default: we get their animation
   * state but no tracers or muzzle flash. Draw a short flash + tracer from
   * their muzzle along their facing so a firefight reads as a firefight. */
  function ensureFxCtors() {
    if (fxCtors || !scene) return fxCtors;
    var meshCtor = null;
    var mat = null;
    try {
      scene.traverse(function (o) {
        if (meshCtor) return;
        if (o.isMesh && o.constructor && o.material && o.material.clone) {
          meshCtor = o.constructor;
          mat = o.material;
        }
      });
    } catch (e) {}
    if (!meshCtor || !mat || !CS || !CS.Mesher || !CS.box || !CS.bake) return null;
    fxCtors = { meshCtor: meshCtor, protoMat: mat };
    return fxCtors;
  }

  function fxMaterial(color) {
    var c = ensureFxCtors();
    if (!c) return null;
    try {
      var m = c.protoMat.clone();
      if (m.color && m.color.setHex) m.color.setHex(color);
      if (m.emissive && m.emissive.setHex) m.emissive.setHex(color);
      m.transparent = true;
      m.opacity = 0.9;
      if ("depthWrite" in m) m.depthWrite = false;
      return m;
    } catch (e) {
      return null;
    }
  }

  function fxBox(w, h, d, color) {
    var c = ensureFxCtors();
    if (!c) return null;
    try {
      var mesher = new CS.Mesher();
      CS.box(mesher, w, h, d, { bevel: 0 });
      var geo = CS.bake(mesher);
      return new c.meshCtor(geo, fxMaterial(color));
    } catch (e) {
      return null;
    }
  }

  function spawnShotAB(ax, ay, az, bx, by, bz) {
    if (!scene || fxPool.length > 24) return;
    var dx = bx - ax;
    var dy = by - ay;
    var dz = bz - az;
    var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!(len > 0.5) || !isFinite(len)) return;
    dx /= len;
    dy /= len;
    dz /= len;
    var mx = ax;
    var my = ay;
    var mz = az;
    var yaw = Math.atan2(dx, dz);

    var flash = fxBox(0.09, 0.09, 0.09, 0xffc46b);
    if (flash) {
      try {
        flash.position.set(mx + dx * 0.25, my + dy * 0.25, mz + dz * 0.25);
        scene.add(flash);
        fxPool.push({ mesh: flash, born: clock, life: 0.07 });
      } catch (e) {}
    }
    var tr = fxBox(0.016, 0.016, len, 0xffe9a8);
    if (tr) {
      try {
        tr.position.set(mx + dx * len * 0.5, my + dy * len * 0.5, mz + dz * len * 0.5);
        tr.rotation.y = yaw;
        tr.rotation.x = Math.asin(dy);
        scene.add(tr);
        fxPool.push({ mesh: tr, born: clock, life: 0.09 });
      } catch (e) {}
    }
  }

  function updateFx() {
    if (!fxPool.length) return;
    for (var i = fxPool.length - 1; i >= 0; i--) {
      var f = fxPool[i];
      var age = clock - f.born;
      if (age > f.life) {
        try {
          if (f.mesh.parent) f.mesh.parent.remove(f.mesh);
          if (f.mesh.geometry && f.mesh.geometry.dispose) f.mesh.geometry.dispose();
          if (f.mesh.material && f.mesh.material.dispose) f.mesh.material.dispose();
        } catch (e) {}
        fxPool.splice(i, 1);
      } else if (f.mesh.material) {
        try {
          f.mesh.material.opacity = 0.9 * (1 - age / f.life);
          if (f.kind === "disc") {
            var sc = 1 + (age / f.life) * 5;
            f.mesh.scale.set(sc, 1, sc);
          }
        } catch (e) {}
      }
    }
  }

  function clearFx() {
    for (var i = 0; i < fxPool.length; i++) {
      try {
        if (fxPool[i].mesh.parent) fxPool[i].mesh.parent.remove(fxPool[i].mesh);
      } catch (e) {}
    }
    fxPool.length = 0;
  }

  /* ------------------------------------ one world, not one world per peer */

  /* Even with one timeline, each machine rolled its own monsters: the wave
   * budget, the route pool and every spawn point come from Math.random. So we
   * swap in a seeded PRNG around the engine's own startWave/spawnEnemy calls,
   * with seeds built from (wave, spawn order) — values that are already equal
   * everywhere — and every machine rolls the exact same night. */
  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function withSeed(seed, fn, self, args) {
    var orig = Math.random;
    Math.random = mulberry32(seed);
    try {
      return fn.apply(self, args);
    } finally {
      Math.random = orig;
    }
  }

  function wrapTracer(g) {
    if (!g || g.__mpWrapTracer || typeof g.tracer !== "function") return;
    g.__mpWrapTracer = true;
    var oT = g.tracer;
    g.tracer = function (a, b, col) {
      try {
        /* only the local player's own tracers start within arm's reach of us */
        var root = g.pBody && g.pBody.pos ? g.pBody.pos : selfRig && selfRig.root ? selfRig.root.position : null;
        if (root && a && b && Math.hypot(a.x - root.x, a.z - root.z) < 2 && shotBudget > 0) {
          shotBudget--;
          post({
            t: "mp-shot",
            a: [Math.round(a.x * 100) / 100, Math.round(a.y * 100) / 100, Math.round(a.z * 100) / 100],
            b: [Math.round(b.x * 100) / 100, Math.round(b.y * 100) / 100, Math.round(b.z * 100) / 100]
          });
        }
      } catch (e) {}
      return oT.apply(this, arguments);
    };
  }

  function wrapSpawns(g) {
    if (!g) return;
    /* wrapped per method: the engine instance appears before every part of
     * itself exists, so each hook arms as soon as its target does */
    if (!g.__mpWrapWave && typeof g.startWave === "function") {
      g.__mpWrapWave = true;
      var oWave = g.startWave;
      g.startWave = function () {
        var w = (g.wave | 0) + 1;
        return withSeed(9000 + w * 7919, oWave, this, arguments);
      };
    }
    if (!g.__mpWrapSpawn && typeof g.spawnEnemy === "function" && g.enemies) {
      g.__mpWrapSpawn = true;
      var oSpawn = g.spawnEnemy;
      g.spawnEnemy = function () {
        var n = g.enemies.length;
        var seed = 100000 + (((g.wave | 0) * 7919 + (mpSeq + 1) * 104729) % 2147483647);
        var r = withSeed(seed, oSpawn, this, arguments);
        try {
          for (var i = n; i < g.enemies.length; i++) {
            if (g.enemies[i] && g.enemies[i].__mpSeq === undefined) g.enemies[i].__mpSeq = ++mpSeq;
          }
        } catch (e) {}
        return r;
      };
    }
  }

  function enemyPos(e) {
    if (e.pos && typeof e.pos.set === "function") return e.pos;
    if (e.body && e.body.position) return e.body.position;
    if (e.actor && e.actor.root && e.actor.root.position) return e.actor.root.position;
    return null;
  }

  /* Deaths travel both ways; positions flow from the host. Between snapshots
   * each guest glides its own copy toward the host's last word, so a monster
   * is in (about) the same place on every screen. */
  function enemySync(nowMs) {
    var g = gameRef;
    if (!g || !g.enemies) return;
    var arr = g.enemies;
    var i, e, seq;
    var here = new Map();
    for (i = 0; i < arr.length; i++) {
      e = arr[i];
      if (!e || e.__mpSeq === undefined) continue;
      seq = e.__mpSeq;
      var alive = !(e.dead || (typeof e.hp === "number" && e.hp <= 0));
      if (alive && e.__mpBorn === undefined) e.__mpBorn = clock;
      if (alive) {
        /* remember where it stood, so a kill can be matched by body too */
        var ep = enemyPos(e);
        e.__mpKind = String(e.kind || (e.def && e.def.id) || "");
        if (ep) e.__mpPos = [ep.x, ep.y, ep.z];
        seqSnap.set(seq, [e.__mpKind, e.__mpPos || null]);
      }
      var was = lastAlive.get(seq);
      if (was === true && !alive) {
        post({ t: "mp-kill", seq: seq, kind: e.__mpKind || "", p: e.__mpPos || null });
        if (e.__mpPos) drawFx("poof", e.__mpPos); /* our own eyes first */
      }
      lastAlive.set(seq, alive);
      here.set(seq, true);
    }
    /* the engine splices dead monsters straight out of the list — a missing
     * seq that was alive last frame is a death just the same */
    lastAlive.forEach(function (wasAlive, goneSeq) {
      if (wasAlive && !here.has(goneSeq)) {
        lastAlive.set(goneSeq, false);
        var sn = seqSnap.get(goneSeq);
        seqSnap.delete(goneSeq);
        post({ t: "mp-kill", seq: goneSeq, kind: sn ? sn[0] : "", p: sn ? sn[1] : null });
        if (sn && sn[1]) drawFx("poof", sn[1]);
      }
    });
    if (clockIsHost && nowMs - enLastPost >= 250) {
      enLastPost = nowMs;
      var list = [];
      for (i = 0; i < arr.length && list.length < 26; i++) {
        e = arr[i];
        if (!e || e.__mpSeq === undefined || e.dead || (typeof e.hp === "number" && e.hp <= 0)) continue;
        var p = enemyPos(e);
        if (!p || !isFinite(p.x)) continue;
        list.push([
          e.__mpSeq,
          Math.round(p.x * 100) / 100,
          Math.round(p.y * 100) / 100,
          Math.round(p.z * 100) / 100,
          Math.round((typeof e.yaw === "number" ? e.yaw : 0) * 100) / 100,
          Math.round((e.hp / (e.maxHp || 1)) * 100) / 100
        ]);
      }
      post({ t: "mp-en", list: list });
    }
    if (clockIsHost || !enSnaps || nowMs - enListAt > 2500) return;
    for (i = 0; i < arr.length; i++) {
      e = arr[i];
      if (!e || e.__mpSeq === undefined || e.dead || (typeof e.hp === "number" && e.hp <= 0)) continue;
      var snap = enSnaps.get(e.__mpSeq);
      if (snap) {
        var pp = enemyPos(e);
        if (pp) {
          pp.x += (snap[1] - pp.x) * 0.12;
          pp.y += (snap[2] - pp.y) * 0.12;
          pp.z += (snap[3] - pp.z) * 0.12;
        }
        if (typeof e.hp === "number" && typeof e.maxHp === "number") {
          var hpNow = snap[5] * e.maxHp;
          if (cfg.fx && e.hp - hpNow > 0.5 && clock - (sparkAt.get(e.__mpSeq) || -9) > 0.15) {
            sparkAt.set(e.__mpSeq, clock);
            var sp = enemyPos(e);
            if (sp) post({ t: "mp-fx", k: "spark", p: [sp.x, sp.y + 1, sp.z] });
            drawFx("spark", [snap[1], snap[2] + 1, snap[3]]);
          }
          e.hp = hpNow;
        }
      } else if (e.__mpBorn !== undefined && clock - e.__mpBorn > 2) {
        e.hp = 0; /* the host's night has no such monster: it died over there */
      }
    }
  }

  /* --------------------------------------- the room runs on one timeline */

  /* Every machine simulates its own night, so any pause, hitch or late start
   * drifts that machine's clock forever (the HUD clock is pure sim time:
   * `hours += dt/60`). The engine instance is module-private, but it hands
   * ITSELF to every squad member each tick (`ally.update(game, dt)`), and the
   * squad array is already ours through the push watch — so wrap the squad
   * prototype once and the game walks right in. */
  function watchGame() {
    if (gameHooked || !alliesArr || !alliesArr.length) return;
    try {
      var proto = null;
      for (var i = 0; i < alliesArr.length; i++) {
        var pp = alliesArr[i] && Object.getPrototypeOf(alliesArr[i]);
        if (pp && typeof pp.update === "function") {
          proto = pp;
          break;
        }
      }
      if (!proto || typeof proto.update !== "function") return;
      var orig = proto.update;
      proto.update = function (g) {
        if (g && g.enemies && g.hours !== undefined && g.phase !== undefined) {
          gameRef = g;
          try {
            window.__game = g;
          } catch (e2) {}
        }
        return orig.apply(this, arguments);
      };
      gameHooked = true;
    } catch (e) {}
  }

  function applyTime(g, ht, el) {
    try {
      g.runTime = ht.rt + el;
      g.hours = (ht.h + el / 60) % 24;
      g.phase = ht.ph;
      g.wave = ht.wv;
      g.countdown = Math.max(0, ht.cd - el);
      g.waveT = ht.wt + el;
    } catch (e) {}
  }

  /* Host: this machine's game IS the room clock — snapshot it once a second.
   * While the host's own sim is paused (Esc / panel) keep the snapshot ticking
   * and write it back, so "pause" never freezes the night for anybody. */
  function sendTime(nowMs) {
    if (!clockIsHost || !gameRef) return;
    /* A more frequent heartbeat prevents a guest from drifting for a full
     * second when packets are delayed or a host role has just changed. */
    if (nowMs - lastTimePost < 400) return;
    lastTimePost = nowMs;
    hostTime = {
      h: num(gameRef.hours),
      rt: num(gameRef.runTime),
      cd: num(gameRef.countdown),
      wv: gameRef.wave | 0,
      wt: num(gameRef.waveT),
      ph: String(gameRef.phase)
    };
    hostTimeAt = nowMs;
    post({
      t: "mp-time",
      h: hostTime.h,
      rt: hostTime.rt,
      cd: hostTime.cd,
      wv: hostTime.wv,
      wt: hostTime.wt,
      ph: hostTime.ph,
      at: Date.now()
    });
  }

  /* Guests use the host's authoritative timeline, including while a local
   * pause panel or a cutscene is open. The snapshot age is accounted for when
   * the packet arrives, so network delay does not become clock drift. */
  function followTime(nowMs) {
    if (!gameRef || !hostTime) return;
    if (nowMs < skipGrace) return; /* let the game's wave-end flow finish */
    if (gameRef.panel || gameRef.cutscene) return; /* let panels finish cleanly */
    var el = (nowMs - hostTimeAt) / 1000;
    if (!(el >= 0)) el = 0;
    if (!clockIsHost) applyTime(gameRef, hostTime, el);
    else if (gameRef.paused || gameRef.panel) applyTime(gameRef, hostTime, el);
  }

  /* ------------------------------------------------ the engineer look */

  /* The reference sheet the user handed over: hard hat, dark goggles, work
   * apron with a waist band, side pouches, orange gloves and a rope coil at
   * the hip. The game's rigs expose their bones and sockets, so the kit is
   * bolted straight onto them — one per rig, forever. */
  function dressKit(rig) {
    if (!rig || !CS || !CS.Mesher || !CS.box || !CS.bake) return;
    if (!rig.userData) {
      try {
        rig.userData = {};
      } catch (e) {
        return;
      }
    }
    if (rig.userData.__mpKit) return;
    rig.userData.__mpKit = 1;
    var c = ensureFxCtors();
    if (!c || !c.protoMat || !c.meshCtor) return;
    if (!kitMats) kitMats = {};
    function mat(hex) {
      if (kitMats[hex]) return kitMats[hex];
      var m = c.protoMat.clone();
      if (m.color && m.color.setHex) m.color.setHex(hex);
      if (m.emissive && m.emissive.setHex) m.emissive.setHex(0x000000);
      kitMats[hex] = m;
      return m;
    }
    function part(bone, sock, x, y, z, w, h, d, hex) {
      var parent = (sock && rig.sock && rig.sock[sock]) || (bone && rig.b && rig.b[bone]) || rig.root;
      try {
        var M = new CS.Mesher();
        CS.box(M, w, h, d, { bevel: 0.012 });
        var m = new c.meshCtor(CS.bake(M), mat(hex));
        m.position.set(x, y, z);
        try {
          m.castShadow = true;
        } catch (e) {}
        parent.add(m);
      } catch (e) {}
    }
    part("head", "face", 0, 0.02, 0.1, 0.17, 0.05, 0.03, 0x141414); /* goggles */
    part("chest", "chestF", 0, -0.12, 0.15, 0.3, 0.42, 0.05, 0x33241a); /* apron */
    part("pelvis", "hips", 0, -0.02, 0.1, 0.34, 0.07, 0.1, 0x241a12); /* waist band */
    part("pelvis", "hips", 0.17, -0.1, 0.06, 0.09, 0.13, 0.07, 0x2c2018); /* pouch R */
    part("pelvis", "hips", -0.17, -0.1, 0.06, 0.09, 0.13, 0.07, 0x2c2018); /* pouch L */
    part("foreL", null, 0, -0.24, 0.02, 0.08, 0.1, 0.08, 0xd8831f); /* glove L */
    part("foreR", null, 0, -0.24, 0.02, 0.08, 0.1, 0.08, 0xd8831f); /* glove R */
    part("shinL", null, 0, -0.34, 0.02, 0.11, 0.16, 0.12, 0x2a2019); /* boot L */
    part("shinR", null, 0, -0.34, 0.02, 0.11, 0.16, 0.12, 0x2a2019); /* boot R */
    part("legL", null, 0, -0.24, 0.06, 0.1, 0.12, 0.08, 0x3a2c20); /* knee L */
    part("legR", null, 0, -0.24, 0.06, 0.1, 0.12, 0.08, 0x3a2c20); /* knee R */
    part("chest", "back", 0, -0.1, -0.16, 0.24, 0.3, 0.1, 0x4a3826); /* backpack */
    part("chest", null, 0, 0.16, 0.02, 0.16, 0.05, 0.14, 0x8c2f2f); /* collar */
    try {
      var TH = window.__THREE__;
      var hipsG = (rig.sock && rig.sock.hips) || (rig.b && rig.b.pelvis) || rig.root;
      if (TH && TH.TorusGeometry && TH.Mesh) {
        for (var k = 0; k < 2; k++) {
          var tm = new TH.Mesh(new TH.TorusGeometry(0.085 - k * 0.02, 0.018, 6, 14), mat(0xc9a86a));
          tm.position.set(0.2, -0.16 - k * 0.035, 0.02);
          tm.rotation.y = Math.PI / 2;
          hipsG.add(tm);
        }
      }
    } catch (e) {}
  }

  /* ------------------------------------- skip ahead, but only together */

  /* One button for the whole room: everyone taps it, and when the last player
   * does, the host jumps the map forward — prep ends into the wave, a running
   * wave is cleared into the next prep. Votes reset on every phase change. */
  function ensureVoteBtn() {
    if (voteBtn) return voteBtn;
    ensureOverlay();
    if (!overlay || !document.createElement) return null;
    voteBtn = document.createElement("button");
    voteBtn.className = "mp-vote" + (cfg.big ? " big" : "");
    voteBtn.setAttribute("data-i18n-skip", "");
    voteBtn.addEventListener("click", function () {
      myVote = myVote ? 0 : 1;
      post({ t: "mp-voteout", vid: voteId, v: myVote });
      voteTick(performance.now());
    });
    overlay.appendChild(voteBtn);
    return voteBtn;
  }

  function voteCount() {
    var n = myVote ? 1 : 0;
    voteMap.forEach(function (v) {
      if (v && v.vid === voteId && v.v) n++;
    });
    return n;
  }

  function executeSkip(g) {
    try {
      if (g.phase === "prep") {
        g.countdown = 0;
      } else {
        if (g.enemies) {
          for (var i = 0; i < g.enemies.length; i++) {
            if (g.enemies[i] && typeof g.enemies[i].hp === "number") g.enemies[i].hp = 0;
          }
        }
        if (g.spawnQ && g.spawnQ.length) g.spawnQ.length = 0;
      }
    } catch (e) {}
  }

  function voteTick(nowMs) {
    var blocked = !!(gameRef && (gameRef.panel || gameRef.paused || gameRef.cutscene));
    if (!(coOp && screen === "playing") || blocked) {
      if (voteBtn) voteBtn.style.display = "none";
      return;
    }
    var btn = ensureVoteBtn();
    if (!btn) return;
    btn.style.display = "block";
    var g = gameRef;
    var vid = g ? (g.wave | 0) * 2 + (g.phase === "prep" ? 0 : 1) : 0;
    if (vid !== voteId) {
      voteId = vid;
      myVote = 0;
      voteMap = new Map();
    }
    var total = peerCount + 1;
    var got = voteCount();
    btn.textContent = (myVote ? "✔ " : "⏭ ") + "ข้ามช่วงนี้ " + got + "/" + total;
    if (total > 1 && got >= total && clockIsHost && g) {
      executeSkip(g);
      post({ t: "mp-skipexec", ph: String(g.phase) });
      skipGrace = nowMs + 3000;
      myVote = 0;
      voteMap = new Map();
      voteId = -1;
    }
  }

  /* ------------------------------------------ tidy everything on the floor */

  function pickupPos(e) {
    if (!e) return null;
    if (e.pos && typeof e.pos.set === "function") return e.pos;
    if (e.root && e.root.position) return e.root.position;
    if (e.mesh && e.mesh.position) return e.mesh.position;
    if (e.actor && e.actor.root && e.actor.root.position) return e.actor.root.position;
    if (e.body && e.body.position) return e.body.position;
    return null;
  }

  /* Every item lying around gets sorted by kind and lined up in neat rows of
   * six around the pile's own centre — same loot, same area, floor stays clean. */
  function tidyPickups(nowMs) {
    if (!cfg.tidy) return;
    if (nowMs - lastTidy < 2000) return;
    lastTidy = nowMs;
    var g = gameRef;
    if (!g || !g.pickups || !g.pickups.length) return;
    var pts = [];
    var cx = 0;
    var cz = 0;
    var i;
    for (i = 0; i < g.pickups.length; i++) {
      var q = pickupPos(g.pickups[i]);
      if (q && isFinite(q.x) && isFinite(q.z)) pts.push({ e: g.pickups[i], q: q });
    }
    if (pts.length < 2) return;
    for (i = 0; i < pts.length; i++) {
      cx += pts[i].q.x;
      cz += pts[i].q.z;
    }
    cx /= pts.length;
    cz /= pts.length;
    pts.sort(function (a, b) {
      var ka = String(a.e.kind || a.e.id || a.e.type || "");
      var kb = String(b.e.kind || b.e.id || b.e.type || "");
      if (ka !== kb) return ka < kb ? -1 : 1;
      return a.q.x - b.q.x || a.q.z - b.q.z;
    });
    var cols = 6;
    var sp = 0.75;
    for (i = 0; i < pts.length; i++) {
      var row = Math.floor(i / cols);
      var inRow = Math.min(pts.length - row * cols, cols);
      var col = i % cols;
      pts[i].q.x = cx + (col - (inRow - 1) / 2) * sp;
      pts[i].q.z = cz + row * sp;
    }
  }

  /* ------------------------------------ our own settings, mobile-friendly */

  /* The game's own settings button misbehaves on touch devices, so the room
   * carries a gear of its own: same look as the pause menu, plus the things
   * the pause menu can't do — like rearranging every button on screen. */
  function saveCfg() {
    try {
      window.localStorage && window.localStorage.setItem("djtr_cfg_v1", JSON.stringify(cfg));
    } catch (e) {}
  }

  function setRow(label, key, fn) {
    var b = document.createElement("button");
    b.className = "mp-setrow";
    b.textContent = label;
    b.setAttribute("data-i18n-skip", "");
    b.addEventListener("click", function () {
      fn();
      refreshSetLabels();
    });
    setPanel.appendChild(b);
    setRows[key] = b;
    return b;
  }

  function refreshSetLabels() {
    if (setRows.move) setRows.move.textContent = "🧲 จัดตำแหน่งปุ่มทั้งหมด: " + (cfg.move ? "เปิด (ลากเลย)" : "ปิด");
    if (setRows.move) setRows.move.className = "mp-setrow" + (cfg.move ? " on" : "");
    if (setRows.tags) setRows.tags.textContent = "🏷 ป้ายชื่อเพื่อน: " + (cfg.tags ? "เปิด" : "ปิด");
    if (setRows.slots) setRows.slots.textContent = "🛡 ป้ายราคาป้อม: " + (cfg.slots ? "เปิด" : "ปิด");
    if (setRows.tidy) setRows.tidy.textContent = "📦 จัดของบนพื้น: " + (cfg.tidy ? "เปิด" : "ปิด");
    if (setRows.fx) setRows.fx.textContent = "✨ เอฟเฟคร่วม (สกิล/กระสุน/ไฟ): " + (cfg.fx ? "เปิด" : "ปิด");
    if (setRows.big) setRows.big.textContent = "📱 ปุ่มใหญ่ (มือถือ): " + (cfg.big ? "เปิด" : "ปิด");
    ["low", "medium", "high"].forEach(function (q) {
      if (setRows["q_" + q]) setRows["q_" + q].className = "mp-setrow qon" + (cfg.qual === q ? " on" : "");
    });
  }

  function ensureSettings() {
    if (gearEl || !document.body || !document.createElement) return;
    ensureOverlay();
    if (!overlay) return;
    gearEl = document.createElement("button");
    gearEl.className = "mp-gear";
    gearEl.setAttribute("data-i18n-skip", "");
    gearEl.textContent = "⚙";
    gearEl.addEventListener("click", function () {
      if (setPanel && setPanel.style.display === "block") {
        setPanel.style.display = "none";
        return;
      }
      /* in a run, settings means THE GAME'S pause menu — the old familiar one */
      if (enabled && screen === "playing") {
        openGamePause();
        return;
      }
      if (setPanel) setPanel.style.display = "block";
    });
    overlay.appendChild(gearEl);
    setPanel = document.createElement("div");
    setPanel.className = "mp-set";
    setPanel.setAttribute("data-i18n-skip", "");
    setPanel.style.display = "none";
    overlay.appendChild(setPanel);
    var h = document.createElement("h3");
    h.textContent = "ตั้งค่าห้อง · ไม่พึ่งเมนูเกม";
    setPanel.appendChild(h);
    setRow("", "move", function () {
      cfg.move = !cfg.move;
      moveDrag = null;
      saveCfg();
    });
    setRow("↩ รีเซ็ตตำแหน่งที่จัดไว้", "reset", function () {
      resetPositions();
    });
    setRow("", "tags", function () {
      cfg.tags = !cfg.tags;
      saveCfg();
    });
    setRow("", "slots", function () {
      cfg.slots = !cfg.slots;
      saveCfg();
    });
    setRow("", "tidy", function () {
      cfg.tidy = !cfg.tidy;
      saveCfg();
    });
    setRow("", "fx", function () {
      cfg.fx = !cfg.fx;
      if (!cfg.fx) {
        foreignGlows.forEach(function (m) {
          try {
            if (m.parent) m.parent.remove(m);
          } catch (e) {}
        });
        foreignGlows.clear();
      }
      saveCfg();
    });
    setRow("", "big", function () {
      cfg.big = !cfg.big;
      saveCfg();
      applyBig();
    });
    var qWrap = document.createElement("div");
    setPanel.appendChild(qWrap);
    [["low", "ต่ำ"], ["medium", "กลาง"], ["high", "สูง"]].forEach(function (pair) {
      var b = document.createElement("button");
      b.className = "mp-setrow qon";
      b.style.display = "inline-block";
      b.style.width = "31%";
      b.textContent = "กราฟิก " + pair[1];
      b.setAttribute("data-i18n-skip", "");
      b.addEventListener("click", function () {
        cfg.qual = pair[0];
        saveCfg();
        try {
          if (gameRef && gameRef.setQuality) gameRef.setQuality(pair[0]);
        } catch (e) {}
        refreshSetLabels();
      });
      qWrap.appendChild(b);
      setRows["q_" + pair[0]] = b;
    });
    setRow("🌐 สลับภาษา (ไทย / EN)", "lang", function () {
      try {
        if (typeof KeyboardEvent !== "undefined") {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", code: "F2", keyCode: 113, which: 113, bubbles: true }));
        }
      } catch (e) {}
    });
    setRow("✖ ปิด", "close", function () {
      setPanel.style.display = "none";
    });
    refreshSetLabels();
    applyBig();
    document.addEventListener("pointerdown", onMoveDown, true);
    document.addEventListener("pointermove", onMoveMove, true);
    document.addEventListener("pointerup", onMoveUp, true);
    document.addEventListener("click", onMoveClick, true);
  }

  function openGamePause() {
    try {
      if (typeof KeyboardEvent !== "undefined") {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true })
        );
      }
    } catch (e) {}
  }

  /* slip our room-settings row into the game's own pause menu, so the old
   * menu stays the front door and the room extras live one tap deeper */
  function dressPauseMenu() {
    if (pauseBtn && pauseBtn.parentNode) return;
    pauseBtn = null;
    var menu = null;
    try {
      var divs = document.querySelectorAll ? document.querySelectorAll("div") : [];
      for (var i = 0; i < divs.length; i++) {
        var cn = String(divs[i].className || "");
        var tx = String(divs[i].textContent || "");
        if (cn.indexOf("max-w-xl") !== -1 && (tx.indexOf("PAUSED") !== -1 || tx.indexOf("หยุดเกมชั่วคราว") !== -1)) {
          menu = divs[i];
          break;
        }
      }
    } catch (e) {
      return;
    }
    if (!menu) return;
    var col = null;
    for (var c = 0; c < menu.children.length; c++) {
      if (String(menu.children[c].className || "").indexOf("flex-col") !== -1) {
        col = menu.children[c];
        break;
      }
    }
    if (!col) return;
    var proto = col.children.length ? col.children[0] : null;
    var btn = document.createElement("button");
    btn.className = proto && proto.className ? proto.className : "mp-setrow";
    btn.setAttribute("data-i18n-skip", "");
    btn.textContent = "🛠 ตั้งค่าห้องออนไลน์";
    btn.addEventListener("click", function () {
      if (setPanel) setPanel.style.display = "block";
    });
    col.appendChild(btn);
    pauseBtn = btn;
  }

  function applyBig() {
    try {
      if (gearEl) gearEl.className = "mp-gear" + (cfg.big ? " big" : "");
      if (voteBtn) voteBtn.className = "mp-vote" + (cfg.big ? " big" : "");
    } catch (e) {}
  }

  /* ----------------------------------------- move anything, remember it */

  function elPath(el) {
    var path = [];
    var n = el;
    while (n && n !== document.body && path.length < 24) {
      var par = n.parentNode;
      if (!par || !par.children) break;
      var idx = 0;
      for (var i = 0; i < par.children.length; i++) {
        if (par.children[i] === n) {
          idx = i;
          break;
        }
      }
      path.unshift(idx);
      n = par;
    }
    return path.join("/");
  }

  function elByPath(p) {
    var parts = String(p).split("/");
    var n = document.body;
    for (var i = 0; i < parts.length; i++) {
      if (!n || !n.children) return null;
      n = n.children[+parts[i]];
    }
    return n || null;
  }

  function applySavedPositions(nowMs) {
    if (nowMs - lastPosApply < 1000) return;
    lastPosApply = nowMs;
    for (var k in cfg.pos) {
      var el = elByPath(k);
      if (!el || el.__mpUiKey === k) continue;
      el.__mpUiKey = k;
      try {
        el.__mpBaseTf = el.style.transform || "";
        el.style.transform = el.__mpBaseTf + " translate(" + cfg.pos[k][0] + "px," + cfg.pos[k][1] + "px)";
      } catch (e) {}
    }
  }

  function resetPositions() {
    for (var k in cfg.pos) {
      var el = elByPath(k);
      if (!el) continue;
      try {
        el.style.transform = el.__mpBaseTf || "";
      } catch (e) {}
      el.__mpUiKey = null;
    }
    cfg.pos = {};
    saveCfg();
  }

  function moveable(t) {
    if (!t || t === document.body || t === document.documentElement) return false;
    if (t.tagName === "CANVAS" || t.tagName === "HTML" || t.tagName === "BODY") return false;
    if (t.closest && t.closest(".mp-set")) return false;
    /* inside the game's layout editor the game drags its own amber buttons */
    if (layoutEditor && (t === layoutEditor || (layoutEditor.contains && layoutEditor.contains(t)))) return false;
    return true; /* yes, even the gear that opens settings */
  }

  function scanLayoutEditor() {
    var found = null;
    try {
      var divs = document.querySelectorAll ? document.querySelectorAll("div") : [];
      for (var i = 0; i < divs.length; i++) {
        var cn = String(divs[i].className || "");
        var tx = String(divs[i].textContent || "");
        if (
          cn.indexOf("z-[60]") !== -1 &&
          (tx.indexOf("EDIT BUTTON LAYOUT") !== -1 || tx.indexOf("แก้ไขตำแหน่งปุ่ม") !== -1)
        ) {
          found = divs[i];
          break;
        }
      }
    } catch (e) {}
    layoutEditor = found;
  }

  function onMoveDown(ev) {
    if (!cfg.move && !layoutEditor) return;
    if (!moveable(ev.target)) return;
    try {
      ev.preventDefault();
      ev.stopPropagation();
    } catch (e) {}
    var key = elPath(ev.target);
    var dx = 0;
    var dy = 0;
    if (cfg.pos[key]) {
      dx = cfg.pos[key][0];
      dy = cfg.pos[key][1];
    }
    if (!ev.target.__mpBaseTf) ev.target.__mpBaseTf = ev.target.style.transform || "";
    ev.target.__mpUiKey = key;
    moveDrag = { el: ev.target, key: key, sx: ev.clientX, sy: ev.clientY, dx: dx, dy: dy, moved: 0 };
  }

  function onMoveMove(ev) {
    if (!moveDrag) return;
    try {
      ev.preventDefault();
      ev.stopPropagation();
    } catch (e) {}
    var dx = moveDrag.dx + (ev.clientX - moveDrag.sx);
    var dy = moveDrag.dy + (ev.clientY - moveDrag.sy);
    moveDrag.moved = Math.max(moveDrag.moved, Math.abs(ev.clientX - moveDrag.sx) + Math.abs(ev.clientY - moveDrag.sy));
    try {
      moveDrag.el.style.transform = moveDrag.el.__mpBaseTf + " translate(" + dx + "px," + dy + "px)";
    } catch (e) {}
    moveDrag.cx = dx;
    moveDrag.cy = dy;
  }

  function onMoveUp(ev) {
    if (!moveDrag) return;
    try {
      ev.stopPropagation();
    } catch (e) {}
    cfg.pos[moveDrag.key] = [Math.round(moveDrag.cx || moveDrag.dx), Math.round(moveDrag.cy || moveDrag.dy)];
    saveCfg();
    if (moveDrag.moved > 4) moveSwallow = performance.now() + 400;
    moveDrag = null;
  }

  function onMoveClick(ev) {
    if (!cfg.move && !layoutEditor && performance.now() > moveSwallow) return;
    if (performance.now() > moveSwallow && ev.target && ev.target.closest && ev.target.closest(".mp-set, .mp-gear")) return;
    try {
      ev.preventDefault();
      ev.stopPropagation();
    } catch (e) {}
  }

  /* ---------------------------------------- shared effects: see what they see */

  function fxAt(x, y, z, kind, color, life) {
    if (!cfg.fx || !scene || fxPool.length > 40) return;
    var m = kind === "disc" ? fxBox(0.6, 0.05, 0.6, color) : fxBox(0.1, 0.1, 0.1, color);
    if (!m) return;
    try {
      if (m.material) {
        m.material.transparent = true;
        m.material.depthWrite = false;
      }
      m.position.set(x, y, z);
      scene.add(m);
      fxPool.push({ mesh: m, born: clock, life: life, kind: kind });
    } catch (e) {}
  }

  function drawFx(k, p) {
    if (!Array.isArray(p) || p.length < 3 || !isFinite(p[0])) return;
    if (k === "abil") {
      fxAt(p[0], p[1] + 0.15, p[2], "disc", 0x7fd4ff, 0.6);
      fxAt(p[0], p[1] + 1.2, p[2], "spark", 0xbfeaff, 0.35);
    } else if (k === "poof") {
      fxAt(p[0], p[1] + 0.4, p[2], "disc", 0xff7040, 0.5);
      fxAt(p[0], p[1] + 0.9, p[2], "spark", 0xffc46b, 0.25);
    } else if (k === "spark") {
      fxAt(p[0], p[1], p[2], "spark", 0xffb066, 0.14);
    }
  }

  /* campfires / fire hazards are per-machine too: ship the list and let every
   * screen wear the same flickering glow */
  var ownFires = []; /* this machine's fire list, so we glow too */

  function fireSync(nowMs) {
    var g = gameRef;
    if (!g) return;
    if (nowMs - lastFirePost >= 1000) {
      lastFirePost = nowMs;
      var list = [];
      if (g.fires) {
        for (var i = 0; i < g.fires.length && list.length < 12; i++) {
          var f = g.fires[i];
          var fp = f && f.pos;
          if (!fp || !isFinite(fp.x)) continue;
          list.push([Math.round(fp.x * 10) / 10, Math.round(fp.y * 10) / 10, Math.round(fp.z * 10) / 10, Math.round((f.r || 1) * 10) / 10]);
        }
      }
      ownFires = list;
      post({ t: "mp-fire", list: list });
    }
  }

  function updateGlows(list, tag) {
    if (!cfg.fx) list = [];
    var seen = new Map();
    var i;
    for (i = 0; i < list.length; i++) {
      var row = list[i];
      if (!Array.isArray(row) || row.length < 4) continue;
      var key = (tag || "p") + ":" + row[0] + "," + row[2];
      seen.set(key, row);
      var glow = foreignGlows.get(key);
      if (!glow) {
        glow = fxBox(Math.max(0.3, row[3] * 0.8), 1.1, Math.max(0.3, row[3] * 0.8), 0xff8c2a);
        if (!glow) return;
        try {
          glow.material.transparent = true;
          glow.material.depthWrite = false;
          scene.add(glow);
          foreignGlows.set(key, glow);
        } catch (e) {}
      }
      try {
        glow.position.set(row[0], row[1] + 0.55, row[2]);
      } catch (e) {}
    }
    foreignGlows.forEach(function (m, key) {
      if (key.indexOf((tag || "p") + ":") !== 0) return; /* other source's glows */
      if (!seen.has(key)) {
        try {
          if (m.parent) m.parent.remove(m);
        } catch (e) {}
        foreignGlows.delete(key);
      }
    });
  }

  function flickerGlows() {
    if (!foreignGlows.size) return;
    var i = 0;
    foreignGlows.forEach(function (m) {
      try {
        m.material.opacity = 0.28 + Math.sin(clock * 11 + i * 1.7) * 0.1;
        m.scale.y = 1 + Math.sin(clock * 13 + i) * 0.12;
      } catch (e) {}
      i++;
    });
  }

  /* ------------------------------------------- the base crew, everywhere */

  /* The host's AI squad is the one true set of NPCs: the host streams them,
   * guests park their private copy and wear the host's instead (as remote
   * rigs), so the base is never empty and never doubled. */
  function npcSync(nowMs) {
    if (!clockIsHost || nowMs - lastNpcPost < 200) return;
    lastNpcPost = nowMs;
    var g = gameRef;
    if (!g || !g.allies) return;
    var list = [];
    for (var i = 0; i < g.allies.length && list.length < 8; i++) {
      var a = g.allies[i];
      if (!a || a.dead || a.removed || !a.actor || !a.actor.root) continue;
      var p = a.actor.root.position;
      if (!p || !isFinite(p.x)) continue;
      list.push([
        String(a.name || a.charId || "npc"),
        String(a.charId || "dell"),
        Math.round(p.x * 100) / 100,
        Math.round(p.y * 100) / 100,
        Math.round(p.z * 100) / 100,
        Math.round((a.actor.root.rotation.y || 0) * 100) / 100,
        Math.round(a.hp || 0)
      ]);
    }
    post({ t: "mp-npc", list: list });
  }

  function updateNpcs(list) {
    var seen = new Map();
    var i;
    for (i = 0; i < list.length; i++) {
      var row = list[i];
      if (!Array.isArray(row) || row.length < 6) continue;
      var id = "npc-" + row[0];
      if ((row[6] || 0) <= 0) continue;
      seen.set(id, true);
      var rec = remotes.get(id);
      if (!rec) rec = addRemote(id, { name: row[0], char: { id: row[1] || "dell", color: 0x9a8f7a, weapon: "rifle" } });
      if (!rec) continue;
      rec.npc = true;
      rec.tx = [row[2], row[3], row[4]];
      rec.tRy = row[5];
      rec.seen = performance.now();
    }
    remotes.forEach(function (rc, id) {
      if (rc.npc && !seen.has(id)) removeRemote(id);
    });
  }

  /* -------------------------------------- sentries: shared builds + prices */

  function clearSlotLabels() {
    for (var i = 0; i < slotLabels.length; i++) {
      try {
        if (slotLabels[i].el.parentNode) slotLabels[i].el.parentNode.removeChild(slotLabels[i].el);
      } catch (e) {}
    }
    slotLabels.length = 0;
  }

  function placeSlotLabel(sl, w, h) {
    var el = sl.el;
    if (!el) return;
    var TH = window.__THREE__;
    if (!TH || !TH.Vector3 || !cam) {
      el.style.display = "none";
      return;
    }
    try {
      var v = new TH.Vector3(sl.x, sl.y, sl.z);
      v.project(cam);
      if (!isFinite(v.x) || !isFinite(v.y) || v.z > 1 || v.z < -1) {
        el.style.display = "none";
        return;
      }
      el.style.display = "block";
      el.style.left = (v.x * 0.5 + 0.5) * w + "px";
      el.style.top = (-v.y * 0.5 + 0.5) * h + "px";
    } catch (e) {
      el.style.display = "none";
    }
  }

  /* Sentry slots live in `decor.mounts` and the built state in `mounts`;
   * the engine even ships buildSentryFree() — so a friend's build appears
   * here for free, and empty slots wear their crafting price as a label. */
  function mountSync(nowMs, w, h) {
    var g = gameRef;
    if (!g || !g.mounts) return;
    if (nowMs - lastMountPost >= 1000) {
      lastMountPost = nowMs;
      var m = [];
      for (var i = 0; i < g.mounts.length; i++) {
        var mo = g.mounts[i];
        m.push([mo && mo.built ? 1 : 0, Math.round((mo && mo.hp) || 0)]);
      }
      post({ t: "mp-mount", m: m });
    }
    if (nowMs - lastLabel >= 1000) {
      lastLabel = nowMs;
      clearSlotLabels();
      if (!cfg.slots) return;
      var dec = g.decor && g.decor.mounts;
      if (dec && document.createElement) {
        var scrapN = g.char && g.char.id === "dell" ? 4 : 6;
        for (var j = 0; j < dec.length && j < g.mounts.length; j++) {
          if (g.mounts[j] && g.mounts[j].built) continue;
          var t = dec[j];
          if (!t || !t.pos || !isFinite(t.pos.x)) continue;
          var el = document.createElement("div");
          el.className = "mp-slot";
          el.setAttribute("data-i18n-skip", "");
          el.textContent = "ช่องป้อม · สร้าง: เศษเหล็ก×" + scrapN + " · แบต×1 · ลวด×2";
          try {
            overlay.appendChild(el);
            slotLabels.push({ el: el, x: t.pos.x, y: (t.pos.y || 0) + 1.7, z: t.pos.z });
          } catch (e) {}
        }
      }
    }
    for (var k = 0; k < slotLabels.length; k++) placeSlotLabel(slotLabels[k], w, h);
  }

  /* --------------------------------------------- friends' flashlights */

  function spotCtor() {
    if (spotCtorCache) return spotCtorCache;
    try {
      if (window.__THREE__ && window.__THREE__.SpotLight) return (spotCtorCache = window.__THREE__.SpotLight);
    } catch (e) {}
    try {
      scene.traverse(function (o) {
        if (!spotCtorCache && o.isSpotLight && o.constructor) spotCtorCache = o.constructor;
      });
    } catch (e) {}
    return spotCtorCache;
  }

  function dropFlash(rec) {
    if (!rec) return;
    var i, m;
    for (i = 0; i < 3; i++) {
      m = i === 0 ? rec.flash : i === 1 ? rec.lamp : rec.beam;
      if (!m) continue;
      try {
        if (m.parent) m.parent.remove(m);
        if (m.target && m.target.parent) m.target.parent.remove(m.target);
      } catch (e) {}
    }
    rec.flash = null;
    rec.lamp = null;
    rec.beam = null;
  }

  /* The game lights your own torch with a SpotLight it owns; friends' states
   * carry nothing about it, so we ship an on/off flag and rebuild the same
   * light on their rig — a night walk should look like a night walk. */
  function setFlash(rec) {
    if (!rec || !rec.rig || !rec.rig.root) return;
    var on = !!rec.f && screen === "playing";
    if (!on) {
      if (rec.flash) {
        try {
          rec.flash.intensity = 0;
        } catch (e) {}
      }
      if (rec.lamp) rec.lamp.visible = false;
      if (rec.beam) rec.beam.visible = false;
      return;
    }
    if (!rec.flash) {
      var Ctor = spotCtor();
      if (!Ctor || !scene) return;
      try {
        var L = new Ctor(0xfff2d0, 90, 34, 0.62, 0.45, 1.4);
        if (!L.target) L.target = { position: { x: 0, y: 0, z: 0, set: function (x, y, z) { this.x = x; this.y = y; this.z = z; } } };
        scene.add(L);
        try {
          if (L.target && !L.target.parent) scene.add(L.target);
        } catch (e) {}
        rec.flash = L;
      } catch (e) {
        return;
      }
    }
    var p = rec.rig.root.position;
    var yaw = rec.rig.root.rotation && typeof rec.rig.root.rotation.y === "number" ? rec.rig.root.rotation.y : 0;
    var sy = Math.sin(yaw);
    var cy = Math.cos(yaw);
    try {
      rec.flash.intensity = 90;
      rec.flash.position.set(p.x, p.y + 1.5, p.z);
      if (rec.flash.target && rec.flash.target.position) {
        rec.flash.target.position.set(p.x + sy * 12, p.y + 1.1, p.z + cy * 12);
      }
    } catch (e) {}
    /* …and because a light nobody can see is no light: a torch item in the
     * hand plus an additive beam cone, so the whole room sees the same glow */
    if (!rec.lamp) {
      var lamp = fxBox(0.06, 0.16, 0.06, 0xfff2c0);
      if (lamp) {
        try {
          lamp.name = "mp-lamp";
          scene.add(lamp);
          rec.lamp = lamp;
        } catch (e) {}
      }
    }
    if (!rec.beam) {
      try {
        var TH = window.__THREE__;
        if (TH && TH.CylinderGeometry && TH.MeshBasicMaterial && TH.Mesh) {
          var bmat = new TH.MeshBasicMaterial({
            color: 0xffe9b0,
            transparent: true,
            opacity: 0.14,
            depthWrite: false
          });
          try {
            if (TH.AdditiveBlending !== undefined) bmat.blending = TH.AdditiveBlending;
          } catch (e) {}
          var beam = new TH.Mesh(new TH.CylinderGeometry(0.05, 0.8, 6.5, 10, 1, true), bmat);
          beam.name = "mp-beam";
          scene.add(beam);
          rec.beam = beam;
        }
      } catch (e) {}
    }
    var hx = p.x + sy * 0.35;
    var hy = p.y + 1.45;
    var hz = p.z + cy * 0.35;
    if (rec.lamp) {
      try {
        rec.lamp.visible = true;
        rec.lamp.position.set(hx, hy, hz);
      } catch (e) {}
    }
    if (rec.beam) {
      try {
        rec.beam.visible = true;
        rec.beam.position.set(p.x + sy * 3.2, p.y + 1.0, p.z + cy * 3.2);
        if (rec.beam.quaternion && rec.beam.quaternion.setFromUnitVectors) {
          var dl = Math.sqrt(1 + 0.18 * 0.18);
          rec.beam.quaternion.setFromUnitVectors({ x: 0, y: 1, z: 0 }, { x: sy / dl, y: -0.18 / dl, z: cy / dl });
        }
      } catch (e) {}
    }
  }

  /* ------------------------------------------------- one clock for the room */

  /* Each machine runs its own wave countdown, so two players can read different
   * times. The host's banner is the room's clock: the host scrapes its own
   * "wave in mm:ss" text and broadcasts it, and everyone else hides that text
   * and draws the host's time in the same spot instead. */
  function pad2(n) {
    n = Math.max(0, Math.floor(n));
    return (n < 10 ? "0" : "") + n;
  }

  function findClockNode() {
    try {
      if (clockNode && clockNode.parentNode && /\d{1,2}:\d{2}/.test(clockNode.textContent || "")) {
        return clockNode;
      }
      clockNode = null;
      var nodes = document.querySelectorAll("*");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!el || (el.children && el.children.length > 2)) continue;
        var t = el.textContent || "";
        if (t.length > 64) continue;
        if (/\d{1,2}:\d{2}/.test(t) && (/จะมาใน|เหลืออยู่/.test(t) || /WAVE|INCOMING|IN /.test(t))) {
          clockNode = el;
          return el;
        }
      }
    } catch (e) {}
    return clockNode;
  }

  function clockCleanup() {
    if (clockNode) {
      try {
        clockNode.style.visibility = "";
      } catch (e) {}
    }
    if (clockDiv) clockDiv.style.display = "none";
    clockNode = null;
    clockLeft = -1;
    clockClean = true;
  }

  function clockTick(nowMs) {
    if (screen !== "playing") {
      if (!clockClean) clockCleanup();
      return;
    }
    if (!clockIsHost && gameRef) {
      /* the guest's own banner already shows the host's time now */
      if (!clockClean) clockCleanup();
      return;
    }
    if (nowMs - lastClockTick < (clockIsHost ? 2000 : 250)) return;
    lastClockTick = nowMs;
    var node = findClockNode();
    if (clockIsHost) {
      if (node) {
        var m = /(\d{1,2}):(\d{2})/.exec(node.textContent || "");
        if (m) post({ t: "mp-clock", left: +m[1] * 60 + +m[2] });
      }
      return;
    }
    if (clockLeft < 0 || !node) return;
    clockClean = false;
    try {
      node.style.visibility = "hidden";
    } catch (e) {}
    if (!clockDiv) {
      ensureOverlay();
      if (!overlay) return;
      clockDiv = document.createElement("div");
      clockDiv.className = "mp-clock";
      clockDiv.setAttribute("data-i18n-skip", "");
      overlay.appendChild(clockDiv);
    }
    try {
      var r = node.getBoundingClientRect();
      clockDiv.style.left = r.left + r.width / 2 + "px";
      clockDiv.style.top = r.top + "px";
    } catch (e) {}
    var left = clockLeft - (nowMs - clockLeftAt) / 1000;
    if (left < 0) left = 0;
    var txt = pad2(left / 60) + ":" + pad2(left % 60);
    var base = (node.textContent || "").replace(/\d{1,2}:\d{2}/, "@@");
    clockDiv.textContent = base.indexOf("@@") >= 0 ? base.replace("@@", txt) : txt;
    clockDiv.style.display = "block";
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

    msg.f = !!(gameRef && gameRef.flashOn) ? 1 : 0;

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
      "color:#ffd7a8;opacity:.9}" +
      ".mp-gear.big{width:58px;height:58px;font-size:28px;line-height:54px}" +
      ".mp-vote.big{font-size:16px;padding:10px 18px}" +
      ".mp-gear{position:absolute;top:118px;right:10px;width:42px;height:42px;" +
      "pointer-events:auto;cursor:pointer;font-size:20px;line-height:38px;text-align:center;" +
      "border-radius:50%;background:rgba(20,10,8,.82);border:1px solid rgba(220,120,60,.6);" +
      "color:#ffe0b0;z-index:6}" +
      ".mp-set{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);" +
      "pointer-events:auto;background:rgba(12,7,6,.97);border:1px solid rgba(190,40,40,.65);" +
      "padding:14px 16px;min-width:280px;max-width:86vw;z-index:7;" +
      "font-family:'Kanit','Noto Sans Thai',sans-serif;color:#f5e9dc}" +
      ".mp-set h3{margin:0 0 8px;font:700 16px/1.3 'Kanit','Noto Sans Thai',sans-serif;" +
      "text-align:center;color:#fff}" +
      ".mp-setrow{display:block;width:100%;margin:6px 0;padding:8px 10px;" +
      "background:#201412;color:#f5e9dc;border:1px solid #3a2a24;border-radius:3px;" +
      "font:600 13px/1.3 'Kanit','Noto Sans Thai',sans-serif;cursor:pointer;text-align:center}" +
      ".mp-setrow.on{background:#8c1f1f;border-color:#e2544a;color:#fff}" +
      ".mp-setrow.qon{background:#8c1f1f;border-color:#e2544a;color:#fff}" +
      ".mp-slot{position:absolute;transform:translate(-50%,-100%);white-space:nowrap;" +
      "font:500 11px/1.3 'Kanit','Noto Sans Thai',sans-serif;color:#ffe0b0;" +
      "text-shadow:0 1px 2px #000;padding:1px 7px;background:rgba(15,9,5,.62);" +
      "border:1px solid rgba(230,170,80,.45);border-radius:3px}" +
      ".mp-vote{position:absolute;left:50%;bottom:44px;transform:translateX(-50%);" +
      "pointer-events:auto;" +
      "cursor:pointer;font:600 13px/1.2 'Kanit','Noto Sans Thai',sans-serif;color:#fff;" +
      "background:rgba(20,10,8,.78);border:1px solid rgba(220,120,60,.6);border-radius:4px;" +
      "padding:6px 12px;text-shadow:0 1px 2px #000;z-index:5}" +
      ".mp-clock{position:absolute;transform:translate(-50%,0);white-space:nowrap;" +
      "font:600 15px/1.3 'Kanit','Noto Sans Thai',sans-serif;color:#fff;" +
      "text-shadow:0 1px 3px #000,0 0 10px rgba(0,0,0,.9);padding:2px 10px;" +
      "background:rgba(10,6,6,.6);border:1px solid rgba(190,40,40,.5);border-radius:3px}";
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
    if (!ch || !rec) return;
    var prev = rec.char || {};
    var newId = ch.id ? String(ch.id) : "";
    var sameId = !newId || newId === String(prev.id || "");
    var sameColor = !ch.color || !prev.color || ch.color === prev.color;
    if (!sameId || !sameColor) {
      /* a different character (or team colour) needs a whole new rig — swapping
       * the weapon alone would leave your friend wearing the old body */
      var built = buildRig({ id: newId || prev.id, color: ch.color || prev.color });
      if (built && built.root) {
        var vis = true;
        try {
          vis = rec.rig.root.visible;
        } catch (e) {}
        try {
          if (rec.rig && rec.rig.root && rec.rig.root.parent) rec.rig.root.parent.remove(rec.rig.root);
        } catch (e) {}
        try {
          if (rec.rig && rec.rig.dispose) rec.rig.dispose();
        } catch (e) {}
        rec.rig = built;
        try {
          built.root.userData.__mpRemote = true;
          built.root.visible = vis;
        } catch (e) {}
        try {
          if (scene) scene.add(built.root);
        } catch (e) {}
        try {
          if (ch.weapon || prev.weapon) built.setWeapon(ch.weapon || prev.weapon);
        } catch (e) {}
      }
    } else if (rec.rig && ch.weapon) {
      try {
        rec.rig.setWeapon(ch.weapon);
      } catch (e) {}
    }
    rec.char = {
      id: newId || prev.id || "dell",
      color: ch.color || prev.color || 0,
      weapon: ch.weapon || prev.weapon || null
    };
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
    dropFlash(rec);
  }

  function clearRemotes() {
    Array.from(remotes.keys()).forEach(removeRemote);
  }

  /* Where the lobby group stands. The game's menus are already a 3D scene with
   * its own cast of characters, so we anchor on whichever rig the game is
   * animating closest to the camera and step a little toward the camera — that
   * keeps our party in view and out of the menu cast's way. */
  function lobbyCenter() {
    var ax = 0;
    var ay = 0;
    var az = 0;
    if (selfRig && selfRig.root && selfRig.root.position) {
      ax = selfRig.root.position.x;
      ay = selfRig.root.position.y;
      az = selfRig.root.position.z;
    } else if (cam && cam.position && isFinite(cam.position.x)) {
      var f = camForward();
      ax = cam.position.x + f.x * 3;
      az = cam.position.z + f.z * 3;
      ay = cam.position.y - 1.4;
    } else {
      return null;
    }
    if (cam && cam.position && isFinite(cam.position.x)) {
      var tx = cam.position.x - ax;
      var tz = cam.position.z - az;
      var tl = Math.sqrt(tx * tx + tz * tz);
      if (tl > 0.001) {
        ax += (tx / tl) * 1.2;
        az += (tz / tl) * 1.2;
      }
    }
    var r = camRight();
    return { x: ax, y: ay, z: az, rx: r.x, rz: r.z };
  }

  function camRight() {
    var rx = 1;
    var rz = 0;
    try {
      var e = cam.matrixWorld.elements; /* column-major: first column = right */
      rx = e[0];
      rz = e[2];
    } catch (err) {}
    var len = Math.sqrt(rx * rx + rz * rz) || 1;
    return { x: rx / len, z: rz / len };
  }

  function camForward() {
    var fx = 0;
    var fz = -1;
    try {
      var e = cam.matrixWorld.elements; /* third column = the camera's +Z, which
                                         * points away from where it looks */
      fx = -e[8];
      fz = -e[10];
    } catch (err) {}
    var len = Math.sqrt(fx * fx + fz * fz) || 1;
    return { x: fx / len, z: fz / len };
  }

  function camOk() {
    return !!(cam && cam.position && isFinite(cam.position.x) && isFinite(cam.position.y));
  }

  function faceCamera(root) {
    if (!camOk() || !root || !root.position) return;
    try {
      root.rotation.y = Math.atan2(cam.position.x - root.position.x, cam.position.z - root.position.z);
    } catch (e) {}
  }

  /* Park an avatar in the lobby line: slot 0 is the middle (that is you), then
   * friends alternate left and right, 1.5 m apart. */
  function lobbySlot(root, index) {
    var c = lobbyCenter();
    if (!c || !root || !root.position) return false;
    var side = index % 2 === 0 ? -1 : 1;
    var slot = index === 0 ? 0 : Math.floor((index - 1) / 2) + 1;
    var dist = LOBBY_GAP * slot;
    var p = root.position;
    p.x = c.x + c.rx * dist * side;
    p.z = c.z + c.rz * dist * side;
    p.y = c.y;
    faceCamera(root);
    return true;
  }

  function lobbyPlace(rec, index) {
    if (!rec || !rec.rig) return false;
    return lobbySlot(rec.rig.root, index + 1);
  }

  /* ---------------------------------------------------- your lobby avatar */

  function previewState() {
    var st = {};
    for (var q in IDLE) st[q] = IDLE[q];
    st.holdGun = true; /* standing ready, weapon lowered — like the menu cast */
    return st;
  }

  function setPreview(ch, name) {
    if (!CS || !scene) return false;
    var id = (ch && ch.id) || "dell";
    var color = ch && typeof ch.color === "number" && ch.color ? ch.color : 12073019;
    var weapon = ch && ch.weapon ? String(ch.weapon) : null;
    if (previewRec && previewRec.sig === id + "|" + color + "|" + weapon) {
      if (name) setName(previewRec, name);
      return true;
    }
    dropPreview();
    var rig = buildRig({ id: id, color: color, weapon: weapon });
    if (!rig || !rig.root) return false;
    try {
      rig.root.userData.__mpRemote = true;
      rig.root.userData.preview = true; /* full detail, and never "the player" */
    } catch (e) {}
    try {
      rig.root.traverse(function (o) {
        o.castShadow = true;
      });
    } catch (e) {}
    var rec = {
      id: "__preview__",
      rig: rig,
      name: name || "คุณ",
      sub: "",
      char: { id: id, color: color, weapon: weapon },
      sig: id + "|" + color + "|" + weapon,
      tx: null,
      tRy: 0,
      st: null,
      glide: 0,
      tag: makeTag(name || "คุณ"),
      seen: performance.now()
    };
    try {
      if (weapon) rig.setWeapon(weapon);
    } catch (e) {}
    try {
      scene.add(rig.root);
    } catch (e) {}
    previewRec = rec;
    return true;
  }

  function dropPreview() {
    if (!previewRec) return;
    var rec = previewRec;
    previewRec = null;
    try {
      if (rec.rig && rec.rig.root && rec.rig.root.parent) rec.rig.root.parent.remove(rec.rig.root);
    } catch (e) {}
    try {
      if (rec.rig && rec.rig.dispose) rec.rig.dispose();
    } catch (e) {}
    try {
      if (rec.tag && rec.tag.parentNode) rec.tag.parentNode.removeChild(rec.tag);
    } catch (e) {}
    dropFlash(rec);
  }

  function orderedIds() {
    return Array.from(remotes.keys()).sort();
  }

  function placeTag(rec, show, w, h) {
    var el = rec.tag;
    if (!el) return;
    if (!show || !cfg.tags || !rec.rig || !rec.rig.root || (rec.npc && !cfg.tags)) {
      el.style.display = "none";
      return;
    }
    var v;
    try {
      v = rec.rig.root.position.clone();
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
      dist = rec.rig.root.position.distanceTo(cam.position);
    } catch (e) {}
    el.style.display = "block";
    el.style.left = (v.x * 0.5 + 0.5) * w + "px";
    el.style.top = (-v.y * 0.5 + 0.5) * h + "px";
    el.style.opacity = dist > 70 ? "0" : dist > 45 ? "0.5" : "0.95";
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
      setFlash(rec);
      dressKit(rig);
      /* Only show co-op avatars once the local player is really there — during a
       * loading screen no playable rig is animated and the scene is not ours. */
      var show = !!selfRig || (lobby && !!cam);
      try {
        rig.root.visible = show;
      } catch (e) {}

      /* name tag */
      placeTag(rec, show && (lobby || !!rec.tx), w, h);
    });

    /* your own character, standing in the middle of the lobby line */
    if (previewRec && previewRec.rig && previewRec.rig.root) {
      var proot = previewRec.rig.root;
      if (proot.parent !== scene) {
        try {
          scene.add(proot);
        } catch (e) {}
      }
      dressKit(previewRec.rig);
      if (lobby) {
        lobbySlot(proot, 0);
        var pst = previewState();
        pst.t = clock;
        try {
          previewRec.rig.update(dt, pst);
        } catch (e) {}
      }
      try {
        proot.visible = lobby && !!cam;
      } catch (e) {}
      placeTag(previewRec, lobby && !!cam, w, h);
    }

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

      /* the gear + mover belong to EVERY screen, room or not */
      if (!gearEl && document.body) ensureSettings();
      applySavedPositions(nowMs);
      if (nowMs - lastPauseDress > 250) {
        lastPauseDress = nowMs;
        dressPauseMenu();
        scanLayoutEditor();
      }
      if (enabled) {
        if (!cam || !scene || !CS) refreshHooks();
        if (CS && cam && scene) {
          var self = pickSelf();
          selfRig = self ? self.rig : null;
          if (selfRig) dressKit(selfRig);
          if (self) sendSelf(nowMs, self);
          checkScreen(nowMs);
          updateRemotes(dt, nowMs);
          if (coOp) {
            if (screen === "playing") {
              prevPlaying = true;
              if (!alliesArr && !pushWatch) installPushWatch();
              watchGame();
              shotBudget = 4;
              if (gameRef) {
                wrapSpawns(gameRef);
                wrapTracer(gameRef);
              }
              parkAllies();
              followTime(nowMs); /* write first … */
              sendTime(nowMs); /* … so the host's snapshot is never stale */
              enemySync(nowMs);
              if (gameRef && typeof gameRef.abilityCd === "number") {
                if (lastAbilCd >= 0 && gameRef.abilityCd > lastAbilCd + 2) {
                  var ab = gameRef.pBody && gameRef.pBody.pos;
                  if (ab) {
                    post({ t: "mp-fx", k: "abil", p: [ab.x, ab.y, ab.z] });
                    drawFx("abil", [ab.x, ab.y, ab.z]); /* and on our own screen */
                  }
                }
                lastAbilCd = gameRef.abilityCd;
              }
              fireSync(nowMs);
              updateGlows(ownFires, "own");
              flickerGlows();
              npcSync(nowMs);
              mountSync(nowMs, window.innerWidth || 1280, window.innerHeight || 720);
              tidyPickups(nowMs);
              voteTick(nowMs);
            } else {
              clearSlotLabels();
              if (prevPlaying) {
                /* a finished run: the next one gets a fresh squad and a fresh
                 * engine instance, so drop the old handles and re-arm */
                prevPlaying = false;
                releaseAllies();
                stopPushWatch();
                alliesArr = null;
                gameRef = null;
                hostTime = null;
                mpSeq = 0;
                lastAlive.clear();
                seqSnap.clear();
                enSnaps.clear();
                enListAt = 0;
              }
              /* arm the squad watch long before the run starts, so the push
               * can never happen behind our back during a loading screen */
              if (!alliesArr && !pushWatch) installPushWatch();
            }
          }
          updateFx();
          clockTick(nowMs);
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
          post({
            t: "mp-ready",
            hooks: !!(CS && cam && scene),
            screen: screen,
            camOk: camOk()
          });
          break;
        case "mp-disable":
          enabled = false;
          coOp = false;
          prevPlaying = false;
          clockIsHost = false;
          hostTime = null;
          gameRef = null;
          myVote = 0;
          voteId = -1;
          voteMap = new Map();
          if (voteBtn) voteBtn.style.display = "none";
          clearSlotLabels();
          foreignGlows.forEach(function (m) {
            try {
              if (m.parent) m.parent.remove(m);
            } catch (e) {}
          });
          foreignGlows.clear();
          lastAbilCd = -1;
          remotes.forEach(function (rc, id) {
            if (rc.npc) removeRemote(id);
          });
          mpSeq = 0;
          lastAlive.clear();
          seqSnap.clear();
          enSnaps.clear();
          clockCleanup();
          clearRemotes();
          dropPreview();
          stopPushWatch();
          releaseAllies();
          clearFx();
          menuUiWant = false;
          setMenuUi(false);
          scores.clear();
          lastCharSig = "";
          break;
        case "mp-clockrole":
          clockIsHost = !!d.host;
          /* Discard any snapshot from a previous host before adopting the new
           * deterministic room leader. The new host sends immediately. */
          hostTime = null;
          hostTimeAt = 0;
          lastTimePost = 0;
          clockCleanup();
          break;
        case "mp-clockset":
          clockLeft = typeof d.left === "number" && d.left >= 0 ? d.left : -1;
          clockLeftAt = performance.now();
          break;
        case "mp-fx":
          if (coOp) drawFx(d.k, d.p);
          break;
        case "mp-fxself":
          /* our own spark, drawn locally too so both ends see the same hit */
          drawFx(d.k, d.p);
          break;
        case "mp-fire":
          updateGlows(Array.isArray(d.list) ? d.list : [], "peer");
          break;
        case "mp-skipexec":
          if (gameRef) {
            executeSkip(gameRef);
            skipGrace = performance.now() + 3000;
          }
          break;
        case "mp-npc":
          if (Array.isArray(d.list) && !clockIsHost) updateNpcs(d.list);
          break;
        case "mp-mount":
          if (gameRef && gameRef.mounts && Array.isArray(d.m)) {
            for (var mi = 0; mi < d.m.length && mi < gameRef.mounts.length; mi++) {
              var moI = gameRef.mounts[mi];
              if (!moI || !Array.isArray(d.m[mi])) continue;
              var wantI = !!d.m[mi][0];
              if (wantI && !moI.built) {
                try {
                  gameRef.buildSentryFree(mi, d.m[mi][1] || 150);
                  moI.__mpFromPeer = true;
                } catch (e) {}
              } else if (!wantI && moI.built && moI.__mpFromPeer) {
                try {
                  if (moI.group && moI.group.parent) moI.group.parent.remove(moI.group);
                } catch (e) {}
                moI.group = null;
                moI.built = false;
                moI.hp = 0;
                moI.__mpFromPeer = false;
              }
            }
          }
          break;
        case "mp-shot":
          if (Array.isArray(d.a) && Array.isArray(d.b)) {
            spawnShotAB(d.a[0], d.a[1], d.a[2], d.b[0], d.b[1], d.b[2]);
          }
          break;
        case "mp-en":
          if (Array.isArray(d.list)) {
            enSnaps = new Map();
            for (var ei = 0; ei < d.list.length; ei++) {
              var row = d.list[ei];
              if (Array.isArray(row) && row.length >= 5) enSnaps.set(row[0], row);
            }
            enListAt = performance.now();
          }
          break;
        case "mp-vote":
          if (typeof d.vid === "number") {
            voteMap.set(d.peer, { vid: d.vid, v: !!d.v });
          }
          break;
        case "mp-peers":
          peerCount = d.n | 0;
          break;
        case "mp-kill":
          if (gameRef && gameRef.enemies && typeof d.seq === "number") {
            var kHit = null;
            for (var ki = 0; ki < gameRef.enemies.length; ki++) {
              var ke = gameRef.enemies[ki];
              if (!ke || ke.dead || (typeof ke.hp === "number" && ke.hp <= 0)) continue;
              if (ke.__mpSeq === d.seq) {
                kHit = ke;
                break;
              }
            }
            if (!kHit && d.kind && Array.isArray(d.p)) {
              var kBest = 6;
              for (var kj = 0; kj < gameRef.enemies.length; kj++) {
                var ke2 = gameRef.enemies[kj];
                if (!ke2 || ke2.dead || (typeof ke2.hp === "number" && ke2.hp <= 0)) continue;
                if (String(ke2.kind || (ke2.def && ke2.def.id) || "") !== d.kind) continue;
                var kp = enemyPos(ke2);
                if (!kp) continue;
                var kd = Math.hypot(kp.x - d.p[0], kp.z - d.p[2]);
                if (kd < kBest) {
                  kBest = kd;
                  kHit = ke2;
                }
              }
            }
            if (kHit) {
              kHit.hp = 0;
              lastAlive.set(kHit.__mpSeq, false);
              var kp2 = enemyPos(kHit);
              if (kp2) drawFx("poof", [kp2.x, kp2.y, kp2.z]);
            } else if (Array.isArray(d.p)) {
              drawFx("poof", d.p);
            }
          }
          break;
        case "mp-timeset":
          if (typeof d.h === "number" && typeof d.rt === "number") {
            hostTime = {
              h: d.h,
              rt: d.rt,
              cd: typeof d.cd === "number" ? d.cd : 0,
              wv: d.wv | 0,
              wt: typeof d.wt === "number" ? d.wt : 0,
              ph: typeof d.ph === "string" ? d.ph : "prep"
            };
            var receivedAt = performance.now();
            if (typeof d.at === "number" && isFinite(d.at)) {
              var packetAge = Date.now() - d.at;
              /* Avoid poisoning the monotonic clock if a peer has a bad wall clock. */
              if (isFinite(packetAge) && packetAge >= 0 && packetAge <= 5000) {
                receivedAt -= packetAge;
              }
            }
            hostTimeAt = receivedAt;
          }
          break;
        case "mp-coop":
          coOp = !!d.on;
          if (!coOp) {
            hostTime = null;
            gameRef = null;
            myVote = 0;
            voteId = -1;
            voteMap = new Map();
            if (voteBtn) voteBtn.style.display = "none";
            remotes.forEach(function (r) {
              dropFlash(r);
            });
          }
          if (!coOp) {
            stopPushWatch();
            releaseAllies();
            clearFx();
          }
          break;
        case "mp-lobby":
          menuUiWant = !!d.hide;
          post({ t: "mp-lobby-result", ok: setMenuUi(menuUiWant), screen: detectScreen() });
          break;
        case "mp-preview":
          post({ t: "mp-preview-result", ok: setPreview(d.char, d.name) });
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
            rec.f = !!d.f;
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
          post({ t: "mp-screen", screen: detectScreen(), camOk: camOk() });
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
    /* capture phase, so these run before the game's own handlers */
    try {
      window.addEventListener("pointerlockchange", onLockChange, true);
      document.addEventListener("mousemove", onLookMove, true);
      document.addEventListener("mousedown", onRelockDown, true);
    } catch (e) {}
    requestAnimationFrame(frame);
    post({ t: "mp-bridge-loaded" });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
