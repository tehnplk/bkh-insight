import { insightTransaction } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { dunningUser, fail, loadDebtRows, loadDebts, loadPatients } from "../data";
import { keyOf, parseIssue, planLetters } from "../dunning";

const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('ar_dunning'))";
const LETTER_SQL = "INSERT INTO ar_dunning_letter (hn, round_no, issued_on, total, issued_by) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id";
const ITEM_SQL = `INSERT INTO ar_dunning_item (letter_id, patient_type, ref, vn, an, ref_date, service_date, round_no, balance, counted)
SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::date[], $7::date[], $8::int[], $9::numeric[], $10::boolean[])`;

export type IssueResult = { ids: string[]; skipped: string[] };

/**
 * POST { hns } ออกหนังสือให้ HN ที่เลือก: คำนวณรายการที่ถึงรอบใหม่ใต้ lock (ไม่เชื่อค่าจากหน้าเว็บ) แล้วบันทึกหนังสือ + รายการใน transaction เดียว
 * ยอดในหนังสือ = คงเหลือ ณ ตอนออก ; HN ที่ไม่มีรายการถึงรอบแล้วข้าม (skipped ไม่ใช่ error)
 */
export async function POST(request: Request) {
  const user = await dunningUser();
  if (!user) return fail("unauthorized", 401);
  const body = parseIssue(await request.json().catch(() => null));
  if (!body.ok) return fail(body.error);
  const today = todayIso();
  // HN อ่านจาก HOSxP ก่อนเข้า transaction (ไม่ถือ lock ระหว่างรอ his) ; ยอดคงเหลือ ครั้งที่ส่ง และสถานะหน่วยงานอ่านใหม่ใต้ lock
  const hnOf = new Map((await loadDebts()).map((d) => [keyOf(d), d]));

  const result = await insightTransaction(async (tx): Promise<IssueResult> => {
    await tx(LOCK_SQL);
    const rows = await loadDebtRows(tx);
    const debts = rows.map((r) => ({ ...r, hn: hnOf.get(keyOf(r))?.hn ?? null, service_date: hnOf.get(keyOf(r))?.service_date ?? null }));
    const { patients } = await loadPatients(tx, today, debts);
    const plans = planLetters(patients, body.value);
    const ids: string[] = [];
    for (const p of plans) {
      const [{ id }] = await tx<{ id: string }>(LETTER_SQL, [p.hn, p.round_no, today, p.total, user.name]);
      const col = <K extends keyof (typeof p.items)[number]["item"]>(k: K) => p.items.map((i) => i.item[k]);
      await tx(ITEM_SQL, [id, col("patient_type"), col("ref"), col("vn"), col("an"), col("ref_date"), col("service_date"), p.items.map((i) => i.round_no), col("balance"), p.items.map((i) => i.counted)]);
      ids.push(id);
    }
    const issued = new Set(plans.map((p) => p.hn));
    return { ids, skipped: body.value.filter((hn) => !issued.has(hn)) };
  });
  return Response.json(result);
}
