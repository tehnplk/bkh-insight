import "server-only";
import { insightExclusive, InsightBusyError, insightQuery, type InsightTx } from "@/lib/db";
import { formatThaiDate } from "@/lib/thai-date";
import { everyMinute } from "../../_lib/timer";
import { isMissingTable } from "../../wait-board/job";
import { runSend } from "../job";
import { sendConfig, START_MS, type SendConfig } from "../send";
import { addDays, datesOf, dueRun, isOn, LOOK_BACK, MAX_ATTEMPTS, RETRY_MS, windowOf, type Run, type RunDate, type Schedule, type SentDate } from "./schedule";

// ตัวรันรอบส่งอัตโนมัติ เริ่มจาก src/instrumentation.ts ; ส่งด้วย scope rest เท่านั้น จึงทำต่อหลัง restart ได้โดยไม่ส่งซ้ำรายที่ยืนยันแล้ว

const SENDER = "ระบบส่งอัตโนมัติ";

export const SCHEDULE_SQL = `SELECT enabled, send_time, paused_until, first_enabled_on, updated_by, updated_at,
  (EXTRACT(EPOCH FROM updated_at) * 1000)::float8 AS updated_ms, last_run, complete_dates
FROM opd_wait_moph_schedule WHERE id = 1`;
// ไม่แตะ updated_at
const RUN_SQL = "UPDATE opd_wait_moph_schedule SET last_run = $1::jsonb, complete_dates = $2::jsonb WHERE id = 1";
// complete นับเฉพาะที่คนส่ง (วันที่จบแล้วเสมอ) ; รอบอัตโนมัติเว้นรายที่ส่วนกลางไม่รับ และส่งวันที่ยังไม่จบ จึงใช้ complete_dates แทน
const SENT_DATES_SQL = `SELECT visit_date,
  COALESCE((array_agg(status = 'sent' AND accepted_n = visits_n AND sent_by <> $3 ORDER BY id DESC) FILTER (WHERE scope <> 'single'))[1], false) AS complete
FROM opd_wait_moph_send WHERE visit_date BETWEEN $1 AND $2 GROUP BY visit_date`;
/** วันที่เคยส่งในช่วงที่ย้อนได้จากวัน day */
export const loadSent = (query: InsightTx, day: string) => query<SentDate>(SENT_DATES_SQL, [addDays(day, -LOOK_BACK), day, SENDER]);

export async function tick() {
  const cfg = sendConfig();
  if (cfg.error !== null) return;
  try {
    const [s] = await insightQuery<Schedule>(SCHEDULE_SQL);
    const due = s && dueRun(s, Date.now());
    if (!due) return;
    // คนละ key กับการส่ง: ถือไว้ตลอดที่ทำ ให้มีโปรเซสเดียวที่ส่งและบันทึก last_run ; โปรเซสตาย = lock หลุดเอง
    await insightExclusive("opd_wait_moph_auto", windowOf(due.date, due.time).end + 30_000 - Date.now(), (db) => work(cfg, db.query));
  } catch (e) {
    if (isMissingTable(e) || e instanceof InsightBusyError) return;
    throw e;
  }
}

const rejectedText = (n: number) => (n ? `ส่วนกลางไม่รับ ${n} visit` : null);

async function work(cfg: SendConfig, query: InsightTx) {
  const load = async () => (await query<Schedule>(SCHEDULE_SQL))[0];
  const s = await load(); // อ่านใหม่ใน lock: โปรเซสอื่นอาจเพิ่งทำเสร็จ
  const due = dueRun(s, Date.now());
  if (!due) return;
  const day = due.date;
  const { end } = windowOf(day, due.time);
  const resume = s.last_run?.date === day && s.last_run.time === due.time;
  const run: Run = resume ? { ...s.last_run!, retry_at: null } : { ...due, done: false, attempts: 0, retry_at: null, error: null, dates: [] };
  let complete = s.complete_dates.filter((d) => d >= addDays(day, -LOOK_BACK));
  const save = () => query(RUN_SQL, [JSON.stringify(run), JSON.stringify(complete)]);
  const finish = (error: string | null) => {
    Object.assign(run, { done: true, error });
    return save();
  };
  const put = (d: RunDate) => {
    run.dates = [...run.dates.filter((x) => x.date !== d.date), d];
    if (d.left === null || d.date >= day) return; // วันของรอบเองยังมี visit เพิ่มได้
    complete = complete.filter((x) => x !== d.date);
    if (d.left === 0) complete.push(d.date);
  };
  const keepGoing = async () => isOn(await load(), day);
  await save();

  for (const date of datesOf(s, day, await loadSent(query, day))) {
    for (;;) {
      const prev = run.dates.find((d) => d.date === date);
      if (prev?.done) break;
      if (!(await keepGoing())) return; // ถูกปิดหรือพักระหว่างทำ
      if (Date.now() + START_MS > end) return finish(`หมดช่วงเวลาส่งก่อนทำวันที่ ${formatThaiDate(date)} ครบ`);
      const skip = prev?.rejected ?? [];
      const r = await runSend(cfg, { date, scope: "rest", by: SENDER, until: end, skip, keepGoing });
      if (!r.sent && r.why === "busy") return; // มีคนส่งเองอยู่ ลองใหม่นาทีถัดไป ไม่นับครั้ง
      if (!r.sent && r.why === "none") {
        put({ date, visits: r.day_n, left: skip.length, rejected: skip, done: true, error: rejectedText(skip.length) });
        await save();
        break;
      }
      const known = r.sent && r.logged ? r : null; // บันทึกผลไม่ได้ = ไม่รู้ว่ายืนยันแค่ไหน อ่านประวัติใหม่ครั้งหน้า
      const stop = known ? known.outcome.stop : "error";
      const rejected = r.sent ? [...skip, ...r.outcome.rejected] : skip;
      put({
        date,
        visits: r.sent ? r.day_n : (prev?.visits ?? null),
        left: known ? known.visits_n - known.outcome.accepted_n + skip.length : (prev?.left ?? null),
        rejected,
        done: stop === null || stop === "refused", // refused = ไม่รับทั้งชุด ส่งซ้ำรอบนี้ก็ได้ผลเดิม
        error: !r.sent ? r.error : stop === "refused" || stop === "error" || stop === "auth" ? (r.outcome.message ?? "บันทึกผลลงฐานข้อมูลไม่ได้") : rejectedText(rejected.length),
      });
      if (stop === "auth") return finish("ส่วนกลางไม่ยอมรับ key ตรวจ MOPH_WAIT_API_KEY และ MOPH_WAIT_SECRET_KEY");
      if (stop === "error") {
        if (++run.attempts >= MAX_ATTEMPTS) return finish(`หยุดหลังส่งไม่สำเร็จ ${MAX_ATTEMPTS} ครั้ง`);
        run.retry_at = Date.now() + RETRY_MS;
        return save();
      }
      await save();
    }
  }
  await finish(null);
}

export const startRunner = () => everyMinute("__opdWaitMophTimer", "opd/wait-moph schedule", tick);
