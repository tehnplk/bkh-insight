import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { escapeLike, insightQuery } from "@/lib/db";
import { parseColumnFilters, parseGridQuery } from "@/lib/grid-query";
import { columnFilterWhere, loadFacet, type ColumnFilterDefs, type SqlValue } from "@/lib/column-filter-sql";
import { todayIso } from "@/lib/thai-date";
import { xlsxResponse } from "@/lib/xlsx";
import { SECTIONS } from "@/app/(app)/fund/stm-import/labels";
import { parseRange } from "../_lib/fund";
import { loadNames } from "../fwf-card/data";
import { FY_BACK, fiscalYearOf } from "../uc-dashboard/dashboard";
import { XLSX_MAX_ROWS } from "../../fdh/files/txt";
import { MAX_DAYS, exportLimitError, parseCaseFilter, type StmCaseFile, type StmCaseRow, type StmCasesPage, type StmCaseSummary } from "./cases";

// STM รายตัว: แถว stm_row ทุกสิทธิ ; VN/AN, HN, เลขบัตร และวันรับบริการใช้ของ STM ไม่มีใช้ของ REP
// REP จับด้วย tran_id และ scheme เดียวกัน (tran_id ชนข้าม scheme) csmbs ไม่มี tran_id จึงจับไม่ได้ ; ชื่ออ่านสดจาก HOSxP ตาม HN
const FROM = `FROM stm_row s
JOIN stm_file f ON f.id = s.stm_file_id
LEFT JOIN rep_row r ON r.tran_id = s.tran_id AND r.scheme = f.scheme
LEFT JOIN stm_summary m ON m.stm_file_id = s.stm_file_id AND m.section = s.section AND m.rep_no = s.rep_no`;
const REF = `CASE WHEN f.patient_type = 'IP' THEN COALESCE(NULLIF(s.an, ''), NULLIF(r.an, '')) ELSE COALESCE(NULLIF(s.seq_no, ''), NULLIF(r.seq_no, '')) END`;
const HN = "COALESCE(NULLIF(s.hn, ''), NULLIF(r.hn, ''))";
const SERVICE = "COALESCE(s.admit_at, r.admit_at)";
// $1 = คำค้น (null หรือ LIKE pattern), $2 = doc_no ตรงตัว, $3/$4 = ช่วงวันรับบริการ (null = ไม่กรอง)
const WHERE = `WHERE ($1::text IS NULL OR f.doc_no ILIKE $1 OR s.rep_no ILIKE $1 OR m.period_label ILIKE $1 OR s.tran_id LIKE $1
    OR ${HN} LIKE $1 OR ${REF} LIKE $1)
  AND ($2::text IS NULL OR f.doc_no = $2)
  AND ($3::date IS NULL OR ${SERVICE} >= $3::date)
  AND ($4::date IS NULL OR ${SERVICE} < $4::date + 1)`;
const SELECT = `SELECT s.id, f.scheme, f.doc_no, m.period_label, f.patient_type, s.section, s.rep_no, s.tran_id, r.tran_id AS rep_tran,
  ${HN} AS hn, ${REF} AS ref, COALESCE(NULLIF(s.pid, ''), NULLIF(r.pid, '')) AS pid, to_char(${SERVICE}, 'YYYY-MM-DD') AS service_date,
  s.discharge_at, s.proj, s.main_inscl, s.adjrw, s.claim_total, s.paid_total, s.fund_amounts, f.transfer_date`;
// sort key (allowlist) -> expr
const SORT: Record<string, string> = {
  scheme: "f.scheme", doc_no: "f.doc_no", patient_type: "f.patient_type", section: "s.section", rep_no: "s.rep_no", hn: HN, ref: REF,
  pid: "s.pid", service_date: SERVICE, adjrw: "s.adjrw", claim_total: "s.claim_total", paid_total: "s.paid_total",
};
const FILTER_DEFS: ColumnFilterDefs = {
  scheme: { expr: "f.scheme" },
  patient_type: { expr: "f.patient_type" },
  section: { expr: "s.section", labels: SECTIONS },
};

export async function GET(request: NextRequest) {
  if (!(await auth())) return Response.json({ error: "unauthorized" }, { status: 401 });
  const params = request.nextUrl.searchParams;
  const parsed = parseGridQuery(params, Object.keys(SORT));
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const { page, pageSize, sort, dir, q, format } = parsed.query;
  const cf = parseColumnFilters(params, Object.keys(FILTER_DEFS));
  if (!cf.ok) return Response.json({ error: cf.error }, { status: 400 });
  const pf = parseCaseFilter(params, fiscalYearOf(todayIso()), FY_BACK);
  if (!pf.ok) return Response.json({ error: pf.error }, { status: 400 });
  const filter = pf.filter;
  let start: string | null = null;
  let end: string | null = null;
  if (filter.kind === "fy") ({ start, end } = filter);
  if (filter.kind === "range") {
    const range = parseRange(params, MAX_DAYS);
    if (!range.ok) return Response.json({ error: range.error }, { status: 400 });
    ({ start, end } = range.range);
  }
  const doc = filter.kind === "doc" ? filter.doc : null;

  const cfw = columnFilterWhere(FILTER_DEFS, cf.query.filters, cf.query.facet, "pg", 5);
  const where = `${WHERE}${cfw.parts.map((p) => ` AND ${p}`).join("")}`;
  const args = [q ? `%${escapeLike(q)}%` : null, doc, start, end, ...cfw.params] as SqlValue[];
  if (cf.query.facet) return Response.json(await loadFacet(insightQuery, FILTER_DEFS, cf.query.facet, cf.query.facetQ, FROM, { sql: where, params: args }, "pg"));

  // sort มาจาก allowlist ; ค่าเริ่มต้นงวดล่าสุดก่อน แล้วตามลำดับในไฟล์
  const direction = dir === "desc" ? "DESC" : "ASC";
  // มี q: planner เลือก Nested Loop + Incremental Sort กับ LIMIT (~2 วินาที) จึง MATERIALIZED ก่อนแล้วเรียงข้างนอก
  // (ชื่อ sort key ใน SORT = alias ของ SELECT ทุกตัว ORDER BY ข้างนอกจึงอ้าง alias)
  const select = q
    ? `WITH x AS MATERIALIZED (\n${SELECT}, f.period_month, s.line_no\n${FROM}\n${where}\n)\nSELECT * FROM x ORDER BY ${sort ? `${sort} ${direction} NULLS LAST, ` : ""}period_month DESC, doc_no, section, rep_no, line_no`
    : `${SELECT}\n${FROM}\n${where}\nORDER BY ${sort ? `${SORT[sort]} ${direction} NULLS LAST, ` : ""}f.period_month DESC, f.doc_no, s.section, s.rep_no, s.line_no`;
  const withNames = async (rows: Omit<StmCaseRow, "full_name">[]): Promise<StmCaseRow[]> => {
    // ชื่อเป็นส่วนเสริม his ล่มยังแสดงตารางได้
    const names = await loadNames(rows.flatMap((r) => (r.hn ? [r.hn] : []))).catch(() => new Map<string, string>());
    return rows.map((r) => ({ ...r, full_name: (r.hn && names.get(r.hn)) || null }));
  };

  if (format === "xlsx") {
    if (!doc) {
      const [{ n }] = await insightQuery<{ n: number }>(`SELECT count(*)::int AS n\n${FROM}\n${where}`, args);
      const tooMany = exportLimitError(n, XLSX_MAX_ROWS, false);
      if (tooMany) return Response.json({ error: tooMany }, { status: 400 });
    }
    const rows = await withNames(await insightQuery<Omit<StmCaseRow, "full_name">>(select, args));
    return xlsxResponse("stm-cases.xlsx", [
      { key: "scheme", header: "สิทธิ", width: 8 },
      { key: "doc_no", header: "Statement", width: 24 },
      { key: "period_label", header: "งวด", width: 14 },
      { key: "section", header: "ส่วน", width: 12 },
      { key: "rep_no", header: "REP", width: 14 },
      { key: "tran_id", header: "TRAN_ID", width: 14 },
      { key: "patient_type", header: "OP/IP", width: 8 },
      { key: "hn", header: "HN", width: 12 },
      { key: "ref", header: "VN/AN", width: 14 },
      { key: "pid", header: "เลขบัตรประชาชน", width: 16 },
      { key: "full_name", header: "ชื่อ-สกุล", width: 28 },
      { key: "service_date", header: "วันรับบริการ", width: 12 },
      { key: "adjrw", header: "AdjRW", width: 10 },
      { key: "claim_total", header: "เรียกเก็บ (บาท)", width: 16, type: "money" },
      { key: "paid_total", header: "ชดเชยทั้งสิ้น (บาท)", width: 16, type: "money" },
    ], rows.map((r) => ({ ...r, section: SECTIONS[r.section] ?? r.section })));
  }

  const n = args.length;
  const [rows, [summary], [file]] = await Promise.all([
    insightQuery<Omit<StmCaseRow, "full_name">>(`${select}\nLIMIT $${n + 1} OFFSET $${n + 2}`, [...args, pageSize, (page - 1) * pageSize]),
    insightQuery<StmCaseSummary>(
      `SELECT count(*)::int AS n, (count(*) FILTER (WHERE ${REF} IS NULL))::int AS no_ref, sum(s.claim_total) AS claim, sum(s.paid_total) AS paid\n${FROM}\n${where}`,
      args,
    ),
    doc
      ? insightQuery<NonNullable<StmCaseFile>>("SELECT doc_no, paid_total, deduction, net_total, transfer_date FROM stm_file WHERE doc_no = $1", [doc])
      : Promise.resolve([] as NonNullable<StmCaseFile>[]),
  ]);
  const body: StmCasesPage = { rows: await withNames(rows), total: summary.n, summary, file: file ?? null };
  return Response.json(body);
}
