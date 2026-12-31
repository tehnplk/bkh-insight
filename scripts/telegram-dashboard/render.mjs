// SVG จาก stdin เป็น PNG ที่ stdout ; เรียกโดย src/app/api/admin/telegram/render.ts ที่ตั้ง FONTCONFIG_FILE ให้
// แยกโปรเซสเพราะ fontconfig อ่านค่านี้ครั้งเดียวต่อโปรเซส และบน Windows ตั้งหลังโปรเซสเริ่มแล้วไม่มีผล
import { access } from "node:fs/promises";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import sharp from "sharp";

const dir = path.dirname(process.env.FONTCONFIG_FILE);
for (const f of ["Regular", "Bold"]) await access(path.join(dir, `Sarabun-${f}.ttf`));

// ฟอนต์ใช้ไม่ได้ = ทุกตัวอักษรเป็นกล่องเหมือนกัน
const glyph = (c) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><text x="5" y="45" font-size="40" font-family="Sarabun">${c}</text></svg>`)).raw().toBuffer();
if ((await glyph("ก")).equals(await glyph("ม"))) throw new Error("โหลดฟอนต์ Sarabun ไม่ได้");

process.stdout.write(await sharp(await buffer(process.stdin)).png().toBuffer());
