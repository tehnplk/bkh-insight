import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightQuery, type InsightTx } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { locked } from "../../ar-sync/sync";
import { addReplaceHistory, clearReplacement } from "../data";
import { SMT_SOURCES, fetchSmt, smtErrorText } from "../smt";
import { ipPeriod, keyQuery, parseReplace, parseUndoReplace, replaceRowsError, replaceSmtError, type ReplaceRow } from "../transfer";

/** รายการที่เลือกเป็นรายการที่มาแทนได้ (GET ?id=) */
export type ReplaceCandidate = { id: string; transfer_date: string; batch: string; amount: number; smt_amount: number | null; receipt_no: string | null; receipt_date: string | null };

// แหล่งเงินและกองทุนอยู่ใน fund_key ; คีย์ใน SMT ตรวจตอนยืนยัน ($1 = แถวเดิม) ; เงื่อนไขเวลาเดียวกับ coexisted ของ PAIR_SQL
const CANDIDATES_SQL = `SELECT r.id::text AS id, r.transfer_date, split_part(r.smt_key, '|', 3) AS batch, r.amount, r.smt_amount, r.receipt_no, r.receipt_date
FROM ar_transfer t JOIN ar_transfer r ON r.source = 'smt' AND r.id <> t.id AND r.cancelled_at IS NULL AND r.ref_doc_no = t.ref_doc_no AND r.fund_key = t.fund_key
  AND r.created_at > COALESCE(t.smt_seen_at, t.created_at)
WHERE t.id = $1 AND t.source = 'smt' AND t.cancelled_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ar_transfer o WHERE o.replacement_id = r.id)
ORDER BY r.transfer_date, r.id`;
// แถวเดิมกับแถวที่มาแทน ($1 = สอง id, $2 = แถวเดิม) ; coexisted ใช้เฉพาะของแถวที่มาแทน เทียบเวลาใน PostgreSQL ให้ครบ microsecond
// created_at คือเวลาเริ่ม transaction ก่อนรอ lock ส่วน smt_seen_at คือเวลาใต้ lock ถ้าการดึงสองครั้งซ้อนกัน ผลจึงเป็นไม่ให้ยืนยัน ; อ่านก่อนถาม SMT แล้วอ่านซ้ำใต้ lock ต้องเหมือนเดิมทุกช่อง (รวม smt_seen_at ที่เปลี่ยนเมื่อมีคนดึงแล้วพบคีย์เดิม)
const PAIR_SQL = `SELECT t.id::text AS id, t.smt_key, t.ref_doc_no, t.fund_key, t.amount, t.smt_amount, t.cancelled_at, t.replacement_id::text AS replacement_id, t.smt_seen_at, t.created_at,
  (SELECT o.id::text FROM ar_transfer o WHERE o.replacement_id = t.id) AS used_by,
  (SELECT COALESCE(o.smt_seen_at, o.created_at) >= t.created_at FROM ar_transfer o WHERE o.id = $2) AS coexisted
FROM ar_transfer t WHERE t.id = ANY($1::bigint[]) ORDER BY t.id`;
// ($1 = แถวเดิม, $2 = แถวที่มาแทน, $3 = admin, $4 = เหตุผล) ; เปลี่ยนแถวที่มาแทนได้: ของเดิมไปอยู่ในประวัติ และคง replace_settle_mark เดิมเพราะการตัดหนี้หลังยืนยันครั้งแรกยังอาศัยการยืนยันนี้
const CONFIRM_SQL = `UPDATE ar_transfer SET
  replace_history = ${addReplaceHistory("$3::text", "'เปลี่ยนรายการที่มาแทน: ' || $4::text")},
  replace_settle_mark = COALESCE(replace_settle_mark, (SELECT COALESCE(max(id), 0) FROM ar_settle_batch)),
  replacement_id = $2, replaced_by = $3, replaced_at = now(), replace_reason = $4
WHERE id = $1 AND cancelled_at IS NOT NULL RETURNING id::text AS id`;
const CURRENT_SQL = "SELECT id::text AS id, ref_doc_no, replacement_id::text AS replacement_id FROM ar_transfer WHERE id = $1 FOR UPDATE";
// ชุดตัดหนี้แรกหลังยืนยันของเอกสารเดียวกัน ($1 = แถวเดิม, $2/$3 = เดือนและครั้งที่ของงวด UC ผู้ป่วยใน หรือ null) ; ปิดส่วนต่างอย่างเดียวก็นับ เพราะผ่านเงื่อนไขเดียวกัน
const DEPENDENT_SQL = `SELECT b.id::text AS id FROM ar_transfer t
JOIN ar_settle_batch b ON b.id > t.replace_settle_mark
LEFT JOIN stm_file f ON f.id = b.stm_file_id
WHERE t.id = $1 AND ((b.rep_no = t.ref_doc_no AND b.rep_scheme = split_part(t.smt_key, '|', 1))
  OR (f.scheme = 'UCS' AND f.patient_type = 'IP' AND f.period_month = $2::date AND f.run_no = $3::int))
ORDER BY b.id LIMIT 1`;

const fail = (error: string, status = 400) => Response.json({ error }, { status });
class ReplaceError extends Error {}
const CHANGED = "ยังไม่ได้ยืนยัน: รายการเปลี่ยนไปหรือมีคนดึงจาก SMT แล้วพบรายการเดิมระหว่างตรวจสอบ โหลดหน้าใหม่แล้วตรวจอีกครั้ง";

/** ชื่อ admin หรือ response 401/403 (route นี้ไม่ได้อยู่ใต้ /api/admin จึงตรวจเอง) */
async function adminName(): Promise<string | Response> {
  const session = await auth();
  if (!session) return fail("unauthorized", 401);
  return session.user.role === "admin" ? (session.user.name ?? "ไม่ทราบชื่อ") : fail("ต้องเป็นผู้ดูแลระบบ", 403);
}
function replaceFail(e: unknown) {
  if (e instanceof ReplaceError) return fail(e.message, 409);
  const { code } = e as { code?: string };
  if (code === "42703") return fail("ยังไม่ได้รัน migration ยืนยันรายการที่ถูกแทน (202612011600_ar_transfer_replacement.sql)", 503);
  if (code === "23505") return fail("รายการนี้ยืนยันว่ามาแทนรายการอื่นแล้ว", 409);
  throw e;
}
const loadPair = (q: InsightTx, id: string, replacement: string, lock = false) =>
  q<ReplaceRow>(`${PAIR_SQL}${lock ? " FOR UPDATE OF t" : ""}`, [[id, replacement], id]);

/** รายการที่อาจมาแทนแถวที่ยกเลิก ?id= (admin) */
export async function GET(request: NextRequest) {
  const name = await adminName();
  if (name instanceof Response) return name;
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!/^[1-9]\d{0,17}$/.test(id)) return fail("id ไม่ถูกต้อง");
  try {
    const rows = await insightQuery<Omit<ReplaceCandidate, "amount" | "smt_amount"> & { amount: string; smt_amount: string | null }>(CANDIDATES_SQL, [id]);
    return Response.json(rows.map((r): ReplaceCandidate => ({ ...r, amount: Number(r.amount), smt_amount: r.smt_amount === null ? null : Number(r.smt_amount) })));
  } catch (e) {
    return replaceFail(e);
  }
}

/**
 * ยืนยันว่าแถวที่ยกเลิกถูกแทน หรือเปลี่ยนแถวที่มาแทน (admin) { id, replacement_id, reason, old_amount, new_amount } (สองช่องท้าย = ยอดที่เห็น ต่างกันได้)
 * ตรวจแถวในฐาน (replaceRowsError) -> ดึง SMT สดนอก lock ให้ครบทุกปีงบของสองคีย์ (แทนข้ามปีงบได้ เช่น โอนใหม่ต้น ต.ค. จึงดึงสองปีงบ) -> ตรวจ SMT (replaceSmtError)
 * ดึงไม่ได้ อ่านไม่ครบ หรือปีงบใดว่าง ไม่ใช่หลักฐานว่าคีย์หาย ; แล้วตรวจใต้ lock ว่าทั้งสองแถวเหมือนตอนก่อนดึง
 */
export async function POST(request: Request) {
  const name = await adminName();
  if (name instanceof Response) return name;
  const body = parseReplace(await request.json().catch(() => null));
  if ("error" in body) return fail(body.error);
  try {
    const before = await loadPair(insightQuery, body.id, body.replacement_id);
    const old = before.find((r) => r.id === body.id), rep = before.find((r) => r.id === body.replacement_id);
    const denied = replaceRowsError(old, rep, body);
    if (denied || !old || !rep) return fail(`ยังไม่ได้ยืนยัน: ${denied}`, 409);
    const { source: from } = keyQuery(old.smt_key!);
    const source = SMT_SOURCES.find((s) => s === from);
    if (!source) return fail("ยังไม่ได้ยืนยัน: ตรวจแหล่งเงินของรายการนี้กับ SMT ไม่ได้ ให้แจ้งทีมพัฒนา", 409);
    const years = [...new Set([old, rep].map((r) => keyQuery(r.smt_key!).fy))];
    let smt: Awaited<ReturnType<typeof fetchSmt>>[];
    try {
      smt = await Promise.all(years.map((fy) => fetchSmt(fy, todayIso(), source, true)));
    } catch (e) {
      return fail(`ยังไม่ได้ยืนยัน: ${smtErrorText(e as Error)}`, 502);
    }
    if (smt.some((rows) => !rows.length)) return fail("ยังไม่ได้ยืนยัน: SMT ไม่ส่งรายการใดมา จึงใช้เป็นหลักฐานว่ารายการเดิมหายไปไม่ได้ ลองใหม่ภายหลัง", 409);
    const wrong = replaceSmtError(old, rep, smt.flat());
    if (wrong) return fail(`ยังไม่ได้ยืนยัน: ${wrong}`, 409);
    await locked(async (tx) => {
      if (JSON.stringify(await loadPair(tx, body.id, body.replacement_id, true)) !== JSON.stringify(before)) throw new ReplaceError(CHANGED);
      if (!(await tx(CONFIRM_SQL, [body.id, body.replacement_id, name, body.reason])).length) throw new ReplaceError(CHANGED);
    });
    return Response.json({ id: body.id });
  } catch (e) {
    return replaceFail(e);
  }
}

/**
 * ยกเลิกการยืนยัน (admin) { id, replacement_id, reason } ; replacement_id = แถวที่มาแทนตามที่แสดง
 * ทำไม่ได้เมื่อมีชุดตัดหนี้ของงวด/REP นี้หลังยืนยัน เพราะชุดนั้นผ่านเงื่อนไขตัดหนี้ด้วยการยืนยันนี้และย้อนไม่ได้ ; เลือกแถวผิดยังเปลี่ยนแถวที่มาแทนได้ (POST)
 */
export async function DELETE(request: Request) {
  const name = await adminName();
  if (name instanceof Response) return name;
  const body = parseUndoReplace(await request.json().catch(() => null));
  if ("error" in body) return fail(body.error);
  try {
    await locked(async (tx) => {
      const [cur] = await tx<{ id: string; ref_doc_no: string | null; replacement_id: string | null }>(CURRENT_SQL, [body.id]);
      if (cur?.replacement_id !== body.replacement_id) throw new ReplaceError("ยังไม่ได้ยกเลิกการยืนยัน: การยืนยันเปลี่ยนไปแล้ว โหลดหน้าใหม่แล้วตรวจอีกครั้ง");
      const p = ipPeriod(cur.ref_doc_no);
      const [batch] = await tx<{ id: string }>(DEPENDENT_SQL, [body.id, p?.month ?? null, p?.run ?? null]);
      if (batch)
        throw new ReplaceError(`ยังไม่ได้ยกเลิกการยืนยัน: ชุดตัดหนี้ #${batch.id} ของ ${cur.ref_doc_no} ทำหลังยืนยันและย้อนไม่ได้ ถ้าเลือกรายการที่มาแทนผิด ให้เปลี่ยนเป็นรายการที่ถูกต้อง ถ้าเงินไม่ได้ถูกแทนจริง ให้หยุดตัดหนี้เอกสารนี้ แล้วแจ้งหัวหน้าการเงินและทีมพัฒนาพร้อมเลขชุดนี้`);
      await clearReplacement(tx, [body.id], name, body.reason, false);
    });
    return Response.json({ id: body.id });
  } catch (e) {
    return replaceFail(e);
  }
}
