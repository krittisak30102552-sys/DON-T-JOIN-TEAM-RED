# DON'T JOIN TEAM RED

เกมเอาชีวิตรอดแนว 3D Third-Person Survival Horror และป้องกันฐานในพื้นที่ Gorge

## วิธีเล่น

เอาชีวิตรอดจากศัตรู ปกป้องฐาน และบริหารทรัพยากรให้พร้อมระหว่างช่วงเตรียมตัวและแต่ละ Wave สำรวจห้องต่าง ๆ ภายในฐานเพื่อใช้งานอุปกรณ์ เก็บของ และเตรียมอาวุธ

### เป้าหมายหลัก
- เอาชีวิตรอดจากแต่ละ Wave
- ป้องกัน Base Integrity ไม่ให้ลดจนหมด
- ช่วยดูแลสมาชิกทีมและป้อม Sentry
- บริหารกระสุน อุปกรณ์ พลังงาน ความหิว ความกระหาย และ Stamina
- ใช้ช่วง Preparation เตรียมตัวก่อน Wave ถัดไป

## การควบคุมบน PC

| ปุ่ม | การทำงาน |
|---|---|
| **W / A / S / D** หรือ **ปุ่มลูกศร** | เคลื่อนที่ |
| **เมาส์** | หมุนกล้อง / มองรอบตัว |
| **คลิกซ้าย (LMB)** | ยิง / โจมตี |
| **คลิกขวา (RMB)** | เล็ง |
| **E** | โต้ตอบกับสิ่งของหรือสถานี |
| **TAB** | เปิด / ปิดกระเป๋า |
| **F** | เปิด / ปิดไฟฉาย |
| **SHIFT** | วิ่ง |
| **CTRL** หรือ **C** | ย่อตัว |
| **R** | รีโหลดกระสุน |
| **Q** | ใช้ความสามารถพิเศษ |
| **1–5** | เลือกอาวุธ |
| **SPACE** | กระโดด |
| **V** | สลับมุมกล้องด้านไหล่ |
| **ESC** | หยุดเกม / เปิดเมนูพัก |

คลิกภายในหน้าจอเกมเพื่อควบคุมกล้องด้วยเมาส์ หากต้องการปล่อยเมาส์ให้เปิดเมนูหรือกด ESC

## การควบคุมบนมือถือ

- ใช้จอยสติ๊กบนหน้าจอเพื่อเคลื่อนที่
- ลากนิ้วบนบริเวณควบคุมกล้องเพื่อหมุนมุมมอง
- แตะปุ่มคำสั่งบนหน้าจอเพื่อยิง เล็ง กระโดด วิ่ง โต้ตอบ และใช้งานคำสั่งต่าง ๆ
- สามารถปรับขนาดปุ่มได้ใน **Settings → Mobile Controls → Button Size**
- ปรับตำแหน่งปุ่มได้ที่ **Settings → Edit Button Layout**
- หากต้องการคืนค่าตำแหน่งปุ่ม ให้เลือก **Reset Layout**

## สิ่งที่ควรรู้

- **Inventory:** ใช้เก็บและจัดการไอเทมในกระเป๋า
- **Storage Room:** ย้ายไอเทมระหว่างกระเป๋ากับคลังเก็บของ
- **Armory:** เลือกหรือสร้างอาวุธ และเลือกอาวุธด้วยปุ่ม 1–5
- **Medical Room:** รักษาตัวละครและช่วยเหลือสมาชิกทีม
- **Sleeping Quarters:** พักฟื้นในช่วง Preparation เท่านั้น เวลาภายในเกมยังเดินต่อ
- **Generator Room:** จัดการไฟฟ้า แสงสว่าง และพลังงานของ Sentry
- **Engineering Room:** สร้างหรือซ่อม Sentry และซ่อมแซมฐาน
- **Main Hall:** ตรวจสอบสถานะฐาน สมาชิกทีม และ Wave

## เคล็ดลับการเอาชีวิตรอด

1. ใช้ช่วง Preparation เตรียมอาวุธ กระสุน และเสบียง
2. คอยตรวจสอบพลังงานของ Generator เพราะไฟและ Sentry ใช้เชื้อเพลิง
3. ซ่อมแซมฐานและ Sentry เมื่อมีโอกาส
4. ดูแล Health, Hunger, Thirst, Stamina และ Fatigue
5. อย่าลืมบันทึกเกมจาก Main Hall

**SURVIVE THE WAVES. DEFEND THE BASE.**

---

## เล่นออนไลน์ (GitHub Pages)

หลัง deploy สำเร็จ เกมจะเล่นได้ที่:

👉 <https://krittisak30102552-sys.github.io/DON-T-JOIN-TEAM-RED/>

> **ต้องตั้งค่าหนึ่งครั้งก่อน:** เปิด <https://github.com/krittisak30102552-sys/DON-T-JOIN-TEAM-RED/settings/pages>
> แล้วตั้ง **Build and deployment → Source = GitHub Actions** จากนั้นกด **Re-run jobs** ของ workflow
> "Deploy game to GitHub Pages" (ถ้าไม่ตั้งค่าขั้นนี้ job `deploy` จะล้มเหลวด้วยสถานะ *Get Pages site failed*)

## โครงสร้างโปรเจกต์

| ไฟล์ | หน้าที่ |
|---|---|
| `game.html` | ตัวเกมต้นฉบับแบบ single-file (React + Three.js + three-mesh-bvh รวมเป็นไฟล์เดียว) |
| `i18n.js` | ตัวแปลภาษา ไทย ⇄ EN ขณะรัน (สลับด้วยปุ่ม `F2` หรือปุ่มล่างจอ) |
| `i18n-dict.txt` | พจนานุกรมคำแปล ใช้รูปแบบ `ENGLISH => ไทย` |
| `App.tsx` | โหลด `game.html` + สคริปต์แปลภาษา แล้วยิงเข้า `<iframe srcDoc>` |
| `index.html`, `main.tsx`, `index.css` | เปลือกแอป Vite + React |
| `vite.config.ts` | ตั้ง `base: "./"` และ `vite-plugin-singlefile` เพื่อให้รันบน GitHub Pages ใต้ `/<repo>/` ได้ |
| `.github/workflows/deploy.yml` | Build แล้ว deploy ขึ้น GitHub Pages อัตโนมัติทุกครั้งที่ push เข้า `main` |

## รันบนเครื่อง

```bash
npm ci          # ติดตั้ง dependencies
npm run dev     # dev server (http://localhost:5173)
npm run build   # build เป็น dist/index.html ไฟล์เดียว
npm run preview # ลองเปิดผลลัพธ์ที่ build ได้
```

ผลลัพธ์ทั้งหมดอยู่ใน `dist/index.html` ไฟล์เดียว เปิดด้วยเบราว์เซอร์ได้โดยตรงโดยไม่ต้องมีเซิร์ฟเวอร์

## การ Deploy

1. Push เข้า branch `main` → workflow `Deploy game to GitHub Pages` จะทำงานเอง
2. Job `build` จะรัน `npm ci` + `npm run build` แล้วอัปโหลด `dist/` เป็น Pages artifact
3. Job `deploy` จะเผยแพร่ artifact ขึ้น GitHub Pages
4. สั่งรันเองโดยไม่ push ได้จากแท็บ **Actions → Deploy game to GitHub Pages → Run workflow**
