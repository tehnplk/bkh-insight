import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { addDays, thaiDay } from "../../wait-moph/schedule/schedule";
import { failText, nextRun, tooLong, windowOf, type Case, type Range, type RunLog, type Schedule } from "../accident";

// ข้อความสรุปเข้ากลุ่ม Telegram และเวลาของรอบ (pure) ; ในข้อความมีได้แค่ยอดรวม ห้ามมีชื่อ HN VN เลขบัตร ที่อยู่ หรืออาการ

export const HOUR = 3_600_000;
/** รอบ สสจ. เป็นรายชั่วโมง เงียบเกินนี้ = เตือน */
const STALE_MS = 2 * HOUR;

type Window = Pick<Schedule, "start_date" | "end_date">;
/** ช่วงวันรับบริการของข้อความ ; null = ไม่ส่ง (นอกช่วง หรือยาวเกิน MAX_DAYS) */
export function messageRange(s: Window, day: string): Range | null {
  const r = windowOf(s, day);
  return r && !tooLong(r) ? r : null;
}

/** every null = ตามเวลาใน times ; มีค่า = ทุก every ชั่วโมงตลอดวัน เริ่ม times[0] (เวลาไทย HH:MM) */
export type Timing = { times: string[]; every: number | null };
export const EVERY = [1, 2, 3, 4, 6, 8, 12];
export const MAX_TIMES = 12;

/** null = ใช้ได้ */
export function timingError({ times, every }: Record<keyof Timing, unknown>): string | null {
  if (every !== null && !EVERY.includes(every as number)) return `ส่งทุกกี่ชั่วโมง เลือกได้ ${EVERY.join(", ")}`;
  if (!Array.isArray(times) || !times.every((t) => typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return "เวลาส่งต้องเป็น HH:MM";
  if (every !== null) return times.length === 1 ? null : "ต้องมีเวลาเริ่มเวลาเดียว";
  if (times.length < 1 || times.length > MAX_TIMES) return `ตั้งเวลาส่งได้ 1 ถึง ${MAX_TIMES} เวลา`;
  const again = times.find((t, i) => times.indexOf(t) !== i);
  return again ? `มีเวลา ${again} น. ซ้ำกัน` : null;
}

/** เวลาส่งของหนึ่งวัน เรียงแล้ว */
export function dayTimes({ times, every }: Timing): string[] {
  if (every === null) return [...times].sort();
  const [h, m] = times[0].split(":");
  return Array.from({ length: 24 / every }, (_, i) => `${String((Number(h) + i * every) % 24).padStart(2, "0")}:${m}`).sort();
}

const slotAt = (day: string, time: string) => Date.parse(`${day}T${time}:00+07:00`);
/** เวลาของทุกรอบเมื่อวานถึงพรุ่งนี้ เรียงแล้ว (รอบใกล้เที่ยงคืนส่งข้ามวันได้) */
const slotsNear = (t: Timing, now: number) => [-1, 0, 1].flatMap((d) => dayTimes(t).map((time) => slotAt(addDays(thaiDay(now), d), time)));

/** รอบที่ส่งได้ตอนนี้ (epoch ms) ; ส่งได้ภายใน 1 ชั่วโมงและก่อนรอบถัดไป หลังจากนั้นข้าม ; รอบก่อนบันทึกการตั้งค่า (savedAt) ไม่ส่ง */
export function dueSlot(t: Timing, now: number, savedAt: number): { at: number; until: number } | null {
  const all = slotsNear(t, now);
  const i = all.findLastIndex((at) => at <= now);
  const until = Math.min(all[i] + HOUR, all[i + 1]);
  return all[i] >= savedAt && now < until ? { at: all[i], until } : null;
}
/** เวลาของรอบก่อน now */
export const prevSlot = (t: Timing, now: number) => slotsNear(t, now).findLast((at) => at < now)!;

/** เวลาของรอบถัดไป "YYYY-MM-DD HH:MM" ; null = ไม่มีแล้ว */
export function nextSlot(s: Window, timing: Timing, now: number): string | null {
  const today = thaiDay(now);
  const from = today < s.start_date ? s.start_date : today;
  for (const day of [from, addDays(from, 1)]) for (const t of dayTimes(timing)) if (slotAt(day, t) > now && messageRange(s, day)) return `${day} ${t}`;
  return null;
}

/** กลุ่ม V ของ ICD-10: [เลขสุดท้ายของกลุ่ม, ชื่อ] */
const VEHICLES: [number, string][] = [
  [9, "คนเดินเท้า"], [19, "จักรยาน"], [29, "จักรยานยนต์"], [39, "สามล้อเครื่อง"], [49, "รถยนต์นั่ง"],
  [59, "กระบะ/รถตู้"], [69, "รถบรรทุก"], [79, "รถโดยสาร"], [99, "อื่นๆ"],
];
/** หนึ่งกลุ่มต่อ visit ตามรหัส V ที่เลขน้อยที่สุด */
export function vehicleOf(dxList: string | null) {
  const code = Math.min(99, ...[...(dxList ?? "").matchAll(/\bV(\d\d)/gi)].map((m) => Number(m[1])));
  return VEHICLES.find(([last]) => code <= last)![1];
}

const DIED = "เสียชีวิต";
const STATUSES = ["กลับบ้าน", "รับไว้รักษา", "ส่งต่อ", DIED];
const RUN_TEXT = { done: "ส่งครบ", stopped: "หยุดก่อนครบ", error: "ไม่ได้ส่ง", pending: "หยุดกลางทาง ไม่มีผล" };

const esc = (s: string) => s.slice(0, 200).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** ข้อความที่ผู้รับเห็น (ไม่มี tag) */
export const plainText = (html: string) => html.replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** เวลาไทยของ epoch ms ในรูปที่ dateTime อ่านได้ */
const thaiIso = (ms: number) => new Date(ms + 7 * HOUR).toISOString();
const dateTime = (s: string) => `${formatThaiDate(s)} ${s.slice(11, 16)} น.`;
const days = (r: Range) => `${formatThaiDate(r.start)} ถึง ${formatThaiDate(r.end)}`;
const split = (list: Case[]) => {
  const died = list.filter((c) => c.status === DIED).length;
  return `บาดเจ็บ ${formatCount(list.length - died)} · เสียชีวิต ${formatCount(died)}`;
};

function sendStatus(s: Schedule, runs: RunLog[], now: number) {
  const lines = [`ส่งอัตโนมัติ: ${s.enabled ? "เปิด ทุก 1 ชั่วโมง" : `ปิด${s.off_reason ? ` (ระบบปิดเอง: ${esc(s.off_reason)})` : ""}`}`];
  const r = runs[0];
  if (r) {
    const text = r.running ? "กำลังส่ง" : r.status === "done" && r.failed_n + r.skipped_n > 0 ? "จบรอบ มีรายที่ไม่สำเร็จหรือข้าม" : RUN_TEXT[r.status];
    lines.push(
      `รอบล่าสุด ${dateTime(r.started_at)}: <b>${text}</b>`,
      ...(r.auto ? [] : [`(ส่งเอง วันรับบริการ ${days({ start: r.start_date, end: r.end_date })})`]),
      r.total_n === null ? "ไม่ทราบจำนวนที่ต้องส่ง" : `สำเร็จ ${formatCount(r.sent_n)} จาก ${formatCount(r.total_n)} · ไม่สำเร็จ ${formatCount(r.failed_n)} · ข้าม ${formatCount(r.skipped_n)}`,
      `แจ้งจำนวนให้ สสจ.: ${r.sync_ok === null ? "ยังไม่ได้แจ้ง" : r.sync_ok ? "สำเร็จ" : "ไม่สำเร็จ"}`,
    );
    if (r.message && (r.status === "stopped" || r.status === "error") && r.message !== s.off_reason) lines.push(`เหตุ: ${esc(r.message)}`);
  } else lines.push("ยังไม่มีรอบส่ง");
  if (s.enabled && now - (s.last_ms ?? 0) > STALE_MS) lines.push("⚠️ <b>ไม่มีรอบส่งอัตโนมัติเกิน 2 ชั่วโมง ข้อมูลที่ สสจ. อาจไม่เป็นปัจจุบัน</b>");
  return lines;
}

export type MessageInput = {
  hosname: string | null;
  range: Range;
  now: number;
  /** ช่วงเวลา (epoch ms) ของยอดตั้งแต่รอบก่อน ; ไม่รวม to เพราะรอบถัดไปเริ่มนับที่ to */
  since: { from: number; to: number };
  cases: Case[];
  /** จำนวน visit ที่ยังไม่มีรหัส V ; null = ตรวจไม่ได้ */
  missingV: number | null;
  schedule: Schedule;
  /** ใหม่สุดก่อน */
  runs: RunLog[];
};

/** HTML ของ sendMessage ; จำนวนบรรทัดและความยาวของทุกส่วนจำกัด จึงไม่ถึง 4,096 ตัวอักษรที่ Telegram รับ */
export function buildMessage({ hosname, range, now, since, cases, missingV, schedule, runs }: MessageInput): string {
  const total = cases.length;
  const share = (n: number) => `${formatCount(n)}${total ? ` (${((n / total) * 100).toFixed(1)}%)` : ""}`;
  const at = (c: Case) => Date.parse(`${c.visit_date}T${c.visit_time}+07:00`);
  const recent = cases.filter((c) => at(c) >= since.from && at(c) < since.to);
  const lastDays = Array.from({ length: 7 }, (_, i) => addDays(range.end, i - 6)).filter((d) => d >= range.start);
  const vehicles = VEHICLES.map(([, name]) => ({ name, n: cases.filter((c) => vehicleOf(c.dx_list) === name).length }))
    .filter((v) => v.n)
    .sort((a, b) => b.n - a.n);
  return [
    "🚨 <b>อุบัติเหตุทางถนน ช่วงปีใหม่</b>",
    ...(hosname ? [`<b>${esc(hosname)}</b>`] : []),
    `ข้อมูล ณ ${dateTime(thaiIso(now))}`,
    `วันรับบริการ ${days(range)}`,
    "",
    `📊 <b>สะสม ${formatCount(total)} ราย</b>`,
    split(cases),
    "",
    `🕒 <b>ตั้งแต่รอบก่อน ${formatCount(recent.length)} ราย</b>`,
    `${dateTime(thaiIso(since.from))} ถึง ${dateTime(thaiIso(since.to))}`,
    split(recent),
    "",
    "📅 <b>รายวัน (7 วันล่าสุด)</b>",
    ...lastDays.map((d) => `${formatThaiDate(d)}: ${split(cases.filter((c) => c.visit_date === d))}`),
    "",
    "🏥 <b>สถานะผู้ป่วย (ที่ผู้ป่วยนอก/ER)</b>",
    ...STATUSES.map((s) => `${s} ${share(cases.filter((c) => c.status === s).length)}`),
    `ไม่ระบุ ${share(cases.filter((c) => !STATUSES.includes(c.status ?? "")).length)}`,
    "",
    ...(vehicles.length ? ["🛵 <b>ประเภทยานพาหนะ</b>", ...vehicles.map((v) => `${v.name} ${formatCount(v.n)}`), ""] : []),
    `🍺 ดื่มแอลกอฮอล์ ${formatCount(cases.filter((c) => c.alcohol === 1).length)} ราย (ที่เหลือรวมไม่ทราบและไม่ได้บันทึก)`,
    `📝 ยังไม่มีรหัส V: ${missingV === null ? "ตรวจไม่สำเร็จ" : `${formatCount(missingV)} ราย รอลงรหัส ไม่รวมในยอดข้างต้น`}`,
    "",
    "📤 <b>สถานะส่งข้อมูลให้ สสจ.พิษณุโลก</b>",
    ...sendStatus(schedule, runs, now),
  ].join("\n");
}

/** รอบอัตโนมัติที่จบแล้ว (รวมที่หยุดกลางทาง) */
export type Round = Pick<RunLog, "id" | "status" | "message" | "failed_n" | "started_at"> & {
  failed: boolean;
  /** เริ่มใน 2 ชั่วโมงล่าสุดและหลังบันทึกการตั้งค่าครั้งล่าสุด */
  fresh: boolean;
  /** ที่พบมากสุดของรายที่ไม่สำเร็จ ; null = ไม่ได้รับคำตอบ */
  http_status: number | null;
};
/** ระบบปิดส่งอัตโนมัติเอง (รอบเดียวก็ปิด จึงไม่รอครบ 2 รอบ) */
export const isAutoOff = (s: Pick<Schedule, "enabled" | "off_reason">) => !s.enabled && !!s.off_reason;
/** rounds = 2 รอบล่าสุด ใหม่สุดก่อน */
export const needsAlert = (s: Schedule, rounds: Round[], now: number) =>
  windowOf(s, thaiDay(now)) !== null && (isAutoOff(s) || (s.enabled && rounds.length === 2 && rounds.every((r) => r.failed) && rounds[0].fresh));

/** HTML แจ้งเตือน ; ไม่ใช้ HOSxP เพราะ HOSxP ล่มเป็นเหตุหนึ่งที่ส่งไม่ได้ */
export function buildAlert(s: Schedule, rounds: Round[], goodAt: string | null, now: number): string {
  const off = isAutoOff(s);
  const next = nextRun(s, now);
  const why = (r: Round) =>
    r.status === "done" ? `สำเร็จ 0 ไม่สำเร็จ ${formatCount(r.failed_n)} ราย (ส่วนใหญ่ ${failText(r)})` : r.message && r.message !== s.off_reason ? esc(r.message) : RUN_TEXT[r.status];
  const failed = rounds[0]?.failed ? rounds.filter((r) => r.failed).reverse() : [];
  return [
    `⚠️ <b>${off ? "ระบบปิดการส่งข้อมูลให้ สสจ.พิษณุโลก อัตโนมัติ" : "ส่งข้อมูลให้ สสจ.พิษณุโลก ไม่สำเร็จ 2 รอบติดกัน"}</b>`,
    ...(off ? [`เหตุ: ${esc(s.off_reason!)}`] : []),
    ...(failed.length ? ["", ...failed.map((r) => `รอบ ${dateTime(r.started_at)}: ${why(r)}`)] : []),
    "",
    `รอบที่สำเร็จล่าสุด: ${goodAt ? dateTime(goodAt) : "ไม่มี"}`,
    `รอบถัดไป: ${next ? dateTime(next) : s.enabled ? "ไม่มี" : "ปิดอยู่"}`,
    "ดูรายละเอียดใน BKH Insight หน้า /opd/accident",
  ].join("\n");
}

/* ---------- API ---------- */

export type TelegramLog = {
  id: string;
  /** null = ส่งเอง หรือแจ้งเตือน */
  slot: string | null;
  /** แจ้งเตือนส่ง สสจ. ไม่สำเร็จ */
  alert: boolean;
  status: "pending" | "sent" | "failed";
  tries: number;
  retry_at: string | null;
  http_status: number | null;
  message: string | null;
  sent_by: string;
  started_at: string;
};
export type Settings = Timing & {
  enabled: boolean;
  /** ใช้ตรวจว่ามีคนแก้ก่อน ; null = ยังไม่ได้รัน 202612311030 */
  updated_at: string | null;
};
export type TelegramResponse = {
  /** null = อ่านไม่ได้ (เหตุอยู่ใน error) */
  settings: Settings | null;
  error: string | null;
  next: string | null;
  /** ใหม่สุดก่อน */
  logs: TelegramLog[];
  /** เหตุที่ส่งไม่ได้เพราะ env (null = พร้อม) */
  target_error: string | null;
  can_edit: boolean;
  /** เฉพาะเมื่อขอ ?preview=1 เพราะต้องอ่าน HOSxP */
  preview: { text: string } | { error: string } | null;
};
export type TelegramReply = { status: "sent" | "failed"; message: string | null };
