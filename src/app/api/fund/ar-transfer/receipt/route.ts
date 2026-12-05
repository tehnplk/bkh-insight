import { auth } from "@/auth";
import { formatBaht, formatCount } from "@/lib/number-format";
import { todayIso } from "@/lib/thai-date";
import { LEDGER_START } from "../../ar-sync/ledger";
import { locked } from "../../ar-sync/sync";
import { closedThrough } from "../../ar-trial-balance/trial-balance";
import { notMigrated } from "../../ar-settle/sql";
import { STM_SHARED_ACCOUNTS } from "../../ar-settle/settle";
import { KEEP_PENDING, capLateAccounts, closedMsg, exportError, exportLock, lateReasons, loadDebtorRule, loadFundMap, lockExports, receiptLock, receiptText, usedReceipts, type SettleKeys } from "../data";
import { isIpAppeal, manualDebtorError, parseReceiptAction, receiveAccount, rowSide, sameReceipt, settleRef, type Seen } from "../transfer";

/** response ของ POST /api/fund/ar-transfer/receipt */
export type ReceiptResult = { n: number };
export type ReceiptLine = { id: string; ref_doc_no: string | null; fund_name: string | null; amount: number };
/** response 409 เมื่อมีแถวที่ยังลงรับไม่ได้ (lateReasons hold: เงินที่ยังตัดสินบัญชีไม่ได้ หรือไม่พบ REP ; ยังไม่ลงรับแถวใด) ; rest = รายการที่รับได้ ให้ยืนยันแล้วส่ง ids + n + amount กลับมา ; null = ไม่มี */
export type LateReceipt = { error: string; late: (ReceiptLine & { reason: string })[]; rest: ({ lines: ReceiptLine[] } & Seen) | null };

class ReceiptError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
class LateError extends Error {
  constructor(readonly body: LateReceipt) {
    super(body.error);
  }
}

// แถวรอออกใบเสร็จ (ไม่ยกเลิก) ของชุดโอน SMT ($1 วันที่โอน, $2 batchNo ช่องที่ 3 ของ smt_key) หรือของ id ($1) ; ล็อกแถวไว้จนจบ transaction หลายแถวล็อกตาม id เหมือน import
const PENDING_COLS = "id::text AS id, smt_key, ref_doc_no, fund_key, fund_name, account_code, amount, transfer_date, updated_by IS NOT NULL AS edited";
const BATCH_SQL = `SELECT ${PENDING_COLS} FROM ar_transfer
WHERE source = 'smt' AND transfer_date = $1 AND split_part(smt_key, '|', 3) = $2 AND cancelled_at IS NULL AND receipt_date IS NULL ORDER BY id FOR UPDATE`;
const ROW_SQL = `SELECT ${PENDING_COLS} FROM ar_transfer WHERE id = $1 AND cancelled_at IS NULL AND receipt_date IS NULL FOR UPDATE`;
// account_code ตาม receiveAccount (งบปีก่อนปีงบของวันที่ใบเสร็จ -> PRIOR_YEAR_ACCOUNT ยกเว้นงวดที่ตัดรายตัวและเงินเรียกคืน UC IP ; เงินที่ไม่มีหนี้ให้ตัด -> lateAccount) ; updated_by คงเดิม นำเข้าใหม่ไม่ทับเพราะรับแล้ว
const RECEIVE_SQL = `UPDATE ar_transfer t SET receipt_no = $2, receipt_date = $3, received_by = $4, received_at = now(), account_code = x.account_code
FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, account_code text)
WHERE t.id = x.id AND t.cancelled_at IS NULL AND t.receipt_date IS NULL`;
const RECEIVED_COLS = "id::text AS id, smt_key, ref_doc_no, transfer_date, account_code, amount, receipt_date";
const RECEIVED_SQL = `SELECT ${RECEIVED_COLS} FROM ar_transfer WHERE id = $1 AND cancelled_at IS NULL AND receipt_date IS NOT NULL FOR UPDATE`;
// แถวของชุดโอน ($1 วันที่โอน, $2 batchNo, $3 แหล่งเงิน UC/LGO) ที่รับด้วยใบเสร็จ $4 วันที่ $5 (เลขที่ NULL ได้) เท่านั้น
const RECEIVED_BATCH_SQL = `SELECT ${RECEIVED_COLS} FROM ar_transfer
WHERE source = 'smt' AND transfer_date = $1 AND split_part(smt_key, '|', 3) = $2 AND split_part(smt_key, '|', 1) = $3
  AND receipt_no IS NOT DISTINCT FROM $4::text AND receipt_date = $5 AND cancelled_at IS NULL ORDER BY id FOR UPDATE`;
// ต่อท้ายใบเสร็จที่ถูกล้างใน unreceive_history ; ถ้าครั้งล่าสุดใน unreceived_* ยังไม่อยู่ในประวัติ (ยกเลิกก่อน migration 202612011550) ใส่ก่อนครั้งใหม่ครั้งเดียว
const UNRECEIVE_SQL = `UPDATE ar_transfer SET
  unreceive_history = unreceive_history
    || CASE WHEN unreceived_at IS NULL OR unreceive_history @> jsonb_build_array(jsonb_build_object('unreceived_at', unreceived_at)) THEN '[]'::jsonb
       ELSE jsonb_build_array(jsonb_build_object('unreceived_by', unreceived_by, 'unreceived_at', unreceived_at, 'unreceive_reason', unreceive_reason)) END
    || jsonb_build_array(jsonb_build_object(
      'receipt_no', receipt_no, 'receipt_date', receipt_date, 'received_by', received_by, 'received_at', received_at,
      'unreceived_by', $2::text, 'unreceived_at', now(), 'unreceive_reason', $3::text)),
  receipt_no = NULL, receipt_date = NULL, received_by = NULL, received_at = NULL,
  unreceived_by = $2, unreceived_at = now(), unreceive_reason = $3
WHERE id = ANY($1::bigint[]) AND cancelled_at IS NULL AND receipt_date IS NOT NULL`;
const cents = (v: string | number) => Math.round(Number(v) * 100);

/** จำนวนหรือยอดของแถวที่ล็อกแล้วไม่เท่าที่ผู้ใช้เห็น = 409 */
function checkSeen(rows: { amount: string }[], seen: Seen, what: string, action: string) {
  const total = rows.reduce((s, r) => s + cents(r.amount), 0);
  if (rows.length !== seen.n || total !== cents(seen.amount))
    throw new ReceiptError(`${what}เปลี่ยนจากที่แสดง ตอนนี้มี ${formatCount(rows.length)} รายการ ${formatBaht(total / 100)} บาท ยังไม่ได้${action} โหลดหน้าใหม่แล้วตรวจอีกครั้ง`, 409);
}

/**
 * ลงรับ { action: "receive", transfer_date, batch | id, n, amount, receipt_no, receipt_date }: ทุกแถวที่ยังรอออกใบเสร็จของชุดโอน (หรือแถวเดียว)
 *   จำนวนหรือยอดไม่เท่าที่ผู้ใช้เห็นก่อนกด = 409 ไม่ลงรับเลย ; เดือนใบเสร็จตัดหนี้เหมาจ่ายไปแล้วก็รับได้ เงินเป็นวงเงินของรอบที่ยังไม่ตัดในปีงบเดียวกัน
 *   ชุดโอน UC ที่ใช้ตัดหนี้แล้วต้องใช้ใบเสร็จเดิม (1 ชุดโอน = 1 ใบเสร็จ) ; REP อปท. ไม่กัน เพราะเงินของ REP เดียวมาคนละชุดโอน/ใบเสร็จได้ (repGate ใช้ใบล่าสุด)
 *   บัญชีของแถวใดขึ้นกับ mapping ที่ยังไม่มี (receiveAccount คืน null) = 409 ไม่ลงรับเลย ; เงินเหมาจ่ายติดลบหลังตัดเดือนแล้วลง .229 (capLateAccounts)
 *   แถวเพิ่มเองที่อยู่บัญชีลูกหนี้ที่ตัดรายตัว = 409 (manualDebtorError)
 *   เงิน UC IP ที่ไม่มีหนี้ให้ตัด (lateReasons late: มาหลังตัดกองทุนครบ ข้อ 13 หรืออุทธรณ์ยอดบวก ข้อ 9.1) ลงรับเข้า lateAccount (.232/.231/3102010102.201) แทนบัญชีลูกหนี้
 *   ยังตัดสินไม่ได้ (แยกกองทุนไม่ได้, ตัดทั้งบรรทัดแบบเดิม, อุทธรณ์ที่ยังมีหนี้คงเหลือ) หรือ อปท. ที่ใช้ตัดแล้ว/ไม่พบบรรทัดของ REP (lateReasons hold) = 409 LateReceipt ไม่ลงรับเลย ; ผู้ใช้ยืนยันรับเฉพาะที่เหลือแล้วส่ง ids มาใหม่ ซึ่งคำนวณใหม่ใน lock
 *     และ ids ต้องเป็นแถวที่รับได้ทั้งหมดของชุดพอดี ไม่งั้น 409 จึงไม่มีการข้ามแถวเอง และไม่มีทางรับแถวที่ติดเหตุผลเหล่านี้
 * ยกเลิกการรับ { action: "unreceive", id | ...ReceiptBatch, reason }: แถวเดียว หรือทุกแถวของใบเสร็จหนึ่งใบในชุดโอน (แถวใดยกเลิกไม่ได้ = ไม่ยกเลิกเลย
 *   และ 409 เมื่อจำนวนหรือยอดไม่เท่าที่ผู้ใช้เห็นก่อนยืนยัน) ห้ามเมื่อวันที่ใบเสร็จอยู่ในงวดที่ปิด ใช้ตัดหนี้รายตัวแล้ว หรือถอนทั้งหมดแล้วเงินไม่พอชุดเหมาจ่าย (receiptLock)
 *   หรือใบเสร็จของชุดโอนอยู่ในประวัติส่งออก GL ที่ยังไม่ยกเลิก (exportLock)
 * ผู้ที่ login ทุกคน (การเงิน) บันทึกชื่อจาก session ; ทำภายใต้ lock ของ ar_ledger เดียวกับการยืนยันตัดหนี้เหมาจ่าย
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = parseReceiptAction(await request.json().catch(() => null), LEDGER_START, todayIso());
  if ("error" in body) return Response.json({ error: body.error }, { status: 400 });
  const name = session.user.name ?? "ไม่ทราบชื่อ";
  try {
    const result = await locked(async (tx): Promise<ReceiptResult> => {
      const through = await closedThrough(tx);
      if (body.action === "unreceive") {
        await lockExports(tx, "id" in body ? body.id : undefined);
        const b = "target" in body ? body.target : null;
        const rows = await tx<SettleKeys & { id: string; account_code: string; amount: string; receipt_date: string }>(
          "id" in body ? RECEIVED_SQL : RECEIVED_BATCH_SQL,
          "id" in body ? [body.id] : [body.target.transfer_date, body.target.batch, body.target.scheme, body.target.receipt_no, body.target.receipt_date],
        );
        if (!rows.length) throw new ReceiptError(b ? "ไม่พบรายการที่ลงรับแล้วของใบเสร็จนี้ในชุดโอน อาจยกเลิกการรับไปแล้ว โหลดหน้าใหม่" : "ไม่พบรายการที่ลงรับแล้ว หรือยกเลิกไปแล้ว", 404);
        // ทุกแถวเป็นใบเสร็จเดียวกัน ; ตรวจประวัติ GL ท้ายสุด เพื่อไม่ให้ไปยกเลิกประวัติทั้งที่ติดข้ออื่นอยู่
        const why = (await receiptLock(tx, rows, rows[0].receipt_date, through)) ?? (await exportLock(tx, rows.map((r) => r.smt_key)));
        if (why) throw new ReceiptError(b ? `ยกเลิกการรับทั้งชุดไม่ได้ ไม่มีรายการใดเปลี่ยน: ${why}` : why, 409);
        if (b) checkSeen(rows, b, "รายการของใบเสร็จนี้", "ยกเลิก");
        await tx(UNRECEIVE_SQL, [rows.map((r) => r.id), name, body.reason]);
        return { n: rows.length };
      }
      if (through && body.receipt_date.slice(0, 7) <= through) throw new ReceiptError(closedMsg(through), 409);
      const t = body.target;
      const rows = await tx<SettleKeys & { id: string; fund_key: string | null; fund_name: string | null; account_code: string; amount: string; edited: boolean }>(
        "id" in t ? ROW_SQL : BATCH_SQL,
        "id" in t ? [t.id] : [t.transfer_date, t.batch],
      );
      if (!rows.length) throw new ReceiptError("ไม่พบรายการรอออกใบเสร็จของชุดนี้ อาจลงรับไปแล้ว", 404);
      if (!body.ids) checkSeen(rows, body.seen, "รายการรอออกใบเสร็จ", "ลงรับ");
      if (rows.some((r) => body.receipt_date < r.transfer_date)) throw new ReceiptError("วันที่ใบเสร็จต้องไม่ก่อนวันที่โอน", 400);
      const map = await loadFundMap(tx);
      const rule = await loadDebtorRule(tx);
      const updates = rows.map((r) => ({ id: r.id, account_code: receiveAccount(r, body.receipt_date, rule, map) }));
      const unmapped = new Set(rows.filter((_, i) => updates[i].account_code === null).map((r) => {
        const side = rowSide({ refDocNo: r.ref_doc_no });
        return `${r.fund_name ?? "ไม่มีชื่อ"} ${r.fund_key}${side ? ` ฝั่ง ${side}` : ""}`;
      }));
      if (unmapped.size)
        throw new ReceiptError(`ยังไม่ได้ลงรับรายการใด เพราะต้องรู้บัญชีที่จับคู่ของกองทุน ${[...unmapped].join(", ")} แต่ยังไม่ได้จับคู่หรือตั้งเป็นไม่ใช้ ให้ผู้ดูแลจับคู่ที่ตาราง "กองทุนใน SMT" แล้วลงรับอีกครั้ง`, 409);
      const capped = await capLateAccounts(tx, rows.map((r, i) => ({ ...r, account_code: updates[i].account_code })), body.receipt_date);
      capped.forEach((code, i) => (updates[i].account_code = code));
      const denied = rows.map((r, i) => manualDebtorError(r.smt_key, updates[i].account_code!, rule.accounts, STM_SHARED_ACCOUNTS)).find(Boolean);
      if (denied) throw new ReceiptError(denied, 409);
      // อุทธรณ์ยอดบวกที่ยังไม่แก้ตรวจเสมอ: บัญชีระหว่างรอออกใบเสร็จอาจเป็นรายได้หรือ 3102010102.201 ตามงบปี แต่ต้องตัดหนี้ก่อนถ้ายังมี (ข้อ 9.1) ; แถวที่การเงินแก้ไปบัญชีอื่นแล้วคงบัญชีนั้น
      const { hold: late, late: settled } = await lateReasons(tx, rows.filter((r, i) => rule.accounts.has(updates[i].account_code!) || (!r.edited && isIpAppeal(r))));
      rows.forEach((r, i) => settled.has(r.id) && (updates[i].account_code = receiveAccount(r, body.receipt_date, rule, map, true)));
      const rest = rows.filter((r) => !late.has(r.id));
      if (body.ids) {
        const ids = new Set(body.ids);
        if (ids.size !== rest.length || !rest.every((r) => ids.has(r.id))) throw new ReceiptError("รายการที่รับได้ของชุดนี้เปลี่ยนจากที่แสดง ยังไม่ได้ลงรับ โหลดหน้าใหม่แล้วตรวจอีกครั้ง", 409);
        checkSeen(rest, body.seen, "รายการที่รับได้", "ลงรับ");
      } else if (late.size) {
        const line = ({ id, ref_doc_no, fund_name, amount }: (typeof rows)[number]): ReceiptLine => ({ id, ref_doc_no, fund_name, amount: Number(amount) });
        throw new LateError({
          error: `ยังไม่ได้ลงรับรายการใด เพราะมี ${formatCount(late.size)} รายการที่ยังรับไม่ได้ตามเหตุผลของแต่ละรายการ ${KEEP_PENDING}`,
          late: rows.filter((r) => late.has(r.id)).map((r) => ({ ...line(r), reason: late.get(r.id)! })),
          rest: rest.length ? { lines: rest.map(line), n: rest.length, amount: rest.reduce((s, r) => s + cents(r.amount), 0) / 100 } : null,
        });
      }
      const uc = rest.find((r) => settleRef(r).smt_batch); // ทุกแถว UC ในคำขอเดียวอยู่ชุดโอนเดียวกัน
      const used = uc ? await usedReceipts(tx, uc) : [];
      if (!sameReceipt(used, body)) throw new ReceiptError(`ชุดโอนนี้ใช้ตัดลูกหนี้ไปแล้ว ต้องลงรับด้วยใบเสร็จเดิม (${receiptText(used)})`, 409);
      await tx(RECEIVE_SQL, [JSON.stringify(updates.filter((u) => !late.has(u.id))), body.receipt_no, body.receipt_date, name]);
      return { n: rest.length };
    });
    return Response.json(result);
  } catch (e) {
    if (e instanceof ReceiptError) return Response.json({ error: e.message }, { status: e.status });
    if (e instanceof LateError) return Response.json(e.body, { status: 409 });
    if (body.action === "unreceive" && (e as { code?: string }).code === "42703")
      return Response.json({ error: "ยังไม่ได้ยกเลิกการรับ: ยังไม่ได้รัน migration ประวัติยกเลิกการรับ (202612011550_ar_transfer_unreceive_history.sql)" }, { status: 503 });
    return exportError(e) ?? notMigrated(e);
  }
}
