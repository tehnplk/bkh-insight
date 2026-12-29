import "server-only";
import { auth } from "@/auth";
import { liveAccess } from "../ar-cases/session";
import { hisQuery, insightQuery, type InsightTx } from "@/lib/db";
import { attachPatients } from "../fwf-card/data";
import { DUNNING_ACCOUNTS, groupPatients, keyOf, uniqueDebts, type Agency, type Debt, type Patient, type Sent, type Setting } from "./dunning";

/** ผู้ใช้ที่ทำงานหนังสือทวงถามได้ (ดูรายชื่อ ออกหนังสือ บันทึกสถานะหน่วยงาน) และตั้งค่าได้ (admin หรือกลุ่มการเงิน อ่านสดจาก users แบบ casesAllowed) */
export async function dunningUser() {
  const s = await auth();
  if (!s) return null;
  const access = await liveAccess(s.user);
  return { name: s.user.name ?? "ไม่ทราบชื่อ", canConfigure: access?.role === "admin" || !!access?.teams?.includes("finance") };
}
export const fail = (error: string, status = 400) => Response.json({ error }, { status });

/* ---------- insight ---------- */

// หนี้ .106/.107 ที่คงเหลือ > 0 ($1 บัญชี) ; คงเหลือแบบเดียวกับ fwf-card (HOSxP + stm + manual + fwf + capitation ของหนี้เดียวกัน)
// arrears ไม่มี source อื่นใน ref PA- จึงเป็นยอดของ arrears เอง ; หนี้หน่วยงานที่จ่ายแล้วมีรับชำระ source arrears ใน ref ของหนี้ ; agency = pttype ของหนี้อยู่กลุ่ม SELF_AGENCY (16/44) ทุก source
const DEBTS_SQL = `SELECT s.source, s.ref, s.vn, s.an, s.patient_type, s.ref_date::text AS ref_date, s.pttype, b.balance,
  EXISTS (SELECT 1 FROM ar_right_pttype rp WHERE rp.pttype = s.pttype AND rp.right_code = 'SELF_AGENCY') AS agency
FROM ar_ledger s
CROSS JOIN LATERAL (SELECT SUM(x.amount) AS balance FROM ar_ledger x
  WHERE x.patient_type = s.patient_type AND x.ref = s.ref AND x.source IN (s.source, 'stm', 'manual', 'fwf', 'capitation', 'arrears')) b
WHERE s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt', 'arrears') AND s.account_code = ANY($1::text[]) AND b.balance > 0
ORDER BY s.ref_date, s.ref`;
// มุมมองรายเดือน: หนี้ชุดเดียวกับ DEBTS_SQL (ตั้งที่ .106/.107) ที่ ref_date ($2 วันแรกของเดือน ≤ ref_date < $3 วันแรกของเดือนถัดไป) ไม่กรองคงเหลือ
// ยอดใช้ source ชุดเดียวกับคงเหลือของ DEBTS_SQL: debt = แถวที่ไม่ใช่ settle, paid = −settle, balance = ทุกแถว (= debt − paid)
// รับชำระล่าสุด = แถว settle ที่ลดหนี้ล่าสุด (rcpno มีเฉพาะค้างชำระ)
const MONTH_SQL = `SELECT s.source, s.ref, s.vn, s.an, s.patient_type, s.ref_date::text AS ref_date, s.pttype, b.debt, b.paid, b.balance,
  p.entry_date::text AS paid_on, p.rcpno,
  EXISTS (SELECT 1 FROM ar_right_pttype rp WHERE rp.pttype = s.pttype AND rp.right_code = 'SELF_AGENCY') AS agency
FROM ar_ledger s
CROSS JOIN LATERAL (SELECT COALESCE(SUM(x.amount) FILTER (WHERE x.kind <> 'settle'), 0) AS debt,
    COALESCE(-SUM(x.amount) FILTER (WHERE x.kind = 'settle'), 0) AS paid, SUM(x.amount) AS balance
  FROM ar_ledger x
  WHERE x.patient_type = s.patient_type AND x.ref = s.ref AND x.source IN (s.source, 'stm', 'manual', 'fwf', 'capitation', 'arrears')) b
LEFT JOIN LATERAL (SELECT x.entry_date, x.rcpno FROM ar_ledger x
  WHERE x.patient_type = s.patient_type AND x.ref = s.ref AND x.source IN (s.source, 'stm', 'manual', 'fwf', 'capitation', 'arrears')
    AND x.kind = 'settle' AND x.amount < 0
  ORDER BY x.entry_date DESC, x.id DESC LIMIT 1) p ON true
WHERE s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt', 'arrears') AND s.account_code = ANY($1::text[])
  AND s.ref_date >= $2::date AND s.ref_date < $3::date
ORDER BY s.ref_date, s.ref`;
// ครั้งล่าสุดที่ส่งต่อหนี้ (รายการที่ส่งครบแล้วแต่แสดงในฉบับถัดไป counted = false ไม่นับ)
const SENT_SQL = `SELECT DISTINCT ON (i.patient_type, i.ref) i.patient_type, i.ref, i.round_no, l.issued_on::text AS issued_on
FROM ar_dunning_item i JOIN ar_dunning_letter l ON l.id = i.letter_id
WHERE i.counted
ORDER BY i.patient_type, i.ref, i.round_no DESC`;
// สถานะหน่วยงานปัจจุบัน = แถวล่าสุดต่อหนี้
const AGENCY_SQL = `SELECT DISTINCT ON (patient_type, ref) patient_type, ref, status, status_date::text AS status_date, note, created_by
FROM ar_agency_status_log
ORDER BY patient_type, ref, id DESC`;
const SETTING_SQL = `SELECT doc_prefix, org_name, org_address, postcode, phone, fax, issuer_unit, banks, signer_name, signer_position, slogan1, slogan2,
  body_closing, line_caption, footer_note, wait_days, interval_months, max_rounds, envelope, updated_by, to_char(updated_at, 'YYYY-MM-DD HH24:MI') AS updated_at
FROM ar_dunning_setting WHERE id = 1`;

export type SettingRow = Setting & { updated_by: string | null; updated_at: string | null };
export const loadSetting = async (q: InsightTx = insightQuery) => (await q<SettingRow>(SETTING_SQL))[0];
export const loadImageKinds = async () => (await insightQuery<{ kind: string }>("SELECT kind FROM ar_dunning_image ORDER BY kind")).map((r) => r.kind);

type DebtRow = Omit<Debt, "hn" | "service_date">;

/** หนี้ .106/.107 พร้อม HN/วันรับบริการ/สิทธิปัจจุบันจาก HOSxP (ar_ledger ไม่มี HN) ; หนี้ที่ไม่พบใน HOSxP ได้ hn null */
export const loadDebtRows = (q: InsightTx = insightQuery) => q<DebtRow>(DEBTS_SQL, [DUNNING_ACCOUNTS]);
export const loadDebts = async (q: InsightTx = insightQuery): Promise<Debt[]> => withHn(await loadDebtRows(q));
async function withHn<T extends DebtRow>(rows: T[]): Promise<(T & Pick<Debt, "hn" | "service_date">)[]> {
  // attachPatients อ่าน vn/an/patient_type และคงลำดับ ; คืน hn + service_date (OP วันรับบริการ, IP วัน admit) และ his_pttype เฉพาะ OP
  const [found, admits] = await Promise.all([
    attachPatients(rows as unknown as Parameters<typeof attachPatients>[0]),
    byChunks<{ an: string; pttype: string | null }>(rows.flatMap((r) => (r.patient_type === "IP" && r.an ? [r.an] : [])), IPT_PTTYPE_SQL),
  ]);
  const ip = new Map(admits.map((a) => [a.an, a.pttype]));
  // pttype = สิทธิปัจจุบันใน HOSxP ใช้แสดงเท่านั้น (ประเภทหนี้มาจาก agency ที่คิดจากสิทธิตอนตั้งหนี้ใน SQL) ; ไม่พบ/ว่าง = สิทธิในสมุด
  return rows.map((r, i) => ({ ...r, pttype: (r.patient_type === "IP" ? ip.get(r.an!) : found[i].his_pttype) || r.pttype, hn: found[i].hn, service_date: found[i].service_date }));
}

export type MonthDebt = Debt & { debt: string; paid: string; paid_on: string | null; rcpno: string | null; sent: Sent | null };
/** หนี้ทุกรายการที่ ref_date อยู่ในเดือน (from ≤ ref_date < to) รวมที่จ่ายครบแล้ว พร้อม HN และหนังสือทวงล่าสุด */
export async function loadMonthDebts(from: string, to: string): Promise<MonthDebt[]> {
  const [rows, sent] = await Promise.all([
    insightQuery<DebtRow & { debt: string; paid: string; paid_on: string | null; rcpno: string | null }>(MONTH_SQL, [DUNNING_ACCOUNTS, from, to]),
    insightQuery<Sent>(SENT_SQL),
  ]);
  const last = new Map(sent.map((x) => [keyOf(x), x]));
  return (await withHn(uniqueDebts(rows))).map((d) => ({ ...d, sent: last.get(keyOf(d)) ?? null }));
}

/** สถานะการทวงทั้งหมด ณ today (debts ส่งมาเมื่อโหลด HN ไว้แล้ว เช่นก่อนเข้า transaction) */
export async function loadPatients(q: InsightTx, today: string, debts?: Debt[]): Promise<{ patients: Patient[]; setting: SettingRow; noHn: Debt[]; agency: Map<string, Agency> }> {
  const [setting, sent, agencyRows, fresh] = await Promise.all([
    loadSetting(q), q<Sent>(SENT_SQL), q<Agency>(AGENCY_SQL), debts ? Promise.resolve(debts) : loadDebts(q),
  ]);
  const agency = new Map(agencyRows.map((a) => [keyOf(a), a]));
  const patients = groupPatients(fresh, new Map(sent.map((s) => [keyOf(s), s])), agency, setting, today);
  return { patients, setting, noHn: uniqueDebts(fresh).filter((d) => !d.hn), agency };
}

/* ---------- HOSxP (อ่านอย่างเดียว) ---------- */

const inList = (n: number) => Array(n).fill("?").join(", ");
const CHUNK = 500;
async function byChunks<T>(values: string[], sql: (n: number) => string): Promise<T[]> {
  const list = [...new Set(values.filter(Boolean))];
  const out: T[] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(...(await hisQuery<T>(sql(list.slice(i, i + CHUNK).length), list.slice(i, i + CHUNK))));
  return out;
}

// ผ่าน prove-query แล้ว (3 ธ.ค. 2569) ห้ามเปลี่ยนถ้าไม่ได้ prove ใหม่: ที่อยู่ผู้ป่วยสำหรับซองจดหมาย อ่านตอนพิมพ์เท่านั้น ไม่เก็บใน insight
// ชุดละไม่เกิน 500 HN ห้าม list ว่าง ; patient (addrpart บ้านเลขที่, addr_soi ซอย, moopart หมู่, road ถนน, po_code) + thaiaddress
// (addressid = chwpart + amppart + tmbpart, full_name "ต.… อ.… จ.…", pocode สำรองเมื่อ po_code ว่าง) ; ทุกช่องว่างหรือ null ได้
export const ADDRESS_SQL = (n: number) => `SELECT p.hn, CONCAT(COALESCE(p.pname,''), COALESCE(p.fname,''), ' ', COALESCE(p.lname,'')) AS display_name,
  p.addrpart, p.addr_soi, p.moopart, p.road,
  COALESCE(NULLIF(TRIM(p.po_code), ''), t.pocode) AS po_code, t.full_name AS area
FROM patient p
LEFT JOIN thaiaddress t ON t.addressid = CONCAT(p.chwpart, p.amppart, p.tmbpart)
WHERE p.hn IN (${inList(n)})`;
export type HisAddress = {
  hn: string; display_name: string; addrpart: string | null; addr_soi: string | null; moopart: string | null; road: string | null; po_code: string | null; area: string | null;
};
export const loadAddresses = async (hns: string[]) => new Map((await byChunks<HisAddress>(hns, ADDRESS_SQL)).map((a) => [a.hn, a]));

// ผ่าน db-cli แล้ว: สิทธิปัจจุบันของผู้ป่วยใน ; ไม่เพิ่มใน attachPatients เพราะ his_pttype ของ IP จะเปลี่ยนผลของ planMonthEnd (fwf.ts)
const IPT_PTTYPE_SQL = (n: number) => `SELECT an, pttype FROM ipt WHERE an IN (${inList(n)})`;

// ผ่าน prove-query แล้ว (3 ธ.ค. 2569): ชื่อสิทธิ (pttype.name ใช้แล้วใน fwf-card Q2B)
export const PTTYPE_SQL = (n: number) => `SELECT pttype, name FROM pttype WHERE pttype IN (${inList(n)})`;
export const loadPttypeNames = async (codes: string[]) =>
  new Map((await byChunks<{ pttype: string; name: string }>(codes, PTTYPE_SQL)).map((r) => [r.pttype, r.name]));
