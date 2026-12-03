import { auth } from "@/auth";
import { todayIso } from "@/lib/thai-date";
import { LEDGER_START, fromCents, toCents } from "../../ar-sync/ledger";
import { locked } from "../../ar-sync/sync";
import { MAX_RECEIPT_NO, isRealDate, stmOnlyText } from "../../ar-settle/settle";
import { parseReceiptItems, planReceipt } from "./receipt";

// แถว set ของหนี้ + บัญชี ($1 patient_type, $2 ref) ; คงเหลือ = ทุก source ของ (patient_type, ref) ; diff_under_code = บัญชีของส่วนต่างที่ปิด (3 ธ.ค. 2569 ยังไม่ได้ prove)
const DEBT_SQL = `SELECT s.ref, s.vn, s.an, s.patient_type, s.ref_date, s.pttype, s.hipdata_code, s.hospmain, s.hospmain_chwpart, s.account_code,
  a.settles_by_stm, a.diff_under_code, a.clear_code, (SELECT SUM(x.amount) FROM ar_ledger x WHERE x.patient_type = s.patient_type AND x.ref = s.ref) AS balance
FROM ar_ledger s LEFT JOIN ar_account a ON a.code = s.account_code
WHERE s.patient_type = $1 AND s.ref = $2 AND s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt')`;
const INSERT_SQL = `INSERT INTO ar_ledger (source, kind, ref, vn, an, patient_type, ref_date, entry_date, pttype, hipdata_code, hospmain, hospmain_chwpart, account_code, amount, note)
SELECT 'manual', x.kind, $1::text, $2::varchar, $3::varchar, $4::text, $5::date, $6::date, $7::text, $8::text, $9::text, $10::text, $11::text, x.amount, x.note
FROM jsonb_to_recordset($12::jsonb) AS x(kind text, amount numeric, note text)
RETURNING kind, amount, orig_entry_date IS NOT NULL AS shifted`;
type Debt = Record<"ref" | "vn" | "an" | "patient_type" | "ref_date" | "pttype" | "hipdata_code" | "hospmain" | "hospmain_chwpart" | "account_code", string | null> & {
  settles_by_stm: boolean | null; diff_under_code: string | null; clear_code: string | null; balance: string;
};
/** ผลต่อรายของ POST /api/fund/ar-ledger/receipt (บาท) */
export type ReceiptResult = { patient_type: "OP" | "IP"; ref: string; settle: number; diff: number; balance: number; shifted: boolean };

const bad = (error: string, status = 400) => Response.json({ error }, { status });
class ReceiptError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * บันทึกรับเงินที่ไม่ได้มาจาก STM ใบเสร็จเดียวหลายราย { items: [{ patient_type, ref, amount, close }], receipt_date, receipt_no } -> { results }
 * เฉพาะบัญชีที่ไม่ตัดด้วย STM และทุกรายต้องอยู่บัญชีเดียวกัน ลง source manual kind settle (Dr เงินฝากธนาคาร) และ diff เมื่อติ๊กปิดส่วนต่าง
 * ภายใต้ lock เดียวกับ ar-sync/ตัดลูกหนี้ ยอดคงเหลืออ่านใหม่ใน lock ; รายใดไม่ผ่าน = ไม่ลงทั้งใบเสร็จ
 * วันที่ที่ตกงวดปิด trigger เลื่อนเป็นวันแรกของงวดที่เปิด (shifted) เหมือนแถวอื่นของสมุด
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return bad("unauthorized", 401);
  const b = await request.json().catch(() => null);
  const items = parseReceiptItems(b?.items);
  if ("error" in items) return bad(items.error);
  const today = todayIso();
  const date = b.receipt_date;
  if (!isRealDate(date) || date < LEDGER_START || date > today)
    return bad("วันที่รับเงินต้องอยู่ระหว่างวันเริ่มสมุดลูกหนี้ถึงวันนี้");
  const no = typeof b.receipt_no === "string" ? b.receipt_no.trim() : "";
  if (!no || no.length > MAX_RECEIPT_NO) return bad(`กรอกเลขที่ใบเสร็จ ไม่เกิน ${MAX_RECEIPT_NO} ตัวอักษร`);

  try {
    const results = await locked(async (tx): Promise<ReceiptResult[]> => {
      const out: ReceiptResult[] = [];
      let account: string | null = null;
      for (const item of items) {
        const at = items.length > 1 ? `${item.patient_type} ${item.ref}: ` : "";
        const [d] = await tx<Debt>(DEBT_SQL, [item.patient_type, item.ref]);
        if (!d) throw new ReceiptError(`${at}ไม่พบลูกหนี้นี้ในสมุดลูกหนี้`, 404);
        if (!d.account_code) throw new ReceiptError(`${at}หนี้นี้ยังไม่ระบุบัญชี`, 409);
        if (d.settles_by_stm) throw new ReceiptError(`${at}บัญชีนี้ตัดด้วย STM ให้ตัดที่หน้าตัดลูกหนี้`, 409);
        // กองทุนที่ตัดด้วย STM ในบัญชีที่ใช้ร่วมกับสิทธิอื่น (STM_ACCOUNTS ที่มี hipdata เช่น รถไฟใน .108/.109) กันรับซ้ำ
        const stmOnly = stmOnlyText(d.hipdata_code);
        if (stmOnly) throw new ReceiptError(`${at}${stmOnly}`, 409);
        // บัญชีตัดเหมาจ่าย (clear_code เช่น .201/.209/.701) ปิดที่ /fund/ar-capitation ด้วยเงินโอน ถ้ารับรายตัวด้วยเงินนับซ้ำ ทั้งรายเดียวและหลายราย
        if (d.clear_code) throw new ReceiptError(`${at}บัญชี ${d.account_code} ตัดด้วยเหมาจ่ายสิ้นเดือน บันทึกรับเงินเองไม่ได้`, 409);
        account ??= d.account_code;
        if (d.account_code !== account) throw new ReceiptError(`${at}อยู่คนละบัญชีกับรายอื่น (${d.account_code}) ใบเสร็จหนึ่งครั้งรับได้บัญชีเดียว`, 409);
        const plan = planReceipt(toCents(d.balance), toCents(item.amount), item.close);
        if ("error" in plan) throw new ReceiptError(`${at}${plan.error}`, 409);
        // ส่วนต่างที่ปิดหลังรับเงินลง diff_under_code (ได้รับต่ำกว่า) ไม่มีบัญชี = สมุดรายวันมีบรรทัด "ยังไม่กำหนด" (closeBlock ของ ar-settle)
        if (plan.diff && !d.diff_under_code)
          throw new ReceiptError(`${at}ปิดส่วนต่างไม่ได้ เพราะบัญชี ${d.account_code} ยังไม่กำหนดบัญชีส่วนต่าง (ได้รับต่ำกว่า) ให้ผู้ดูแลระบบตั้งที่ บัญชีลูกหนี้ตามสิทธิ หรือบันทึกรับเงินโดยไม่ปิดส่วนต่าง`, 409);
        const rows = [
          { kind: "settle", amount: fromCents(plan.settle), note: `รับเงิน ใบเสร็จ ${no}` },
          ...(plan.diff ? [{ kind: "diff", amount: fromCents(plan.diff), note: `ปิดส่วนต่างหลังรับเงิน ใบเสร็จ ${no}` }] : []),
        ];
        const ins = await tx<{ kind: string; amount: string; shifted: boolean }>(INSERT_SQL, [
          d.ref, d.vn, d.an, d.patient_type, d.ref_date, date, d.pttype, d.hipdata_code, d.hospmain, d.hospmain_chwpart, d.account_code, JSON.stringify(rows),
        ]);
        out.push({
          patient_type: item.patient_type, ref: item.ref, settle: -plan.settle / 100, diff: -plan.diff / 100,
          balance: (toCents(d.balance) + plan.settle + plan.diff) / 100, shifted: ins.some((r) => r.shifted),
        });
      }
      return out;
    });
    return Response.json({ results });
  } catch (e) {
    if (e instanceof ReceiptError) return bad(e.message, e.status);
    throw e;
  }
}
