import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { joinRoom } from "trystero";
// Load the original game, the translation files and the online co-op bridge
// from the repository root.
import gameHtml from "./game.html?raw";
import i18nScript from "./i18n.js?raw";
import i18nDict from "./i18n-dict.txt?raw";
import mpBridge from "./mp-bridge.js?raw";
import tweaks from "./tweaks.js?raw";

/* Globally unique room namespace for this game. Rooms are discovered through
 * public decentralised relays (no server to host, no accounts, no keys). */
const APP_ID = "djtr-gorge-online.don-t-join-team-red";
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const MAX_PEERS_SHOWN = 8;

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
    "</script><script>" +
    mpBridge +
    "</script><script>" +
    tweaks +
    "</script>";
  return gameHtml.replace("</head>", () => inject + "</head>");
}

type CharInfo = { id: string; color: number; weapon: string | null };
type Peer = { id: string; name: string; charId: string; since: number };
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

export default function App() {
  const frame = useRef<HTMLIFrameElement>(null);
  const uiRef = useRef<HTMLDivElement>(null);
  const doc = useMemo(buildDoc, []);

  const [name, setName] = useState(() => readStored("djtr_mp_name", ""));
  const [codeInput, setCodeInput] = useState("");
  const [room, setRoom] = useState<string | null>(null);
  const [status, setStatus] = useState("ยังไม่เข้าห้อง");
  const [peers, setPeers] = useState<Peer[]>([]);
  const [chat, setChat] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hooksOk, setHooksOk] = useState(false);

  const roomRef = useRef<any>(null);
  const trRef = useRef<any>(null);
  const pfRef = useRef<any>(null);
  const chatActionRef = useRef<any>(null);
  const peersRef = useRef<Map<string, Peer>>(new Map());
  const charRef = useRef<CharInfo | null>(null);
  const nameRef = useRef<string>("");
  const lineId = useRef(0);
  const logRef = useRef<HTMLDivElement>(null);

  nameRef.current = name.trim() || "ผู้รอดชีวิต";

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
      const cur = peersRef.current.get(id) || { id, name: "ผู้เล่น", charId: "dell", since: Date.now() };
      peersRef.current.set(id, { ...cur, ...(info || {}) });
      syncPeers();
    },
    [syncPeers]
  );

  const dropPeer = useCallback(
    (id: string) => {
      peersRef.current.delete(id);
      syncPeers();
    },
    [syncPeers]
  );

  const peerName = useCallback((id: string) => peersRef.current.get(id)?.name || "ผู้เล่น", []);

  /* ------------------------------------------------ messages from the game */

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
              })
              .catch(() => {});
          }
        }
        if (trRef.current && roomRef.current) {
          trRef.current.set({ p: d.p, ry: d.ry, s: d.s }).catch(() => {});
        }
      } else if (d.t === "mp-ready") {
        setHooksOk(!!d.hooks);
      } else if (d.t === "mp-error") {
        setStatus("ข้อผิดพลาดในเกม: " + String(d.msg).slice(0, 80));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  /* ---------------------------------------------- keep the iframe focused */

  useEffect(() => {
    const focus = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (uiRef.current && t && uiRef.current.contains(t)) return;
      frame.current?.focus();
    };
    focus(new MouseEvent("click"));
    window.addEventListener("click", focus);
    return () => window.removeEventListener("click", focus);
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [chat]);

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
    peersRef.current.clear();
    syncPeers();
    postToGame({ t: "mp-disable" });
    setRoom(null);
    setStatus("ออกห้องแล้ว");
    pushLine({ from: "", text: "ออกจากห้องแล้ว", sys: true });
    setBusy(false);
  }, [postToGame, pushLine, syncPeers]);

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

      setBusy(true);
      setStatus("กำลังเชื่อมต่อ…");
      try {
        const r = joinRoom(
          { appId: APP_ID, identity: "none", turnConfig: TURN_SERVERS },
          roomCode.toLowerCase()
        );
        roomRef.current = r;

        const tr = r.makeUserState<any>("t", null);
        const pf = r.makeUserState<any>("p", { name: nm, charId: "dell", color: 0, weapon: null });
        const ch = r.makeAction<string>("c");
        trRef.current = tr;
        pfRef.current = pf;
        chatActionRef.current = ch;

        pf.onChange((v: any, ctx: any) => {
          if (ctx.self || !v) return;
          upsertPeer(ctx.userId, { name: v.name || "ผู้เล่น", charId: v.charId || "dell" });
          postToGame({
            t: "mp-char",
            id: ctx.userId,
            name: v.name || "ผู้เล่น",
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
          /* state arrives ~15x/second — only touch React state for a new peer */
          if (!peersRef.current.has(ctx.userId)) upsertPeer(ctx.userId);
          postToGame({
            t: "mp-state",
            id: ctx.userId,
            name: peerName(ctx.userId),
            p: v.p,
            ry: v.ry,
            s: v.s,
          });
        });

        ch.onMessage((text: any, ctx: any) => {
          pushLine({ from: peerName(ctx.userId), text: String(text).slice(0, 200) });
        });

        r.onUserJoin(({ userId }: any) => {
          upsertPeer(userId);
          postToGame({ t: "mp-peer", id: userId, name: peerName(userId) });
          pushLine({ from: "", text: "มีผู้เล่นเข้าห้อง", sys: true });
        });

        r.onUserLeave(({ userId }: any) => {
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
        void self;

        pf.set({
          name: nm,
          charId: charRef.current?.id || "dell",
          color: charRef.current?.color || 0,
          weapon: charRef.current?.weapon || null,
        }).catch(() => {});

        setRoom(roomCode);
        setCodeInput(roomCode);
        setStatus("ออนไลน์อยู่ · ห้อง " + roomCode);
        postToGame({ t: "mp-init" });
        pushLine({ from: "", text: "เข้าห้อง " + roomCode + " แล้ว — ส่งรหัสนี้ให้เพื่อน", sys: true });
      } catch (e: any) {
        setStatus("เข้าห้องไม่สำเร็จ: " + String((e && e.message) || e).slice(0, 80));
        roomRef.current = null;
      } finally {
        setBusy(false);
      }
    },
    [busy, dropPeer, peerName, postToGame, pushLine, upsertPeer]
  );

  const sendChat = useCallback(() => {
    const text = draft.trim();
    if (!text) return;
    if (chatActionRef.current) {
      try {
        const res = chatActionRef.current.send(text.slice(0, 200));
        if (res && typeof res.catch === "function") res.catch(() => {});
      } catch (e) {}
    }
    pushLine({ from: nameRef.current, text: text.slice(0, 200), mine: true });
    setDraft("");
  }, [draft, pushLine]);

  const copyCode = useCallback(async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room);
      setStatus("คัดลอกรหัสห้องแล้ว");
    } catch (e) {
      setStatus("คัดลอกไม่ได้ — จำรหัสห้อง " + room);
    }
  }, [room]);

  /* ------------------------------------------------------------- rendering */

  const onlineCount = peers.length + (room ? 1 : 0);

  return (
    <>
      <style>{`
        .mp-ui{position:fixed;right:12px;bottom:12px;z-index:2147483000;
          font-family:'Kanit','Noto Sans Thai',sans-serif;color:#e8e2e2}
        .mp-btn{pointer-events:auto;cursor:pointer;border:1px solid rgba(226,59,59,.6);
          background:rgba(12,8,8,.86);color:#ffd9d9;border-radius:4px;padding:7px 13px;
          font:600 13px/1.3 'Kanit',sans-serif;letter-spacing:.04em;
          box-shadow:0 2px 14px rgba(0,0,0,.6);backdrop-filter:blur(3px)}
        .mp-btn:hover{background:rgba(120,20,20,.85);color:#fff}
        .mp-panel{pointer-events:auto;width:min(340px,calc(100vw - 24px));margin-bottom:8px;
          background:rgba(10,7,7,.94);border:1px solid rgba(226,59,59,.45);border-radius:6px;
          box-shadow:0 8px 34px rgba(0,0,0,.75);overflow:hidden}
        .mp-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;
          padding:8px 11px;background:linear-gradient(180deg,rgba(120,20,20,.55),rgba(40,10,10,.35));
          border-bottom:1px solid rgba(226,59,59,.35)}
        .mp-hd b{font:600 13px/1.2 'Kanit',sans-serif;letter-spacing:.08em;color:#ffe1e1}
        .mp-bd{padding:10px 11px;display:flex;flex-direction:column;gap:8px}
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
        .mp-go:disabled{opacity:.45;cursor:default}
        .mp-st{font:400 11.5px/1.5 'Kanit',sans-serif;color:#e2b9b9;min-height:17px}
        .mp-code{display:flex;align-items:center;gap:8px;background:rgba(226,59,59,.13);
          border:1px dashed rgba(226,59,59,.55);border-radius:4px;padding:7px 9px}
        .mp-code b{font:600 18px/1 'Kanit',monospace;letter-spacing:.16em;color:#ffdede}
        .mp-pl{display:flex;flex-wrap:wrap;gap:5px}
        .mp-chip{display:inline-flex;align-items:center;gap:5px;background:rgba(255,255,255,.07);
          border:1px solid rgba(255,255,255,.14);border-radius:99px;padding:2px 9px 2px 7px;
          font:400 11.5px/1.7 'Kanit',sans-serif;color:#e9dede}
        .mp-chip i{width:6px;height:6px;border-radius:50%;background:#4fd07a;box-shadow:0 0 6px #4fd07a}
        .mp-log{height:112px;overflow-y:auto;background:rgba(0,0,0,.42);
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
        @media (max-width:520px){
          .mp-ui{right:8px;bottom:44px;left:8px}
          .mp-panel{width:100%}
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
          height: "100%",
          border: 0,
          background: "#000",
        }}
      />

      <div className="mp-ui" ref={uiRef}>
        {panelOpen && (
          <div className="mp-panel">
            <div className="mp-hd">
              <b>🌐 เล่นออนไลน์</b>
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
                    สร้างห้องแล้วส่งรหัสให้เพื่อน — เพื่อนกด “เข้าห้อง” แล้วกรอกรหัสนั้น
                    ทั้งสองฝ่ายต้อง<strong style={{ color: "#d9c9c9" }}>เริ่มเกมเข้าภารกิจก่อน</strong>
                    ถึงจะเห็นตัวละครของกันและกัน
                  </div>
                </>
              ) : (
                <>
                  <div className="mp-code">
                    <span className="mp-lb" style={{ color: "#e8c9c9" }}>
                      รหัสห้อง
                    </span>
                    <b>{room}</b>
                    <button className="mp-go ghost" style={{ flex: "0 0 auto", padding: "3px 9px" }} onClick={copyCode}>
                      คัดลอก
                    </button>
                  </div>

                  <div>
                    <div className="mp-lb">
                      ในห้องนี้ ({onlineCount} คน) — คุณคือ <span style={{ color: "#ffd9d9" }}>{nameRef.current}</span>
                    </div>
                    <div className="mp-pl">
                      {peers.length === 0 && <span className="mp-chip">ยังไม่เห็นเพื่อน — ส่งรหัสห้องให้เพื่อนก่อน</span>}
                      {peers.map((p) => (
                        <span className="mp-chip" key={p.id}>
                          <i /> {p.name}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mp-lb">แชท (กด ESC ในเกมก่อนพิมพ์)</div>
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
                    โหมดนี้ซิงก์ <strong style={{ color: "#d9c9c9" }}>ตำแหน่ง ท่าทาง อาวุธ และแชท</strong>{" "}
                    ของผู้เล่นแต่ละคนแบบเรียลไทม์ผ่าน WebRTC (ไม่ผ่านเซิร์ฟเวอร์) —
                    แต่ศัตรู ความเสียหาย และสถานะฐานยังเป็นของโลกแต่ละคนอยู่
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button className="mp-btn" onClick={() => setPanelOpen((v) => !v)}>
            {room ? `🟢 ห้อง ${room} · ${onlineCount} คน` : "🌐 เล่นออนไลน์"}
          </button>
        </div>
      </div>
    </>
  );
}
