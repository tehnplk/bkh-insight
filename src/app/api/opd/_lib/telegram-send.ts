import "server-only";
import { setTimeout as wait } from "node:timers/promises";
import { insightQuery } from "@/lib/db";
import { clean, plain, post } from "../wait-moph/send";
import type { TelegramLog, TelegramReply } from "./telegram";

// เรียก Telegram จองรอบ และบันทึกผล ; token อยู่ใน URL ของคำขอ จึงห้าม log เก็บ หรือแสดง URL และข้อความ error ที่ยังไม่ผ่าน clean

export const MAX_TRIES = 3;
export const RETRY_S = 300;
/** hisQuery ไม่มี timeout ; ถ้ารอไม่จำกัด รอบอื่นใน tick เดียวกันจะหยุดด้วย */
const READ_MS = 60_000;
/** ต่อไม่ติดแน่นอนจึงลองใหม่ได้ ; ไม่ได้คำตอบแบบอื่นอาจส่งถึงแล้ว */
const NOT_CONNECTED = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"];

export type Config = { token: string; chat: string; error: null };
export function telegramConfig(env: Partial<NodeJS.ProcessEnv> = process.env): Config | { error: string } {
  const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chat = env.TELEGRAM_CHAT_ID?.trim() ?? "";
  const missing = [!token && "TELEGRAM_BOT_TOKEN", !chat && "TELEGRAM_CHAT_ID"].filter(Boolean);
  if (missing.length) return { error: `ยังไม่ได้ตั้งค่า ${missing.join(", ")} จึงปิดการส่งไว้` };
  if (!/^\d+:[\w-]{20,}$/.test(token)) return { error: "TELEGRAM_BOT_TOKEN รูปแบบไม่ถูกต้อง จึงปิดการส่งไว้" };
  if (!/^(-?\d{1,16}|@[A-Za-z]\w{3,31})$/.test(chat)) return { error: "TELEGRAM_CHAT_ID รูปแบบไม่ถูกต้อง จึงปิดการส่งไว้" };
  return { token, chat, error: null };
}

/** ผลอ่าน HOSxP ภายในเวลาที่กำหนด ไม่งั้น throw */
export function hisInTime<T>(read: Promise<T>): Promise<T> {
  const late = wait(READ_MS, null, { ref: false }).then(() => Promise.reject(new Error(`HOSxP ไม่ตอบภายใน ${READ_MS / 1000} วินาที`)));
  return Promise.race([read, late]);
}

/** retry = ลองใหม่ได้หลังกี่วินาที (null = ห้ามลอง) */
export type Sent = TelegramReply & { http: number | null; retry: number | null };
/** ยังไม่ได้เรียก Telegram */
export const notSent = (why: string): Sent => ({ status: "failed", http: null, message: `${why} ยังไม่ได้ส่ง`, retry: RETRY_S });

export async function callTelegram({ token, chat }: Config, method: "sendMessage" | "sendPhoto" | "sendMediaGroup", headers: Record<string, string>, payload: BodyInit, ms: number): Promise<Sent> {
  const r = await post(`https://api.telegram.org/bot${token}/${method}`, headers, payload, ms);
  let body: { ok?: unknown; description?: unknown; parameters?: { retry_after?: unknown } } | null = null;
  try {
    body = JSON.parse(r.text);
  } catch {
    // หน้า error ของ gateway หรือเหตุที่ไม่ได้คำตอบ ใช้ข้อความดิบด้านล่าง
  }
  if (r.ok && body?.ok === true) return { status: "sent", http: r.http, message: null, retry: null };
  const why = clean(typeof body?.description === "string" ? body.description : plain(r.text), [token, token.split(":")[1], chat]);
  const fail = (message: string, retry: number | null): Sent => ({ status: "failed", http: r.http, message, retry });
  if (r.http === null && NOT_CONNECTED.includes(r.text)) return fail(`ต่อ Telegram ไม่ได้ (${why})`, RETRY_S);
  if (r.http === null || r.ok) return fail(`Telegram ไม่ยืนยันผล (${why || "คำตอบว่าง"}) ข้อความอาจส่งถึงแล้ว`, null);
  const after = body?.parameters?.retry_after;
  const retry = r.http === 429 && typeof after === "number" && after >= 0 ? after : r.http === 429 || r.http >= 500 ? RETRY_S : null;
  return fail(`HTTP ${r.http} ${why}`.trim(), retry);
}

type LogTable = "opd_accident_telegram" | "telegram_dashboard_log";
export type Claim = Pick<TelegramLog, "id" | "tries">;
/** จองรอบหรือเหตุที่แจ้งเตือน ($1 = ค่าของ key, $2 = MAX_TRIES): ได้แถว = ส่งได้หนึ่งครั้ง ; ไม่ได้แถว = ส่งแล้ว กำลังส่ง ยังไม่ถึงเวลาลองใหม่ หรือห้ามลองอีก */
export const claimSql = (table: LogTable, key: "slot" | "alert_key") => `INSERT INTO ${table} AS t (${key}, sent_by) VALUES ($1, 'ระบบส่งอัตโนมัติ')
ON CONFLICT (${key}) DO UPDATE SET status = 'pending', tries = t.tries + 1, retry_at = NULL, started_at = now(), finished_at = NULL
WHERE t.status = 'failed' AND t.retry_at <= now() AND t.tries < $2
RETURNING t.id, t.tries`;
/** ส่งเอง ($1 = ชื่อ, $2 = user id) */
export const manualSql = (table: LogTable) => `INSERT INTO ${table} (sent_by, sent_user_id) VALUES ($1, $2) RETURNING id, tries`;

/** ยังลองใหม่ได้หลัง retry วินาที */
export const canRetry = (tries: number, retry: number, until: number) => tries < MAX_TRIES && Date.now() + retry * 1000 < until;

/** บันทึกผลของแถวที่จองแล้ว ; until = ลองใหม่ได้ก่อนเวลานี้ (null = ส่งเอง ไม่ลองใหม่) */
export async function finish(table: LogTable, { id, tries }: Claim, r: Sent, until: number | null): Promise<TelegramReply> {
  const again = until !== null && r.retry !== null && canRetry(tries, r.retry, until);
  await insightQuery(
    `UPDATE ${table}
SET status = $2, http_status = $3, message = $4, retry_at = now() + make_interval(secs => $5), finished_at = now() WHERE id = $1`,
    [id, r.status, r.http, r.message, again ? r.retry : null],
  );
  return { status: r.status, message: r.message };
}
