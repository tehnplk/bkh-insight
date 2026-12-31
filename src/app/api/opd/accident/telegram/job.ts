import "server-only";
import { setTimeout as wait } from "node:timers/promises";
import { hisQuery, insightQuery } from "@/lib/db";
import { isMissingTable } from "../../wait-board/job";
import { thaiDay } from "../../wait-moph/schedule/schedule";
import { clean, plain, post } from "../../wait-moph/send";
import { MAX_DAYS, type Range, type RunLog, type Schedule } from "../accident";
import { HOSP_SQL, loadCases, loadMissingV, loadSchedule } from "../job";
import { TIMEOUT_MS } from "../send";
import { buildMessage, dueSlot, HOUR, messageRange, type TelegramLog, type TelegramReply } from "./message";

// ส่งสรุปเข้ากลุ่ม Telegram ; token อยู่ใน URL ของคำขอ จึงห้าม log เก็บ หรือแสดง URL และข้อความ error ที่ยังไม่ผ่าน clean

export const MIGRATION = "ยังไม่ได้รัน migration 202612311000_opd_accident_telegram.sql";
const OUT_OF_RANGE = `วันนี้อยู่นอกช่วงวันรับบริการที่ตั้งส่งให้ สสจ. หรือช่วงยาวเกิน ${MAX_DAYS} วัน`;
const NO_DATA = "อ่านข้อมูลจาก HOSxP ไม่สำเร็จ";
const MAX_TRIES = 3;
const RETRY_S = 300;
/** hisQuery ไม่มี timeout ; ถ้ารอไม่จำกัด รอบส่ง สสจ. ที่อยู่ใน tick เดียวกันจะหยุดด้วย */
const READ_MS = 60_000;
/** ต่อไม่ติดแน่นอนจึงลองใหม่ได้ ; ไม่ได้คำตอบแบบอื่นอาจส่งถึงแล้ว */
const NOT_CONNECTED = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"];

export const ENABLED_SQL = "SELECT telegram_enabled FROM opd_accident_schedule WHERE id = 1";
export const LOGS_SQL = `SELECT id, slot, status, tries, retry_at, http_status, message, sent_by, started_at
FROM opd_accident_telegram ORDER BY started_at DESC LIMIT 5`;
/** จองรอบ: ได้แถว = ส่งได้หนึ่งครั้ง ; ไม่ได้แถว = ส่งแล้ว กำลังส่ง ยังไม่ถึงเวลาลองใหม่ หรือห้ามลองอีก */
const CLAIM_SQL = `INSERT INTO opd_accident_telegram AS t (slot, sent_by) VALUES ($1, 'ระบบส่งอัตโนมัติ')
ON CONFLICT (slot) DO UPDATE SET status = 'pending', tries = t.tries + 1, retry_at = NULL, started_at = now(), finished_at = NULL
WHERE t.status = 'failed' AND t.retry_at <= now() AND t.tries < $2
RETURNING t.id, t.tries`;
const MANUAL_SQL = "INSERT INTO opd_accident_telegram (sent_by, sent_user_id) VALUES ($1, $2) RETURNING id, tries";
const FINISH_SQL = `UPDATE opd_accident_telegram
SET status = $2, http_status = $3, message = $4, retry_at = now() + make_interval(secs => $5), finished_at = now() WHERE id = $1`;

type Config = { token: string; chat: string; error: null };
export function telegramConfig(env: Partial<NodeJS.ProcessEnv> = process.env): Config | { error: string } {
  const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chat = env.TELEGRAM_CHAT_ID?.trim() ?? "";
  const missing = [!token && "TELEGRAM_BOT_TOKEN", !chat && "TELEGRAM_CHAT_ID"].filter(Boolean);
  if (missing.length) return { error: `ยังไม่ได้ตั้งค่า ${missing.join(", ")} จึงปิดการส่งไว้` };
  if (!/^\d+:[\w-]{20,}$/.test(token)) return { error: "TELEGRAM_BOT_TOKEN รูปแบบไม่ถูกต้อง จึงปิดการส่งไว้" };
  if (!/^(-?\d{1,16}|@[A-Za-z]\w{3,31})$/.test(chat)) return { error: "TELEGRAM_CHAT_ID รูปแบบไม่ถูกต้อง จึงปิดการส่งไว้" };
  return { token, chat, error: null };
}

type Ready = { schedule: Schedule; runs: RunLog[]; range: Range; error: null };
/** การตั้งค่า รอบส่ง สสจ. ล่าสุด และช่วงวันที่ของข้อความ ณ ตอนนี้ */
async function ready(): Promise<Ready | { error: string }> {
  const { s, runs, error } = await loadSchedule();
  if (!s) return { error: error ?? NO_DATA };
  const range = messageRange(s, thaiDay(Date.now()));
  return range ? { schedule: s, runs, range, error: null } : { error: OUT_OF_RANGE };
}

/** อ่านไม่ได้ = throw ห้ามส่งยอด 0 ที่ไม่จริง ; อ่านแค่รายที่ไม่มีรหัส V ไม่ได้ยังส่งได้ */
async function compose({ schedule, runs, range }: Ready) {
  const read = Promise.all([loadCases(range), hisQuery<{ hosname: string | null }>(HOSP_SQL), loadMissingV(range)]);
  const late = wait(READ_MS, null, { ref: false }).then(() => Promise.reject(new Error(`HOSxP ไม่ตอบภายใน ${READ_MS / 1000} วินาที`)));
  const [cases, [hosp], noV] = await Promise.race([read, late]);
  return buildMessage({ hosname: hosp?.hosname ?? null, range, now: Date.now(), cases, missingV: noV?.length ?? null, schedule, runs });
}

/** retry = ลองใหม่ได้หลังกี่วินาที (null = ห้ามลอง) */
type Sent = TelegramReply & { http: number | null; retry: number | null };
async function send({ token, chat }: Config, text: string): Promise<Sent> {
  const r = await post(`https://api.telegram.org/bot${token}/sendMessage`, {}, JSON.stringify({ chat_id: chat, text, parse_mode: "HTML" }), TIMEOUT_MS);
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

/** ส่งแถวที่จองแล้วและบันทึกผล ; until = ลองใหม่ได้ก่อนเวลานี้ (null = ส่งเอง ไม่ลองใหม่) */
async function deliver(cfg: Config, { id, tries }: Pick<TelegramLog, "id" | "tries">, now: Ready, until: number | null): Promise<TelegramReply> {
  const text = await compose(now).catch((e) => {
    console.error("opd/accident telegram his", e);
    return null;
  });
  const r: Sent = text === null ? { status: "failed", http: null, message: `${NO_DATA} ยังไม่ได้ส่ง`, retry: RETRY_S } : await send(cfg, text);
  const again = until !== null && r.retry !== null && tries < MAX_TRIES && Date.now() + r.retry * 1000 < until;
  await insightQuery(FINISH_SQL, [id, r.status, r.http, r.message, again ? r.retry : null]);
  return { status: r.status, message: r.message };
}

/** ทุกนาทีจาก ../runner.ts */
export async function tickTelegram() {
  const cfg = telegramConfig();
  const slot = dueSlot(Date.now());
  if (cfg.error !== null || slot === null) return;
  try {
    const [row] = await insightQuery<{ telegram_enabled: boolean }>(ENABLED_SQL);
    if (!row?.telegram_enabled) return;
    const now = await ready();
    if (now.error === OUT_OF_RANGE) return;
    if (now.error !== null) throw new Error(now.error);
    const [claim] = await insightQuery<Pick<TelegramLog, "id" | "tries">>(CLAIM_SQL, [new Date(slot).toISOString(), MAX_TRIES]);
    if (claim) await deliver(cfg, claim, now, slot + HOUR);
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
}

/** ส่งเอง ; error = ยังไม่ได้ส่ง */
export async function sendNow(cfg: Config, by: string, userId?: string): Promise<TelegramReply | { error: string }> {
  const now = await ready();
  if (now.error !== null) return now;
  const [row] = await insightQuery<Pick<TelegramLog, "id" | "tries">>(MANUAL_SQL, [by, userId ?? null]);
  return deliver(cfg, row, now, null);
}

/** HTML ของข้อความ ณ ตอนนี้ */
export async function preview(): Promise<{ text: string } | { error: string }> {
  const now = await ready();
  if (now.error !== null) return now;
  try {
    return { text: await compose(now) };
  } catch (e) {
    console.error("opd/accident telegram preview", e);
    return { error: NO_DATA };
  }
}
