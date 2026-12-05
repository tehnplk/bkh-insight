import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type GridPage, type RowGetters } from "@/lib/grid-query";
import { todayIso } from "@/lib/thai-date";
import { xlsxResponse } from "@/lib/xlsx";
import { LEDGER_START } from "../ar-sync/ledger";
import { locked } from "../ar-sync/sync";
import { closedThrough } from "../ar-trial-balance/trial-balance";
import { notMigrated } from "../ar-settle/sql";
import { STM_SHARED_ACCOUNTS } from "../ar-settle/settle";
import {
  closedMsg, exportError, exportLock, lateReasons, loadAccounts, loadDebtorRule, loadFunds, loadRows, lockExports, markSeen, parseFy, receiptLock, settledLock,
  type SettleKeys, type TransferRow,
} from "./data";
import { SMT_SOURCES, fetchSmt, smtErrorText } from "./smt";
import { LIVE_IN_SMT, MAX_NOTE, SOURCE_LABEL, STATUS_LABEL, keyQuery, liveInSmt, manualDebtorError, parseReceiptFields, parseTransferInput, parseTransferPatch, restoreAmount, sameOriginal, smtKey } from "./transfer";

/** response ของ GET /api/fund/ar-transfer?fy= (สัญญา DataGrid) */
export type ArTransferPage = GridPage<TransferRow>;

// $7/$8 = ใบเสร็จ (NULL = รอออกใบเสร็จ) ; ผู้ลงรับ = ผู้เพิ่ม
const INSERT_SQL = `INSERT INTO ar_transfer (source, transfer_date, ref_doc_no, account_code, amount, note, created_by, receipt_no, receipt_date, received_by, received_at)
VALUES ('manual', $1, $2, $3, $4, $5, $6, $7, $8::date, CASE WHEN $8::date IS NULL THEN NULL ELSE $6 END, CASE WHEN $8::date IS NULL THEN NULL ELSE now() END)
RETURNING id::text AS id`;
const CURRENT_SQL = `SELECT smt_key, ref_doc_no, transfer_date, account_code, amount, note, receipt_no, receipt_date, updated_by FROM ar_transfer WHERE id = $1 AND cancelled_at IS NULL FOR UPDATE`;
// $7 = นับเป็นการแก้ (updated_by ไม่ NULL = นำเข้าไม่ทับ และลงรับไม่คิดบัญชีใหม่)
const EDIT_SQL = `UPDATE ar_transfer SET transfer_date = $2, account_code = $3, amount = $4, note = $5,
  updated_by = CASE WHEN $7::boolean THEN $6::text ELSE updated_by END, updated_at = CASE WHEN $7::boolean THEN now() ELSE updated_at END
WHERE id = $1 AND cancelled_at IS NULL`;
const CANCEL_SQL = `UPDATE ar_transfer SET cancelled_at = now(), cancelled_by = $2, cancel_reason = $3
WHERE id = $1 AND cancelled_at IS NULL AND receipt_date IS NULL`;
// แถวที่จะนำกลับ อ่านก่อนถาม SMT (ยังไม่ล็อก)
const CANCELLED_SQL = `SELECT smt_key, amount, smt_amount, cancelled_at FROM ar_transfer WHERE id = $1 AND cancelled_at IS NOT NULL`;
// $4–$6 = ค่าจาก CANCELLED_SQL: แถวต้องเป็นการยกเลิกครั้งเดิมที่ตรวจกับ SMT แล้ว (นำกลับแล้วยกเลิกใหม่ระหว่างนั้น cancelled_at เปลี่ยน)
// $7 = ยอดใน SMT ตอนนี้ (NULL = เพิ่มเอง) ใช้เป็น smt_amount และเป็น amount ด้วยเมื่อยังไม่เคยแก้ หรือแก้อย่างอื่นแต่ยอดยังเท่า smt_amount เดิม ; ยอดเดิมและยอดใหม่อยู่ในประวัติ
//   smt_amount เป็น NULL ได้ ซึ่ง CASE ถือว่าไม่เท่า จึงคงยอดเดิม ; edited = ยอดหลังนำกลับยังต่างจาก SMT (RETURNING เห็นค่าใหม่) คือคงยอดที่การเงินแก้ไว้จริง
// ย้ายข้อมูลการยกเลิกและใบเสร็จเดิมไปต่อท้าย cancel_history แล้วล้างช่องปัจจุบันในคำสั่งเดียว ข้อมูลจึงไม่หายและกดพร้อมกันได้แถวเดียว
// ไม่แตะ smt_key (UNIQUE รวมแถวที่ยกเลิก จึงไม่ซ้ำ) account_code (ตัดสินตอนนำเข้า/ลงรับ) และ updated_by (นำเข้าใหม่ยังอัปเดตแถวที่ไม่เคยแก้ได้)
const RESTORE_SQL = `UPDATE ar_transfer SET
  cancel_history = cancel_history || jsonb_build_array(jsonb_build_object(
    'cancelled_by', cancelled_by, 'cancelled_at', cancelled_at, 'cancel_reason', cancel_reason,
    'receipt_no', receipt_no, 'receipt_date', receipt_date, 'received_by', received_by, 'received_at', received_at,
    'restored_by', $2::text, 'restored_at', now(), 'restore_reason', $3::text,
    'amount', amount, 'smt_amount', smt_amount,
    'new_amount', CASE WHEN updated_by IS NULL OR amount = smt_amount THEN COALESCE($7::numeric, amount) ELSE amount END, 'new_smt_amount', COALESCE($7::numeric, smt_amount))),
  amount = CASE WHEN updated_by IS NULL OR amount = smt_amount THEN COALESCE($7::numeric, amount) ELSE amount END, smt_amount = COALESCE($7::numeric, smt_amount),
  cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL,
  receipt_no = NULL, receipt_date = NULL, received_by = NULL, received_at = NULL
WHERE id = $1 AND cancelled_at = $4::timestamptz AND smt_key IS NOT DISTINCT FROM $5::text AND smt_amount IS NOT DISTINCT FROM $6::numeric
RETURNING amount, smt_amount, COALESCE(amount <> smt_amount, false) AS edited`;
/** response ของ PATCH restore (บาท) ; old = ก่อนนำกลับ, smt null = เพิ่มเอง, edited = คงยอดที่การเงินแก้ไว้ ซึ่งต่างจาก SMT */
type Amounts = { amount: number; smt_amount: number | null };
/** cleared = ล้างการยืนยันว่ารายการนี้ถูกแทนแล้ว เพราะพบคีย์เดิมใน SMT */
export type RestoreResult = { id: string; old: Amounts; now: Amounts; edited: boolean; cleared: boolean };
/** response ของ PATCH edit เมื่อแถวเปลี่ยนหลังเปิดฟอร์ม (409) ให้หน้าโหลดค่าใหม่ */
export type StaleEdit = { error: string; stale: true };

const SORTABLE = ["transfer_date", "ref_doc_no", "fund_name", "account_code", "amount", "source", "status", "receipt_no", "receipt_date"] as const;
const FILTER_GET = {
  account_code: (r) => r.account_code,
  fund_name: (r) => r.fund_name ?? "",
  source: (r) => r.source,
  status: (r) => r.status,
} satisfies RowGetters<TransferRow, string>;
type FilterKey = keyof typeof FILTER_GET;
const FILTERABLE = Object.keys(FILTER_GET) as FilterKey[];
const LABELS: Partial<Record<FilterKey, Record<string, string>>> = { source: SOURCE_LABEL, status: STATUS_LABEL };

const fail = (error: string, status = 400) => Response.json({ error }, { status });
class PatchError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

class StaleError extends Error {}

function sortRows(rows: TransferRow[], sort: (typeof SORTABLE)[number], dir: "asc" | "desc") {
  const sign = dir === "desc" ? -1 : 1;
  return rows.toSorted((a, b) => {
    const x = a[sort], y = b[sort];
    if (x === y) return sign * (Number(a.id) - Number(b.id));
    if (x === null) return 1; // ว่างไว้ท้ายเสมอ
    if (y === null) return -1;
    return sign * (typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y)));
  });
}

const matches = (r: TransferRow, q: string) =>
  [r.ref_doc_no, r.fund_name, r.note, r.account_code, r.account_name, r.receipt_no].some((v) => v?.toLowerCase().includes(q.toLowerCase()));

export async function GET(request: NextRequest) {
  if (!(await auth())) return fail("unauthorized", 401);
  const params = request.nextUrl.searchParams;
  const fy = parseFy(params);
  if (fy === null) return fail("fy ไม่ถูกต้อง");
  const grid = parseGridQuery(params, SORTABLE);
  if (!grid.ok) return fail(grid.error);
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const cf = parseColumnFilters<FilterKey>(params, FILTERABLE);
  if (!cf.ok) return fail(cf.error);
  const { filters, facet, facetQ } = cf.query;

  const all = (await loadRows(fy, await loadAccounts(await loadFunds()))).filter((r) => !q || matches(r, q));
  if (facet) {
    const labels = LABELS[facet];
    return Response.json(facetRows(filterRows(all, filters, FILTER_GET, facet), FILTER_GET[facet], facetQ, labels ? (v) => labels[v] ?? v : undefined));
  }
  const rows = sortRows(filterRows(all, filters, FILTER_GET), sort ?? "transfer_date", sort ? dir : "desc");

  if (format === "xlsx") {
    return xlsxResponse(
      `ar-transfer-${fy}.xlsx`,
      [
        { key: "transfer_date", header: "วันที่โอน", width: 12 },
        { key: "batch", header: "ชุดโอน", width: 10 },
        { key: "ref_doc_no", header: "เลขที่เอกสาร", width: 28 },
        { key: "fund_name", header: "กองทุน", width: 40 },
        { key: "budget_year", header: "งบปี (พ.ศ.)", width: 10 },
        { key: "account_code", header: "รหัสบัญชี", width: 16 },
        { key: "account_name", header: "ชื่อบัญชี", width: 32 },
        { key: "amount", header: "จำนวนเงิน (บาท)", width: 16, type: "money" },
        { key: "smt_amount", header: "ยอดจาก SMT (บาท)", width: 16, type: "money" },
        { key: "source_label", header: "ที่มา", width: 10 },
        { key: "note", header: "หมายเหตุ", width: 30 },
        { key: "status_label", header: "สถานะ", width: 14 },
        { key: "receipt_no", header: "เลขที่ใบเสร็จ", width: 14 },
        { key: "receipt_date", header: "วันที่ใบเสร็จ", width: 12 },
      ],
      rows.map((r) => ({ ...r, source_label: SOURCE_LABEL[r.source], status_label: STATUS_LABEL[r.status] })),
    );
  }
  const body: ArTransferPage = { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length };
  return Response.json(body);
}

/** เพิ่มเอง { transfer_date, ref_doc_no?, account_code, amount, note?, receipt_no?, receipt_date? } (ผู้ที่ login ทุกคน) ไม่กรอกเลขที่ใบเสร็จ = รอออกใบเสร็จ ; มีใบเสร็จตรวจงวดปิดใน lock เดียวกับที่เพิ่ม ; บัญชีลูกหนี้ที่ตัดรายตัวไม่ได้ทุกสถานะ (manualDebtorError) */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return fail("unauthorized", 401);
  const b = await request.json().catch(() => null);
  const today = todayIso();
  const input = parseTransferInput(b, LEDGER_START, today);
  if ("error" in input) return fail(input.error);
  const ref = typeof b?.ref_doc_no === "string" ? b.ref_doc_no.trim() : "";
  if (ref.length > MAX_NOTE) return fail(`เลขที่เอกสารยาวได้ไม่เกิน ${MAX_NOTE} ตัวอักษร`);
  const receipt = typeof b?.receipt_no === "string" && b.receipt_no.trim() ? parseReceiptFields(b, input.transfer_date, today) : null;
  if (receipt && "error" in receipt) return fail(receipt.error);
  try {
    const [row] = await locked(async (tx) => {
      if (receipt) {
        const through = await closedThrough(tx);
        if (through && receipt.receipt_date.slice(0, 7) <= through) throw new PatchError(closedMsg(through), 409);
      }
      const denied = manualDebtorError(null, input.account_code, (await loadDebtorRule(tx)).accounts, STM_SHARED_ACCOUNTS);
      if (denied) throw new PatchError(denied, 409);
      return tx<{ id: string }>(INSERT_SQL, [
        input.transfer_date, ref || null, input.account_code, input.amount, input.note, session.user.name ?? "ไม่ทราบชื่อ", receipt?.receipt_no ?? null, receipt?.receipt_date ?? null,
      ]);
    });
    return Response.json(row);
  } catch (e) {
    if (e instanceof PatchError) return fail(e.message, e.status);
    throw e;
  }
}

/**
 * นำแถวที่ยกเลิกกลับมาเป็นรอออกใบเสร็จ ; แถว SMT ต้องยังมีใน SMT ตอนนี้ตาม restoreAmount และใช้ยอดปัจจุบัน (ถามก่อนถือ lock เพราะ SMT ช้าได้ถึง 20 วินาที) แล้วเทียบใน lock ว่าแถวยังเหมือนที่ตรวจ
 * แถวเพิ่มเองไม่มีแหล่งให้ตรวจ ; ไม่ตรวจงวดปิดหรือการตัดหนี้: ทั้งแถวที่ยกเลิกและแถวรอออกใบเสร็จไม่อยู่ในสมุด งวดปิดและใบเสร็จเดิมของชุดที่ตัดแล้วตรวจตอนลงรับ
 * พบคีย์เดิมใน SMT แม้นำกลับไม่ได้ (รอโอน ซ้ำ ยอด 0) = บันทึกว่าพบและล้างการยืนยันว่าถูกแทน (markSeen) เพราะคีย์ไม่ได้หายแล้ว ; ไม่พบคีย์ = นำกลับไม่ได้ การยืนยันคงอยู่
 * shortcut: หลังนำกลับ SMT เปลี่ยนได้อีกก่อนลงรับ (เหมือนแถวรอออกใบเสร็จทุกแถว), ถ้าเกิดจริงให้ตรวจ SMT ตอนลงรับด้วย
 */
async function restore(id: string, reason: string, name: string): Promise<Response> {
  const [row] = await insightQuery<{ smt_key: string | null; amount: string; smt_amount: string | null; cancelled_at: string }>(CANCELLED_SQL, [id]);
  if (!row) return fail("ไม่พบรายการที่ยกเลิกนี้ หรือนำกลับมาแล้ว โหลดหน้าใหม่", 404);
  let total: number | null = null;
  const key = row.smt_key;
  const seen = (tx: Parameters<typeof markSeen>[0]) => markSeen(tx, key ? [key] : [], name, "พบรายการเดิมใน SMT อีกครั้งตอนนำรายการกลับมา");
  const CLEARED = " และล้างการยืนยันว่ารายการนี้ถูกแทนแล้ว รายการนี้จึงกลับมากันการตัดหนี้";
  if (key) {
    const q = keyQuery(key);
    const source = SMT_SOURCES.find((s) => s === q.source);
    if (!source) return fail("ยังไม่ได้นำรายการกลับมา: ตรวจแหล่งเงินของรายการนี้กับ SMT ไม่ได้ ให้แจ้งทีมพัฒนา", 409);
    let smt: Awaited<ReturnType<typeof fetchSmt>>;
    try {
      smt = await fetchSmt(q.fy, todayIso(), source);
    } catch (e) {
      return fail(`ยังไม่ได้นำรายการกลับมา: ${smtErrorText(e as Error)}`, 502);
    }
    const live = restoreAmount(key, smt);
    if ("error" in live) {
      const cleared = smt.some((r) => smtKey(r) === key) ? await locked(seen) : [];
      return fail(`${live.error}${cleared.length ? CLEARED : ""}`, 409);
    }
    total = live.total;
  }
  try {
    type Restored = { amount: string; smt_amount: string | null; edited: boolean };
    // ล้างการยืนยันก่อน: constraint ไม่ให้แถวที่ยืนยันว่าถูกแทนกลับมาใช้
    const { done, cleared } = await locked(async (tx) => {
      const cleared = await seen(tx);
      const [done] = await tx<Restored>(RESTORE_SQL, [id, name, reason, row.cancelled_at, row.smt_key, row.smt_amount, total]);
      return { done, cleared };
    });
    if (!done) return fail(`ยังไม่ได้นำรายการกลับมา: รายการนี้เปลี่ยนไประหว่างตรวจสอบ โหลดหน้าใหม่แล้วลองอีกครั้ง${cleared.length ? CLEARED : ""}`, 409);
    const amounts = (r: Omit<Restored, "edited">): Amounts => ({ amount: Number(r.amount), smt_amount: r.smt_amount === null ? null : Number(r.smt_amount) });
    return Response.json({ id, old: amounts(row), now: amounts(done), edited: done.edited, cleared: cleared.length > 0 } satisfies RestoreResult);
  } catch (e) {
    if ((e as { code?: string }).code === "42703") return fail("ยังไม่ได้รัน migration นำรายการโอนกลับมา (202612011540_ar_transfer_restore.sql)", 503);
    throw e;
  }
}

/**
 * ไม่นำแถว SMT มาลงบัญชีได้เฉพาะเมื่อคีย์ไม่อยู่ใน SMT สถานะโอนแล้ว (liveInSmt) ; ดึงไม่ได้ = 502 ไม่ยกเลิก ; แถวเพิ่มเองไม่ตรวจ
 * ถาม SMT ก่อนถือ lock (ช้าได้ถึง 20 วินาที) ; smt_key แก้ไม่ได้จึงอ่านก่อน lock ได้ ส่วนสถานะแถวตรวจใน lock ตามเดิม
 */
async function cancelBlock(id: string): Promise<Response | null> {
  const [row] = await insightQuery<{ smt_key: string | null }>("SELECT smt_key FROM ar_transfer WHERE id = $1 AND cancelled_at IS NULL", [id]);
  const key = row?.smt_key;
  if (!key) return null; // ไม่พบ (ตอบ 404 ใน lock) หรือเพิ่มเอง
  const q = keyQuery(key);
  const source = SMT_SOURCES.find((s) => s === q.source);
  if (!source) return fail("ยังไม่ได้ยกเลิก: ตรวจแหล่งเงินของรายการนี้กับ SMT ไม่ได้ ให้แจ้งทีมพัฒนา", 409);
  try {
    return liveInSmt(key, await fetchSmt(q.fy, todayIso(), source)) ? fail(LIVE_IN_SMT, 409) : null;
  } catch (e) {
    return fail(`ยังไม่ได้ยกเลิก: ${smtErrorText(e as Error)}`, 502);
  }
}

/**
 * แก้ { id, action: "edit", transfer_date, account_code, amount, note, original } (original = สี่ค่านี้และใบเสร็จตอนเปิดฟอร์ม ไม่ตรงกับแถวที่ล็อก = 409 stale ไม่เขียน ; smt_amount คงเดิม), ไม่นำมาลงบัญชี { id, action: "cancel", reason }
 *   หรือนำที่ยกเลิกกลับมา { id, action: "restore", reason } (restore ด้านบน) ; ผู้ที่ login ทุกคน บันทึกชื่อและเหตุผล ; ไม่นำมาลงบัญชีตรวจ SMT ก่อน (cancelBlock)
 * แถวรอออกใบเสร็จยังไม่ลงบัญชี แก้ยอด/บัญชีหรือยกเลิกได้ ; แถวที่รับแล้วยกเลิกไม่ได้จนกว่าจะยกเลิกการรับ ส่วนแก้ยอด/บัญชีต้องผ่าน receiptLock ของค่าเดิม (งวดปิดของวันที่ใบเสร็จ, ใช้ตัดหนี้รายตัวแล้ว, ยอดที่ลดเกินเงินเหมาจ่ายที่เหลือ)
 *   ย้ายบัญชีตรวจทั้งบัญชีเดิมและบัญชีใหม่: ยอดบวกเข้าบัญชีใหม่ได้เพราะเป็นวงเงินของรอบที่ยังไม่ตัด ส่วนยอดติดลบลดวงเงิน จึงต้องไม่เกินเงินที่เหลือเหมือนการถอน
 *   แถวเพิ่มเองเปลี่ยนเข้าบัญชีลูกหนี้ที่ตัดรายตัวไม่ได้ทุกสถานะ (manualDebtorError) ; ไม่เปลี่ยนบัญชีไม่ตรวจ แถวเดิมจึงยังแก้หมายเหตุหรือย้ายออกได้
 *   แก้วันที่โอน บัญชี หรือยอดของแถว SMT ที่รับแล้วไม่ได้เมื่อใบเสร็จของชุดโอนอยู่ในประวัติส่งออก GL (exportLock) และย้ายเงินที่มาหลังตัดหนี้หรือที่ไม่พบ REP เข้าบัญชีลูกหนี้ตัดรายตัวไม่ได้ (lateReasons)
 * แก้แค่หมายเหตุของแถว SMT ที่ยังไม่เคยแก้ไม่นับเป็นการแก้ (ไม่ตั้ง updated_by) จึงไม่เก็บชื่อและเวลาของการแก้หมายเหตุนั้น เพราะไม่มีช่องแยก ; แถวอื่นบันทึกผู้แก้ทุกครั้ง
 * แก้วันที่โอนของชุดที่ใช้ตัดหนี้แล้วไม่ได้ทุกสถานะ เพราะวันที่โอนอยู่ในคีย์ที่จับคู่กับชุดตัดหนี้ (settleRef) แก้แล้วจะหลุดจาก lock
 * และย้ายเข้าชุดที่ใช้ตัดหนี้แล้วก็ไม่ได้ (ชุดนั้นจะมีหลายใบเสร็จ/ยอดไม่ตรง) จึงตรวจทั้งคีย์เดิมและคีย์ใหม่
 */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return fail("unauthorized", 401);
  const body = parseTransferPatch(await request.json().catch(() => null), LEDGER_START, todayIso());
  if ("error" in body) return fail(body.error);
  const name = session.user.name ?? "ไม่ทราบชื่อ";
  if (body.action === "restore") return restore(body.id, body.reason, name);
  const blocked = body.action === "cancel" ? await cancelBlock(body.id) : null;
  if (blocked) return blocked;
  try {
    await locked(async (tx) => {
      // ค่าเดิมจากฟอร์มเทียบกับแถวที่ล็อกแล้ว (sameOriginal) จึงใช้ตัดสินก่อนล็อกแถวได้ว่าต้องถือ lock ประวัติ GL ไหม
      const changes = (o: Pick<SettleKeys, "transfer_date"> & { account_code: string; amount: number }) =>
        body.action === "edit" && (body.transfer_date !== o.transfer_date || body.account_code !== o.account_code || body.amount !== o.amount);
      if (body.action === "edit" && body.original.receipt_date && changes(body.original)) await lockExports(tx, body.id);
      const [cur] = await tx<SettleKeys & { account_code: string; amount: string; note: string | null; receipt_no: string | null; receipt_date: string | null; updated_by: string | null }>(CURRENT_SQL, [body.id]);
      if (!cur) throw new PatchError("ไม่พบรายการนี้ หรือยกเลิกไปแล้ว", 404);
      if (body.action === "cancel") {
        if (cur.receipt_date) throw new PatchError("รายการนี้ลงรับแล้ว ยกเลิกการรับก่อน แล้วจึงเลือกไม่นำรายการนี้มาลงบัญชีได้ ถ้าใบเสร็จผิดให้ยกเลิกการรับแล้วลงรับใหม่", 409);
        await tx(CANCEL_SQL, [body.id, name, body.reason]);
        return;
      }
      if (!sameOriginal(cur, body.original)) throw new StaleError();
      const money = body.account_code !== cur.account_code || body.amount !== Number(cur.amount);
      const moved = body.transfer_date !== cur.transfer_date;
      const recoded = body.account_code !== cur.account_code;
      const rule = recoded ? await loadDebtorRule(tx) : null;
      const denied = rule && manualDebtorError(cur.smt_key, body.account_code, rule.accounts, STM_SHARED_ACCOUNTS);
      if (denied) throw new PatchError(denied, 409);
      if (cur.receipt_date) {
        if (body.transfer_date > cur.receipt_date) throw new PatchError("วันที่โอนต้องไม่หลังวันที่ใบเสร็จ", 400);
        // ยอดที่ถอนต่อบัญชี: บัญชีเดิม = ส่วนที่ลด ; ย้ายบัญชี = ทั้งยอดเดิมจากบัญชีเดิม และยอดใหม่กลับเครื่องหมายของบัญชีใหม่ (แถวติดลบเข้าไปลดเงินของบัญชีใหม่)
        const removed = recoded
          ? [cur, { ...cur, account_code: body.account_code, amount: -body.amount }]
          : [{ ...cur, amount: Number(cur.amount) - body.amount }];
        const why = money ? await receiptLock(tx, removed, cur.receipt_date, await closedThrough(tx)) : null;
        if (why) throw new PatchError(why, 409);
        if (cur.smt_key && rule) {
          const check = rule.accounts.has(body.account_code) && !rule.accounts.has(cur.account_code) ? await lateReasons(tx, [{ ...cur, id: body.id }]) : null;
          const late = check?.hold.get(body.id) ?? (check?.late.has(body.id) ? "ไม่มีหนี้ให้เงินนี้ตัดแล้ว (มาหลังตัดหนี้ครบ หรือเงินอุทธรณ์ที่ไม่มีหนี้คงเหลือ) จึงลงบัญชีส่วนต่างหรือ 3102010102.201 ตามกติกาการเงิน" : undefined);
          if (late) throw new PatchError(`ย้ายเงินนี้เข้าบัญชีลูกหนี้ที่ตัดรายตัวไม่ได้: ${late} ถ้าย้าย เงินจะหายจากสมุดรายวัน ให้คงบัญชีเดิมไว้`, 409);
        }
      }
      if (moved) {
        const why = (await settledLock(tx, cur)) ?? (await settledLock(tx, { ...cur, transfer_date: body.transfer_date }));
        if (why) throw new PatchError(why, 409);
      }
      // ตรวจประวัติ GL ท้ายสุด เพื่อไม่ให้ไปยกเลิกประวัติทั้งที่ติดข้ออื่นอยู่
      const exported = cur.receipt_date && (money || moved) ? await exportLock(tx, [cur.smt_key]) : null;
      if (exported) throw new PatchError(exported, 409);
      await tx(EDIT_SQL, [body.id, body.transfer_date, body.account_code, body.amount, body.note, name, money || moved || !cur.smt_key || cur.updated_by !== null]);
    });
  } catch (e) {
    if (e instanceof StaleError)
      return Response.json({ error: "ยังไม่ได้บันทึก: รายการนี้เปลี่ยนไปหลังเปิดฟอร์ม โหลดค่าล่าสุดแล้ว เปิดรายการนี้เพื่อตรวจและแก้อีกครั้ง", stale: true } satisfies StaleEdit, { status: 409 });
    if (e instanceof PatchError) return fail(e.message, e.status);
    return exportError(e) ?? notMigrated(e);
  }
  return Response.json({ id: body.id });
}
