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
