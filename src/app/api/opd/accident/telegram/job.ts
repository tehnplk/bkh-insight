import "server-only";
import { setTimeout as wait } from "node:timers/promises";
import { hisQuery, insightQuery } from "@/lib/db";
import { isMissingTable } from "../../wait-board/job";
import { thaiDay } from "../../wait-moph/schedule/schedule";
import { clean, plain, post } from "../../wait-moph/send";
import { MAX_DAYS, type Range, type RunLog, type Schedule } from "../accident";
import { ADMIN_OFF, HOSP_SQL, loadCases, loadMissingV, loadSchedule, SCHEDULE_SQL } from "../job";
import { TIMEOUT_MS } from "../send";
import { buildAlert, buildMessage, dueSlot, isAutoOff, messageRange, needsAlert, prevSlot, type Round, type Settings, type TelegramLog, type TelegramReply } from "./message";

// ส่งสรุปเข้ากลุ่ม Telegram ; token อยู่ใน URL ของคำขอ จึงห้าม log เก็บ หรือแสดง URL และข้อความ error ที่ยังไม่ผ่าน clean

export const MIGRATION = "ยังไม่ได้รัน migration 202612311000_opd_accident_telegram.sql หรือ 202612311030_opd_accident_telegram_times.sql";
const OUT_OF_RANGE = `วันนี้อยู่นอกช่วงวันรับบริการที่ตั้งส่งให้ สสจ. หรือช่วงยาวเกิน ${MAX_DAYS} วัน`;
const NO_DATA = "อ่านข้อมูลจาก HOSxP ไม่สำเร็จ";
const MAX_TRIES = 3;
const RETRY_S = 300;
/** hisQuery ไม่มี timeout ; ถ้ารอไม่จำกัด รอบส่ง สสจ. ที่อยู่ใน tick เดียวกันจะหยุดด้วย */
const READ_MS = 60_000;
/** ต่อไม่ติดแน่นอนจึงลองใหม่ได้ ; ไม่ได้คำตอบแบบอื่นอาจส่งถึงแล้ว */
const NOT_CONNECTED = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"];

/** คอลัมน์ของ 202612311030 อ่านผ่าน to_jsonb จึงใช้ได้ก่อนรัน (= 06:00 และ 18:00 ตามเดิม) */
const SETTINGS_SQL = `SELECT s.telegram_enabled AS enabled, string_to_array(COALESCE(j.row ->> 'telegram_times', '06:00,18:00'), ',') AS times,
  (j.row ->> 'telegram_every')::int AS every, (j.row ->> 'telegram_updated_at')::timestamptz AS updated_at,
  COALESCE((EXTRACT(EPOCH FROM (j.row ->> 'telegram_updated_at')::timestamptz) * 1000)::float8, 0) AS updated_ms
FROM opd_accident_schedule s CROSS JOIN LATERAL (SELECT to_jsonb(s) AS row) j WHERE s.id = 1`;
export const loadSettings = async (): Promise<(Settings & { updated_ms: number }) | undefined> => (await insightQuery<Settings & { updated_ms: number }>(SETTINGS_SQL))[0];
/** รอบที่ส่งสำเร็จล่าสุดก่อน $1 ; รอบที่ข้ามหรือล้มจึงไม่ทำให้ยอดของช่วงนั้นหาย */
const SINCE_SQL = "SELECT (EXTRACT(EPOCH FROM max(slot)) * 1000)::float8 AS ms FROM opd_accident_telegram WHERE status = 'sent' AND slot < $1::timestamptz";
export const LOGS_SQL = `SELECT id, slot, to_jsonb(t) ->> 'alert_key' IS NOT NULL AS alert, status, tries, retry_at, http_status, message, sent_by, started_at
FROM opd_accident_telegram t ORDER BY started_at DESC LIMIT 5`;
/** จองรอบหรือเหตุที่แจ้งเตือน: ได้แถว = ส่งได้หนึ่งครั้ง ; ไม่ได้แถว = ส่งแล้ว กำลังส่ง ยังไม่ถึงเวลาลองใหม่ หรือห้ามลองอีก */
const claimSql = (key: "slot" | "alert_key") => `INSERT INTO opd_accident_telegram AS t (${key}, sent_by) VALUES ($1, 'ระบบส่งอัตโนมัติ')
ON CONFLICT (${key}) DO UPDATE SET status = 'pending', tries = t.tries + 1, retry_at = NULL, started_at = now(), finished_at = NULL
WHERE t.status = 'failed' AND t.retry_at <= now() AND t.tries < $2
RETURNING t.id, t.tries`;
const MANUAL_SQL = "INSERT INTO opd_accident_telegram (sent_by, sent_user_id) VALUES ($1, $2) RETURNING id, tries";
const FINISH_SQL = `UPDATE opd_accident_telegram
SET status = $2, http_status = $3, message = $4, retry_at = now() + make_interval(secs => $5), finished_at = now() WHERE id = $1`;

/** รอบอัตโนมัติที่ไม่ได้กำลังส่ง (เกิน 11 นาที = process หยุดไปแล้ว นับว่าล้ม) ; ส่งได้บางรายไม่ใช่ล้ม ; $1 = ADMIN_OFF */
const ROUNDS = `SELECT s.id, s.status, s.message, s.started_at, n.failed_n,
    CASE s.status WHEN 'done' THEN n.sent_n = 0 AND n.failed_n > 0 WHEN 'stopped' THEN s.message IS DISTINCT FROM $1 ELSE true END AS failed
  FROM opd_accident_send s
  CROSS JOIN LATERAL (
    SELECT (count(*) FILTER (WHERE r.result = 'sent'))::int AS sent_n, (count(*) FILTER (WHERE r.result = 'failed'))::int AS failed_n
    FROM opd_accident_send_row r WHERE r.send_id = s.id
  ) n
  WHERE s.auto AND NOT (s.status = 'pending' AND s.started_at > now() - interval '11 minutes')`;
/** fresh: การตั้งค่า สสจ. ที่เพิ่งบันทึก (เช่น เปิดใหม่หลังแก้ token) ต้องรอผลรอบใหม่ก่อน */
const LATEST_SQL = `SELECT q.*,
  q.started_at > GREATEST(now() - interval '2 hours', (SELECT updated_at FROM opd_accident_schedule WHERE id = 1)) AS fresh,
  (SELECT r.http_status FROM opd_accident_send_row r WHERE r.send_id = q.id AND r.result = 'failed'
    GROUP BY r.http_status ORDER BY count(*) DESC, r.http_status LIMIT 1) AS http_status
FROM (${ROUNDS}) q ORDER BY q.id DESC LIMIT 2`;
const STREAK_SQL = `SELECT (SELECT max(id) FROM opd_accident_send WHERE auto) AS last_id,
  (SELECT q.id FROM (${ROUNDS}) q WHERE NOT q.failed ORDER BY q.id DESC LIMIT 1) AS good_id,
  (SELECT q.started_at FROM (${ROUNDS}) q WHERE NOT q.failed AND q.status = 'done' ORDER BY q.id DESC LIMIT 1) AS good_at`;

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

type Ready = { schedule: Schedule; runs: RunLog[]; range: Range; since: { from: number; to: number }; error: null };
/** การตั้งค่า รอบส่ง สสจ. ล่าสุด และช่วงของข้อความ ; at = เวลาของรอบ หรือตอนนี้เมื่อส่งเอง */
async function ready(set: Settings | undefined, at: number): Promise<Ready | { error: string }> {
  const { s, runs, error } = await loadSchedule();
  if (!s || !set) return { error: error ?? "ไม่พบแถวตั้งค่าใน opd_accident_schedule" };
  // รอบ 23:30 ที่ส่งหลังเที่ยงคืนใช้วันของรอบตัดสินว่าอยู่ในช่วง
  const own = messageRange(s, thaiDay(at));
  if (!own) return { error: OUT_OF_RANGE };
  const range = messageRange(s, thaiDay(Date.now())) ?? own;
  const [last] = await insightQuery<{ ms: number | null }>(SINCE_SQL, [new Date(at).toISOString()]);
  const from = Math.max(last.ms ?? prevSlot(set, at), Date.parse(`${range.start}T00:00:00+07:00`));
  return { schedule: s, runs, range, since: { from, to: at }, error: null };
}

/** อ่านไม่ได้ = throw ห้ามส่งยอด 0 ที่ไม่จริง ; อ่านแค่รายที่ไม่มีรหัส V ไม่ได้ยังส่งได้ */
async function compose({ schedule, runs, range, since }: Ready) {
  const read = Promise.all([loadCases(range), hisQuery<{ hosname: string | null }>(HOSP_SQL), loadMissingV(range)]);
  const late = wait(READ_MS, null, { ref: false }).then(() => Promise.reject(new Error(`HOSxP ไม่ตอบภายใน ${READ_MS / 1000} วินาที`)));
  const [cases, [hosp], noV] = await Promise.race([read, late]);
  return buildMessage({ hosname: hosp?.hosname ?? null, range, now: Date.now(), since, cases, missingV: noV?.length ?? null, schedule, runs });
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

const composeOrNull = (now: Ready) =>
  compose(now).catch((e) => {
    console.error("opd/accident telegram his", e);
    return null;
  });

type Claim = Pick<TelegramLog, "id" | "tries">;
/** ส่งแถวที่จองแล้วและบันทึกผล ; text null = อ่าน HOSxP ไม่ได้ ; until = ลองใหม่ได้ก่อนเวลานี้ (null = ส่งเอง ไม่ลองใหม่) */
async function deliver(cfg: Config, { id, tries }: Claim, text: string | null, until: number | null): Promise<TelegramReply> {
  const r: Sent = text === null ? { status: "failed", http: null, message: `${NO_DATA} ยังไม่ได้ส่ง`, retry: RETRY_S } : await send(cfg, text);
  const again = until !== null && r.retry !== null && tries < MAX_TRIES && Date.now() + r.retry * 1000 < until;
  await insightQuery(FINISH_SQL, [id, r.status, r.http, r.message, again ? r.retry : null]);
  return { status: r.status, message: r.message };
}

/** ทุกนาทีจาก ../runner.ts หลังรอบ สสจ. ; แจ้งครั้งเดียวต่อช่วงที่ล้มติดกัน เพราะ key มาจากรอบล่าสุดก่อนเริ่มล้ม */
export async function tickAlert() {
  const cfg = telegramConfig();
  if (cfg.error !== null) return;
  try {
    if (!(await loadSettings())?.enabled) return;
    const [[s], rounds] = await Promise.all([insightQuery<Schedule>(SCHEDULE_SQL), insightQuery<Round>(LATEST_SQL, [ADMIN_OFF])]);
    if (!s || !needsAlert(s, rounds, Date.now())) return;
    const [k] = await insightQuery<{ last_id: string | null; good_id: string | null; good_at: string | null }>(STREAK_SQL, [ADMIN_OFF]);
    const key = isAutoOff(s) ? `off:${k.last_id ?? 0}` : `fail:${k.good_id ?? 0}`;
    const [claim] = await insightQuery<Claim>(claimSql("alert_key"), [key, MAX_TRIES]);
    if (claim) await deliver(cfg, claim, buildAlert(s, rounds, k.good_at, Date.now()), Infinity);
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
}

/** ทุกนาทีจาก ../runner.ts */
export async function tickTelegram() {
  const cfg = telegramConfig();
  if (cfg.error !== null) return;
  try {
    const set = await loadSettings();
    const slot = set?.enabled ? dueSlot(set, Date.now(), set.updated_ms) : null;
    if (!slot) return;
    const now = await ready(set, slot.at);
    if (now.error === OUT_OF_RANGE) return;
    if (now.error !== null) throw new Error(now.error);
    const [claim] = await insightQuery<Claim>(claimSql("slot"), [new Date(slot.at).toISOString(), MAX_TRIES]);
    if (claim) await deliver(cfg, claim, await composeOrNull(now), slot.until);
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
}

/** ส่งเอง ; error = ยังไม่ได้ส่ง */
export async function sendNow(cfg: Config, by: string, userId?: string): Promise<TelegramReply | { error: string }> {
  const now = await ready(await loadSettings(), Date.now());
  if (now.error !== null) return now;
  const [row] = await insightQuery<Claim>(MANUAL_SQL, [by, userId ?? null]);
  return deliver(cfg, row, await composeOrNull(now), null);
}

/** HTML ของข้อความ ณ ตอนนี้ */
export async function preview(): Promise<{ text: string } | { error: string }> {
  try {
    const now = await ready(await loadSettings(), Date.now());
    if (now.error !== null) return now;
    return { text: await compose(now) };
  } catch (e) {
    if (isMissingTable(e)) return { error: MIGRATION };
    console.error("opd/accident telegram preview", e);
    return { error: NO_DATA };
  }
}
