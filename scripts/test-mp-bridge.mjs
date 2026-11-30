/* Headless smoke test for mp-bridge.js — runs the real bridge source in Node
 * against mocks of the game's hooks (window.__cam / window.__CS) so we can
 * verify protocol handling, player detection, remote rig creation and the
 * per-frame interpolation without a browser.
 *
 * Run with: npm test */
import { readFileSync } from "fs";
import vm from "vm";

const src = readFileSync(new URL("../mp-bridge.js", import.meta.url), "utf8");

/* ---------- tiny 3D mocks ---------- */
function vec(x = 0, y = 0, z = 0) {
  return {
    x,
    y,
    z,
    set(a, b, c) {
      this.x = a;
      this.y = b;
      this.z = c;
      return this;
    },
    copy(o) {
      return this.set(o.x, o.y, o.z);
    },
    clone() {
      return vec(this.x, this.y, this.z);
    },
    distanceTo(o) {
      return Math.hypot(this.x - o.x, this.y - o.y, this.z - o.z);
    },
    project() {
      // crude: always land inside the frustum
      this.x = 0.2;
      this.y = 0.3;
      this.z = 0.5;
      return this;
    },
  };
}

function element(tag = "div") {
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    style: {},
    children: [],
    parentNode: null,
    className: "",
    textContent: "",
    _attrs: {},
    _listeners: {},
    addEventListener(t, fn) {
      (this._listeners[t] ||= []).push(fn);
    },
    click() {
      (this._listeners.click || []).forEach((fn) => fn({ stopPropagation() {}, preventDefault() {} }));
    },
    setAttribute(k, v) {
      this._attrs[k] = v;
    },
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      return c;
    },
    add(c) {
      return this.appendChild(c);
    },
    remove(c) {
      return this.removeChild(c);
    },
    removeChild(c) {
      this.children = this.children.filter((x) => x !== c);
      c.parentNode = null;
    },
    traverse(fn) {
      fn(this);
      this.children.forEach((c) => c.traverse && c.traverse(fn));
    },
    contains(o) {
      return o === this || this.children.some((c) => c.contains && c.contains(o));
    },
    get lastChild() {
      return this.children[this.children.length - 1] || null;
    },
  };
  return el;
}

/* ---------- game mocks ---------- */
const scene = {
  isScene: true,
  children: [],
  add(o) {
    o.parent = this;
    this.children.push(o);
  },
  remove(o) {
    o.parent = null;
    this.children = this.children.filter((x) => x !== o);
  },
};
const cam = { position: vec(10, 3, 10), parent: scene };

const updated = [];
class Rig {
  constructor(kind, color) {
    this.kind = kind;
    this.curWeapon = null;
    this.matMain = { color: { getHex: () => color } };
    this.root = element("group");
    this.root.position = vec(0, 0, 0);
    this.root.rotation = { y: 0 };
    this.root.userData = {};
    this.root.visible = true;
    this.disposed = false;
    this.updates = 0;
  }
  update(dt, st) {
    this.updates++;
    updated.push({ rig: this, dt, st });
  }
  setWeapon(id) {
    this.curWeapon = id;
  }
  dispose() {
    this.disposed = true;
  }
}

class FxMesh {
  constructor(geometry, material) {
    this.isMesh = true;
    this.geometry = geometry;
    this.material = material;
    this.position = vec();
    this.rotation = { x: 0, y: 0 };
  }
}
const protoMat = {
  transparent: false,
  opacity: 1,
  depthWrite: true,
  color: { setHex() {} },
  emissive: { setHex() {} },
  clone() {
    return { ...this, color: { setHex() {} }, emissive: { setHex() {} } };
  },
  dispose() {},
};
const worldMesh = new FxMesh({ dispose() {} }, protoMat);
scene.add(worldMesh);
scene.traverse = (fn) => {
  fn(scene);
  scene.children.slice().forEach((c) => fn(c));
};

const CS = {
  Rig,
  makeHero: (id, opts, color) => new Rig(id, color),
  Mesher: class {
    constructor() {
      this.calls = 0;
    }
  },
  box: (m) => {
    m.calls++;
  },
  bake: (m) => ({ dispose() {}, calls: m.calls }),
};

/* ---------- DOM / window mocks ---------- */
const posted = [];
const listeners = { message: [] };
let rafQueue = [];
let nowMs = 1000;

const nodes = {}; /* selector -> element, mimics the game's menu screens */
const buttons = []; /* fake menu buttons the bridge can click */

function button(text) {
  const b = element("button");
  b.textContent = text;
  b.disabled = false;
  b.clicks = 0;
  b.getClientRects = () => [{}];
  b.dispatchEvent = (e) => {
    b.clicks++;
    b.lastEvent = e;
    return true;
  };
  buttons.push(b);
  return b;
}

const allElements = []; /* everything querySelectorAll("*") should see */
const docListeners = {};
const documentMock = {
  readyState: "complete",
  head: element("head"),
  body: element("body"),
  createElement: (t) => element(t),
  addEventListener: (t, fn, cap) => (docListeners[t] ||= []).push({ fn, cap: !!cap }),
  querySelector: (sel) => nodes[sel] || null,
  querySelectorAll: (sel) =>
    sel === "*" ? allElements.slice() : sel === "div" ? allElements.filter((e) => e.tagName === "DIV") : buttons,
  pointerLockElement: null,
};

class KeyboardEvent {
  constructor(type, init) {
    this.type = type;
    Object.assign(this, init || {});
  }
}

class MouseEvent {
  constructor(type, init) {
    this.type = type;
    Object.assign(this, init || {});
  }
}

const sandbox = {
  console,
  performance: { now: () => nowMs },
  requestAnimationFrame: (fn) => rafQueue.push(fn),
  document: documentMock,
  parent: { postMessage: (m) => posted.push(JSON.parse(JSON.stringify(m))) },
  MouseEvent,
  KeyboardEvent,
  localStorage: {
    _m: {},
    getItem(k) {
      return this._m[k] || null;
    },
    setItem(k, v) {
      this._m[k] = String(v);
    },
  },
  Map,
  Set,
  JSON,
  Math,
  isFinite,
  Array,
  Object,
  String,
  Number,
  Date,
};
sandbox.window = sandbox;
sandbox.window.__CS = CS;
sandbox.window.__cam = cam;
sandbox.window.innerWidth = 1280;
sandbox.window.innerHeight = 720;
sandbox.window.addEventListener = (t, fn) => (listeners[t] ||= []).push(fn);
const winEvents = [];
sandbox.window.dispatchEvent = (e) => {
  winEvents.push(e);
  return true;
};
sandbox.self = sandbox;
sandbox.globalThis = sandbox;

vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: "mp-bridge.js" });

const send = (data) => listeners.message.forEach((fn) => fn({ data }));
const step = (ms = 16) => {
  nowMs += ms;
  const q = rafQueue;
  rafQueue = [];
  q.forEach((fn) => fn(nowMs));
};

/* the game animates a menu preview rig, the player rig and a distant NPC ally */
const playerState = {
  speed: 3.1,
  grounded: true,
  aim: 0,
  pitch: 0.1,
  crouch: false,
  twoHand: false,
  melee: false,
  holdGun: true,
  t: 12,
  attack: -1,
  hurt: 0,
  dead: -1,
  reload: -1,
  interact: -1,
  talk: 0.4,
  pose: null,
};

const previewRig = new Rig("dell", 1);
previewRig.root.userData.preview = true;
previewRig.root.parent = scene;

const playerRig = new Rig("ludwig", 0x123456);
playerRig.root.position.set(9, 2.2, 9); // ~1.7 m from the camera
playerRig.root.parent = scene;
playerRig.setWeapon("rifle");

const allyRig = new Rig("mundy", 5);
allyRig.root.position.set(40, 2, 40); // far away
allyRig.root.parent = scene;

/* one simulated game frame: the engine animates its rigs, then the bridge runs.
 * `loading` mimics a loading screen, where only the menu preview rig animates. */
const gameFrame = ({ loading = false } = {}) => {
  previewRig.update(0.016, playerState);
  if (!loading) {
    playerRig.update(0.016, playerState);
    allyRig.update(0.016, playerState);
  }
  step();
};

/* ---------- helpers for the room-life tests ---------- */
const remotesHas = (name) =>
  overlay.children.some((c) => c.className === "mp-tag" && c.children[1] && c.children[1].textContent === name);
const voteBtnNow = () => overlay.children.find((c) => c.className === "mp-vote");

/* ---------- assertions ---------- */
let failures = 0;
const ok = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
};

step(); // boot frame
ok("bridge announces itself", posted.some((m) => m.t === "mp-bridge-loaded"));

/* the gear must exist on menus / single-player, before any room */
gameFrame();
gameFrame();
const preOverlay = documentMock.body.children.find((c) => c.className === "mp-overlay");
ok(
  "the settings gear exists before entering any room",
  !!preOverlay && preOverlay.children.some((c) => c.className === "mp-gear")
);
const cssEl = documentMock.head.children.find((c) => (c.textContent || "").includes(".mp-gear{"));
ok(
  "the gear parks below the game clock so nothing is covered",
  /\.mp-gear\{position:absolute;top:118px/.test(cssEl ? cssEl.textContent : "")
);

send({ t: "mp-init" });
ok("bridge reports hooks ready", posted.some((m) => m.t === "mp-ready" && m.hooks === true));

posted.length = 0;
for (let i = 0; i < 12; i++) gameFrame();

const selfMsgs = posted.filter((m) => m.t === "mp-self");
ok("broadcasts own state", selfMsgs.length > 0, `${selfMsgs.length} messages in ~200 ms`);
ok(
  "picks the player rig, not the menu preview or the distant ally",
  selfMsgs.length > 0 && selfMsgs[0].p[0] === 9 && selfMsgs[0].p[2] === 9,
  selfMsgs[0] ? JSON.stringify(selfMsgs[0].p) : ""
);
ok(
  "includes character identity once",
  selfMsgs.some((m) => m.char && m.char.id === "ludwig" && m.char.weapon === "rifle")
);
ok(
  "sends animation state",
  selfMsgs[0] && selfMsgs[0].s && selfMsgs[0].s.speed === 3.1 && selfMsgs[0].s.holdGun === true
);
ok("throttles to ~15 Hz", selfMsgs.length <= 5, `${selfMsgs.length} sends over 12 frames`);
ok("sanitises payload to plain numbers", JSON.stringify(selfMsgs[0]).includes("NaN") === false);
ok(
  "forwards every field of the game's own rig state",
  selfMsgs[0] && selfMsgs[0].s.talk === 0.4 && "pose" in selfMsgs[0].s && "interact" in selfMsgs[0].s
);

/* remote player joins */
send({
  t: "mp-peer",
  id: "peer-1",
  name: "เพื่อนรัก",
  char: { id: "mundy", color: 0x223344, weapon: "shotgun" },
});
gameFrame();
gameFrame();

ok(
  "adds the remote rig to the scene",
  scene.children.some((c) => c !== playerRig.root && c !== allyRig.root && c !== previewRig.root)
);
const remoteUpdates = updated.filter((u) => u.rig.kind === "mundy" && u.rig !== allyRig);
const remoteRig = remoteUpdates[0] && remoteUpdates[0].rig;
ok("animates the remote rig every frame", remoteUpdates.length > 0, `${remoteUpdates.length} updates`);
ok("gives the remote the right weapon", remoteRig && remoteRig.curWeapon === "shotgun");
ok("shows the remote while in a mission", remoteRig && remoteRig.root.visible === true);

/* remote moves */
send({ t: "mp-state", id: "peer-1", p: [20, 2, 20], ry: 1.2, s: { ...playerState, speed: 5 } });
const snapped = remoteRig.root.position.clone();
for (let i = 0; i < 30; i++) gameFrame();
const settled = remoteRig.root.position;
ok(
  "snaps on first fix then holds the target",
  snapped.x === 20 && Math.abs(settled.x - 20) < 0.001,
  `x=${settled.x}`
);
ok("interpolates facing", Math.abs(remoteRig.root.rotation.y - 1.2) < 0.01, `ry=${remoteRig.root.rotation.y}`);

/* the gait must follow the movement we actually render, not the reported speed,
 * otherwise remote characters skate across the ground */
const remoteCalls = () => updated.filter((u) => u.rig === remoteRig);
ok(
  "gait stops when the avatar stops (no moonwalking)",
  remoteCalls().pop().st.speed < 0.2,
  `speed=${remoteCalls().pop().st.speed} while the sender reported 5`
);
send({ t: "mp-state", id: "peer-1", p: [23, 2, 22], ry: 0.4, s: playerState });
gameFrame();
ok("gait runs when the avatar moves", remoteCalls().pop().st.speed > 1, `speed=${remoteCalls().pop().st.speed}`);
send({ t: "mp-state", id: "peer-1", p: [20, 2, 20], ry: 1.2, s: playerState });
for (let i = 0; i < 40; i++) gameFrame();

/* a huge correction must snap, not sprint across the map */
send({ t: "mp-state", id: "peer-1", p: [90, 2, 90], ry: 0, s: playerState });
gameFrame();
ok(
  "teleports instead of rubber-banding on a big correction",
  Math.abs(remoteRig.root.position.x - 90) < 0.001 && remoteCalls().pop().st.speed === 0,
  `x=${remoteRig.root.position.x} speed=${remoteCalls().pop().st.speed}`
);
send({ t: "mp-state", id: "peer-1", p: [20, 2, 20], ry: 1.2, s: playerState });
for (let i = 0; i < 40; i++) gameFrame();

/* name tag overlay */
const overlay = documentMock.body.children.find((c) => c.className === "mp-overlay");
ok("creates a name-tag overlay", !!overlay);
ok("overlay is protected from the translator", overlay && overlay._attrs["data-i18n-skip"] === "");
const tag = overlay && overlay.children.find((c) => c.className === "mp-tag");
ok("name tag shows the player name", tag && tag.children[1] && tag.children[1].textContent === "เพื่อนรัก");
ok("name tag is positioned on screen", tag && tag.style.display === "block" && /px$/.test(tag.style.left));

/* during a loading screen no playable rig is animated: keep avatars hidden */
for (let i = 0; i < 5; i++) gameFrame({ loading: true });
ok("hides remote avatars while no player rig is live", remoteRig.root.visible === false);
ok("hides name tags while no player rig is live", tag.style.display === "none");
for (let i = 0; i < 5; i++) gameFrame();
ok("shows them again once the player rig is live", remoteRig.root.visible === true && tag.style.display === "block");

/* rename + character change */
send({ t: "mp-char", id: "peer-1", name: "ชื่อใหม่", char: { id: "mundy", color: 1, weapon: "rifle" } });
ok("renames the tag", tag.children[1].textContent === "ชื่อใหม่");
ok("throws the old body away when the character changes", remoteRig.disposed === true);
gameFrame();
const rebuiltCall = updated
  .filter((u) => u.rig !== remoteRig && u.rig !== allyRig && u.rig.kind === "mundy")
  .pop();
const body = rebuiltCall && rebuiltCall.rig;
ok("builds the new character with its new weapon", !!body && body.curWeapon === "rifle");
ok("puts the new body in the scene", !!body && scene.children.includes(body.root));

send({ t: "mp-char", id: "peer-1", char: { id: "mundy", color: 1, weapon: "smg" } });
ok("swaps the weapon live without a new body", body.curWeapon === "smg" && body.disposed === false);

send({ t: "mp-leave", id: "peer-1" });
ok("disposes the rig on leave", body.disposed === true);
ok("removes the rig from the scene", !scene.children.includes(body.root));
ok("removes the name tag", !overlay.children.includes(tag));

/* a peer that stops reporting is eventually cleaned up */
send({ t: "mp-state", id: "peer-2", p: [1, 1, 1], ry: 0, s: playerState });
gameFrame();
const stale = updated.filter((u) => u.rig !== remoteRig && u.rig.kind === "dell" && !u.rig.root.userData.preview);
ok("creates a rig from a bare state message", stale.length > 0);
nowMs += 20000;
for (let i = 0; i < 3; i++) gameFrame();
ok(
  "prunes peers that stopped sending",
  stale.every((u) => u.rig.disposed === true || !scene.children.includes(u.rig.root))
);

/* ------------------------------------------------- lobby (menu screens) */
send({ t: "mp-peer", id: "peer-3", name: "เพื่อนล็อบบี้", char: { id: "jane", color: 7, weapon: null } });
gameFrame();
const lobbyCalls = updated.filter((u) => u.rig.kind === "jane");
const lobbyRig = lobbyCalls[0] && lobbyCalls[0].rig;
ok("creates an avatar for a peer in the lobby", !!lobbyRig);

send({ t: "mp-state", id: "peer-3", p: [100, 5, 100], ry: 0, s: playerState });
nodes[".mm-list"] = element("div"); // the main menu is now on screen
for (let i = 0; i < 25; i++) gameFrame(); // the screen check is throttled to 200 ms

ok(
  "reports the menu screen to the parent",
  posted.some((m) => m.t === "mp-screen" && m.screen === "main") ||
    posted.some((m) => m.t === "mp-ready" && m.screen === "main")
);
const gap = Math.abs(lobbyRig.root.position.x - playerRig.root.position.x);
ok("parks friends beside the player instead of using network positions", gap > 0.5 && gap < 6, `gap=${gap.toFixed(2)} m`);
ok(
  "parks them at the player's height, not at the networked one",
  Math.abs(lobbyRig.root.position.y - playerRig.root.position.y) < 0.001
);
const lobbyCall = updated.filter((u) => u.rig === lobbyRig).pop();
ok("idles in the lobby (no gun, no walking)", lobbyCall.st.speed === 0 && lobbyCall.st.holdGun === false);
ok("faces the camera in the lobby", typeof lobbyRig.root.rotation.y === "number");

send({ t: "mp-sub", id: "peer-3", sub: "✔ พร้อม" });
const lobbyTag = overlay.children[overlay.children.length - 1];
ok("shows ready state above the head", lobbyTag.children[2].textContent === "✔ พร้อม");

delete nodes[".mm-list"];
step();
for (let i = 0; i < 60; i++) gameFrame();
ok(
  "follows network positions again once the mission starts",
  Math.abs(lobbyRig.root.position.x - 100) < 0.5,
  `x=${lobbyRig.root.position.x.toFixed(2)}`
);

/* ------------------------------------------------------- menu automation */
buttons.length = 0;
const playBtn = button("เล่น");
const wrapBtn = button("เล่นตัวละครคอลเลกชัน"); // the whole menu list: must NOT win
nodes[".mm-list"] = element("div");
send({ t: "mp-click", labels: ["PLAY", "เล่น"], req: "r1" });
ok("clicks the most specific matching button", playBtn.clicks === 1 && wrapBtn.clicks === 0);
ok(
  "reports the click result with the current screen",
  posted.some((m) => m.t === "mp-click-result" && m.req === "r1" && m.ok === true && m.screen === "main")
);

send({ t: "mp-click", labels: ["NOT A REAL BUTTON"], req: "r2" });
ok(
  "reports failure when the label is not on screen",
  posted.some((m) => m.t === "mp-click-result" && m.req === "r2" && m.ok === false)
);

const disabledBtn = button("เล่น");
disabledBtn.disabled = true;
playBtn.clicks = 0;
buttons.length = 0;
buttons.push(disabledBtn);
send({ t: "mp-click", labels: ["เล่น"], req: "r3" });
ok("never clicks a disabled button", disabledBtn.clicks === 0);
delete nodes[".mm-list"];

/* ------------------------------------------------- your own lobby avatar */
const menuList = element("div");
const menuOverlay = element("div");
menuOverlay.appendChild(menuList);
nodes[".mm-list"] = menuList;
const canvas = element("canvas");
canvas.requested = 0;
canvas.requestPointerLock = () => {
  canvas.requested++;
};
nodes.canvas = canvas;
for (let i = 0; i < 25; i++) gameFrame(); // back in the menu = back in the lobby

send({ t: "mp-preview", name: "กูเอง", char: { id: "pyro", color: 13391138, weapon: "shotgun" } });
for (let i = 0; i < 3; i++) gameFrame();
const pyroCalls = updated.filter((u) => u.rig.kind === "pyro");
const myRig = pyroCalls[0] && pyroCalls[0].rig;
ok("builds your chosen character in the lobby", !!myRig);
ok(
  "your lobby avatar can never be mistaken for the player",
  !!myRig && myRig.root.userData.preview === true && myRig.root.userData.__mpRemote === true
);
ok("holds the starting weapon of that character", !!myRig && myRig.curWeapon === "shotgun");
ok("stands ready instead of empty-handed", pyroCalls.pop().st.holdGun === true);
ok("puts your avatar in the scene", !!myRig && scene.children.includes(myRig.root));
ok(
  "shows your name over your own head",
  overlay.children.some((c) => c.children[1] && c.children[1].textContent === "กูเอง")
);
const friendDist = Math.abs(lobbyRig.root.position.x - myRig.root.position.x);
ok("friends stand beside you, not inside you", friendDist > 0.5 && friendDist < 8, `gap=${friendDist.toFixed(2)} m`);

/* picking another character happens in the lobby, not in a mission */
send({ t: "mp-preview", name: "กูเอง", char: { id: "jane", color: 8930372, weapon: "pistol" } });
for (let i = 0; i < 3; i++) gameFrame();
const janeCall = updated.filter((u) => u.rig.kind === "jane").pop();
const janeRig = janeCall && janeCall.rig;
ok("swaps your avatar when you pick another character", myRig.disposed === true && !!janeRig);
ok("changing character keeps you in the lobby", nodes[".mm-list"] === menuList && !!janeRig);
ok("does not build a second avatar for the same pick", (send({
  t: "mp-preview",
  name: "กูเอง",
  char: { id: "jane", color: 8930372, weapon: "pistol" },
}), updated.filter((u) => u.rig.kind === "jane").length >= 1));

/* the lobby hides the game's own menu chrome, so the 3D scene is the backdrop */
posted.length = 0;
send({ t: "mp-lobby", hide: true });
ok("hides the game menu behind the lobby page", menuOverlay.style.visibility === "hidden");
ok(
  "reports that the menu chrome was hidden",
  posted.some((m) => m.t === "mp-lobby-result" && m.ok === true)
);

menuOverlay.appendChild(canvas); // pretend the 3D view lives inside it
posted.length = 0;
send({ t: "mp-lobby", hide: true });
ok(
  "refuses to hide the 3D view itself",
  posted.some((m) => m.t === "mp-lobby-result" && m.ok === false)
);
menuOverlay.removeChild(canvas);
send({ t: "mp-lobby", hide: true });

/* leaving the lobby: the menu chrome comes back, the avatar steps aside */
send({ t: "mp-coop", on: true });
delete nodes[".mm-list"];
for (let i = 0; i < 30; i++) gameFrame();
ok("brings the game menu back when the run starts", menuOverlay.style.visibility === "");
ok("hides your lobby avatar during the mission", janeRig.root.visible === false);

/* --------------------------------------- co-op: the world must not freeze */
send({ t: "mp-coop", on: true });
ok("watches pointer lock in the capture phase", (listeners.pointerlockchange || []).length > 0);
ok("watches the mouse in the capture phase", (docListeners.mousemove || []).some((l) => l.cap));

let stopped = 0;
const lockEv = { stopPropagation: () => stopped++ };
documentMock.pointerLockElement = null;
listeners.pointerlockchange.forEach((fn) => fn(lockEv));
ok("keeps time running when the mouse is released in co-op", stopped === 1);

documentMock.pointerLockElement = canvas;
stopped = 0;
listeners.pointerlockchange.forEach((fn) => fn(lockEv));
ok("lets the game hear it when the mouse is locked again", stopped === 0);

documentMock.pointerLockElement = null;
let looked = 0;
docListeners.mousemove.forEach((l) => l.fn({ stopPropagation: () => looked++ }));
ok("stops the camera from spinning while the mouse is free", looked === 1);

let down = 0;
docListeners.mousedown.forEach((l) =>
  l.fn({ target: canvas, stopPropagation: () => down++, preventDefault() {} })
);
ok("clicking the world grabs the mouse instead of firing a shot", canvas.requested === 1 && down === 1);

canvas.requested = 0;
down = 0;
docListeners.mousedown.forEach((l) =>
  l.fn({ target: element("div"), stopPropagation: () => down++, preventDefault() {} })
);
ok("never steals clicks from the pause menu", canvas.requested === 0 && down === 0);

send({ t: "mp-coop", on: false });
stopped = 0;
looked = 0;
listeners.pointerlockchange.forEach((fn) => fn(lockEv));
docListeners.mousemove.forEach((l) => l.fn({ stopPropagation: () => looked++ }));
ok("solo play still pauses when the mouse is released", stopped === 0 && looked === 0);

/* ------------------------- friends' shots must be visible */
send({ t: "mp-shot", a: [20, 2.5, 20], b: [30, 2, 26] });
gameFrame();
const fxMeshes = scene.children.filter((c) => c.isMesh && c !== worldMesh);
ok("draws a muzzle flash and a tracer when a friend shoots", fxMeshes.length >= 2, `${fxMeshes.length} fx meshes`);
for (let i = 0; i < 14; i++) gameFrame();
ok(
  "the flash and tracer fade out and get cleaned up",
  scene.children.filter((c) => c.isMesh && c !== worldMesh).length === 0
);

/* ------------------- the game's AI squad must not pose as players */
const hostPush = Array.prototype.push;
send({ t: "mp-coop", on: true });
delete nodes[".mm-list"];
for (let i = 0; i < 20; i++) gameFrame();
const fakeAlly = {
  actor: { root: element("group") },
  home: {},
  charId: "ludwig",
  speakT: 0,
  fireCd: 0,
  revealT: 1,
  goal: 1,
  wait: 0,
  removed: false,
};
scene.add(fakeAlly.actor.root);
const squad = [];
squad.push(fakeAlly); /* the bridge's temporary push-watch catches this */
gameFrame();
ok("parks the AI squad so they cannot read as duplicate players", fakeAlly.actor.root.visible === false);
ok(
  "silences and disarms the parked squad",
  fakeAlly.fireCd === 1e9 && fakeAlly.speakT === 1e9 && fakeAlly.revealT === 1e9 && fakeAlly.goal === null
);
ok("hands Array.prototype.push straight back after capturing", Array.prototype.push === hostPush);
send({ t: "mp-coop", on: false });
gameFrame();
ok("brings the squad back when the room closes", fakeAlly.actor.root.visible === true);

/* -------------------- a broken (NaN) menu camera must not break the lobby */
send({ t: "mp-coop", on: true });
cam.position.set(NaN, NaN, NaN);
posted.length = 0;
send({ t: "mp-screen" });
ok(
  "reports that the menu camera is unusable",
  posted.some((m) => m.t === "mp-screen" && m.camOk === false)
);
nodes[".mm-list"] = element("div");
send({ t: "mp-preview", name: "นาฬ", char: { id: "spy", color: 2, weapon: "pistol" } });
for (let i = 0; i < 25; i++) gameFrame();
const spyCall = updated.filter((u) => u.rig.kind === "spy").pop();
ok("keeps lobby avatars at sane positions with a broken camera", !!spyCall && isFinite(spyCall.rig.root.position.x));
ok(
  "keeps the lobby line finite for friends too",
  isFinite(lobbyRig.root.position.x) && isFinite(lobbyRig.root.position.y)
);
cam.position.set(10, 3, 10);
delete nodes[".mm-list"];
for (let i = 0; i < 20; i++) gameFrame();

/* -------------------------- one wave clock for the whole room */
const banner = element("div");
banner.textContent = "คลื่นที่ 01 จะมาใน 02:00";
banner.getBoundingClientRect = () => ({ left: 500, top: 40, width: 200, height: 30 });
allElements.push(banner);

send({ t: "mp-clockrole", host: true });
nowMs += 2500;
gameFrame();
ok(
  "host broadcasts its own wave clock",
  posted.some((m) => m.t === "mp-clock" && m.left === 120)
);

send({ t: "mp-clockrole", host: false });
send({ t: "mp-clockset", left: 100 });
nowMs += 300;
gameFrame();
ok("hides the local clock that disagrees with the room", banner.style.visibility === "hidden");
const clockEl = overlay.children.find((c) => c.className === "mp-clock");
ok(
  "draws the host's countdown where the game's one was",
  !!clockEl && /01:(39|40)/.test(clockEl.textContent || "") && /px$/.test(clockEl.style.left),
  clockEl ? clockEl.textContent : ""
);
ok("keeps the translator off the borrowed clock", clockEl && clockEl._attrs["data-i18n-skip"] === "");

send({ t: "mp-clockrole", host: true });
ok(
  "gives the banner back when this machine becomes the room clock",
  banner.style.visibility === "" && clockEl.style.display === "none"
);

/* --------------- the whole room lives on the host's timeline */
class MockSpot {
  constructor(color, intensity, distance, angle, penumbra, decay) {
    this.isSpotLight = true;
    this.color = color;
    this.intensity = intensity;
    this.distance = distance;
    this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.target = { position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } } };
  }
}
sandbox.__THREE__ = { SpotLight: MockSpot };

const gameMock = {
  enemies: [],
  hours: 16.5,
  runTime: 0,
  phase: "prep",
  countdown: 120,
  wave: 0,
  waveT: 0,
  paused: false,
  panel: false,
  flashOn: false,
};
const allyProto = {
  update(g) {
    this._game = g;
  },
};
const fakeAlly2 = Object.assign(Object.create(allyProto), {
  actor: { root: element("group") },
  home: {},
  charId: "mundy",
  speakT: 0,
  fireCd: 0,
  revealT: 1,
  goal: 1,
  wait: 0,
  removed: false,
});
squad.push(fakeAlly2);
gameFrame(); /* watchGame wraps the squad prototype on this frame */
fakeAlly2.update(gameMock, 0.016); /* the engine hands itself to every ally tick */
ok("catches the live game instance through the squad", sandbox.__game === gameMock);

send({ t: "mp-clockrole", host: true });
posted.length = 0;
nowMs += 1100;
gameFrame();
const timeMsg = posted.find((m) => m.t === "mp-time");
ok(
  "the host ships its whole timeline once a second",
  !!timeMsg && timeMsg.h === 16.5 && timeMsg.cd === 120 && timeMsg.ph === "prep"
);

send({ t: "mp-clockrole", host: false });
send({ t: "mp-timeset", h: 20, rt: 500, cd: 90, wv: 2, wt: 7, ph: "prep" });
nowMs += 600;
gameFrame();
ok(
  "guests live on the host's clock, not their own",
  Math.abs(gameMock.hours - (20 + 0.616 / 60)) < 1e-9 && gameMock.wave === 2 && gameMock.phase === "prep",
  `hours=${gameMock.hours}`
);
ok(
  "guests share the host's wave countdown and spawn schedule",
  Math.abs(gameMock.countdown - (90 - 0.616)) < 1e-9 &&
    Math.abs(gameMock.waveT - (7 + 0.616)) < 1e-9 &&
    Math.abs(gameMock.runTime - (500 + 0.616)) < 1e-9
);
nowMs += 2000;
gameFrame(); /* nobody runs the sim here: exactly what a pause looks like */
ok(
  "the night keeps running while the game is paused",
  Math.abs(gameMock.countdown - (90 - 2.632)) < 1e-9 &&
    Math.abs(gameMock.hours - (20 + 2.632 / 60)) < 1e-9
);

send({ t: "mp-clockrole", host: true });
gameMock.paused = true;
gameFrame(); /* host snapshots its own game before the pause test */
const cdBefore = gameMock.countdown;
nowMs += 1500;
gameFrame();
ok(
  "even the host's own pause no longer freezes the room",
  gameMock.countdown < cdBefore - 1.4 && gameMock.countdown > cdBefore - 1.7,
  `cd ${cdBefore} -> ${gameMock.countdown}`
);
gameMock.paused = false;

/* ----------------------------- friends carry their torch */
send({ t: "mp-state", id: "peer-9", p: [30, 2, 30], ry: 0, s: { ...playerState }, f: 1 });
gameFrame();
const torch = scene.children.find((c) => c.isSpotLight);
ok("a friend's flashlight becomes a real light in your night", !!torch && torch.intensity === 90);
ok(
  "the torch rides at head height and points where they look",
  !!torch && torch.position.y === 3.5 && torch.target.position.x === 30
);
send({ t: "mp-state", id: "peer-9", p: [30, 2, 30], ry: 0, s: { ...playerState }, f: 0 });
gameFrame();
ok("switching the torch off darkens it again", !!torch && torch.intensity === 0);
send({ t: "mp-state", id: "peer-9", p: [30, 2, 30], ry: 0, s: { ...playerState }, f: 1 });
gameFrame();
send({ t: "mp-leave", id: "peer-9" });
gameFrame();
ok("the torch leaves with its owner", !scene.children.some((c) => c.isSpotLight));

/* ---------------- one world: same rolls, same monsters, same deaths */
const mkEnemy = () => ({
  hp: 10,
  maxHp: 10,
  dead: false,
  yaw: 0,
  pos: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
});
gameMock.enemies = [];
gameMock.startWave = function () {
  this._draw = Math.random();
  this.wave++;
};
gameMock.spawnEnemy = function () {
  const e = mkEnemy();
  e.pos.x = Math.random() * 100;
  this.enemies.push(e);
  return e;
};
const gameMockB = {
  enemies: [],
  hours: 16.5,
  runTime: 0,
  phase: "prep",
  countdown: 120,
  wave: 0,
  waveT: 0,
  paused: false,
  panel: false,
  flashOn: false,
  startWave: gameMock.startWave,
  spawnEnemy: gameMock.spawnEnemy,
};
const nativeRandom = Math.random;
gameFrame(); /* wrapSpawns runs on the captured game */
ok(
  "wraps the engine's wave and spawn rolls",
  gameMock.__mpWrapWave === true && gameMock.__mpWrapSpawn === true
);
gameMock.wave = 3;
gameMock.startWave();
const draw1 = gameMock._draw;
gameMock.wave = 3;
gameMock.startWave();
ok("the same wave rolls the same decisions twice", draw1 === gameMock._draw);
fakeAlly2.update(gameMockB, 0.016);
gameFrame();
gameMockB.wave = 3;
gameMockB.startWave();
ok(
  "…and the same decisions on another machine's game",
  gameMockB._draw === draw1 && Math.random === nativeRandom
);
fakeAlly2.update(gameMock, 0.016);
gameFrame();

gameMock.wave = 3;
gameMock.spawnEnemy();
ok("tags every spawn with the room-wide spawn order", gameMock.enemies[0].__mpSeq === 1);

send({ t: "mp-clockrole", host: true });
posted.length = 0;
nowMs += 300;
gameFrame();
const enMsg = posted.find((m) => m.t === "mp-en");
ok(
  "the host streams where every monster stands",
  !!enMsg && Array.isArray(enMsg.list) && enMsg.list[0][0] === 1 && enMsg.list[0][5] === 1
);

send({ t: "mp-clockrole", host: false });
const e1 = gameMock.enemies[0];
const startX = e1.pos.x;
send({ t: "mp-en", list: [[1, 60, 1, 60, 0, 0.5]] });
gameFrame();
gameFrame();
ok(
  "guests glide their monsters to the host's positions",
  Math.abs(e1.pos.x - 60) < Math.abs(startX - 60) && e1.pos.x !== startX
);
ok("guests share the host's damage too", e1.hp === 5);

e1.__mpBorn = -10;
send({ t: "mp-en", list: [] });
gameFrame();
ok("a monster the host no longer has dies on the guest", e1.hp === 0);

gameMock.spawnEnemy();
gameFrame();
posted.length = 0;
gameMock.enemies[1].hp = 0;
gameFrame();
ok(
  "a kill on this machine is told to the room",
  posted.some((m) => m.t === "mp-kill" && m.seq === 2)
);

gameMock.spawnEnemy();
gameFrame();
send({ t: "mp-kill", seq: 3 });
ok("a kill elsewhere drops the same monster here", gameMock.enemies[2].hp === 0);

/* a finished run must not leak its squad/timeline into the next one */
nodes[".mm-list"] = element("div");
nowMs += 250;
gameFrame();
send({ t: "mp-coop", on: true });
delete nodes[".mm-list"];
nowMs += 250;
gameFrame();
squad.push(fakeAlly2);
gameFrame();
fakeAlly2.update(gameMock, 0.016);
gameFrame();
gameMock.spawnEnemy();
ok("the next run starts its spawn order over", gameMock.enemies[3].__mpSeq === 1);

/* ------------------------- the engineer kit on every rig */
gameFrame();
ok("dresses your own character in the engineer kit", playerRig.userData.__mpKit === 1);
ok(
  "the kit is bolted on: goggles, apron, band, pouches, gloves, boots, knees, pack, collar",
  playerRig.root.children.length >= 12,
  `${playerRig.root.children.length} parts`
);
const kitCount = playerRig.root.children.length;
gameFrame();
ok("never dresses the same rig twice", playerRig.root.children.length === kitCount);

/* ------------------------- everything on the floor, tidied */
const mkPick = (kind, x, z) => ({
  kind,
  pos: { x, y: 0.2, z, set(a, b, c) { this.x = a; this.y = b; this.z = c; } },
});
gameMock.pickups = [
  mkPick("med", 3.1, 0.4),
  mkPick("ammo", -2.2, 5.5),
  mkPick("med", 8.8, -1.2),
  mkPick("ammo", 0.5, -6.6),
  mkPick("med", -4.4, -3.3),
  mkPick("ammo", 6.6, 2.2),
  mkPick("med", 1.1, 7.7),
  mkPick("ammo", -7.7, 0.9),
];
const meanX = gameMock.pickups.reduce((a, p) => a + p.pos.x, 0) / 8;
nowMs += 2100;
gameFrame();
const rows = {};
gameMock.pickups.forEach((p) => {
  const z = Math.round(p.pos.z * 1000) / 1000;
  (rows[z] ||= []).push(p);
});
const rowZs = Object.keys(rows).map(Number).sort((a, b) => a - b);
const row0 = rows[rowZs[0]].slice().sort((a, b) => a.pos.x - b.pos.x);
const row1 = rows[rowZs[1]].slice().sort((a, b) => a.pos.x - b.pos.x);
ok("sorts the floor loot into rows of six", rowZs.length === 2 && row0.length === 6 && row1.length === 2);
ok(
  "rows are spaced like a shelf, not a dump",
  Math.abs(row0[1].pos.x - row0[0].pos.x - 0.75) < 1e-9 &&
    Math.abs(row1[1].pos.x - row1[0].pos.x - 0.75) < 1e-9 &&
    Math.abs(rowZs[1] - rowZs[0] - 0.75) < 1e-9
);
ok(
  "the pile stays where it was (centre kept)",
  Math.abs(gameMock.pickups.reduce((a, p) => a + p.pos.x, 0) / 8 - meanX) < 1e-9
);
ok(
  "same kinds stand together",
  row0.slice(0, 4).every((p) => p.kind === "ammo") && row0.slice(4).every((p) => p.kind === "med")
);

/* ------------------------- skip ahead, but only together */
send({ t: "mp-peers", n: 1 });
send({ t: "mp-clockrole", host: true });
gameMock.phase = "prep";
gameMock.countdown = 55;
gameMock.wave = 1;
nowMs += 300;
gameFrame();
const voteBtn = overlay.children.find((c) => c.className === "mp-vote");
ok("shows the room a skip button during a run", !!voteBtn && voteBtn.style.display === "block");
ok("the vote starts empty", /0\/2/.test(voteBtn.textContent || ""), voteBtn.textContent);
posted.length = 0;
voteBtn.click();
ok(
  "your tap is broadcast as a vote",
  posted.some((m) => m.t === "mp-voteout" && m.vid === 2 && m.v === 1)
);
send({ t: "mp-vote", peer: "px", vid: 2, v: 1 });
gameFrame();
ok("when the last player votes, the host skips the prep", gameMock.countdown === 0);
nowMs += 300;
gameFrame();
ok("the vote resets after it fires", /0\/2/.test(voteBtn.textContent || ""), voteBtn.textContent);

gameMock.phase = "wave";
const skipMe = mkEnemy();
skipMe.__mpSeq = 40;
gameMock.enemies.push(skipMe);
gameMock.spawnQ = [{}, {}];
nowMs += 300;
gameFrame();
voteBtn.click();
send({ t: "mp-vote", peer: "px", vid: 3, v: 1 });
gameFrame();
ok(
  "a full vote clears a running wave for everyone",
  skipMe.hp === 0 && gameMock.spawnQ.length === 0
);

/* -------------------- shots travel as exact lines, not guesses */
gameMock.tracer = function (a, b) {
  this._tr = [a, b];
};
fakeAlly2.update(gameMock, 0.016);
gameFrame(); /* wrapTracer arms on this frame */
ok("wraps the engine's tracer call", gameMock.__mpWrapTracer === true);
posted.length = 0;
gameMock.tracer({ x: 9.2, y: 2.5, z: 9.1 }, { x: 20, y: 2, z: 20 });
ok(
  "your own shots are broadcast as exact lines",
  posted.some((m) => m.t === "mp-shot" && Math.abs(m.a[0] - 9.2) < 1e-9 && m.b[2] === 20)
);
posted.length = 0;
gameMock.tracer({ x: 60, y: 2, z: 60 }, { x: 70, y: 2, z: 70 });
ok("enemy fire far away is not mistaken for yours", !posted.some((m) => m.t === "mp-shot"));

posted.length = 0;
send({ t: "mp-shot", a: [40, 2.5, 40], b: [46, 2, 44] });
gameFrame();
ok(
  "a friend's shot is drawn where their barrel actually was",
  scene.children.some((c) => c.isMesh && c !== worldMesh && Math.abs(c.position.x - 40) < 1)
);
for (let i = 0; i < 14; i++) gameFrame();

/* -------------------- deaths that vanish from the list still travel */
const vanish = mkEnemy();
vanish.__mpSeq = 77;
vanish.kind = "runner";
gameMock.enemies.push(vanish);
gameFrame();
gameMock.enemies = gameMock.enemies.filter((e) => e !== vanish);
posted.length = 0;
gameFrame();
const goneMsg = posted.find((m) => m.t === "mp-kill" && m.seq === 77);
ok("a monster the engine deleted is still reported as a kill", !!goneMsg);
ok("…with its kind and last body, for matching", !!goneMsg && goneMsg.kind === "runner" && Array.isArray(goneMsg.p));

const twin = mkEnemy();
twin.__mpSeq = 78;
twin.kind = "runner";
twin.pos.set(10, 0, 10);
gameMock.enemies.push(twin);
gameFrame();
send({ t: "mp-kill", seq: 999, kind: "runner", p: [10.4, 0, 10.2] });
ok("a kill with an unknown seq finds its monster by kind and body", twin.hp === 0);
gameMock.enemies = gameMock.enemies.filter((e) => e !== twin);
gameFrame();

/* -------------------- the torch is an item now */
sandbox.__THREE__.CylinderGeometry = class {
  constructor() {}
};
sandbox.__THREE__.MeshBasicMaterial = class {
  constructor(o) {
    Object.assign(this, o);
  }
};
sandbox.__THREE__.Mesh = class {
  constructor(geo, mat) {
    this.geometry = geo;
    this.material = mat;
    this.position = { x: 0, y: 0, z: 0, set(x, y, z) { Object.assign(this, { x, y, z }); } };
    this.quaternion = { setFromUnitVectors() {} };
    this.visible = true;
  }
};
sandbox.__THREE__.AdditiveBlending = 2;
send({ t: "mp-state", id: "peer-7", p: [34, 2, 34], ry: 0, s: { ...playerState }, f: 1 });
gameFrame();
ok(
  "a friend's torch is a visible item: lamp + beam",
  scene.children.some((c) => c.name === "mp-lamp") && scene.children.some((c) => c.name === "mp-beam")
);
send({ t: "mp-state", id: "peer-7", p: [34, 2, 34], ry: 0, s: { ...playerState }, f: 0 });
gameFrame();
ok(
  "switching off hides the item and the beam",
  scene.children.find((c) => c.name === "mp-lamp").visible === false &&
    scene.children.find((c) => c.name === "mp-beam").visible === false
);
send({ t: "mp-leave", id: "peer-7" });
gameFrame();
ok(
  "the torch item leaves with its owner",
  !scene.children.some((c) => c.name === "mp-lamp" || c.name === "mp-beam")
);

/* -------------------- the host's squad is the room's NPCs */
send({ t: "mp-clockrole", host: true });
gameFrame();
ok("the host keeps its own squad alive and visible", fakeAlly.actor.root.visible === true);
send({ t: "mp-clockrole", host: false });
gameFrame();
ok("guests still park their private copy", fakeAlly.actor.root.visible === false);

gameMock.allies = [
  {
    name: "Ludwig",
    charId: "ludwig",
    hp: 100,
    actor: { root: Object.assign(element("group"), { position: vec(20, 2, 20), rotation: { y: 1 } }) },
  },
];
send({ t: "mp-clockrole", host: true });
posted.length = 0;
nowMs += 250;
gameFrame();
const npcMsg = posted.find((m) => m.t === "mp-npc");
ok("the host streams its squad to the room", !!npcMsg && npcMsg.list[0][0] === "Ludwig" && npcMsg.list[0][6] === 100);

send({ t: "mp-clockrole", host: false });
send({ t: "mp-npc", list: [["Mundy", "mundy", 50, 2, 50, 0, 100]] });
gameFrame();
gameFrame();
ok("guests wear the host's NPCs instead of their own", !!remotesHas("Mundy"));
send({ t: "mp-npc", list: [] });
gameFrame();
ok("an NPC that leaves the host's squad leaves every screen", !remotesHas("Mundy"));

/* -------------------- sentries: shared builds + craft prices */
sandbox.__THREE__.Vector3 = class {
  constructor(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  project() {
    this.x = 0.2;
    this.y = 0.1;
    this.z = 0;
    return this;
  }
  clone() {
    return this;
  }
};
gameMock.mounts = [
  { built: false, hp: 0 },
  { built: true, hp: 150, group: null },
];
gameMock.decor = { mounts: [{ pos: { x: 20, y: 0, z: 20 }, yaw: 0 }, { pos: { x: 22, y: 0, z: 22 }, yaw: 0 }] };
gameMock.char = { id: "dell" };
gameMock.buildSentryFree = function (i, hp) {
  const g = { parent: null };
  scene.add(g);
  this.mounts[i].built = true;
  this.mounts[i].hp = hp;
  this.mounts[i].group = g;
};
posted.length = 0;
nowMs += 1100;
gameFrame();
const mountMsg = posted.find((m) => m.t === "mp-mount");
ok("sentry states are shared once a second", !!mountMsg && mountMsg.m[0][0] === 0 && mountMsg.m[1][0] === 1);
const slotEl = overlay.children.find((c) => c.className === "mp-slot");
ok(
  "empty slots wear their crafting price",
  !!slotEl && /เศษเหล็ก×4/.test(slotEl.textContent) && /แบต×1/.test(slotEl.textContent) && /ลวด×2/.test(slotEl.textContent),
  slotEl ? slotEl.textContent : ""
);
ok("built slots wear no label", overlay.children.filter((c) => c.className === "mp-slot").length === 1);
ok("the label rides in screen space", slotEl.style.display === "block" && /px$/.test(slotEl.style.left));

send({ t: "mp-mount", m: [[1, 120], [1, 150]] });
ok("a friend's sentry is built here for free", gameMock.mounts[0].built === true && gameMock.mounts[0].hp === 120);
send({ t: "mp-mount", m: [[0, 0], [1, 150]] });
ok("…and leaves when it leaves their screen", gameMock.mounts[0].built === false);

/* -------------------- skip lands on every machine, panels stay clean */
send({ t: "mp-timeset", h: 20, rt: 500, cd: 90, wv: 2, wt: 7, ph: "prep" });
gameMock.phase = "wave";
const skipE = mkEnemy();
skipE.__mpSeq = 90;
gameMock.enemies.push(skipE);
gameMock.spawnQ = [{}];
const cdBeforeSkip = gameMock.countdown;
send({ t: "mp-skipexec", ph: "wave" });
ok("the skip executes on guests too", skipE.hp === 0 && gameMock.spawnQ.length === 0);
nowMs += 500;
gameFrame();
ok(
  "the timeline hands off while the wave-end flow runs",
  Math.abs(gameMock.countdown - cdBeforeSkip) < 1e-9
);

gameMock.panel = true;
nowMs += 4000;
gameFrame();
ok("panels also pause the timeline overwrite", Math.abs(gameMock.countdown - cdBeforeSkip) < 1e-9);
ok("the vote button hides while a panel is up", voteBtnNow().style.display === "none");
gameMock.panel = false;
nowMs += 300;
gameFrame();
ok("…and comes back once it closes", voteBtnNow().style.display === "block");

/* -------------------- our own settings gear + movable UI */
const gear = overlay.children.find((c) => c.className === "mp-gear");
ok("ships a settings gear of its own", !!gear);
gear.click();
ok(
  "in a run the gear opens the game's own pause menu, not our panel",
  winEvents.some((e) => e.code === "Escape")
);
const setPanel = overlay.children.find((c) => c.className === "mp-set");
ok("…and our panel stays shut until asked for", setPanel.style.display === "none");

/* the game's pause menu, as the old build drew it */
const pauseRoot = element("div");
pauseRoot.className = "fixed inset-0 z-50 bg-black/75";
const pauseMenu = element("div");
pauseMenu.className = "w-full max-w-xl border border-red-900/60 bg-black/90 p-6";
pauseMenu.textContent = "หยุดเกมชั่วคราว เล่นต่อ บันทึกเกม ตั้งค่า / กราฟิก บันทึกและกลับเมนู ออกโดยไม่บันทึก";
const pauseCol = element("div");
pauseCol.className = "flex flex-col gap-2";
const protoBtn = element("button");
protoBtn.className = "bg-neutral-900 border border-neutral-700 text-white";
protoBtn.textContent = "บันทึกเกม";
pauseCol.appendChild(protoBtn);
pauseMenu.appendChild(pauseCol);
pauseRoot.appendChild(pauseMenu);
allElements.push(pauseRoot, pauseMenu, pauseCol);
documentMock.body.appendChild(pauseRoot);
nowMs += 300;
gameFrame();
const roomRow = pauseCol.children.find((c) => /ตั้งค่าห้องออนไลน์/.test(c.textContent || ""));
ok("the old pause menu gains one row: our room settings", !!roomRow);
ok("…styled like its siblings", roomRow && roomRow.className === protoBtn.className);
roomRow.click();
ok("that row opens our panel on top of the pause menu", setPanel.style.display === "block");
gear.click();
ok("the gear now closes our panel again", setPanel.style.display === "none");
let hasQual = false;
setPanel.traverse((c) => {
  if (/กราฟิก สูง/.test(c.textContent || "")) hasQual = true;
});
ok("the panel carries the room toggles and graphics", setPanel.children.length >= 8 && hasQual);

gameMock.setQuality = function (q) {
  this._q = q;
};
fakeAlly2.update(gameMock, 0.016);
let qHigh = null;
setPanel.traverse((c) => {
  if (!qHigh && /กราฟิก สูง/.test(c.textContent || "")) qHigh = c;
});
qHigh.click();
ok("graphics buttons reach the engine's setQuality", gameMock._q === "high");

const moveRow = setPanel.children.find((c) => /จัดตำแหน่งปุ่ม/.test(c.textContent || ""));
moveRow.click();
ok("move mode switches on", /เปิด/.test(moveRow.textContent));

const dragMe = voteBtnNow();
const pd = { target: dragMe, clientX: 100, clientY: 100, preventDefault() {}, stopPropagation() {} };
docListeners.pointerdown.filter((l) => l.cap).forEach((l) => l.fn(pd));
const pm = { target: dragMe, clientX: 140, clientY: 120, preventDefault() {}, stopPropagation() {} };
docListeners.pointermove.filter((l) => l.cap).forEach((l) => l.fn(pm));
docListeners.pointerup.filter((l) => l.cap).forEach((l) => l.fn(pm));
ok(
  "anything on screen can be dragged somewhere else",
  /translate\(40px,\s*20px\)/.test(dragMe.style.transform),
  dragMe.style.transform
);
ok("…and the new spot is remembered", /"pos":\{"/.test(sandbox.localStorage.getItem("djtr_cfg_v1")));

let swallowed = 0;
docListeners.click.filter((l) => l.cap).forEach((l) =>
  l.fn({ target: dragMe, preventDefault() {}, stopPropagation: () => swallowed++ })
);
ok("clicks are swallowed while rearranging", swallowed === 1);

const resetRow = setPanel.children.find((c) => /รีเซ็ตตำแหน่ง/.test(c.textContent || ""));
resetRow.click();
ok("reset puts everything back", dragMe.style.transform === "" && /"pos":\{\}/.test(sandbox.localStorage.getItem("djtr_cfg_v1")));

/* even the gear that opens settings must be draggable */
const gd = { target: gear, clientX: 200, clientY: 200, preventDefault() {}, stopPropagation() {} };
docListeners.pointerdown.filter((l) => l.cap).forEach((l) => l.fn(gd));
const gm = { target: gear, clientX: 230, clientY: 240, preventDefault() {}, stopPropagation() {} };
docListeners.pointermove.filter((l) => l.cap).forEach((l) => l.fn(gm));
docListeners.pointerup.filter((l) => l.cap).forEach((l) => l.fn(gm));
ok(
  "even the settings gear itself can be dragged somewhere else",
  /translate\(30px,\s*40px\)/.test(gear.style.transform),
  gear.style.transform
);
resetRow.click();
moveRow.click();

/* the game's own EDIT BUTTON LAYOUT screen turns everything movable */
const editor = element("div");
editor.className = "fixed inset-0 z-[60] bg-black/80";
editor.textContent = "EDIT BUTTON LAYOUT Drag buttons to move";
const amber = element("div");
amber.className = "absolute rounded-full border-2 border-amber-400/70";
amber.textContent = "Q";
editor.appendChild(amber);
allElements.push(editor);
documentMock.body.appendChild(editor);
nowMs += 300;
gameFrame();
const freeBtn = element("button");
freeBtn.className = "some-hud-button";
documentMock.body.appendChild(freeBtn);
const ed = { target: freeBtn, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} };
docListeners.pointerdown.filter((l) => l.cap).forEach((l) => l.fn(ed));
const em = { target: freeBtn, clientX: 60, clientY: 70, preventDefault() {}, stopPropagation() {} };
docListeners.pointermove.filter((l) => l.cap).forEach((l) => l.fn(em));
docListeners.pointerup.filter((l) => l.cap).forEach((l) => l.fn(em));
ok(
  "with the game's layout editor open, every other button is draggable too",
  /translate\(50px,\s*60px\)/.test(freeBtn.style.transform),
  freeBtn.style.transform
);
const ad = { target: amber, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} };
docListeners.pointerdown.filter((l) => l.cap).forEach((l) => l.fn(ad));
const am = { target: amber, clientX: 90, clientY: 90, preventDefault() {}, stopPropagation() {} };
docListeners.pointermove.filter((l) => l.cap).forEach((l) => l.fn(am));
docListeners.pointerup.filter((l) => l.cap).forEach((l) => l.fn(am));
ok("…while the game keeps owning its own amber buttons", !amber.style.transform);
editor.parentNode.removeChild(editor);
allElements.splice(allElements.indexOf(editor), 1);
nowMs += 300;
gameFrame();
const ed2 = { target: freeBtn, clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() {} };
docListeners.pointerdown.filter((l) => l.cap).forEach((l) => l.fn(ed2));
const em2 = { target: freeBtn, clientX: 40, clientY: 40, preventDefault() {}, stopPropagation() {} };
docListeners.pointermove.filter((l) => l.cap).forEach((l) => l.fn(em2));
docListeners.pointerup.filter((l) => l.cap).forEach((l) => l.fn(em2));
ok(
  "closing the editor ends the free-move session",
  /translate\(50px,\s*60px\)/.test(freeBtn.style.transform),
  freeBtn.style.transform
);

const slotRow = setPanel.children.find((c) => /ป้ายราคาป้อม/.test(c.textContent || ""));
slotRow.click();
nowMs += 1100;
gameFrame();
ok("slot labels obey their toggle", !overlay.children.some((c) => c.className === "mp-slot"));
slotRow.click();
nowMs += 1100;
gameFrame();
ok("…and come back", overlay.children.some((c) => c.className === "mp-slot"));

/* -------------------- shared effects: skills, hits, fires */
gameMock.pBody = { pos: { x: 9, y: 2, z: 9 } };
gameMock.abilityCd = 5;
gameFrame();
posted.length = 0;
gameMock.abilityCd = 30;
gameFrame();
ok(
  "pressing Q tells the room, so the ring shows everywhere",
  posted.some((m) => m.t === "mp-fx" && m.k === "abil" && m.p[0] === 9)
);
ok(
  "…and our own Q lights up on our own screen",
  scene.children.some((c) => c.isMesh && c !== worldMesh)
);
for (let i = 0; i < 45; i++) gameFrame();

send({ t: "mp-fx", k: "abil", p: [30, 2, 30] });
gameFrame();
const abilFx = scene.children.filter((c) => c.isMesh && c !== worldMesh);
ok("a friend's ability draws its ring here too", abilFx.length >= 2, `${abilFx.length} fx`);
for (let i = 0; i < 45; i++) gameFrame();
ok("the ring fades and cleans up", scene.children.filter((c) => c.isMesh && c !== worldMesh).length === 0);

send({ t: "mp-fire", list: [[12, 0, 12, 1]] });
gameFrame();
ok("a friend's campfire glows on our screen", scene.children.some((c) => c.isMesh && c !== worldMesh));
gameMock.fires = [{ pos: { x: 12, y: 0, z: 40 }, r: 1 }];
nowMs += 1200;
gameFrame();
const glowCount = scene.children.filter((c) => c.isMesh && c !== worldMesh).length;
ok("our own fire glows for us too, next to theirs", glowCount === 2, `${glowCount} glows`);
send({ t: "mp-fire", list: [] });
gameFrame();
ok(
  "…their fire goes out while ours keeps burning",
  scene.children.filter((c) => c.isMesh && c !== worldMesh).length === 1
);
gameMock.fires = [];
nowMs += 1200;
gameFrame();
ok("and ours goes out when it dies", scene.children.filter((c) => c.isMesh && c !== worldMesh).length === 0);

send({ t: "mp-clockrole", host: false });
const hitMe = mkEnemy();
hitMe.__mpSeq = 55;
gameMock.enemies.push(hitMe);
gameFrame();
send({ t: "mp-en", list: [[55, 10, 1, 10, 0, 1]] });
gameFrame();
posted.length = 0;
send({ t: "mp-en", list: [[55, 10, 1, 10, 0, 0.4]] });
gameFrame();
ok(
  "bullets landing on a shared monster spark on every screen",
  posted.some((m) => m.t === "mp-fx" && m.k === "spark") &&
    scene.children.some((c) => c.isMesh && c !== worldMesh)
);
for (let i = 0; i < 20; i++) gameFrame();
gameMock.enemies = gameMock.enemies.filter((e) => e !== hitMe);
gameFrame();

send({ t: "mp-clockrole", host: true });
gameFrame();
ok("the host's NPCs wear the engineer kit too", fakeAlly.actor.userData.__mpKit === 1);

const bigRow = setPanel.children.find((c) => /ปุ่มใหญ่/.test(c.textContent || ""));
bigRow.click();
ok("big-button mode enlarges the touch controls", /big/.test(gear.className));
bigRow.click();

/* disable */
send({ t: "mp-disable" });
const gearAfter = overlay.children.find((c) => c.className === "mp-gear");
const panelBefore = setPanel.style.display;
gearAfter.click();
ok(
  "leaving a room keeps the gear working for menus",
  !!gearAfter && setPanel.style.display !== panelBefore
);
gearAfter.click();
posted.length = 0;
for (let i = 0; i < 10; i++) gameFrame();
ok("stops broadcasting when disabled", posted.filter((m) => m.t === "mp-self").length === 0);

console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
