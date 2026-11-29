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
    setAttribute(k, v) {
      this._attrs[k] = v;
    },
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      return c;
    },
    removeChild(c) {
      this.children = this.children.filter((x) => x !== c);
      c.parentNode = null;
    },
    traverse(fn) {
      fn(this);
      this.children.forEach((c) => c.traverse && c.traverse(fn));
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

const CS = { Rig, makeHero: (id, opts, color) => new Rig(id, color) };

/* ---------- DOM / window mocks ---------- */
const posted = [];
const listeners = { message: [] };
let rafQueue = [];
let nowMs = 1000;

const documentMock = {
  readyState: "complete",
  head: element("head"),
  body: element("body"),
  createElement: (t) => element(t),
  addEventListener() {},
};

const sandbox = {
  console,
  performance: { now: () => nowMs },
  requestAnimationFrame: (fn) => rafQueue.push(fn),
  document: documentMock,
  parent: { postMessage: (m) => posted.push(JSON.parse(JSON.stringify(m))) },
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

/* ---------- assertions ---------- */
let failures = 0;
const ok = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
};

step(); // boot frame
ok("bridge announces itself", posted.some((m) => m.t === "mp-bridge-loaded"));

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
const tag = overlay && overlay.children[0];
ok("name tag shows the player name", tag && tag.lastChild && tag.lastChild.textContent === "เพื่อนรัก");
ok("name tag is positioned on screen", tag && tag.style.display === "block" && /px$/.test(tag.style.left));

/* during a loading screen no playable rig is animated: keep avatars hidden */
for (let i = 0; i < 5; i++) gameFrame({ loading: true });
ok("hides remote avatars while no player rig is live", remoteRig.root.visible === false);
ok("hides name tags while no player rig is live", tag.style.display === "none");
for (let i = 0; i < 5; i++) gameFrame();
ok("shows them again once the player rig is live", remoteRig.root.visible === true && tag.style.display === "block");

/* rename + leave */
send({ t: "mp-char", id: "peer-1", name: "ชื่อใหม่", char: { id: "mundy", color: 1, weapon: "rifle" } });
ok("renames the tag", tag.lastChild.textContent === "ชื่อใหม่");
ok("swaps the weapon live", remoteRig.curWeapon === "rifle");

send({ t: "mp-leave", id: "peer-1" });
ok("disposes the rig on leave", remoteRig.disposed === true);
ok("removes the rig from the scene", !scene.children.includes(remoteRig.root));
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

/* disable */
send({ t: "mp-disable" });
posted.length = 0;
for (let i = 0; i < 10; i++) gameFrame();
ok("stops broadcasting when disabled", posted.filter((m) => m.t === "mp-self").length === 0);

console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
