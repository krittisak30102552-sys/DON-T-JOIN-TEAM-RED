/* Thai / English runtime translator for "Don't Join Team RED — Base Gorge: Survival".
 * Translates every visible DOM text node using a dictionary (window.__I18N_DICT),
 * so the original game code (map, buildings, systems) stays untouched. */
(function () {
  "use strict";
  var KEY = "djtr_lang";
  var lang = "th";
  try {
    lang = localStorage.getItem(KEY) || "th";
  } catch (e) {}
  if (lang !== "th" && lang !== "en") lang = "th";
  window.__lang = function () {
    return lang;
  };

  /* ---------- dictionary ---------- */
  var exact = new Map();
  var phrases = [];
  (window.__I18N_DICT || "").split("\n").forEach(function (line) {
    var i = line.indexOf(" => ");
    if (i < 1) return;
    var k = line.slice(0, i).replace(/\\n/g, "\n").trim();
    var v = line.slice(i + 4).replace(/\\n/g, "\n").trim();
    if (!k || !v) return;
    exact.set(k.toLowerCase(), v);
  });
  function esc(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  exact.forEach(function (v, k) {
    if (k.length < 3 || /\n/.test(k)) return;
    var re = null;
    try {
      re = new RegExp("(?<![A-Za-z])" + esc(k) + "(?![A-Za-z])", "gi");
    } catch (e) {
      try {
        re = new RegExp("\\b" + esc(k) + "\\b", "gi");
      } catch (e2) {}
    }
    if (re) phrases.push({ k: k, v: v, re: re });
  });
  phrases.sort(function (a, b) {
    return b.k.length - a.k.length;
  });

  function lookup(s) {
    var v = exact.get(s.toLowerCase());
    return v === undefined ? null : v;
  }
  function sub(s) {
    return tr(s);
  }

  /* ---------- patterns for dynamic strings ---------- */
  var P = [
    [/^WAVE (\d+) STARTED$/i, function (m) { return "เริ่มคลื่นที่ " + m[1]; }],
    [/^WAVE (\d+)$/i, function (m) { return "คลื่นที่ " + m[1]; }],
    [/^NEXT WAVE (\d+) IN (.+)$/i, function (m) { return "คลื่นที่ " + m[1] + " จะมาใน " + m[2]; }],
    [/^DEFEND THE GORGE — (\d+) REMAINING$/i, function (m) { return "ปกป้องหุบเขา — เหลืออีก " + m[1]; }],
    [/^CHAPTER (\d+) COMPLETE$/i, function (m) { return "จบบทที่ " + m[1]; }],
    [/^CHAPTER (\d+): Night falls again\. The sounds in the forest get closer\.$/i, function (m) { return "บทที่ " + m[1] + ": ค่ำคืนมาเยือนอีกครั้ง เสียงในป่าเข้ามาใกล้เข้ามาทุกที"; }],
    [/^(.+) — BOSS ENCOUNTER$/i, function (m) { return sub(m[1]) + " — ศึกบอส"; }],
    [/^(.+) DEFEATED$/i, function (m) { return "ปราบ " + sub(m[1]) + " สำเร็จ"; }],
    [/^(.+) REVEALED$/i, function (m) { return sub(m[1]) + " เผยตัวแล้ว"; }],
    [/^(.+) UNLOCKED$/i, function (m) { return "ปลดล็อก " + sub(m[1]) + " แล้ว"; }],
    [/^(.+) HAS FALLEN$/i, function (m) { return sub(m[1]) + " ล้มลงแล้ว"; }],
    [/^(.+) UPGRADED \+(\d+)$/i, function (m) { return "อัปเกรด " + sub(m[1]) + " +" + m[2]; }],
    [/^(.+) ADDED TO LOADOUT$/i, function (m) { return "เพิ่ม " + sub(m[1]) + " เข้าชุดอาวุธ"; }],
    [/^CRAFTED (.+) x(\d+)$/i, function (m) { return "ประกอบ " + sub(m[1]) + " x" + m[2]; }],
    [/^CRAFTED (.+)$/i, function (m) { return "ประกอบ " + sub(m[1]); }],
    [/^TREATED (.+)$/i, function (m) { return "รักษา " + sub(m[1]); }],
    [/^USED (.+)$/i, function (m) { return "ใช้ " + sub(m[1]); }],
    [/^Killed by (.+)$/, function (m) { return "ถูก" + sub(m[1]) + "ฆ่าตาย"; }],
    [/^SLEPT (\d+) HOURS$/i, function (m) { return "นอนหลับ " + m[1] + " ชั่วโมง"; }],
    [/^\[E\] SEARCH (.+)$/i, function (m) { return "[E] ค้นหา " + sub(m[1]); }],
    [/^\[E\] TALK TO (.+)$/i, function (m) { return "[E] พูดคุยกับ " + m[1]; }],
    [/^\[E\] TREAT (.+) \(BANDAGE\)$/i, function (m) { return "[E] รักษา " + m[1] + " (ผ้าพันแผล)"; }],
    [/^\[E\] BUILD SENTRY \((.+)\)$/i, function (m) { return "[E] สร้างป้อมปืน (" + sub(m[1]) + ")"; }],
    [/^\[E\] REPAIR SENTRY \((.+)\)$/i, function (m) { return "[E] ซ่อมป้อมปืน (" + sub(m[1]) + ")"; }],
    [/^\[E\] SENTRY OK \((.+)\)$/i, function (m) { return "[E] ป้อมปืนปกติ (" + sub(m[1]) + ")"; }],
    [/^RADIO: (.+)$/i, function (m) { return "วิทยุ: " + sub(m[1]); }],
    [/^GHOULS APPROACHING FROM (.+)$/i, function (m) { return "กูลกำลังมาจาก" + sub(m[1]); }],
    [/^SENTRY AT (.+) DESTROYED$/i, function (m) { return "ป้อมปืนที่" + sub(m[1]) + "ถูกทำลาย"; }],
    [/^NEED (\d+) SCRAP$/i, function (m) { return "ต้องการเศษเหล็ก " + m[1]; }],
    [/^ONLINE (\d+)%$/i, function (m) { return "ออนไลน์ " + m[1] + "%"; }],
    [/^TOTAL DEFENSE (\d+) · CARRY (.+)$/i, function (m) { return "เกราะรวม " + m[1] + " · แบกได้ " + m[2]; }],
    [/^(.+) · DEFENSE (\d+)$/i, function (m) { return sub(m[1]) + " · เกราะ " + m[2]; }]
  ];

  var cache = new Map();
  function tr(s) {
    if (!/[A-Za-z]/.test(s)) return s;
    var hit = cache.get(s);
    if (hit !== undefined) return hit;
    var m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
    var core = m[2];
    if (!core) return s;
    var out = lookup(core);
    if (out === null) {
      for (var i = 0; i < P.length; i++) {
        var mm = core.match(P[i][0]);
        if (mm) {
          out = P[i][1](mm);
          break;
        }
      }
    }
    if (out === null) {
      out = core;
      for (var j = 0; j < phrases.length; j++) {
        var ph = phrases[j];
        ph.re.lastIndex = 0;
        if (ph.re.test(out)) {
          ph.re.lastIndex = 0;
          out = out.replace(ph.re, ph.v);
        }
      }
    }
    var res = m[1] + out + m[3];
    if (cache.size > 6000) cache.clear();
    cache.set(s, res);
    return res;
  }
  window.__tr = tr;
  window.__trSign = function (s) {
    if (lang !== "th" || !s) return s;
    var o = lookup(String(s).trim());
    return o === null ? tr(String(s)) : o;
  };

  /* ---------- DOM translation ---------- */
  var store = new WeakMap(); // text node -> { src, out }
  function doText(node) {
    var v = node.nodeValue;
    if (!v) return;
    var rec = store.get(node);
    if (rec && v === rec.out) {
      if (lang !== "th") {
        node.nodeValue = rec.src;
        store.delete(node);
      }
      return;
    }
    if (rec) store.delete(node);
    if (lang !== "th") return;
    var out = tr(v);
    if (out !== v) {
      store.set(node, { src: v, out: out });
      node.nodeValue = out;
    }
  }
  var ATTRS = ["title", "placeholder", "aria-label"];
  var attrStore = new WeakMap();
  function doAttrs(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      if (!el.hasAttribute || !el.hasAttribute(a)) continue;
      var v = el.getAttribute(a);
      var rec = attrStore.get(el) || {};
      if (rec[a] && rec[a].out === v) {
        if (lang !== "th") {
          el.setAttribute(a, rec[a].src);
          delete rec[a];
        }
        continue;
      }
      if (lang !== "th") continue;
      var o = tr(v);
      if (o !== v) {
        rec[a] = { src: v, out: o };
        attrStore.set(el, rec);
        el.setAttribute(a, o);
      }
    }
  }
  /* Subtrees marked with data-i18n-skip hold user-generated text (player names,
   * chat, the online co-op overlay) that must never be machine translated. */
  function skipped(node) {
    try {
      var el = node.nodeType === 1 ? node : node.parentNode;
      return !!(el && el.closest && el.closest("[data-i18n-skip]"));
    } catch (e) {
      return false;
    }
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) {
      if (!skipped(root)) doText(root);
      return;
    }
    if (root.nodeType !== 1) return;
    var tag = root.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "CANVAS") return;
    if (skipped(root)) return;
    doAttrs(root);
    var tw = document.createTreeWalker(root, 5 /* TEXT | ELEMENT */);
    var n = tw.nextNode();
    while (n) {
      if (n.nodeType === 3) {
        var pt = n.parentNode && n.parentNode.tagName;
        if (pt !== "SCRIPT" && pt !== "STYLE" && !skipped(n)) doText(n);
      } else if (!skipped(n)) doAttrs(n);
      n = tw.nextNode();
    }
  }

  var mo = null;
  function start() {
    var css = document.createElement("style");
    css.textContent =
      "body.lang-th, body.lang-th *:not(canvas){font-family:'Kanit','Noto Sans Thai','Sarabun','Leelawadee UI','Tahoma',sans-serif !important;letter-spacing:.015em !important;}" +
      "body.lang-th .font-display{font-weight:500}" +
      "#__langbtn{position:fixed;left:50%;bottom:6px;transform:translateX(-50%);z-index:2147483647;" +
      "background:rgba(0,0,0,.55);color:#e5e5e5;border:1px solid rgba(255,255,255,.22);border-radius:3px;" +
      "padding:2px 10px;font:500 11px/1.4 'Kanit',sans-serif;cursor:pointer;opacity:.55;pointer-events:auto}" +
      "#__langbtn:hover{opacity:1;background:rgba(150,0,0,.7)}";
    document.head.appendChild(css);
    document.body.classList.toggle("lang-th", lang === "th");
    document.documentElement.lang = lang;

    var btn = document.createElement("button");
    btn.id = "__langbtn";
    btn.type = "button";
    function label() {
      btn.textContent = lang === "th" ? "🌐 ภาษา: ไทย  |  EN  [F2]" : "🌐 Language: EN  |  ไทย  [F2]";
    }
    label();
    function toggle() {
      lang = lang === "th" ? "en" : "th";
      try {
        localStorage.setItem(KEY, lang);
      } catch (e) {}
      document.body.classList.toggle("lang-th", lang === "th");
      document.documentElement.lang = lang;
      label();
      walk(document.body);
    }
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      toggle();
    });
    btn.addEventListener("mousedown", function (e) {
      e.stopPropagation();
    });
    window.addEventListener("keydown", function (e) {
      if (e.code === "F2") {
        e.preventDefault();
        toggle();
      }
    });
    document.body.appendChild(btn);

    mo = new MutationObserver(function (recs) {
      for (var i = 0; i < recs.length; i++) {
        var r = recs[i];
        if (r.type === "characterData") doText(r.target);
        else if (r.type === "attributes") doAttrs(r.target);
        else
          for (var j = 0; j < r.addedNodes.length; j++) {
            var n = r.addedNodes[j];
            if (n.id === "__langbtn") continue;
            walk(n);
          }
      }
    });
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS
    });
    walk(document.body);
    try {
      document.fonts.load("500 20px Kanit", "ก");
      document.fonts.load("bold 54px Kanit", "ก");
    } catch (e) {}
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
