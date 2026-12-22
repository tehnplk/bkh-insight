import { clean, plain, post } from "../wait-moph/send";
import { HOST, payloadOf, type Case } from "./accident";

// ส่งให้ สสจ.พิษณุโลก ทีละราย ; ข้อความจากปลายทางอาจสะท้อนข้อมูลที่ส่งกลับมา จึงต้องผ่าน safeMessage ก่อนเก็บ แสดง หรือ log

const BASE = `https://${HOST}/api`;
export const TIMEOUT_MS = 15_000;
const HEADERS = { "Content-Type": "application/json; charset=utf-8" };

export function tokenConfig(env: Partial<NodeJS.ProcessEnv> = process.env): { token: string; error: null } | { token: null; error: string } {
  const token = env.PLK_ACCIDENT_TOKEN?.trim();
  if (!token) return { token: null, error: "ยังไม่ได้ตั้งค่า PLK_ACCIDENT_TOKEN จึงปิดการส่งไว้" };
  if (!/^[\x21-\x7e]+$/.test(token)) return { token: null, error: "PLK_ACCIDENT_TOKEN มีอักขระที่ใช้ไม่ได้ จึงปิดการส่งไว้" };
  return { token, error: null };
}

/** ช่องที่ไม่ใช่ข้อมูลผู้ป่วย หรือเก็บในประวัติอยู่แล้ว */
const OPEN = new Set(["hoscode", "hosname", "vn", "visit_date", "visit_time", "source"]);
const RUN = 4;

/** ปิดทุกช่วง ≥ 4 ตัวอักษรที่ตรงกับข้อมูลที่ส่ง (ปลายทางอาจตัดหรือจัดรูปใหม่) และทุกคำในชื่อ แล้วปิดเลข 13 หลักกับตัดความยาว */
export function safeMessage(text: string, c: Case, token: string) {
  let s: string;
  try {
    s = JSON.stringify(JSON.parse(text)); // ข้อความไทยที่มาเป็น \uXXXX
  } catch {
    s = plain(text).replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  }
  s = s.slice(0, 2000).replaceAll(token, "***");
  const values = Object.entries(payloadOf(c)).filter(([k, v]) => v !== null && !OPEN.has(k)).map(([, v]) => String(v));
  let out = "";
  for (let i = 0; i < s.length; ) {
    let n = 0;
    while (i + n < s.length && values.some((v) => v.includes(s.slice(i, i + n + 1)))) n++;
    out += n >= RUN ? "***" : s[i];
    i += n >= RUN ? n : 1;
  }
  for (const w of (c.patient_name ?? "").split(/\s+/)) if (w.length > 1) out = out.replaceAll(w, "***");
  return clean(out);
}

export type Reply = { http: number | null; ok: boolean; message: string | null };

/** http null = ไม่ได้รับคำตอบ */
export async function postCase(token: string, c: Case): Promise<Reply> {
  const r = await post(`${BASE}/patient`, { ...HEADERS, Authorization: `Bearer ${token}` }, JSON.stringify(payloadOf(c)), TIMEOUT_MS);
  return { http: r.http, ok: r.ok, message: r.ok ? null : safeMessage(r.text, c, token) || null };
}

/** แจ้งจำนวนที่ส่งสำเร็จหลังจบรอบ ; คู่มือไม่ใช้ token */
export async function postSync(hosp: { hoscode: string; hosname: string | null }, sent: number): Promise<Reply> {
  const r = await post(`${BASE}/sync-log`, HEADERS, JSON.stringify({ ...hosp, num_pt_case: sent }), TIMEOUT_MS);
  return { http: r.http, ok: r.ok, message: r.ok ? null : clean(plain(r.text)) || null };
}
