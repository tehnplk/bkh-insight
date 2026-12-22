import { hisQuery, insightExclusive, InsightBusyError, type InsightTx } from "@/lib/db";
import { isMissingTable } from "../wait-board/job";
import { DIAG_SQL, STAGE_SQL, VISIT_SQL, buildPayload, type DiagRow, type MophVisit, type SendScope, type SendStatus, type StageRow, type VisitRow } from "./moph";
import { chunkVisits, fingerprintOf, sendChunks, type Outcome, type Progress, type SendConfig } from "./send";

// โหลด payload ของวัน (ใช้ทั้งดูและส่ง) และส่งเข้าส่วนกลางทีละงาน ; ผลไม่ย้อนเข้า HOSxP จึงบันทึกทุกครั้งใน opd_wait_moph_send

/** proxy รอได้นานกว่านี้เล็กน้อย ; sendChunks หยุดก่อนครบเวลา เพราะเกินแล้วบันทึกไม่ได้ ส่วนที่เหลือส่งต่อด้วย scope rest */
const JOB_MS = 600_000;
export const MIGRATION = "ยังไม่ได้รัน migration บันทึกการส่ง (202612221000_opd_wait_moph_send.sql, 202612221100_opd_wait_moph_payload.sql)";
const REST_MIGRATION = "ยังไม่ได้ส่ง: ยังไม่ได้รัน migration 202612221500_opd_wait_moph_rest.sql จึงส่งเฉพาะที่เหลือไม่ได้ (ส่งทั้งวันหรือ 1 visit ได้)";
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

/** ทุกครั้งที่ส่งของวัน (เฉพาะที่เก็บข้อมูลที่ส่ง) ตามลำดับ ; fps = fingerprintOf([visit]) ของข้อมูลที่ส่ง */
const SENT_SQL = `SELECT l.status, l.accepted_n, ARRAY(SELECT r.vn FROM opd_wait_moph_send_row r WHERE r.send_id = l.id) AS failed, p.vns, p.fps
FROM opd_wait_moph_send l
CROSS JOIN LATERAL (
  SELECT array_agg(e.v ->> 'vn' ORDER BY e.i) AS vns, array_agg(encode(sha256(convert_to('[' || e.v::text || ']', 'UTF8')), 'hex') ORDER BY e.i) AS fps
  FROM json_array_elements(l.payload) WITH ORDINALITY AS e (v, i)
) p
WHERE l.visit_date = $1 AND l.payload IS NOT NULL ORDER BY l.id`;
type SentLog = { status: SendStatus; accepted_n: number; failed: string[]; vns: string[]; fps: string[] };

/**
 * VN → fingerprint ของข้อมูลล่าสุดที่ส่วนกลางยืนยันว่ารับ ; ครั้งหลังชนะครั้งก่อน
 * ส่งตามลำดับ payload และหยุดที่ชุดแรกที่ไม่ครบ: ทุก VN ของชุดที่มีผลอยู่ใน accepted_n หรือ failed ชุดที่ไม่มีแถวผลเลยไม่นับทั้งคู่
 * จึงรู้ผลเฉพาะ accepted_n + failed รายแรก ; ถัดจากนั้น unknown อาจส่งถึงแล้ว = ไม่ยืนยัน ส่วนสถานะอื่นส่วนกลางไม่ได้รับ = คงผลครั้งก่อน
 * pending: failed อาจบันทึกไม่ครบ = ไม่ยืนยันทั้งครั้ง
 */
export function confirmedOf(logs: SentLog[]) {
  const out = new Map<string, string>();
  for (const l of logs) {
    const failed = new Set(l.failed);
    const known = l.status === "pending" ? 0 : l.accepted_n + failed.size;
    const unsure = l.status === "pending" || l.status === "unknown";
    for (const [i, vn] of l.vns.entries()) {
      if (i < known && !failed.has(vn)) out.set(vn, l.fps[i]);
      else if (i < known || unsure) out.delete(vn);
    }
  }
  return out;
}
export const loadConfirmed = async (query: InsightTx, date: string) => confirmedOf(await query<SentLog>(SENT_SQL, [date]));
export const restOf = (visits: MophVisit[], confirmed: Map<string, string>) => visits.filter((v) => confirmed.get(v.vn) !== fingerprintOf([v]));

const LAST_SQL = "SELECT id FROM opd_wait_moph_send WHERE visit_date = $1 ORDER BY id DESC LIMIT 1";
const INSERT_SQL = `INSERT INTO opd_wait_moph_send (visit_date, scope, vn, visits_n, chunks_n, sent_by, sent_user_id, payload)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`;
const PROGRESS_SQL = "UPDATE opd_wait_moph_send SET chunks_done = $2, accepted_n = $3, rejected_n = $4 WHERE id = $1";
const FAILED_SQL = `INSERT INTO opd_wait_moph_send_row (send_id, vn, status, message)
SELECT $1::bigint, * FROM unnest($2::text[], $3::text[], $4::text[]) ON CONFLICT DO NOTHING`;
const FINISH_SQL = "UPDATE opd_wait_moph_send SET status = $2, http_status = $3, message = $4, finished_at = now() WHERE id = $1";

export type SendJob = {
  date: string;
  scope: SendScope;
  /** เฉพาะ scope single */
  vn?: string;
  /** ของชุดที่จะส่ง ตามที่ผู้ใช้เห็น (ไม่มี = รอบอัตโนมัติ ไม่เทียบ) */
  fingerprint?: string;
  /** id การส่งล่าสุดของวันที่ผู้ใช้เห็น (null = ยังไม่เคยส่ง, ไม่มี = รอบอัตโนมัติ ไม่เทียบ) */
  seen?: string | null;
  /** ต้องจบก่อนเวลานี้ (epoch ms) นอกจากเวลาต่องาน */
  until?: number;
  /** VN ที่ไม่ส่งในครั้งนี้ (ส่วนกลางเพิ่งไม่รับ) */
  skip?: string[];
  /** ถามก่อนส่งทุกชุด false = หยุด */
  keepGoing?: () => Promise<boolean>;
  by: string;
  userId?: string | null;
};
export type SendResult =
  /** logged = false : ส่งแล้วแต่บันทึกผลไม่ได้ (แถวใน log ค้างเป็น pending) */
  | { sent: true; outcome: Outcome; visits_n: number; day_n: number; logged: boolean }
  | { sent: false; status: number; error: string; why?: "busy" }
  /** ไม่มี visit ที่ต้องส่ง ; day_n = visit ทั้งวัน */
  | { sent: false; status: number; error: string; why: "none"; day_n: number };

/** โหลดใหม่จาก HOSxP → เทียบกับที่เห็น → บันทึก pending → ส่ง → บันทึกผล ; ไม่ throw และไม่ลองซ้ำ */
export async function runSend(cfg: SendConfig, job: SendJob): Promise<SendResult> {
  const refuse = (status: number, error: string): SendResult => ({ sent: false, status, error });
  // อยู่นอก lock: connection ของ lock หลุดหลังเริ่มส่ง ยังต้องบอกเท่าที่รู้
  const run: { visits_n: number; day_n: number; sum: Progress; outcome?: Outcome } = { visits_n: 0, day_n: 0, sum: { chunks_done: 0, accepted_n: 0, rejected_n: 0 } };
  const none = (status: number, error: string, day_n: number): SendResult => ({ sent: false, status, error, why: "none", day_n });
  const deadline = Math.min(Date.now() + JOB_MS, job.until ?? Infinity);
  try {
    return await insightExclusive("opd_wait_moph_send", deadline - Date.now(), async (db): Promise<SendResult> => {
      const { data } = await loadPayload(job.date);
      if (!data.length) return none(400, NO_ROWS, 0);
      const { hospcode } = data[0];
      if (!validHospcode(hospcode)) return refuse(500, NO_HOSPCODE);
      const [last] = await db.query<{ id: string }>(LAST_SQL, [job.date]);
      if (job.seen !== undefined && (last?.id ?? null) !== job.seen) return refuse(409, "มีการส่งข้อมูลของวันนี้หลังจากที่เปิดหน้า ยังไม่ได้ส่ง ตรวจประวัติแล้วยืนยันอีกครั้ง");
      const visits = job.scope === "rest" ? restOf(data, await loadConfirmed(db.query, job.date)).filter((v) => !job.skip?.includes(v.vn)) : job.scope === "single" ? data.filter((v) => v.vn === job.vn) : data;
      if (!visits.length) return job.scope === "rest" ? none(409, "ทุก visit ของวันนี้ส่วนกลางยืนยันรับแล้วด้วยข้อมูลปัจจุบัน ไม่มีที่ต้องส่ง", data.length) : refuse(400, `ไม่พบ VN ${job.vn} ในวันรับบริการที่เลือก`);
      if (job.fingerprint !== undefined && fingerprintOf(visits) !== job.fingerprint) return refuse(409, "ข้อมูลใน HOSxP หรือผลการส่งเปลี่ยนจากที่แสดง ยังไม่ได้ส่ง ตรวจข้อมูลใหม่แล้วยืนยันอีกครั้ง");
      const chunks = chunkVisits(visits);
      // บันทึกก่อนส่ง: process ตายระหว่างส่งก็ยังเหลือแถว pending
      const [log] = await db.query<{ id: string }>(INSERT_SQL, [
        job.date, job.scope, job.vn ?? null, visits.length, chunks.length, job.by, job.userId ?? null, JSON.stringify(visits),
      ]);
      run.visits_n = visits.length;
      run.day_n = data.length;
      run.outcome = await sendChunks(cfg, hospcode, chunks, deadline, async (sum, failed) => {
        run.sum = sum;
        await db.query(PROGRESS_SQL, [log.id, sum.chunks_done, sum.accepted_n, sum.rejected_n]);
        if (failed.length) await db.query(FAILED_SQL, [log.id, failed.map((f) => f.vn), failed.map((f) => f.status), failed.map((f) => f.message)]);
      }, job.keepGoing);
      await db.query(FINISH_SQL, [log.id, run.outcome.status, run.outcome.http_status, run.outcome.message]);
      return { sent: true, outcome: run.outcome, visits_n: run.visits_n, day_n: run.day_n, logged: true };
    });
  } catch (e) {
    if (e instanceof InsightBusyError) return { sent: false, status: 409, error: "มีการส่งข้อมูลทำอยู่ รอให้เสร็จแล้วดูประวัติการส่งก่อนลองใหม่", why: "busy" };
    console.error("opd/wait-moph send", e);
    if (run.visits_n) {
      const outcome = run.outcome ?? { ...run.sum, status: "unknown" as const, http_status: null, message: "บันทึกผลลงฐานข้อมูลไม่ได้ระหว่างส่ง จึงหยุดส่งชุดถัดไป", stop: "error" as const, rejected: [] };
      return { sent: true, outcome, visits_n: run.visits_n, day_n: run.day_n, logged: false };
    }
    if (isMissingTable(e)) return refuse(503, MIGRATION);
    if (job.scope === "rest" && (e as { code?: string }).code === "23514") return refuse(503, REST_MIGRATION); // CHECK ของ scope ยังเป็นแบบเดิม
    return refuse(500, `ยังไม่ได้ส่ง: ${(e as Error).message}`);
  }
}
