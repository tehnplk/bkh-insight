import { hisQuery, insightExclusive, InsightBusyError } from "@/lib/db";
import { fingerprintOf, postRecords, type Outcome } from "./send";
import { DAY_SQL } from "./sql";
import { buildDay, sendRows, summarize, toRecords, type RawRow } from "./wait-board";

// แกนส่งข้อมูลหนึ่งวันให้จังหวัด ใช้ทั้งส่งเอง (route.ts) และรอบอัตโนมัติ (schedule/runner.ts)
// ผลไม่ย้อนเข้า HOSxP จึงบันทึกทุกครั้งที่ส่งใน opd_wait_send_log

/** นานกว่า timeout ของการส่ง (30 วินาที) + อ่าน HOSxP */
const JOB_MS = 90_000;
export const MIGRATION = "ยังไม่ได้รัน migration บันทึกการส่ง (202612141800_opd_wait_send_log.sql)";
export const NO_HOSPCODE = "ไม่พบรหัสหน่วยบริการ 5 หลักใน HOSxP (opdconfig)";
export const NO_ROWS = "ไม่มีข้อมูลผู้ป่วยของวันนี้ให้ส่ง";

/** ยังไม่รัน migration: ไม่มีตาราง หรือไม่มีคอลัมน์ */
export const isMissingTable = (e: unknown) => ["42P01", "42703"].includes((e as { code?: string }).code ?? "");

export async function loadDay(date: string) {
  const [[cfg], raws] = await Promise.all([
    hisQuery<{ hospitalcode: string | null }>("SELECT hospitalcode FROM opdconfig LIMIT 1"),
    hisQuery<RawRow>(DAY_SQL, [date]),
  ]);
  const hospcode = String(cfg?.hospitalcode ?? "").trim();
  const day = buildDay(raws);
  return { ...day, hospcode, records: toRecords(day.rows, hospcode, date), validHospcode: /^\d{5}$/.test(hospcode) };
}

// run_key มีเฉพาะรอบอัตโนมัติ: ส่งเองจึงใช้ได้ก่อนรัน migration ของตารางรอบ ; รอบเดิมมีแถวแล้ว = ไม่ได้ id กลับมา
const insertSql = (auto: boolean) => `INSERT INTO opd_wait_send_log (record_date, hospcode, rows_n, patients_n, payload, sent_by, sent_user_id${auto ? ", run_key" : ""})
VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7${auto ? ", $8) ON CONFLICT (run_key) DO NOTHING" : ")"} RETURNING id`;
const UPDATE_SQL = "UPDATE opd_wait_send_log SET status = $2, http_status = $3, response = $4, finished_at = now() WHERE id = $1";

export type SendJob = {
  date: string;
  /** รหัสแผนกที่ไม่ส่ง */
  skip: string[];
  by: string;
  userId?: string | null;
  /** ข้อมูลทุกแผนกที่ผู้ใช้เห็น ไม่ตรงกับ HOSxP ตอนนี้ = ไม่ส่ง */
  fingerprint?: string;
  run_key?: string;
};
export type SendResult =
  /** logged = false : ส่งแล้วแต่บันทึกผลไม่ได้ (แถวใน log ค้างเป็น pending) */
  | { sent: true; outcome: Outcome; logged: boolean }
  /** ยังไม่ได้ส่ง ; error null = รอบนี้ส่งไปแล้ว */
  | { sent: false; status: number; error: string | null };

/** เหตุที่ส่งแล้วแต่จังหวัดไม่รับหรือไม่ทราบผล ; null = จังหวัดรับแล้ว */
export function outcomeError({ status, http_status, response }: Outcome) {
  if (status === "sent") return null;
  if (status === "unknown") return `ไม่ทราบผลการส่ง (${response}) จังหวัดอาจรับข้อมูลแล้ว ตรวจกระดานก่อนส่งซ้ำ`;
  return `จังหวัดไม่รับข้อมูล (HTTP ${http_status})${http_status! >= 500 ? " ตรวจกระดานก่อนส่งซ้ำ" : ""}`;
}

/** โหลดวันจาก HOSxP → บันทึก pending → POST → บันทึกผล ทีละงานทั้งระบบ ; ไม่ throw และไม่ลองซ้ำ */
export async function runSend(url: string, job: SendJob): Promise<SendResult> {
  const refuse = (status: number, error: string | null): SendResult => ({ sent: false, status, error });
  // อยู่นอก lock: connection ของ lock หลุดหลังส่งแล้ว ยังต้องบอกผลที่จังหวัดตอบ
  const run: { sending: boolean; outcome?: Outcome } = { sending: false };
  try {
    return await insightExclusive("opd_wait_send", JOB_MS, async (db): Promise<SendResult> => {
      const day = await loadDay(job.date);
      if (!day.validHospcode) return refuse(500, NO_HOSPCODE);
      if (!day.records.length) return refuse(400, NO_ROWS);
      if (job.fingerprint && fingerprintOf(day.records) !== job.fingerprint) {
        return refuse(409, "ข้อมูลใน HOSxP เปลี่ยนจากที่แสดง ยังไม่ได้ส่ง ตรวจตัวเลขใหม่แล้วยืนยันอีกครั้ง");
      }
      const rows = sendRows(day.rows, job.skip);
      if (!rows.length) return refuse(400, "ไม่มีแผนกที่จะส่ง ทุกแผนกที่มีผู้ป่วยถูกเลือกเป็นไม่ส่ง");
      const records = toRecords(rows, day.hospcode, job.date);
      // บันทึกก่อนส่ง: process ตายระหว่างส่งก็ยังเหลือแถว pending
      const [log] = await db.query<{ id: string }>(insertSql(!!job.run_key), [
        job.date, day.hospcode, records.length, summarize(rows).total.patients, JSON.stringify(records), job.by, job.userId ?? null,
        ...(job.run_key ? [job.run_key] : []),
      ]);
      if (!log) return refuse(409, null);
      run.sending = true;
      run.outcome = await postRecords(url, records);
      await db.query(UPDATE_SQL, [log.id, run.outcome.status, run.outcome.http_status, run.outcome.response]);
      return { sent: true, outcome: run.outcome, logged: true };
    });
  } catch (e) {
    if (e instanceof InsightBusyError) return refuse(409, "มีการส่งข้อมูลทำอยู่ รอให้เสร็จแล้วดูประวัติการส่งก่อนลองใหม่");
    console.error("opd/wait-board send", e);
    if (run.sending) return { sent: true, outcome: run.outcome ?? { status: "unknown", http_status: null, response: "การเชื่อมต่อฐานข้อมูลหลุด" }, logged: false };
    if (isMissingTable(e)) return refuse(503, MIGRATION);
    return refuse(500, `ยังไม่ได้ส่ง: ${(e as Error).message}`);
  }
}
