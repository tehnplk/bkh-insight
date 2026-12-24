import { auth } from "@/auth";
import { insightQuery, insightTransaction, type InsightTx } from "@/lib/db";
import { formatBaht } from "@/lib/number-format";
import { todayIso } from "@/lib/thai-date";
import { journalLines } from "../ar-journal/journal";
import { fiscalStart } from "../ar-trial-balance/trial-balance";
import { MAX_DECIDE_IDS, diffError, overReduces, parseKind, type AdjustKind } from "./adjust";

export type AdjustRequest = {
  id: string;
  patient_type: "OP" | "IP";
  ref: string;
  vn: string | null;
  an: string | null;
  account_code: string | null;
  balance: string | null;
  amount: string;
  kind: AdjustKind;
  reason: string;
  status: "pending" | "approved" | "rejected";
  requested_by: string;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
};
/** response ของ GET /api/fund/ar-adjust : รออนุมัติทั้งหมด + ตัดสินแล้ว 50 รายการล่าสุด */
export type AdjustData = { requests: AdjustRequest[]; canApprove: boolean; me: string };
/** response ของ GET /api/fund/ar-adjust?patient_type=&ref= : คงเหลือ และบัญชีคู่ถ้าปิดเป็นส่วนต่างวันนี้ (error = ปิดไม่ได้) */
export type DiffPreview = { balance: string; account_code: string | null; diff_code: string | null; error: string | null };

// ยอดคงเหลือทางบัญชีของหนี้ = ทุก source ของ (patient_type, ref) ; ข้อมูลหนี้จากแถว set
const LIST_SQL = `SELECT q.id, q.patient_type, q.ref, s.vn, s.an, s.account_code, b.balance, q.amount, COALESCE(to_jsonb(q)->>'kind', 'adjust') AS kind, q.reason, q.status, q.requested_by,
  to_char(q.requested_at, 'YYYY-MM-DD HH24:MI') AS requested_at, q.decided_by, to_char(q.decided_at, 'YYYY-MM-DD HH24:MI') AS decided_at, q.decision_note
FROM (
  (SELECT * FROM ar_adjust_request WHERE status = 'pending')
  UNION ALL
  (SELECT * FROM ar_adjust_request WHERE status <> 'pending' ORDER BY decided_at DESC LIMIT 50)
) q
LEFT JOIN ar_ledger s ON s.patient_type = q.patient_type AND s.ref = q.ref AND s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt')
LEFT JOIN LATERAL (SELECT SUM(x.amount) AS balance FROM ar_ledger x WHERE x.patient_type = q.patient_type AND x.ref = q.ref
  AND x.source IN (s.source, 'stm', 'manual', 'fwf', 'capitation', 'arrears')) b ON true
ORDER BY q.status = 'pending' DESC, COALESCE(q.decided_at, q.requested_at) DESC`;
const SET_ROW_SQL = `SELECT s.source, s.ref, s.vn, s.an, s.patient_type, s.ref_date, s.pttype, s.hipdata_code, s.hospmain, s.hospmain_chwpart, s.account_code,
  a.diff_under_code, a.clear_code
FROM ar_ledger s LEFT JOIN ar_account a ON a.code = s.account_code
WHERE s.patient_type = $1 AND s.ref = $2 AND s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt')`;
// ยอดคงเหลือทางบัญชีทุก source ของหนี้ (0 ถ้าไม่มีแถว)
const BALANCE_SQL = "SELECT COALESCE(SUM(amount), 0) AS balance FROM ar_ledger WHERE patient_type = $1 AND ref = $2";
type Debt = Record<"source" | "ref" | "vn" | "an" | "patient_type" | "ref_date" | "pttype" | "hipdata_code" | "hospmain" | "hospmain_chwpart" | "account_code" | "diff_under_code" | "clear_code", string | null>;

/** หนี้ + คงเหลือ + บัญชีคู่ที่สมุดรายวันลงเมื่อปิดเป็นส่วนต่างวันนี้ (journalLines ที่เดียว: diff_under_code หรือบัญชีปีงบก่อนตาม prior_year ของ ar-journal) */
async function loadDebt(q: InsightTx, patientType: string, ref: string) {
  const [debt] = await q<Debt>(SET_ROW_SQL, [patientType, ref]);
  if (!debt) return null;
  const [{ balance }] = await q<{ balance: string }>(BALANCE_SQL, [patientType, ref]);
  const [line] = journalLines([{
    account_code: debt.account_code, account_name: null, kind: "diff", source: "manual", prior_year: (debt.ref_date ?? "") < fiscalStart(todayIso().slice(0, 7)),
    revenue_code: null, diff_under_code: debt.diff_under_code, diff_over_code: null, n: 1, amount: -1,
  }]);
  return { debt, balance, diffCode: line.dr_code, diffError: diffError(debt.account_code, debt.clear_code, line.dr_code) };
}
const overText = (balance: string) => `คงเหลือตอนนี้ ${formatBaht(Number(balance))} บาท`;
// หนี้ย่อยของ ar-sync ต่อท้ายด้วย :CR หรือ :LENS (มีจริงหรือไม่ดูจากแถว set)
const REF_RE = /^\d{1,15}(:[A-Z]{1,8})?$/;
const bad = (error: string, status = 400) => Response.json({ error }, { status });

// ไม่มี query = รายการคำขอ ; ?patient_type=&ref= = ข้อมูลก่อนส่งคำขอปิดเป็นส่วนต่าง (DiffPreview)
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return bad("unauthorized", 401);
  const params = new URL(request.url).searchParams;
  if (params.has("ref")) {
    const pt = params.get("patient_type");
    const ref = params.get("ref") ?? "";
    if ((pt !== "OP" && pt !== "IP") || !REF_RE.test(ref)) return bad("ส่ง patient_type (OP/IP) และ ref");
    const d = await loadDebt(insightQuery, pt, ref);
    if (!d) return bad("ไม่พบลูกหนี้นี้ในสมุดลูกหนี้", 404);
    const preview: DiffPreview = { balance: d.balance, account_code: d.debt.account_code, diff_code: d.diffCode, error: d.diffError };
    return Response.json(preview);
  }
  const body: AdjustData = { requests: await insightQuery<AdjustRequest>(LIST_SQL), canApprove: session.user.role === "admin", me: session.user.name ?? "" };
  return Response.json(body);
}

// ขอปรับปรุง: { patient_type, ref, amount (บวก = เพิ่มหนี้, ลบ = ลดหนี้), reason, kind? (ไม่ส่ง = adjust ; diff ต้องติดลบ ไม่เกินคงเหลือ) }
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return bad("unauthorized", 401);
  const b = await request.json().catch(() => null);
  if (b?.patient_type !== "OP" && b?.patient_type !== "IP") return bad("patient_type ต้องเป็น OP หรือ IP");
  const ref = typeof b.ref === "string" ? b.ref.trim() : "";
  if (!REF_RE.test(ref)) return bad("เลขอ้างอิงต้องเป็นเลขที่ลูกหนี้ (OP) หรือ AN (IP) ตามด้วย :CR หรือ :LENS ได้");
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) >= 1e10 || Math.round(amount * 100) !== amount * 100) return bad("จำนวนเงินต้องไม่เป็น 0 และมีทศนิยมไม่เกิน 2 ตำแหน่ง");
  const kind = parseKind(b.kind);
  if (!kind) return bad("kind ต้องเป็น adjust หรือ diff");
  if (kind === "diff" && amount > 0) return bad("ปิดเป็นส่วนต่างได้เฉพาะลดหนี้");
  const reason = typeof b.reason === "string" ? b.reason.trim() : "";
  if (!reason || reason.length > 500) return bad("ต้องระบุเหตุผล ไม่เกิน 500 ตัวอักษร");
  const d = await loadDebt(insightQuery, b.patient_type, ref);
  if (!d) return bad("ไม่พบลูกหนี้นี้ในสมุดลูกหนี้", 404);
  const args = [b.patient_type, ref, amount.toFixed(2), reason, session.user.name ?? "ไม่ทราบชื่อ"];
  if (kind === "adjust") {
    // ไม่ระบุ kind ในคำสั่ง จึงใช้ได้ก่อนรัน migration 202612151100
    const [row] = await insightQuery<{ id: string }>("INSERT INTO ar_adjust_request (patient_type, ref, amount, reason, requested_by) VALUES ($1, $2, $3, $4, $5) RETURNING id", args);
    return Response.json(row);
  }
  if (overReduces(d.balance, amount)) return bad(`${overText(d.balance)} ปิดได้ไม่เกินคงเหลือ`, 409);
  if (d.diffError) return bad(d.diffError, 409);
  try {
    const [row] = await insightQuery<{ id: string }>(
      "INSERT INTO ar_adjust_request (patient_type, ref, amount, reason, requested_by, kind) VALUES ($1, $2, $3, $4, $5, 'diff') RETURNING id", args,
    );
    return Response.json(row);
  } catch (e) {
    // คำสั่งเดียว ไม่อยู่ใน transaction จึงดัก 42703 ได้
    if ((e as { code?: string }).code === "42703") return bad("ยังไม่ได้รัน migration 202612151100_ar_adjust_request_kind.sql", 503);
    throw e;
  }
}

const ID_RE = /^[1-9]\d{0,17}$/;
type Decided = { ok: true; ledgerId: string | null } | { ok?: never; error: string; status: number };
/** ผลรายรายการของ PATCH แบบหลายรายการ */
export type DecideResult = { id: string } & ({ ok: true } | { ok: false; error: string });

/** ตัดสินหนึ่งคำขอใน transaction ที่ถือ lock ar_ledger แล้ว อนุมัติ = ลงสมุดลูกหนี้ source manual kind ตามคำขอ (adjust หรือ diff) */
async function decide(tx: InsightTx, id: string, approve: boolean, note: string | null, me: string): Promise<Decided> {
  // kind ผ่าน to_jsonb: ใช้ได้ก่อนรัน migration 202612151100 (ทุกแถวเป็น adjust)
  const [q] = await tx<{ patient_type: string; ref: string; amount: string; reason: string; requested_by: string; status: string; kind: AdjustKind }>(
    "SELECT r.patient_type, r.ref, r.amount, r.reason, r.requested_by, r.status, COALESCE(to_jsonb(r)->>'kind', 'adjust') AS kind FROM ar_adjust_request r WHERE r.id = $1 FOR UPDATE",
    [id],
  );
  if (!q) return { error: "ไม่พบคำขอ", status: 404 };
  if (q.status !== "pending") return { error: "คำขอนี้ตัดสินไปแล้ว", status: 409 };
  if (q.requested_by === me) return { error: "อนุมัติคำขอของตัวเองไม่ได้ ต้องให้ผู้ดูแลคนอื่นตัดสิน", status: 403 };
  let ledgerId: string | null = null;
  if (approve) {
    const d = await loadDebt(tx, q.patient_type, q.ref);
    if (!d) return { error: "ไม่พบลูกหนี้นี้ในสมุดลูกหนี้แล้ว", status: 409 };
    const { debt } = d;
    // ยอดอาจเปลี่ยนระหว่างรออนุมัติ (ar-sync/STM/คำขออื่น) ห้ามลดหนี้จนติดลบ
    if (overReduces(d.balance, q.amount)) return { error: `${overText(d.balance)} ลดตามคำขอแล้วจะติดลบ ให้ไม่อนุมัติแล้วขอใหม่ตามยอดปัจจุบัน`, status: 409 };
    // บัญชี/กติกาบัญชีอาจเปลี่ยนระหว่างรออนุมัติ (recompute, /admin/ar-accounts)
    if (q.kind === "diff" && d.diffError) return { error: d.diffError, status: 409 };
    const diff = q.kind === "diff";
    const [row] = await tx<{ id: string }>(
      `INSERT INTO ar_ledger (source, kind, ref, vn, an, patient_type, ref_date, entry_date, pttype, hipdata_code, hospmain, hospmain_chwpart, account_code, amount, note)
VALUES ('manual', $14, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [q.ref, debt.vn, debt.an, q.patient_type, debt.ref_date, todayIso(), debt.pttype, debt.hipdata_code, debt.hospmain, debt.hospmain_chwpart, debt.account_code, q.amount,
        `${diff ? "ส่วนต่างได้รับต่ำกว่าตามคำขอ" : "ปรับปรุงตามคำขอ"} #${id}: ${q.reason}`.slice(0, 1000), diff ? "diff" : "adjust"],
    );
    ledgerId = row.id;
  }
  await tx(
    "UPDATE ar_adjust_request SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, ledger_id = $5 WHERE id = $1",
    [id, approve ? "approved" : "rejected", me, note, ledgerId],
  );
  return { ok: true, ledgerId };
}

// ตัดสิน (admin เท่านั้น และไม่ใช่คนขอ): { id, approve: boolean, note? } หรือหลายรายการ { ids: string[], approve: true }
// ทั้งชุดอยู่ใน transaction เดียว ; รายการที่ตัดสินไม่ได้ (ของตัวเอง/ตัดสินแล้ว/ยอดจะติดลบ) คืน error รายรายการ ไม่ทำให้ชุดล้ม
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return bad("unauthorized", 401);
  if (session.user.role !== "admin") return bad("forbidden", 403);
  const b = await request.json().catch(() => null);
  const me = session.user.name ?? "ไม่ทราบชื่อ";
  const lock = (tx: InsightTx) => tx("SELECT pg_advisory_xact_lock(hashtext('ar_ledger'))"); // lock เดียวกับ ar-sync ให้ลงสมุดลูกหนี้เรียงคิวกัน

  if (Array.isArray(b?.ids)) {
    const ids = [...new Set(b.ids as unknown[])];
    if (b.approve !== true || !ids.length || ids.length > MAX_DECIDE_IDS || !ids.every((id): id is string => typeof id === "string" && ID_RE.test(id))) {
      return bad(`ส่ง ids 1–${MAX_DECIDE_IDS} รายการ และ approve: true (ไม่อนุมัติทำทีละรายการ)`);
    }
    const results = await insightTransaction(async (tx) => {
      await lock(tx);
      const out: DecideResult[] = [];
      for (const id of ids) {
        const r = await decide(tx, id, true, null, me);
        out.push(r.ok ? { id, ok: true } : { id, ok: false, error: r.error });
      }
      return out;
    });
    return Response.json({ results });
  }

  const id = typeof b?.id === "string" ? b.id : "";
  if (!ID_RE.test(id) || typeof b.approve !== "boolean") return bad("ส่ง id และ approve (true/false)");
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 500) || null : null;
  const result = await insightTransaction(async (tx) => (await lock(tx), decide(tx, id, b.approve, note, me)));
  return result.ok ? Response.json(result) : bad(result.error, result.status);
}
