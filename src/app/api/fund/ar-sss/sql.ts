// SQL ของ /api/fund/ar-sss (ค่าทุกตัวเป็น bind parameter) ; insight ใช้ $n, his ใช้ ?

/**
 * insight: หนี้ประกันสังคมเครือข่ายที่ยังค้างของเดือน ($1 บัญชี .301/.302, $2 วันแรกของเดือน, $3 วันแรกของเดือนถัดไป)
 * ref_date = วันรับบริการ (OP) / วันจำหน่าย (IP) ; charge = ค่ารักษาเต็มของ source หนี้ (ไม่รวม diff เพดาน/สัดส่วน)
 * balance = คงเหลือทุก source ที่ตัดหนี้ (เหมือน DEBTS_SQL ของ fwf-card) ; settled = เคยรับเงิน/ปิดส่วนต่างด้วย source อื่นแล้ว (REF_AGG ของ ar-sync)
 */
export const SSS_DEBTS_SQL = `SELECT s.patient_type, s.ref, s.vn, s.an, s.ref_date::text AS ref_date, s.account_code, b.charge, b.balance, b.settled
FROM ar_ledger s
CROSS JOIN LATERAL (SELECT
  COALESCE(SUM(x.amount) FILTER (WHERE x.source = s.source AND x.kind <> 'diff'), 0) AS charge,
  SUM(x.amount) FILTER (WHERE x.source IN (s.source, 'stm', 'manual', 'fwf', 'capitation', 'arrears')) AS balance,
  COALESCE(bool_or(x.source <> s.source AND x.kind IN ('settle', 'diff')), false) AS settled
  FROM ar_ledger x WHERE x.patient_type = s.patient_type AND x.ref = s.ref) b
WHERE s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt') AND s.account_code = ANY($1::text[])
  AND s.ref_date >= $2::date AND s.ref_date < $3::date AND b.balance > 0
ORDER BY s.patient_type DESC, s.ref_date, s.ref`;

/** insight: บัญชีส่วนต่างของ .301/.302 ($1) ; diff ที่ไม่มีบัญชี = ยืนยันไม่ได้ */
export const SSS_ACCOUNTS_SQL = "SELECT code, diff_under_code, diff_over_code FROM ar_account WHERE code = ANY($1::text[]) ORDER BY code";

/** his: AdjRW และ HN ของ AN ($n = an ทีละไม่เกิน 500) */
export const SSS_ADJRW_SQL = (n: number) => `SELECT i.an, i.hn, i.adjrw FROM ipt i WHERE i.an IN (${Array(n).fill("?").join(", ")})`;

/**
 * insight: เลขที่ใบเสร็จนี้ใช้แล้วหรือยัง ($1) ทั้งชุดตัดหนี้ประกันสังคม และรับเงินที่บันทึกเอง (source manual ที่ note ลงท้าย "ใบเสร็จ <เลขที่>")
 * เพราะสมุดเงินรับ GL รวมแถว manual เป็นใบละ (วันที่, เลขที่ใบเสร็จ) ใบเสร็จซ้ำจะปนกัน
 */
export const SSS_RECEIPT_USED_SQL = `SELECT EXISTS (SELECT 1 FROM ar_sss_batch WHERE receipt_no = $1)
  OR EXISTS (SELECT 1 FROM ar_ledger WHERE source = 'manual' AND kind IN ('settle', 'diff') AND btrim(substring(note from 'ใบเสร็จ (.+)$')) = $1) AS used`;

/** insight: ชุดใหม่ ($1 เดือน (วันแรก), $2 เลขที่, $3 วันที่ใบเสร็จ, $4 วันที่โอน, $5–$10 ตัวเลขในหนังสือ, $11 ผู้ตัด, $12 user id) */
export const SSS_BATCH_INSERT_SQL = `INSERT INTO ar_sss_batch (month, receipt_no, receipt_date, transfer_date, op_amount, letter_op_visits, ip_amount, letter_ip_cases, letter_ip_adjrw, ip_rate, created_by, created_user_id)
VALUES ($1::date, $2, $3::date, $4::date, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id::text AS id`;

/**
 * insight: แถว source manual ของชุด ($1 batch id, $2 วันที่ใบเสร็จ = entry_date, $3 jsonb [{ patient_type, ref, kind, amount, note }] จาก sssEntries/sssNote)
 * ข้อมูลหนี้และสิทธิคัดลอกจากแถว set ; shifted = trigger เลื่อนวันที่จากงวดปิด
 */
export const SSS_ENTRY_INSERT_SQL = `INSERT INTO ar_ledger (source, kind, ref, vn, an, patient_type, ref_date, entry_date, pttype, hipdata_code, hospmain, hospmain_chwpart, hospmain_type,
  account_code, amount, note, sss_batch_id)
SELECT 'manual', x.kind, s.ref, s.vn, s.an, s.patient_type, s.ref_date, $2::date, s.pttype, s.hipdata_code, s.hospmain, s.hospmain_chwpart, s.hospmain_type,
  s.account_code, x.amount, x.note, $1::bigint
FROM jsonb_to_recordset($3::jsonb) AS x(patient_type text, ref text, kind text, amount numeric, note text)
JOIN ar_ledger s ON s.patient_type = x.patient_type AND s.ref = x.ref AND s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt')
RETURNING orig_entry_date IS NOT NULL AS shifted`;

/** insight: นับผลของชุดหลังลงแถว ($1 id, $2 jsonb) */
export const SSS_BATCH_COUNTS_SQL = "UPDATE ar_sss_batch SET counts = $2::jsonb WHERE id = $1::bigint";

/** insight: ชุดที่ตัดแล้วของเดือน ($1 วันแรกของเดือน) */
export const SSS_BATCHES_SQL = `SELECT id::text AS id, receipt_no, receipt_date::text AS receipt_date, transfer_date::text AS transfer_date, op_amount, ip_amount, counts, created_by,
  to_char(created_at, 'YYYY-MM-DD HH24:MI') AS created_at
FROM ar_sss_batch WHERE month = $1::date ORDER BY id DESC`;
