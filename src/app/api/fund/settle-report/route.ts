import type { NextRequest } from "next/server";
import { insightQuery } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery } from "@/lib/grid-query";
import { todayIso } from "@/lib/thai-date";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { badRequest, isAuthed, unauthorized } from "../_lib/fund";
import {
  AMOUNTS, AMOUNT_LABEL, fundName, groupCases, kindsName, parseReport, searchCases, summarize, toCase,
  type CaseRow, type GroupRow, type RawRow, type ReportPage, type View,
} from "./report";

// หนึ่งแถวต่อ (scheme, OP/IP, REP, VN/AN) ที่ตัดด้วย STM/REP ในช่วง $1..$2 (entry_date = วันที่ใบเสร็จ) ; prove กับฐานจริงแล้ว ห้ามแก้ logic โดยไม่ prove ใหม่
// ส่วนต่างอยู่กับช่วงของการตัดครั้งสุดท้าย ; debt/other/balance เป็นยอดปัจจุบันของหนี้ รายที่ตัดข้ามช่วงจึงอยู่ในทั้งสองช่วง ห้ามบวกข้ามช่วง
// ยอดจ่ายของ REP อปท. = net_nhso ไม่รวม PP (REP_PAY ของ ar-settle/sql.ts)
const REPORT_SQL = `WITH t AS (
 SELECT l.patient_type, l.ref, l.vn, l.an, CASE WHEN l.patient_type='OP' THEN l.vn ELSE l.an END AS case_no,
  l.kind, l.amount, l.entry_date, l.account_code, l.ref_date, l.stm_row_id, l.rep_tran_id, b.receipt_date, b.receipt_no, f.doc_no,
  COALESCE(f.scheme, b.rep_scheme) AS scheme, COALESCE(r.rep_no, b.rep_no) AS rep_no
 FROM ar_ledger l LEFT JOIN stm_row r ON r.id=l.stm_row_id LEFT JOIN stm_file f ON f.id=r.stm_file_id
 LEFT JOIN ar_settle_batch b ON b.id=l.settle_batch_id
 WHERE l.source='stm' AND l.kind IN ('settle','diff')),
s AS (
 SELECT t.*, (min(scheme||'|'||rep_no) OVER w <> max(scheme||'|'||rep_no) OVER w) AS ref_multi
 FROM t WINDOW w AS (PARTITION BY patient_type, ref)),
k AS (
 SELECT scheme, patient_type, rep_no, case_no, max(vn) AS vn, max(an) AS an,
  string_agg(DISTINCT doc_no, ', ') AS doc_no, string_agg(DISTINCT account_code, ', ') AS accounts, min(ref_date)::text AS ref_date,
  (array_agg(receipt_date::text ORDER BY (entry_date BETWEEN $1::date AND $2::date) DESC, receipt_date DESC, receipt_no DESC))[1] AS receipt_date,
  (array_agg(receipt_no ORDER BY (entry_date BETWEEN $1::date AND $2::date) DESC, receipt_date DESC, receipt_no DESC))[1] AS receipt_no,
  bool_or(ref_multi) AS multi_rep, array_agg(DISTINCT ref) AS refs,
  array_agg(DISTINCT stm_row_id) AS line_ids, array_agg(DISTINCT rep_tran_id) AS tran_ids,
  COALESCE(-SUM(amount) FILTER (WHERE kind='settle' AND entry_date BETWEEN $1::date AND $2::date), 0) AS settled,
  COALESCE(max(entry_date) FILTER (WHERE kind='settle'), max(entry_date)) BETWEEN $1::date AND $2::date AS last_here,
  COALESCE(-SUM(amount) FILTER (WHERE kind='diff' AND amount<0), 0) AS under_all,
  COALESCE(SUM(amount) FILTER (WHERE kind='diff' AND amount>0), 0) AS over_all
 FROM s GROUP BY scheme, patient_type, rep_no, case_no
 HAVING bool_or(kind='settle' AND entry_date BETWEEN $1::date AND $2::date)
  OR (bool_and(kind='diff') AND max(entry_date) BETWEEN $1::date AND $2::date)),
q AS (
 SELECT k.scheme, k.patient_type, k.rep_no, k.doc_no, k.vn, k.an, k.accounts, k.ref_date, k.receipt_date, k.receipt_no,
  a.debt, k.settled,
  CASE WHEN k.last_here THEN k.under_all ELSE 0 END AS diff_under,
  CASE WHEN k.last_here THEN k.over_all ELSE 0 END AS diff_over,
  a.other,
  a.stm - (CASE WHEN k.last_here THEN k.over_all - k.under_all ELSE 0 END - k.settled) AS stm_elsewhere,
  a.balance, (f.j->>'_paid')::numeric AS paid, f.j - '_paid' AS funds, k.multi_rep
 FROM k CROSS JOIN LATERAL (
  SELECT SUM(l.amount) AS balance,
   COALESCE(SUM(l.amount) FILTER (WHERE l.source IN ('rcpt_debt','ipt') OR l.kind NOT IN ('settle','diff')), 0) AS debt,
   COALESCE(SUM(l.amount) FILTER (WHERE l.source='stm' AND l.kind IN ('settle','diff')), 0) AS stm,
   COALESCE(SUM(l.amount) FILTER (WHERE l.source NOT IN ('rcpt_debt','ipt','stm') AND l.kind IN ('settle','diff')), 0) AS other
  FROM ar_ledger l WHERE l.patient_type=k.patient_type AND l.ref = ANY(k.refs)) a
 CROSS JOIN LATERAL (
  SELECT jsonb_object_agg(fund, amt) AS j FROM (
   SELECT e.key AS fund, SUM(e.value::numeric) AS amt FROM (
    SELECT r.fund_amounts || jsonb_build_object('_paid', r.paid_total) AS j FROM stm_row r WHERE r.id = ANY(k.line_ids)
    UNION ALL
    SELECT (rp.fund_amounts - 'กรณี / PP') || jsonb_build_object('_paid', COALESCE(rp.net_nhso, 0)) FROM rep_row rp WHERE rp.tran_id = ANY(k.tran_ids)) ln
   CROSS JOIN LATERAL jsonb_each_text(ln.j) e WHERE right(e.key, 5) <> '_CALC'
   GROUP BY e.key HAVING e.key = '_paid' OR SUM(e.value::numeric) <> 0) z) f)
SELECT * FROM q ORDER BY scheme, patient_type, rep_no, vn, an`;

const SORTABLE = {
  rep: ["rep_no", "scheme", "patient_type", "doc_no", "receipt_date", "cases", ...AMOUNTS],
  fund: ["kinds", "scheme", "patient_type", "reps", "cases", ...AMOUNTS],
  cases: ["ref", "rep_no", "kinds", "accounts", "ref_date", "receipt_date", "doc_no", ...AMOUNTS],
} as const satisfies Record<View, readonly string[]>;
const CASE_FILTERS = { kinds: (r: CaseRow) => r.kinds };

type Out = Record<string, unknown>;
const text = (key: string, header: string, width: number): XlsxColumn<Out> => ({ key, header, width });
const count = (key: string, header: string): XlsxColumn<Out> => ({ key, header, width: 11, type: "count" });
const RIGHT = [text("scheme", "สิทธิ", 8), text("patient_type", "OP/IP", 8)];
const DOC = [text("doc_no", "เอกสาร STM", 26), text("receipt_no", "ใบเสร็จล่าสุด", 16), text("receipt_date", "วันที่ใบเสร็จ", 12)];
const KINDS = text("kinds_name", "ประเภทที่จ่าย", 36);
const REP = text("rep_no", "เลขที่ REP", 16);
const HEAD: Record<View, XlsxColumn<Out>[]> = {
  rep: [REP, ...RIGHT, ...DOC, count("cases", "จำนวนราย")],
  fund: [KINDS, ...RIGHT, count("reps", "จำนวน REP"), count("cases", "จำนวนราย")],
  cases: [text("ref", "VN/AN", 14), ...RIGHT, REP, ...DOC, text("accounts", "บัญชี", 18), text("ref_date", "วันที่ของหนี้", 12), KINDS],
};

const collator = new Intl.Collator("th", { numeric: true });
const by = (key: string, sign: number) => (a: object, b: object) => {
  const x = (a as Out)[key] ?? "", y = (b as Out)[key] ?? "";
  return sign * (typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y)));
};

/**
 * GET ?fy&month&scheme&type&view=rep|fund -> ReportPage<GroupRow> ; view=cases[&rep=|&kinds=] -> ReportPage<CaseRow>
 * + สัญญา DataGrid (sort/q, cf ของ kinds เฉพาะ view=cases, format=xlsx ที่ต่อท้ายด้วยยอดจ่ายคอลัมน์ละประเภท)
 */
export async function GET(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const params = request.nextUrl.searchParams;
  const parsed = parseReport(params, todayIso());
  if (!parsed.ok) return badRequest(parsed.error);
  const { view, fy, from, to, scheme, type, rep, kinds } = parsed.query;
  const grid = parseGridQuery<string>(params, SORTABLE[view]);
  if (!grid.ok) return badRequest(grid.error);
  const cf = parseColumnFilters(params, view === "cases" ? (["kinds"] as const) : []);
  if (!cf.ok) return badRequest(cf.error);
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const { filters, facet, facetQ } = cf.query;

  try {
    const raws = await insightQuery<RawRow>(REPORT_SQL, [from, to]);
    const scoped = raws
      .filter((r) => (!scheme || r.scheme === scheme) && (!type || r.patient_type === type) && (!rep || r.rep_no === rep))
      .map(toCase)
      .filter((r) => !kinds || r.kinds === kinds);
    const found = searchCases(scoped, view, q);
    if (facet) return Response.json(facetRows(found, CASE_FILTERS[facet], facetQ, kindsName));
    const cases = filterRows(found, filters, CASE_FILTERS);

    // ค่าเริ่มต้น: REP ตามใบเสร็จล่าสุดก่อน, ประเภทตามสิทธิแล้วจำนวนราย, รายตัวตามลำดับของ SQL
    const rows: (CaseRow | GroupRow)[] = view === "cases" ? [...cases] : groupCases(cases, view);
    if (view === "rep") rows.sort(by("receipt_date", -1));
    if (view === "fund") rows.sort((a, b) => by("scheme", 1)(a, b) || by("patient_type", 1)(a, b) || by("cases", -1)(a, b));
    if (sort) rows.sort(by(sort, dir === "desc" ? -1 : 1));

    const summary = summarize(cases, view === "cases");
    if (format === "xlsx") {
      const columns: XlsxColumn<Out>[] = [
        ...HEAD[view],
        ...AMOUNTS.map((k) => ({ key: k, header: `${AMOUNT_LABEL[k]} (บาท)`, type: "money" as const })),
        ...summary.funds.map((f) => ({ key: `fund:${f.key}`, header: `จ่าย ${fundName(f.key)} (บาท)`, type: "money" as const })),
      ];
      const out = rows.map((r) => ({ ...r, kinds_name: kindsName(r.kinds), ...Object.fromEntries(Object.entries(r.funds).map(([k, v]) => [`fund:${k}`, v])) }));
      return xlsxResponse<Out>(`settle-report-${view}-${fy}.xlsx`, columns, out);
    }
    return Response.json({ rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, summary } satisfies ReportPage<CaseRow | GroupRow>);
  } catch (e) {
    console.error("fund/settle-report", e);
    return Response.json({ error: `อ่านข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
}
