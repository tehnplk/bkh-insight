import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { todayIso } from "@/lib/thai-date";
import { locked } from "../../ar-sync/sync";
import { fiscalYearOf, parseFiscalYear } from "../../uc-dashboard/dashboard";
import { loadDebtorRule, loadFundMap, markSeen, type ClearedRow } from "../data";
import { SMT_SOURCES, fetchSmt, smtErrorText } from "../smt";
import { planImport, smtKey, type ExistingTransfer, type ImportCounts, type SmtTransferRow, type UnmappedFund } from "../transfer";

/** response ของ POST /api/fund/ar-transfer/import?fy= ; cleared = แถวที่เคยยืนยันว่าถูกแทนแต่พบคีย์เดิมใน SMT อีกครั้ง จึงล้างการยืนยันและกลับมากันการตัดหนี้ */
export type ImportResult = { fy: number; fetched: number; counts: ImportCounts; unmapped: UnmappedFund[]; cleared: ClearedRow[] };

// ล็อกทุกแถวเดิมตาม id ลำดับเดียวกับการลงรับ/ยกเลิกการรับทั้งชุด (ไม่ deadlock) และแผนไม่อ้างสถานะที่เปลี่ยนไปแล้ว ; ต้องอยู่หลัง lock ของ ar_ledger
const EXISTING_SQL = `SELECT smt_key, amount, account_code, updated_by IS NOT NULL AS edited, cancelled_at IS NOT NULL AS cancelled, receipt_date IS NOT NULL AS received
FROM ar_transfer WHERE smt_key = ANY($1) ORDER BY id FOR UPDATE`;
// ฝั่งของ REP อปท. (refDocNo ของ LGO = เลขที่ REP) ; หนึ่ง REP มี patient_type เดียว
const REP_SIDES_SQL = `SELECT rep_no, max(patient_type) AS side FROM rep_row WHERE scheme = 'LGO' AND rep_no = ANY($1) GROUP BY rep_no`;
const NEW_FUNDS_SQL = `INSERT INTO ar_transfer_fund_map (fund_key, side, fund_name, smt_account_name)
SELECT x.fund_key, x.side, x.fund_name, x.smt_account_name FROM jsonb_to_recordset($1::jsonb) AS x(fund_key text, side text, fund_name text, smt_account_name text)
ON CONFLICT (fund_key, side) DO NOTHING`;
const INSERT_SQL = `INSERT INTO ar_transfer (source, smt_key, transfer_date, ref_doc_no, fund_key, fund_name, account_code, amount, smt_amount, created_by)
SELECT 'smt', x.smt_key, x.transfer_date, x.ref_doc_no, x.fund_key, x.fund_name, x.account_code, x.amount, x.amount, $2
FROM jsonb_to_recordset($1::jsonb) AS x(smt_key text, transfer_date date, ref_doc_no text, fund_key text, fund_name text, account_code text, amount numeric)
ON CONFLICT (smt_key) DO NOTHING`;
// แถวที่การเงินแก้/ยกเลิก/ลงรับระหว่างนี้ไม่ทับ (เงื่อนไขซ้ำกับ planImport) ; แถวใหม่เป็นรอออกใบเสร็จ (receipt_date NULL)
const UPDATE_SQL = `UPDATE ar_transfer t SET amount = x.amount, smt_amount = x.amount, account_code = x.account_code
FROM jsonb_to_recordset($1::jsonb) AS x(smt_key text, account_code text, amount numeric)
WHERE t.smt_key = x.smt_key AND t.updated_by IS NULL AND t.cancelled_at IS NULL AND t.receipt_date IS NULL`;

/** ดึงรายการโอนของปีงบ (ตามวันที่โอน) จาก SMT ทั้ง UC และ LGO แล้วเพิ่ม/อัปเดตเฉพาะกองทุนที่จับคู่บัญชีแล้ว ; ผู้ที่ login ทุกคนกดได้ */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  const today = todayIso();
  const raw = request.nextUrl.searchParams.get("fy");
  const currentFy = fiscalYearOf(today);
  const fy = raw ? parseFiscalYear(raw, currentFy) : currentFy;
  if (fy === null) return Response.json({ error: "fy ไม่ถูกต้อง" }, { status: 400 });

  let smt: SmtTransferRow[];
  try {
    smt = (await Promise.all(SMT_SOURCES.map((s) => fetchSmt(fy, today, s)))).flat();
  } catch (e) {
    return Response.json({ error: smtErrorText(e as Error) }, { status: 502 });
  }
  const name = session.user.name ?? "ไม่ทราบชื่อ";

  // lock เดียวกับการตัดหนี้: แถวใหม่ต้องไม่เข้ามาระหว่างตรวจเงินโอน และกดนำเข้าพร้อมกันสองคนไม่ชนกัน ; ดึง SMT เสร็จก่อนแล้ว จึงไม่ถือ lock ระหว่างรอเครือข่าย
  const result = await locked(async (tx): Promise<ImportResult> => {
    const keys = smt.map(smtKey);
    const reps = [...new Set(smt.filter((r) => r.budgetSource === "LGO" && r.refDocNo).map((r) => r.refDocNo!.trim()))];
    const [map, rule, existing, sides] = await Promise.all([
      loadFundMap(tx),
      loadDebtorRule(tx),
      keys.length ? tx<ExistingTransfer & { smt_key: string }>(EXISTING_SQL, [keys]) : Promise.resolve([]),
      reps.length ? tx<{ rep_no: string; side: "OP" | "IP" }>(REP_SIDES_SQL, [reps]) : Promise.resolve([]),
    ]);
    const plan = planImport(
      smt, map, new Map(existing.map((e) => [e.smt_key, e])), rule,
      new Map(sides.map((x) => [x.rep_no, x.side])),
    );
    if (plan.newFunds.length) await tx(NEW_FUNDS_SQL, [JSON.stringify(plan.newFunds)]);
    if (plan.inserts.length) await tx(INSERT_SQL, [JSON.stringify(plan.inserts), name]);
    if (plan.updates.length) await tx(UPDATE_SQL, [JSON.stringify(plan.updates)]);
    const cleared = await markSeen(tx, keys, name, "พบรายการเดิมใน SMT อีกครั้งตอนดึงจาก SMT");
    return { fy, fetched: smt.length, counts: plan.counts, unmapped: plan.unmapped, cleared };
  });
  return Response.json(result);
}
