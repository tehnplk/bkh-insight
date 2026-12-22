import { hisQuery, insightExclusive, type InsightTx } from "@/lib/db";
import { NO_HOSPCODE, validHospcode } from "../wait-moph/job";
import { CASES_SQL, dueRun, MAX_DAYS, missingOf, tooLong, type Case, type Range, type Schedule, type SendReply, type SendRow } from "./accident";
import { postCase, postSync, TIMEOUT_MS } from "./send";

// หนึ่งรอบส่ง (ส่งเองและอัตโนมัติใช้ lock เดียวกัน) ; บันทึกแค่ VN วันรับบริการ และผล

const JOB_MS = 600_000; // RUNS_SQL ใน schedule/route.ts ถือว่ารอบที่เกิน 11 นาทีหยุดไปแล้ว
export const MIGRATION = "ยังไม่ได้รัน migration 202612221900_opd_accident.sql";
export const REFUSED = "สสจ. ไม่รับ token (HTTP 401) ตรวจ PLK_ACCIDENT_TOKEN กับ สสจ.พิษณุโลก แล้วเปิดใหม่";
export const TOO_LONG = `ช่วงที่ส่งยาวเกิน ${MAX_DAYS} วันนับจากวันเริ่ม ตั้งวันเริ่มหรือวันสิ้นสุดใหม่แล้วเปิดอีกครั้ง`;
const SENDER = "ระบบส่งอัตโนมัติ";
const HOSP_SQL = "SELECT hospitalcode AS hoscode, hospitalname AS hosname FROM opdconfig LIMIT 1";

export const SCHEDULE_SQL = `SELECT s.enabled, s.start_date, s.end_date, s.off_reason, s.updated_by, s.updated_at,
  l.started_at AS last_at, (EXTRACT(EPOCH FROM l.started_at) * 1000)::float8 AS last_ms
FROM opd_accident_schedule s
LEFT JOIN LATERAL (SELECT started_at FROM opd_accident_send WHERE auto ORDER BY id DESC LIMIT 1) l ON true
WHERE s.id = 1`;
const OFF_SQL = "UPDATE opd_accident_schedule SET enabled = false, off_reason = $1, updated_at = now() WHERE id = 1 AND enabled";
const INSERT_SQL = "INSERT INTO opd_accident_send (auto, start_date, end_date, sent_by, sent_user_id) VALUES ($1, $2, $3, $4, $5) RETURNING id";
const TOTAL_SQL = "UPDATE opd_accident_send SET total_n = $2 WHERE id = $1";
const ROW_SQL = `INSERT INTO opd_accident_send_row (send_id, vn, visit_date, result, http_status, message) VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (send_id, vn) DO UPDATE SET result = EXCLUDED.result, http_status = EXCLUDED.http_status, message = EXCLUDED.message`;
const FINISH_SQL = "UPDATE opd_accident_send SET status = $2, message = $3, sync_ok = $4, finished_at = now() WHERE id = $1";

export const loadCases = (r: Range) => hisQuery<Case>(CASES_SQL, [r.start, r.end]);

/** null = รอบอัตโนมัติ (อ่านช่วงและเวลาจากการตั้งค่าใหม่ใน lock) */
export type SendInput = { range: Range; by: string; userId?: string } | null;

/** คืน null = ไม่มีรอบอัตโนมัติที่ต้องส่ง ; มีรอบอื่นทำอยู่ = InsightBusyError */
export const runSend = (token: string, input: SendInput) => insightExclusive("opd_accident_send", JOB_MS, ({ query }) => work(query, token, input));

async function work(query: InsightTx, token: string, input: SendInput): Promise<SendReply | null> {
  const until = Date.now() + JOB_MS;
  const schedule = async () => (await query<Schedule>(SCHEDULE_SQL))[0];
  const range = input ? input.range : dueRun(await schedule(), Date.now());
  if (!range) return null;
  if (!input && tooLong(range)) {
    await query(OFF_SQL, [TOO_LONG]);
    return null;
  }
  // บันทึกก่อนอ่าน HOSxP: HOSxP ล่มแล้วรอบอัตโนมัติจะลองใหม่ชั่วโมงถัดไป ไม่ใช่ทุกนาที
  const [{ id }] = await query<{ id: string }>(INSERT_SQL, [!input, range.start, range.end, input?.by ?? SENDER, input?.userId ?? null]);
  const sum = { total_n: null as number | null, sent_n: 0, failed_n: 0, skipped_n: 0 };
  const finish = async (status: SendReply["status"], message: string | null, sync: boolean | null = null): Promise<SendReply> => {
    await query(FINISH_SQL, [id, status, message, sync]);
    return { status, message, ...sum };
  };
  const save = (c: Case, result: SendRow["result"], http: number | null, message: string | null) => {
    sum[`${result}_n`]++;
    return query(ROW_SQL, [id, c.vn, c.visit_date, result, http, message]);
  };

  let cases: Case[];
  let hosp: { hoscode: string | null; hosname: string | null } | undefined;
  try {
    [cases, [hosp]] = await Promise.all([loadCases(range), hisQuery<NonNullable<typeof hosp>>(HOSP_SQL)]);
  } catch (e) {
    console.error("opd/accident his", e);
    return finish("error", "อ่านข้อมูลจาก HOSxP ไม่สำเร็จ ยังไม่ได้ส่ง");
  }
  const hoscode = hosp?.hoscode ?? "";
  if (!validHospcode(hoscode)) return finish("error", NO_HOSPCODE);
  sum.total_n = cases.length;
  await query(TOTAL_SQL, [id, cases.length]);

  for (const c of cases) {
    // เหลือเวลาพอรอคำตอบของรายนี้และ sync-log
    if (Date.now() + 2 * TIMEOUT_MS + 5_000 > until) return finish("stopped", `หมดเวลาของรอบ (${JOB_MS / 60_000} นาที) ก่อนส่งครบ`);
    if (!input && !(await schedule()).enabled) return finish("stopped", "มีผู้ปิดการส่งอัตโนมัติระหว่างรอบ");
    const missing = missingOf(c);
    if (missing.length) {
      await save(c, "skipped", null, `ไม่มี${missing.join(", ")}`);
      continue;
    }
    const r = await postCase(token, c);
    if (r.http === 401) {
      await query(OFF_SQL, [REFUSED]);
      await save(c, "failed", 401, r.message);
      return finish("stopped", REFUSED);
    }
    await save(c, r.ok ? "sent" : "failed", r.http, r.message);
  }

  const sync = await postSync({ hoscode, hosname: hosp?.hosname ?? null }, sum.sent_n);
  return finish("done", sync.ok ? null : `แจ้งจำนวนให้ สสจ. ไม่สำเร็จ: ${[sync.http && `HTTP ${sync.http}`, sync.message].filter(Boolean).join(" ")}`, sync.ok);
}
