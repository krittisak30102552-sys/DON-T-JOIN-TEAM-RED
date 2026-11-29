import { useEffect, useMemo, useRef } from "react";
// The full original game (Base Gorge map, buildings, systems) — patched build.
import gameHtml from "./game/game.html?raw";
// Thai / English translation layer (runs inside the game frame).
import i18nScript from "./game/i18n.js?raw";
import i18nDict from "./game/i18n-dict.txt?raw";

const FONT_LINK =
  '<link rel="preconnect" href="https://fonts.googleapis.com" />' +
  '<link href="https://fonts.googleapis.com/css2?family=Kanit:wght@300;400;500;600&display=swap" rel="stylesheet" />';

function buildDoc(): string {
  const dict = JSON.stringify(i18nDict).replace(/</g, "\\u003c");
  const inject =
    FONT_LINK +
    "<script>window.__I18N_DICT=" +
    dict +
    ";</script><script>" +
    i18nScript +
    "</script>";
  // function replacer: avoids special "$" patterns in the injected text
  return gameHtml.replace("</head>", () => inject + "</head>");
}

export default function App() {
  const frame = useRef<HTMLIFrameElement>(null);
  const doc = useMemo(buildDoc, []);

  useEffect(() => {
    const focus = () => frame.current?.focus();
    focus();
    window.addEventListener("click", focus);
    return () => window.removeEventListener("click", focus);
  }, []);

  return (
    <iframe
      ref={frame}
      title="อย่าเข้าร่วมทีมแดง — ฐานหุบเขา: เอาชีวิตรอด"
      srcDoc={doc}
      allow="fullscreen; autoplay; pointer-lock; gamepad"
      allowFullScreen
      onLoad={() => frame.current?.focus()}
      style={{
        position: "fixed",
        inset: 0,
        width: "100%",
        height: "100%",
        border: 0,
        background: "#000",
      }}
    />
  );
}
