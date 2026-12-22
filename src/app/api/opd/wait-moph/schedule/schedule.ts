// รอบส่งอัตโนมัติทุกวันของ /opd/wait-moph (pure, หน้า import ได้) ; เวลาไทยทั้งหมด คิดจาก epoch จึงไม่ขึ้นกับ TZ ของเครื่อง

const MIN = 60_000;
const DAY = 1440 * MIN;
/** งานของ server เริ่ม 00:15 จึงต้องจบไม่เกิน 00:13 = เวลาเริ่มช้าสุด 23:50 + 23 นาที */
const WINDOW_MS = 23 * MIN;
export const RETRY_MS = 2 * MIN;
/** ครั้งที่หยุดเพราะส่วนกลางหรือระบบขัดข้อง รวมทุกวันที่ของรอบนั้น */
export const MAX_ATTEMPTS = 5;
/** วันล่าสุดที่ตรวจใหม่ทุกรอบ เพราะ HOSxP ยังแก้ข้อมูลย้อนหลัง */
const RECENT = 3;
/** ย้อนไกลสุดของวันที่ยังไม่ครบ */
export const LOOK_BACK = 14;
export const MAX_PAUSE_DAYS = 60;

/** เวลาที่เลือกได้ในหน้า ; server รับทุกนาทีในช่วง 06:00–23:50 */
export const TIMES = Array.from({ length: 108 }, (_, i) => `${String(6 + Math.floor(i / 6)).padStart(2, "0")}:${i % 6}0`);
const validTime = (s: unknown) => typeof s === "string" && /^((0[6-9]|1\d|2[0-2]):[0-5]\d|23:([0-4]\d|50))$/.test(s);

/**
 * ผลของวันรับบริการหนึ่งวันในรอบนั้น ; done = ไม่ทำอีกในรอบนี้
 * left = visit ที่ยังไม่ยืนยันว่ารับ (null = ยังไม่รู้), rejected = VN ที่ส่วนกลางไม่รับ ไม่ส่งซ้ำในรอบเดียวกัน
 */
export type RunDate = { date: string; visits: number | null; left: number | null; rejected: string[]; done: boolean; error: string | null };
/** หนึ่งรอบ = (date, time) ; date = วันไทยที่เริ่ม แม้ทำต่อหลังเที่ยงคืน */
export type Run = { date: string; time: string; done: boolean; attempts: number; retry_at: number | null; error: string | null; dates: RunDate[] };
export type Schedule = {
  enabled: boolean;
  send_time: string;
  paused_until: string | null;
  first_enabled_on: string | null;
  updated_by: string | null;
  updated_at: string;
  /** updated_at เป็น epoch ms */
  updated_ms: number;
  last_run: Run | null;
  complete_dates: string[];
};
/** วันที่เคยส่ง ; complete = คนส่งครั้งล่าสุดแล้วส่วนกลางรับครบ */
export type SentDate = { visit_date: string; complete: boolean };

export const thaiDay = (ms: number) => new Date(ms + 420 * MIN).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const range = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
export function windowOf(day: string, time: string) {
  const start = Date.parse(`${day}T${time}:00+07:00`);
  return { start, end: start + WINDOW_MS };
}

const paused = (s: Schedule, day: string) => s.paused_until !== null && day <= s.paused_until;
/** รอบของวัน day ยังทำได้ (ไม่ปิด ไม่พัก) */
export const isOn = (s: Schedule, day: string) => s.enabled && !paused(s, day);
/** วันสุดท้ายที่พัก เฉพาะเมื่อกำลังพัก */
export const pausedUntil = (s: Schedule, now: number) => (paused(s, thaiDay(now)) ? s.paused_until : null);

/** รอบที่ต้องทำตอนนี้ (null = ไม่มี) ; รอบที่เริ่มแล้วใช้เวลาเดิมของมัน ; เวลาเริ่มที่ผ่านไปก่อนบันทึกตั้งค่าไม่นับ */
export function dueRun(s: Schedule, now: number): Pick<Run, "date" | "time"> | null {
  const run = s.last_run;
  if (run && !run.done && now < windowOf(run.date, run.time).end) {
    return isOn(s, run.date) && now >= (run.retry_at ?? 0) ? { date: run.date, time: run.time } : null;
  }
  const time = s.send_time;
  const today = thaiDay(now);
  const date = [today, addDays(today, -1)].find((d) => {
    const { start, end } = windowOf(d, time);
    return now >= start && now < end;
  });
  if (!date || !isOn(s, date) || windowOf(date, time).start < s.updated_ms) return null;
  return run?.date === date && run.time === time ? null : { date, time };
}

const eligible = (s: Schedule, sent: SentDate[]) => (d: string) => (s.first_enabled_on !== null && d >= s.first_enabled_on) || sent.some((x) => x.visit_date === d);
const isComplete = (s: Schedule, sent: SentDate[]) => (d: string) => s.complete_dates.includes(d) || sent.some((x) => x.visit_date === d && x.complete);

/** วันรับบริการของรอบตามลำดับที่ส่ง: วันนั้นเอง, ย้อน 3 วัน, แล้ววันเก่ากว่านั้นที่ยังไม่รู้ว่าครบ (เก่าก่อน) */
export function datesOf(s: Schedule, day: string, sent: SentDate[]) {
  const ok = eligible(s, sent);
  const complete = isComplete(s, sent);
  const recent = range(addDays(day, -RECENT), RECENT).reverse();
  const older = range(addDays(day, -LOOK_BACK), LOOK_BACK - RECENT);
  return [day, ...recent.filter(ok), ...older.filter((d) => ok(d) && !complete(d))];
}

/** วันที่ผ่านรอบส่งไปแล้วแต่ยังไม่ยืนยันว่าครบ และรอบถัดไปยังย้อนถึง (เก่าก่อน) */
export function incompleteDates(s: Schedule, sent: SentDate[], now: number): string[] {
  const today = thaiDay(now);
  const passed = now >= windowOf(today, s.send_time).end || (s.last_run?.date === today && s.last_run.done);
  const last = passed ? today : addDays(today, -1);
  const ok = eligible(s, sent);
  const complete = isComplete(s, sent);
  const clear = (d: string) => complete(d) || !!s.last_run?.dates.some((x) => x.date === d && x.left === 0);
  return range(addDays(last, 1 - LOOK_BACK), LOOK_BACK).filter((d) => ok(d) && !clear(d));
}

/** เวลาเริ่มครั้งถัดไป "YYYY-MM-DD HH:MM" */
export function nextRun(s: Schedule, now: number): string | null {
  if (!s.enabled) return null;
  let day = thaiDay(now);
  if (now >= windowOf(day, s.send_time).start) day = addDays(day, 1);
  if (paused(s, day)) day = addDays(s.paused_until!, 1);
  return `${day} ${s.send_time}`;
}

export type LastRun = Pick<Run, "date" | "time" | "attempts" | "error" | "dates"> & { state: "running" | "waiting" | "ok" | "failed" };
/** ผลรอบล่าสุดตามที่แสดง ; รอบที่ควรทำแต่ไม่ได้ทำงาน หรือหยุดกลางทาง = failed */
export function lastRun(s: Schedule, now: number): LastRun | null {
  const run = s.last_run;
  const today = thaiDay(now);
  const past = [0, -1, -2].map((n) => addDays(today, n)).find((d) => now >= windowOf(d, s.send_time).end)!;
  const { start } = windowOf(past, s.send_time);
  if (isOn(s, past) && start >= s.updated_ms && (!run || windowOf(run.date, run.time).start < start)) {
    return { date: past, time: s.send_time, state: "failed", error: "ไม่ได้ทำงาน แอปอาจปิดอยู่ หรือการตั้งค่าปลายทางไม่ครบในช่วงเวลาส่ง", attempts: 0, dates: [] };
  }
  if (!run) return null;
  const { date, time, attempts, dates } = run;
  const view = (state: LastRun["state"], error = run.error): LastRun => ({ date, time, state, error, attempts, dates });
  if (run.done) return view(run.error || dates.some((d) => d.error) ? "failed" : "ok");
  if (!s.enabled) return view("failed", "ถูกปิดก่อนส่งครบ");
  if (paused(s, date)) return view("failed", "ถูกพักก่อนส่งครบ");
  if (now >= windowOf(date, time).end) return view("failed", "หยุดกลางทาง หมดช่วงเวลาส่งก่อนครบ");
  return view(now < (run.retry_at ?? 0) ? "waiting" : "running");
}

const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && addDays(s, 0) === s;
/** ตรวจ body ของ PUT (null = ใช้ได้) ; เปิดได้เมื่อยืนยันว่าปิดตัวส่งของ HIS Connect แล้ว */
export function settingsError(body: unknown, now: number): string | null {
  const { enabled, send_time, paused_until, his_connect_off } = (body ?? {}) as Record<string, unknown>;
  if (typeof enabled !== "boolean") return "enabled ต้องเป็น true หรือ false";
  if (!validTime(send_time)) return "เวลาส่งต้องอยู่ในช่วง 06:00–23:50";
  const today = thaiDay(now);
  if (paused_until !== null && !(isDate(paused_until) && paused_until >= today && paused_until <= addDays(today, MAX_PAUSE_DAYS))) {
    return `วันที่พักต้องตั้งแต่วันนี้ ไม่เกิน ${MAX_PAUSE_DAYS} วันข้างหน้า`;
  }
  if (enabled && his_connect_off !== true) return "ต้องยืนยันว่าปิดการส่งเวลารอคอยของ HIS Connect แล้ว (SEND_SERVICE_TIME=false)";
  return null;
}

/* ---------- API ---------- */

export type ScheduleResponse = {
  /** null = อ่านไม่ได้ (เหตุอยู่ใน error) ; paused_until มีเฉพาะเมื่อกำลังพัก */
  schedule: Pick<Schedule, "enabled" | "send_time" | "paused_until" | "updated_by" | "updated_at"> | null;
  error: string | null;
  next: string | null;
  last: LastRun | null;
  /** วันที่ยังไม่ครบ (null = อ่านประวัติการส่งไม่ได้) */
  incomplete: string[] | null;
  /** เหตุที่จะไม่ทำงานเพราะ env (null = ครบ) */
  target_error: string | null;
  can_edit: boolean;
};
