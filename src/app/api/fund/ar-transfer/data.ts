import "server-only";
import { insightQuery, type InsightTx } from "@/lib/db";
import { formatBaht } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { lockHistory, receiptError } from "../ar-gl/receipt/sql";
import { ANYWHERE, anywhereSql, fyStartOf, isAnywhere } from "../ar-capitation/capitation";
import { keyLabels, lateFund } from "../ar-settle/settle";
import { loadPeriod, loadRepStates, replacedSql } from "../ar-settle/sql";
import { LEDGER_START } from "../ar-sync/ledger";
import { fiscalYearOf, parseFiscalYear } from "../uc-dashboard/dashboard";
import { CAP_LATE_ACCOUNT, LATE_ACCOUNT, PRIOR_YEAR_ACCOUNT, RECALL_ACCOUNT, exportBatch, fundOfKey, ipPeriod, isIpAppeal, keyBudgetYear, mapKey, receiptBatches, settleRef, type DebtorRule, type FundMapEntry, type FundSide, type PendingLine, type ReceiptBatch, type UsedReceipt } from "./transfer";

/** การยกเลิกรายการที่นำกลับแล้ว (cancel_history) ; receipt_* = ใบเสร็จที่มีอยู่ตอนยกเลิก เวลาเป็น ISO เวลาไทย */
export type CancelRecord = {
  cancelled_by: string; cancelled_at: string; cancel_reason: string;
  receipt_no: string | null; receipt_date: string | null; received_by: string | null; received_at: string | null;
  restored_by: string; restored_at: string; restore_reason: string;
  /** ยอดก่อนและหลังนำกลับ (บาท) ; รายการเก่าในประวัติไม่มีช่องเหล่านี้ ; smt = null คือเพิ่มเอง */
  amount?: number; smt_amount?: number | null; new_amount?: number; new_smt_amount?: number | null;
};
/** การยกเลิกการรับหนึ่งครั้ง (unreceive_history) ; ไม่มี receipt_date = ยกเลิกก่อนมีประวัติ (migration 202612011550) ไม่รู้ใบเสร็จ */
export type UnreceiveRecord = {
  receipt_no?: string | null; receipt_date?: string; received_by?: string; received_at?: string;
  unreceived_by: string; unreceived_at: string; unreceive_reason: string;
};
/** การยืนยันว่าแถวถูกแทนที่ล้างหรือเปลี่ยนแล้ว (replace_history) */
export type ReplaceRecord = {
  replacement_id: string | number; replaced_by: string; replaced_at: string; replace_reason: string;
  cleared_by: string; cleared_at: string; clear_reason: string;
};
/** การยืนยันปัจจุบัน ; active = แถวที่มาแทน (หรือแถวที่แทนต่อกันไป) ยังไม่ยกเลิก จึงไม่กันการตัดหนี้ */
export type Replacement = {
  id: string; transfer_date: string; batch: string; amount: number; active: boolean;
  replaced_by: string; replaced_at: string; replace_reason: string;
};
/** pending = รอออกใบเสร็จ, received = รับแล้ว (receipt_date ไม่ NULL) */
export type TransferStatus = "pending" | "received" | "cancelled";
export type TransferRow = {
  id: string;
  source: "smt" | "manual";
  transfer_date: string;
  ref_doc_no: string | null;
  /** ปีงบ พ.ศ. ของงบ (mouGrpCode ของ SMT) ; manual = null */
  budget_year: number | null;
  fund_key: string | null;
  fund_name: string | null;
  account_code: string;
  account_name: string | null;
  /** บัญชีลูกหนี้ที่ตัดด้วย STM: ไม่ลงสมุดรายวัน (เงินก้อนนี้ลงตอนตัดรายตัวด้วย STM) ใช้กระทบยอดเท่านั้น */
  stm: boolean;
  amount: number;
  smt_amount: number | null;
  /** การเงินแก้ยอดจาก SMT (amount ≠ smt_amount) */
  edited: boolean;
  note: string | null;
  status: TransferStatus;
  /** batchNo ของชุดโอน SMT (จาก smt_key) ; manual = null */
  batch: string | null;
  receipt_no: string | null;
  /** วันที่ใบเสร็จ = วันลงบัญชี ; null = รอออกใบเสร็จ */
  receipt_date: string | null;
  received_by: string | null;
  received_at: string | null;
  /** ใบเสร็จของชุดโอนที่แถวนี้อยู่ พร้อมจำนวนและยอดทุกแถว ; null = ไม่ใช่แถว SMT ที่รับแล้ว */
  receipt_batch: ReceiptBatch | null;
  unreceived_by: string | null;
  unreceived_at: string | null;
  unreceive_reason: string | null;
  unreceive_history: UnreceiveRecord[];
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  cancel_history: CancelRecord[];
  /** แถวยกเลิกที่ admin ยืนยันว่าถูกแทนแล้ว ; null = ยังไม่ยืนยัน */
  replacement: Replacement | null;
  replace_history: ReplaceRecord[];
};
export type FundMapRow = { fund_key: string; side: FundSide; fund_name: string | null; smt_account_name: string | null; account_code: string | null; ignore: boolean; updated_by: string | null };
/** stm = ar_account.settles_by_stm (ไม่ลงสมุดรายวัน) */
export type AccountOption = { code: string; name: string; stm?: boolean };

// shortcut: อ่าน cancel_history/unreceive_history และคอลัมน์ replace* ผ่าน to_jsonb ให้หน้าใช้ได้ก่อนรัน migration 202612011540/1550/1600, รันครบทุกฐานแล้วเปลี่ยนเป็นชื่อคอลัมน์
const ROWS_SQL = `SELECT id::text AS id, source, smt_key, transfer_date, ref_doc_no, fund_key, fund_name, account_code, amount, smt_amount, note,
  created_by, to_char(created_at, 'YYYY-MM-DD HH24:MI') AS created_at, updated_by, to_char(updated_at, 'YYYY-MM-DD HH24:MI') AS updated_at,
  cancelled_by, to_char(cancelled_at, 'YYYY-MM-DD HH24:MI') AS cancelled_at, cancel_reason,
  NULLIF(split_part(smt_key, '|', 3), '') AS batch, receipt_no, receipt_date, received_by, to_char(received_at, 'YYYY-MM-DD HH24:MI') AS received_at,
  unreceived_by, to_char(unreceived_at, 'YYYY-MM-DD HH24:MI') AS unreceived_at, unreceive_reason,
  COALESCE(to_jsonb(t)->'cancel_history', '[]'::jsonb) AS cancel_history,
  COALESCE(to_jsonb(t)->'unreceive_history', '[]'::jsonb) AS unreceive_history,
  COALESCE(to_jsonb(t)->'replace_history', '[]'::jsonb) AS replace_history,
  (SELECT jsonb_build_object('id', r.id::text, 'transfer_date', r.transfer_date, 'batch', split_part(r.smt_key, '|', 3), 'amount', r.amount,
     'replaced_by', to_jsonb(t)->>'replaced_by', 'replaced_at', to_jsonb(t)->>'replaced_at', 'replace_reason', to_jsonb(t)->>'replace_reason', 'active', ${replacedSql("t")})
   FROM ar_transfer r WHERE r.id = (to_jsonb(t)->>'replacement_id')::bigint) AS replacement
FROM ar_transfer t WHERE transfer_date BETWEEN $1 AND $2`;
// ยอดรับต่อบัญชี: รับแล้วตามวันที่ใบเสร็จในปีงบ $1..$2 + รอออกใบเสร็จทุกปีงบ (ไม่ยกเลิก)
const SUMMARY_SQL = `SELECT account_code, receipt_date, amount FROM ar_transfer
WHERE cancelled_at IS NULL AND (receipt_date BETWEEN $1 AND $2 OR receipt_date IS NULL)`;
// รอออกใบเสร็จทุกปีงบ ; batch = batchNo ใน smt_key (ช่องที่ 3) ; batch_receipt_no = ใบเสร็จของแถวอื่นในชุดเดียวกันที่รับแล้ว
const PENDING_SQL = `SELECT t.id::text AS id, t.source, t.transfer_date, NULLIF(split_part(t.smt_key, '|', 3), '') AS batch, t.ref_doc_no, t.fund_name, t.account_code, t.amount,
  (SELECT max(r.receipt_no) FROM ar_transfer r WHERE r.source = 'smt' AND t.source = 'smt' AND r.transfer_date = t.transfer_date
     AND split_part(r.smt_key, '|', 3) = split_part(t.smt_key, '|', 3) AND r.receipt_date IS NOT NULL AND r.cancelled_at IS NULL) AS batch_receipt_no
FROM ar_transfer t WHERE t.cancelled_at IS NULL AND t.receipt_date IS NULL
ORDER BY t.transfer_date, t.id`;
// เรียงตามแถว ALL ของกองทุน: ยังไม่จับคู่ขึ้นก่อน แล้วที่จับคู่แล้ว ที่ไม่ใช้ไว้ท้าย ; แถว OP/IP ต่อท้าย ALL ของกองทุนเดียวกัน
const FUNDS_SQL = `SELECT m.fund_key, m.side, m.fund_name, m.smt_account_name, m.account_code, m.ignore, m.updated_by
FROM ar_transfer_fund_map m JOIN ar_transfer_fund_map a ON a.fund_key = m.fund_key AND a.side = 'ALL'
ORDER BY (a.account_code IS NULL AND NOT a.ignore) DESC, a.ignore, m.fund_key, m.side <> 'ALL', m.side = 'IP'`;
type DbRow = Omit<TransferRow, "amount" | "smt_amount" | "edited" | "status" | "account_name" | "stm" | "budget_year" | "receipt_batch"> & { smt_key: string | null; amount: string; smt_amount: string | null };

const fyRange = (fy: number) => [`${fy - 544}-10-01`, `${fy - 543}-09-30`];
export const loadSummaryRows = (fy: number) => insightQuery<{ account_code: string; receipt_date: string | null; amount: string }>(SUMMARY_SQL, fyRange(fy));
export const loadPending = () => insightQuery<PendingLine>(PENDING_SQL);

/** ?fy= (ไม่ส่ง = ปีงบปัจจุบัน) ; null = ไม่ถูกต้อง */
export function parseFy(params: URLSearchParams): number | null {
  const current = fiscalYearOf(todayIso());
  const raw = params.get("fy");
  return raw ? parseFiscalYear(raw, current) : current;
}

export const loadFunds = () => insightQuery<FundMapRow>(FUNDS_SQL);

/** บัญชีที่เลือกได้: ผังบัญชีลูกหนี้ (ar_account) + บัญชีงบปีก่อน/เงินเรียกคืน/เงินที่มาหลังตัดหนี้/เหมาจ่ายติดลบหลังตัด + บัญชีที่ SMT แนะนำ (ชื่อจาก SMT) + บัญชีที่จับคู่ใน mapping */
export async function loadAccounts(funds: FundMapRow[]): Promise<AccountOption[]> {
  const out = new Map([PRIOR_YEAR_ACCOUNT, RECALL_ACCOUNT, LATE_ACCOUNT, CAP_LATE_ACCOUNT, ...(await insightQuery<AccountOption>("SELECT code, name, settles_by_stm AS stm FROM ar_account"))].map((a) => [a.code, a]));
  // ชื่อจาก SMT เป็นชื่อของบัญชีใน fund_key เท่านั้น ใช้กับบัญชีที่จับคู่ต่างจากนั้นไม่ได้
  const named = [...funds.map((f) => [f.fund_key.split("|")[1], f.smt_account_name]), ...funds.map((f) => [f.account_code, null])];
  for (const [code, name] of named) {
    if (code && /^\d{10}\.(\d{3}|\d{5})$/.test(code) && !out.has(code)) out.set(code, { code, name: name ?? "" });
  }
  return [...out.values()].sort((a, b) => a.code.localeCompare(b.code));
}

/** mapping ทุกกองทุน คีย์ด้วย mapKey (planImport, receiveAccount) อ่านใน transaction ของผู้เรียก */
export async function loadFundMap(tx: InsightTx): Promise<Map<string, FundMapEntry>> {
  const rows = await tx<FundMapEntry & { fund_key: string; side: FundSide }>("SELECT fund_key, side, account_code, ignore FROM ar_transfer_fund_map");
  return new Map(rows.map((m) => [mapKey(m.fund_key, m.side), m]));
}

/** กติกาบัญชีลูกหนี้ที่ตัดรายตัวของ planImport/receiptAccount/fundDetail ; ส่ง tx เมื่อต้องอ่านใน lock */
export const loadDebtorRule = async (q: InsightTx = insightQuery): Promise<DebtorRule> => ({
  accounts: new Set((await q<{ code: string }>("SELECT code FROM ar_account WHERE settles_by_stm")).map((a) => a.code)),
  ledgerStart: LEDGER_START,
});

/** ทุกแถวของปีงบ fy ตามวันที่โอน (รวมที่ยกเลิก) */
export async function loadRows(fy: number, accounts: AccountOption[]): Promise<TransferRow[]> {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const rows = await insightQuery<DbRow>(ROWS_SQL, fyRange(fy));
  const batches = receiptBatches(rows); // ชุดโอนมีวันที่โอนเดียว ทุกแถวของชุดจึงอยู่ในปีงบนี้ครบ
  return rows.map((row) => {
    const { smt_key, ...r } = row;
    const amount = Number(r.amount), smt = r.smt_amount === null ? null : Number(r.smt_amount);
    const acc = byCode.get(r.account_code);
    return { ...r, budget_year: keyBudgetYear(smt_key), amount, smt_amount: smt, edited: smt !== null && smt !== amount, status: r.cancelled_at ? "cancelled" : r.receipt_date ? "received" : "pending", account_name: acc?.name || null, stm: !!acc?.stm, receipt_batch: batches.get(row) ?? null };
  });
}

export const closedMsg = (through: string) => `งวดถึงเดือน ${through} ปิดแล้ว ลงรับหรือแก้ยอดรับที่วันที่ใบเสร็จอยู่ในงวดที่ปิดไม่ได้`;

// ต่อบัญชีใน $1 และเดือนที่มีชุดตัดหนี้เหมาจ่าย ตั้งแต่เดือนของใบเสร็จ $2 ถึงสิ้นปีงบ ($3 = ต้นปีงบ):
//   received = รับสะสมถึงสิ้นเดือนนั้น, used = ยอดที่ทุกชุด (รวมตัดซ้ำเดือนเดิม) ถึงเดือนนั้นใช้ตัด ; เงื่อนไขยอดรับ ปีงบ และ settle ต้องตรงกับ POOL_SQL ของ ar-capitation
//   anywhere = pool ของเงิน OP ANYWHERE (ชุดของบัญชีนอก CUP $4) แยกจากเหมาจ่ายที่เข้า .214 เหมือนกัน
const CAPITATION_USED_SQL = `SELECT m.clear_code AS account_code, m.anywhere, to_char(m.month, 'YYYY-MM') AS month,
  (SELECT COALESCE(SUM(t.amount), 0) FROM ar_transfer t WHERE t.cancelled_at IS NULL AND t.account_code = m.clear_code
    AND t.receipt_date >= $3::date AND t.receipt_date < m.month + interval '1 month' AND ${anywhereSql("t")} = m.anywhere) AS received,
  (SELECT COALESCE(-SUM(l.amount), 0) FROM ar_capitation_batch b JOIN ar_ledger l ON l.capitation_batch_id = b.id
    WHERE l.kind = 'settle' AND b.clear_code = m.clear_code AND b.month >= $3::date AND b.month <= m.month AND (b.account_code = ANY($4::text[])) = m.anywhere) AS used
FROM (SELECT DISTINCT clear_code, month, account_code = ANY($4::text[]) AS anywhere FROM ar_capitation_batch
  WHERE clear_code = ANY($1::text[]) AND month >= date_trunc('month', $2::date) AND month < $3::date + interval '1 year') m
ORDER BY m.clear_code, m.month`;

// ชุดตัดหนี้รายตัวที่ใช้เงินโอนนี้ ($1 ชุดโอน UC, $2 เลขที่ REP, $3 scheme จาก settleRef)
// shortcut: อ่าน smt_batch ผ่าน to_jsonb ให้ก่อนรัน migration 202612011510 ได้ NULL โดยไม่ต้องดัก error ใน transaction, รันครบทุกฐานแล้วเปลี่ยนเป็น b.smt_batch
const USED_SQL = `SELECT DISTINCT b.receipt_no, b.receipt_date FROM ar_settle_batch b
WHERE to_jsonb(b)->>'smt_batch' = $1::text OR (b.rep_no = $2::text AND b.rep_scheme = $3::text)
ORDER BY b.receipt_date, b.receipt_no`;
export type SettleKeys = Parameters<typeof settleRef>[0];

/** ใบเสร็จของชุดตัดหนี้ที่ใช้เงินโอนแถวนี้แล้ว (ว่าง = ยังไม่ใช้) ; เรียกภายใต้ lock ของ ar_ledger (locked) เดียวกับการตัดหนี้ */
export function usedReceipts(tx: InsightTx, r: SettleKeys): Promise<UsedReceipt[]> {
  const k = settleRef(r);
  return tx<UsedReceipt>(USED_SQL, [k.smt_batch, k.rep_no, k.rep_scheme]);
}
export const receiptText = (used: UsedReceipt[]) =>
  used.map((u) => `ใบเสร็จ${u.receipt_no ? ` ${u.receipt_no}` : ""} วันที่ ${formatThaiDate(u.receipt_date)}`).join(", ");

/** เหตุที่แก้แถวนี้ไม่ได้เพราะชุดโอน (UC) หรือ REP (อปท.) ของแถวใช้ตัดหนี้แล้ว ; null = ยังไม่ใช้ */
export async function settledLock(tx: InsightTx, r: SettleKeys): Promise<string | null> {
  const used = await usedReceipts(tx, r);
  return used.length ? `${settleRef(r).smt_batch ? `ชุดโอนวันที่ ${formatThaiDate(r.transfer_date)}` : `เงินโอนของ REP ${r.ref_doc_no}`} ใช้ตัดลูกหนี้ไปแล้ว (${receiptText(used)}) ยกเลิกหรือแก้ไม่ได้` : null;
}

const cents = (v: string | number) => Math.round(Number(v) * 100);

/**
 * เหตุที่ถอนหรือแก้ยอดรับของใบเสร็จวันที่ date ไม่ได้ (null = ได้) ; removed = แถวของใบเสร็จเดียวกัน amount = ยอดที่ถอนออกจากบัญชีของแถว (ติดลบ = เพิ่มเงิน)
 * ไม่ได้เมื่อวันที่ใบเสร็จอยู่ในงวดที่ปิด, ใช้ตัดหนี้รายตัวแล้ว (settledLock) หรือถอนแล้วเงินไม่พอชุดตัดหนี้เหมาจ่าย:
 *   รวมยอดที่ถอนต่อบัญชีก่อน (แต่ละแถวพอแต่รวมกันอาจไม่พอ) แล้วทุกเดือนที่มีชุดตั้งแต่เดือนของใบเสร็จต้องเหลือ รับสะสม − ที่ถอน ≥ ใช้ตัดสะสม ; ถอนสุทธิ ≤ 0 ไม่ต้องตรวจ
 * เรียกภายใต้ lock ของ ar_ledger (locked) ให้ไม่ชนกับการยืนยันตัดหนี้
 */
export async function receiptLock(tx: InsightTx, removed: (SettleKeys & { account_code: string; amount: string | number })[], date: string, through: string | null): Promise<string | null> {
  if (through && date.slice(0, 7) <= through) return closedMsg(through);
  // คีย์ = บัญชี|เป็นเงิน OP ANYWHERE (pool แยกกันในบัญชีเดียวกัน)
  const out = new Map<string, number>();
  const key = (code: string, anywhere: boolean) => `${code}|${anywhere}`;
  for (const r of removed) {
    const settled = await settledLock(tx, r);
    if (settled) return settled;
    const k = key(r.account_code, isAnywhere(r));
    out.set(k, (out.get(k) ?? 0) + cents(r.amount));
  }
  const accounts = [...new Set([...out].filter(([, c]) => c > 0).map(([k]) => k.split("|")[0]))];
  if (!accounts.length) return null;
  const months = await tx<{ account_code: string; anywhere?: boolean; month: string; received: string; used: string }>(CAPITATION_USED_SQL, [accounts, date, fyStartOf(date.slice(0, 7)), ANYWHERE.accounts]);
  // เดือนที่เงินเหลือน้อยที่สุดของบัญชีเป็นตัวจำกัด
  const tight = months.map((m) => ({ ...m, k: key(m.account_code, !!m.anywhere), left: cents(m.received) - cents(m.used) })).sort((a, b) => a.left - b.left)
    .find((m) => (out.get(m.k) ?? 0) > 0 && out.get(m.k)! > m.left);
  return tight
    ? `เงินของบัญชี ${tight.account_code}${tight.anywhere ? " (OP ANYWHERE)" : ""} ใช้ตัดหนี้เหมาจ่ายถึงเดือน ${formatThaiDate(`${tight.month}-01`).slice(2)} ไปแล้ว ครั้งนี้จะลดยอดรับ ${formatBaht(out.get(tight.k)! / 100)} บาท แต่ลดได้อีกไม่เกิน ${formatBaht(Math.max(0, tight.left) / 100)} บาท `
      + "ถ้ามีเงินจริงของบัญชีนี้ที่รอลงรับ และใบเสร็จอยู่ในปีงบเดียวกันไม่เกินเดือนนั้น ให้ลงรับก่อนแล้วลองใหม่ ถ้าไม่มี ให้ถามหัวหน้าการเงิน ห้ามเพิ่มรายการหรือเปลี่ยนวันที่เพื่อให้ทำได้"
    : null;
}

/* ---------- เงินที่มาหลังตัดหนี้ และเงินที่ยังลงรับไม่ได้ ---------- */

export const KEEP_PENDING = "ให้คงรายการไว้ที่รอออกใบเสร็จ ห้ามเปลี่ยนบัญชีหรือวันที่ เพิ่มรายการเอง หรือเลือกไม่นำมาลงบัญชีเพื่อให้รับได้";
/** การเงินตอบข้อ 13 เฉพาะเงิน UC ผู้ป่วยใน ; เงิน อปท. ที่มาหลังตัดหนี้ยังรอคำถามข้อ 16 */
const LGO_NOTE = "การเงินยังไม่กำหนดวิธีลงบัญชีเงิน อปท. ที่มาหลังตัดหนี้ (คำถามข้อ 16)";
const CHECK_NOTE = "ต้องให้การเงินตรวจ ระบบยังลงบัญชีให้ไม่ได้";

// รายในส่วนอุทธรณ์ของไฟล์ STM UC ผู้ป่วยในงวดเดียวกัน ($1 = เดือนบริการ YYYY-MM-01, $2 = run_no) และ AN ที่ยังมีหนี้คงเหลือ > 0 ในบัญชีที่ตัดรายตัว
//   lines = บรรทัดส่วนอุทธรณ์ (0 = ยังไม่นำเข้าไฟล์ที่มีส่วนอุทธรณ์), no_an = บรรทัดที่หา AN ไม่ได้, open = AN ที่ยังมีหนี้คงเหลือ (ยอดคงเหลือแบบ DEBTS_SQL ของ ar-settle)
const APPEAL_OPEN_SQL = `WITH lines AS MATERIALIZED (
  SELECT COALESCE(NULLIF(r.an, ''), rr.an) AS an
  FROM stm_file f JOIN stm_row r ON r.stm_file_id = f.id AND r.section IN ('appeal', 'd1_appeal')
  LEFT JOIN rep_row rr ON rr.tran_id = r.tran_id AND rr.scheme = f.scheme
  WHERE f.scheme = 'UCS' AND f.patient_type = 'IP' AND f.period_month = $1::date AND f.run_no = $2)
SELECT (SELECT count(*) FROM lines)::int AS lines, (SELECT count(*) FROM lines WHERE an IS NULL)::int AS no_an,
  (SELECT count(DISTINCT s.an) FROM ar_ledger s
   JOIN ar_account a ON a.code = s.account_code AND a.settles_by_stm
   CROSS JOIN LATERAL (SELECT SUM(x.amount) AS balance FROM ar_ledger x
     WHERE x.patient_type = s.patient_type AND x.ref = s.ref AND x.source IN (s.source, 'stm', 'manual', 'fwf', 'capitation', 'arrears')) b
   WHERE s.kind = 'set' AND s.source = 'ipt' AND s.patient_type = 'IP' AND s.an IN (SELECT an FROM lines WHERE an IS NOT NULL) AND b.balance > 0)::int AS open`;

/** hold = id -> เหตุที่ยังลงรับไม่ได้ (409) ; late = id ที่ไม่มีหนี้ให้ตัดแล้ว ลงรับด้วย receiveAccount late (lateAccount: .232/.231/3102010102.201) */
export type LateCheck = { hold: Map<string, string>; late: Set<string> };

/**
 * แถว SMT ที่เข้าบัญชีลูกหนี้ตัดรายตัวไม่ได้ (ผู้เรียกส่งเฉพาะแถวที่บัญชีตอนลงรับตัดรายตัว และอุทธรณ์ UC IP ยอดบวก isIpAppeal) ; เรียกใต้ lock ของ ar_ledger เดียวกับการตัดหนี้
 * รับเข้าบัญชีลูกหนี้แล้วเงินจะหายจากสมุด: สมุดรายวันข้ามเงินโอนของบัญชีเหล่านี้ และไม่มีการตัดหนี้ที่จะลงเงินนี้
 * UC งวดผู้ป่วยในเปล่าๆ ที่กองทุนนั้นตัดแล้ว (lateFund late, ข้อ 13) = late: ใบเสร็จที่ตัดตรงยอดส่วนปกติของกองทุนทุกบรรทัดพอดี เงินที่มาทีหลังจึงไม่เป็นของรายใดในไฟล์
 *   แม้รายที่พักหรือยังค้างอยู่ (ส่วนของรายเหล่านั้นอยู่ในใบเสร็จเดิม ส่วนที่ขาดปิดส่วนต่างที่หน้าตัดหนี้) ; แยกกองทุนไม่ได้ หรือตัดทั้งบรรทัดแบบเดิม = hold
 * UC อุทธรณ์ยอดบวก (ข้อ 9.1): งวดก่อนเริ่มสมุดไม่มีหนี้ = late ; ไม่งั้นดูรายในส่วนอุทธรณ์ของ STM งวดเดียวกัน (ไม่ใช่ส่วนปกติ เพราะรายที่อุทธรณ์ส่วนใหญ่ถูกปฏิเสธในส่วนปกติ)
 *   ยังไม่มีไฟล์ส่วนอุทธรณ์ บรรทัดหา AN ไม่ได้ หรือมี AN ที่ยังมีหนี้คงเหลือ = hold (ต้องตัดหนี้ก่อน แต่หน้าตัดหนี้ยังตัดส่วนอุทธรณ์ไม่ได้) ; ไม่มีหนี้คงเหลือ = late
 * อปท. = REP ที่มีแถว settle แล้ว หรือไม่พบบรรทัดของ REP = hold ; มีคำต่อท้ายอื่นและเอกสารอื่นไม่เข้าเงื่อนไข
 * shortcut: UC ผู้ป่วยนอกตรวจไม่ได้ เพราะการตัด STM OP ไม่บันทึกชุดโอน, ตรวจเมื่อ ar_settle_batch ของ OP เก็บชุดโอน
 */
export async function lateReasons(tx: InsightTx, rows: (SettleKeys & { id: string; amount: string | number })[]): Promise<LateCheck> {
  const hold = new Map<string, string>(), late = new Set<string>();
  const reps = rows.flatMap((r) => {
    const k = settleRef(r);
    return k.rep_no && k.rep_scheme ? [{ id: r.id, scheme: k.rep_scheme, rep_no: k.rep_no }] : [];
  });
  const states = reps.length ? await loadRepStates(tx, reps) : new Map<string, { used: boolean; found: boolean }>();
  for (const r of reps) {
    const s = states.get(`${r.scheme}|${r.rep_no}`);
    if (s?.used) hold.set(r.id, `REP ${r.rep_no} มีรายการที่ใช้ตัดหนี้ไปแล้ว จึงพักเงินทั้ง REP แม้บางรายการยังไม่เคยตัด ${LGO_NOTE}`);
    else if (!s?.found) hold.set(r.id, `ไม่พบรายการของ REP ${r.rep_no} ในระบบ จึงยังตัดหนี้ด้วยเงินนี้ไม่ได้ ให้นำเข้า REP นี้ก่อน ถ้าเคยนำเข้าแล้ว รายการอาจย้ายไปอยู่ REP อื่น ให้หยุดและแจ้งทีมพัฒนา`);
  }

  const periods = new Map<string, Awaited<ReturnType<typeof loadPeriod>>>();
  const appeals = new Map<string, { lines: number; no_an: number; open: number }>();
  for (const r of rows) {
    if (!r.smt_key || !settleRef(r).smt_batch || !r.ref_doc_no) continue;
    const period = r.ref_doc_no.trim();
    if (isIpAppeal(r)) {
      const base = period.slice(0, -"_อุทธรณ์".length);
      const p = ipPeriod(base)!;
      if (p.month < LEDGER_START) {
        late.add(r.id); // งวดก่อนเริ่มสมุดไม่มีหนี้ในสมุด
        continue;
      }
      const a = appeals.get(base) ?? (await tx<{ lines: number; no_an: number; open: number }>(APPEAL_OPEN_SQL, [p.month, p.run]))[0];
      appeals.set(base, a);
      if (!a.lines) hold.set(r.id, `ยังไม่พบรายการส่วนอุทธรณ์ของ STM งวด ${base} จึงตรวจไม่ได้ว่าเงินอุทธรณ์นี้ต้องตัดหนี้รายใด ให้นำเข้าไฟล์ STM ที่มีส่วนอุทธรณ์ของงวดนี้ก่อน`);
      else if (a.no_an) hold.set(r.id, `ส่วนอุทธรณ์ของ STM งวด ${base} มี ${a.no_an} รายการที่หา AN ไม่ได้ จึงตรวจหนี้คงเหลือไม่ได้ ${CHECK_NOTE}`);
      else if (a.open) hold.set(r.id, `ส่วนอุทธรณ์ของ STM งวด ${base} มี ${a.open} AN ที่ยังมีหนี้คงเหลือ เงินอุทธรณ์ต้องตัดหนี้เหล่านี้ก่อน (การเงินตอบข้อ 9.1) แต่หน้าตัดลูกหนี้ยังตัดส่วนอุทธรณ์ไม่ได้ จึงพักไว้`);
      else late.add(r.id);
      continue;
    }
    const p = ipPeriod(period);
    if (!p) continue;
    const data = periods.get(period) ?? (await loadPeriod(tx, period, p.month, p.run));
    periods.set(period, data);
    const f = lateFund({ ...fundOfKey(r.smt_key), transfer_date: r.transfer_date, amount: r.amount }, data.lines, data.deduction, data.rows);
    if (!f) continue;
    const funds = keyLabels(f.keys) || "กองทุนที่ระบบไม่รู้จัก";
    if (f.status === "late") late.add(r.id);
    else if (f.status === "legacy") hold.set(r.id, `งวด ${period} ตัดหนี้แบบเดิมทั้งบรรทัด (ก่อนตัดทีละใบเสร็จ) จึงแยกไม่ได้ว่าเงินนี้มาหลังตัดหนี้หรือเป็นเงินของรอบที่ตัดไปแล้ว ห้ามลงรับจนกว่าจะสร้างสมุดลูกหนี้ใหม่หรือมีวิธีรับที่ตรวจแล้ว`);
    else hold.set(r.id, `แยกไม่ได้ว่าเงินนี้เป็นของกองทุนใด (${funds}) และงวด ${period} ตัดหนี้ไปแล้วบางกองทุน ${CHECK_NOTE}`);
  }
  return { hold, late };
}

// clear_code ($1) ที่มีชุดตัดเหมาจ่ายซึ่งใช้ส่วนต่าง $4 ตั้งแต่ต้นปีงบ ($2) ถึงวันที่ใบเสร็จ ($3 ; month เป็นวันที่ 1 จึงรวมเดือนของใบเสร็จ)
const CAP_CUT_SQL = `SELECT DISTINCT clear_code FROM ar_capitation_batch
WHERE clear_code = ANY($1::text[]) AND clear_short_code = $4 AND month >= $2::date AND month <= $3::date`;

/**
 * บัญชีตอนลงรับหลังปรับเงินเหมาจ่ายติดลบ (การเงิน 3 ธ.ค. 2569 ข้อ 14): ยอดติดลบเข้า clear_code ที่ตัดหนี้เหมาจ่ายเดือนของใบเสร็จหรือเดือนก่อนในปีงบเดียวกันแล้ว
 * = CAP_LATE_ACCOUNT ไม่ลด pool ของรอบที่ตัดไปแล้ว ; เฉพาะ pool ที่ชุดตัดใช้ส่วนต่าง CAP_LATE_ACCOUNT (.214) เพราะการเงินตอบเฉพาะบัญชีนี้ ; ยอดบวกและบัญชีอื่นคงเดิม
 * เงิน OP ANYWHERE (isAnywhere) เข้า .214 เหมือนกันแต่เป็น pool แยกที่ไม่ลงส่วนต่างอัตโนมัติ ยอดติดลบจึงคงบัญชีเดิมให้ลด pool ของตัวเอง
 * เรียกใต้ lock ของ ar_ledger เดียวกับการยืนยันตัดเหมาจ่าย
 */
export async function capLateAccounts<T extends { account_code: string | null; amount: string | number; smt_key: string | null; ref_doc_no: string | null }>(tx: InsightTx, rows: T[], receiptDate: string): Promise<(string | null)[]> {
  const neg = (r: T) => r.account_code !== null && Number(r.amount) < 0 && !isAnywhere(r);
  const codes = [...new Set(rows.filter(neg).map((r) => r.account_code!))];
  if (!codes.length) return rows.map((r) => r.account_code);
  const cut = new Set((await tx<{ clear_code: string }>(CAP_CUT_SQL, [codes, fyStartOf(receiptDate.slice(0, 7)), receiptDate, CAP_LATE_ACCOUNT.code])).map((r) => r.clear_code));
  return rows.map((r) => (neg(r) && cut.has(r.account_code!) ? CAP_LATE_ACCOUNT.code : r.account_code));
}

/* ---------- ประวัติส่งออก GL (สมุดเงินรับ) ---------- */

// smt_key ไม่เปลี่ยน จึงอ่านก่อนล็อกแถวได้ ($1 = id)
const KEY_SQL = "SELECT smt_key FROM ar_transfer WHERE id = $1";
// record ใบเสร็จที่ยังไม่ยกเลิกของชุดโอน ($1) ; ต้องอ่านหลัง lockHistory (READ COMMITTED แต่ละคำสั่งเห็นข้อมูลที่ commit แล้ว จึงเห็นการส่งออกที่เพิ่งเสร็จ)
const EXPORTED_SQL = `SELECT id::text AS id, key, smt_batch, doc_date::text AS doc_date, confirmed_at IS NOT NULL AS confirmed
FROM gl_receipt_export WHERE kind = 'receipt' AND void_at IS NULL AND smt_batch = ANY($1::text[]) ORDER BY id`;

/**
 * ถือ lock ประวัติส่งออก GL ก่อนล็อกแถวเงินโอน (ลำดับทั้งระบบ: ar_ledger -> ประวัติ GL -> ar_transfer ; route ของ GL ถือแค่ประวัติ ไม่ขอ lock อื่นต่อ)
 * id = แถวเดียว (แถวเพิ่มเองไม่มีในประวัติตามชุดโอน จึงไม่ต้องถือ) ; ไม่ส่ง = ทั้งชุดโอน SMT
 * lockHistory รอได้ถึง 15 วินาทีขณะถือ ar_ledger และ lock_timeout มีผลกับคำสั่งที่เหลือของ transaction จึงเรียกเฉพาะที่ต้องใช้
 */
export async function lockExports(tx: InsightTx, id?: string) {
  if (id !== undefined && !(await tx<{ smt_key: string | null }>(KEY_SQL, [id]))[0]?.smt_key) return;
  await lockHistory(tx);
}

/**
 * เหตุที่ยกเลิกการรับหรือแก้วันที่โอน/บัญชี/ยอดไม่ได้ เพราะใบเสร็จของชุดโอนส่งออกเข้า GL แล้ว (null = ได้) ; เรียกหลัง lockExports
 * ชุดโอนมาจาก smt_key ที่แก้ไม่ได้ ไม่ใช่ transfer_date ; ประวัติไม่เก็บแหล่งเงิน แถว UC และ อปท. ที่วันที่และเลขชุดตรงกันจึงติดด้วยกัน ซึ่งถูกต้อง เพราะชุดแบบนี้ใช้ใบเสร็จเดียวและไฟล์เดียว (การเงินตอบข้อ 15)
 */
export async function exportLock(tx: InsightTx, keys: (string | null)[]): Promise<string | null> {
  const batches = [...new Set(keys.flatMap((k) => (k ? [exportBatch(k)] : [])))];
  if (!batches.length) return null;
  const [r] = await tx<{ id: string; key: string; smt_batch: string; doc_date: string; confirmed: boolean }>(EXPORTED_SQL, [batches]);
  if (!r) return null;
  const [date, batch] = r.smt_batch.split("|");
  return `ชุดโอน ${batch} วันที่ ${formatThaiDate(date)} ส่งออกเข้า GL แล้ว: ประวัติ #${r.id} ใบเสร็จ ${r.key} วันที่ ${formatThaiDate(r.doc_date)} `
    + (r.confirmed
      ? "(ยืนยันนำเข้าแล้ว) ให้ลบหรือกลับใบใน GL ก่อน แล้วให้ผู้ดูแลระบบยกเลิกรายการนี้ในประวัติส่งออก GL"
      : "(ยังไม่ยืนยันนำเข้า) ให้ค้นใบนี้ใน GL ก่อน ถ้าพบให้ลบหรือกลับใบใน GL เมื่อแน่ใจว่าไม่มีใบนี้แล้ว จึงยกเลิกรายการนี้ในประวัติส่งออก GL")
    + " แล้วลองใหม่ ระบบจะตรวจเงื่อนไขอื่นอีกครั้ง ระบบมองไม่เห็นข้อมูลใน GL จึงอาศัยผลที่คุณตรวจและยืนยัน";
}

/** รอ lock ประวัติ GL นานเกิน = 409, ยังไม่รัน migration 202612011530 = 503 ; error อื่น = null */
export function exportError(e: unknown): Response | null {
  const { code, message } = e as { code?: string; message?: string };
  return code === "55P03" || (code === "42P01" && message?.includes("gl_receipt_export")) ? receiptError(e) : null;
}

/* ---------- admin ยืนยันว่าแถวที่ยกเลิกถูกแทน ---------- */

// แถวที่ยกเลิกและพบคีย์ใน SMT อีกครั้ง ($1 = smt_key) ; ก่อนรัน migration 202612011600 ไม่มีคอลัมน์ smt_seen_at จึงได้ 0 แถวโดยไม่ error
const SEEN_SQL = `SELECT t.id::text AS id, t.ref_doc_no, t.fund_name, to_jsonb(t)->>'replacement_id' AS replacement_id FROM ar_transfer t
WHERE t.smt_key = ANY($1::text[]) AND t.cancelled_at IS NOT NULL AND to_jsonb(t) ? 'smt_seen_at' ORDER BY t.id FOR UPDATE`;
/** การยืนยันปัจจุบันต่อท้าย replace_history (by/reason = SQL ของ bind parameter) */
export const addReplaceHistory = (by: string, reason: string) => `CASE WHEN replacement_id IS NULL THEN replace_history ELSE replace_history || jsonb_build_array(jsonb_build_object(
    'replacement_id', replacement_id, 'replaced_by', replaced_by, 'replaced_at', replaced_at, 'replace_reason', replace_reason,
    'cleared_by', ${by}, 'cleared_at', now(), 'clear_reason', ${reason})) END`;
// ($1 = id, $2 = ผู้ล้าง, $3 = เหตุผล, $4 = พบคีย์ใน SMT) ; smt_seen_at ใช้ clock_timestamp() เพราะ now() คือเวลาเริ่ม transaction ก่อนรอ lock
const CLEAR_REPLACE_SQL = `UPDATE ar_transfer SET
  smt_seen_at = CASE WHEN $4::boolean THEN clock_timestamp() ELSE smt_seen_at END,
  replace_history = ${addReplaceHistory("$2::text", "$3::text")},
  replacement_id = NULL, replaced_by = NULL, replaced_at = NULL, replace_reason = NULL, replace_settle_mark = NULL
WHERE id = ANY($1::bigint[]) AND cancelled_at IS NOT NULL`;
export const clearReplacement = (tx: InsightTx, ids: string[], by: string, reason: string, seen: boolean) => tx(CLEAR_REPLACE_SQL, [ids, by, reason, seen]);

/** แถวที่การยืนยันถูกล้างเพราะพบคีย์เดิมใน SMT */
export type ClearedRow = { id: string; ref_doc_no: string | null; fund_name: string | null };
/**
 * พบคีย์เหล่านี้ใน SMT สด (สถานะใดก็ได้): แถวที่ยกเลิกอยู่บันทึกเวลาที่พบ (การยืนยันที่รอผล SMT ชุดเก่าจึงถูกปฏิเสธ) และล้างการยืนยันว่าถูกแทน
 * เงื่อนไขตัดหนี้กลับมานับแถวนั้น แม้ตัดหนี้หลังยืนยันไปแล้ว ; เรียกใต้ lock ของ ar_ledger
 */
export async function markSeen(tx: InsightTx, keys: string[], by: string, reason: string): Promise<ClearedRow[]> {
  if (!keys.length) return [];
  const rows = await tx<ClearedRow & { replacement_id: string | null }>(SEEN_SQL, [keys]);
  if (rows.length) await clearReplacement(tx, rows.map((r) => r.id), by, reason, true);
  return rows.filter((r) => r.replacement_id).map(({ id, ref_doc_no, fund_name }) => ({ id, ref_doc_no, fund_name }));
}
