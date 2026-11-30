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

})();
