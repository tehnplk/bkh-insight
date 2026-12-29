import "server-only";
import { hisQuery, insightExclusive, insightQuery, insightTransaction, InsightBusyError, InsightJobError, type InsightTx } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { inList, loadLookups } from "@/app/api/fund/_lib/fund";
import { latestRep, loadSubfunds } from "@/app/api/fund/_lib/subfund";
import { repOnlyCents, repSubFundOk } from "@/app/api/admin/ar-funds/rules";
import { REP_SQL, byChunks, loadFundRules } from "@/app/api/admin/ar-funds/sql";
import { heldItems } from "../ar-cases/cases";
import { registerCases } from "../ar-cases/sql";
import {
  ADJUST_ADVICE, ADMIT_NOTE, AGENCY_RIGHT, planAgencyPaid, CR_SPLIT, arrearsOwed, arrearsRef, planArrears, IPD_LOCK_FROM, IP_CR_SPLIT, LEDGER_START, SETTLED_SYNC, addDays, checkCase, chunkRange, dailyWindows, familyKey, heldLog, ipdCoverage, isSubRef, ledgerSlips, monthRange, opdCoverage, otherVn, planCancels, planIpd, planOpd, planRecompute, resolve, settledFamilies, subRefs, toCents,
  type AccountRule, type AccountRules, type CaseCheck, type CaseRow, type Entry, type HeldLog, type HeldMap, type HisCancel, type HisDebt, type HisIpd, type HoldReason, type RecomputeState, type Recomputed, type RefState,
  type AgencyRow, type HisAgencyPay, type Right, type Source, type SyncCase, type ArrearsCase, type ArrearsEntry, type ArrearsRow, type HisAbort, type HisArrears, type HisReceipt, type PatientType,
} from "./ledger";

// SQL ฝั่ง his ผ่าน prove-query แล้ว (A/B/C) ห้ามเปลี่ยน logic ถ้าไม่ได้ prove ใหม่
// A ตั้งหนี้ OPD: key = debt_id (1 vn มีหลาย debt_id ได้) แถว ABORT ถูกตั้ง amount = 0 จึงกรองออก ส่วนการลดยอดใช้ B ; o.an = visit admit แล้ว (planOpd ไม่ตั้ง)
// where ของ A/B/C เป็นค่าคงที่ในโค้ดเท่านั้น (BY_RANGE รายวัน/backfill, BY_CASE ดึงใหม่รายราย) ห้ามรับจากผู้ใช้
const OPD_DEBT_SQL = (where: string) => `SELECT d.debt_id, d.vn, d.debt_date, d.debt_date_time, d.pttype,
       t.hipdata_code, t.pttype_eclaim_id,
       IFNULL(d.amount, 0) AS amount, d.status,
       COALESCE(NULLIF(vp.hospmain, ''), NULLIF(o.hospmain, '')) AS hospmain,
       hc.chwpart AS hospmain_chwpart,
       hc.hospital_type_id AS hospmain_type,
       o.vstdate, o.an
FROM rcpt_debt d
LEFT JOIN pttype t ON t.pttype = d.pttype
LEFT JOIN visit_pttype vp ON vp.vn = d.vn AND vp.pttype = d.pttype
LEFT JOIN ovst o ON o.vn = d.vn
LEFT JOIN hospcode hc ON hc.hospcode = COALESCE(NULLIF(vp.hospmain, ''), NULLIF(o.hospmain, ''))
WHERE ${where}
  AND LENGTH(d.vn) = 12
  AND (d.status IS NULL OR d.status <> 'ABORT')
ORDER BY d.debt_date, d.debt_id`;
// B ยกเลิกหนี้: cancel_amount เป็น NULL ทุกแถว จึงลดเท่ายอดที่ ledger ตั้งไว้ (ไม่มี index บน cancel_datetime ตารางเล็กรับได้)
const OPD_CANCEL_SQL = (where: string) => `SELECT c.debt_id, c.cancel_datetime, r.debt_date, r.pttype, c.amount AS cancel_amount
FROM rcpt_debt_cancel c
JOIN rcpt_debt r ON r.debt_id = c.debt_id
WHERE ${where}
  AND LENGTH(r.vn) = 12
ORDER BY c.cancel_datetime, c.debt_id`;
// B2 ใบลูกหนี้เรียกเก็บหน่วยงานที่ยกเลิกเพราะหน่วยงานจ่าย: ใบเสร็จ OK ของ vn/สิทธิเดียวกันที่ออกหลังยกเลิกในวันเดียวกัน (พบ 22–231 วินาที)
//   NOT EXISTS = ยกเลิกเพื่อออกใบลูกหนี้แทนก่อนใบเสร็จ (แก้ใบ) ไม่ใช่การจ่าย ; params = [debt_id หรือ vn…, pttype ของ AGENCY_RIGHT…]
const AGENCY_PAY_SQL = (col: "d.debt_id" | "d.vn", pttypes: number) => (n: number) => `SELECT d.debt_id, d.vn, d.pttype, c.cancel_datetime, c.amount AS cancel_amount, r.rcpno, r.bill_date, r.total_amount
FROM rcpt_debt d
JOIN rcpt_debt_cancel c ON c.debt_id = d.debt_id
JOIN rcpt_print r ON r.vn = d.vn AND r.pttype = d.pttype AND r.status = 'OK' AND r.bill_date_time >= c.cancel_datetime AND r.bill_date = DATE(c.cancel_datetime)
WHERE ${inList(col, n)} AND ${inList("d.pttype", pttypes)} AND d.status = 'ABORT' AND LENGTH(d.vn) = 12
  AND NOT EXISTS (SELECT 1 FROM rcpt_debt n WHERE n.vn = d.vn AND n.debt_id > d.debt_id AND n.debt_date_time >= c.cancel_datetime AND n.debt_date_time <= r.bill_date_time)
ORDER BY d.debt_id, r.bill_date_time`;
// C IPD ที่เข้าเงื่อนไขตั้งหนี้ (ต้องตรงกับ ipdDue ; dchdate ว่าง = ต้องล็อก): ช่วงยาวกว่า 120 วันจะ full scan ipt (เราดึงชุดละ ≤31 วัน)
//   สิทธิ = an_stat.pttype (สิทธิที่คิดเงิน) ; hospmain จาก ipt_pttype ของสิทธินั้น (ไม่มีใช้แถวแรกของ AN)
const IPD_SQL = (where: string) => `SELECT i.an, i.dchdate,
       s.pttype AS pttype,
       ta.hipdata_code, ta.pttype_eclaim_id,
       s.uc_money, i.finance_lock,
       ip.hospmain, hc.chwpart AS hospmain_chwpart, hc.hospital_type_id AS hospmain_type
FROM ipt i
JOIN an_stat s ON s.an = i.an
LEFT JOIN pttype ta ON ta.pttype = s.pttype
LEFT JOIN ipt_pttype ip ON ip.ipt_pttype_id = (
  SELECT p2.ipt_pttype_id FROM ipt_pttype p2 WHERE p2.an = i.an
  ORDER BY (p2.pttype = s.pttype) DESC, p2.ipt_pttype_id LIMIT 1)
LEFT JOIN hospcode hc ON hc.hospcode = NULLIF(ip.hospmain, '')
WHERE ${where}
  AND (i.finance_lock = 'Y' OR i.dchdate < '${IPD_LOCK_FROM}')
ORDER BY i.dchdate, i.an`;
const BY_RANGE = { opd: "d.debt_date BETWEEN ? AND ?", cancel: "c.cancel_datetime >= ? AND c.cancel_datetime < ?", ipd: "i.dchdate BETWEEN ? AND ?" };
// รายราย (params [vn|an, LEDGER_START]) ไม่ตั้งหนี้ก่อนวันเริ่มสมุด ; cancel สแกน rcpt_debt_cancel ทั้งตาราง (InnoDB เล็ก) เหมือนรายวัน
const BY_CASE = { opd: "d.vn = ? AND d.debt_date >= ?", cancel: "r.vn = ?", ipd: "i.an = ? AND i.dchdate >= ?" };

const COLS = "source, kind, ref, vn, an, patient_type, ref_date, entry_date, pttype, hipdata_code, hospmain, hospmain_chwpart, hospmain_type, account_code, amount, note";
// ON CONFLICT: set/cancel ซ้ำ (unique ar_ledger_once_uq) ไม่ลงซ้ำแม้หลุดการเทียบยอด
const INSERT_SQL = `INSERT INTO ar_ledger (${COLS}, sync_id)
SELECT ${COLS}, $2 FROM jsonb_to_recordset($1::jsonb) AS x(source text, kind text, ref text, vn varchar, an varchar, patient_type text,
  ref_date date, entry_date date, pttype text, hipdata_code text, hospmain text, hospmain_chwpart text, hospmain_type text, account_code text, amount numeric, note text)
ON CONFLICT (source, ref, kind) WHERE kind IN ('set', 'cancel') DO NOTHING
RETURNING source, kind`;
// ยอดของหนี้ (x = ทุกแถวของ (patient_type, ref) เดียวกับแถว set s): balance = ค่ารักษาเต็มของ source HOSxP (ไม่นับ diff),
//   diff = ส่วนต่างตามเพดาน/สัดส่วน (diff ของ source HOSxP), settled = ตัดหนี้แล้วด้วย source อื่น (stm/fwf/capitation/manual/arrears), touched = มีแถวของ source อื่น (รวม manual adjust)
//   total = คงเหลือทุก source รวม diff, agency_paid = รับชำระจากใบเสร็จของหน่วยงาน (planAgencyPaid ; ref PA- ไม่มีใน source ที่ใช้ SQL นี้)
const REF_AGG = `SUM(x.amount) FILTER (WHERE x.source = s.source AND x.kind <> 'diff') AS balance,
  COALESCE(SUM(x.amount) FILTER (WHERE x.source = s.source AND x.kind = 'diff'), 0) AS diff,
  bool_or(x.kind = 'cancel') AS cancelled,
  COALESCE(bool_or(x.source <> s.source AND x.kind IN ('settle', 'diff')), false) AS settled,
  bool_or(x.source <> s.source) AS touched,
  SUM(x.amount) AS total,
  bool_or(x.source = 'arrears') AS agency_paid`;
const SET_COLS = "s.source, s.ref, s.vn, s.an, s.patient_type, s.ref_date, s.pttype, s.hipdata_code, s.hospmain, s.hospmain_chwpart, s.hospmain_type, s.account_code";
// แถว set ของ ref + ยอดของหนี้ ; $3/$4 = ช่วง ref_date (IPD หา AN ที่หายไปจากผล) OPD ส่ง null
const STATES_SQL = `SELECT ${SET_COLS}, b.balance, b.diff, b.cancelled, b.settled, b.touched, b.total, b.agency_paid
FROM ar_ledger s
CROSS JOIN LATERAL (SELECT ${REF_AGG} FROM ar_ledger x WHERE x.patient_type = s.patient_type AND x.ref = s.ref) b
WHERE s.source = $1 AND s.kind = 'set' AND (s.ref = ANY($2::text[]) OR s.ref_date BETWEEN $3::date AND $4::date)`;
// ref ของหนี้ OPD ทุกตัว (รวมหนี้ย่อย) ของ vn
const VN_REFS_SQL = "SELECT ref, vn FROM ar_ledger WHERE source = 'rcpt_debt' AND kind = 'set' AND vn = ANY($1::varchar[])";
// ชุดเขียนลง ledger ทีละชุด: ถือ lock นี้ตลอด transaction ให้การกดพร้อมกันเรียงคิว ไม่ตั้งหรือปรับซ้ำ
const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('ar_ledger'))";
const CHUNK = 2000;
/** คอลัมน์ของ SyncLog เวลาเป็น "YYYY-MM-DD HH24:MI" เวลาไทย (session timezone) ; counts = ตัวนับล้วน, held = รายที่พัก (แถวเก่าไม่มี = null) */
export const LOG_COLS = `id, mode, range_start, range_end, counts - 'held' AS counts, counts->'held' AS held, requested_by,
  to_char(started_at, 'YYYY-MM-DD HH24:MI') AS started_at, to_char(finished_at, 'YYYY-MM-DD HH24:MI') AS finished_at, error`;
/**
 * รอบที่ใช้แสดงรายที่พัก (mergeHeld) จำกัดจำนวนแยกตามชนิด ดึงย้อนหลังหรือดึงรายรายจึงไม่บังรอบ 01:00
 * รายวัน = รอบที่สำเร็จล่าสุดเสมอแม้ไม่มีรายที่พัก (ไม่ย้อนไปรอบเก่ากว่าที่อาจแก้แล้ว) + รอบที่ใหม่กว่าซึ่งไม่สำเร็จ/ยังไม่มีผล ไม่เกิน 3 ; แต่ละส่วนไม่ซ้ำกัน
 * รวมรอบที่ไม่สำเร็จ เพราะรายของชุดที่บันทึกแล้วพักจริง (held.partial)
 */
export const HELD_RUNS_SQL = `WITH ok AS (
  SELECT id, mode, started_at, counts->'held' AS held FROM ar_sync_log
  WHERE mode = 'daily' AND finished_at IS NOT NULL AND error IS NULL
  ORDER BY started_at DESC, id DESC LIMIT 1
)
SELECT r.mode, to_char(r.started_at, 'YYYY-MM-DD HH24:MI') AS found_at, r.held, r.status FROM (
  SELECT id, mode, started_at, held, 'ok' AS status FROM ok
  UNION ALL
  (SELECT id, mode, started_at, counts->'held', CASE WHEN finished_at IS NULL THEN 'unfinished' ELSE 'failed' END FROM ar_sync_log
   WHERE mode = 'daily' AND (started_at, id) > (COALESCE((SELECT started_at FROM ok), '-infinity'), COALESCE((SELECT id FROM ok), 0))
   ORDER BY started_at DESC, id DESC LIMIT 3)
  UNION ALL
  (SELECT id, mode, started_at, counts->'held', CASE WHEN error IS NULL THEN 'ok' ELSE 'failed' END FROM ar_sync_log
   WHERE mode = 'backfill' AND finished_at IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT 20)
  UNION ALL
  (SELECT id, mode, started_at, counts->'held', CASE WHEN error IS NULL THEN 'ok' ELSE 'failed' END FROM ar_sync_log
   WHERE mode = 'case' AND finished_at IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT 20)
) r WHERE r.held IS NOT NULL OR r.mode = 'daily' ORDER BY r.started_at DESC, r.id DESC`;
/**
 * จำนวนครั้งที่ใบลูกหนี้ซึ่งยกเลิกใน HOSxP ลดหนี้ที่ตัดหรือปรับด้วยมือแล้ว รวม 31 วัน (นับเฉพาะรอบที่ลด รอบล่าสุดรอบเดียวจึงไม่พอ) ; แถวเก่าไม่มี key = 0
 * ใบเดียวนับซ้ำได้: หนี้หลักที่เป็น 0 (แยกเป็น CR ทั้งใบ) ไม่มีแถว cancel ถ้ายอดกลับมาจะลดและนับอีก ; ไม่ใช่จำนวนที่ยังไม่ได้แก้
 */
export const CANCEL_TOUCHED_SQL = `SELECT COALESCE(SUM((counts->>'opd_cancel_touched')::int), 0)::int AS n, to_char(MAX(started_at), 'YYYY-MM-DD HH24:MI') AS found_at
FROM ar_sync_log
WHERE started_at >= now() - interval '31 days' AND jsonb_typeof(counts->'opd_cancel_touched') = 'number'`;

/** ตัวนับเท่านั้น ; รายที่พักอยู่ใน counts.held ของฐาน แต่ LOG_COLS แยกเป็น SyncLog.held */
export type SyncCounts = Record<string, number>;
export type SyncLog = {
  id: string;
  mode: "daily" | "backfill" | "case";
  range_start: string;
  range_end: string;
  counts: SyncCounts;
  held: HeldLog | null;
  requested_by: string | null;
  started_at: string;
  finished_at: string | null;
  error: string | null;
};

/** กลุ่มสิทธิ, pttype -> กลุ่มสิทธิ และกติกาบัญชีจาก insight + รายการ hcode ใน CUP จาก HOSxP (hospcode_cup ~20 แถว) */
export async function loadRules(): Promise<AccountRules> {
  const [rights, pttypes, rules, cup] = await Promise.all([
    insightQuery<Right>("SELECT code, name, main_hcode, books_ar FROM ar_right"),
    insightQuery<{ pttype: string; right_code: string }>("SELECT pttype, right_code FROM ar_right_pttype"),
    insightQuery<AccountRule>("SELECT right_code, patient_type, loc, account_code, cap, debt_pct FROM ar_account_rule"),
    hisQuery<{ hospcode: string }>("SELECT hospcode FROM hospcode_cup"),
  ]);
  return { rights, pttypes: new Map(pttypes.map((p) => [p.pttype, p.right_code])), rules, cup: new Set(cup.map((c) => c.hospcode)) };
}

type RawState<T> = Omit<T, "balance" | "diff" | "total"> & { balance: string; diff: string; total: string };
const toState = <T,>(r: RawState<T>) => ({ ...r, balance: toCents(r.balance), diff: toCents(r.diff), total: toCents(r.total) }) as T;

async function loadStates(tx: InsightTx, source: Source, refs: string[], window?: { from: string; to: string }) {
  // โหลดหนี้ย่อยของ debt_id/AN มาด้วย (plan* ใช้ทุก ref)
  const rows = await tx<RawState<RefState>>(STATES_SQL, [source, refs.flatMap((r) => [r, ...subRefs(source === "ipt" ? "IP" : "OP", r)]), window?.from ?? null, window?.to ?? null]);
  return new Map(rows.map((r) => [r.ref, toState<RefState>(r)]));
}

/**
 * กันกลับรายการด้วย his เก่า: before = สมุดที่อ่านก่อนอ่าน his ยืนยันตาม AN ; AN ที่ไม่อยู่ใน rows และยอดใต้ lock ไม่เท่า before (รวม AN ที่เพิ่งมีหนี้)
 * คืออีกรอบเพิ่งลงไว้ จึงตัดออกจาก states รอบนี้ไม่กลับรายการ รอบถัดไปตรวจใหม่ (ไม่ใช่รายที่พัก) ; คืนจำนวนที่ตัดออก
 * ทุกงานเข้าคิว ar_sync แล้ว แต่ยังกันแอปรุ่นเก่าที่ไม่รู้จักคิวซึ่งอาจยังทำงานอยู่ตอน deploy
 */
function dropChanged(states: Map<string, RefState>, before: Map<string, RefState>, rows: HisIpd[]) {
  const found = new Set(rows.map((r) => r.an));
  const changed = (ref: string) => states.get(ref)?.balance !== before.get(ref)?.balance || states.get(ref)?.diff !== before.get(ref)?.diff;
  let n = 0;
  for (const an of states.keys()) if (!isSubRef(an) && !found.has(an) && [an, ...subRefs("IP", an)].some(changed)) {
    states.delete(an);
    n++;
  }
  return n;
}

// รับชำระของหน่วยงานที่ลงแล้ว ($1 เลขที่ลูกหนี้, $2 rcpno รวมที่ลงกับค้างชำระ PA-) และแถวยกเลิกของหนี้ ; entry_date = วันเดิมก่อนเลื่อนจากงวดปิด
const AGENCY_ROWS_SQL = `SELECT kind, ref, amount, rcpno, COALESCE(orig_entry_date, entry_date) AS entry_date FROM ar_ledger
WHERE (source = 'arrears' AND kind = 'settle' AND (ref = ANY($1::text[]) OR rcpno = ANY($2::text[])))
   OR (source = 'rcpt_debt' AND kind = 'cancel' AND ref = ANY($1::text[]))`;
// VN ($1) ที่ยังมีหนี้เรียกเก็บหน่วยงาน (สิทธิ $2) ที่ไม่ได้ยกเลิกหรือกลับรายการ (ยอดของ rcpt_debt ไม่เป็น 0 ; จ่ายแล้วก็ยังไม่เป็น 0 เพราะรับชำระอยู่ source arrears)
const AGENCY_VN_SQL = `SELECT vn FROM ar_ledger WHERE source = 'rcpt_debt' AND vn = ANY($1::varchar[]) AND pttype = ANY($2::text[]) GROUP BY vn HAVING SUM(amount) <> 0`;
const agencyPttypes = (rules: AccountRules) => [...rules.pttypes].flatMap(([pttype, right]) => (right === AGENCY_RIGHT ? [pttype] : []));
/** ใบเสร็จของหน่วยงานคู่กับใบลูกหนี้ที่ยกเลิก (อ่าน his ก่อนถือ lock) */
const agencyPays = async (col: "d.debt_id" | "d.vn", ids: string[], rules: AccountRules): Promise<HisAgencyPay[]> => {
  const pttypes = agencyPttypes(rules);
  return pttypes.length ? byChunks<HisAgencyPay>(ids, AGENCY_PAY_SQL(col, pttypes.length), pttypes) : [];
};
const agencyVns = async (tx: InsightTx, vns: string[], rules: AccountRules) =>
  new Set(vns.length ? (await tx<{ vn: string }>(AGENCY_VN_SQL, [vns, agencyPttypes(rules)])).map((r) => r.vn) : []);

/** คืนจำนวนแถวที่ลงจริง (ไม่นับที่ชน ON CONFLICT) */
async function insert(tx: InsightTx, entries: Entry[], syncId: string | null, counts: SyncCounts) {
  let n = 0;
  for (let i = 0; i < entries.length; i += CHUNK) {
    const rows = await tx<{ source: Source; kind: string }>(INSERT_SQL, [JSON.stringify(entries.slice(i, i + CHUNK)), syncId]);
    for (const r of rows) bump(counts, `${r.source === "rcpt_debt" ? "opd" : "ipd"}_${r.kind}`);
    n += rows.length;
  }
  return n;
}

const bump = (c: SyncCounts, k: string, n = 1) => (c[k] = (c[k] ?? 0) + n);

// visit ที่ admit แล้ว (ovst PK vn) ทีละ 1,000: loadCr ตัด CR และ recomputeLedger กลับรายการหนี้ OPD
const ADMITTED_SQL = (n: number) => `SELECT vn FROM ovst WHERE ${inList("vn", n)} AND an IS NOT NULL`;

/**
 * ยอด CR (สตางค์) ต่อ vn ของผู้ป่วยนอก = กองทุนย่อยที่ account_op เป็นบัญชี CR: HC_DRUG/INST จากรายการ HOSxP (กติกาเดียวกับ /admin/ar-funds ผ่าน loadSubfunds)
 *   + กติกาใน CR_SPLIT.rep จาก REP ล่าสุดของ vn (repOnlyCents ; ยังไม่มี REP = 0 จนกว่าจะนำเข้า แล้วรายวันอ่านซ้ำตาม lateRepVns)
 * อ่านตาม VN เสมอ (ไม่ส่ง range: loadSubfunds อ่าน opitemrece/ovstdiag ทีละ 1,000 VN ด้วย ix_vn) เพราะรายการ paidst 02 และ ovstdiag
 *   บางแถวลงวันต่างจาก visit (พบ −4 ถึง +316 วัน) การอ่านตามช่วงวันจึงไม่เห็น และรายวัน ย้อนหลัง รายราย recompute ได้ CR ไม่เท่ากัน
 * CR ที่เปลี่ยนหลังใบพ้นช่วงรายวัน 14 วันยังต้องดึงย้อนหลังหรือรายรายเหมือนเดิม
 * visit ที่ admit แล้ว (ovst.an) ไม่แยก เหมือนโปรแกรม Claim ; อ่าน his ก่อนถือ lock ; error = ทั้งรอบล้ม (ไม่ลงยอดผิดว่า CR เป็น 0)
 */
async function loadCr(vns: (string | null)[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const keys = [...new Set(vns.filter((vn) => vn !== null))];
  if (!keys.length) return out;
  const cr = (await loadFundRules()).filter((r) => r.account_op === CR_SPLIT.to);
  const fromRep = cr.filter((r) => CR_SPLIT.rep.includes(r.code));
  const codes = cr.filter((r) => !CR_SPLIT.rep.includes(r.code)).map((r) => r.code);
  if (codes.length)
    for (const [vn, funds] of await loadSubfunds("OP", keys, await loadLookups(), { codes }))
      out.set(vn, funds.reduce((sum, f) => sum + toCents(f.amount), 0));
  if (fromRep.length)
    for (const [vn, rep] of await latestRep("OP", keys)) {
      const n = fromRep.reduce((sum, r) => sum + repOnlyCents(r, cr, rep.fund_amounts, rep.sub_fund), 0);
      if (n) out.set(vn, (out.get(vn) ?? 0) + n);
    }
  for (const r of await byChunks<{ vn: string }>([...out.keys()], ADMITTED_SQL)) out.delete(r.vn);
  return out;
}

/**
 * VN ที่ REP ล่าสุด (UCS) จ่ายกองทุนใน CR_SPLIT.rep และรับบริการในช่วง rep ของ dailyWindows (ก่อนช่วง OPD ของรายวัน): รายวันอ่านทุกใบของ VN เหล่านี้ซ้ำ
 * เพราะ REP มาหลังใบพ้นช่วง 14 วัน ; อ่านตาม VN ไม่ขยายช่วงใบ ; REP_SQL เดียวกับ /admin/ar-funds
 * shortcut: REP ที่มาช้ากว่า DAILY_REP_DAYS หรือ REP ใหม่ที่ไม่จ่ายแล้ว (CR ต้องลด) รายวันไม่เห็น ต้องดึงย้อนหลังหรือรายราย (ทำก่อนตัดเหมาจ่ายและตัดหนี้อยู่แล้ว)
 */
async function lateRepVns(q: InsightTx, w: { from: string; before: string }): Promise<string[]> {
  if (w.from >= w.before) return [];
  const rules = (await loadFundRules()).filter((r) => r.account_op === CR_SPLIT.to && CR_SPLIT.rep.includes(r.code));
  const keys = [...new Set(rules.flatMap((r) => r.rep_keys))];
  if (!keys.length) return [];
  const rows = await q<{ vn: string; key: string; sub_fund: string[] | null }>(REP_SQL, [w.from, w.before, keys]);
  return [...new Set(rows.filter((x) => rules.some((r) => r.rep_keys.includes(x.key) && repSubFundOk(r.rep_sub_funds, x.sub_fund))).map((x) => x.vn))];
}

/** ยอด (สตางค์) ต่อ ref ย่อยของ AN ("<an>:CR" ค่าพาหนะส่งต่อ, "<an>:LENS" เลนส์) = กองทุนย่อยใน IP_CR_SPLIT.parts ของ loadSubfunds (opitemrece ตาม AN ด้วย ix_an) ; อ่าน his ก่อนถือ lock ; error = ทั้งรอบล้ม */
async function loadIpCr(ans: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!ans.length) return out;
  const suffix = new Map(IP_CR_SPLIT.parts.map((p) => [p.code, p.suffix]));
  for (const [an, funds] of await loadSubfunds("IP", [...new Set(ans)], await loadLookups(), { codes: [...suffix.keys()] }))
    for (const f of funds) out.set(`${an}${suffix.get(f.code)}`, toCents(f.amount));
  return out;
}
const debtAns = (rows: HisIpd[]) => rows.filter((r) => toCents(r.uc_money) > 0).map((r) => r.an);
/** ถือ advisory lock ของ ar_ledger ตลอด transaction (ตัดลูกหนี้ /fund/ar-settle และงานอื่นที่ไม่อยู่ในคิว ar_sync) */
export const locked = <T>(fn: (tx: InsightTx) => Promise<T>) => insightTransaction(async (tx) => (await tx(LOCK_SQL), fn(tx)));

/** ที่อ่านและเขียนสมุดของงานหนึ่งงาน: งานในคิวใช้ connection เดียวที่ถือคิวทั้งคู่ */
type Ledger = { query: InsightTx; locked: typeof locked };
/** hisQuery ไม่มี timeout: HOSxP ค้างแล้วงานต้องจบเอง ไม่งั้นคิวค้างจน restart */
const JOB_MS = 10 * 60_000;
/**
 * คิวเดียวของทุกงานที่อ่าน HOSxP แล้วเขียนสมุด (รายวัน ย้อนหลัง ดึงรายราย ยืนยันปรับสมุด) ถือตั้งแต่ก่อนอ่านครั้งแรกจนเขียนเสร็จ ไม่รอคิว (InsightBusyError)
 * ลำดับ lock: ar_sync แล้ว ar_ledger เสมอ ; ทุกคำสั่งที่เขียน (รวม ar_sync_log) และการอ่านสมุดผ่าน connection นี้ ห้ามใช้ insightQuery/locked ใน fn
 * (ยกเว้นอ่านกติกาใน loadRules/loadFundRules ซึ่งไม่เขียน) ; ห้ามเรียกซ้อนกัน งานในจะชนคิวของตัวเอง
 */
const queued = <T>(fn: (db: Ledger) => Promise<T>) =>
  insightExclusive("ar_sync", JOB_MS, (s) => fn({ query: s.query, locked: (run) => s.transaction(async (tx) => (await tx(LOCK_SQL), run(tx))) }));

/** คำตอบของ route เมื่องานไม่ได้เริ่มหรือหยุดกลางทางเพราะคิว (null = error อื่น) ; code "busy" = ยังไม่ได้ทำอะไร ลองใหม่ได้ (scripts/ar-sync-daily.mjs ลองใหม่เฉพาะ code นี้) */
export function queueError(e: unknown): Response | null {
  if (e instanceof InsightBusyError) return Response.json({ error: "มีการดึงยอดหรือปรับสมุดลูกหนี้ทำอยู่ รอให้เสร็จแล้วลองใหม่", code: "busy" }, { status: 409 });
  if (!(e instanceof InsightJobError)) return null;
  const why = e.reason === "timeout" ? `ใช้เวลาเกิน ${JOB_MS / 60_000} นาที` : "การเชื่อมต่อฐานข้อมูลหลุด";
  const saved = e.commitUnknown ? "ไม่ทราบว่ารายการชุดสุดท้ายบันทึกแล้วหรือไม่ และชุดก่อนหน้าอาจบันทึกแล้ว" : "ชุดที่ยังไม่เสร็จไม่ถูกบันทึก แต่ชุดก่อนหน้าอาจบันทึกแล้ว";
  return Response.json({ error: `${why} งานนี้หยุดแล้ว ${saved} ตรวจสมุดลูกหนี้ก่อนลองใหม่` }, { status: 503 });
}

/**
 * รายที่พักเข้าทะเบียน ar_case (/fund/ar-cases) ด้วย connection ของงาน ; ล้มไม่ทำให้รอบล้ม แต่ตั้ง counts.case_register_failed ให้ผลของรอบบอก
 * และ log แค่รหัส error ; inTx = อยู่ใน transaction ของรายราย จึงกันด้วย SAVEPOINT ; คิวหลุด/หมดเวลา (InsightJobError) = throw ตามเดิม
 */
async function registerHeld(q: InsightTx, held: HeldMap, counts: SyncCounts, inTx: boolean) {
  if (!held.size) return;
  try {
    if (inTx) await q("SAVEPOINT ar_case");
    await registerCases(q, heldItems(held.values()), "sync");
    if (inTx) await q("RELEASE SAVEPOINT ar_case");
  } catch (e) {
    if (e instanceof InsightJobError) throw e;
    if (inTx) await q("ROLLBACK TO SAVEPOINT ar_case");
    const code = (e as { code?: unknown }).code;
    console.error("ar-sync ar_case", typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : "error");
    counts.case_register_failed = 1;
  }
}

/** held = รายที่พักของชุดที่ COMMIT แล้วเท่านั้น */
type Job = { db: Ledger; syncId: string; today: string; counts: SyncCounts; held: HeldMap };
const addHeld = (held: HeldMap, found: HeldMap) => found.forEach((h, k) => held.set(k, h));

/** query A ของทุกใบของ VN (เหมือนดึงรายราย) ทีละ HIS_CHUNK */
async function slipsOf(vns: string[]): Promise<HisDebt[]> {
  const out: HisDebt[] = [];
  for (let i = 0; i < vns.length; i += HIS_CHUNK) {
    const part = vns.slice(i, i + HIS_CHUNK);
    out.push(...(await hisQuery<HisDebt>(OPD_DEBT_SQL(`d.vn IN (${Array(part.length).fill("?").join(", ")}) AND d.debt_date >= ?`), [...part, LEDGER_START])));
  }
  return out;
}

/** หน่วยงานจ่ายครบแล้ว HOSxP จึงยกเลิกใบ ไม่ใช่ใบที่หายไป */
const paidUp = (s?: RefState) => !!s?.agency_paid && !s.total;

type VnRef = { ref: string; vn: string };
/** known = ผล VN_REFS_SQL ของ VN ใน whole ที่อ่านก่อนอ่านใบจาก HOSxP */
type OpdPlan = { debts: HisDebt[]; whole: string[]; known: VnRef[]; cr: Map<string, number>; cancels: HisCancel[] };
/**
 * วางแผนและลงหนี้ OPD ใต้ lock ; whole = VN ที่ debts มีทุกใบจาก HOSxP และ cr โหลดแล้ว จึงนับหนี้ในสมุดที่ HOSxP ไม่คืนใบด้วย (ledgerSlips)
 * - VN ที่ไม่มีใบใน debts หรือ admit แล้วไม่นับเป็น whole (cr ไม่ได้โหลด ห้ามอ่านว่า CR เป็น 0)
 * - VN ที่ใต้ lock มีหนี้นอกเหนือจาก known (แอปรุ่นเก่าที่ไม่อยู่ในคิวเพิ่งตั้ง) ข้ามทั้ง VN รอบถัดไปตรวจใหม่ ; การตัดหนี้ระหว่างนั้นเห็นจาก states ใต้ lock
 * - ใบที่ย้ายไป VN อื่น (หนี้หลักในสมุดอยู่คนละ VN กับ HOSxP) ไม่วางแผนตามยอดหรือ VN ใหม่ แต่ยังกันส่วนแบ่ง CR ใน VN เดิมถ้า VN เดิมอยู่ใน whole
 * คืน n = แถวที่ลง, set = เลขที่ลูกหนี้ที่ตั้งใหม่, missing = หนี้ที่ยังมียอดแต่ HOSxP ไม่คืนใบ (ไม่ใช่ใบที่กำลังยกเลิกหรือย้าย VN), changed = VN ที่ข้าม
 *   moved = ใบจาก HOSxP ที่ ref ใดของหนี้อยู่คนละ VN
 */
async function postOpd(tx: InsightTx, p: OpdPlan, rules: AccountRules, today: string, syncId: string, counts: SyncCounts, held: HeldMap) {
  const live = new Set(p.debts.flatMap((d) => (d.an ? [] : [d.vn])));
  const whole = p.whole.filter((vn) => live.has(vn));
  const known = new Set(p.known.map((r) => r.ref));
  const cancelling = new Set(p.cancels.map((c) => String(c.debt_id)));
  const refs = whole.length ? (await tx<VnRef>(VN_REFS_SQL, [whole])).filter((r) => !isSubRef(r.ref)) : [];
  const changed = new Set(refs.flatMap((r) => (known.has(r.ref) ? [] : [r.vn])));
  const rows = p.debts.filter((d) => !changed.has(d.vn));
  const inLedger = new Set(refs.flatMap((r) => (changed.has(r.vn) || cancelling.has(r.ref) ? [] : [r.ref])));
  const states = await loadStates(tx, "rcpt_debt", [...new Set([...rows.map((d) => String(d.debt_id)), ...inLedger])]);
  const debts = rows.filter((d) => !otherVn(states.get(String(d.debt_id)), d.vn));
  const moved = new Set(rows.map((d) => [String(d.debt_id), d.vn]).filter(([ref, vn]) => [ref, ...subRefs("OP", ref)].some((r) => otherVn(states.get(r), vn))).map(([ref]) => ref));
  const gone = ledgerSlips(states, debts).filter((d) => inLedger.has(String(d.debt_id))); // เฉพาะ VN ใน whole: VN อื่นไม่ได้โหลด cr
  const entries = planOpd([...debts, ...gone], states, rules, today, p.cr, counts, held, cancelling);
  return {
    n: await insert(tx, entries, syncId, counts),
    set: entries.flatMap((e) => (e.kind === "set" && !isSubRef(e.ref) ? [e.ref] : [])),
    missing: gone.filter((d) => toCents(d.amount) !== 0 && !moved.has(String(d.debt_id)) && !paidUp(states.get(String(d.debt_id)))).length,
    changed: changed.size,
    moved: moved.size,
  };
}

/**
 * ใบในช่วง debt_date + ทุกใบของ VN ที่ต้องแบ่ง CR เพราะ CR เป็นยอดของทั้ง visit: VN ในช่วงที่ HOSxP มี CR หรือสมุดมีหนี้ :CR (CR อาจลดเป็น 0)
 * และ VN นอกช่วงที่ใบซึ่งถือ CR กำลังถูกยกเลิกแต่ยังมีใบอื่น หรือที่ REP เพิ่งจ่ายกองทุน CR (late จาก lateRepVns) ซึ่งอ่าน opitemrece เพิ่มตาม VN เหมือน loadCr ทุกครั้ง ; VN ที่ admit ไม่อ่านเพิ่ม
 * ใบนอกช่วงใช้กติกาเดียวกับใบในช่วงและรายราย (วันตั้งหนี้ = วันรับบริการ ไม่ใช่เดือนที่รัน) แต่การแยกหลัก/CR ขึ้นกับลำดับรอบได้ตามเงื่อนไขใน allowedSplit เท่านั้น
 * shortcut: VN เดิมของใบที่ย้ายออกซึ่ง HOSxP ไม่มีใบเหลือ ไม่อ่าน opitemrece เพิ่ม CR ที่คืนจากใบยกเลิกจึงขาดจน recompute (ไม่เกิน HOSxP แล้วนิ่ง)
 *   ใบที่ย้ายห้ามตัดหนี้ทั้งสอง VN อยู่แล้ว ; แก้เมื่อต้องปล่อยให้ตัดใบที่ย้ายได้
 */
async function syncOpd({ db, syncId, today, counts, held }: Job, w: { from: string; to: string }, rules: AccountRules, cancels: HisCancel[], late: string[] = []) {
  const ranged = await hisQuery<HisDebt>(OPD_DEBT_SQL(BY_RANGE.opd), [w.from, w.to]);
  bump(counts, "opd_rows", ranged.length);
  const cr = await loadCr(ranged.map((d) => d.vn));
  const inRange = new Set(ranged.map((d) => d.vn));
  const admitted = new Set(ranged.flatMap((d) => (d.an ? [d.vn] : [])));
  const inLedger = await db.query<VnRef>(VN_REFS_SQL, [[...inRange]]);
  const shared = new Set([...[...cr].flatMap(([vn, n]) => (n > 0 ? [vn] : [])), ...inLedger.flatMap((r) => (isSubRef(r.ref) ? [r.vn] : []))].filter((vn) => !admitted.has(vn)));
  const freed = new Set(late.filter((vn) => !inRange.has(vn)));
  const repReads = freed.size;
  for (const s of (await loadStates(db.query, "rcpt_debt", cancels.map((c) => String(c.debt_id)))).values())
    if (isSubRef(s.ref) && s.vn && !s.cancelled && s.balance > 0 && !inRange.has(s.vn)) freed.add(s.vn);
  const known = [...inLedger, ...(freed.size ? await db.query<VnRef>(VN_REFS_SQL, [[...freed]]) : [])];
  const slips = (await slipsOf([...shared, ...freed])).filter((d) => !(freed.has(d.vn) && d.an));
  const freedSlips = slips.filter((d) => freed.has(d.vn));
  const freedVns = [...new Set(freedSlips.map((d) => d.vn))];
  for (const [vn, n] of await loadCr(freedVns)) cr.set(vn, n);
  const seen = new Set(ranged.map((d) => String(d.debt_id)));
  const newer = new Set(slips.map((d) => String(d.debt_id))); // อ่านทีหลัง VN อาจเปลี่ยนแล้ว
  const outside = new Set([...newer].filter((ref) => !seen.has(ref)));
  const plan: OpdPlan = { debts: [...ranged.filter((d) => !shared.has(d.vn) && !newer.has(String(d.debt_id))), ...slips], whole: [...shared, ...freed], known, cr, cancels };
  const found: HeldMap = new Map();
  const { set, missing, changed, moved } = await db.locked((tx) => postOpd(tx, plan, rules, today, syncId, counts, found));
  addHeld(held, found);
  // นับหลัง COMMIT จำนวนล้วน: ใบนอกช่วงที่อ่านเพิ่ม, ที่ตั้งใหม่, VN ที่อ่าน opitemrece เพิ่ม, VN นอกช่วงที่ REP จ่าย AE (opd_rep_reads ก่อนตัดราย admit/ไม่มีใบ), ใบที่ HOSxP ไม่คืนแล้ว, VN ที่ข้ามเพราะสมุดเปลี่ยน, ใบที่อยู่คนละ VN กับสมุด
  const extra = { opd_extra_rows: outside.size, opd_outside_set: set.filter((ref) => outside.has(ref)).length, opd_cr_reads: freedVns.length, opd_rep_reads: repReads, opd_missing: missing, opd_changed: changed, opd_moved: moved };
  for (const [k, n] of Object.entries(extra)) if (n) bump(counts, k, n);
}

/** อ่านก่อน syncOpd (ใบที่กำลังจะยกเลิกไม่รับ CR) แต่ลงหลัง syncOpd ; ทีละชุด ≤31 วัน */
async function readCancels({ counts }: Job, w: { from: string; to: string }) {
  const out: HisCancel[][] = [];
  for (const c of chunkRange(w.from, w.to)) {
    const cancels = await hisQuery<HisCancel>(OPD_CANCEL_SQL(BY_RANGE.cancel), [c.from, addDays(c.to, 1)]);
    bump(counts, "cancel_rows", cancels.length);
    if (cancels.length) out.push(cancels);
  }
  return out;
}

/**
 * ลงใบลูกหนี้ที่ยกเลิกใต้ lock: ใบที่หน่วยงานจ่ายแล้ว (pays) ลงเป็นรับชำระ ที่เหลือยกเลิกหนี้
 * found = รายที่พักเพราะใบเสร็จไม่ตรง ; closed = หนี้ที่ลงในรอบนี้ (ไม่ใช่รายที่พักแล้ว)
 */
async function postCancels(tx: InsightTx, cancels: HisCancel[], pays: HisAgencyPay[], states: Map<string, RefState>, syncId: string, counts: SyncCounts, found: HeldMap) {
  const rows = pays.length ? await tx<AgencyRow>(AGENCY_ROWS_SQL, [pays.map((p) => String(p.debt_id)), pays.map((p) => p.rcpno)]) : [];
  const paid = planAgencyPaid(cancels, pays, states, rows, found);
  const plan = planCancels(cancels.filter((c) => !paid.handled.has(String(c.debt_id))), states);
  const n = await insert(tx, [...plan.entries, ...paid.reopen], syncId, counts);
  const receipts = await insertArrears(tx, paid.entries, syncId, {});
  if (receipts) bump(counts, "opd_agency_paid", receipts);
  return { n: n + receipts, skipped: plan.skipped, touched: plan.touched, closed: [...plan.entries, ...paid.entries].map(familyKey) };
}

async function syncCancels({ db, syncId, counts, held }: Job, chunks: HisCancel[][], rules: AccountRules) {
  for (const cancels of chunks) {
    const ids = [...new Set(cancels.map((x) => String(x.debt_id)))];
    const pays = await agencyPays("d.debt_id", ids, rules);
    const found: HeldMap = new Map();
    const { touched, closed } = await db.locked(async (tx) => {
      const posted = await postCancels(tx, cancels, pays, await loadStates(tx, "rcpt_debt", ids), syncId, counts, found);
      bump(counts, "cancel_skipped", posted.skipped);
      return posted;
    });
    if (touched) bump(counts, "opd_cancel_touched", touched); // นับหลัง COMMIT เหมือนรายที่พัก
    for (const k of closed) held.delete(k); // ยกเลิกในรอบเดียวกันแล้ว ไม่ใช่รายที่พัก (ยังนับใน opd_cancel_touched)
    addHeld(held, found);
  }
}

async function syncIpd({ db, syncId, today, counts, held }: Job, w: { from: string; to: string }, rules: AccountRules) {
  for (const c of chunkRange(w.from, w.to)) {
    const rows = await hisQuery<HisIpd>(IPD_SQL(BY_RANGE.ipd), [c.from, c.to]);
    bump(counts, "ipd_rows", rows.length);
    // หนี้ในช่วงนี้ที่วันจำหน่ายใน HOSxP ย้ายไปช่วงอื่นและยังเข้าเงื่อนไขตั้งหนี้ ต้องคงไว้ ไม่งั้น planIpd กลับรายการ
    const found = new Set(rows.map((r) => r.an));
    const missing = [...(await loadStates(db.query, "ipt", [], c)).keys()].filter((ref) => !isSubRef(ref) && !found.has(ref));
    // โหลดตาม AN ให้ครบทุก ref ของครอบครัวทั้งก่อนอ่าน his และใต้ lock แม้ ref_date ของหนี้ย่อยอยู่นอกช่วง (ปกติเท่าหนี้หลักเสมอ)
    const before = await loadStates(db.query, "ipt", missing);
    rows.push(...(await ipdByAn(missing)).filter((r) => r.dchdate >= LEDGER_START));
    const cr = await loadIpCr(debtAns(rows));
    const holds: HeldMap = new Map();
    await db.locked(async (tx) => {
      const states = await loadStates(tx, "ipt", [...rows.map((r) => r.an), ...missing], c);
      dropChanged(states, before, rows);
      await insert(tx, planIpd(rows, states, rules, c, today, cr, holds, counts), syncId, counts);
    });
    addHeld(held, holds);
  }
}

/**
 * ดึงยอดลง ledger หนึ่งครั้ง (หนึ่งแถวใน ar_sync_log) เขียนทีละชุด ≤31 วันใน transaction ของตัวเอง กดซ้ำได้ไม่ตั้งซ้ำ
 * - daily: OPD ย้อน 14 วันของ debt_date, ยกเลิกหนี้ตั้งแต่ sync รายวันที่สำเร็จล่าสุด −1 วัน, IPD ย้อน 120 วันของ dchdate
 * - backfill: หนึ่งเดือน (YYYY-MM)
 * วันตั้งหนี้ทุกโหมด: OPD = วันรับบริการ (ไม่ก่อน LEDGER_START), IPD = วันจำหน่าย ; ปรับปรุง/กลับรายการลงวันที่ sync
 * error กลางทาง: ชุดที่ commit แล้วคงอยู่ (กดใหม่ได้เพราะ idempotent) และบันทึก error ลง log
 * daily รันอัตโนมัติทุก 01:00 ผ่าน scripts/ar-sync-daily.mjs (systemd timer ใน deploy/)
 * ไม่ตัดหนี้ด้วย STM (ผู้ใช้เลือก 20 พ.ย. 2569 ให้ตัดเองที่ /fund/ar-settle) แถว stm ที่ตัดอัตโนมัติไปแล้วคงไว้
 * อยู่ในคิว ar_sync (queued) ; connection ที่ถือคิวหลุดหรือหมดเวลา = throw ไม่บันทึกผลด้วย connection อื่น แถว log จึงไม่มี finished_at
 */
export async function runSync(
  input: { mode: "daily" } | { mode: "backfill"; month: string },
  requestedBy: string | null,
): Promise<SyncLog> {
  const today = todayIso();
  const m = input.mode === "backfill" ? monthRange(input.month, today) : null;
  if (input.mode === "backfill" && !m) throw new RangeError("month ต้องเป็น YYYY-MM ตั้งแต่ 2025-10 ถึงเดือนปัจจุบัน");
  return queued(async (db) => {
    let windows: Omit<ReturnType<typeof dailyWindows>, "rep"> & { rep?: { from: string; before: string } };
    if (m) windows = { opd: m, cancel: m, ipd: m };
    else {
      const [last] = await db.query<{ day: string | null }>(
        "SELECT max(started_at)::date AS day FROM ar_sync_log WHERE mode = 'daily' AND finished_at IS NOT NULL AND error IS NULL",
      );
      windows = dailyWindows(today, last?.day ?? null);
    }
    const start = [windows.opd.from, windows.cancel.from, windows.ipd.from].sort()[0];
    const [{ id }] = await db.query<{ id: string }>(
      "INSERT INTO ar_sync_log (mode, range_start, range_end, requested_by) VALUES ($1, $2, $3, $4) RETURNING id",
      [input.mode, start, windows.opd.to, requestedBy],
    );
    const job: Job = { db, syncId: id, today, counts: {}, held: new Map() };
    const errors: string[] = [];
    // ผู้ป่วยในไม่ใช้ผลของผู้ป่วยนอก จึงทำต่อเมื่อผู้ป่วยนอกล้ม (ทั้งรอบยังไม่สำเร็จ) ; หลุด/หมดเวลา (InsightJobError) หยุดทั้งหมด
    const step = async (label: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        if (e instanceof InsightJobError) throw e;
        console.error("ar-sync", id, label, (e as Error).message);
        errors.push(`${label}: ${(e as Error).message}`);
      }
    };
    try {
      const rules = await loadRules();
      await step("ผู้ป่วยนอก", async () => {
        const cancels = await readCancels(job, windows.cancel);
        // ตั้งก่อนยกเลิก ให้หนี้ที่ตั้งและยกเลิกในรอบเดียวกันลดได้ทันที ; คนละ transaction ล้มระหว่างสองขั้นดู failedRunRule
        await syncOpd(job, windows.opd, rules, cancels.flat(), windows.rep ? await lateRepVns(db.query, windows.rep) : []);
        await syncCancels(job, cancels, rules);
      });
      await step("ผู้ป่วยใน", () => syncIpd(job, windows.ipd, rules));
      await step("ค้างชำระ", () => syncArrears(job, windows, rules, !m));
    } catch (e) {
      console.error("ar-sync", id, (e as Error).message);
      errors.push((e as Error).message);
    }
    const error = errors.length ? errors.join(" · ").slice(0, 500) : null;
    await registerHeld(db.query, job.held, job.counts, false);
    const [log] = await db.query<SyncLog>(
      `UPDATE ar_sync_log SET counts = $2, finished_at = now(), error = $3 WHERE id = $1
RETURNING ${LOG_COLS}`,
      [id, JSON.stringify({ ...job.counts, held: heldLog(job.held, error !== null) }), error],
    );
    return log;
  });
}

// หนี้ทั้งหมดของ VN/AN ใน ledger ($1 = source จากโค้ด, $2 = vn หรือ an): settled = มีแถวรับชำระ/ส่วนต่างแล้ว (STM, เงินรับล่วงหน้า fwf, เหมาจ่าย capitation, รับเงิน manual ; รวมรับบางส่วน)
//   booked = ยอดของ source HOSxP (เท่าคอลัมน์ "ลงสมุดแล้ว"), balance = คงเหลือทางบัญชีทุก source
//   diff ของ source HOSxP (เพดาน/สัดส่วนของกติกาบัญชี) ไม่ใช่การตัดหนี้ และไม่นับใน booked
const CASE_SQL = `SELECT COALESCE(bool_or(x.kind = 'settle' OR (x.kind = 'diff' AND x.source <> s.source)), false) AS settled,
  count(DISTINCT s.ref)::int AS debts,
  COALESCE(SUM(x.amount) FILTER (WHERE x.source = s.source AND x.kind <> 'diff'), 0) AS booked,
  COALESCE(SUM(x.amount), 0) AS balance
FROM ar_ledger s
JOIN ar_ledger x ON x.patient_type = s.patient_type AND x.ref = s.ref
WHERE s.kind = 'set' AND s.source = $1 AND (s.vn = $2 OR s.an = $2)`;
type CaseState = { settled: boolean; debts: number; booked: string; balance: string };

/** ตัดหนี้แล้ว (STM/fwf/รับเงิน) ดึงใหม่ไม่ได้ (route ตอบ 409) */
export class CaseSettledError extends Error {}
/** ผลของ POST /api/fund/ar-sync/case (บาท) held = เหตุที่พัก (VN หนึ่งมีได้หลายหนี้), changed = สมุดเปลี่ยนระหว่างอ่าน จึงยังไม่ลงรายการที่เปลี่ยน, ที่เหลือจาก checkCase */
/** debts = จำนวนหนี้สิทธิ (rcpt_debt/ipt) ของ VN/AN ในสมุด ; arrears = ค้างชำระของผู้ป่วยหลังลง (null = ไม่มี) ข้อความจาก caseOutcome */
export type CaseSyncResult = CaseCheck & {
  sync_id: string; counts: SyncCounts; entries: number; debts: number; booked: number; balance: number; held: HoldReason[]; arrears: ArrearsCase | null;
};

/**
 * ดึงใหม่รายราย (อยู่ในคิว ar_sync): อ่าน HOSxP ของ VN/AN เดียว แล้วลงส่วนต่างด้วย plan* เดียวกับรายวัน ใน transaction เดียวที่ถือ lock เดียวกัน กดซ้ำไม่ลงซ้ำ
 * ไม่พบทั้งใน HOSxP และ ledger = null ; ไม่ตัดหนี้ด้วย STM (ตัดเองที่ /fund/ar-settle)
 */
export const runCaseSync = (c: SyncCase, requestedBy: string | null) => queued((db) => caseSync(db, c, requestedBy));

async function caseSync(db: Ledger, c: SyncCase, requestedBy: string | null): Promise<CaseSyncResult | null> {
  const today = todayIso();
  const opd = "vn" in c;
  const id = opd ? c.vn : c.an;
  const source: Source = opd ? "rcpt_debt" : "ipt";
  const rules = await loadRules();
  const prior = opd ? new Map<string, RefState>() : await loadStates(db.query, source, [id]); // ต้องอ่านก่อน his (dropChanged)
  const known = opd ? await db.query<VnRef>(VN_REFS_SQL, [[id]]) : []; // ต้องอ่านก่อน his (postOpd)
  // อ่าน his ก่อนถือ lock เหมือนรายวัน
  const [debts, cancels, ipd, pays] = await Promise.all([
    opd ? hisQuery<HisDebt>(OPD_DEBT_SQL(BY_CASE.opd), [id, LEDGER_START]) : [],
    opd ? hisQuery<HisCancel>(OPD_CANCEL_SQL(BY_CASE.cancel), [id]) : [],
    opd ? [] : hisQuery<HisIpd>(IPD_SQL(BY_CASE.ipd), [id, LEDGER_START]),
    opd ? agencyPays("d.vn", [id], rules) : [],
  ]);
  const [cr, ipCr] = await Promise.all([loadCr(debts.map((d) => d.vn)), loadIpCr(debtAns(ipd))]);
  // ค้างชำระ: ทุกใบเสร็จ OK ของ vn/an (C2) จึงรู้ใบที่ยกเลิก ; HOSxP ไม่คืนแถว = ยอด 0 (ปรับหนี้ที่มีเป็น 0)
  const pt: PatientType = opd ? "OP" : "IP";
  const pa = await paHis(pt, [id]);
  const paHisRows = pa.length ? pa : [{ patient_type: pt, id, ref_date: null, pttype: null, paid_money: 0, rcpt_before: 0 }];
  const paReceipts = await byChunks<HisReceipt>([id], PA_RCPT_BY);
  return db.locked(async (tx) => {
    const [before] = await tx<CaseState>(CASE_SQL, [source, id]);
    if (before.settled) throw new CaseSettledError(`รายนี้ตัดหนี้แล้ว (STM, เงินรับล่วงหน้า, เหมาจ่าย หรือรับเงิน) ${SETTLED_SYNC} ${ADJUST_ADVICE}`);
    const paLedger = await paRows(tx, [arrearsRef(id)], []);
    const paAny = paLedger.length > 0 || pa.some((r) => arrearsOwed(r) > 0);
    if (!before.debts && !debts.length && !cancels.length && !ipd.length && !paAny) return null;
    const [{ id: syncId }] = await tx<{ id: string }>(
      "INSERT INTO ar_sync_log (mode, range_start, range_end, requested_by, case_ref) VALUES ('case', $1, $1, $2, $3) RETURNING id",
      [today, requestedBy, `${opd ? "OP" : "IP"}:${id}`],
    );
    const counts: SyncCounts = { [`${opd ? "opd" : "ipd"}_rows`]: debts.length + ipd.length };
    const held: HeldMap = new Map();
    let entries = 0;
    let changed = false;
    if (opd) {
      if (cancels.length) counts.cancel_rows = cancels.length;
      const posted = await postOpd(tx, { debts, whole: [id], known, cr, cancels }, rules, today, syncId, counts, held);
      entries += posted.n;
      changed = posted.changed > 0;
      // โหลด states ใหม่ ให้หนี้ที่เพิ่งตั้งในรอบนี้ยกเลิกได้ทันที (ลำดับเดียวกับรายวัน)
      // ใบยกเลิกของหนี้ที่อยู่ VN อื่นในสมุดให้รายวัน/backfill ลง เพราะ CASE_SQL ข้างบนตรวจว่าตัดแล้วเฉพาะหนี้ของ VN นี้
      const states = await loadStates(tx, source, cancels.map((x) => String(x.debt_id)));
      const found: HeldMap = new Map();
      const { n, touched, closed } = await postCancels(tx, cancels.filter((x) => !otherVn(states.get(String(x.debt_id)), id)), pays, states, syncId, counts, found);
      if (touched) counts.opd_cancel_touched = touched;
      entries += n;
      for (const k of closed) held.delete(k);
      addHeld(held, found);
    } else {
      // states จาก [an] ตรงๆ: AN ที่ไม่เข้าเงื่อนไขตั้งหนี้แล้ว (his ไม่คืนแถว) จึงกลับรายการได้
      const states = await loadStates(tx, source, [id]);
      changed = dropChanged(states, prior, ipd) > 0;
      entries += await insert(tx, planIpd(ipd, states, rules, { from: LEDGER_START, to: today }, today, ipCr, held, counts), syncId, counts);
    }
    const paEntries = paAny ? await insertArrears(tx, planArrears({ his: paHisRows, rows: paLedger, receipts: paReceipts, whole: new Set([arrearsRef(id)]), agency: opd ? await agencyVns(tx, [id], rules) : undefined }, today, held), syncId, counts) : 0;
    entries += paEntries;
    const paAfter = paAny ? await paRows(tx, [arrearsRef(id)], []) : [];
    const baht = (rows: ArrearsRow[]) => rows.reduce((n, r) => n + toCents(r.amount), 0) / 100;
    const rows: CaseRow[] = opd
      ? debts.map((d) => ({ ref: String(d.debt_id), amount: toCents(d.amount), admit: !!d.an, coverage: opdCoverage(d) }))
      : ipd.map((r) => ({ ref: r.an, amount: toCents(r.uc_money), admit: false, coverage: ipdCoverage(r) }));
    const cancelled = new Set(cancels.map((x) => String(x.debt_id)));
    const refs = opd ? (await tx<VnRef>(VN_REFS_SQL, [[id]])).map((r) => r.ref.split(":")[0]) : [id];
    const states = await loadStates(tx, source, [...new Set([...refs, ...rows.map((r) => r.ref), ...cancelled])]);
    const check = checkCase(
      { patient_type: opd ? "OP" : "IP", id, rows, cancelled, known: new Set(known.map((r) => r.ref)), held, changed }, [...states.values()], rules, counts,
    );
    const [after] = await tx<CaseState>(CASE_SQL, [source, id]);
    await registerHeld(tx, held, counts, true);
    await tx("UPDATE ar_sync_log SET counts = $2, finished_at = now() WHERE id = $1", [syncId, JSON.stringify({ ...counts, held: heldLog(held) })]);
    return {
      sync_id: syncId, counts, entries, debts: after.debts, booked: Number(after.booked), balance: Number(after.balance),
      held: [...new Set([...held.values()].map((h) => h.reason))], ...check,
      arrears: paAfter.length ? { entries: paEntries, booked: baht(paAfter.filter((r) => r.kind !== "settle")), balance: baht(paAfter) } : null,
    };
  });
}

// ทุกหนี้ใน ledger (แถว set ของ source HOSxP) พร้อมยอดของหนี้
const RECOMPUTE_SQL = `SELECT ${SET_COLS}, s.entry_date AS set_date, ${REF_AGG}
FROM ar_ledger s JOIN ar_ledger x ON x.patient_type = s.patient_type AND x.ref = s.ref
WHERE s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt')
GROUP BY s.id`;
// ที่ตั้งหน่วยบริการประจำของ OPD (hospcode PK) ค่าใน IN มาจาก ledger ส่งเป็น bind parameter
const HOSPCODE_SQL = (n: number) => `SELECT hospcode, chwpart, hospital_type_id FROM hospcode WHERE hospcode IN (${Array(n).fill("?").join(", ")})`;
const HIS_CHUNK = 500;
// ข้อมูลสิทธิในทุกแถวของหนี้ (คัดลอกจากแถว set) ให้ตรงกับที่คำนวณ
const COVERAGE_UPDATE_SQL = `UPDATE ar_ledger l SET pttype = x.pttype, hipdata_code = x.hipdata_code, hospmain = x.hospmain,
  hospmain_chwpart = x.hospmain_chwpart, hospmain_type = x.hospmain_type
FROM jsonb_to_recordset($1::jsonb) AS x(patient_type text, ref text, pttype text, hipdata_code text, hospmain text, hospmain_chwpart text, hospmain_type text)
WHERE l.patient_type = x.patient_type AND l.ref = x.ref
  AND (l.pttype, l.hipdata_code, l.hospmain, l.hospmain_chwpart, l.hospmain_type) IS DISTINCT FROM (x.pttype, x.hipdata_code, x.hospmain, x.hospmain_chwpart, x.hospmain_type)`;
const ACCOUNT_UPDATE_SQL = `UPDATE ar_ledger l SET account_code = x.account_code
FROM jsonb_to_recordset($1::jsonb) AS x(patient_type text, ref text, account_code text)
WHERE l.patient_type = x.patient_type AND l.ref = x.ref AND l.account_code IS DISTINCT FROM x.account_code
RETURNING l.id`;

/** มีการตัดหนี้ระหว่าง recompute อ่านข้อมูลกับได้ lock แผนจึงใช้ไม่ได้ (route ตอบ 409 ยังไม่ได้เขียนอะไร) */
export class RecomputeChangedError extends Error {}
/** ผลคำนวณบัญชีใหม่ (บาท) month = เดือนของวันตั้งหนี้ YYYY-MM */
export type RecomputeResult = {
  applied: boolean;
  /** ทุกคู่บัญชีเดิม -> ใหม่ (รวมที่ไม่เปลี่ยน) amount = ค่ารักษาเต็มคงค้าง (ไม่นับ diff) */
  moves: { month: string; from: string | null; to: string | null; refs: number; amount: number }[];
  /** diff ที่ลงเพิ่มต่อบัญชีใหม่ (ลบ = ลดลูกหนี้ตามเพดาน/สัดส่วน) */
  diffs: { month: string; account: string | null; n: number; amount: number }[];
  /** หนี้ของสิทธิที่ไม่ตั้งลูกหนี้ ที่กลับรายการ (amount = ยอดที่กลับ) */
  reversed: { refs: number; amount: number };
  /** หนี้ OPD ของ visit ที่ admit แล้ว ที่กลับรายการ (ADMIT_NOTE, รวมหนี้ CR) */
  admit_reversed: { refs: number; amount: number };
  /** ไม่มีกติกา คงบัญชีเดิม */
  no_rule: { refs: number; amount: number };
  /**
   * จำนวนครอบครัว (นับครั้งเดียว ไม่รวม held และ settled_no_account): ตัดแล้ว = บัญชี ข้อมูลสิทธิ ส่วนต่าง หรือการแยกต่างจากกติกา/HOSxP แต่คงเดิม
   * ปรับด้วยมืออย่างเดียว = คงการแยกเดิม (บัญชียังย้ายตามกติกา)
   */
  settled_skipped: number;
  /** ครอบครัวที่ตัดแล้วและมี ref ไม่มีบัญชี: ไม่เติมให้ รอการเงิน (ข้อ 21) ; แถวเหล่านี้ยังกันการปิดงวด ; อาจอยู่ใน held ด้วย */
  settled_no_account: number;
  /** หนี้ที่พักทั้งครอบครัว (holdFamily) ไม่มีรอบ sync จึงอยู่ในผลนี้เท่านั้น */
  held: HeldLog | null;
  /** หนี้ที่แยก/ปรับยอดไปหนี้ย่อย (OP .201 HC + INST -> .216, IP .202 ค่าพาหนะส่งต่อ / เลนส์ -> .217) refs = เลขที่ลูกหนี้ OP หรือ AN, amount = ยอดที่ย้ายเข้า (ลบ = ย้ายกลับ) */
  cr_split: { refs: number; amount: number };
  /** หนี้ที่ข้อมูลสิทธิ (สิทธิ IPD, ที่ตั้งหน่วยบริการประจำ) เปลี่ยนตาม HOSxP */
  coverage_updated: number;
  /** แถวที่ย้ายบัญชี และแถวที่ลงใหม่ (apply เท่านั้น) */
  rows_moved: number;
  rows_inserted: number;
};

const coverageKey = (s: RecomputeState) => [s.pttype, s.hipdata_code, s.hospmain, s.hospmain_chwpart, s.hospmain_type].join("|");
const str = (v: unknown) => (v == null || String(v).trim() === "" ? null : String(v).trim());
const round = (n: number) => Math.round(n * 100) / 100;

/** query C ตาม AN ; AN ที่ไม่เข้าเงื่อนไขตั้งหนี้ไม่มีในผล */
async function ipdByAn(ans: string[]): Promise<HisIpd[]> {
  const out: HisIpd[] = [];
  for (let i = 0; i < ans.length; i += HIS_CHUNK) {
    const part = ans.slice(i, i + HIS_CHUNK);
    out.push(...(await hisQuery<HisIpd>(IPD_SQL(`i.an IN (${Array(part.length).fill("?").join(", ")})`), part)));
  }
  return out;
}

/** ข้อมูลสิทธิจาก HOSxP: OPD = ที่ตั้งของหน่วยบริการประจำ (hospcode) ; IPD = สิทธิ an_stat + hospmain ของ ipt_pttype (query C) */
async function hisCoverage(states: RecomputeState[]) {
  const hospmains = [...new Set(states.flatMap((s) => (s.patient_type === "OP" && s.hospmain ? [s.hospmain] : [])))];
  const ans = states.flatMap((s) => (s.patient_type === "IP" && !isSubRef(s.ref) ? [s.ref] : []));
  const hosp = new Map<string, { chwpart: string | null; type: string | null }>();
  for (let i = 0; i < hospmains.length; i += HIS_CHUNK) {
    const part = hospmains.slice(i, i + HIS_CHUNK);
    for (const h of await hisQuery<{ hospcode: string; chwpart: string | null; hospital_type_id: string | number | null }>(HOSPCODE_SQL(part.length), part))
      hosp.set(h.hospcode, { chwpart: str(h.chwpart), type: str(h.hospital_type_id) });
  }
  const ipd = new Map((await ipdByAn(ans)).map((r) => [r.an, r]));
  return (s: RecomputeState): RecomputeState => {
    if (s.patient_type === "OP") {
      const h = s.hospmain ? hosp.get(s.hospmain) : undefined;
      return { ...s, hospmain_chwpart: h?.chwpart ?? null, hospmain_type: h?.type ?? null };
    }
    const r = ipd.get(s.an ?? s.ref); // หนี้ย่อยใช้ข้อมูลของ AN เดียวกัน ; ไม่เข้าเงื่อนไขตั้งหนี้แล้ว = คงข้อมูลเดิม
    return r
      ? { ...s, pttype: str(r.pttype), hipdata_code: str(r.hipdata_code), hospmain: str(r.hospmain), hospmain_chwpart: str(r.hospmain_chwpart), hospmain_type: str(r.hospmain_type) }
      : s;
  };
}

/** สรุปแผนเป็นยอดต่อเดือน/บัญชี ; frozenRights = ครอบครัวที่ตัดแล้วซึ่งข้อมูลสิทธิใน HOSxP ต่างไป (ไม่แก้) */
function summarize(plan: Recomputed[], apply: boolean, coverageUpdated: number, held: HeldMap, frozenRights: string[]): RecomputeResult {
  const out: RecomputeResult = {
    applied: apply, moves: [], diffs: [], reversed: { refs: 0, amount: 0 }, admit_reversed: { refs: 0, amount: 0 }, no_rule: { refs: 0, amount: 0 },
    settled_skipped: 0, settled_no_account: plan.filter((p) => p.noAccount).length, held: heldLog(held) ?? null, cr_split: { refs: 0, amount: 0 }, coverage_updated: coverageUpdated, rows_moved: 0, rows_inserted: 0,
  };
  const moves = new Map<string, RecomputeResult["moves"][number]>();
  const diffs = new Map<string, RecomputeResult["diffs"][number]>();
  const split = new Set<string>(); // AN เดียวมีหนี้ย่อยได้หลายตัว นับครั้งเดียว
  const skipped = new Set([...frozenRights, ...plan.flatMap((p) => (p.settledSkip ? [familyKey(p.state)] : []))]);
  for (const p of plan) if (p.noAccount) skipped.delete(familyKey(p.state));
  for (const k of held.keys()) skipped.delete(k);
  out.settled_skipped = skipped.size;
  for (const p of plan) {
    const month = p.state.set_date.slice(0, 7);
    const baht = p.state.balance / 100;
    const mk = `${month}|${p.state.account_code}|${p.to}`;
    const m = moves.get(mk) ?? { month, from: p.state.account_code, to: p.to, refs: 0, amount: 0 };
    moves.set(mk, { ...m, refs: m.refs + 1, amount: m.amount + baht });
    if (p.noRule) out.no_rule = { refs: out.no_rule.refs + 1, amount: out.no_rule.amount + baht };

    const subs = p.entries.filter((e) => isSubRef(e.ref) && (e.kind === "set" || e.kind === "adjust"));
    if (subs.length) {
      split.add(`${p.state.patient_type}:${p.state.an ?? p.state.ref}`);
      out.cr_split = { refs: split.size, amount: out.cr_split.amount + subs.reduce((sum, e) => sum + Number(e.amount), 0) };
    }
    const rev = p.entries.filter((e) => e.kind === "reverse");
    if (rev.length) {
      const k = rev[0].note === ADMIT_NOTE ? "admit_reversed" : "reversed";
      out[k] = { refs: out[k].refs + 1, amount: out[k].amount - rev.reduce((sum, e) => sum + Number(e.amount), 0) };
    }
    for (const e of p.entries.filter((x) => x.kind === "diff")) {
      const dk = `${month}|${e.account_code}`;
      const d = diffs.get(dk) ?? { month, account: e.account_code, n: 0, amount: 0 };
      diffs.set(dk, { ...d, n: d.n + 1, amount: d.amount + Number(e.amount) });
    }
  }
  out.moves = [...moves.values()].map((m) => ({ ...m, amount: round(m.amount) }));
  out.diffs = [...diffs.values()].map((d) => ({ ...d, amount: round(d.amount) }));
  out.reversed.amount = round(out.reversed.amount);
  out.admit_reversed.amount = round(out.admit_reversed.amount);
  out.no_rule.amount = round(out.no_rule.amount);
  out.cr_split.amount = round(out.cr_split.amount);
  return out;
}

/**
 * คำนวณบัญชีของทุกหนี้ใน ledger ใหม่ตามกติกาปัจจุบัน (ar_right/ar_account_rule) ; apply = false คือดูผลอย่างเดียว ไม่เขียน
 * apply: เติมข้อมูลสิทธิจาก HOSxP, ย้ายบัญชีทุกแถวของหนี้ (รวม stm/manual/fwf), ลง diff ตามเพดาน/สัดส่วนที่ขาด, แยก HC + INST ของ .201 และค่าพาหนะส่งต่อ / เลนส์ของ .202 เป็นหนี้ย่อย
 * และกลับรายการหนี้ของสิทธิที่ไม่ตั้งลูกหนี้และหนี้ OPD ของ visit ที่ admit แล้ว ลงวันเดียวกับแถว set ใน transaction เดียวที่ถือ lock ของ ar_ledger กดซ้ำได้
 * งวดที่ปิดแล้ว: trigger ar_ledger_period_guard ห้าม UPDATE แถวในงวดปิด ทั้งชุดจึง ROLLBACK
 * apply อยู่ในคิว ar_sync (ไม่มี dropChanged ของตัวเอง จึงพึ่งคิวกันงานอื่นเขียนระหว่างอ่าน HOSxP) ; ดูผลอย่างเดียวไม่เข้าคิว
 * ครอบครัวที่ตัดแล้ว (settledFamilies) คงบัญชี ข้อมูลสิทธิ ส่วนต่าง และหนี้ย่อยทุก ref ; การตัดหนี้ไม่อยู่ในคิว จึงตรวจซ้ำใต้ lock:
 *   ครอบครัวที่ตัดแล้วไม่เท่าตอนอ่าน = RecomputeChangedError ทั้งดูผลและยืนยัน ไม่ใช้ข้อมูลที่อ่านก่อนการตัด (ไม่อ่านใหม่เอง เพราะต้องถือ lock ระหว่างอ่าน his)
 */
export const recomputeLedger = (apply: boolean) =>
  apply ? queued((db) => recompute(db, true)) : recompute({ query: insightQuery, locked }, false);

async function recompute(db: Ledger, apply: boolean): Promise<RecomputeResult> {
  const rules = await loadRules();
  // อ่าน his ก่อนถือ lock (เหมือน sync) จากหนี้ที่มีตอนนี้ ; หนี้ที่ตั้งระหว่างนี้ไม่มีใน map จึงคงข้อมูลเดิม (OPD = ไม่พบที่ตั้ง)
  const current = (await db.query<RawState<RecomputeState>>(RECOMPUTE_SQL)).map((r) => toState<RecomputeState>(r));
  const fresh = await hisCoverage(current);
  const settledRead = settledFamilies(current);
  const opVns = [...new Set(current.flatMap((s) => (s.patient_type === "OP" && s.vn ? [s.vn] : [])))];
  const admitted = new Set((await byChunks<{ vn: string }>(opVns, ADMITTED_SQL)).map((r) => r.vn));
  // ยอด HC + INST ของหนี้ OPD ที่ลง .201 ตามกติกาปัจจุบัน (ตาม VN)
  const cr = await loadCr(current.map(fresh).filter((s) => s.patient_type === "OP" && !isSubRef(s.ref) && !s.cancelled && !admitted.has(s.vn ?? "") && resolve(s, rules).account_code === CR_SPLIT.from)
    .map((s) => s.vn));
  // ค่าพาหนะส่งต่อ / เลนส์ของหนี้ IP ที่ลง .202 ตามกติกาปัจจุบัน
  const ipCr = await loadIpCr(current.map(fresh).filter((s) => s.patient_type === "IP" && !isSubRef(s.ref) && !s.cancelled && resolve(s, rules).account_code === IP_CR_SPLIT.from)
    .map((s) => s.ref));
  return db.locked(async (tx) => {
    const before = (await tx<RawState<RecomputeState>>(RECOMPUTE_SQL)).map((r) => toState<RecomputeState>(r));
    const settled = settledFamilies(before);
    if (settled.size !== settledRead.size || [...settled].some((k) => !settledRead.has(k)))
      throw new RecomputeChangedError('มีการตัดหนี้ระหว่างคำนวณ ระบบหยุดแล้วและยังไม่ได้บันทึกอะไร กด "ดูผลก่อนปรับ" ใหม่');
    const states = before.map(fresh);
    const held: HeldMap = new Map();
    const plan = planRecompute(states, rules, cr, admitted, ipCr, held);
    const changed = states.filter((s, i) => coverageKey(s) !== coverageKey(before[i]));
    // รายที่ตัดแล้วและรายที่พักไม่เปลี่ยนข้อมูลสิทธิ (admit ที่ยังไม่ตัดยังย้ายบัญชีได้ ข้อมูลสิทธิจึงต้องตามบัญชี)
    const changedCoverage = changed.filter((s) => !settled.has(familyKey(s)) && (held.get(familyKey(s))?.reason ?? "admit") === "admit");
    const out = summarize(plan, apply, changedCoverage.length, held, changed.map(familyKey).filter((k) => settled.has(k)));
    if (!apply) return out;
    if (changedCoverage.length)
      await tx(COVERAGE_UPDATE_SQL, [JSON.stringify(changedCoverage.map(({ patient_type, ref, pttype, hipdata_code, hospmain, hospmain_chwpart, hospmain_type }) =>
        ({ patient_type, ref, pttype, hipdata_code, hospmain, hospmain_chwpart, hospmain_type })))]);
    const moved = plan.filter((p) => p.to !== p.state.account_code).map((p) => ({ patient_type: p.state.patient_type, ref: p.state.ref, account_code: p.to }));
    if (moved.length) out.rows_moved = (await tx(ACCOUNT_UPDATE_SQL, [JSON.stringify(moved)])).length;
    out.rows_inserted = await insert(tx, plan.flatMap((p) => p.entries), null, {});
    return out;
  });
}

// ---------- ลูกหนี้ค้างชำระของผู้ป่วย (planArrears ใน ledger.ts) ----------
// SQL ฝั่ง his ผ่าน prove-query แล้ว (3 ธ.ค. 2569) ห้ามเปลี่ยนโครงถ้าไม่ได้ prove ใหม่ ; rcpt_print.vn = VN (OP) หรือ AN (IP), ยกเลิก = status ABORT
// ยอดที่ต้องจ่าย (paid_money) = ผลรวมรายการ paidst 00/01/03 ใน opitemrece เพราะ vn_stat/an_stat.paid_money ค้างค่าเก่าเมื่อแก้รายการหรือสิทธิทีหลัง ; ไม่มีรายการเลยจึงใช้ paid_money (prove ใหม่ ธ.ค. 2569)
//   ช่วงวัน (A/B) ตัดรายที่ยอดเป็น 0 ออก หนี้เดิมในสมุดที่ยอดกลายเป็น 0 postArrears อ่านซ้ำด้วย A2/B2
// A ตั้งหนี้ OP ตามช่วง vstdate (≤ 1 เดือน) ; A2 ตาม vn ไม่กรอง (planArrears ตัดสิน admit/สิทธิ/ยอด)
const PA_OP_SQL = (where: string, admitted: string) => `SELECT v.vn, v.vstdate, v.pttype,
       ROUND(COALESCE((SELECT SUM(IF(x.paidst IN ('00','01','03'), x.sum_price, 0))
                       FROM opitemrece x FORCE INDEX (ix_vn) WHERE x.vn = v.vn), v.paid_money, 0), 2) AS paid_money,${admitted}
       COALESCE((SELECT SUM(r.total_amount) FROM rcpt_print r
                 WHERE r.vn = v.vn AND r.status = 'OK' AND r.bill_date <= v.vstdate), 0) AS rcpt_before
FROM vn_stat v
JOIN ovst o ON o.vn = v.vn
WHERE ${where}`;
const PA_OP_RANGE = PA_OP_SQL(`v.vstdate BETWEEN ? AND ?
  AND v.pttype <> '89'
  AND (o.an IS NULL OR o.an = '')
HAVING paid_money > 0`, "");
const PA_OP_BY = (n: number) => PA_OP_SQL(`v.vn IN (${Array(n).fill("?").join(", ")})`, "\n       (o.an IS NOT NULL AND o.an <> '') AS admitted,");
// B ตั้งหนี้ IP ตามช่วง dchdate (≤ 31 วัน) + i.finance_lock ให้ ipdDue ตัดสิน ; B2 ตาม an ไม่กรอง
const PA_IP_SQL = (where: string) => `SELECT a.an, a.dchdate, a.pttype,
       ROUND(COALESCE((SELECT SUM(IF(x.paidst IN ('00','01','03'), x.sum_price, 0))
                       FROM opitemrece x FORCE INDEX (ix_an) WHERE x.an = a.an), a.paid_money, 0), 2) AS paid_money, i.finance_lock,
       COALESCE((SELECT SUM(r.total_amount) FROM rcpt_print r
                 WHERE r.vn = a.an AND r.status = 'OK' AND r.bill_date <= a.dchdate), 0) AS rcpt_before
FROM an_stat a
JOIN ipt i ON i.an = a.an
WHERE ${where}`;
const PA_IP_RANGE = PA_IP_SQL(`a.dchdate BETWEEN ? AND ?
  AND a.pttype <> '89'
HAVING paid_money > 0`);
const PA_IP_BY = (n: number) => PA_IP_SQL(`a.an IN (${Array(n).fill("?").join(", ")})`);
// C ใบเสร็จที่ออกหลังวันของหนี้ตามช่วง bill_date ; C2 ทุกใบ OK ของ vn/an (planArrears กรองวันเอง)
const PA_RCPT_SQL = (where: string, order: string) => `SELECT r.vn AS ref, r.rcpno, r.bill_date, r.total_amount,
       CASE WHEN v.vn IS NOT NULL THEN 'OP' ELSE 'IP' END AS side
FROM rcpt_print r
LEFT JOIN vn_stat v ON v.vn = r.vn
LEFT JOIN an_stat a ON a.an = r.vn AND v.vn IS NULL
WHERE ${where}${order}`;
const PA_RCPT_RANGE = PA_RCPT_SQL(`r.bill_date BETWEEN ? AND ?
  AND r.status = 'OK'
  AND r.bill_date > COALESCE(v.vstdate, a.dchdate)`, "\nORDER BY r.bill_date, r.finance_number");
const PA_RCPT_BY = (n: number) => PA_RCPT_SQL(`r.vn IN (${Array(n).fill("?").join(", ")}) AND r.status = 'OK'`, "");
// D ใบเสร็จที่ยกเลิกตามวันยกเลิก (rcpt_abort ไม่มี index ราว 3,000 แถว) ; ยอดกลับรายการใช้ยอดที่สมุดลงไว้ (total_amount ถูกล้างเป็น 0)
const PA_ABORT_SQL = `SELECT ab.rcpno, ab.abort_date
FROM rcpt_abort ab
LEFT JOIN rcpt_print r ON r.rcpno = ab.rcpno
WHERE ab.abort_date BETWEEN ? AND ?`;
// ทุกแถว arrears ของ ref ที่ระบุ ($1), ของใบเสร็จ ($2) และหนี้ที่ ref_date อยู่ในช่วง ($3 patient_type, $4..$5 ; ไม่ใช้ส่ง null)
//   entry_date = วันเดิมก่อนเลื่อนจากงวดปิด (รับชำระ = วันที่ใบเสร็จ ใช้กันนับซ้ำเมื่อวันของหนี้เลื่อน)
const PA_ROWS_SQL = `SELECT kind, ref, vn, an, patient_type, ref_date, pttype, account_code, amount, rcpno, COALESCE(orig_entry_date, entry_date) AS entry_date FROM ar_ledger
WHERE source = 'arrears' AND ref IN (SELECT ref FROM ar_ledger WHERE source = 'arrears'
  AND (ref = ANY($1::text[]) OR rcpno = ANY($2::text[]) OR (kind = 'set' AND patient_type = $3 AND ref_date BETWEEN $4::date AND $5::date)))`;
// หนี้ค้างชำระที่คงเหลือไม่เป็น 0 และวันของหนี้ก่อนช่วงรายวัน ($1 OP, $2 IP)
const PA_OPEN_SQL = `SELECT s.patient_type, s.ref FROM ar_ledger s
WHERE s.source = 'arrears' AND s.kind = 'set' AND s.ref LIKE 'PA-%'
  AND ((s.patient_type = 'OP' AND s.ref_date < $1::date) OR (s.patient_type = 'IP' AND s.ref_date < $2::date))
  AND (SELECT SUM(x.amount) FROM ar_ledger x WHERE x.source = 'arrears' AND x.patient_type = s.patient_type AND x.ref = s.ref) <> 0
ORDER BY s.patient_type, s.ref`;
const PA_COLS = `${COLS}, rcpno`;
// ON CONFLICT ไม่ระบุ index: set ซ้ำ (ar_ledger_once_uq) และใบเสร็จ/กลับรายการซ้ำต่อ rcpno (ar_ledger_rcpno_uq) ไม่ลงซ้ำ
const PA_INSERT_SQL = `INSERT INTO ar_ledger (${PA_COLS}, sync_id)
SELECT ${PA_COLS}, $2 FROM jsonb_to_recordset($1::jsonb) AS x(source text, kind text, ref text, vn varchar, an varchar, patient_type text,
  ref_date date, entry_date date, pttype text, hipdata_code text, hospmain text, hospmain_chwpart text, hospmain_type text, account_code text, amount numeric, note text, rcpno text)
ON CONFLICT DO NOTHING
RETURNING kind, amount`;

/** คืนจำนวนแถวที่ลงจริง ; counts: arrears_set/adjust/receipt (รับชำระ)/receipt_void (กลับรายการใบที่ยกเลิก) */
async function insertArrears(tx: InsightTx, entries: ArrearsEntry[], syncId: string | null, counts: SyncCounts) {
  let n = 0;
  for (let i = 0; i < entries.length; i += CHUNK)
    for (const r of await tx<{ kind: string; amount: string }>(PA_INSERT_SQL, [JSON.stringify(entries.slice(i, i + CHUNK)), syncId])) {
      bump(counts, `arrears_${r.kind === "settle" ? (Number(r.amount) < 0 ? "receipt" : "receipt_void") : r.kind}`);
      n++;
    }
  return n;
}

type PaOp = { vn: string; vstdate: string; pttype: string | null; paid_money: number; rcpt_before: string; admitted?: number };
type PaIp = { an: string; dchdate: string | null; pttype: string | null; paid_money: number; rcpt_before: string; finance_lock: string | null };
const paOp = (r: PaOp): HisArrears => ({ patient_type: "OP", id: String(r.vn), ref_date: r.vstdate, pttype: r.pttype, paid_money: r.paid_money, rcpt_before: r.rcpt_before, admitted: r.admitted });
const paIp = (r: PaIp): HisArrears => ({ patient_type: "IP", id: String(r.an), ref_date: r.dchdate, pttype: r.pttype, paid_money: r.paid_money, rcpt_before: r.rcpt_before, finance_lock: r.finance_lock });
const paHis = (pt: PatientType, ids: string[]) =>
  pt === "OP" ? byChunks<PaOp>(ids, PA_OP_BY).then((rs) => rs.map(paOp)) : byChunks<PaIp>(ids, PA_IP_BY).then((rs) => rs.map(paIp));
const paRows = (q: InsightTx, refs: string[], rcpnos: string[], w?: { patient_type: PatientType; from: string; to: string }) =>
  q<ArrearsRow>(PA_ROWS_SQL, [refs, rcpnos, w?.patient_type ?? null, w?.from ?? null, w?.to ?? null]);
const idOf = (ref: string) => ref.slice(3);

type PaBatch = { his: HisArrears[]; receipts?: HisReceipt[]; aborts?: HisAbort[]; window?: { patient_type: PatientType; from: string; to: string }; whole?: Set<string> };
/**
 * อ่าน HOSxP ของชุดแล้วลงใต้ lock: หนี้ในสมุดของช่วงที่ his ไม่คืน อ่านซ้ำตาม vn/an (A2/B2) ; ref ที่จะตั้งใหม่อ่านทุกใบเสร็จ (C2) ให้ใบที่ออกก่อนตั้งหนี้ลงด้วย
 * คืนจำนวนต่อชนิด (นับหลัง COMMIT) และรายที่พัก ; ลำดับ: อ่านสมุด → อ่าน his → lock อ่านสมุดใหม่แล้ววางแผน (งานในคิว ar_sync เท่านั้นที่เขียน source นี้)
 */
async function postArrears(db: Ledger, b: PaBatch, rules: AccountRules, today: string, syncId: string | null) {
  const refsOf = (xs: { id?: string; ref?: string }[]) => xs.map((x) => arrearsRef(x.id ?? x.ref!));
  const before = await paRows(db.query, refsOf(b.his), [], b.window);
  const found = new Set(refsOf(b.his));
  const missing = [...new Set(before.filter((r) => r.kind === "set" && !found.has(r.ref)).map((r) => idOf(r.ref)))];
  const his = [...b.his, ...(b.window && missing.length ? await paHis(b.window.patient_type, missing) : [])];
  const known = new Set(before.filter((r) => r.kind === "set").map((r) => r.ref));
  const fresh = his.filter((r) => arrearsOwed(r) > 0 && !known.has(arrearsRef(r.id))).map((r) => r.id);
  const receipts = [...(b.receipts ?? []), ...(await byChunks<HisReceipt>(fresh, PA_RCPT_BY))];
  const held: HeldMap = new Map();
  const counts: SyncCounts = {};
  await db.locked(async (tx) => {
    const rows = await paRows(tx, [...refsOf(his), ...refsOf(receipts), ...(b.whole ?? [])], (b.aborts ?? []).map((a) => a.rcpno), b.window);
    const agency = await agencyVns(tx, [...his.map((r) => r.id), ...receipts.map((r) => r.ref)], rules);
    await insertArrears(tx, planArrears({ ...b, his, rows, receipts, agency }, today, held), syncId, counts);
  });
  return { counts, held };
}

/**
 * ค้างชำระของรอบรายวัน/ย้อนหลัง: OP ตามช่วง opd, IP ตามช่วง ipd (ชุดละ ≤31 วัน), แล้วใบเสร็จ (C) และใบยกเลิก (D) ตามช่วง opd
 * older (รายวัน) = หนี้ที่ยังมียอดแต่วันของหนี้พ้นช่วงแล้ว อ่านซ้ำตาม vn/an พร้อมทุกใบเสร็จแบบรายราย เพราะ HOSxP แก้สิทธิทีหลังได้ (01 → 53 หลัง 20 วัน)
 * - ต้องอยู่หลัง D: ใบที่ยกเลิกในช่วงกลับรายการลงวันยกเลิกแล้ว เหลือแต่ใบที่ D ไม่เคยเห็น ซึ่งลงวันนี้ (whole)
 * - vn/an ที่ HOSxP ไม่คืน คงยอดไว้และนับ (arrears_missing) เพราะแยกไม่ได้ว่าลบจริงหรืออ่านได้ไม่ครบ ; "ดึงใหม่" รายรายปรับเป็น 0 ได้
 * shortcut: หนี้ที่คงเหลือ 0 แล้วไม่อ่านซ้ำ ถ้า HOSxP แก้กลับหลังพ้นช่วงต้องดึงย้อนหลังหรือรายราย ; แก้เมื่อพบจริง
 */
async function syncArrears({ db, syncId, today, counts, held }: Job, w: { opd: { from: string; to: string }; ipd: { from: string; to: string } }, rules: AccountRules, older: boolean) {
  const add = (r: { counts: SyncCounts; held: HeldMap }) => {
    for (const [k, n] of Object.entries(r.counts)) bump(counts, k, n);
    addHeld(held, r.held);
  };
  for (const c of chunkRange(w.opd.from, w.opd.to)) {
    const his = (await hisQuery<PaOp>(PA_OP_RANGE, [c.from, c.to])).map(paOp);
    add(await postArrears(db, { his, window: { patient_type: "OP", ...c } }, rules, today, syncId));
  }
  for (const c of chunkRange(w.ipd.from, w.ipd.to)) {
    const his = (await hisQuery<PaIp>(PA_IP_RANGE, [c.from, c.to])).map(paIp);
    add(await postArrears(db, { his, window: { patient_type: "IP", ...c } }, rules, today, syncId));
  }
  for (const c of chunkRange(w.opd.from, w.opd.to)) {
    const receipts = await hisQuery<HisReceipt>(PA_RCPT_RANGE, [c.from, c.to]);
    const aborts = await hisQuery<HisAbort>(PA_ABORT_SQL, [c.from, c.to]);
    if (receipts.length || aborts.length) add(await postArrears(db, { his: [], receipts, aborts }, rules, today, syncId));
  }
  if (!older) return;
  const open = await db.query<{ patient_type: PatientType; ref: string }>(PA_OPEN_SQL, [w.opd.from, w.ipd.from]);
  for (const pt of ["OP", "IP"] as const) {
    const ids = open.flatMap((r) => (r.patient_type === pt ? [idOf(r.ref)] : []));
    for (let i = 0; i < ids.length; i += HIS_CHUNK) {
      const part = ids.slice(i, i + HIS_CHUNK);
      const his = await paHis(pt, part);
      const found = [...new Set(his.map((r) => r.id))];
      const receipts = await byChunks<HisReceipt>(found, PA_RCPT_BY);
      add(await postArrears(db, { his, receipts, whole: new Set(found.map(arrearsRef)) }, rules, today, syncId));
      if (found.length < part.length) bump(counts, "arrears_missing", part.length - found.length);
    }
  }
}

// ---------- เทียบหนี้ที่จะทวงกับ HOSxP (/api/fund/ar-dunning/issue) อ่านอย่างเดียว ไม่ลงสมุด ----------
type DunDebt = { source: string; patient_type: PatientType; ref: string; vn: string | null; an: string | null };
type DebtsHis = { pa: HisArrears[]; receipts: HisReceipt[]; slips: HisDebt[]; cancelled: Set<string>; ipd: HisIpd[] };
/** ledger/his เป็นบาท ; ค้างชำระ = คงเหลือในสมุด กับยอดที่ต้องจ่ายหักใบเสร็จ OK ทุกใบ, ใบลูกหนี้/หนี้ IP = ยอดตั้งในสมุด กับยอดใน HOSxP ; his null = HOSxP ไม่คืนรายการ */
export type StaleDebt = { reason: "mismatch" | "missing" | "changed"; ledger: number; his: number | null };

/** อ่าน HOSxP ของหนี้ที่จะทวง (ก่อนถือ lock) ; error = ผู้เรียกห้ามออกหนังสือ */
export async function readDebts(debts: DunDebt[]): Promise<DebtsHis> {
  const ids = (source: string, pt: PatientType) =>
    [...new Set(debts.flatMap((d) => (d.source === source && d.patient_type === pt ? [(pt === "OP" ? d.vn : d.an)!] : [])))];
  const vns = ids("arrears", "OP"), ans = ids("arrears", "IP"), slipVns = ids("rcpt_debt", "OP");
  const [op, ip, receipts, slips, cancels, ipd] = await Promise.all([
    paHis("OP", vns), paHis("IP", ans), byChunks<HisReceipt>([...vns, ...ans], PA_RCPT_BY), slipsOf(slipVns),
    Promise.all(slipVns.map((vn) => hisQuery<HisCancel>(OPD_CANCEL_SQL(BY_CASE.cancel), [vn]))), ipdByAn(ids("ipt", "IP")),
  ]);
  return { pa: [...op, ...ip], receipts, slips, cancelled: new Set(cancels.flat().map((c) => String(c.debt_id))), ipd };
}

/**
 * หนี้ (key "OP|ref") ที่ห้ามใส่ในหนังสือ: ยอดที่จะพิมพ์ (balance) ไม่เท่าสมุดตอนนี้ (changed), HOSxP ไม่คืนรายการ (missing) หรือสมุดไม่ตรงกับ HOSxP (mismatch)
 * - ค้างชำระ: planArrears แบบดึงใหม่รายราย (ทุกใบเสร็จ) แต่ไม่ลง ; มีแถวที่จะลงหรือพัก = ไม่ตรง ; ไม่ส่ง agency จึงเทียบ VN ที่มีหนี้หน่วยงานด้วย
 *   (sync ข้าม VN เหล่านั้น ถ้าข้ามที่นี่ด้วยจะกลายเป็น "ตรง" ทั้งที่ไม่ได้เทียบ) ; และคงเหลือต้องเท่ายอดที่ต้องจ่าย − ใบเสร็จ OK ทุกใบ
 *   เพราะ planArrears มีใบที่ลงรับซ้ำไม่ได้ (ยกเลิกแล้วกลับเป็น OK, วันของหนี้เลื่อนเร็วขึ้น) ผู้ป่วยจ่ายแล้วแต่สมุดยังค้าง
 * - ใบลูกหนี้ (16/44 ที่หน่วยงานไม่จ่าย): ใบต้องยังไม่ยกเลิก ไม่ admit และยอดเท่ายอดตั้ง ; IP เทียบ uc_money ที่ยังเข้า ipdDue
 */
export async function staleDebts(tx: InsightTx, debts: (DunDebt & { balance: string | number })[], his: DebtsHis, today: string): Promise<Map<string, StaleDebt>> {
  const out = new Map<string, StaleDebt>();
  const check = (d: (typeof debts)[number], total: number, ledger: number, amount: number | null, same: boolean) => {
    const reason = total !== toCents(d.balance) ? "changed" : amount === null ? "missing" : same ? null : "mismatch";
    if (reason) out.set(`${d.patient_type}|${d.ref}`, { reason, ledger: ledger / 100, his: amount === null ? null : amount / 100 });
  };
  const sum = (xs: { ref: string; amount: string | number }[], ref: string) => xs.reduce((n, x) => n + (x.ref === ref ? toCents(x.amount) : 0), 0);

  const pa = debts.filter((d) => d.source === "arrears");
  const refs = pa.map((d) => d.ref);
  const rows = refs.length ? await paRows(tx, refs, []) : [];
  const held: HeldMap = new Map();
  const plan = planArrears({ his: his.pa, rows, receipts: his.receipts, whole: new Set(refs) }, today, held);
  const paid = his.receipts.map((r) => ({ ref: arrearsRef(r.ref), amount: r.total_amount }));
  for (const d of pa) {
    const total = sum(rows, d.ref);
    const r = his.pa.find((x) => arrearsRef(x.id) === d.ref);
    const owed = r ? arrearsOwed({ ...r, rcpt_before: sum(paid, d.ref) / 100 }) : null;
    check(d, total, total, owed, owed === total && !held.has(familyKey(d)) && !plan.some((e) => e.ref === d.ref));
  }
  for (const source of ["rcpt_debt", "ipt"] as const) {
    const mine = debts.filter((d) => d.source === source);
    if (!mine.length) continue;
    const states = await loadStates(tx, source, mine.map((d) => d.ref));
    for (const d of mine) {
      const booked = [d.ref, ...subRefs(d.patient_type, d.ref)].reduce((n, ref) => n + (states.get(ref)?.balance ?? 0), 0);
      const slip = his.slips.find((s) => String(s.debt_id) === d.ref);
      const admission = his.ipd.find((r) => r.an === d.an);
      const amount = source === "ipt" ? (admission ? toCents(admission.uc_money) : null)
        : his.cancelled.has(d.ref) || slip?.an ? 0 : slip ? toCents(slip.amount) : null;
      check(d, states.get(d.ref)?.total ?? 0, booked, amount, amount === booked);
    }
  }
  return out;
}
