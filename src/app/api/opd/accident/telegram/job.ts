import "server-only";
import { hisQuery, insightQuery } from "@/lib/db";
import { HOUR } from "../../_lib/telegram";
import { callTelegram, claimSql, finish, hisInTime, manualSql, MAX_TRIES, notSent, telegramConfig, type Claim, type Config } from "../../_lib/telegram-send";
import { isMissingTable } from "../../wait-board/job";
import { thaiDay } from "../../wait-moph/schedule/schedule";
import { MAX_DAYS, type Range, type RunLog, type Schedule } from "../accident";
import { ADMIN_OFF, HOSP_SQL, loadCases, loadMissingV, loadSchedule, SCHEDULE_SQL } from "../job";
import { TIMEOUT_MS } from "../send";
import { buildAlert, buildMessage, dueSlot, isAutoOff, messageRange, needsAlert, prevSlot, type MessageInput, type Round, type Settings, type TelegramReply } from "./message";

// ส่งสรุปเข้ากลุ่ม Telegram ; การเรียก Telegram และกติกาจองรอบอยู่ใน ../../_lib/telegram-send

export { telegramConfig };

export const MIGRATION = "ยังไม่ได้รัน migration 202612311000_opd_accident_telegram.sql หรือ 202612311030_opd_accident_telegram_times.sql";
const OUT_OF_RANGE = `วันนี้อยู่นอกช่วงวันรับบริการที่ตั้งส่งให้ สสจ. หรือช่วงยาวเกิน ${MAX_DAYS} วัน`;
const NO_DATA = "อ่านข้อมูลจาก HOSxP ไม่สำเร็จ";
const LOG = "opd_accident_telegram";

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

type Ready = { schedule: Schedule; runs: RunLog[]; range: Range; since: { from: number; to: number }; error: null };
/** ช่วงวันรับบริการถึงตอนนี้ ; รอบ 23:30 ที่ส่งหลังเที่ยงคืนใช้วันของรอบ (at) ตัดสินว่าอยู่ในช่วง */
function rangeAt(s: Schedule, at: number): Range | null {
  const own = messageRange(s, thaiDay(at));
  return own && (messageRange(s, thaiDay(Date.now())) ?? own);
}
/** การตั้งค่า รอบส่ง สสจ. ล่าสุด และช่วงของข้อความ ; at = เวลาของรอบ หรือตอนนี้เมื่อส่งเอง */
async function ready(set: Settings | undefined, at: number): Promise<Ready | { error: string }> {
  const { s, runs, error } = await loadSchedule();
  if (!s || !set) return { error: error ?? "ไม่พบแถวตั้งค่าใน opd_accident_schedule" };
  const range = rangeAt(s, at);
  if (!range) return { error: OUT_OF_RANGE };
  const [last] = await insightQuery<{ ms: number | null }>(SINCE_SQL, [new Date(at).toISOString()]);
  const from = Math.max(last.ms ?? prevSlot(set, at), Date.parse(`${range.start}T00:00:00+07:00`));
  return { schedule: s, runs, range, since: { from, to: at }, error: null };
}

/** อ่านไม่ได้ = throw ห้ามส่งยอด 0 ที่ไม่จริง ; อ่านแค่รายที่ไม่มีรหัส V ไม่ได้ยังส่งได้ */
async function read(range: Range) {
  const [cases, [hosp], noV] = await hisInTime(Promise.all([loadCases(range), hisQuery<{ hosname: string | null }>(HOSP_SQL), loadMissingV(range)]));
  return { hosname: hosp?.hosname ?? null, range, now: Date.now(), cases, missingV: noV?.length ?? null };
}
const compose = async ({ schedule, runs, range, since }: Ready) => buildMessage({ ...(await read(range)), since, schedule, runs });

/** ข้อมูลของภาพใน /admin/telegram ณ ตอนนี้ (recent = 24 ชั่วโมงล่าสุด เพราะเวลาส่งเป็นคนละชุดกับข้อความ) ; at = เวลาของรอบ ; null = นอกช่วง ; อ่านไม่ได้ = throw */
export async function loadReport(at: number): Promise<MessageInput | null> {
  const { s, runs, error } = await loadSchedule();
  if (!s) throw new Error(error!);
  const range = rangeAt(s, at);
  if (!range) return null;
  const data = await read(range);
  return { ...data, since: { from: data.now - 24 * HOUR, to: data.now }, schedule: s, runs };
}

const composeOrNull = (now: Ready) =>
  compose(now).catch((e) => {
    console.error("opd/accident telegram his", e);
    return null;
  });

/** ส่งแถวที่จองแล้วและบันทึกผล ; text null = อ่าน HOSxP ไม่ได้ */
const deliver = async (cfg: Config, claim: Claim, text: string | null, until: number | null) =>
  finish(LOG, claim, text === null ? notSent(NO_DATA) : await callTelegram(cfg, "sendMessage", {}, JSON.stringify({ chat_id: cfg.chat, text, parse_mode: "HTML" }), TIMEOUT_MS), until);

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
    const [claim] = await insightQuery<Claim>(claimSql(LOG, "alert_key"), [key, MAX_TRIES]);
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
    const [claim] = await insightQuery<Claim>(claimSql(LOG, "slot"), [new Date(slot.at).toISOString(), MAX_TRIES]);
    if (claim) await deliver(cfg, claim, await composeOrNull(now), slot.until);
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
}

/** ส่งเอง ; error = ยังไม่ได้ส่ง */
export async function sendNow(cfg: Config, by: string, userId?: string): Promise<TelegramReply | { error: string }> {
  const now = await ready(await loadSettings(), Date.now());
  if (now.error !== null) return now;
  const [row] = await insightQuery<Claim>(manualSql(LOG), [by, userId ?? null]);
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
