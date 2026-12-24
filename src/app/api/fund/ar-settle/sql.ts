import "server-only";
import type { InsightTx } from "@/lib/db";
import { formatBaht } from "@/lib/number-format";
import { ADMIT_NOTE, type PatientType } from "../ar-sync/ledger";
import { stmKey } from "../smt-reconcile/reconcile";
import {
  REP_ACCOUNTS, keyTotals, noReceiptReason, receiptParts, repDebts, repGate, stmCuts, stmDebts, withPp,
  type DebtRow, type MissingRow, type ReceiptPart, type RepGate, type RepTransferAgg, type SettleBatch, type SettleSummary, type StmLine, type TransferRow,
} from "./settle";

// SQL ฝั่ง insight ของการตัดลูกหนี้ผ่าน prove-query แล้ว (20 พ.ย. 2569) ห้ามเปลี่ยน logic ถ้าไม่ได้ prove ใหม่

// S7 ข้อมูลไฟล์ ($1 = stm_file_id)
export const FILE_SQL = `SELECT id::text AS id, scheme, patient_type, doc_no, period_month::text AS period_month, run_no,
  transfer_date::text AS transfer_date, net_total, deduction
FROM stm_file WHERE id = $1`;
// S2 บรรทัด STM ของไฟล์ ($1 = stm_file_id): vn/an จาก stm_row หรือ rep_row ของ scheme เดียวกัน (tran_id ชนข้าม scheme ได้, OFC ไม่มี tran_id)
//   cr_paid = ส่วนที่ให้หนี้ CR ก่อน: UC IP ค่าพาหนะส่งต่อ (กองทุน AE) ให้ .217 ; UC OP HC + HC_DRUG + INST + AE + AE_DRUG (กติกา account_op .216 ที่ ar-sync แยกเป็น "<debt_id>:CR" ; AE/AE_DRUG แยกตาม REP)
//   section ถึง inst_rep ใช้ตัด UC ผู้ป่วยในทีละใบเสร็จ (cutPlan) ; done_keys = กองทุนที่ตัดแล้ว ("" = แถวแบบเดิมที่ตัดทั้งบรรทัด)
//   settled = ยอดที่ตัดด้วยบรรทัดนี้ไปแล้ว (แยกบรรทัด UC OP ที่ตัดรวม PP ไปก่อน)
export const LINES_SQL = `SELECT r.id::text AS id, f.patient_type, r.rep_no, r.tran_id, r.hn,
  COALESCE(NULLIF(r.seq_no, ''), rr.seq_no) AS vn, COALESCE(NULLIF(r.an, ''), rr.an) AS an,
  r.paid_total, EXISTS (SELECT 1 FROM ar_ledger l WHERE l.stm_row_id = r.id) AS done,
  CASE WHEN f.scheme = 'UCS' AND f.patient_type = 'IP' THEN (r.fund_amounts->>'AE')::numeric
    WHEN f.scheme = 'UCS' AND f.patient_type = 'OP' THEN COALESCE((r.fund_amounts->>'HC')::numeric, 0) + COALESCE((r.fund_amounts->>'HC_DRUG')::numeric, 0)
      + COALESCE((r.fund_amounts->>'INST')::numeric, 0) + COALESCE((r.fund_amounts->>'AE')::numeric, 0) + COALESCE((r.fund_amounts->>'AE_DRUG')::numeric, 0) END AS cr_paid,
  r.section, r.fund_amounts,
  ARRAY(SELECT DISTINCT COALESCE(l.settle_key, '') FROM ar_ledger l WHERE l.stm_row_id = r.id AND l.kind = 'settle') AS done_keys,
  (SELECT -SUM(l.amount) FROM ar_ledger l WHERE l.stm_row_id = r.id AND l.kind = 'settle') AS settled,
  (rr.tran_id IS NOT NULL) AS has_rep,
  (rr.fund_amounts->>'โรคเฉพาะ (DMIS) / CATARACT')::numeric AS cataract,
  (rr.fund_amounts->>'โรคเฉพาะ (DMIS) / CATARACT / ค่าภาระงาน(รพ.)')::numeric AS workload,
  (rr.fund_amounts->>'โรคเฉพาะ (DMIS) / CATINST')::numeric AS catinst,
  (rr.fund_amounts->>'อวัยวะเทียม/อุปกรณ์บำบัดรักษา (INST) / INST')::numeric AS inst_rep
FROM stm_row r JOIN stm_file f ON f.id = r.stm_file_id
LEFT JOIN rep_row rr ON rr.tran_id = r.tran_id AND rr.scheme = f.scheme
WHERE r.stm_file_id = $1
ORDER BY r.id`;
// S3 หนี้ของ VN/AN ($1 = vns, $2 = ans, $3 = ADMIT_NOTE) ; diff_under_code/diff_over_code ใช้กันปิดส่วนต่างของบัญชีที่ยังไม่กำหนดบัญชีส่วนต่าง (closeBlock, 3 ธ.ค. 2569 ยังไม่ได้ prove) ยอดคงเหลือรวม HOSxP + stm + manual + fwf + capitation ของหนี้เดียวกัน ; settles_by_stm ให้ route กรองบัญชีที่ตัดได้ ; touched = มีแถวจาก source อื่นแล้ว (ar-sync ไม่แยกหนี้ย่อยเพิ่ม)
//   settled = กติกาเดียวกับ REF_AGG ของ ar-sync ; owed = ยอดที่ควรได้ (แถว HOSxP รวม diff ตามเพดาน + ปรับด้วยมือ) ไม่นับแถวที่ settled นับ : balance = owed + แถวเหล่านั้น ; manual = ผลรวมเฉพาะแถวปรับด้วยมือที่ลดหนี้ (< 0 = เคยปรับลด แม้เพิ่มกลับแล้ว ; ไม่นับการบันทึกรับเงินเอง)
//   cancelled = HOSxP ยกเลิกใบ (kind cancel แบบ RefState ของ ar-sync) ; admit_reversed = ar-sync กลับรายการเพราะ admit (reverse ที่ note = ADMIT_NOTE) ใช้กับ explainedZero
const DEBTS_SQL = `SELECT s.source, s.ref, s.vn, s.an, s.patient_type, s.ref_date::text AS ref_date, s.pttype, s.hipdata_code, s.hospmain, s.hospmain_chwpart,
  s.account_code, COALESCE(a.settles_by_stm, false) AS settles_by_stm, a.diff_under_code, a.diff_over_code, b.balance, b.touched, b.settled, b.owed, b.manual,
  b.cancelled, b.admit_reversed
FROM ar_ledger s
LEFT JOIN ar_account a ON a.code = s.account_code
CROSS JOIN LATERAL (SELECT SUM(x.amount) AS balance, bool_or(x.source <> s.source) AS touched,
    COALESCE(bool_or(x.source <> s.source AND x.kind IN ('settle', 'diff')), false) AS settled,
    COALESCE(SUM(x.amount) FILTER (WHERE x.source = s.source OR x.kind NOT IN ('settle', 'diff')), 0) AS owed,
    COALESCE(SUM(x.amount) FILTER (WHERE x.source = 'manual' AND x.kind NOT IN ('settle', 'diff') AND x.amount < 0), 0) AS manual,
    COALESCE(bool_or(x.kind = 'cancel'), false) AS cancelled,
    COALESCE(bool_or(x.source = s.source AND x.kind = 'reverse' AND x.note = $3), false) AS admit_reversed
  FROM ar_ledger x
  WHERE x.patient_type = s.patient_type AND x.ref = s.ref AND x.source IN (s.source, 'stm', 'manual', 'fwf', 'capitation', 'arrears')) b
WHERE s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt')
  AND ((s.patient_type = 'OP' AND s.vn = ANY($1::text[])) OR (s.patient_type = 'IP' AND s.an = ANY($2::text[])))`;
// S4 หนี้ใน REP ที่ STM ไฟล์นี้จ่าย (stm_summary.rep_no) REP ผ่านแล้ว แต่ไม่มีบรรทัดในไฟล์ และยังคงเหลือ ($1 = stm_file_id) แยก OP/IP ให้ใช้ index vn/an
const missingSql = (pt: PatientType) => {
  const [line, rep, src] = pt === "OP" ? ["COALESCE(NULLIF(r.seq_no, ''), rr.seq_no)", "rr.seq_no", "s.source = 'rcpt_debt' AND s.patient_type = 'OP' AND s.vn"]
    : ["COALESCE(NULLIF(r.an, ''), rr.an)", "rr.an", "s.source = 'ipt' AND s.patient_type = 'IP' AND s.an"];
  return `WITH f AS (SELECT scheme FROM stm_file WHERE id = $1),
lines AS MATERIALIZED (
  SELECT DISTINCT ${line} AS k
  FROM stm_row r LEFT JOIN rep_row rr ON rr.tran_id = r.tran_id AND rr.scheme = (SELECT scheme FROM f)
  WHERE r.stm_file_id = $1)
SELECT rr.tran_id, rr.rep_no, rr.hn, ${rep} AS ${pt === "OP" ? "vn" : "an"}, s.ref, s.account_code, b.balance
FROM rep_row rr
JOIN ar_ledger s ON s.kind = 'set' AND ${src} = ${rep}
JOIN ar_account a ON a.code = s.account_code AND a.settles_by_stm
CROSS JOIN LATERAL (SELECT SUM(x.amount) AS balance FROM ar_ledger x
  WHERE x.patient_type = s.patient_type AND x.ref = s.ref AND x.source IN (s.source, 'stm', 'manual', 'fwf', 'capitation', 'arrears')) b
WHERE rr.scheme = (SELECT scheme FROM f)
  AND rr.rep_no IN (SELECT rep_no FROM stm_summary WHERE stm_file_id = $1)
  AND rr.patient_type = '${pt}' AND cardinality(rr.error_codes) = 0
  AND NOT EXISTS (SELECT 1 FROM lines l WHERE l.k = ${rep})
  AND b.balance > 0
ORDER BY rr.rep_no, rr.tran_id`;
};
// identifier ทั้งหมดในโค้ดเป็นค่าคงที่ตาม patient_type (ไม่ได้รับจากผู้ใช้)
export const MISSING_SQL = { OP: missingSql("OP"), IP: missingSql("IP") } as const;
/**
 * แถวยกเลิก t (alias) ที่ admin ยืนยันว่าถูกแทน และแถวที่มาแทนยังไม่ยกเลิก ; แถวที่มาแทนถูกแทนต่อได้ (A→B→C) จึงไล่จนเจอแถวที่ยังใช้อยู่ ; แถวสุดท้ายยกเลิก = false ทุกแถว
 * shortcut: อ่าน replacement_id ผ่าน to_jsonb ให้ใช้ได้ก่อนรัน migration 202612011600, รันครบทุกฐานแล้วเปลี่ยนเป็นชื่อคอลัมน์
 */
export const replacedSql = (t: string) => `EXISTS (WITH RECURSIVE chain AS (
  SELECT x.cancelled_at, (to_jsonb(x)->>'replacement_id')::bigint AS next FROM ar_transfer x WHERE x.id = (to_jsonb(${t})->>'replacement_id')::bigint
  UNION
  SELECT x.cancelled_at, (to_jsonb(x)->>'replacement_id')::bigint FROM chain JOIN ar_transfer x ON x.id = chain.next WHERE chain.cancelled_at IS NOT NULL)
 SELECT 1 FROM chain WHERE chain.cancelled_at IS NULL)`;
// เงินโอน SMT ของงวด STM UC ผู้ป่วยใน ($1 = งวดตรงตัว เช่น "6908_IP_02" ; "_อุทธรณ์" เป็นคนละไฟล์) รวมต่อชุดโอน/กองทุน/บัญชี/ใบเสร็จ
const TRANSFERS_SQL = `SELECT t.transfer_date::text AS transfer_date, split_part(t.smt_key,'|',3) AS batch_no, split_part(t.smt_key,'|',6) AS moph_id,
  right(split_part(t.smt_key,'|',5),6) AS fund, t.account_code, t.receipt_date::text AS receipt_date, t.receipt_no, SUM(t.amount) AS amount, count(*)::int AS n
FROM ar_transfer t WHERE t.source = 'smt' AND t.cancelled_at IS NULL AND split_part(t.smt_key,'|',1) = 'UC' AND t.ref_doc_no = $1
GROUP BY 1,2,3,4,5,6,7 ORDER BY 1,2,3,4`;
// เงินโอนของงวดเดียวกันที่ไม่นำมาลงบัญชี ทุกชุดโอน ($1 = งวดตรงตัว) ; แถวเพิ่มเองไม่มี smt_key จึงไม่นับ และแถวที่ถูกแทนแล้วไม่นับ (เงินอยู่ในแถวที่มาแทน)
const CANCELLED_SQL = `SELECT count(*)::int AS n FROM ar_transfer t
WHERE t.source = 'smt' AND t.cancelled_at IS NOT NULL AND split_part(t.smt_key,'|',1) = 'UC' AND t.ref_doc_no = $1 AND NOT ${replacedSql("t")}`;
// ไฟล์ STM ของงวด UC ผู้ป่วยใน ($1 = เดือนบริการ YYYY-MM-01, $2 = run_no) ; งวดเดียวมีได้หลายไฟล์ (ไฟล์ปกติ/ไฟล์อุทธรณ์)
const PERIOD_FILES_SQL = `SELECT id::text AS id, deduction FROM stm_file
WHERE scheme = 'UCS' AND patient_type = 'IP' AND period_month = $1::date AND run_no = $2 ORDER BY id`;
/**
 * REP มี tran_id ที่ชุดของ REP อื่น (หรือไม่มีชุด) ลงสมุดไปแล้ว เพราะ REP อุทธรณ์ upsert tran_id เดิมมาเป็นของตัวเอง ; บรรทัดนั้นเป็น done จึงไม่มีแถว settle ของเงินใหม่
 * นับทุก kind ให้ตรงกับ done: แถว diff ตอนปิดส่วนต่างอ้างบรรทัดสุดท้ายของ VN/AN ซึ่งอาจจ่าย 0 และไม่มีแถว settle ถ้าต่อมา REP อื่นจ่ายบรรทัดนั้น เงินก็ตัดไม่ได้เหมือนกัน
 * ชุดของ REP ตัวเองไม่นับ ตัดต่อหรือปิดส่วนต่างตามปกติได้ ; rep/scheme เป็น SQL expression ในโค้ด
 */
const movedSql = (rep: string, scheme: string) => `EXISTS (SELECT 1 FROM rep_row mr JOIN ar_ledger ml ON ml.rep_tran_id = mr.tran_id
    LEFT JOIN ar_settle_batch mb ON mb.id = ml.settle_batch_id
    WHERE mr.rep_no = ${rep} AND mr.scheme = ${scheme} AND (mb.rep_no, mb.rep_scheme) IS DISTINCT FROM (mr.rep_no, mr.scheme))`;
// สถานะของ REP ก่อนรับเงิน หนึ่งแถวต่อ REP ที่ส่ง ($1/$2 = scheme/เลขที่ REP จับคู่ตามตำแหน่ง)
//   used = เงินใช้ตัดหนี้แล้ว (ชุดของ REP เองดูแถว settle เพราะชุดที่ปิดส่วนต่างอย่างเดียวไม่ได้ใช้เงิน) หรือมีบรรทัดที่ย้ายมาหลังลงสมุด (movedSql)
//   found = มีบรรทัดของ REP ; false = ยังไม่นำเข้า หรือ REP ฉบับเก่าที่นำเข้าทีหลังดึงบรรทัดกลับไปหมด จึงตัดด้วย REP นี้ไม่ได้
const REP_STATES_SQL = `SELECT x.scheme AS rep_scheme, x.rep_no,
  (EXISTS (SELECT 1 FROM ar_settle_batch b JOIN ar_ledger l ON l.settle_batch_id = b.id AND l.kind = 'settle'
      WHERE b.rep_no = x.rep_no AND b.rep_scheme = x.scheme)
    OR ${movedSql("x.rep_no", "x.scheme")}) AS used,
  EXISTS (SELECT 1 FROM rep_row r WHERE r.rep_no = x.rep_no AND r.scheme = x.scheme) AS found
FROM unnest($1::text[], $2::text[]) AS x(scheme, rep_no)`;
const DIRECT_SQL = "SELECT code FROM ar_account WHERE settles_by_stm";
export const OPEN_FROM_SQL = "SELECT ar_open_from()::text AS open_from";
export const BATCHES_SQL = `SELECT id::text AS id, receipt_date::text AS receipt_date, receipt_no, settled_by,
  to_char(settled_at, 'YYYY-MM-DD HH24:MI') AS settled_at, counts, settle_keys, deduction
FROM ar_settle_batch WHERE stm_file_id = $1 ORDER BY id DESC`;
// S6 ชุดตัดหนี้ ($1 file, $2 receipt_date, $3 receipt_no, $4 ชื่อผู้ตัด, $5 users.id หรือ null)
export const BATCH_INSERT_SQL = `INSERT INTO ar_settle_batch (stm_file_id, receipt_date, receipt_no, settled_by, settled_user_id)
VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id`;
// ชุดของใบเสร็จ UC ผู้ป่วยใน ($1 file, $2 receipt_date, $3 receipt_no, $4 ชื่อผู้ตัด, $5 users.id หรือ null, $6 smt_batch, $7 กองทุนที่ตัดจริง)
//   ส่วนปรับลดค่าแรงของไฟล์ลงที่ชุดแรกที่ตัดกองทุน IP เท่านั้น (อยู่ภายใต้ lock ของ ar_ledger และมี unique กันซ้ำ)
export const CUT_BATCH_INSERT_SQL = `INSERT INTO ar_settle_batch (stm_file_id, receipt_date, receipt_no, settled_by, settled_user_id, smt_batch, settle_keys, deduction)
SELECT f.id, $2::date, $3::text, $4::text, $5::bigint, $6::text, $7::text[],
  CASE WHEN 'IP' = ANY($7::text[]) AND NOT EXISTS (SELECT 1 FROM ar_settle_batch b WHERE b.stm_file_id = f.id AND 'IP' = ANY(b.settle_keys)) THEN f.deduction ELSE 0 END
FROM stm_file f WHERE f.id = $1
RETURNING id::text AS id`;
export const BATCH_COUNTS_SQL = "UPDATE ar_settle_batch SET counts = $2 WHERE id = $1";
// S5 ลงแถว settle/diff ($1 = entries jsonb, $2 = settle_batch_id) unique (stm_row_id, ref, kind, settle_key) กันลงซ้ำ ; trigger เลื่อนวันก่อน RETURNING
const COLS = "source, kind, ref, vn, an, patient_type, ref_date, entry_date, pttype, hipdata_code, hospmain, hospmain_chwpart, account_code, amount, note, stm_row_id, settle_key";
export const SETTLE_INSERT_SQL = `INSERT INTO ar_ledger (${COLS}, settle_batch_id)
SELECT ${COLS}, $2 FROM jsonb_to_recordset($1::jsonb) AS x(source text, kind text, ref text, vn varchar, an varchar, patient_type text,
  ref_date date, entry_date date, pttype text, hipdata_code text, hospmain text, hospmain_chwpart text, account_code text, amount numeric, note text, stm_row_id bigint, settle_key text)
ON CONFLICT (stm_row_id, ref, kind, (COALESCE(settle_key, ''))) WHERE stm_row_id IS NOT NULL DO NOTHING
RETURNING kind, amount, orig_entry_date IS NOT NULL AS shifted`;

type Query = InsightTx;
export type FileInfo = SettleSummary["file"];

/** บรรทัด STM + หนี้ของทุก VN/AN ในไฟล์ (ใช้ทั้งตัวอย่างและตอนตัด) ; receipts = ใบเสร็จของไฟล์ เฉพาะ UC ผู้ป่วยใน (ตัดทีละใบ) เอกสารอื่นไม่มี */
export async function loadFile(q: Query, id: string): Promise<{ file: FileInfo; lines: StmLine[]; debts: DebtRow[]; receipts?: ReceiptPart[] } | null> {
  const [file] = await q<FileInfo>(FILE_SQL, [id]);
  if (!file) return null;
  const lines = withPp(file, await q<StmLine>(LINES_SQL, [id]));
  const ids = (k: "vn" | "an") => [...new Set(lines.map((l) => l[k]).filter((v): v is string => !!v))];
  const [vns, ans] = file.patient_type === "OP" ? [ids("vn"), []] : [[], ids("an")];
  const debts = stmDebts(file.scheme, vns.length || ans.length ? await q<DebtRow>(DEBTS_SQL, [vns, ans, ADMIT_NOTE]) : []);
  if (file.scheme !== "UCS" || file.patient_type !== "IP") return { file, lines, debts };
  const transfers = await q<TransferRow>(TRANSFERS_SQL, [stmKey(file)]);
  const [cancelled] = await q<{ n: number }>(CANCELLED_SQL, [stmKey(file)]);
  const accounts = await q<{ code: string }>(DIRECT_SQL, []);
  const { totals, done } = keyTotals(lines);
  return { file, lines, debts, receipts: receiptParts(totals, file.deduction ?? 0, transfers, accounts.map((a) => a.code), done, cancelled.n) };
}

/**
 * ข้อมูลของงวด UC ผู้ป่วยในสำหรับ lateFund ; period = งวดตรงตัว เช่น "6908_IP_02"
 * ฐานไม่ห้ามหลายไฟล์ต่องวด: กองทุนที่ตัดในไฟล์ใดก็ได้นับว่าตัดแล้ว แต่ถ้าส่วนปกติอยู่หลายไฟล์ ไม่ส่ง rows เพื่อไม่แยกกองทุนร่วมด้วยยอดรวมที่อาจตรงโดยบังเอิญ
 */
export async function loadPeriod(q: Query, period: string, month: string, run: number) {
  const files = await q<{ id: string; deduction: string }>(PERIOD_FILES_SQL, [month, run]);
  const lines: StmLine[] = [];
  let normal = 0, deduction = 0;
  for (const f of files) {
    const mine = await q<StmLine>(LINES_SQL, [f.id]);
    lines.push(...mine);
    if (!mine.some((l) => l.section === "normal")) continue;
    normal++;
    deduction += Number(f.deduction);
  }
  return { lines, deduction, rows: normal === 1 ? await q<TransferRow>(TRANSFERS_SQL, [period]) : [] };
}
/** สถานะของ REP ก่อนรับเงิน (REP_STATES_SQL) key = "scheme|เลขที่ REP" */
export const loadRepStates = async (q: Query, reps: { scheme: string; rep_no: string }[]) =>
  new Map((await q<{ rep_scheme: string; rep_no: string; used: boolean; found: boolean }>(REP_STATES_SQL, [reps.map((r) => r.scheme), reps.map((r) => r.rep_no)]))
    .map((r) => [`${r.rep_scheme}|${r.rep_no}`, r]));

/** preview/detail ที่ระบุ batch ซึ่งไม่ใช่ใบเสร็จของไฟล์ ; ไฟล์ไม่มีใบให้เลือกเลย = 409 พร้อมเหตุผล */
export function receiptNotFound(receipts: ReceiptPart[] | undefined) {
  const none = receipts && noReceiptReason(receipts, formatBaht);
  return Response.json({ error: none ?? "ไม่พบใบเสร็จนี้ในเงินโอนของไฟล์" }, { status: none ? 409 : 404 });
}

/** หนี้ใน REP ที่ STM ไม่จ่าย เฉพาะหนี้ที่ไฟล์ตัดได้ (stmCuts เดียวกับ loadFile ; SQL เลือกแค่บัญชี settles_by_stm และไม่ส่ง hipdata จึงไม่รวมกติกาที่มี hipdata) */
export const loadMissing = async (q: Query, file: FileInfo) =>
  (await q<MissingRow>(MISSING_SQL[file.patient_type], [file.id])).filter((m) => stmCuts(file.scheme, { ...m, settles_by_stm: true }));
export const loadBatches = (q: Query, id: string) => q<SettleBatch>(BATCHES_SQL, [id]);
export const loadOpenFrom = async (q: Query) => (await q<{ open_from: string | null }>(OPEN_FROM_SQL))[0]?.open_from ?? null;

// ---------- ตัดด้วย REP (scheme ใน REP_ACCOUNTS เช่น LGO ที่ไม่มี STM) ; $1 = rep_no, $2 = scheme ที่รองรับ ----------
// หนึ่ง REP มี patient_type เดียว ; ยอดจ่ายต่อราย = net_nhso (ค่ารักษา) อย่างเดียว ไม่รวม net_affiliation (= PP ของ อปท.) เพราะเงินโอน SMT ของ อปท. มีแต่ค่ารักษา
// ส่วน PP สปสช. จ่ายผ่าน STM UC OP และลงรายได้ ไม่ตัดหนี้ (ตรวจ 3 REP: ยอดโอน = SUM(net_nhso)) ; ผลรวมต่อ REP = ยอดโอน SMT ของ REP นั้น ; ใช้ร่วมกับ alias `r`
export const REP_PAY = "COALESCE(r.net_nhso, 0)";
const REP_FILE_SQL = `SELECT r.rep_no AS id, r.scheme, max(r.patient_type) AS patient_type, r.rep_no AS doc_no, NULL::text AS period_month, 0 AS run_no,
  max(f.printed_at)::date::text AS transfer_date, SUM(${REP_PAY}) AS net_total
FROM rep_row r JOIN rep_file f ON f.id = r.rep_file_id
WHERE r.rep_no = $1 AND r.scheme = ANY($2::text[])
GROUP BY r.rep_no, r.scheme ORDER BY r.scheme LIMIT 1`;
// บรรทัดของ REP: id = tran_id (ar_ledger.rep_tran_id) ; REP อุทธรณ์ที่ upsert tran_id เดิมมาอยู่ REP ใหม่ยังนับว่า done
const REP_LINES_SQL = `SELECT r.tran_id AS id, r.patient_type, r.rep_no, r.tran_id, r.hn, NULLIF(r.seq_no, '') AS vn, NULLIF(r.an, '') AS an,
  ${REP_PAY} AS paid_total,
  EXISTS (SELECT 1 FROM ar_ledger l WHERE l.rep_tran_id = r.tran_id) AS done
FROM rep_row r WHERE r.rep_no = $1 AND r.scheme = ANY($2::text[])
ORDER BY r.tran_id`;
export const REP_BATCHES_SQL = `SELECT id::text AS id, receipt_date::text AS receipt_date, receipt_no, settled_by,
  to_char(settled_at, 'YYYY-MM-DD HH24:MI') AS settled_at, counts
FROM ar_settle_batch WHERE rep_no = $1 AND rep_scheme = $2 ORDER BY id DESC`;
// ($1 rep_no, $2 scheme, $3 receipt_date, $4 receipt_no, $5 ชื่อผู้ตัด, $6 users.id หรือ null)
export const REP_BATCH_INSERT_SQL = `INSERT INTO ar_settle_batch (rep_no, rep_scheme, receipt_date, receipt_no, settled_by, settled_user_id)
VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::text AS id`;
const REP_COLS = "source, kind, ref, vn, an, patient_type, ref_date, entry_date, pttype, hipdata_code, hospmain, hospmain_chwpart, account_code, amount, note, rep_tran_id";
export const REP_SETTLE_INSERT_SQL = `INSERT INTO ar_ledger (${REP_COLS}, settle_batch_id)
SELECT ${REP_COLS}, $2 FROM jsonb_to_recordset($1::jsonb) AS x(source text, kind text, ref text, vn varchar, an varchar, patient_type text,
  ref_date date, entry_date date, pttype text, hipdata_code text, hospmain text, hospmain_chwpart text, account_code text, amount numeric, note text, rep_tran_id varchar)
ON CONFLICT (rep_tran_id, ref, kind) WHERE rep_tran_id IS NOT NULL DO NOTHING
RETURNING kind, amount, orig_entry_date IS NOT NULL AS shifted`;

export const REP_SCHEMES = Object.keys(REP_ACCOUNTS);

/**
 * เงินโอน SMT ของ REP เป็นก้อน (RepTransferAgg) ; budgetSource ของ SMT = scheme ของ REP (LGO) อยู่ช่องแรกของ smt_key
 * moved = REP มีบรรทัดที่ลงสมุดด้วย REP อื่นแล้ว (movedSql) ; cancelled_n = แถวของ REP เดียวกันที่ไม่นำมาลงบัญชีและยังไม่ถูกแทน (replacedSql) นับแยกเพราะช่องอื่นต้องไม่รวมแถวเหล่านั้น
 * rep/scheme/accounts เป็น SQL expression ที่กำหนดในโค้ด (bind parameter หรือคอลัมน์ของ query นอก) ไม่ได้มาจากผู้ใช้
 */
export const transferAggSql = (rep: string, scheme: string, accounts: string) => `SELECT count(*)::int AS n,
  count(*) FILTER (WHERE t.receipt_date IS NULL)::int AS pending_n,
  count(*) FILTER (WHERE NOT (t.account_code = ANY(${accounts})))::int AS other_n, SUM(t.amount) AS total,
  (array_agg(t.receipt_no ORDER BY t.receipt_date DESC, t.id DESC) FILTER (WHERE t.receipt_date IS NOT NULL))[1] AS receipt_no,
  max(t.receipt_date)::text AS receipt_date,
  count(DISTINCT (t.receipt_no, t.receipt_date)) FILTER (WHERE t.receipt_date IS NOT NULL)::int AS receipts,
  (SELECT count(*)::int FROM ar_transfer c
   WHERE c.source = 'smt' AND c.cancelled_at IS NOT NULL AND c.ref_doc_no = ${rep} AND split_part(c.smt_key, '|', 1) = ${scheme} AND NOT ${replacedSql("c")}) AS cancelled_n,
  ${movedSql(rep, scheme)} AS moved
FROM ar_transfer t WHERE t.source = 'smt' AND t.cancelled_at IS NULL AND t.ref_doc_no = ${rep} AND split_part(t.smt_key, '|', 1) = ${scheme}`;
const REP_TRANSFER_SQL = transferAggSql("$1", "$2", "$3::text[]");

/** บรรทัด REP + หนี้ของทุก VN/AN ใน REP (หนี้ตัดได้เฉพาะบัญชีของ scheme) + เงื่อนไขเงินโอน ; null = ไม่พบ REP ของ scheme ที่รองรับ */
export async function loadRep(q: Query, repNo: string): Promise<{ file: FileInfo; lines: StmLine[]; debts: DebtRow[]; gate: RepGate } | null> {
  const [file] = await q<FileInfo>(REP_FILE_SQL, [repNo, REP_SCHEMES]);
  if (!file) return null;
  const [lines, [agg]] = await Promise.all([
    q<StmLine>(REP_LINES_SQL, [repNo, [file.scheme]]),
    q<RepTransferAgg>(REP_TRANSFER_SQL, [repNo, file.scheme, REP_ACCOUNTS[file.scheme]]),
  ]);
  const ids = (k: "vn" | "an") => [...new Set(lines.map((l) => l[k]).filter((v): v is string => !!v))];
  const [vns, ans] = file.patient_type === "OP" ? [ids("vn"), []] : [[], ids("an")];
  const debts = vns.length || ans.length ? await q<DebtRow>(DEBTS_SQL, [vns, ans, ADMIT_NOTE]) : [];
  return { file, lines, debts: repDebts(file.scheme, debts), gate: repGate(file.net_total, agg) };
}

/** ก่อนรัน migration (42703 ไม่มีคอลัมน์) ตอบ 503 พร้อมชื่อไฟล์ migration ของคอลัมน์นั้นแทน 500 */
/** POST ตัดลูกหนี้ที่เข้าทะเบียนรายที่พักไม่ได้เพราะยังไม่มีตาราง: ROLLBACK ทั้งชุด */
export const CASE_NOT_MIGRATED = "ยังไม่ได้ตัดลูกหนี้: ยังไม่ได้รัน migration ทะเบียนรายที่พัก (202612031400_ar_case.sql) แจ้งผู้ดูแลระบบ";
export function notMigrated(e: unknown) {
  const { code, message } = e as { code?: string; message?: string };
  if (code !== "42703") throw e;
  const error = /settle_key|smt_batch|deduction/.test(message ?? "")
    ? "ยังไม่ได้รัน migration ตัดหนี้ตามใบเสร็จ (202612011510_ar_settle_receipt.sql)"
    : "ยังไม่ได้รัน migration ตัดหนี้ด้วย REP (202611271620_ar_settle_rep.sql)";
  return Response.json({ error }, { status: 503 });
}
