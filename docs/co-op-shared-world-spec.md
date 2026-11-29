# สเปค: Co-op แบบโลกใบเดียวกัน (shared-world co-op)

> เอกสารนี้เขียนไว้สำหรับ **เซสชัน Arena ที่เป็นเจ้าของซอร์สโค้ดของเกม** (โปรเจกต์ React + Three.js
> ที่ build ออกมาเป็น `game.html` ใน repo นี้) — ไม่ใช่สำหรับแก้จากฝั่ง repo นี้
>
> ก๊อปทั้งไฟล์นี้ไปวางในแชตนั้นแล้วบอกให้ทำต่อได้เลย

## สถานะปัจจุบัน

เว็บที่ deploy อยู่ (https://krittisak30102552-sys.github.io/DON-T-JOIN-TEAM-RED/) มีโหมดออนไลน์แล้ว
แต่ทำได้แค่ **ซิงก์ตัวผู้เล่น** เพราะ repo นี้มีเฉพาะไฟล์ที่ build แล้ว จึงต้องเกาะ hook ที่บัณฑิลเปิดไว้
(`window.__cam`, `window.__CS`) จากภายนอก — ดู `mp-bridge.js`

ผลคือผู้เล่นแต่ละคนเห็นโลกของตัวเอง:

| ซิงก์แล้ว (จากภายนอก) | ยังไม่ซิงก์ (ต้องแก้ที่ซอร์ส) |
|---|---|
| ตำแหน่ง/การหัน/ท่าเดินวิ่งหมอบ | ศัตรู (ชนิด ตำแหน่ง HP) |
| การเล็ง ยิง รีโหลด โดนโจมตี | คลื่น (wave) และ phase ของเกม |
| ตัวละคร สี อาวุธที่ถือ | Base Integrity, ไฟฟ้า, เชื้อเพลิง |
| ป้ายชื่อ + สถานะพร้อม + แชท | ไอเทม/ของเก็บ/ประตู/Sentry |
| ล็อบบี้ + หัวหน้าห้องเลือกโหมด | ความเสียหายที่ผู้เล่นทำต่อศัตรู |

สิ่งที่ผู้เล่นอยากได้: **ยิงผีตัวเดียวกัน เห็นของกองเดียวกัน ฐานพังพร้อมกัน**

## เป้าหมาย

Co-op 2–4 คน แบบ **host-authoritative**:

- คนสร้างห้องเป็น host และเป็นผู้จำลองโลกแต่เพียงผู้เดียว (ศัตรู คลื่น ของ ฐาน เวลา)
- client ส่งเฉพาะ **input** ไปให้ host แล้วรับ **snapshot** ของโลกกลับมาเรนเดอร์
- ทุกคนเข้าด่านพร้อมกันจากล็อบบี้ (มีอยู่แล้วในเวอร์ชันปัจจุบัน — ยกไปใช้ได้ทั้งอัน)

## งานที่ต้องทำในซอร์ส

### 1. โมดูลเน็ตเวิร์ก

ใช้ [Trystero](https://github.com/dmotz/trystero) ตัวเดียวกับที่เวอร์ชันปัจจุบันใช้อยู่
(`npm i trystero`) — ไม่ต้องมีเซิร์ฟเวอร์ deploy บน GitHub Pages ต่อได้

```js
import { joinRoom } from "trystero";

const room = joinRoom(
  { appId: "djtr-gorge-online.don-t-join-team-red", identity: "none", turnConfig: TURN_SERVERS },
  roomCode.toLowerCase()
);

const world  = room.makeState("world", null);          // host -> ทุกคน: snapshot ของโลก
const input  = room.makeUserState("input", null);      // แต่ละคน -> host: ปุ่ม/การยิง
const player = room.makeUserState("player", null);     // แต่ละคน -> ทุกคน: transform + animation
const events = room.makeAction("ev");                  // เหตุการณ์ชั่วขณะ: ยิง, เก็บของ, ตาย
const chat   = room.makeAction("chat");
const go     = room.makeAction("go");                  // หัวหน้าห้องสั่งเริ่มเกม
```

`makeUserState` เขียนได้เฉพาะเจ้าของ slot และเซ็นกำกับไว้ จึงกันคนอื่นสวมรอยแก้ state ของเราได้
และ coalesce เขียนถี่ ๆ ให้เอง — เหมาะกับ 20 Hz พอดี

### 2. host: รวมโลกเป็น snapshot เดียว

ใน game loop ของ host (class engine ที่มี `this.world`, `this.enemies`, `this.stats`, `this.phase`)
ให้ส่งทุก 50 ms:

```js
world.set({
  t: this.time,                       // เวลาในเกม (นาฬิกา/กลางคืน)
  phase: this.phase,                  // idle | prep | wave | boss
  wave: this.stats.wave,
  base: this.stats.base,
  power: this.stats.power,
  fuel: this.stats.fuel,
  enemies: this.enemies.map((e) => [
    e.id, e.kind,
    +e.pos.x.toFixed(2), +e.pos.y.toFixed(2), +e.pos.z.toFixed(2),
    +e.yaw.toFixed(2), +e.hp.toFixed(1),
    e.state,                          // idle | chase | attack | hurt | dead
  ]),
  allies: this.allies.map(/* เหมือนกัน */),
  drops: this.drops.map((d) => [d.id, d.kind, d.x, d.y, d.z, d.taken]),
  sentries: this.sentries.map(/* id, pos, hp, ammo, active */),
  doors: /* สถานะประตู/ลิฟต์ ถ้ามี */,
});
```

**สำคัญ:** ใช้ array สั้น ๆ แทน object เพื่อลดขนาด payload และตั้ง `maxBytes` ของ state ให้พอ
(ค่าเริ่มต้นรับได้ราวไม่กี่ KB ต่อการเขียน) — ศัตรู 40 ตัว × 8 ค่า ≈ 1–2 KB สบาย ๆ

### 3. client: เลิกจำลองโลก แล้วเรนเดอร์ตาม host

- ปิด AI/spawn/wave logic ฝั่ง client (ให้ host คิดคนเดียว) แต่ยังรัน physics ตัวผู้เล่นเองเพื่อให้คุมมือได้ลื่น
- สร้าง/อัปเดต rig ศัตรูจาก snapshot ด้วย `makeNpc(kind)` ที่มีอยู่แล้ว แล้ว interpolates แบบเดียวกับ
  `mp-bridge.js` ทำกับผู้เล่น (exponential smoothing + snap เมื่อห่างเกิน 6 m + ขับท่าเดินด้วยความเร็วที่เคลื่อนจริง
  เพื่อกันเท้าไถล — สามจุดนี้แก้บั๊กมาแล้วในเวอร์ชันปัจจุบัน ยกไปใช้ได้เลย)
- ศัตรูตัวใดที่ client จำเป็นต้องชน/ถูกโจมตี ให้ใช้ collider จากตำแหน่งใน snapshot ไม่ใช่จาก AI ในเครื่อง

### 4. input จาก client → host

```js
input.set({
  p: [x, y, z], yaw, pitch,          // ตำแหน่งผู้เล่น (client เป็นเจ้าของ)
  fire: false, aim: false, melee: false, reload: false,
  interact: null,                     // id ของสิ่งของที่กดใช้
  dt: 0.016,
});
```

host รับ input ของทุกคนมา:

- ใช้ตำแหน่งของ client เป็นความจริง (client-authoritative เรื่องการเคลื่อนที่ — ง่ายและลื่น)
- คำนวณ **ความเสียหายที่ client ทำต่อศัตรู** ที่ host (ยิงโดนตัวไหน → host ลบ HP) แล้วส่งกลับใน snapshot
- ศัตรูเลือกเป้าจากผู้เล่นทุกคน ไม่ใช่แค่ host

### 5. เหตุการณ์ชั่วขณะ (action ไม่ใช่ state)

`events.send({...})` สำหรับเรื่องที่เกิดขึ้นครั้งเดียว: เสียงปืน/จุดกระสุน, เก็บของ, เปิดประตู,
ผู้เล่นตาย/ล้ม/ถูก revive, emote, text popup — พวกนี้ห้ามใส่ใน snapshot เพราะจะค้าง

### 6. ล็อบบี้ (มีแล้ว ยกไปใช้)

เวอร์ชันปัจจุบันทำไว้ให้แล้วใน `App.tsx` + `mp-bridge.js`:

- ห้องรหัส `RED-XXXX`, หัวหน้าห้อง = `userId` ที่น้อยที่สุดในห้อง (deterministic ไม่ต้องมีเซิร์ฟเวอร์)
- เมนูหลักของเกมถูกใช้เป็นล็อบบี้ 3 มิติ: avatar ของเพื่อนถูกเอาไปจอดข้าง ๆ ตัวเรา
  (offset ตามเวกเตอร์ขวาของกล้อง สลับซ้าย/ขวา ห่าง 1.5 m ต่อคน) แล้วเล่นท่า idle
- ป้ายชื่อเหนือหัวแสดงสถานะ `✔ พร้อม` / `⏳ ยังไม่พร้อม`
- ทุกคนกดพร้อม → หัวหน้าห้องเลือกโหมด (story / endless / nightmare) → กดเริ่ม → นับถอยหลัง 3-2-1
  แล้วทุกเครื่องกด `PLAY → การ์ดโหมด → SELECT CHARACTER` ให้เองพร้อมกัน

ในเวอร์ชันซอร์สจริงไม่ต้อง "กดปุ่มแทนผู้เล่น" แบบนี้แล้ว — เรียก
`store.set({mode, menu:"char"})` และ `game.startGame(mode, charId)` ตรง ๆ ได้เลย
แต่ flow ล็อบบี้/พร้อม/หัวหน้าห้อง/นับถอยหลัง ใช้ตามนี้ได้เลย

### 7. ตัวละครและอุปกรณ์ของเพื่อน

ตอนนี้เพื่อนเห็นเราเป็นตัวเปล่าเพราะข้อมูลเกราะอยู่ใน save ของแต่ละคน —
ในเวอร์ชันซอร์สให้ส่ง `armor` (object ที่ `setArmor` รับ) และ `charSel` มาใน `player` state ด้วย
แล้วเรียก `rig.setArmor(armor, color)` ตอนสร้าง avatar

## ลำดับที่แนะนำ

1. **เฟส 1** — ยกเลเยอร์ player sync ที่ทำแล้วเข้าไปในซอร์ส (เลิกใช้ DOM hook, เรียก engine ตรง ๆ) + ล็อบบี้
2. **เฟส 2** — host ส่ง snapshot ศัตรู/คลื่น/ฐาน → client เรนเดอร์ตาม (เห็นโลกเดียวกัน ยังไม่ยิงกัน)
3. **เฟส 3** — input → host, ความเสียหายร่วม, ของเก็บร่วม, revive เพื่อน
4. **เฟส 4** — เสียง/เอฟเฟกต์ร่วม, optimization (delta compression, สนใจเฉพาะศัตรูในระยะ), กันโกง

## ข้อควรรู้

- GitHub Pages host ได้แค่ไฟล์ tĩnh — Trystero จึงเป็นตัวเลือกที่ถูกต้องแล้ว (ไม่ต้องมี backend)
- ผู้เล่นหลัง carrier NAT (เน็ตมือถือ) ต้องมี TURN; เวอร์ชันปัจจุบันใส่ `openrelay.metered.ca`
  ไว้เป็น best-effort ถ้าจะเอาจริงจังควรสมัคร TURN ของตัวเอง (Metered/Twilio) แล้วใส่คีย์
- จำนวนผู้เล่นที่แนะนำ: 2–4 คน (mesh P2P ทุกคนคุยกับทุกคน ยังไหวที่ 4 คน; เกินนั้นต้องใช้ `scale()` ของ Trystero)
