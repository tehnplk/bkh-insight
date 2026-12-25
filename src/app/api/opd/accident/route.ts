import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { hisQuery, InsightBusyError, insightQuery } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type RowGetters } from "@/lib/grid-query";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { badRequest, parseRange, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable } from "../wait-board/job";
import { MAX_DAYS, MISSING_V_SQL, missingOf, overwrites, RESULT_LABEL, resultText, START_MIN, type CasePage, type CaseRow, type MissingV, type Range } from "./accident";
import { loadCases, MIGRATION, runSend } from "./job";
import { tokenConfig } from "./send";

// ผู้บาดเจ็บจราจรที่ส่งให้ สสจ.: ดู (ทุกคนที่ login) และส่งเอง (admin) ; ส่งอัตโนมัติและประวัติรอบส่งอยู่ใน schedule/

const TOO_EARLY = "ส่งได้เฉพาะวันรับบริการตั้งแต่ 22 ธ.ค. 2569";
const LAST_SQL = `SELECT DISTINCT ON (r.vn) r.vn, r.result, r.http_status, r.message, s.started_at AS sent_at
FROM opd_accident_send_row r JOIN opd_accident_send s ON s.id = r.send_id
WHERE r.visit_date BETWEEN $1 AND $2 ORDER BY r.vn, r.send_id DESC`;
async function loadLast(r: Range) {
  try {
    const rows = await insightQuery<NonNullable<CaseRow["last"]>>(LAST_SQL, [r.start, r.end]);
    return { last: new Map(rows.map((x) => [x.vn, x])), error: null };
  } catch (e) {
    if (isMissingTable(e)) return { last: null, error: MIGRATION };
    console.error("opd/accident history", e);
    return { last: null, error: "อ่านผลการส่งไม่สำเร็จ จึงส่งไม่ได้" };
  }
}

const loadMissingV = (r: Range) =>
  hisQuery<MissingV>(MISSING_V_SQL, [r.start, r.end]).catch((e) => {
    console.error("opd/accident missing V", e);
    return null;
  });

const SORTABLE = ["visit_date", "vn", "hn", "patient_name", "triage", "status", "pdx"] as const;
const FILTER_GET = {
  triage: (r) => r.triage,
  status: (r) => r.status,
  result: (r) => r.last?.result ?? "none",
} satisfies RowGetters<CaseRow, string>;
const FILTERABLE = Object.keys(FILTER_GET) as (keyof typeof FILTER_GET)[];

const XLSX: XlsxColumn<CaseRow & { note: string }>[] = [
  { key: "visit_date", header: "วันที่รับบริการ", width: 12 },
  { key: "visit_time", header: "เวลา", width: 10 },
  { key: "vn", header: "VN", width: 14 },
  { key: "hn", header: "HN", width: 10 },
  { key: "patient_name", header: "ชื่อ-สกุล", width: 28 },
  { key: "sex", header: "เพศ", width: 6 },
  { key: "age", header: "อายุ (ปี)", width: 8, type: "count" },
  { key: "triage", header: "Triage", width: 14 },
  { key: "status", header: "สถานะ", width: 14 },
  { key: "pdx", header: "PDx", width: 40 },
  { key: "alcohol", header: "แอลกอฮอล์ (0 รวมไม่ทราบ/ไม่บันทึก)", width: 14, type: "count" },
  { key: "note", header: "ผลส่งล่าสุด", width: 50 },
];

/** GET ?start&end (ไม่เกิน 31 วัน) + สัญญา DataGrid ; ผลส่งอยู่คนละฐานกับ HOSxP จึงกรอง/เรียงในหน่วยความจำ */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return unauthorized();
  const params = request.nextUrl.searchParams;
  const range = parseRange(params, MAX_DAYS);
  if (!range.ok) return badRequest(range.error);
  const parsed = parseGridQuery(params, SORTABLE);
  if (!parsed.ok) return badRequest(parsed.error);
  const cf = parseColumnFilters(params, FILTERABLE);
  if (!cf.ok) return badRequest(cf.error);
  const { page, pageSize, sort, dir, q, format } = parsed.query;
  const { start, end } = range.range;

  let rows: CaseRow[];
  let error: string | null;
  let missing_v: MissingV[] | null;
  try {
    const [cases, history, noV] = await Promise.all([
      loadCases({ start, end }),
      loadLast({ start, end }),
      cf.query.facet || format === "xlsx" ? null : loadMissingV({ start, end }), // สองแบบนี้ไม่ส่ง summary
    ]);
    missing_v = noV;
    const over = overwrites(cases);
    error = history.error;
    rows = cases.map((c) => ({
      vn: c.vn, hn: c.hn, patient_name: c.patient_name, sex: c.sex, age: c.age, visit_date: c.visit_date, visit_time: c.visit_time,
      triage: c.triage, status: c.status, pdx: c.pdx, alcohol: c.alcohol,
      missing: missingOf(c),
      overwritten_by: over.get(c.vn) ?? null,
      last: history.last?.get(c.vn) ?? null,
    }));
  } catch (e) {
    console.error("opd/accident", e);
    return Response.json({ error: "อ่านข้อมูลจาก HOSxP ไม่สำเร็จ" }, { status: 500 });
  }

  const summary: CasePage["summary"] = {
    start,
    end,
    total: rows.length,
    missing: rows.filter((r) => r.missing.length).length,
    overwritten: rows.filter((r) => r.overwritten_by).length,
    send: session.user.role === "admin" ? { reason: tokenConfig().error ?? (start < START_MIN ? TOO_EARLY : error) } : null,
    history_error: error,
    missing_v,
  };
  const needle = q.toLowerCase();
  const searched = needle ? rows.filter((r) => [r.vn, r.hn, r.patient_name, r.pdx].some((v) => v?.toLowerCase().includes(needle))) : rows;
  const { facet, facetQ, filters } = cf.query;
  if (facet) {
    const label = facet === "result" ? (v: string) => RESULT_LABEL[v as keyof typeof RESULT_LABEL] ?? v : undefined;
    return Response.json(facetRows(filterRows(searched, filters, FILTER_GET, facet), FILTER_GET[facet], facetQ, label));
  }
  const filtered = filterRows(searched, filters, FILTER_GET);
  if (sort) {
    const val = (r: CaseRow) => (sort === "visit_date" ? `${r.visit_date} ${r.visit_time ?? ""}` : (r[sort] ?? ""));
    const sign = dir === "asc" ? 1 : -1;
    // ว่างไว้ท้ายเสมอ
    filtered.sort((a, b) => Number(!val(a)) - Number(!val(b)) || val(a).localeCompare(val(b), "th") * sign);
  }
  if (format === "xlsx") return xlsxResponse(`accident-${start}_${end}.xlsx`, XLSX, filtered.map((r) => ({ ...r, note: resultText(r) })));
  return Response.json({ rows: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, summary } satisfies CasePage);
}

/** ส่งเอง { start, end } ; เริ่มรอบแล้วตอบ 200 ทุกผล (ดู status) */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "admin") return Response.json({ error: "ส่งได้เฉพาะผู้ดูแลระบบ" }, { status: 403 });
  const body = (await request.json().catch(() => null)) ?? {};
  const parsed = parseRange(new URLSearchParams({ start: String(body.start), end: String(body.end) }), MAX_DAYS);
  if (!parsed.ok) return badRequest(parsed.error);
  const { start, end } = parsed.range;
  if (start < START_MIN) return badRequest(TOO_EARLY);
  const { token, error } = tokenConfig();
  if (!token) return Response.json({ error }, { status: 503 });
  try {
    return Response.json(await runSend(token, { range: { start, end }, by: session.user.name ?? "ไม่ทราบชื่อ", userId: session.user.userId }));
  } catch (e) {
    if (e instanceof InsightBusyError) return Response.json({ error: "มีรอบส่งทำงานอยู่ ครั้งนี้ยังไม่ได้ส่ง" }, { status: 409 });
    if (isMissingTable(e)) return Response.json({ error: MIGRATION }, { status: 503 });
    console.error("opd/accident send", e);
    return Response.json({ error: "บันทึกผลไม่ได้ จึงหยุดรอบนี้ บางรายอาจส่งแล้ว ส่งซ้ำได้เพราะ สสจ. เขียนทับรายเดิม" }, { status: 500 });
  }
}
