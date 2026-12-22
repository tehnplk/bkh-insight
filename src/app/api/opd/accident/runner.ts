import "server-only";
import { InsightBusyError, insightQuery } from "@/lib/db";
import { everyMinute } from "../_lib/timer";
import { isMissingTable } from "../wait-board/job";
import { dueRun, type Schedule } from "./accident";
import { runSend, SCHEDULE_SQL } from "./job";
import { tokenConfig } from "./send";

// ส่งอัตโนมัติทุกชั่วโมง เริ่มจาก src/instrumentation.ts

export async function tick() {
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

export const startRunner = () => everyMinute("__opdAccidentTimer", "opd/accident schedule", tick);
