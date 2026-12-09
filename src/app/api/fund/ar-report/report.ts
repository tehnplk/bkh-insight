// รายงานลูกหนี้สำหรับพิมพ์ (/fund/ar-report) ; pure ไม่มี import เพื่อให้ test รัน .ts ตรงได้

export type ReportKind = "daily" | "balance";
export type PatientType = "OP" | "IP";
/** ช่วงวันของรายงานประจำวันยาวได้ไม่เกิน (ไม่อ่าน HOSxP อ่านแค่ ar_ledger) */
export const MAX_DAYS = 366;

/** หัวรายงาน (ต่อด้วยประเภทผู้ป่วย) และหัวคอลัมน์ของแต่ละรายงาน (หน้าจอ/พิมพ์และ Excel ใช้ชุดเดียวกัน) ; money เรียงตาม ReportRow.money (= คอลัมน์เงินของ SQL) */
export const REPORTS: Record<ReportKind, { title: string; code: string; count: string; money: { key: string; header: string }[] }> = {
  daily: {
    title: "สรุปลูกหนี้",
    code: "รหัสบัญชี",
    count: "จำนวนลูกหนี้ (ราย)",
    money: [
      { key: "gross", header: "ค่าใช้จ่ายจริง (บาท)" },
      { key: "booked", header: "เงินตั้งลูกหนี้ (บาท)" },
      { key: "diff", header: "ส่วนต่างค่ารักษา (บาท)" },
    ],
  },
  balance: {
    title: "สรุปยอดลูกหนี้คงเหลือ",
    code: "เลขผังบัญชี",
    count: "จำนวน (ราย)",
    money: [{ key: "bal", header: "ยอดคงเหลือ (บาท)" }],
  },
};

export type ReportRow = { account_code: string | null; account_name: string; n: number; money: number[] };
export type ReportTotal = { n: number; money: number[] };

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * แถวจาก SQL (pg คืน numeric/bigint เป็น string) -> ReportRow ; ยอดรวมเงิน = ผลรวมแถว
 * แต่จำนวนรวมใช้ total_n ของ query เพราะ VN เดียวอยู่ได้หลายบัญชี (.201 กับ .216) ผลรวมแถวจึงนับซ้ำ
 */
export function toReport(raw: Record<string, unknown>[], kind: ReportKind): { rows: ReportRow[]; total: ReportTotal } {
  const keys = REPORTS[kind].money.map((m) => m.key);
  const rows = raw.map((r) => ({
    account_code: (r.account_code as string | null) ?? null,
    account_name: (r.account_name as string | null) ?? "ยังไม่กำหนดบัญชี",
    n: Number(r.n),
    money: keys.map((k) => Number(r[k])),
  }));
  return {
    rows,
    total: { n: Number(raw[0]?.total_n ?? 0), money: keys.map((_, i) => round2(rows.reduce((s, r) => s + r.money[i], 0))) },
  };
}

// แสดงเฉพาะบัญชีที่มีข้อมูลใน ar_ledger ของ query (เหมือนโปรแกรม Claim) : เริ่มจาก x แล้ว LEFT JOIN ผังบัญชีเอาชื่อ ; แถว account_code NULL = ยังไม่กำหนดบัญชี (มีเมื่อมีข้อมูลเท่านั้น)

/**
 * $1 start, $2 end (ref_date = วันรับบริการ/วันจำหน่าย), $3 patient_type ; gross = ค่าใช้จ่ายจริง (ไม่นับ diff), booked = เงินตั้งลูกหนี้, diff = gross − booked (ส่วนต่างค่ารักษา เป็นบวกเมื่อบัญชีมีเพดาน/สัดส่วน)
 * source rcpt_debt/ipt + ค้างชำระของผู้ป่วย (arrears .106/.107) ยกเว้น settle เพราะแถวรับชำระคัดลอก ref_date จากแถว set ไม่ใช่ค่าใช้จ่ายใหม่
 */
function dailySql(byDay: boolean) {
  const day = byDay ? "ref_date, " : "";
  return `WITH d AS (
  SELECT ${byDay ? "l.ref_date, " : ""}l.account_code, l.amount, l.kind,
         CASE l.patient_type WHEN 'OP' THEN l.vn ELSE l.an END AS k
  FROM ar_ledger l
  WHERE (l.source IN ('rcpt_debt', 'ipt') OR (l.source = 'arrears' AND l.kind <> 'settle'))
    AND l.patient_type = $3::text
    AND l.ref_date BETWEEN $1::date AND $2::date
), x AS (
  SELECT ${day}account_code, COUNT(DISTINCT k) AS n,
         COALESCE(SUM(amount) FILTER (WHERE kind <> 'diff'), 0) AS gross,
         SUM(amount) AS booked
  FROM d GROUP BY ${day}account_code
), t AS (SELECT ${day}COUNT(DISTINCT k) AS total_n FROM d${byDay ? " GROUP BY ref_date" : ""})
SELECT ${byDay ? "x.ref_date, " : ""}x.account_code, a.name AS account_name, x.n, x.gross, x.booked, x.gross - x.booked AS diff, t.total_n
FROM x
LEFT JOIN ar_account a ON a.code = x.account_code
${byDay ? "JOIN t ON t.ref_date = x.ref_date" : "CROSS JOIN t"}
ORDER BY ${byDay ? "x.ref_date, " : ""}x.account_code NULLS LAST`;
}
export const DAILY_SQL = dailySql(false);
/** เหมือน DAILY_SQL แต่แยกต่อ ref_date (n/total_n นับต่อวัน) สำหรับพิมพ์ใบรายงานละวัน ; คืนเฉพาะวันที่มีรายการ */
export const DAILY_BY_DAY_SQL = dailySql(true);

/** พิมพ์ใบรายงานประจำวันแยกวันละหน้าได้เมื่อช่วงยาวไม่เกิน (ยาวกว่านั้นพิมพ์รวมทั้งช่วง) */
export const MAX_PRINT_DAYS = 31;

export type ReportDay = { date: string; rows: ReportRow[]; total: ReportTotal };

/** แถวของ DAILY_BY_DAY_SQL (เรียงตาม ref_date แล้ว) -> ใบละวัน ด้วย toReport เดิม */
export function splitDays(raw: Record<string, unknown>[]): ReportDay[] {
  const byDate = new Map<string, Record<string, unknown>[]>();
  for (const r of raw) {
    const date = String(r.ref_date);
    byDate.set(date, [...(byDate.get(date) ?? []), r]);
  }
  return [...byDate].map(([date, rows]) => ({ date, ...toReport(rows, "daily") }));
}

/** $1 สิ้นเดือน (entry_date <= $1 ทุก source), $2 patient_type ; คงเหลือต่อหนี้ (account_code, ref) ที่ไม่เป็นศูนย์ */
export const BALANCE_SQL = `WITH b AS (
  SELECT l.account_code, l.ref,
         MIN(CASE l.patient_type WHEN 'OP' THEN l.vn ELSE l.an END) AS k,
         SUM(l.amount) AS bal
  FROM ar_ledger l
  WHERE l.patient_type = $2::text AND l.entry_date <= $1::date
  GROUP BY l.account_code, l.ref
  HAVING SUM(l.amount) <> 0
), x AS (
  SELECT account_code, COUNT(DISTINCT k) AS n, SUM(bal) AS bal FROM b GROUP BY account_code
), t AS (SELECT COUNT(DISTINCT k) AS total_n FROM b)
SELECT x.account_code, a.name AS account_name, x.n, x.bal, t.total_n
FROM x
LEFT JOIN ar_account a ON a.code = x.account_code
CROSS JOIN t
ORDER BY x.account_code NULLS LAST`;

/* ---------- ผู้ลงนาม ---------- */

export type Signer = { slot: number; role_label: string; person_name: string | null; position: string | null };

/** ค่าเดียวกับ seed ของ migration 202611252200_ar_report_signer.sql ใช้เมื่อยังไม่ได้รัน migration */
export const DEFAULT_SIGNERS: Signer[] = [
  { slot: 1, role_label: "ผู้รับรองลูกหนี้", person_name: null, position: "หัวหน้าศูนย์จัดเก็บรายได้" },
  { slot: 2, role_label: "ผู้ตรวจสอบบันทึกบัญชี", person_name: null, position: "นักวิชาการการเงินและบัญชี" },
  { slot: 3, role_label: "ผู้อำนวยการ", person_name: null, position: "ผู้อำนวยการโรงพยาบาล" },
];

const MAX_TEXT = 120;
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** body ของ PUT { signers: Signer[] } ครบ 3 ช่อง (slot 1–3 ไม่ซ้ำ) role_label บังคับ ; ช่องว่าง = null */
export function parseSigners(body: unknown): { ok: true; signers: Signer[] } | { ok: false; error: string } {
  const list = (body as { signers?: unknown } | null)?.signers;
  if (!Array.isArray(list) || list.length !== 3) return { ok: false, error: "ต้องส่งผู้ลงนามครบ 3 ช่อง" };
  const signers: Signer[] = [];
  for (const s of list as Record<string, unknown>[]) {
    const slot = Number(s?.slot);
    if (![1, 2, 3].includes(slot) || signers.some((x) => x.slot === slot)) return { ok: false, error: "slot ต้องเป็น 1–3 ไม่ซ้ำกัน" };
    const v = { slot, role_label: text(s.role_label), person_name: text(s.person_name), position: text(s.position) };
    if (!v.role_label) return { ok: false, error: `ช่อง ${slot}: ต้องมีหัวข้อผู้ลงนาม` };
    if ([v.role_label, v.person_name, v.position].some((t) => t && t.length > MAX_TEXT)) return { ok: false, error: `ช่อง ${slot}: ข้อความยาวได้ไม่เกิน ${MAX_TEXT} ตัวอักษร` };
    signers.push(v as Signer);
  }
  return { ok: true, signers: signers.sort((a, b) => a.slot - b.slot) };
}
