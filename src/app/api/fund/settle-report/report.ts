// รายงานตัดหนี้ตาม REP (/fund/settle-report) แบบ pure: รวมแถวรายตัว (REP × VN/AN) เป็นราย REP หรือตามชุดประเภทที่จ่าย
// ใช้ทั้ง route และหน้า (report.test.mjs) ; เงินรวมเป็นสตางค์ ส่งออกเป็นบาท
import { FUNDS } from "@/app/(app)/fund/stm-import/labels";
import { fiscalMonths, fiscalYearOf, parseFiscalYear } from "../uc-dashboard/dashboard";
import { parseDashboardScheme } from "../schemes/schemes";

/**
 * สมการของทุกแถวและทุกยอดรวม: debt − settled − diff_under + diff_over + other = balance
 * other = ปรับ/ตัดด้วยทางอื่น + STM ของหนี้เดียวกันที่ลงนอกช่วงที่เลือก (มีเครื่องหมาย ลบ = ลดหนี้)
 * paid = ทั้งบรรทัดของ STM/REP จึงไม่จำเป็นต้องเท่า settled (PP, กองทุนที่ยังไม่ตัดหรือตัดช่วงอื่น)
 */
export const AMOUNTS = ["debt", "paid", "settled", "diff_under", "diff_over", "other", "balance"] as const;
export type Amounts = Record<(typeof AMOUNTS)[number], number>;
export const AMOUNT_LABEL: Record<keyof Amounts, string> = {
  debt: "ตั้งลูกหนี้",
  paid: "STM/REP จ่าย",
  settled: "ตัดได้",
  diff_under: "ส่วนต่างได้ต่ำกว่า",
  diff_over: "ส่วนต่างได้สูงกว่า",
  other: "ปรับ/ตัดทางอื่นหรือช่วงอื่น",
  balance: "คงเหลือ",
};

type Key = { scheme: string; patient_type: "OP" | "IP"; rep_no: string };
/** แถวจาก SQL (numeric ของ pg เป็น string) */
export type RawRow = Key & {
  doc_no: string | null; vn: string | null; an: string | null; accounts: string | null; ref_date: string; receipt_date: string; receipt_no: string | null;
  debt: string; settled: string; diff_under: string; diff_over: string; other: string; stm_elsewhere: string; balance: string; paid: string;
  funds: Record<string, number>; multi_rep: boolean;
};
/** รายตัว ; ref = VN (OP) หรือ AN (IP), kinds = ชุดประเภทที่จ่าย (รหัสคั่น ",") */
export type CaseRow = Key & Amounts & {
  id: string; ref: string; doc_no: string | null; accounts: string | null; ref_date: string; receipt_date: string; receipt_no: string | null;
  kinds: string; funds: Record<string, number>; multi_rep: boolean;
};
/** กลุ่ม: มุมมอง rep ใช้ rep_no/doc_no/ใบเสร็จ, มุมมอง fund ใช้ kinds/reps */
export type GroupRow = Key & Amounts & {
  id: string; kinds: string; doc_no: string; receipt_no: string | null; receipt_date: string; receipts: number;
  reps: number; cases: number; funds: Record<string, number>;
};
export type FundTotal = { key: string; cases: number; amount: number };
/** sets = แยกตามชุดประเภท (เฉพาะ view=cases) ; multi = รายที่หนี้ก้อนเดียวถูกตัดด้วยหลาย REP (ยอดรวมนับหนี้ซ้ำ) */
export type Summary = { cases: number; totals: Amounts; funds: FundTotal[]; sets: GroupRow[]; multi: number };
export type ReportPage<T> = { rows: T[]; total: number; summary: Summary };

const cents = (v: string | number) => Math.round(Number(v) * 100);
const uniq = (xs: string[]) => [...new Set(xs)];

/* ---------- ประเภทที่จ่าย ---------- */

export const NO_FUND = "NONE";
const ORDER = Object.keys(FUNDS);
const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
const byFund = (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b, "th");
/** หัวคอลัมน์ของ REP "กรณี / IPLGO" -> "IPLGO" */
const shortKey = (k: string) => (k.includes(" / ") ? k.slice(k.indexOf(" / ") + 3) : k);
/** INST มีรหัสนำหน้า เพราะผู้ใช้เรียกและค้นด้วยรหัส (INS/INST) */
export const fundName = (k: string) => (k === NO_FUND ? "ไม่มียอดจ่าย" : k === "INST" ? `INST ${FUNDS.INST}` : (FUNDS[k] ?? k));
/** "IP,AE" -> "IP + AE" */
export const kindsName = (kinds: string) => kinds.split(",").map(fundName).join(" + ");

function sumFunds(all: Record<string, number>[]): Record<string, number> {
  const m = new Map<string, number>();
  for (const f of all) for (const [k, v] of Object.entries(f)) m.set(k, (m.get(k) ?? 0) + cents(v));
  return Object.fromEntries([...m].filter(([, v]) => v !== 0).sort((a, b) => byFund(a[0], b[0])).map(([k, v]) => [k, v / 100]));
}

/* ---------- รวมยอด ---------- */

export function toCase(r: RawRow): CaseRow {
  const ref = (r.patient_type === "IP" ? r.an : r.vn) ?? "";
  const funds = sumFunds(Object.entries(r.funds).map(([k, v]) => ({ [shortKey(k)]: v })));
  return {
    id: [r.scheme, r.patient_type, r.rep_no, ref].join("|"),
    scheme: r.scheme, patient_type: r.patient_type, rep_no: r.rep_no, ref, doc_no: r.doc_no, accounts: r.accounts,
    ref_date: r.ref_date, receipt_date: r.receipt_date, receipt_no: r.receipt_no, multi_rep: r.multi_rep,
    kinds: Object.keys(funds).join(",") || NO_FUND, funds,
    debt: Number(r.debt), paid: Number(r.paid), settled: Number(r.settled), diff_under: Number(r.diff_under), diff_over: Number(r.diff_over),
    other: (cents(r.other) + cents(r.stm_elsewhere)) / 100, balance: Number(r.balance),
  };
}

const sumAmounts = (rows: Amounts[]) => Object.fromEntries(AMOUNTS.map((k) => [k, rows.reduce((s, r) => s + cents(r[k]), 0) / 100])) as Amounts;

type By = "rep" | "fund";
const groupId = (r: CaseRow, by: By) => [r.scheme, r.patient_type, by === "rep" ? r.rep_no : r.kinds].join("|");

/** รายหนึ่งได้หลายประเภทแต่ตั้งหนี้ก้อนเดียว จึงจัดกลุ่มตามชุดประเภท ไม่เฉลี่ยหนี้หรือส่วนต่างให้แต่ละประเภท */
export function groupCases(rows: CaseRow[], by: By): GroupRow[] {
  const groups = new Map<string, CaseRow[]>();
  for (const r of rows) {
    const id = groupId(r, by);
    const g = groups.get(id);
    if (g) g.push(r);
    else groups.set(id, [r]);
  }
  const receipt = (r: CaseRow) => `${r.receipt_date}|${r.receipt_no ?? ""}`;
  return [...groups].map(([id, cs]) => {
    const [first] = cs;
    const last = cs.reduce((a, b) => (receipt(b) > receipt(a) ? b : a));
    return {
      id, scheme: first.scheme, patient_type: first.patient_type, rep_no: first.rep_no, kinds: first.kinds,
      doc_no: uniq(cs.flatMap((c) => c.doc_no?.split(", ") ?? [])).join(", "),
      receipt_no: last.receipt_no, receipt_date: last.receipt_date, receipts: uniq(cs.map(receipt)).length,
      reps: uniq(cs.map((c) => c.rep_no)).length, cases: cs.length, funds: sumFunds(cs.map((c) => c.funds)), ...sumAmounts(cs),
    };
  });
}

export function summarize(rows: CaseRow[], withSets: boolean): Summary {
  return {
    cases: rows.length,
    totals: sumAmounts(rows),
    funds: Object.entries(sumFunds(rows.map((r) => r.funds))).map(([key, amount]) => ({ key, amount, cases: rows.filter((r) => key in r.funds).length })),
    sets: withSets ? groupCases(rows, "fund") : [],
    multi: rows.filter((r) => r.multi_rep).length,
  };
}

/* ---------- ตัวกรอง ---------- */

export const VIEWS = ["rep", "fund", "cases"] as const;
export type View = (typeof VIEWS)[number];

/** rep/fund คืนทุกรายของกลุ่มที่ตรง (ยอดของกลุ่มจึงครบ): เลขที่ REP/เอกสาร หรือชุดประเภท หรือ VN/AN ตรงตัว ; cases กรองทีละราย */
export function searchCases(rows: CaseRow[], view: View, q: string): CaseRow[] {
  if (!q) return rows;
  const needle = q.toLowerCase();
  const hit = (...texts: (string | null)[]) => texts.some((t) => t?.toLowerCase().includes(needle));
  if (view === "cases") return rows.filter((r) => hit(r.ref, r.rep_no, r.doc_no, r.kinds, kindsName(r.kinds)));
  const ids = new Set(
    rows.filter((r) => r.ref === q || (view === "rep" ? hit(r.rep_no, r.doc_no) : hit(r.kinds, kindsName(r.kinds)))).map((r) => groupId(r, view)),
  );
  return rows.filter((r) => ids.has(groupId(r, view)));
}

export type ReportQuery = { view: View; fy: number; from: string; to: string; scheme: string; type: string; rep: string; kinds: string };

/** fy (ค่าเริ่มต้นปีงบปัจจุบัน), month YYYY-MM ในปีงบนั้น, scheme, type, view, rep (ต้องมี scheme และ type เพราะเลขที่ REP ซ้ำข้ามสิทธิได้), kinds */
export function parseReport(params: URLSearchParams, today: string): { ok: true; query: ReportQuery } | { ok: false; error: string } {
  const get = (k: string) => params.get(k) ?? "";
  const currentFy = fiscalYearOf(today);
  const fy = get("fy") ? parseFiscalYear(get("fy"), currentFy) : currentFy;
  if (fy === null) return { ok: false, error: "fy ต้องเป็นปีงบ พ.ศ. ที่เลือกได้" };
  const month = get("month");
  if (month && !fiscalMonths(fy).includes(month)) return { ok: false, error: `month ต้องเป็น YYYY-MM ในปีงบ ${fy}` };
  const scheme = get("scheme");
  if (scheme && !parseDashboardScheme(scheme)) return { ok: false, error: "scheme ไม่ถูกต้อง" };
  const type = get("type");
  if (type && type !== "OP" && type !== "IP") return { ok: false, error: "type ต้องเป็น OP หรือ IP" };
  const view = VIEWS.find((v) => v === (get("view") || "rep"));
  if (!view) return { ok: false, error: `view ได้เฉพาะ: ${VIEWS.join(", ")}` };
  const rep = get("rep");
  if (rep && !(scheme && type)) return { ok: false, error: "rep ต้องส่งพร้อม scheme และ type" };
  return {
    ok: true,
    query: {
      view, fy, scheme, type, rep, kinds: get("kinds"),
      from: month ? `${month}-01` : `${fy - 544}-10-01`,
      to: month ? new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).toISOString().slice(0, 10) : `${fy - 543}-09-30`,
    },
  };
}
