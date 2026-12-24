import "server-only";
import type { InsightTx } from "@/lib/db";
import { notMigrated } from "../../ar-settle/sql";
import { BuildTimeout } from "../zip";
import { GL_RECEIPT_START, type GlBatch, type GlManual, type GlReceiptData, type GlSettle, type GlTransfer } from "../receipt";
import type { GlExport } from "./history";
import type { UnlinkedBatch } from "./summary";

// ทุก query ของการส่งออกต้องเห็นข้อมูลชุดเดียวกัน ไม่งั้นการตัดหนี้/ลงรับที่ commit ระหว่างอ่านทำให้ยอดตัดกับเงินโอนคนละเวลา ; ต้องเรียกก่อนคำสั่งอื่นของ transaction
// statement_timeout เฉพาะ transaction นี้ (SET LOCAL หมดอายุเองเมื่อจบ) query ช้าต้องไม่ถือ lock และ connection ค้าง
export async function beginSnapshot(tx: InsightTx, readOnly = false) {
  await tx(`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ${readOnly ? ", READ ONLY" : ""}`);
  await tx("SET LOCAL statement_timeout = '60s'");
}
// ทุก transaction ที่เขียนประวัติถือ lock นี้ ให้ส่งออก/ยืนยัน/ยกเลิกพร้อมกันเรียงคิว (คนที่แค่อ่านไม่ต้องรอ)
// ต้องสั่งก่อน SELECT แรก: snapshot ของ REPEATABLE READ เริ่มที่ SELECT แรก คนที่รอ lock จึงเห็นประวัติที่คนก่อนหน้าเพิ่ง commit
//   ใช้ pg_advisory_xact_lock แทนไม่ได้ เพราะเรียกผ่าน SELECT ซึ่งเริ่ม snapshot ก่อนได้ lock
// lock_timeout: ถ้ามี transaction ค้างถือ lock คำขอใหม่ต้องไม่รอจน connection ของทั้งแอปหมด (SET และ LOCK ไม่เริ่ม snapshot)
export async function lockHistory(tx: InsightTx) {
  await tx("SET LOCAL lock_timeout = '15s'");
  await tx("LOCK TABLE gl_receipt_export IN SHARE ROW EXCLUSIVE MODE");
}

// ($1 = ใบที่ปล่อยครั้งแรก jsonb, $2 = ชื่อผู้ส่งออก) คำสั่งเดียว = บันทึกครบทุกใบหรือไม่บันทึกเลย ; ใช้กับทุกสมุด
export const INSERT_SQL = `INSERT INTO gl_receipt_export (kind, key, smt_batch, doc_date, hash, lines, dr, cr, file_name, exported_by)
SELECT x.kind, x.key, x.smt_batch, x.doc_date, x.hash, x.lines, x.dr, x.cr, x.file_name, $2
FROM jsonb_to_recordset($1::jsonb) AS x(kind text, key text, smt_batch text, doc_date date, hash text, lines jsonb, dr numeric, cr numeric, file_name text)`;

// เงินโอนทุกแถวที่ไม่ยกเลิก ทุกเดือน (ราวพันแถวต่อปี): ตรวจแถวอื่นของชุดโอน/REP เดียวกัน เลขใบเสร็จซ้ำ และยอดรวมชุดโอนกับ SMT
const TRANSFERS_SQL = `SELECT t.source, t.smt_key, t.transfer_date, t.ref_doc_no, t.account_code, a.name AS account_name,
  COALESCE(a.settles_by_stm, false) AS settles_by_stm, t.receipt_date, t.receipt_no, t.amount
FROM ar_transfer t LEFT JOIN ar_account a ON a.code = t.account_code
WHERE t.cancelled_at IS NULL`;
// ชุดตัดหนี้ที่ผูกเงินโอน ทุกเดือน (หลักร้อยแถวต่อปี)
const BATCHES_SQL = `SELECT b.id::text AS id, b.receipt_date, b.receipt_no, b.smt_batch, b.rep_no, b.rep_scheme, b.deduction,
  f.period_month, f.patient_type, f.run_no
FROM ar_settle_batch b LEFT JOIN stm_file f ON f.id = b.stm_file_id
WHERE b.smt_batch IS NOT NULL OR b.rep_no IS NOT NULL`;
// แถวของชุดเหล่านั้นทุกเดือนตั้งแต่ $1 (GL_RECEIPT_START) เพราะไฟล์ปิดส่วนต่างต้องตรวจใบเสร็จเดือนอื่นที่เกี่ยวข้อง ; prior_year เหมือน ar-journal
// old_debt เฉพาะ UC ผู้ป่วยใน (ไม่มี ref_date = ถือว่าหนี้เก่า) ; old_cash ดูวันเดิมก่อนถูกเลื่อนจากงวดปิด ; loose/debt_batches ใช้เฉพาะ diff และไม่ส่งรหัสหนี้ออกไป
// shortcut: อ่านทุกเดือนทุกครั้ง (ราว 3 หมื่นแถวต่อปี), ถ้าช้าให้อ่านเฉพาะชุดของเดือนและใบเสร็จที่เกี่ยวข้อง
const LEDGER_SQL = `SELECT l.settle_batch_id::text AS batch_id, l.entry_date, l.account_code, a.name AS account_name, l.kind, l.source,
  a.revenue_code, a.diff_under_code, a.diff_over_code, x.prior_year, x.lens, x.old_debt, x.old_cash, x.loose, x.debt_batches, count(*)::int AS n, SUM(l.amount) AS amount
FROM ar_settle_batch b
JOIN ar_ledger l ON l.settle_batch_id = b.id
LEFT JOIN ar_account a ON a.code = l.account_code
CROSS JOIN LATERAL (SELECT
  COALESCE(l.kind = 'diff' AND l.source IN ('stm', 'manual') AND l.ref_date < (date_trunc('year', l.entry_date + interval '3 months') - interval '3 months')::date, false) AS prior_year,
  l.ref LIKE '%:LENS' AS lens,
  b.smt_batch IS NOT NULL AND COALESCE(l.ref_date < $1::date, true) AS old_debt,
  EXISTS (SELECT 1 FROM ar_ledger o WHERE o.patient_type = l.patient_type AND o.ref = l.ref AND o.kind = 'settle'
    AND COALESCE(o.orig_entry_date, o.entry_date) < $1::date) AS old_cash,
  l.kind = 'diff' AND EXISTS (SELECT 1 FROM ar_ledger o WHERE o.patient_type = l.patient_type AND o.ref = l.ref AND o.settle_batch_id IS NULL
    AND (o.kind = 'settle' OR (o.kind = 'diff' AND o.source NOT IN ('rcpt_debt', 'ipt')))) AS loose,
  CASE WHEN l.kind = 'diff' THEN ARRAY(SELECT DISTINCT o.settle_batch_id::text FROM ar_ledger o
    WHERE o.patient_type = l.patient_type AND o.ref = l.ref AND o.settle_batch_id IS NOT NULL ORDER BY 1) ELSE ARRAY[]::text[] END AS debt_batches) x
WHERE (b.smt_batch IS NOT NULL OR b.rep_no IS NOT NULL) AND (b.receipt_date >= $1::date OR l.entry_date >= $1::date)
GROUP BY l.settle_batch_id, l.entry_date, l.account_code, a.name, l.kind, l.source,
  a.revenue_code, a.diff_under_code, a.diff_over_code, x.prior_year, x.lens, x.old_debt, x.old_cash, x.loose, x.debt_batches, sign(l.amount)`;
// รับเงินที่บันทึกเอง (POST /api/fund/ar-ledger/receipt) ทุกเดือนตั้งแต่ $1 (ตรวจเลขที่ใบเสร็จซ้ำคนละวัน) ; เลขที่ใบเสร็จอยู่ใน note "… ใบเสร็จ <เลขที่>" เท่านั้น
// prior_year/old_cash เหมือน LEDGER_SQL ; ช่องของ GlSettle ที่ไม่ใช้เป็นค่าว่าง ; ไม่ส่งรหัสหนี้ออกไป
const MANUAL_SQL = `SELECT l.entry_date::text AS entry_date, NULLIF(btrim(substring(l.note from 'ใบเสร็จ (.+)$')), '') AS receipt_no, l.account_code, a.name AS account_name, l.kind, l.source,
  a.revenue_code, a.diff_under_code, a.diff_over_code, x.prior_year, x.old_cash, '' AS batch_id, false AS lens, false AS old_debt, false AS loose, ARRAY[]::text[] AS debt_batches,
  count(*)::int AS n, SUM(l.amount) AS amount
FROM ar_ledger l
LEFT JOIN ar_account a ON a.code = l.account_code
CROSS JOIN LATERAL (SELECT
  COALESCE(l.kind = 'diff' AND l.ref_date < (date_trunc('year', l.entry_date + interval '3 months') - interval '3 months')::date, false) AS prior_year,
  EXISTS (SELECT 1 FROM ar_ledger o WHERE o.patient_type = l.patient_type AND o.ref = l.ref AND o.kind = 'settle'
    AND COALESCE(o.orig_entry_date, o.entry_date) < $1::date) AS old_cash) x
WHERE l.source = 'manual' AND l.kind IN ('settle', 'diff') AND l.entry_date >= $1::date
GROUP BY l.entry_date, substring(l.note from 'ใบเสร็จ (.+)$'), l.account_code, a.name, l.kind, l.source, a.revenue_code, a.diff_under_code, a.diff_over_code, x.prior_year, x.old_cash, sign(l.amount)`;
// ชุดตัดหนี้ที่ไม่ผูกเงินโอน ที่ลงวันที่ในเดือน $1..$2 (แสดงใน summary เท่านั้น)
const UNLINKED_SQL = `SELECT b.id::text AS id, b.receipt_date, b.receipt_no, f.scheme, f.patient_type, f.doc_no,
  COALESCE(-SUM(l.amount) FILTER (WHERE l.kind = 'settle'), 0) AS settled, COALESCE(-SUM(l.amount) FILTER (WHERE l.kind = 'diff'), 0) AS diff
FROM ar_ledger l JOIN ar_settle_batch b ON b.id = l.settle_batch_id JOIN stm_file f ON f.id = b.stm_file_id
WHERE b.smt_batch IS NULL AND b.rep_no IS NULL AND l.entry_date BETWEEN $1 AND $2
GROUP BY b.id, f.id
ORDER BY f.scheme, f.patient_type, b.id`;
export const HISTORY_SQL = `SELECT id::text AS id, kind, key, smt_batch, doc_date, hash, lines, exported_by, to_char(exported_at, 'YYYY-MM-DD HH24:MI') AS exported_at,
  confirmed_by, to_char(confirmed_at, 'YYYY-MM-DD HH24:MI') AS confirmed_at
FROM gl_receipt_export WHERE void_at IS NULL`;

type Loaded = Omit<GlReceiptData, "smt"> & { unlinked: UnlinkedBatch[] };
/** ข้อมูลของการส่งออก ; q ต้องเป็น tx ที่เรียก beginSnapshot แล้ว (query ทีละคำสั่งเพราะใช้ connection เดียว) */
export async function loadReceipts(q: InsightTx, range: { from: string; to: string }): Promise<Loaded> {
  return {
    transfers: await q<GlTransfer>(TRANSFERS_SQL),
    batches: await q<GlBatch>(BATCHES_SQL),
    ledger: await q<GlSettle>(LEDGER_SQL, [GL_RECEIPT_START]),
    manual: await q<GlManual>(MANUAL_SQL, [GL_RECEIPT_START]),
    unlinked: await q<UnlinkedBatch>(UNLINKED_SQL, [range.from, range.to]),
    history: await q<GlExport>(HISTORY_SQL),
  };
}

/**
 * สร้างไฟล์เกิน BUILD_TIMEOUT_MS = 503 ; รอ lock นานเกินหรือเขียนชนกัน (unique/serialization/deadlock) = 409, query เกิน statement_timeout = 503 ทุกอย่าง ROLLBACK แล้ว
 * ก่อนรัน migration = 503 พร้อมชื่อไฟล์: ไม่มีตารางประวัติ = 202612011530, ไม่มีคอลัมน์ = notMigrated (202612011510) ; error อื่น throw ต่อ
 */
export function receiptError(e: unknown) {
  if (e instanceof BuildTimeout) return Response.json({ error: "สร้างไฟล์ไม่เสร็จในเวลาที่กำหนด ครั้งนี้ยังไม่ได้บันทึกประวัติ กดส่งออกใหม่" }, { status: 503 });
  const { code, message, constraint } = e as { code?: string; message?: string; constraint?: string };
  if (["55P03", "23505", "40001", "40P01"].includes(code ?? ""))
    return Response.json({ error: "มีคนกำลังส่งออกหรือแก้ประวัติ GL ครั้งนี้ยังไม่ได้บันทึก รอสักครู่แล้วกดใหม่" }, { status: 409 });
  if (code === "57014")
    return Response.json({ error: "อ่านหรือบันทึกข้อมูลนานเกิน 60 วินาที จึงหยุดและยังไม่ได้บันทึกประวัติ ลองใหม่อีกครั้ง ถ้ายังไม่ได้ให้แจ้งผู้ดูแลระบบ" }, { status: 503 });
  if (code === "42P01" && message?.includes("gl_receipt_export"))
    return Response.json({ error: "ยังไม่ได้รัน migration ประวัติส่งออก GL (202612011530_gl_receipt_export.sql)" }, { status: 503 });
  if (code === "23514" && constraint === "gl_receipt_export_kind_check")
    return Response.json({ error: "ยังไม่ได้รัน migration ประวัติส่งออก GL ของสมุดนี้ (202612041200_gl_export_books.sql และ 202612241010_gl_arrears_book.sql) ครั้งนี้ยังไม่ได้บันทึก" }, { status: 503 });
  return notMigrated(e);
}
