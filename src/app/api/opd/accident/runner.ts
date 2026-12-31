import "server-only";
import { InsightBusyError, insightQuery } from "@/lib/db";
import { everyMinute } from "../_lib/timer";
import { isMissingTable } from "../wait-board/job";
import { dueRun, type Schedule } from "./accident";
import { runSend, SCHEDULE_SQL } from "./job";
import { tokenConfig } from "./send";
import { tickAlert, tickTelegram } from "./telegram/job";

// ส่งให้ สสจ. ทุกชั่วโมง แจ้งเตือนและสรุปเข้า Telegram เริ่มจาก src/instrumentation.ts

async function tickSend() {
  const { token } = tokenConfig();
  if (!token) return;
  try {
    const [s] = await insightQuery<Schedule>(SCHEDULE_SQL);
    if (s && dueRun(s, Date.now())) await runSend(token, null);
  } catch (e) {
    if (isMissingTable(e) || e instanceof InsightBusyError) return;
    throw e;
  }
}

/** สสจ. ก่อน เพราะข้อความ Telegram บอกผลของรอบที่เพิ่งจบ ; งานหนึ่งล้มอีกงานยังทำ */
export async function tick() {
  const errors: unknown[] = [];
  for (const job of [tickSend, tickAlert, tickTelegram]) await job().catch((e) => errors.push(e));
  if (errors.length) throw errors.length > 1 ? new AggregateError(errors, errors.join(" ; ")) : errors[0];
}

export const startRunner = () => everyMinute("__opdAccidentTimer", "opd/accident schedule", tick);
