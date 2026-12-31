import { addDays, thaiDay } from "../wait-moph/schedule/schedule";

// เวลาของรอบส่งเข้ากลุ่ม Telegram (pure, หน้า import ได้) ใช้ร่วมกันโดย /opd/accident และ /admin/telegram

export const HOUR = 3_600_000;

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

export const slotAt = (day: string, time: string) => Date.parse(`${day}T${time}:00+07:00`);
/** เวลาของทุกรอบเมื่อวานถึงพรุ่งนี้ เรียงแล้ว (รอบใกล้เที่ยงคืนส่งข้ามวันได้) */
export const slotsNear = (t: Timing, now: number) => [-1, 0, 1].flatMap((d) => dayTimes(t).map((time) => slotAt(addDays(thaiDay(now), d), time)));

/** รอบที่ส่งได้ตอนนี้ (epoch ms) ; ส่งได้ภายใน 1 ชั่วโมงและก่อนรอบถัดไป หลังจากนั้นข้าม ; รอบก่อนบันทึกการตั้งค่า (savedAt) ไม่ส่ง */
export function dueSlot(t: Timing, now: number, savedAt: number): { at: number; until: number } | null {
  const all = slotsNear(t, now);
  const i = all.findLastIndex((at) => at <= now);
  const until = Math.min(all[i] + HOUR, all[i + 1]);
  return all[i] >= savedAt && now < until ? { at: all[i], until } : null;
}
/** เวลาของรอบก่อน now */
export const prevSlot = (t: Timing, now: number) => slotsNear(t, now).findLast((at) => at < now)!;

/** เวลาไทยของ epoch ms: "YYYY-MM-DDTHH:MM…" */
export const thaiIso = (ms: number) => new Date(ms + 7 * HOUR).toISOString();
/** "YYYY-MM-DD HH:MM:SS+07" จาก PostgreSQL ที่หน้าส่งกลับมาตรวจว่ามีคนแก้ก่อน */
export const isStamp = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}$/.test(s);

export type TelegramLog = {
  id: string;
  /** null = ส่งเอง หรือแจ้งเตือน */
  slot: string | null;
  /** แจ้งเตือนส่ง สสจ. ไม่สำเร็จ (เฉพาะ /opd/accident) */
  alert?: boolean;
  status: "pending" | "sent" | "failed";
  tries: number;
  retry_at: string | null;
  http_status: number | null;
  message: string | null;
  sent_by: string;
  started_at: string;
};
export type TelegramReply = { status: "sent" | "failed"; message: string | null };
