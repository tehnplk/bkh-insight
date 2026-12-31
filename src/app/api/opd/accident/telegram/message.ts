import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { addDays, thaiDay } from "../../wait-moph/schedule/schedule";
import { tooLong, windowOf, type Case, type Range, type RunLog, type Schedule } from "../accident";

// ข้อความสรุปเข้ากลุ่ม Telegram และเวลาของรอบ (pure) ; ในข้อความมีได้แค่ยอดรวม ห้ามมีชื่อ HN VN เลขบัตร ที่อยู่ หรืออาการ

export const HOUR = 3_600_000;
const SLOTS = ["06:00", "18:00"];
/** รอบ สสจ. เป็นรายชั่วโมง เงียบเกินนี้ = เตือน */
const STALE_MS = 2 * HOUR;

type Window = Pick<Schedule, "start_date" | "end_date">;
/** ช่วงวันรับบริการของข้อความ ; null = ไม่ส่ง (นอกช่วง หรือยาวเกิน MAX_DAYS) */
export function messageRange(s: Window, day: string): Range | null {
  const r = windowOf(s, day);
  return r && !tooLong(r) ? r : null;
}

const slotAt = (day: string, time: string) => Date.parse(`${day}T${time}:00+07:00`);
/** รอบที่ส่งได้ตอนนี้ (epoch ms) ; ส่งได้ภายใน 1 ชั่วโมงจากเวลาของรอบ หลังจากนั้นข้าม */
export const dueSlot = (now: number) => SLOTS.map((t) => slotAt(thaiDay(now), t)).find((at) => now >= at && now < at + HOUR) ?? null;

/** เวลาของรอบถัดไป "YYYY-MM-DD HH:MM" ; null = ไม่มีแล้ว */
export function nextSlot(s: Window, now: number): string | null {
  const today = thaiDay(now);
  const from = today < s.start_date ? s.start_date : today;
  for (const day of [from, addDays(from, 1)]) for (const t of SLOTS) if (slotAt(day, t) > now && messageRange(s, day)) return `${day} ${t}`;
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
  cases: Case[];
  /** จำนวน visit ที่ยังไม่มีรหัส V ; null = ตรวจไม่ได้ */
  missingV: number | null;
  schedule: Schedule;
  /** ใหม่สุดก่อน */
  runs: RunLog[];
};

/** HTML ของ sendMessage ; จำนวนบรรทัดและความยาวของทุกส่วนจำกัด จึงไม่ถึง 4,096 ตัวอักษรที่ Telegram รับ */
export function buildMessage({ hosname, range, now, cases, missingV, schedule, runs }: MessageInput): string {
  const total = cases.length;
  const share = (n: number) => `${formatCount(n)}${total ? ` (${((n / total) * 100).toFixed(1)}%)` : ""}`;
  const at = (c: Case) => Date.parse(`${c.visit_date}T${c.visit_time}+07:00`);
  const recent = cases.filter((c) => at(c) > now - 12 * HOUR && at(c) <= now);
  const lastDays = Array.from({ length: 7 }, (_, i) => addDays(range.end, i - 6)).filter((d) => d >= range.start);
  const vehicles = VEHICLES.map(([, name]) => ({ name, n: cases.filter((c) => vehicleOf(c.dx_list) === name).length }))
    .filter((v) => v.n)
    .sort((a, b) => b.n - a.n);
  return [
    "🚨 <b>อุบัติเหตุทางถนน ช่วงปีใหม่</b>",
    ...(hosname ? [`<b>${esc(hosname)}</b>`] : []),
    `ข้อมูล ณ ${dateTime(new Date(now + 7 * HOUR).toISOString())}`,
    `วันรับบริการ ${days(range)}`,
    "",
    `📊 <b>สะสม ${formatCount(total)} ราย</b>`,
    split(cases),
    `12 ชั่วโมงล่าสุด ${formatCount(recent.length)} ราย: ${split(recent)}`,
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

/* ---------- API ---------- */

export type TelegramLog = {
  id: string;
  /** null = ส่งเอง */
  slot: string | null;
  status: "pending" | "sent" | "failed";
  tries: number;
  retry_at: string | null;
  http_status: number | null;
  message: string | null;
  sent_by: string;
  started_at: string;
};
export type TelegramResponse = {
  /** null = อ่านไม่ได้ (เหตุอยู่ใน error) */
  enabled: boolean | null;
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
