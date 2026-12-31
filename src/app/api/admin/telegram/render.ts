import "server-only";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

// next start รันจากโฟลเดอร์ repo (เหมือน scripts/backup-db.sh)
const DIR = path.join(process.cwd(), "scripts", "telegram-dashboard");
const run = promisify(execFile);

/** PNG ของ SVG ด้วยฟอนต์ใน fontDir เท่านั้น (ไม่ใช้ฟอนต์ของเครื่อง) ; ฟอนต์หายหรือใช้ไม่ได้ = throw */
export async function renderPng(svg: string, fontDir = DIR): Promise<Buffer> {
  // ไม่ส่ง token และรหัสผ่านให้โปรเซสลูก ; XDG_CACHE_HOME = ที่เก็บ cache ของ fontconfig (fonts.conf) ไม่งั้นลงใน repo
  const env = { SystemRoot: process.env.SystemRoot, XDG_CACHE_HOME: tmpdir(), FONTCONFIG_FILE: path.join(fontDir, "fonts.conf") } as unknown as NodeJS.ProcessEnv;
  const job = run(process.execPath, [path.join(DIR, "render.mjs")], { encoding: "buffer", env, timeout: 30_000, maxBuffer: 10_000_000, windowsHide: true });
  job.child.stdin!.on("error", () => {}); // โปรเซสลูกหยุดก่อนอ่านจบ ; เหตุจริงมากับ job
  job.child.stdin!.end(svg);
  return (await job).stdout;
}
