import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { joinRoom } from "trystero";
// Load the original game, the translation files, the online co-op bridge and
// the small quality-of-life tweaks from the repository root.
import gameHtml from "./game.html?raw";
import i18nScript from "./i18n.js?raw";
import i18nDict from "./i18n-dict.txt?raw";
import mpBridge from "./mp-bridge.js?raw";
import tweaks from "./tweaks.js?raw";
import lobbyBg from "./images/lobby-bg.jpg";

/* Globally unique room namespace for this game. Rooms are discovered through
 * public decentralised relays (no server to host, no accounts, no keys). */
const APP_ID = "djtr-gorge-online.don-t-join-team-red";
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const MAX_PEERS_SHOWN = 8;
const PROFILE_KEY = "djtr_profile_v1";

/* Best-effort public TURN relay. Most pairs connect directly over WebRTC, but
 * players behind carrier NAT (common on mobile networks) need a relay. If this
 * server is unreachable ICE simply falls back to direct candidates. */
const TURN_SERVERS = [
  {
    urls: [
      "turn:openrelay.metered.ca:80",
      "turn:openrelay.metered.ca:443",
      "turn:openrelay.metered.ca:443?transport=tcp",
    ],
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];

type CharDef = {
  id: string;
  name: string;
  cls: string;
  clsTh: string;
  hp: number;
  stam: number;
  speed: number;
  start: string;
  startTh: string;
  melee: string;
  meleeTh: string;
  ability: string;
  abilityTh: string;
  cd: number;
  color: number;
  unlockKey: string;
  unlockTh: string;
  /* the character card in the game's own select screen, in English and in the
   * runtime Thai translation, so the launch can click it either way */
  labels: string[];
};

/* The game's own roster (window.__CS / vg in the bundle). */
const CHARACTERS: CharDef[] = [
  {
    id: "dell", name: "Dell Conagher", cls: "ENGINEER", clsTh: "วิศวกร",
    hp: 100, stam: 100, speed: 1.0, start: "shotgun", startTh: "ลูกซอง", melee: "wrench", meleeTh: "ประแจ",
    ability: "ENGINEERING", abilityTh: "วางป้อมปืน 40 วิ · ซ่อมถูกลง", cd: 45,
    color: 12073019, unlockKey: "free", unlockTh: "", labels: ["DELL CONLAGHER"],
  },
  {
    id: "ludwig", name: "Dr. Ludwig", cls: "MEDIC", clsTh: "แพทย์",
    hp: 90, stam: 95, speed: 1.0, start: "smg", startTh: "เอสเอ็มจี", melee: "scalpel", meleeTh: "มีดผ่าตัด",
    ability: "FIELD MEDICINE", abilityTh: "ฮีล 40 HP ให้ตัวเองและเพื่อนรอบตัว", cd: 28,
    color: 15658734, unlockKey: "free", unlockTh: "", labels: ["DR. LUDWIG", "LUDWIG"],
  },
  {
    id: "mundy", name: "Mundy", cls: "SNIPER", clsTh: "มือสไนเปอร์",
    hp: 85, stam: 100, speed: 1.02, start: "rifle", startTh: "ไรเฟิล", melee: "kukri", meleeTh: "มีดกูครี",
    ability: "MARKED SHOT", abilityTh: "นัดต่อไปแรง x4 ทะลุศัตรู", cd: 20,
    color: 8022586, unlockKey: "free", unlockTh: "", labels: ["MUNDY"],
  },
  {
    id: "pyro", name: "Pyro", cls: "PYRO", clsTh: "ไพโร",
    hp: 100, stam: 105, speed: 1.02, start: "shotgun", startTh: "ลูกซอง", melee: "axe", meleeTh: "ขวาน",
    ability: "FLAME BURST", abilityTh: "พ่นไฟเป็นกรวย · เผาศัตรู", cd: 18,
    color: 13391138, unlockKey: "wave3", unlockTh: "ถึงคลื่น 3 ในโหมดใดก็ได้", labels: ["PYRO", "ไพโร"],
  },
  {
    id: "tavish", name: "Tavish", cls: "DEMOMAN", clsTh: "นักระเบิด",
    hp: 105, stam: 90, speed: 0.98, start: "pistol", startTh: "ปืนพก", melee: "bottle", meleeTh: "ขวด",
    ability: "STICKY BOMB", abilityTh: "ปาระเบิดแปะ แตกใน 1.5 วิ", cd: 14,
    color: 6965802, unlockKey: "kills60", unlockTh: "ฆ่าศัตรูรวม 60 ตัว", labels: ["TAVISH"],
  },
  {
    id: "mikhail", name: "Mikhail", cls: "HEAVY", clsTh: "พลหนัก",
    hp: 160, stam: 85, speed: 0.9, start: "smg", startTh: "เอสเอ็มจี", melee: "fists", meleeTh: "หมัด",
    ability: "IRON RESOLVE", abilityTh: "ลดดาเมจ 60% นาน 8 วิ", cd: 30,
    color: 11154227, unlockKey: "wave5", unlockTh: "ถึงคลื่น 5 ในโหมดใดก็ได้", labels: ["MIKHAIL"],
  },
  {
    id: "spy", name: "Spy", cls: "SPY", clsTh: "สายลับ",
    hp: 80, stam: 100, speed: 1.05, start: "pistol", startTh: "ปืนพก", melee: "knife", meleeTh: "มีด",
    ability: "CLOAK", abilityTh: "ล่องหน 6 วิ · ศัตรูมองไม่เห็น", cd: 26,
    color: 2236979, unlockKey: "boss1", unlockTh: "ฆ่าบอสให้ได้ 1 ตัว", labels: ["SPY", "สายลับ"],
  },
  {
    id: "jeremy", name: "Jeremy", cls: "SCOUT", clsTh: "หน่วยสอดแนม",
    hp: 85, stam: 130, speed: 1.1, start: "shotgun", startTh: "ลูกซอง", melee: "bat", meleeTh: "ไม้เบสบอล",
    ability: "ADRENALINE", abilityTh: "เร็ว x1.5 Stamina ไม่จำกัด 6 วิ", cd: 22,
    color: 12070960, unlockKey: "kills150", unlockTh: "ฆ่าศัตรูรวม 150 ตัว", labels: ["JEREMY"],
  },
  {
    id: "jane", name: "Jane Doe", cls: "SOLDIER", clsTh: "ทหาร",
    hp: 115, stam: 95, speed: 0.98, start: "pistol", startTh: "ปืนพก", melee: "shovel", meleeTh: "พลั่ว",
    ability: "BATTLE CRY", abilityTh: "คลื่นกระแทก + ดาเมจ 25% นาน 10 วิ", cd: 32,
    color: 8930372, unlockKey: "wave8", unlockTh: "ถึงคลื่น 8 ในโหมดใดก็ได้", labels: ["JANE DOE", "JANE"],
  },
];

const CHAR_BY_ID: Record<string, CharDef> = CHARACTERS.reduce((acc, c) => {
  acc[c.id] = c;
  return acc;
}, {} as Record<string, CharDef>);

function charOf(id: string): CharDef {
  return CHAR_BY_ID[id] || CHARACTERS[0];
}

function hex(color: number): string {
  return "#" + (color >>> 0).toString(16).padStart(6, "0");
}

const MODES = [
  {
    id: "story",
    th: "เนื้อเรื่อง",
    labels: ["STORY SURVIVAL", "เอาชีวิตรอดตามเนื้อเรื่อง"],
    desc: "ตามเหตุการณ์ในหุบเขา มีบอสท้ายบท",
  },
  {
    id: "endless",
    th: "ไม่สิ้นสุด",
    labels: ["ENDLESS SURVIVAL", "เอาชีวิตรอดไม่สิ้นสุด"],
    desc: "คลื่นไม่จบ ศัตรูเก่งขึ้นเรื่อย ๆ",
  },
  {
    id: "nightmare",
    th: "ฝันร้าย",
    labels: ["NIGHTMARE MODE", "โหมดฝันร้าย"],
    desc: "โหดสุด ของน้อย ศัตรูฉลาด",
  },
];

/* Menu labels in both the original English and the runtime Thai translation, so
 * the auto-start works whichever language the player is using. */
const CLICK = {
  play: ["PLAY", "เล่น"],
  back: ["BACK", "กลับ", "◀ BACK"],
  character: ["CHARACTER", "ตัวละคร"],
  selectCharacter: ["SELECT CHARACTER", "เลือกตัวละคร"],
};

const FONT_LINK =
  '<link rel="preconnect" href="https://fonts.googleapis.com" />' +
  '<link href="https://fonts.googleapis.com/css2?family=Kanit:wght@300;400;500;600;700&display=swap" rel="stylesheet" />';

function buildDoc(): string {
  const dict = JSON.stringify(i18nDict).replace(/</g, "\\u003c");
  const inject =
    FONT_LINK +
    "<script>window.__I18N_DICT=" +
    dict +
    ";</script><script>" +
    i18nScript +
    "</script><script>" +
    mpBridge +
    "</script><script>" +
    tweaks +
    "</script>";
  return gameHtml.replace("</head>", () => inject + "</head>");
}

type CharInfo = { id: string; color: number; weapon: string | null };
type Peer = { id: string; name: string; charId: string; ready: boolean };
type ChatLine = { id: number; from: string; text: string; mine?: boolean; sys?: boolean };

function randomCode(): string {
  let s = "";
  for (let i = 0; i < 4; i++) s += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return "RED-" + s;
}

function normalizeCode(input: string): string {
  const up = input.trim().toUpperCase().replace(/\s+/g, "");
  const body = up.replace(/[^A-Z0-9]/g, "");
  if (!body) return "";
  return "RED-" + (body.startsWith("RED") ? body.slice(3) : body).slice(0, 10);
}

/* Treat room packets as untrusted input. Keep only finite coordinates and the
 * small set of animation fields consumed by the remote-avatar renderer. */
function boundedNumber(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
    ? value
    : null;
}

function sanitizeRigState(value: unknown): Record<string, number | boolean | string | null> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const result: Record<string, number | boolean | string | null> = {};
  const numeric = ["speed", "aim", "pitch", "attack", "hurt", "dead", "reload", "interact", "talk"];
  const boolean = ["grounded", "crouch", "twoHand", "melee", "holdGun"];
  for (const key of numeric) {
    const n = boundedNumber(source[key], -10000, 10000);
    if (n !== null) result[key] = n;
  }
  for (const key of boolean) {
    if (typeof source[key] === "boolean") result[key] = source[key] as boolean;
  }
  if (typeof source.pose === "string") result.pose = source.pose.slice(0, 48);
  else if (source.pose === null) result.pose = null;
  return result;
}

function sanitizePlayerSnapshot(value: unknown): {
  p: [number, number, number];
  ry: number;
  s?: Record<string, number | boolean | string | null>;
  f?: boolean;
} | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  if (!Array.isArray(source.p) || source.p.length !== 3) return null;
  const x = boundedNumber(source.p[0], -10000, 10000);
  const y = boundedNumber(source.p[1], -10000, 10000);
  const z = boundedNumber(source.p[2], -10000, 10000);
  const ry = boundedNumber(source.ry, -100000, 100000);
  if (x === null || y === null || z === null || ry === null) return null;
  const snapshot: {
    p: [number, number, number];
    ry: number;
    s?: Record<string, number | boolean | string | null>;
    f?: boolean;
  } = { p: [x, y, z], ry };
  const s = sanitizeRigState(source.s);
  if (s) snapshot.s = s;
  if (typeof source.f === "boolean") snapshot.f = source.f;
  else if (source.f === 0 || source.f === 1) snapshot.f = source.f === 1;
  return snapshot;
}

function readStored(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) || fallback;
  } catch (e) {
    return fallback;
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {}
}

/* The game keeps its unlocks and last chosen character in localStorage, and the
 * iframe shares our origin — so the lobby knows what is unlocked, and can even
 * pre-select the character the game's own screen will open on. */
function readProfile(): { unlocked: string[]; lastChar: string } {
  const fallback = { unlocked: ["dell", "ludwig", "mundy"], lastChar: "dell" };
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw);
    return {
      unlocked: Array.isArray(p.unlocked) && p.unlocked.length ? p.unlocked : fallback.unlocked,
      lastChar: typeof p.lastChar === "string" && p.lastChar ? p.lastChar : fallback.lastChar,
    };
  } catch (e) {
    return fallback;
  }
}

function writeLastChar(id: string) {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    const p = raw ? JSON.parse(raw) : {};
    p.lastChar = id;
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch (e) {}
}

export default function App() {
  const frame = useRef<HTMLIFrameElement>(null);
  const uiRef = useRef<HTMLDivElement>(null);
  const doc = useMemo(buildDoc, []);
  useEffect(() => {
    const key = "djtr_outer_ui_layout_v1";
    let layout: Record<string, { x: number; y: number }> = {};
    try { layout = JSON.parse(localStorage.getItem(key) || "{}"); } catch {}
    const launcher = document.createElement("button");
    launcher.textContent = "จัด UI";
    launcher.type = "button";
    launcher.style.cssText = "position:fixed;right:10px;top:10px;z-index:2147483000;background:#7f1d1d;color:white;border:1px solid #fbbf24;border-radius:8px;padding:8px 12px;font-weight:700";
    document.body.appendChild(launcher);
    const bar = document.createElement("div");
    bar.textContent = "ลากปุ่มหยุดเกม / ตั้งค่า / แผงออนไลน์ได้ · แตะเสร็จเมื่อเรียบร้อย";
    bar.style.cssText = "display:none;position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:2147483000;background:#111;color:white;border:1px solid #fbbf24;border-radius:8px;padding:10px;font:12px sans-serif";
    const done = document.createElement("button");
    done.textContent = "เสร็จ";
    done.style.cssText = "margin-left:10px;background:#7f1d1d;padding:5px 9px;border-radius:6px";
    bar.appendChild(done);
    document.body.appendChild(bar);
    let editing = false, drag: { el: HTMLElement; sx: number; sy: number; x: number; y: number; id: string } | null = null;
    const nodes = () => Array.from(document.querySelectorAll<HTMLElement>(".mp-pause,.mp-settings-trigger,.mp-actions,.mp-panel"));
    const save = () => { try { localStorage.setItem(key, JSON.stringify(layout)); } catch {} };
    const apply = () => nodes().forEach((el, i) => {
      const id = el.classList[0] + "-" + i, p = layout[id];
      el.dataset.djtrOuterId = id;
      if (p) {
        el.style.setProperty("position", "fixed", "important");
        el.style.setProperty("left", p.x + "%", "important");
        el.style.setProperty("top", p.y + "%", "important");
        el.style.setProperty("right", "auto", "important");
        el.style.setProperty("bottom", "auto", "important");
      }
      el.style.outline = editing ? "2px dashed #fbbf24" : "";
      el.style.touchAction = editing ? "none" : "";
    });
    const finish = () => { editing = false; drag = null; bar.style.display = "none"; launcher.style.display = "block"; apply(); save(); };
    launcher.onclick = () => { editing = true; launcher.style.display = "none"; bar.style.display = "block"; apply(); };
    done.onclick = finish;
    document.addEventListener("pointerdown", ev => {
      if (!editing || bar.contains(ev.target as Node)) return;
      const el = (ev.target as HTMLElement).closest<HTMLElement>(".mp-pause,.mp-settings-trigger,.mp-actions,.mp-panel");
      if (!el) return;
      ev.preventDefault(); ev.stopPropagation();
      const r = el.getBoundingClientRect(), id = el.dataset.djtrOuterId || el.classList[0];
      const p = layout[id] || { x: (r.left + r.width / 2) / innerWidth * 100, y: (r.top + r.height / 2) / innerHeight * 100 };
      layout[id] = p; drag = { el, sx: ev.clientX, sy: ev.clientY, x: p.x, y: p.y, id };
    }, true);
    document.addEventListener("pointermove", ev => {
      if (!drag) return;
      const p = layout[drag.id];
      p.x = Math.max(1, Math.min(99, drag.x + (ev.clientX - drag.sx) / innerWidth * 100));
      p.y = Math.max(1, Math.min(99, drag.y + (ev.clientY - drag.sy) / innerHeight * 100));
      drag.el.style.setProperty("position", "fixed", "important");
      drag.el.style.setProperty("left", p.x + "%", "important");
      drag.el.style.setProperty("top", p.y + "%", "important");
      drag.el.style.setProperty("right", "auto", "important");
      drag.el.style.setProperty("bottom", "auto", "important");
    }, true);
    document.addEventListener("pointerup", () => { if (drag) { drag = null; save(); } }, true);
    const observer = new MutationObserver(apply);
    observer.observe(document.body, { childList: true, subtree: true });
    apply();
    return () => { observer.disconnect(); launcher.remove(); bar.remove(); };
  }, []);


  const [name, setName] = useState(() => readStored("djtr_mp_name", ""));
  const [codeInput, setCodeInput] = useState("");
  const [room, setRoom] = useState<string | null>(null);
  const [status, setStatus] = useState("ยังไม่เข้าห้อง");
  const [hint, setHint] = useState("");
  const [peers, setPeers] = useState<Peer[]>([]);
  const [chat, setChat] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hooksOk, setHooksOk] = useState(false);
  const [screen, setScreen] = useState("loading");
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState("story");
  const [countdown, setCountdown] = useState(0);
  const [selfId, setSelfId] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [orientationHint, setOrientationHint] = useState("");
  const [profile, setProfile] = useState(() => readProfile());
  const [myChar, setMyChar] = useState(() => readProfile().lastChar);
  const myCharRef = useRef(myChar);

  const roomRef = useRef<any>(null);
  const trRef = useRef<any>(null);
  const pfRef = useRef<any>(null);
  const chatActionRef = useRef<any>(null);
  const goActionRef = useRef<any>(null);
  const wcRef = useRef<any>(null);
  const wtRef = useRef<any>(null);
  const enRef = useRef<any>(null);
  const kdRef = useRef<any>(null);
  const vtRef = useRef<any>(null);
  const shRef = useRef<any>(null);
  const skRef = useRef<any>(null);
  const alRef = useRef<any>(null);
  const mtRef = useRef<any>(null);
  const clkRef = useRef<any>(null);
  const clkPending = useRef<Record<string, number>>({});
  const clkOffset = useRef<Record<string, number>>({});
  const peersRef = useRef<Map<string, Peer>>(new Map());
  const charRef = useRef<CharInfo | null>(null);
  const readyRef = useRef(false);
  const nameRef = useRef("");
  const screenRef = useRef("loading");
  const clickResolvers = useRef<Record<string, (v: { ok: boolean; screen: string }) => void>>({});
  const lineId = useRef(0);
  const lastChatSentAt = useRef(0);
  const logRef = useRef<HTMLDivElement>(null);

  nameRef.current = name.trim() || "ผู้รอดชีวิต";
  readyRef.current = ready;
  screenRef.current = screen;

  /* the game's own menus double as the lobby room; "loading" is neither */
  const inLobby =
    screen === "main" || screen === "mode" || screen === "char" || screen === "panel";
  const myCharDef = charOf(myChar);
  const hostId = useMemo(() => {
    const ids = [selfId, ...peers.map((p) => p.id)].filter(Boolean).sort();
    return ids[0] || "";
  }, [selfId, peers]);
  const hostIdRef = useRef("");
  const selfIdRef = useRef("");
  hostIdRef.current = hostId;
  selfIdRef.current = selfId;
  const iAmHost = !!selfId && hostId === selfId;
  const everyoneReady = peers.length > 0 && peers.every((p) => p.ready) && ready;

  const postToGame = useCallback((msg: unknown) => {
    const w = frame.current?.contentWindow;
    if (w) w.postMessage(msg, "*");
  }, []);

  const pushLine = useCallback((line: Omit<ChatLine, "id">) => {
    setChat((c) => [...c.slice(-49), { ...line, id: ++lineId.current }]);
  }, []);

  const syncPeers = useCallback(() => {
    setPeers(Array.from(peersRef.current.values()).slice(0, MAX_PEERS_SHOWN));
  }, []);

  const upsertPeer = useCallback(
    (id: string, info?: Partial<Peer> | null) => {
      const cur = peersRef.current.get(id) || { id, name: "ผู้เล่น", charId: "dell", ready: false };
      const next = { ...cur, ...(info || {}) };
      peersRef.current.set(id, next);
      syncPeers();
      postToGame({ t: "mp-sub", id, sub: next.ready ? "✔ พร้อม" : "⏳ ยังไม่พร้อม" });
      return next;
    },
    [postToGame, syncPeers]
  );

  const dropPeer = useCallback(
    (id: string) => {
      peersRef.current.delete(id);
      syncPeers();
    },
    [syncPeers]
  );

  const peerName = useCallback((id: string) => peersRef.current.get(id)?.name || "ผู้เล่น", []);

  /* --------------------------------------------------------- game messages */

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!frame.current || ev.source !== frame.current.contentWindow) return;
      const d = ev.data;
      if (!d || typeof d !== "object" || typeof d.t !== "string") return;

      if (d.t === "mp-self") {
        if (d.char) {
          charRef.current = d.char as CharInfo;
          if (pfRef.current && roomRef.current) {
            pfRef.current
              .set({
                name: nameRef.current,
                charId: d.char.id,
                color: d.char.color,
                weapon: d.char.weapon,
                ready: readyRef.current,
              })
              .catch(() => {});
          }
        }
        if (trRef.current && roomRef.current) {
          const snapshot = sanitizePlayerSnapshot({ p: d.p, ry: d.ry, s: d.s, f: d.f });
          if (snapshot) trRef.current.set(snapshot).catch(() => {});
        }
      } else if (d.t === "mp-ready") {
        setHooksOk(!!d.hooks);
        if (d.screen) setScreen(d.screen);
      } else if (d.t === "mp-screen") {
        setScreen(d.screen);
        if (d.screen === "playing") setCountdown(0);
      } else if (d.t === "mp-clock") {
        /* the bridge scraped our own wave banner: rebroadcast it as room time */
        if (roomRef.current && wcRef.current && typeof d.left === "number") {
          try {
            const res = wcRef.current.send({ left: d.left });
            if (res && typeof res.catch === "function") res.catch(() => {});
          } catch (e) {}
        }
      } else if (d.t === "mp-en") {
        if (roomRef.current && enRef.current && Array.isArray(d.list)) {
          try {
            const res = enRef.current.send({ list: d.list });
            if (res && typeof res.catch === "function") res.catch(() => {});
          } catch (e) {}
        }
      } else if (d.t === "mp-skipexec") {
        if (roomRef.current && skRef.current) {
          try {
            const res = skRef.current.send({ ph: d.ph });
            if (res && typeof res.catch === "function") res.catch(() => {});
          } catch (e) {}
        }
      } else if (d.t === "mp-npc") {
        if (roomRef.current && alRef.current && Array.isArray(d.list)) {
          try {
            const res = alRef.current.send({ list: d.list });
            if (res && typeof res.catch === "function") res.catch(() => {});
          } catch (e) {}
        }
      } else if (d.t === "mp-mount") {
        if (roomRef.current && mtRef.current && Array.isArray(d.m)) {
          try {
            const res = mtRef.current.send({ m: d.m });
            if (res && typeof res.catch === "function") res.catch(() => {});
          } catch (e) {}
        }
      } else if (d.t === "mp-shot") {
        if (roomRef.current && shRef.current && Array.isArray(d.a)) {
          try {
            const res = shRef.current.send({ a: d.a, b: d.b });
            if (res && typeof res.catch === "function") res.catch(() => {});
          } catch (e) {}
        }
      } else if (d.t === "mp-voteout") {
        if (roomRef.current && vtRef.current && typeof d.vid === "number") {
          try {
            const res = vtRef.current.send({ vid: d.vid, v: d.v });
            if (res && typeof res.catch === "function") res.catch(() => {});
          } catch (e) {}
        }
      } else if (d.t === "mp-kill") {
        if (roomRef.current && kdRef.current && typeof d.seq === "number") {
          try {
            const res = kdRef.current.send({ seq: d.seq });
            if (res && typeof res.catch === "function") res.catch(() => {});
          } catch (e) {}
        }
      } else if (d.t === "mp-time") {
        /* Only the elected host may publish the room timeline. */
        if (
          roomRef.current &&
          wtRef.current &&
          selfIdRef.current &&
          selfIdRef.current === hostIdRef.current &&
          typeof d.h === "number"
        ) {
          try {
            const res = wtRef.current.send({
              h: d.h, rt: d.rt, cd: d.cd, wv: d.wv, wt: d.wt, ph: d.ph,
              at: typeof d.at === "number" ? d.at : undefined,
            });
            if (res && typeof res.catch === "function") res.catch(() => {});
          } catch (e) {}
        }
      } else if (d.t === "mp-click-result") {
        if (d.screen) setScreen(d.screen);
        const r = d.req ? clickResolvers.current[d.req] : null;
        if (r) {
          delete clickResolvers.current[d.req];
          r({ ok: !!d.ok, screen: d.screen });
        }
      } else if (d.t === "mp-error") {
        setStatus("ข้อผิดพลาดในเกม: " + String(d.msg).slice(0, 80));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    myCharRef.current = myChar;
  }, [myChar]);

  /* the bridge's skip-vote button needs to know how many players there are */
  useEffect(() => {
    postToGame({ t: "mp-peers", n: peersRef.current.size });
  }, [peers, postToGame]);

  /* the host's wave banner is the clock of the whole room */
  useEffect(() => {
    if (!room) return;
    postToGame({ t: "mp-clockrole", host: iAmHost });
  }, [iAmHost, postToGame, room]);

  /* --------------------------------------- lobby look: hide the game's menu */

  useEffect(() => {
    if (!room) return;
    postToGame({ t: "mp-coop", on: true });
    postToGame({ t: "mp-lobby", hide: inLobby });
    if (inLobby) {
      postToGame({
        t: "mp-preview",
        name: nameRef.current,
        char: { id: myChar, color: myCharDef.color, weapon: myCharDef.start },
      });
    }
  }, [inLobby, myChar, myCharDef.color, myCharDef.start, name, postToGame, room]);

  /* ---------------------------------------------- keep the iframe focused */

  useEffect(() => {
    const focus = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (uiRef.current && t && uiRef.current.contains(t)) return;
      frame.current?.focus();
    };
    window.addEventListener("click", focus);
    return () => window.removeEventListener("click", focus);
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [chat]);

  /* ------------------------------------------------------- menu automation */

  const waitScreen = useCallback((want: string[], ms: number) => {
    return new Promise<boolean>((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        if (want.indexOf(screenRef.current) >= 0) return resolve(true);
        if (Date.now() - t0 > ms) return resolve(false);
        setTimeout(tick, 120);
      };
      tick();
    });
  }, []);

  const clickMenu = useCallback(
    (labels: string[], req: string, ms = 2500) => {
      return new Promise<{ ok: boolean; screen: string }>((resolve) => {
        const to = setTimeout(() => {
          delete clickResolvers.current[req];
          resolve({ ok: false, screen: screenRef.current });
        }, ms);
        clickResolvers.current[req] = (v) => {
          clearTimeout(to);
          resolve(v);
        };
        postToGame({ t: "mp-click", labels, req });
      });
    },
    [postToGame]
  );

  const runStart = useCallback(
    async (modeId: string, charId: string, at = 0) => {
      const m = MODES.find((x) => x.id === modeId) || MODES[0];
      const c = charOf(charId);
      setBusy(true);
      const fail = (msg: string) => {
        setBusy(false);
        setCountdown(0);
        setHint(msg);
        pushLine({ from: "", text: msg, sys: true });
      };

      /* step back to the main menu if we are inside a sub panel */
      for (let i = 0; i < 4; i++) {
        const s = screenRef.current;
        if (s === "main" || s === "playing" || s === "loading") break;
        await clickMenu(CLICK.back, "back" + i, 1800);
        await waitScreen(["main"], 1500);
      }
      if (screenRef.current === "playing") {
        setBusy(false);
        setHint("อยู่ในเกมอยู่แล้ว");
        return;
      }

      setHint("กำลังกด เล่น…");
      let r = await clickMenu(CLICK.play, "play");
      if (!r.ok) return fail("หาปุ่ม “เล่น” ไม่เจอ — กดเอง: เล่น → เลือกโหมด → เลือกตัวละคร");
      if (!(await waitScreen(["mode"], 3000))) return fail("เมนูค้าง — กด เล่น แล้วเลือกโหมดเองนะ");

      setHint("กำลังเลือกโหมด" + m.th + "…");
      r = await clickMenu(m.labels, "mode-" + m.id);
      if (!r.ok) return fail("หาปุ่มโหมด “" + m.th + "” ไม่เจอ — กดเลือกโหมดเอง");
      if (!(await waitScreen(["char"], 3000))) return fail("เลือกโหมดไม่ผ่าน — กดต่อเองนะ");

      setHint("กำลังเลือก " + c.name + "…");
      r = await clickMenu(c.labels, "char-" + c.id, 2000);
      if (!r.ok) pushLine({ from: "", text: "เลือกตัวละครในเกมไม่เจอ — จะใช้ตัวที่เกมเลือกไว้", sys: true });

      /* hold the last click until the room's shared start moment, so every
       * machine begins the run (and therefore the wave clock) together */
      const holdMs = at ? at - 250 - Date.now() : 0;
      if (holdMs > 0) {
        setHint("รอจังหวะเริ่มพร้อมกันทั้งห้อง…");
        await new Promise((res) => setTimeout(res, holdMs));
      }

      setHint("กำลังเข้าเกม…");
      r = await clickMenu(CLICK.selectCharacter, "start", 3000);
      if (!r.ok) return fail("หาปุ่ม “เลือกตัวละคร” ไม่เจอ — กด SELECT CHARACTER เอง");

      const playing = await waitScreen(["playing"], 9000);
      setBusy(false);
      setCountdown(0);
      setHint(playing ? "เข้าเกมแล้ว 🎮 สู้ ๆ" : "กำลังโหลดเข้าเกม…");
      pushLine({ from: "", text: "เข้าเกมโหมด" + m.th + " · " + c.name, sys: true });
    },
    [clickMenu, pushLine, waitScreen]
  );

  /* ------------------------------------------------------- ready / launch */

  const beginCountdown = useCallback(
    (modeId: string, charId: string, at: number) => {
      const tick = () => {
        const left = Math.max(0, Math.ceil((at - Date.now()) / 1000));
        setCountdown(left);
        if (left <= 0) {
          runStart(modeId, charId, at);
          return;
        }
        setTimeout(tick, 200);
      };
      tick();
    },
    [runStart]
  );

  /* --------------------------------------------------------- join / leave */

  const leave = useCallback(async () => {
    setBusy(true);
    try {
      if (roomRef.current) await roomRef.current.leave();
    } catch (e) {}
    roomRef.current = null;
    trRef.current = null;
    pfRef.current = null;
    chatActionRef.current = null;
    goActionRef.current = null;
    wcRef.current = null;
    wtRef.current = null;
    enRef.current = null;
    kdRef.current = null;
    vtRef.current = null;
    shRef.current = null;
    skRef.current = null;
    alRef.current = null;
    mtRef.current = null;
    clkRef.current = null;
    clkPending.current = {};
    clkOffset.current = {};
    peersRef.current.clear();
    syncPeers();
    postToGame({ t: "mp-coop", on: false });
    postToGame({ t: "mp-disable" });
    setRoom(null);
    setReady(false);
    setSelfId("");
    setCountdown(0);
    setPickerOpen(false);
    setStatus("ออกห้องแล้ว");
    setHint("");
    pushLine({ from: "", text: "ออกจากห้องแล้ว", sys: true });
    setBusy(false);
  }, [postToGame, pushLine, syncPeers]);

  const pingClock = useCallback(() => {
    if (!clkRef.current) return;
    try {
      const t0 = Date.now();
      clkPending.current[String(t0)] = 1;
      const res = clkRef.current.send({ t0 });
      if (res && typeof res.catch === "function") res.catch(() => {});
    } catch (e) {}
  }, []);

  const join = useCallback(
    async (rawCode: string) => {
      if (busy) return;
      const roomCode = normalizeCode(rawCode);
      if (!roomCode) {
        setStatus("กรอกรหัสห้องก่อน (เช่น RED-4K7Q)");
        return;
      }
      const nm = nameRef.current.slice(0, 18);
      writeStored("djtr_mp_name", nm);
      setName(nm);

      const chosen = charOf(myChar);
      setBusy(true);
      setStatus("กำลังเชื่อมต่อ…");
      let pendingRoom: any = null;
      try {
        const r = joinRoom(
          { appId: APP_ID, identity: "none", turnConfig: TURN_SERVERS },
          roomCode.toLowerCase()
        );
        roomRef.current = r;
        pendingRoom = r;

        const tr = r.makeUserState<any>("t", null);
        const pf = r.makeUserState<any>("p", {
          name: nm,
          charId: chosen.id,
          color: chosen.color,
          weapon: chosen.start,
          ready: false,
        });
        const ch = r.makeAction<string>("c");
        const go = r.makeAction<{ mode: string; char: string; at: number }>("go");
        const wc = r.makeAction<{ left: number }>("wc");
        const wt = r.makeAction<{ h: number; rt: number; cd: number; wv: number; wt: number; ph: string; at?: number }>("wt");
        wtRef.current = wt;
        const en = r.makeAction<{ list: number[][] }>("en");
        const kd = r.makeAction<{ seq: number }>("kd");
        enRef.current = en;
        kdRef.current = kd;
        en.onMessage((msg: any) => {
          if (msg && Array.isArray(msg.list)) postToGame({ t: "mp-en", list: msg.list });
        });
        kd.onMessage((msg: any) => {
          if (msg && typeof msg.seq === "number") postToGame({ t: "mp-kill", seq: msg.seq });
        });
        const vt = r.makeAction<{ vid: number; v: number }>("vt");
        vtRef.current = vt;
        const sk = r.makeAction<{ ph: string }>("sk");
        skRef.current = sk;
        sk.onMessage((msg: any) => {
          postToGame({ t: "mp-skipexec", ph: (msg && msg.ph) || "" });
        });
        const al = r.makeAction<{ list: any[] }>("al");
        alRef.current = al;
        al.onMessage((msg: any) => {
          if (msg && Array.isArray(msg.list)) postToGame({ t: "mp-npc", list: msg.list });
        });
        const mt = r.makeAction<{ m: number[][] }>("mt");
        mtRef.current = mt;
        mt.onMessage((msg: any) => {
          if (msg && Array.isArray(msg.m)) postToGame({ t: "mp-mount", m: msg.m });
        });
        const sh = r.makeAction<{ a: number[]; b: number[] }>("sh");
        shRef.current = sh;
        sh.onMessage((msg: any) => {
          if (msg && Array.isArray(msg.a) && Array.isArray(msg.b)) {
            postToGame({ t: "mp-shot", a: msg.a, b: msg.b });
          }
        });
        vt.onMessage((msg: any, ctx: any) => {
          if (msg && typeof msg.vid === "number") {
            postToGame({ t: "mp-vote", peer: ctx.userId, vid: msg.vid, v: msg.v });
          }
        });
        wt.onMessage((msg: any, ctx: any) => {
          /* Ignore competing timelines from anyone other than the elected host. */
          if (!ctx || ctx.userId !== hostIdRef.current) return;
          if (msg && typeof msg.h === "number" && typeof msg.rt === "number") {
            const offset = clkOffset.current[ctx.userId];
            const localAt = typeof msg.at === "number" && typeof offset === "number"
              ? msg.at - offset
              : undefined;
            postToGame({
              t: "mp-timeset",
              h: msg.h, rt: msg.rt, cd: msg.cd, wv: msg.wv, wt: msg.wt, ph: msg.ph,
              at: localAt,
            });
          }
        });
        const clk = r.makeAction<{ t0: number; t1?: number }>("clk");
        trRef.current = tr;
        pfRef.current = pf;
        chatActionRef.current = ch;
        goActionRef.current = go;
        wcRef.current = wc;
        clkRef.current = clk;

        pf.onChange((v: any, ctx: any) => {
          if (ctx.self || !v) return;
          upsertPeer(ctx.userId, {
            name: v.name || "ผู้เล่น",
            charId: v.charId || "dell",
            ready: !!v.ready,
          });
          postToGame({
            t: "mp-char",
            id: ctx.userId,
            name: v.name || "ผู้เล่น",
            sub: v.ready ? "✔ พร้อม" : "⏳ ยังไม่พร้อม",
            char: { id: v.charId || "dell", color: v.color || 0, weapon: v.weapon || null },
          });
        });

        tr.onChange((v: any, ctx: any) => {
          if (ctx.self) return;
          if (!v || ctx.removed) {
            postToGame({ t: "mp-leave", id: ctx.userId });
            dropPeer(ctx.userId);
            return;
          }
          /* state arrives ~20x/second — only touch React state for a new peer */
          if (!peersRef.current.has(ctx.userId)) upsertPeer(ctx.userId);
          const snapshot = sanitizePlayerSnapshot(v);
          if (!snapshot) return;
          postToGame({
            t: "mp-state",
            id: ctx.userId,
            name: peerName(ctx.userId),
            ...snapshot,
          });
        });

        const incomingChatAt = new Map<string, number>();
        ch.onMessage((message: any, ctx: any) => {
          if (typeof message !== "string") return;
          const clean = message.trim().slice(0, 200);
          if (!clean) return;
          const now = Date.now();
          const last = incomingChatAt.get(ctx.userId) || 0;
          if (now - last < 250) return;
          incomingChatAt.set(ctx.userId, now);
          pushLine({ from: peerName(ctx.userId), text: clean });
        });

        go.onMessage((data: any, ctx: any) => {
          const modeId = (data && data.mode) || "story";
          /* the host's `char` is only a fallback: you play as whoever YOU
           * picked in the lobby, never as the host's character */
          const charId = myCharRef.current || (data && data.char) || "dell";
          const off = clkOffset.current[ctx.userId] || 0;
          const at = (typeof data.at === "number" ? data.at : Date.now() + 4000) - off;
          pushLine({ from: "", text: peerName(ctx.userId) + " สั่งเริ่มเกม", sys: true });
          beginCountdown(modeId, charId, at);
        });

        /* NTP-style handshake: every machine's wall clock is a little different,
         * and a skewed clock would undo the shared start moment — so measure the
         * offset to each peer and translate the host's timestamp into local time */
        clk.onMessage((msg: any, ctx: any) => {
          if (!msg || typeof msg.t0 !== "number") return;
          if (typeof msg.t1 !== "number") {
            try {
              const res = clk.send({ t0: msg.t0, t1: Date.now() });
              if (res && typeof res.catch === "function") res.catch(() => {});
            } catch (e) {}
            return;
          }
          if (clkPending.current[String(msg.t0)]) {
            delete clkPending.current[String(msg.t0)];
            clkOffset.current[ctx.userId] = msg.t1 - (msg.t0 + Date.now()) / 2;
          }
        });

        wc.onMessage((msg: any) => {
          if (msg && typeof msg.left === "number") {
            postToGame({ t: "mp-clockset", left: msg.left });
          }
        });

        r.onUserJoin(({ userId }: any) => {
          upsertPeer(userId);
          pingClock();
          postToGame({ t: "mp-peer", id: userId, name: peerName(userId), sub: "⏳ ยังไม่พร้อม" });
          pushLine({ from: "", text: "มีผู้เล่นเข้าห้อง", sys: true });
        });

        r.onUserLeave(({ userId }: any) => {
          incomingChatAt.delete(userId);
          dropPeer(userId);
          postToGame({ t: "mp-leave", id: userId });
          pushLine({ from: "", text: "ผู้เล่นออกจากห้อง", sys: true });
        });

        r.onError((err: any) => {
          const code = err && err.code ? err.code : "unknown";
          if (code === "relay-failed") setStatus("ต่อเซิร์ฟเวอร์จับคู่ไม่ได้ — ลองใหม่อีกครั้ง");
          else setStatus("เชื่อมต่อขัดข้อง (" + code + ")");
        });

        const self = await r.getSelf();
        setSelfId(self.userId);
        pingClock();

        await pf.set({
          name: nm,
          charId: chosen.id,
          color: chosen.color,
          weapon: chosen.start,
          ready: false,
        });

        setRoom(roomCode);
        setCodeInput(roomCode);
        setReady(false);
        setPanelOpen(false);
        setStatus("ออนไลน์อยู่ · ห้อง " + roomCode);
        postToGame({ t: "mp-init" });
        pushLine({ from: "", text: "เข้าห้อง " + roomCode + " แล้ว — ส่งรหัสนี้ให้เพื่อน", sys: true });
      } catch (e: any) {
        try {
          if (pendingRoom && typeof pendingRoom.leave === "function") await pendingRoom.leave();
        } catch (leaveError) {}
        if (roomRef.current === pendingRoom) roomRef.current = null;
        trRef.current = null;
        pfRef.current = null;
        chatActionRef.current = null;
        goActionRef.current = null;
        wcRef.current = null;
        wtRef.current = null;
        enRef.current = null;
        kdRef.current = null;
        vtRef.current = null;
        shRef.current = null;
        skRef.current = null;
        alRef.current = null;
        mtRef.current = null;
        clkRef.current = null;
        setHooksOk(false);
        setStatus("เข้าห้องไม่สำเร็จ: " + String((e && e.message) || e).slice(0, 80));
      } finally {
        setBusy(false);
      }
    },
    [beginCountdown, busy, dropPeer, myChar, peerName, postToGame, pushLine, upsertPeer]
  );

  const toggleReady = useCallback(() => {
    const next = !ready;
    setReady(next);
    readyRef.current = next;
    const c = charOf(myChar);
    if (pfRef.current) {
      pfRef.current
        .set({
          name: nameRef.current,
          charId: c.id,
          color: c.color,
          weapon: c.start,
          ready: next,
        })
        .catch(() => {});
    }
    pushLine({ from: "", text: next ? "คุณกดพร้อมแล้ว" : "คุณยกเลิกพร้อม", sys: true });
  }, [myChar, pushLine, ready]);

  const pickCharacter = useCallback(
    (id: string) => {
      const c = charOf(id);
      setMyChar(id);
      writeLastChar(id);
      setPickerOpen(false);
      const pf = pfRef.current;
      if (pf) {
        pf.set({
          name: nameRef.current,
          charId: c.id,
          color: c.color,
          weapon: c.start,
          ready: readyRef.current,
        }).catch(() => {});
      }
      postToGame({
        t: "mp-preview",
        name: nameRef.current,
        char: { id: c.id, color: c.color, weapon: c.start },
      });
      pushLine({ from: "", text: "คุณเลือก " + c.name + " (" + c.clsTh + ")", sys: true });
      setHint("");
    },
    [postToGame, pushLine]
  );

  const hostStart = useCallback(() => {
    if (!iAmHost || busy) return;
    const notReady = peers.filter((p) => !p.ready);
    if (notReady.length) {
      setHint("รอ " + notReady.map((p) => p.name).join(", ") + " กดพร้อมก่อน");
      return;
    }
    /* one shared start moment for the whole room: the wave clock, the night
     * clock and every spawn timer then run on map time, not per-player time */
    const at = Date.now() + 7000;
    if (goActionRef.current) {
      try {
        const res = goActionRef.current.send({ mode, char: myChar, at });
        if (res && typeof res.catch === "function") res.catch(() => {});
      } catch (e) {}
    }
    beginCountdown(mode, myChar, at);
  }, [beginCountdown, busy, iAmHost, mode, myChar, peers]);

  const sendChat = useCallback(async () => {
    const text = draft.trim().slice(0, 200);
    if (!text) return;
    const action = chatActionRef.current;
    if (!action) {
      setHint("ยังไม่ได้เชื่อมต่อห้อง — ข้อความยังไม่ถูกส่ง");
      return;
    }
    const sentAt = Date.now();
    const waitMs = 700 - (sentAt - lastChatSentAt.current);
    if (waitMs > 0) {
      setHint("ส่งข้อความถัดไปได้ในอีก " + (waitMs / 1000).toFixed(1) + " วินาที");
      return;
    }
    lastChatSentAt.current = sentAt;
    try {
      await action.send(text);
      pushLine({ from: nameRef.current, text, mine: true });
      setDraft("");
      setHint("");
    } catch (e) {
      if (lastChatSentAt.current === sentAt) lastChatSentAt.current = 0;
      setHint("ส่งข้อความไม่สำเร็จ — ลองอีกครั้ง");
    }
  }, [draft, pushLine]);

  const copyCode = useCallback(async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room);
      setStatus("คัดลอกรหัสห้องแล้ว — ส่งให้เพื่อนได้เลย");
    } catch (e) {
      setStatus("คัดลอกไม่ได้ — จำรหัสห้อง " + room);
    }
  }, [room]);

  useEffect(() => {
    const syncFullscreen = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", syncFullscreen);
    syncFullscreen();
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);

  const pauseGame = useCallback(() => {
    try {
      const gameDoc = frame.current?.contentDocument;
      if (!gameDoc) return;
      gameDoc.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          keyCode: 27,
          which: 27,
          bubbles: true,
          cancelable: true,
        })
      );
    } catch (e) {
      setOrientationHint("เปิดเมนูพักไม่ได้ในเบราว์เซอร์นี้");
    }
  }, []);

  const rotateScreen = useCallback(async () => {
    if (document.fullscreenElement) {
      try {
        window.screen.orientation?.unlock?.();
        await document.exitFullscreen();
      } catch (e) {}
      setOrientationHint("ออกจากโหมดเต็มจอแล้ว");
      return;
    }

    let fullscreenReady = false;
    try {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
        fullscreenReady = true;
      }
    } catch (e) {}

    let locked = false;
    try {
      const orientation = window.screen.orientation;
      if (orientation && typeof orientation.lock === "function") {
        await orientation.lock("landscape");
        locked = true;
      }
    } catch (e) {}

    setOrientationHint(
      locked
        ? "ล็อกแนวนอนแล้ว · เต็มจอ"
        : fullscreenReady
          ? "เต็มจอแล้ว · หมุนเครื่องเป็นแนวนอน"
          : "เบราว์เซอร์ไม่รองรับการล็อกจอ · หมุนเครื่องเองเป็นแนวนอน"
    );

    window.setTimeout(() => {
      try {
        frame.current?.contentWindow?.dispatchEvent(new Event("resize"));
      } catch (e) {}
    }, 350);
  }, []);

  /* ------------------------------------------------------------- rendering */

  const onlineCount = peers.length + (room ? 1 : 0);
  const showLobby = !!room && inLobby;
  const buttonLabel = room
    ? countdown > 0
      ? `🚀 เข้าเกมใน ${countdown}…`
      : inLobby
        ? `🏕 ล็อบบี้ ${room} · ${onlineCount} คน`
        : `🟢 ${room} · ${onlineCount} คน`
    : "🌐 เล่นออนไลน์";

  const unlocked = profile.unlocked;

  return (
    <>
      <style>{`
        .mp-ui,.lb-root{font-family:'Kanit','Noto Sans Thai',sans-serif;color:#e8e2e2}
        .mp-ui{position:fixed;right:12px;bottom:12px;z-index:2147483000}
        .mp-btn{pointer-events:auto;cursor:pointer;border:1px solid rgba(226,59,59,.6);
          background:rgba(12,8,8,.86);color:#ffd9d9;border-radius:4px;padding:7px 13px;
          font:600 13px/1.3 'Kanit',sans-serif;letter-spacing:.04em;
          box-shadow:0 2px 14px rgba(0,0,0,.6);backdrop-filter:blur(3px)}
        .mp-btn:hover{background:rgba(120,20,20,.85);color:#fff}
        .mp-pause{display:none;position:fixed;left:calc(8px + env(safe-area-inset-left));top:calc(8px + env(safe-area-inset-top));
          z-index:2147483001;width:42px;height:42px;padding:0;border:1px solid rgba(255,220,220,.45);
          border-radius:50%;background:rgba(12,8,8,.88);color:#fff;font:700 19px/1 'Kanit',sans-serif;
          box-shadow:0 2px 12px rgba(0,0,0,.55);pointer-events:auto;touch-action:manipulation}
        .mp-pause:active{transform:scale(.94);background:rgba(120,20,20,.95)}
        .mp-settings-trigger{display:none;position:fixed;left:calc(58px + env(safe-area-inset-left));top:calc(8px + env(safe-area-inset-top));
          z-index:2147483647;min-width:76px;height:42px;padding:0 10px;border:1px solid rgba(255,220,220,.45);border-radius:50%;
          background:rgba(12,8,8,.9);color:#fff;font:700 20px/1 'Kanit',sans-serif;box-shadow:0 2px 12px rgba(0,0,0,.55);
          pointer-events:auto;touch-action:manipulation}
        .mp-settings-trigger:active{transform:scale(.94);background:rgba(120,20,20,.95)}
        .mp-settings-backdrop{position:fixed;inset:0;z-index:2147483003;display:flex;align-items:center;justify-content:center;
          padding:18px;background:rgba(0,0,0,.68);pointer-events:auto;font-family:'Kanit',sans-serif}
        .mp-settings-card{width:min(340px,calc(100vw - 32px));padding:16px;background:rgba(12,8,8,.97);
          border:1px solid rgba(226,59,59,.55);border-radius:9px;box-shadow:0 12px 40px rgba(0,0,0,.8);color:#f3eaea}
        .mp-settings-title{font:700 17px/1.3 'Kanit',sans-serif;color:#ffe1e1;margin-bottom:5px}
        .mp-settings-sub{font:400 12px/1.5 'Kanit',sans-serif;color:#b9a9a9;margin-bottom:12px}
        .mp-settings-action{display:block;width:100%;margin-top:8px;padding:10px 12px;border:1px solid rgba(226,59,59,.4);
          border-radius:5px;background:rgba(255,255,255,.06);color:#f4eaea;text-align:left;font:500 14px/1.35 'Kanit',sans-serif;
          touch-action:manipulation}
        .mp-settings-action:active{background:rgba(120,20,20,.55)}
        .mp-settings-close{display:block;width:100%;margin-top:12px;padding:9px;border:1px solid rgba(255,255,255,.2);
          border-radius:5px;background:rgba(255,255,255,.1);color:#fff;font:600 13px 'Kanit',sans-serif}
        @media (max-width:860px){.mp-pause{display:block}.mp-settings-trigger{display:block}}
        /* Android landscape can report a CSS viewport wider than 860px. Use touch capability too. */
        @media (pointer:coarse){.mp-pause{display:flex!important;align-items:center;justify-content:center}.mp-settings-trigger{display:flex!important;align-items:center;justify-content:center;border-radius:8px!important;font-size:13px!important}}
        .mp-actions{display:flex;justify-content:flex-end;align-items:center;gap:6px;flex-wrap:wrap}
        .mp-btn.mp-orient{border-color:rgba(120,190,255,.55);color:#d9edff;background:rgba(5,13,22,.9)}
        .mp-btn.mp-orient:hover{background:rgba(18,52,78,.95);color:#fff}
        .mp-orient-hint{max-width:min(330px,calc(100vw - 24px));margin-top:5px;text-align:right;
          color:#c6d8e8;background:rgba(5,10,16,.78);border:1px solid rgba(120,190,255,.22);
          border-radius:4px;padding:4px 7px;font:400 10.5px/1.4 'Kanit',sans-serif}
        /* Keep the online/rotate controls away from the lower gameplay HUD on phones. */
        @media (max-width:860px) {
          .mp-ui {
            top:calc(8px + env(safe-area-inset-top));
            right:calc(8px + env(safe-area-inset-right));
            bottom:auto;
            max-width:calc(100vw - 16px);
          }
          .mp-actions {gap:4px;justify-content:flex-end}
          .mp-btn {padding:5px 8px;font-size:11px;box-shadow:0 2px 9px rgba(0,0,0,.48)}
          .mp-orient-hint {font-size:10px;max-width:min(270px,calc(100vw - 20px))}
          .mp-panel {
            width:min(320px,calc(100vw - 16px));
            max-height:min(66dvh,480px);
            margin-bottom:7px;
          }
          .mp-bd {padding:8px 9px;gap:7px}
        }
        @media (max-width:860px) and (orientation:landscape) {
          .mp-ui {top:calc(6px + env(safe-area-inset-top));right:calc(8px + env(safe-area-inset-right))}
          .mp-btn {padding:4px 7px;font-size:10.5px}
          .mp-panel {max-height:min(62dvh,390px)}
        }
        .mp-panel{pointer-events:auto;width:min(360px,calc(100vw - 24px));margin-bottom:8px;
          background:rgba(10,7,7,.94);border:1px solid rgba(226,59,59,.45);border-radius:6px;
          box-shadow:0 8px 34px rgba(0,0,0,.75);overflow:hidden;
          max-height:min(78vh,620px);display:flex;flex-direction:column}
        .mp-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;
          padding:8px 11px;background:linear-gradient(180deg,rgba(120,20,20,.55),rgba(40,10,10,.35));
          border-bottom:1px solid rgba(226,59,59,.35);flex:0 0 auto}
        .mp-hd b{font:600 13px/1.2 'Kanit',sans-serif;letter-spacing:.08em;color:#ffe1e1}
        .mp-bd{padding:10px 11px;display:flex;flex-direction:column;gap:8px;overflow-y:auto}
        .mp-lb{font:400 11px/1.4 'Kanit',sans-serif;color:#b9a9a9;letter-spacing:.03em}
        .mp-in{width:100%;box-sizing:border-box;background:rgba(0,0,0,.5);color:#f2ecec;
          border:1px solid rgba(255,255,255,.16);border-radius:3px;padding:6px 8px;
          font:400 13px/1.4 'Kanit',sans-serif;outline:none}
        .mp-in:focus{border-color:rgba(226,59,59,.8)}
        .mp-row{display:flex;gap:6px}
        .mp-row .mp-in{text-transform:uppercase}
        .mp-go{flex:1;cursor:pointer;border:1px solid rgba(226,59,59,.6);border-radius:3px;
          background:rgba(120,20,20,.55);color:#ffe6e6;padding:6px 8px;
          font:600 12px/1.4 'Kanit',sans-serif;letter-spacing:.04em}
        .mp-go:hover{background:rgba(160,26,26,.8)}
        .mp-go.ghost{background:rgba(255,255,255,.07);border-color:rgba(255,255,255,.2);color:#ddd2d2}
        .mp-go.ghost:hover{background:rgba(255,255,255,.14)}
        .mp-go.big{padding:9px 10px;font-size:14px}
        .mp-go.ok{background:rgba(24,110,60,.5);border-color:rgba(80,220,140,.6);color:#dcffe9}
        .mp-go.ok:hover{background:rgba(30,140,78,.75)}
        .mp-go:disabled{opacity:.4;cursor:default}
        .mp-st{font:400 11.5px/1.5 'Kanit',sans-serif;color:#e2b9b9;min-height:17px}
        .mp-hint{font:400 11.5px/1.5 'Kanit',sans-serif;color:#ffd9a8}
        .mp-log{height:96px;overflow-y:auto;background:rgba(0,0,0,.42);
          border:1px solid rgba(255,255,255,.1);border-radius:3px;padding:6px 8px;
          display:flex;flex-direction:column;gap:3px}
        .mp-msg{font:400 12px/1.45 'Kanit',sans-serif;color:#e6dede;word-break:break-word}
        .mp-msg u{color:#ff9d9d;text-decoration:none;font-weight:600;margin-right:4px}
        .mp-msg.sys{color:#9d8f8f;font-style:italic}
        .mp-msg.mine u{color:#8fd2ff}
        .mp-note{font:300 11px/1.55 'Kanit',sans-serif;color:#9b8d8d;
          border-top:1px solid rgba(255,255,255,.09);padding-top:7px}
        .mp-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;
          background:#4fd07a;box-shadow:0 0 7px #4fd07a}
        .mp-dot.off{background:#7a6a6a;box-shadow:none}

        /* ---------------------------------------------------- lobby screen */
        .lb-root{position:fixed;inset:0;z-index:2147482000;pointer-events:none;
          background:linear-gradient(90deg,rgba(6,3,3,.94) 0%,rgba(6,3,3,.72) 22%,
            rgba(6,3,3,.06) 45%,rgba(6,3,3,.06) 55%,rgba(6,3,3,.72) 78%,rgba(6,3,3,.94) 100%)}
        .lb-root.lb-flat{background:
          radial-gradient(120% 90% at 50% 0%,#2a1212 0%,#160b0b 55%,#0a0505 100%)}
        .lb-root.lb-flat::before{content:"";position:absolute;inset:0;opacity:.5;
          background:repeating-linear-gradient(115deg,rgba(255,255,255,.028) 0 2px,transparent 2px 9px)}
        .lb-root::after{content:"";position:absolute;left:0;right:0;bottom:0;height:34%;
          background:linear-gradient(0deg,rgba(6,3,3,.9),transparent);pointer-events:none}
        .lb-top{position:absolute;top:0;left:0;right:0;display:flex;align-items:center;gap:10px;
          padding:10px 14px;background:linear-gradient(180deg,rgba(8,4,4,.95),rgba(8,4,4,.35));
          border-bottom:1px solid rgba(226,59,59,.35);pointer-events:auto;flex-wrap:wrap}
        .lb-title{font:600 15px/1.2 'Kanit',sans-serif;letter-spacing:.14em;color:#ffdede}
        .lb-code{font:600 20px/1 'Kanit',monospace;letter-spacing:.18em;color:#fff;
          background:rgba(226,59,59,.2);border:1px dashed rgba(226,59,59,.6);border-radius:4px;padding:4px 10px}
        .lb-left{position:absolute;left:14px;bottom:14px;width:min(330px,44vw);
          display:flex;flex-direction:column;gap:9px;pointer-events:auto}
        .lb-right{position:absolute;right:14px;bottom:14px;width:min(330px,44vw);
          display:flex;flex-direction:column;gap:9px;pointer-events:auto;align-items:stretch}
        .lb-card{background:rgba(9,6,6,.9);border:1px solid rgba(226,59,59,.4);border-radius:6px;
          padding:10px 12px;box-shadow:0 8px 30px rgba(0,0,0,.7)}
        .lb-h{font:600 11px/1.4 'Kanit',sans-serif;letter-spacing:.16em;color:#e0a3a3;margin-bottom:6px}
        .lb-char{display:flex;gap:10px;align-items:center}
        .lb-av{width:52px;height:52px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;
          justify-content:center;font:600 22px/1 'Kanit',sans-serif;color:#1a0d0d;border:2px solid rgba(255,255,255,.28)}
        .lb-cname{font:600 15px/1.25 'Kanit',sans-serif;color:#fff;letter-spacing:.03em}
        .lb-ccls{font:400 11.5px/1.35 'Kanit',sans-serif;color:#d8b9b9;letter-spacing:.08em}
        .lb-stats{display:flex;flex-direction:column;gap:4px;margin-top:8px}
        .lb-bar{display:flex;align-items:center;gap:6px;font:400 10.5px/1 'Kanit',sans-serif;color:#b9a9a9}
        .lb-bar span{width:52px;flex:0 0 auto}
        .lb-bar i{display:block;height:6px;border-radius:3px;background:linear-gradient(90deg,#c0392b,#e07b53)}
        .lb-bar u{flex:1;height:6px;border-radius:3px;background:rgba(255,255,255,.1);text-decoration:none;overflow:hidden}
        .lb-ab{margin-top:8px;font:300 11px/1.5 'Kanit',sans-serif;color:#c9bcbc;
          border-top:1px solid rgba(255,255,255,.1);padding-top:6px}
        .lb-ab b{color:#ffd9a8;font-weight:600}
        .lb-pl{display:flex;flex-direction:column;gap:4px;max-height:26vh;overflow-y:auto}
        .lb-p{display:flex;align-items:center;gap:7px;background:rgba(255,255,255,.05);
          border:1px solid rgba(255,255,255,.12);border-radius:4px;padding:5px 8px}
        .lb-p i{width:8px;height:8px;border-radius:50%;background:#4fd07a;box-shadow:0 0 7px #4fd07a;flex:0 0 auto}
        .lb-p i.wait{background:#c9a227;box-shadow:0 0 7px #c9a227}
        .lb-p .nm{font:500 12.5px/1.3 'Kanit',sans-serif;color:#f4eeee;flex:1 1 auto;
          overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .lb-p .ch{font:300 10.5px/1.3 'Kanit',sans-serif;color:#a99c9c;flex:0 1 auto;max-width:46%;
          overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .lb-p .bd{font:500 9.5px/1.6 'Kanit',sans-serif;color:#ffd9a8;border:1px solid rgba(255,217,168,.4);
          border-radius:99px;padding:0 6px;flex:0 0 auto}
        .lb-modes{display:flex;gap:5px}
        .lb-mode{flex:1;cursor:pointer;border:1px solid rgba(255,255,255,.18);border-radius:4px;
          background:rgba(255,255,255,.05);color:#ddd2d2;padding:6px 4px;text-align:center;
          font:500 12px/1.35 'Kanit',sans-serif}
        .lb-mode:hover{background:rgba(255,255,255,.12)}
        .lb-mode.on{background:rgba(150,25,25,.6);border-color:rgba(255,120,120,.7);color:#fff}
        .lb-mode small{display:block;font:300 9.5px/1.35 'Kanit',sans-serif;opacity:.8}
        .lb-big{cursor:pointer;border:1px solid rgba(226,59,59,.65);border-radius:5px;
          background:linear-gradient(180deg,rgba(150,26,26,.75),rgba(90,14,14,.75));color:#fff;
          padding:11px 12px;font:600 15px/1.3 'Kanit',sans-serif;letter-spacing:.05em;
          box-shadow:0 4px 18px rgba(0,0,0,.6)}
        .lb-big:hover{background:linear-gradient(180deg,rgba(190,34,34,.85),rgba(120,18,18,.85))}
        .lb-big.green{border-color:rgba(80,220,140,.65);
          background:linear-gradient(180deg,rgba(28,124,70,.8),rgba(16,80,44,.8))}
        .lb-big.green:hover{background:linear-gradient(180deg,rgba(36,160,90,.9),rgba(20,100,56,.9))}
        .lb-big:disabled{opacity:.42;cursor:default;filter:grayscale(.4)}
        .lb-chat{max-height:22vh}
        .lb-cd{position:absolute;left:50%;top:38%;transform:translate(-50%,-50%);text-align:center;
          pointer-events:none;text-shadow:0 0 30px rgba(226,59,59,.9),0 4px 18px #000}
        .lb-cd b{display:block;font:700 92px/1 'Kanit',sans-serif;color:#fff}
        .lb-cd span{font:500 15px/1.6 'Kanit',sans-serif;letter-spacing:.2em;color:#ffd9d9}
        .lb-pick{position:absolute;inset:0;background:rgba(4,2,2,.86);pointer-events:auto;
          display:flex;align-items:center;justify-content:center;padding:16px;z-index:5}
        .lb-pickin{width:min(880px,100%);max-height:92vh;overflow-y:auto;background:rgba(12,8,8,.97);
          border:1px solid rgba(226,59,59,.5);border-radius:8px;padding:14px;box-shadow:0 12px 50px rgba(0,0,0,.85)}
        .lb-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px;margin-top:8px}
        .lb-c{cursor:pointer;text-align:left;border:1px solid rgba(255,255,255,.14);border-radius:5px;
          background:rgba(255,255,255,.04);padding:8px 9px;display:flex;gap:8px;align-items:center;
          font-family:inherit;color:#e8e2e2}
        .lb-c:hover{background:rgba(255,255,255,.1);border-color:rgba(226,59,59,.6)}
        .lb-c.on{background:rgba(150,25,25,.55);border-color:rgba(255,120,120,.75)}
        .lb-c.locked{opacity:.45;cursor:not-allowed}
        .lb-c .av{width:34px;height:34px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;
          justify-content:center;font:600 15px/1 'Kanit',sans-serif;color:#1a0d0d;border:1px solid rgba(255,255,255,.25)}
        .lb-c .nm{font:600 12.5px/1.3 'Kanit',sans-serif;color:#fff}
        .lb-c .cl{font:300 10.5px/1.35 'Kanit',sans-serif;color:#c3b4b4}
        .lb-c .lk{font:300 10px/1.35 'Kanit',sans-serif;color:#e0a3a3}
        @media (max-width:860px){
          .lb-root{background:linear-gradient(180deg,rgba(6,3,3,.9) 0%,rgba(6,3,3,.35) 30%,rgba(6,3,3,.9) 62%)}
          .lb-left,.lb-right{position:static;width:auto;max-width:none}
          .lb-root{overflow-y:auto;pointer-events:auto;display:flex;flex-direction:column;gap:9px;
            padding:58px 10px 12px}
          .lb-top{position:fixed}
        }

        @media (max-width: 860px) and (orientation: landscape) {
          .lb-root { box-sizing:border-box; display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); grid-template-rows:auto; align-content:start; align-items:start; gap:8px; overflow:auto; padding:calc(54px + env(safe-area-inset-top)) 10px calc(10px + env(safe-area-inset-bottom)); overscroll-behavior:contain; }
          .lb-top { position:fixed; top:0; left:0; right:0; min-height:42px; box-sizing:border-box; padding:6px 10px; gap:7px; flex-wrap:nowrap; overflow-x:auto; white-space:nowrap; }
          .lb-title { font-size:13px; }
          .lb-code { font-size:16px; letter-spacing:.1em; }
          .lb-left,.lb-right { position:static; width:auto; min-width:0; max-width:none; gap:8px; }
          .lb-left { grid-column:1; }
          .lb-right { grid-column:2; }
          .lb-card { padding:8px 9px; }
          .lb-chat { max-height:30vh; }
          .lb-pl { max-height:22vh; }
          .lb-pick { position:fixed; }
          .lb-pickin { max-height:calc(100dvh - 24px); }
          .lb-grid { grid-template-columns:repeat(auto-fill,minmax(155px,1fr)); }
          .lb-big { min-height:42px; padding:8px 10px; }
          .lb-cd { top:48%; }
          .lb-cd b { font-size:clamp(48px,11vh,76px); }
        }
        @media (max-width: 860px) and (orientation: portrait) {
          .lb-root { box-sizing:border-box; overflow-y:auto; padding:calc(60px + env(safe-area-inset-top)) 10px calc(14px + env(safe-area-inset-bottom)); gap:8px; overscroll-behavior:contain; }
          .lb-top { min-height:48px; padding:7px 9px; gap:6px; }
          .lb-title { font-size:13px; }
          .lb-code { font-size:16px; letter-spacing:.1em; }
          .lb-left,.lb-right { width:100%; gap:8px; }
          .lb-card { padding:9px 10px; }
          .lb-big { min-height:44px; }
          .lb-pick { position:fixed; }
          .lb-pickin { max-height:calc(100dvh - 24px); }
          .lb-grid { grid-template-columns:repeat(auto-fill,minmax(145px,1fr)); }
        }
        @media (pointer: coarse) {
          .mp-btn,.mp-go,.lb-mode,.lb-big,.lb-c { min-height:40px; touch-action:manipulation; }
          .mp-in { min-height:40px; font-size:16px; }
          .lb-root,.mp-panel { -webkit-overflow-scrolling:touch; }
        }
        @supports (height: 100dvh) {
          .lb-root { min-height:100dvh; }
          .mp-panel { max-height:min(78dvh,620px); }
        }
      `}</style>

      <iframe
        ref={frame}
        title="อย่าเข้าร่วมทีมแดง — ฐานหุบเขา: เอาชีวิตรอด"
        srcDoc={doc}
        allow="fullscreen; autoplay; pointer-lock; gamepad; microphone"
        allowFullScreen
        onLoad={() => frame.current?.focus()}
        style={{
          position: "fixed",
          inset: 0,
          width: "100%",
          height: "100dvh",
          minHeight: "100%",
          border: 0,
          background: "#000",
        }}
      />

      {/* ------------------------------------------------------- lobby screen */}
      {showLobby && (
        <div
          className="lb-root lb-flat"
          style={{
            backgroundImage:
              "linear-gradient(180deg, rgba(9,4,4,.86) 0%, rgba(9,4,4,.42) 42%, rgba(7,3,3,.9) 100%), url(" +
              lobbyBg +
              ")",
            backgroundSize: "cover",
            backgroundPosition: "center 30%",
          }}
        >
          <div className="lb-top">
            <span className="lb-title">🏕 ล็อบบี้</span>
            <span className="lb-code">{room}</span>
            <button className="mp-go ghost" style={{ flex: "0 0 auto", padding: "4px 10px" }} onClick={copyCode}>
              คัดลอก
            </button>
            <span className="mp-lb" style={{ color: "#d8c8c8" }}>
              ส่งรหัสนี้ให้เพื่อน · {onlineCount} คนในห้อง
            </span>
            <span style={{ flex: 1 }} />
            <span className="mp-lb">
              <span className={"mp-dot" + (hooksOk ? "" : " off")} />
              {status}
            </span>
            <button className="mp-go ghost" style={{ flex: "0 0 auto", padding: "4px 10px" }} disabled={busy} onClick={leave}>
              ออกจากห้อง
            </button>
          </div>

          <div className="lb-left">
            <div className="lb-card">
              <div className="lb-h">ตัวละครของคุณ</div>
              <div className="lb-char">
                <div className="lb-av" style={{ background: hex(myCharDef.color) }}>
                  {myCharDef.name[0]}
                </div>
                <div>
                  <div className="lb-cname">{myCharDef.name}</div>
                  <div className="lb-ccls">
                    {myCharDef.clsTh} · {myCharDef.cls}
                  </div>
                </div>
              </div>
              <div className="lb-stats">
                {[
                  ["พลังชีวิต", myCharDef.hp, 160],
                  ["สตามิน่า", myCharDef.stam, 130],
                  ["ความเร็ว", Math.round(myCharDef.speed * 100), 110],
                ].map(([label, v, max]) => (
                  <div className="lb-bar" key={String(label)}>
                    <span>{label}</span>
                    <u>
                      <i style={{ width: Math.max(6, Math.min(100, (Number(v) / Number(max)) * 100)) + "%" }} />
                    </u>
                  </div>
                ))}
              </div>
              <div className="lb-ab">
                <b>{myCharDef.abilityTh}</b>
                <br />
                ปืนเริ่มต้น: {myCharDef.startTh} · ประชิด: {myCharDef.meleeTh} · คูลดาวน์ {myCharDef.cd} วิ
              </div>
              <button className="lb-big" style={{ width: "100%", marginTop: 9 }} onClick={() => setPickerOpen(true)}>
                🎭 เปลี่ยนตัวละคร
              </button>
            </div>

            <div className="lb-card lb-chat">
              <div className="lb-h">แชทในห้อง</div>
              <div className="mp-log" ref={logRef}>
                {chat.length === 0 && <div className="mp-msg sys">ยังไม่มีข้อความ</div>}
                {chat.map((c) =>
                  c.sys ? (
                    <div className="mp-msg sys" key={c.id}>
                      · {c.text}
                    </div>
                  ) : (
                    <div className={"mp-msg" + (c.mine ? " mine" : "")} key={c.id}>
                      <u>{c.from}</u>
                      {c.text}
                    </div>
                  )
                )}
              </div>
              <div className="mp-row" style={{ marginTop: 6 }}>
                <input
                  className="mp-in"
                  value={draft}
                  maxLength={200}
                  placeholder="พิมพ์ข้อความ…"
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") sendChat();
                  }}
                />
                <button className="mp-go" style={{ flex: "0 0 auto" }} onClick={sendChat}>
                  ส่ง
                </button>
              </div>
            </div>
          </div>

          <div className="lb-right">
            <div className="lb-card">
              <div className="lb-h">ผู้เล่นในห้อง ({onlineCount})</div>
              <div className="lb-pl">
                <div className="lb-p">
                  <i className={ready ? "" : "wait"} />
                  <span className="nm">{nameRef.current} (คุณ)</span>
                  <span className="ch">{myCharDef.name}</span>
                  {iAmHost && <span className="bd">หัวหน้าห้อง</span>}
                </div>
                {peers.map((p) => (
                  <div className="lb-p" key={p.id}>
                    <i className={p.ready ? "" : "wait"} />
                    <span className="nm">{p.name}</span>
                    <span className="ch">{charOf(p.charId).name}</span>
                    {p.id === hostId && <span className="bd">หัวหน้าห้อง</span>}
                  </div>
                ))}
                {peers.length === 0 && (
                  <div className="mp-lb" style={{ padding: "3px 2px" }}>
                    ยังไม่มีใครเข้า — ส่งรหัสห้อง <b style={{ color: "#ffd9d9" }}>{room}</b> ให้เพื่อน
                  </div>
                )}
              </div>
            </div>

            <div className="lb-card">
              <div className="lb-h">{iAmHost ? "โหมดเกม (หัวหน้าห้องเลือก)" : "โหมดเกม (รอหัวหน้าห้อง)"}</div>
              <div className="lb-modes">
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    className={"lb-mode" + (mode === m.id ? " on" : "")}
                    disabled={!iAmHost || busy}
                    onClick={() => setMode(m.id)}
                  >
                    {m.th}
                    <small>{m.desc}</small>
                  </button>
                ))}
              </div>
            </div>

            <button className={"lb-big" + (ready ? " green" : "")} disabled={busy} onClick={toggleReady}>
              {ready ? "✔ พร้อมแล้ว (กดยกเลิก)" : "⏳ กดพร้อม"}
            </button>

            {iAmHost ? (
              <button className="lb-big" disabled={busy || !everyoneReady || countdown > 0} onClick={hostStart}>
                {countdown > 0
                  ? `🚀 เข้าเกมใน ${countdown}…`
                  : everyoneReady
                    ? "▶ เริ่มเกม (ทุกคนพร้อมแล้ว)"
                    : "▶ เริ่มเกม (รอเพื่อนกดพร้อม)"}
              </button>
            ) : (
              <div className="lb-card" style={{ textAlign: "center" }}>
                {countdown > 0 ? (
                  <b style={{ color: "#ffd9d9", font: "600 15px/1.4 'Kanit'" }}>🚀 เข้าเกมใน {countdown}…</b>
                ) : (
                  <span className="mp-lb">รอหัวหน้าห้องกดเริ่มเกม…</span>
                )}
              </div>
            )}

            {hint && <div className="mp-hint">💬 {hint}</div>}
            <div className="mp-lb" style={{ lineHeight: 1.6 }}>
              ทุกคนเข้าด่านพร้อมกันตามนาฬิกาเดียวกัน → เวลากลางคืน/นับถอยหลังคลื่นตรงกันทั้งห้อง ·
              ในเกมกด <b style={{ color: "#ffd9d9" }}>L</b> เพื่อปล่อยเมาส์มาคุยได้โดยไม่หยุดเวลา
            </div>
          </div>

          {countdown > 0 && (
            <div className="lb-cd">
              <b>{countdown}</b>
              <span>กำลังเข้าเกม · โหมด{MODES.find((m) => m.id === mode)?.th || ""}</span>
            </div>
          )}

          {pickerOpen && (
            <div className="lb-pick" onClick={() => setPickerOpen(false)}>
              <div className="lb-pickin" onClick={(e) => e.stopPropagation()}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div className="lb-h" style={{ margin: 0, flex: 1 }}>
                    เลือกตัวละคร — เลือก xong rồiกลับล็อบบี้เลย ไม่ต้องเข้าเกม
                  </div>
                  <button className="mp-go ghost" style={{ flex: "0 0 auto", padding: "4px 10px" }} onClick={() => setPickerOpen(false)}>
                    ✕ ปิด
                  </button>
                </div>
                <div className="lb-grid">
                  {CHARACTERS.map((c) => {
                    const locked = c.unlockKey !== "free" && unlocked.indexOf(c.id) < 0;
                    return (
                      <button
                        key={c.id}
                        className={"lb-c" + (myChar === c.id ? " on" : "") + (locked ? " locked" : "")}
                        disabled={locked}
                        onClick={() => !locked && pickCharacter(c.id)}
                      >
                        <span className="av" style={{ background: locked ? "#222" : hex(c.color) }}>
                          {locked ? "🔒" : c.name[0]}
                        </span>
                        <span>
                          <span className="nm">{locked ? "ล็อก" : c.name}</span>
                          <span className="cl">
                            {c.clsTh} · HP {c.hp} · {c.startTh}
                          </span>
                          {locked && <span className="lk">ปลดล็อก: {c.unlockTh}</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="mp-note" style={{ marginTop: 10 }}>
                  ตัวละครที่ล็อกต้องปลดในเกมก่อน (เซฟเดียวกัน) — พอปลดแล้วกลับมาเลือกที่นี่ได้เลย
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <>
        <button className="mp-pause" type="button" aria-label="หยุดเกม" title="หยุดเกม" onClick={pauseGame}>
          ⏸
        </button>
        <button className="mp-settings-trigger" type="button" aria-label="ตั้งค่า" title="ตั้งค่า" onClick={() => setSettingsOpen(true)}>
          ⚙ ตั้งค่า
        </button>
        {settingsOpen && (
          <div className="mp-settings-backdrop" onClick={() => setSettingsOpen(false)}>
            <div className="mp-settings-card" onClick={(e) => e.stopPropagation()}>
              <div className="mp-settings-title">⚙ ตั้งค่าระหว่างเล่น</div>
              <div className="mp-settings-sub">เมนูด่วนสำหรับมือถือ · ปุ่มควบคุมเกมหลักยังอยู่ตำแหน่งเดิม</div>
              <button className="mp-settings-action" onClick={() => { setSettingsOpen(false); pauseGame(); }}>
                ⏸ เปิดเมนูพักเกม
              </button>
              <button className="mp-settings-action" onClick={() => { setSettingsOpen(false); rotateScreen(); }}>
                ↻ หมุนจอ / เต็มจอ
              </button>
              <button className="mp-settings-action" onClick={() => { setSettingsOpen(false); setPanelOpen(true); }}>
                🌐 ตั้งค่าเล่นออนไลน์ / ห้อง
              </button>
              <button className="mp-settings-close" onClick={() => setSettingsOpen(false)}>ปิดเมนู</button>
            </div>
          </div>
        )}
      </>

      {/* ------------------------------------------- in-game / join controls */}
      <div className="mp-ui" ref={uiRef} style={{ display: showLobby ? "none" : "block" }}>
        {panelOpen && (
          <div className="mp-panel">
            <div className="mp-hd">
              <b>{room ? "🌐 ในเกมกับเพื่อน" : "🌐 เล่นออนไลน์"}</b>
              <button className="mp-btn" style={{ padding: "2px 8px" }} onClick={() => setPanelOpen(false)}>
                ✕
              </button>
            </div>

            <div className="mp-bd">
              {!room ? (
                <>
                  <div>
                    <div className="mp-lb">ชื่อที่จะแสดงให้เพื่อนเห็น</div>
                    <input
                      className="mp-in"
                      value={name}
                      maxLength={18}
                      placeholder="ผู้รอดชีวิต"
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                  <div>
                    <div className="mp-lb">รหัสห้อง</div>
                    <div className="mp-row">
                      <input
                        className="mp-in"
                        value={codeInput}
                        maxLength={16}
                        placeholder="RED-XXXX"
                        onChange={(e) => setCodeInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") join(codeInput || randomCode());
                        }}
                      />
                      <button className="mp-go" disabled={busy} onClick={() => join(codeInput || randomCode())}>
                        {busy ? "กำลังเข้า…" : "เข้าห้อง"}
                      </button>
                    </div>
                  </div>
                  <button className="mp-go ghost" disabled={busy} onClick={() => join(randomCode())}>
                    🎲 สุ่มรหัสห้องใหม่
                  </button>
                  <div className="mp-st">
                    <span className={"mp-dot" + (hooksOk ? "" : " off")} />
                    {status}
                  </div>
                  <div className="mp-note">
                    เข้าห้องแล้วจะเจอกันที่<strong style={{ color: "#d9c9c9" }}>ล็อบบี้</strong>:
                    เห็นตัวละครกัน เลือกตัว กดพร้อม แล้วหัวหน้าห้องกดเริ่มเกม ทุกคนเข้าด่านพร้อมกัน
                  </div>
                </>
              ) : (
                <>
                  <div className="mp-lb">
                    ในห้อง {onlineCount} คน · ห้อง <b style={{ color: "#ffd9d9" }}>{room}</b>{" "}
                    <button className="mp-go ghost" style={{ padding: "1px 7px", fontSize: 11 }} onClick={copyCode}>
                      คัดลอก
                    </button>
                  </div>
                  <div className="lb-pl">
                    <div className="lb-p">
                      <i className={ready ? "" : "wait"} />
                      <span className="nm">{nameRef.current} (คุณ)</span>
                      <span className="ch">{myCharDef.name}</span>
                    </div>
                    {peers.map((p) => (
                      <div className="lb-p" key={p.id}>
                        <i className={p.ready ? "" : "wait"} />
                        <span className="nm">{p.name}</span>
                        <span className="ch">{charOf(p.charId).name}</span>
                      </div>
                    ))}
                  </div>
                  <div>
                    <div className="mp-lb">แชท (กด L ในเกมเพื่อปล่อยเมาส์ — เวลาไม่หยุด)</div>
                    <div className="mp-log" style={{ height: 84 }}>
                      {chat.length === 0 && <div className="mp-msg sys">ยังไม่มีข้อความ</div>}
                      {chat.map((c) =>
                        c.sys ? (
                          <div className="mp-msg sys" key={c.id}>
                            · {c.text}
                          </div>
                        ) : (
                          <div className={"mp-msg" + (c.mine ? " mine" : "")} key={c.id}>
                            <u>{c.from}</u>
                            {c.text}
                          </div>
                        )
                      )}
                    </div>
                    <div className="mp-row" style={{ marginTop: 6 }}>
                      <input
                        className="mp-in"
                        value={draft}
                        maxLength={200}
                        placeholder="พิมพ์ข้อความ…"
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") sendChat();
                        }}
                      />
                      <button className="mp-go" style={{ flex: "0 0 auto" }} onClick={sendChat}>
                        ส่ง
                      </button>
                    </div>
                  </div>
                  {hint && <div className="mp-hint">💬 {hint}</div>}
                  <div className="mp-st">
                    <span className="mp-dot" />
                    {status}
                  </div>
                  <div className="mp-row">
                    <button className="mp-go ghost" disabled={busy} onClick={leave}>
                      ออกจากห้อง
                    </button>
                  </div>
                  <div className="mp-note">
                    ซิงก์ผู้เล่นเรียลไทม์ผ่าน WebRTC — ศัตรู/ของ/คลื่นยังเป็นคนละโลก
                    (ดู <code>docs/co-op-shared-world-spec.md</code>)
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        <div className="mp-actions">
          <button className="mp-btn mp-orient" onClick={rotateScreen}>
            {isFullscreen ? "↙ ออกจากเต็มจอ" : "↻ หมุนจอ + เต็มจอ"}
          </button>
          <button className="mp-btn" onClick={() => setPanelOpen((v) => !v)}>
            {buttonLabel}
          </button>
        </div>
        {orientationHint && <div className="mp-orient-hint">{orientationHint}</div>}
      </div>
    </>
  );
}
