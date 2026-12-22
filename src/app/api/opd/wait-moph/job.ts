import { hisQuery, insightExclusive, InsightBusyError } from "@/lib/db";
import { isMissingTable } from "../wait-board/job";
import { DIAG_SQL, STAGE_SQL, VISIT_SQL, buildPayload, type DiagRow, type StageRow, type VisitRow } from "./moph";
import { chunkVisits, fingerprintOf, sendChunks, type Outcome, type Progress, type SendConfig } from "./send";

// โหลด payload ของวัน (ใช้ทั้งดูและส่ง) และส่งเข้าส่วนกลางทีละงาน ; ผลไม่ย้อนเข้า HOSxP จึงบันทึกทุกครั้งใน opd_wait_moph_send

/** พออ่าน HOSxP + login + ราว 8 ชุด (1,600 visit) ที่รอเต็มเวลา ; เกินแล้วบันทึกไม่ได้ จึงไม่ส่งชุดถัดไป */
const JOB_MS = 600_000;
export const MIGRATION = "ยังไม่ได้รัน migration บันทึกการส่ง (202612221000_opd_wait_moph_send.sql, 202612221100_opd_wait_moph_payload.sql)";
export const NO_HOSPCODE = "ไม่พบรหัสหน่วยบริการ 5 หลักใน HOSxP (opdconfig)";
export const NO_ROWS = "ไม่มีผู้ป่วยนอกของวันนี้ให้ส่ง";
export const validHospcode = (s: string) => /^\d{5}$/.test(s);

export async function loadPayload(date: string) {
  const [visits, stages, diags] = await Promise.all([
    hisQuery<VisitRow>(VISIT_SQL, [date]),
    hisQuery<StageRow>(STAGE_SQL, [date]),
    hisQuery<DiagRow>(DIAG_SQL, [date]),
  ]);
  return { data: buildPayload(visits, stages, diags), diagnoses: diags.length };
}

const LAST_SQL = "SELECT id FROM opd_wait_moph_send WHERE visit_date = $1 ORDER BY id DESC LIMIT 1";
const INSERT_SQL = `INSERT INTO opd_wait_moph_send (visit_date, scope, vn, visits_n, chunks_n, sent_by, sent_user_id, payload)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`;
const PROGRESS_SQL = "UPDATE opd_wait_moph_send SET chunks_done = $2, accepted_n = $3, rejected_n = $4 WHERE id = $1";
const FAILED_SQL = `INSERT INTO opd_wait_moph_send_row (send_id, vn, status, message)
SELECT $1::bigint, * FROM unnest($2::text[], $3::text[], $4::text[]) ON CONFLICT DO NOTHING`;
const FINISH_SQL = "UPDATE opd_wait_moph_send SET status = $2, http_status = $3, message = $4, finished_at = now() WHERE id = $1";

export type SendJob = {
  date: string;
  /** ส่งเฉพาะ visit นี้ ; ไม่มี = ทั้งวัน */
  vn?: string;
  /** ของชุดที่จะส่ง ตามที่ผู้ใช้เห็น */
  fingerprint: string;
  /** id การส่งล่าสุดของวันที่ผู้ใช้เห็น (null = ยังไม่เคยส่ง) */
  seen: string | null;
  by: string;
  userId?: string | null;
};
export type SendResult =
  /** logged = false : ส่งแล้วแต่บันทึกผลไม่ได้ (แถวใน log ค้างเป็น pending) */
  | { sent: true; outcome: Outcome; visits_n: number; logged: boolean }
  | { sent: false; status: number; error: string };

/** โหลดใหม่จาก HOSxP → เทียบกับที่เห็น → บันทึก pending → ส่ง → บันทึกผล ; ไม่ throw และไม่ลองซ้ำ */
export async function runSend(cfg: SendConfig, job: SendJob): Promise<SendResult> {
  const refuse = (status: number, error: string): SendResult => ({ sent: false, status, error });
  // อยู่นอก lock: connection ของ lock หลุดหลังเริ่มส่ง ยังต้องบอกเท่าที่รู้
  const run: { visits_n: number; sum: Progress; outcome?: Outcome } = { visits_n: 0, sum: { chunks_done: 0, accepted_n: 0, rejected_n: 0 } };
  try {
    return await insightExclusive("opd_wait_moph_send", JOB_MS, async (db): Promise<SendResult> => {
      const { data } = await loadPayload(job.date);
      if (!data.length) return refuse(400, NO_ROWS);
      const { hospcode } = data[0];
      if (!validHospcode(hospcode)) return refuse(500, NO_HOSPCODE);
      const visits = job.vn ? data.filter((v) => v.vn === job.vn) : data;
      if (!visits.length) return refuse(400, `ไม่พบ VN ${job.vn} ในวันรับบริการที่เลือก`);
      if (fingerprintOf(visits) !== job.fingerprint) return refuse(409, "ข้อมูลใน HOSxP เปลี่ยนจากที่แสดง ยังไม่ได้ส่ง ตรวจข้อมูลใหม่แล้วยืนยันอีกครั้ง");
      const [last] = await db.query<{ id: string }>(LAST_SQL, [job.date]);
      if ((last?.id ?? null) !== job.seen) return refuse(409, "มีการส่งข้อมูลของวันนี้หลังจากที่เปิดหน้า ยังไม่ได้ส่ง ตรวจประวัติแล้วยืนยันอีกครั้ง");
      const chunks = chunkVisits(visits);
      // บันทึกก่อนส่ง: process ตายระหว่างส่งก็ยังเหลือแถว pending
      const [log] = await db.query<{ id: string }>(INSERT_SQL, [
        job.date, job.vn ? "single" : "all", job.vn ?? null, visits.length, chunks.length, job.by, job.userId ?? null, JSON.stringify(visits),
      ]);
      run.visits_n = visits.length;
      run.outcome = await sendChunks(cfg, hospcode, chunks, async (sum, failed) => {
        run.sum = sum;
        await db.query(PROGRESS_SQL, [log.id, sum.chunks_done, sum.accepted_n, sum.rejected_n]);
        if (failed.length) await db.query(FAILED_SQL, [log.id, failed.map((f) => f.vn), failed.map((f) => f.status), failed.map((f) => f.message)]);
      });
      await db.query(FINISH_SQL, [log.id, run.outcome.status, run.outcome.http_status, run.outcome.message]);
      return { sent: true, outcome: run.outcome, visits_n: run.visits_n, logged: true };
    });
  } catch (e) {
    if (e instanceof InsightBusyError) return refuse(409, "มีการส่งข้อมูลทำอยู่ รอให้เสร็จแล้วดูประวัติการส่งก่อนลองใหม่");
    console.error("opd/wait-moph send", e);
    if (run.visits_n) {
      const outcome = run.outcome ?? { ...run.sum, status: "unknown" as const, http_status: null, message: "บันทึกผลลงฐานข้อมูลไม่ได้ระหว่างส่ง จึงหยุดส่งชุดถัดไป" };
      return { sent: true, outcome, visits_n: run.visits_n, logged: false };
    }
    if (isMissingTable(e)) return refuse(503, MIGRATION);
    return refuse(500, `ยังไม่ได้ส่ง: ${(e as Error).message}`);
  }
}
