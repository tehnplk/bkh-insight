import "server-only";
import { insightExecute, insightQuery } from "@/lib/db";
import { isMissingTable, outcomeError, runSend } from "../job";
import { sendUrl } from "../send";
import { dueRuns, type Schedule } from "./schedule";

// ตัวรันรอบส่งอัตโนมัติ เริ่มจาก src/instrumentation.ts ตรวจทุกนาทีในโปรเซสของแอป
// มีแถว run_key ใน opd_wait_send_log แล้ว = ไม่ส่งอีกไม่ว่าผลใด ; ล้มก่อนส่ง = ลองใหม่นาทีถัดไปในช่วง WINDOW_MIN

const SENDER = "ระบบส่งอัตโนมัติ";

export const SCHEDULE_SQL = `SELECT enabled, rounds, skip, skip_weekend, updated_by, updated_at,
  (EXTRACT(EPOCH FROM updated_at) * 1000)::float8 AS updated_ms, last_error, last_error_at
FROM opd_wait_schedule WHERE id = 1`;
// ไม่แตะ updated_at
const ERROR_SQL = `UPDATE opd_wait_schedule
SET last_error = $1::text, last_error_at = CASE WHEN $1::text IS NULL THEN NULL ELSE now() END WHERE id = 1`;

export async function tick(now = Date.now()) {
  const { url } = sendUrl();
  if (!url) return;
  let schedule: Schedule | undefined;
  try {
    [schedule] = await insightQuery<Schedule>(SCHEDULE_SQL);
  } catch (e) {
    if (isMissingTable(e)) return;
    throw e;
  }
  if (!schedule) return;
  for (const { run_key, record_date } of dueRuns(schedule, now)) {
    if ((await insightQuery("SELECT 1 FROM opd_wait_send_log WHERE run_key = $1", [run_key])).length) continue;
    const r = await runSend(url, { date: record_date, skip: schedule.skip, by: SENDER, run_key });
    if (!r.sent && r.error === null) continue; // อีกโปรเซสส่งรอบนี้ไปแล้ว
    const error = r.sent ? outcomeError(r.outcome) : r.error;
    await insightExecute(ERROR_SQL, [error && `รอบ ${run_key.slice(11)} น.: ${error}`]);
  }
}

const g = globalThis as typeof globalThis & { __opdWaitTimer?: NodeJS.Timeout };

export function startRunner() {
  if (g.__opdWaitTimer) return;
  let running = false;
  let logged = "";
  g.__opdWaitTimer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await tick();
      logged = "";
    } catch (e) {
      // ฐานล่มนานๆ ไม่ log ข้อความเดิมทุกนาที
      const text = String(e);
      if (text !== logged) console.error("opd/wait-board schedule", e);
      logged = text;
    } finally {
      running = false;
    }
  }, 60_000);
  g.__opdWaitTimer.unref();
}
