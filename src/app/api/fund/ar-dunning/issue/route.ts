import { insightTransaction } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { readDebts, staleDebts, type StaleDebt } from "../../ar-sync/sync";
import { dunningUser, fail, loadDebtRows, loadDebts, loadPatients } from "../data";
import { keyOf, parseIssue, planLetters, type PatientType } from "../dunning";

const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('ar_dunning'))";
const LETTER_SQL = "INSERT INTO ar_dunning_letter (hn, round_no, issued_on, total, issued_by) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id";
const ITEM_SQL = `INSERT INTO ar_dunning_item (letter_id, patient_type, ref, vn, an, ref_date, service_date, round_no, balance, counted)
SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::date[], $7::date[], $8::int[], $9::numeric[], $10::boolean[])`;

export type Withheld = { hn: string; debts: (StaleDebt & { patient_type: PatientType; ref: string; vn: string | null; an: string | null; ref_date: string })[] };
/** withheld = HN ที่ถึงรอบแต่ไม่ออกหนังสือ เพราะมีหนี้ในฉบับที่สมุดไม่ตรงกับ HOSxP */
export type IssueResult = { ids: string[]; skipped: string[]; withheld: Withheld[] };

/**
 * POST { hns } ออกหนังสือให้ HN ที่เลือก: คำนวณรายการที่ถึงรอบใหม่ใต้ lock (ไม่เชื่อค่าจากหน้าเว็บ) แล้วบันทึกหนังสือ + รายการใน transaction เดียว
 * ยอดในหนังสือ = คงเหลือ ณ ตอนออก ; HN ที่ไม่มีรายการถึงรอบแล้วข้าม (skipped ไม่ใช่ error)
 * ทุกหนี้ในฉบับต้องตรงกับ HOSxP ตอนออก (staleDebts) เพราะหนังสือแก้ไม่ได้ ; ไม่ตรงแม้รายการเดียว = ไม่ออกทั้งฉบับ (withheld) ; อ่าน HOSxP ไม่ได้ = 503 ไม่ออกเลย
 */
export async function POST(request: Request) {
  const user = await dunningUser();
  if (!user) return fail("unauthorized", 401);
  const body = parseIssue(await request.json().catch(() => null));
  if (!body.ok) return fail(body.error);
  const today = todayIso();
  // HN อ่านจาก HOSxP ก่อนเข้า transaction (ไม่ถือ lock ระหว่างรอ his) ; ยอดคงเหลือ ครั้งที่ส่ง และสถานะหน่วยงานอ่านใหม่ใต้ lock
  const want = new Set(body.value);
  const read = await loadDebts()
    .then(async (debts) => ({ hnOf: new Map(debts.map((d) => [keyOf(d), d])), his: await readDebts(debts.filter((d) => d.hn && want.has(d.hn))) }))
    .catch(() => null); // ไม่ log ข้อความ error ของ his
  if (!read) return fail("อ่านข้อมูลหนี้หรือ HOSxP ไม่ได้ ยังไม่ได้ออกหนังสือฉบับใด ลองใหม่อีกครั้ง", 503);
  const { hnOf, his } = read;

  const result = await insightTransaction(async (tx): Promise<IssueResult> => {
    await tx(LOCK_SQL);
    const rows = await loadDebtRows(tx);
    const debts = rows.map((r) => ({ ...r, hn: hnOf.get(keyOf(r))?.hn ?? null, service_date: hnOf.get(keyOf(r))?.service_date ?? null }));
    const { patients } = await loadPatients(tx, today, debts);
    const plans = planLetters(patients, body.value);
    const stale = await staleDebts(tx, plans.flatMap((p) => p.items.map((i) => i.item)), his, today);
    const ids: string[] = [];
    const withheld: Withheld[] = [];
    for (const p of plans) {
      const bad = p.items.flatMap(({ item: { patient_type, ref, vn, an, ref_date } }) => {
        const s = stale.get(keyOf({ patient_type, ref }));
        return s ? [{ patient_type, ref, vn, an, ref_date, ...s }] : [];
      });
      if (bad.length) {
        withheld.push({ hn: p.hn, debts: bad });
        continue;
      }
      const [{ id }] = await tx<{ id: string }>(LETTER_SQL, [p.hn, p.round_no, today, p.total, user.name]);
      const col = <K extends keyof (typeof p.items)[number]["item"]>(k: K) => p.items.map((i) => i.item[k]);
      await tx(ITEM_SQL, [id, col("patient_type"), col("ref"), col("vn"), col("an"), col("ref_date"), col("service_date"), p.items.map((i) => i.round_no), col("balance"), p.items.map((i) => i.counted)]);
      ids.push(id);
    }
    const planned = new Set(plans.map((p) => p.hn));
    return { ids, skipped: body.value.filter((hn) => !planned.has(hn)), withheld };
  });
  return Response.json(result);
}
