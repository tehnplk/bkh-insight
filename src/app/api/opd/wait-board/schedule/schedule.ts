// รอบส่งอัตโนมัติของ /opd/wait-board (pure, หน้า import ได้) ; เวลาทุกค่าเป็นเวลาไทย คิดจาก epoch จึงไม่ขึ้นกับ TZ ของเครื่อง

export type Target = "yesterday" | "today";
export const TARGET_LABEL: Record<Target, string> = { yesterday: "เมื่อวาน (ทั้งวัน)", today: "วันนี้ (ถึงเวลาที่ส่ง)" };
/** time = "HH:MM" */
export type Round = { time: string; target: Target };
export type Settings = { enabled: boolean; rounds: Round[]; skip: string[]; skip_weekend: boolean };
export type Schedule = Settings & {
  updated_by: string | null;
  updated_at: string;
  /** updated_at เป็น epoch ms */
  updated_ms: number;
  last_error: string | null;
  last_error_at: string | null;
};
/** run_key = "YYYY-MM-DD HH:MM" ของรอบ, record_date = วันของข้อมูลที่ส่ง */
export type Run = { run_key: string; record_date: string; target: Target };

export const MAX_ROUNDS = 12;
/** ถึงรอบแล้วยังส่งได้ภายในกี่นาที (ลองใหม่ หรือ server เพิ่งกลับมา) เกินนี้ = ข้ามรอบ */
export const WINDOW_MIN = 60;
// server สำรองฐาน 00:30, ดึงยอดลูกหนี้ 01:00 และทดสอบกู้คืน 02:00 (deploy/*.timer)
const BLOCKED = ["00:15", "02:30"] as const;

const MIN = 60_000;
const DAY = 1440 * MIN;
const startMs = (day: string, time: string) => Date.parse(`${day}T${time}:00+07:00`);
const thaiDay = (ms: number) => new Date(ms + 420 * MIN).toISOString().slice(0, 10);
const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

/** ทุกรอบของวันไทยที่ห่างจาก now ตั้งแต่ from ถึง to วัน เรียงตามเวลา */
function runsBetween(s: Pick<Settings, "rounds" | "skip_weekend">, now: number, from: number, to: number) {
  const runs: (Run & { at: number })[] = [];
  for (let i = from; i <= to; i++) {
    const day = thaiDay(now + i * DAY);
    for (const { time, target } of s.rounds) {
      const record_date = target === "today" ? day : thaiDay(now + (i - 1) * DAY);
      if (!s.skip_weekend || !isWeekend(record_date)) runs.push({ run_key: `${day} ${time}`, record_date, target, at: startMs(day, time) });
    }
  }
  return runs.sort((a, b) => a.at - b.at);
}
const toRun = ({ run_key, record_date, target }: Run): Run => ({ run_key, record_date, target });

/** รอบที่ต้องส่งตอนนี้ (รวมรอบก่อนเที่ยงคืนของเมื่อวาน) ; รอบที่ถึงเวลาก่อนบันทึกตั้งค่าไม่นับ */
export function dueRuns(s: Pick<Schedule, "enabled" | "rounds" | "skip_weekend" | "updated_ms">, now: number): Run[] {
  if (!s.enabled) return [];
  return runsBetween(s, now, -1, 0)
    .filter((r) => r.at <= now && now <= r.at + WINDOW_MIN * MIN && r.at >= s.updated_ms)
    .map(toRun);
}
/** รอบถัดไป ; ข้ามเสาร์-อาทิตย์ห่างได้ไม่เกิน 3 วัน */
export function nextRun(s: Pick<Settings, "enabled" | "rounds" | "skip_weekend">, now: number): Run | null {
  const run = s.enabled && runsBetween(s, now, 0, 3).find((r) => r.at > now);
  return run ? toRun(run) : null;
}

/** มีแต่รอบของวันนี้ ข้อมูลบนกระดานจะค้างที่เวลาของรอบสุดท้าย ไม่ครบวัน */
export const neverFullDay = (rounds: Round[]) => rounds.some((r) => r.target === "today") && !rounds.some((r) => r.target === "yesterday");

/** เหตุที่รอบใช้ไม่ได้ (null = ใช้ได้) */
export function roundsError(rounds: Round[], enabled: boolean): string | null {
  if (rounds.length > MAX_ROUNDS) return `ตั้งได้ไม่เกิน ${MAX_ROUNDS} รอบ`;
  if (enabled && !rounds.length) return "เปิดส่งอัตโนมัติต้องมีอย่างน้อย 1 รอบ";
  for (const [i, { time }] of rounds.entries()) {
    if (time >= BLOCKED[0] && time <= BLOCKED[1]) return `รอบ ${time} น. ใช้ไม่ได้ ช่วง ${BLOCKED[0]}–${BLOCKED[1]} น. เป็นเวลางานของ server (สำรองฐานข้อมูล, ดึงยอดลูกหนี้)`;
    if (rounds.findIndex((r) => r.time === time) !== i) return `มีรอบ ${time} น. ซ้ำกัน`;
  }
  return null;
}

/** ตรวจ body ของ PUT ยกเว้น skip (ใช้ parseSkip) ; รอบเรียงตามเวลา */
export function parseSettings(body: unknown): { value: Omit<Settings, "skip">; error: null } | { value: null; error: string } {
  const bad = (error: string) => ({ value: null, error });
  const { enabled, rounds, skip_weekend } = (body ?? {}) as Record<string, unknown>;
  if (typeof enabled !== "boolean" || typeof skip_weekend !== "boolean") return bad("enabled และ skip_weekend ต้องเป็น true หรือ false");
  if (!Array.isArray(rounds)) return bad("rounds ต้องเป็นรายการรอบ");
  const clean: Round[] = [];
  for (const r of rounds) {
    if (typeof r?.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)) return bad("เวลาของรอบต้องเป็น HH:MM");
    if (r.target !== "yesterday" && r.target !== "today") return bad("ข้อมูลของรอบต้องเป็น yesterday หรือ today");
    clean.push({ time: r.time, target: r.target });
  }
  const error = roundsError(clean, enabled);
  if (error) return bad(error);
  return { value: { enabled, rounds: clean.sort((a, b) => a.time.localeCompare(b.time)), skip_weekend }, error: null };
}

/* ---------- API ---------- */

export type ScheduleResponse = {
  /** null = อ่านไม่ได้ (เหตุอยู่ใน error) */
  schedule: Schedule | null;
  error: string | null;
  next: Run | null;
  /** เหตุที่รอบจะไม่ทำงานเพราะปลายทาง (null = ตั้งแล้ว) */
  target_error: string | null;
  can_edit: boolean;
  /** รายชื่อแผนกจาก HOSxP ; null = อ่านไม่ได้ */
  departments: { code: string; name: string }[] | null;
};
