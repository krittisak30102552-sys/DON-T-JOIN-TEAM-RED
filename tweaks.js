/* Small quality-of-life tweaks injected into the game iframe alongside i18n.js
 * and mp-bridge.js. Nothing here touches game.html itself. */
(function () {
  "use strict";

  /* L = release the mouse.
   *
   * The game only offers ESC for this, which also opens the pause menu in most
   * browsers' pointer-lock flow. L is not bound to anything in the game bundle
   * (verified: zero "KeyL" references), so it is safe to take. */
  function releaseMouse() {
    try {
      if (document.exitPointerLock) document.exitPointerLock();
    } catch (e) {}
  }

  function isTyping(t) {
    if (!t) return false;
    var tag = t.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!t.isContentEditable;
  }

  /* Keep the embedded game on the phone's real viewport. After a forced
   * orientation change, ask the game to recalculate its canvas dimensions. */
  function fitGameViewport() {
    var meta = document.querySelector('meta[name="viewport"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "viewport";
      document.head.appendChild(meta);
    }
    meta.setAttribute(
      "content",
      "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover"
    );
    document.documentElement.style.width = "100%";
    document.documentElement.style.height = "100%";
    document.documentElement.style.overflow = "hidden";
    if (document.body) {
      document.body.style.width = "100%";
      document.body.style.height = "100%";
      document.body.style.margin = "0";
      document.body.style.overflow = "hidden";
    }
  }

  fitGameViewport();
  document.addEventListener("DOMContentLoaded", fitGameViewport, { once: true });
  window.addEventListener("load", fitGameViewport, { once: true });
  window.addEventListener("orientationchange", function () {
    window.setTimeout(function () {
      fitGameViewport();
      window.dispatchEvent(new Event("resize"));
    }, 300);
  });
  window.addEventListener("resize", fitGameViewport);

  document.addEventListener(
    "keydown",
    function (e) {
      if (e.code !== "KeyL" || e.repeat) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (isTyping(e.target)) return;
      releaseMouse();
    },
    true
  );

  /* Drag-and-save editor for HUD panels, minimap and touch action buttons. */
  function installHudEditor() {
    if (document.getElementById("djtr-hud-editor")) return;
    var key = "djtr_hud_layout_v2_" + (window.matchMedia("(pointer: coarse)").matches ? "mobile" : "desktop"), layout = {};
    try { layout = JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch (e) {}
    var active = false, selected = null, start = null;
    var css = document.createElement("style");
    css.textContent = ".djtr-editable{outline:2px dashed #fbbf24!important;outline-offset:3px!important;cursor:move!important;touch-action:none!important}#djtr-hud-editor{position:fixed;z-index:2147483647;left:50%;bottom:64px;transform:translateX(-50%);display:none;align-items:center;gap:7px;flex-wrap:wrap;max-width:calc(100vw - 18px);padding:9px;background:#111e;border:1px solid #fbbf24;border-radius:12px;color:white;font:500 12px 'Kanit',sans-serif;box-shadow:0 4px 20px #0009}#djtr-hud-editor button{padding:8px 11px;border:0;border-radius:7px;background:#7f1d1d;color:white;font:600 12px 'Kanit',sans-serif}#djtr-hud-editor input{width:72px}";
    document.head.appendChild(css);
    var bar = document.createElement("div");
    bar.id = "djtr-hud-editor";
    bar.innerHTML = '<span>ลากย้ายปุ่ม แผนที่ และแผง HUD ได้</span><label>ขนาด <input id="djtr-edit-size" type="range" min=".6" max="1.6" step=".05" value="1"></label><button id="djtr-edit-reset">รีเซ็ต</button><button id="djtr-edit-done">บันทึก / เสร็จ</button>';
    document.body.appendChild(bar);
    function targets() {
      var selector = "button,[role='button'],[class*='hud'],[class*='minimap'],[class*='map'],[class*='panel'],[class*='weapon'],[class*='touch'],[class*='control'],[class*='room'],[class*='action']";
      return Array.from(document.querySelectorAll(selector)).filter(function (el) {
        if (!(el instanceof HTMLElement) || bar.contains(el) || el.closest("#djtr-hud-editor")) return false;
        var rect = el.getBoundingClientRect(), style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0;
      });
    }
    function idFor(el, i) {
      if (!el.dataset.djtrHudId) {
        var cls = String(el.className || el.tagName).replace(/[^a-z0-9_-]/gi, "").slice(0, 36);
        el.dataset.djtrHudId = "hud-" + cls + "-" + i;
      }
      return el.dataset.djtrHudId;
    }
    function apply(el, id) {
      var p = layout[id];
      if (!p) return;
      el.style.setProperty("position", "fixed", "important");
      el.style.setProperty("left", p.x + "%", "important");
      el.style.setProperty("top", p.y + "%", "important");
      el.style.setProperty("right", "auto", "important");
      el.style.setProperty("bottom", "auto", "important");
      el.style.setProperty("transform", "translate(-50%,-50%)", "important");
      el.style.setProperty("scale", String(p.s || 1), "important");
      el.style.setProperty("z-index", "40", "important");
    }
    function refresh() {
      targets().forEach(function (el, i) {
        var id = idFor(el, i);
        apply(el, id);
        el.classList.toggle("djtr-editable", active);
      });
    }
    function save() { try { localStorage.setItem(key, JSON.stringify(layout)); } catch (e) {} }
    function open() { active = true; bar.style.display = "flex"; refresh(); }
    function close() { active = false; selected = null; start = null; refresh(); bar.style.display = "none"; save(); }
    bar.querySelector("#djtr-edit-done").onclick = close;
    bar.querySelector("#djtr-edit-reset").onclick = function () {
      layout = {};
      try { localStorage.removeItem(key); } catch (e) {}
      targets().forEach(function (el) {
        ["position","left","top","right","bottom","transform","scale","z-index"].forEach(function (name) { el.style.removeProperty(name); });
      });
      refresh();
    };
    bar.querySelector("#djtr-edit-size").oninput = function (ev) {
      if (!selected) return;
      var id = selected.dataset.djtrHudId;
      layout[id] = layout[id] || { x: 50, y: 50, s: 1 };
      layout[id].s = Number(ev.target.value);
      apply(selected, id);
      save();
    };
    window.addEventListener("message", function (ev) {
      if (ev.source !== window.parent || !ev.data || ev.data.t !== "djtr-open-hud-editor") return;
      if (active) close(); else open();
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.code !== "Escape" || ev.repeat || isTyping(ev.target)) return;
      window.parent.postMessage({ t: "djtr-parent-layout-toggle" }, "*");
      if (active) close(); else open();
    }, true);
    document.addEventListener("pointerdown", function (ev) {
      if (!active || bar.contains(ev.target)) return;
      var el = ev.target.closest(".djtr-editable");
      if (!el) return;
      ev.preventDefault(); ev.stopPropagation();
      selected = el;
      var id = el.dataset.djtrHudId, rect = el.getBoundingClientRect();
      var p = layout[id] || { x: (rect.left + rect.width / 2) / innerWidth * 100, y: (rect.top + rect.height / 2) / innerHeight * 100, s: 1 };
      layout[id] = p;
      start = { id: id, x: ev.clientX, y: ev.clientY, px: p.x, py: p.y };
      bar.querySelector("#djtr-edit-size").value = p.s || 1;
      try { el.setPointerCapture(ev.pointerId); } catch (e) {}
    }, true);
    document.addEventListener("pointermove", function (ev) {
      if (!active || !start || !selected) return;
      var p = layout[start.id];
      p.x = Math.max(2, Math.min(98, start.px + (ev.clientX - start.x) / innerWidth * 100));
      p.y = Math.max(3, Math.min(97, start.py + (ev.clientY - start.y) / innerHeight * 100));
      apply(selected, start.id);
    }, true);
    document.addEventListener("pointerup", function () { if (start) { save(); start = null; } }, true);
    new MutationObserver(refresh).observe(document.body, { childList: true, subtree: true });
    refresh();
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",installHudEditor,{once:true});else installHudEditor();

  /* Remove the legacy pause-menu Settings / Graphics entry.
   * The pause menu itself and its other actions remain owned by the original game. */
  function removeLegacyPauseSettings() {
    var labels = ["ตั้งค่า/กราฟิก", "ตั้งค่า", "กราฟิก", "settings", "graphics", "options"];
    function textOf(el) {
      return String(el && (el.innerText || el.textContent) || "").replace(/\\s+/g, " ").trim().toLowerCase();
    }
    function inPauseMenu(el) {
      var node = el;
      for (var depth = 0; node && depth < 7; depth++, node = node.parentElement) {
        var t = textOf(node);
        var cls = String(node.className || "").toLowerCase();
        if (/pause|paused|pause-menu/.test(cls) || t.indexOf("หยุดเกมชั่วคราว") !== -1 || t.indexOf("paused") !== -1) return true;
      }
      return false;
    }
    function clean() {
      Array.from(document.querySelectorAll("button,[role='button'],a,[class*='menu']")).forEach(function (el) {
        if (!(el instanceof HTMLElement) || !inPauseMenu(el)) return;
        var label = textOf(el);
        if (!label || label.length > 48) return;
        if (labels.some(function (word) { return label === word.toLowerCase() || label.indexOf(word.toLowerCase()) !== -1; })) el.remove();
      });
    }
    clean();
    new MutationObserver(clean).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", removeLegacyPauseSettings, { once: true });
  else removeLegacyPauseSettings();

})();
