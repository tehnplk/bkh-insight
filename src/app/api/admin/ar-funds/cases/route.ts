import type { NextRequest } from "next/server";
import { cacheLife } from "next/cache";
import { auth } from "@/auth";
import { todayIso } from "@/lib/thai-date";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type GridPage, type RowGetters } from "@/lib/grid-query";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { fundOf, loadLookups, pttypeName } from "@/app/api/fund/_lib/fund";
import { attachPatients, loadNames } from "@/app/api/fund/fwf-card/data";
import { loadFundRules, withAdpIcodes } from "../sql";
import { CASE_STATUS_LABEL, monthBounds, type CaseRow, type CaseStatus } from "../rules";
import { runCheck } from "../check/run";

/** response ของ GET /api/admin/ar-funds/cases?code=&month= (สัญญา DataGrid) */
export type CasesPage = GridPage<CaseRow>;

const SORTABLE = ["date", "vn", "hn", "fund", "his", "rep", "status"] as const;
const FILTER_GET = { status: (r) => r.status, fund: (r) => r.fund } satisfies RowGetters<CaseRow, string>;
const FILTERABLE = Object.keys(FILTER_GET) as (keyof typeof FILTER_GET)[];
// รายที่ต้องตรวจขึ้นก่อน
const STATUS_ORDER: CaseStatus[] = ["unpaid", "outside", "match"];

type XlsxRow = Omit<CaseRow, "status"> & { status_label: string };
const XLSX_COLUMNS: XlsxColumn<XlsxRow>[] = [
  { key: "date", header: "วันที่รับบริการ", width: 12 },
  { key: "vn", header: "VN", width: 14 },
  { key: "hn", header: "HN", width: 10 },
  { key: "name", header: "ชื่อ-สกุล", width: 28 },
  { key: "fund", header: "กองทุน", width: 8 },
  { key: "pttype_name", header: "สิทธิ", width: 28 },
  { key: "his", header: "ยอดเข้าเกณฑ์ (บาท)", width: 16, type: "money" },
  { key: "rep", header: "REP จ่าย (บาท)", width: 16, type: "money" },
  { key: "status_label", header: "สถานะ", width: 26 },
  { key: "reason", header: "เหตุผล", width: 36 },
];

/**
 * ทุกรายของกติกาเดียวในเดือน (ไม่ตัดที่ CASE_LIMIT) + HN วันที่ และสิทธิของ visit ; ไม่มีชื่อผู้ป่วย (เติมตอนตอบ เฉพาะแถวที่ส่ง)
 * เทียบซ้ำทั้งเดือนจึง cache สั้นกันโหลดซ้ำตอนเปลี่ยนหน้า/เรียง/กรอง ; v = เวอร์ชันกติกาจากหน้า (แก้กติกาแล้วได้ค่าใหม่)
 */
async function loadCaseRows(key: { code: string; start: string; end: string; next: string; v: string }): Promise<CaseRow[] | null> {
  "use cache";
  cacheLife("minutes");
  const [rules, lk] = await Promise.all([loadFundRules().then(withAdpIcodes), loadLookups()]);
  const rule = rules.find((r) => r.code === key.code);
  if (!rule) return null;
  const [c] = await runCheck([rule], lk, key, { limit: Infinity, both: true });
  const missing = new Map(c.missingRequired.cases.map((m) => [m.vn, m.missing.length]));
  const missText = (vn: string) => (missing.get(vn) ? `ขาดรายการจำเป็น ${missing.get(vn)} รายการ` : null);
  const unpaid = rule.rep_keys.length ? `REP ไม่จ่ายคอลัมน์ ${rule.rep_keys.join(", ")}` : "ยังไม่ได้เลือกคอลัมน์ REP";
  const cases = [
    ...c.hisOnly.cases.map((x) => ({ ...x, status: "unpaid" as const, reason: [unpaid, missText(x.vn)].filter(Boolean).join(" · ") })),
    ...c.repOnly.cases.map((x) => ({ ...x, status: "outside" as const, reason: x.reason ?? "กติกายังไม่มีเงื่อนไข" })),
    ...(c.bothCases ?? []).map((x) => ({ ...x, status: "match" as const, reason: missText(x.vn) })),
  ];
  const visits = await attachPatients(cases.map((x) => ({
    source: "rcpt_debt" as const, ref: x.vn, vn: x.vn, an: null, patient_type: "OP" as const, ref_date: null, pttype: null,
    hipdata_code: null, hospmain: null, hospmain_chwpart: null, account_code: null, balance: 0,
  })));
  return cases.map((x, i) => {
    const v = visits[i];
    const pttype = v.his_pttype ?? null;
    return {
      vn: x.vn, hn: v.hn, date: v.service_date ? String(v.service_date).slice(0, 10) : null, name: null,
      pttype, pttype_name: pttypeName(lk, pttype) || null, fund: pttype ? fundOf(lk, pttype) : null,
      his: x.his || null, rep: x.rep || null, status: x.status, reason: x.reason || null,
    };
  });
}

export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (session.user.role !== "admin") return Response.json({ error: "forbidden" }, { status: 403 });
  const params = request.nextUrl.searchParams;
  const code = params.get("code") ?? "";
  if (!/^[A-Z][A-Z0-9_]{0,15}$/.test(code)) return Response.json({ error: "code ไม่ถูกต้อง" }, { status: 400 });
  const month = params.get("month") ?? "";
  const bounds = monthBounds(month, todayIso());
  if (!bounds) return Response.json({ error: "month ต้องเป็น YYYY-MM ตั้งแต่ 2024-10 ถึงเดือนปัจจุบัน" }, { status: 400 });
  const parsed = parseGridQuery(params, SORTABLE);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const cf = parseColumnFilters(params, FILTERABLE);
  if (!cf.ok) return Response.json({ error: cf.error }, { status: 400 });
  const { page, pageSize, sort, dir, q, format } = parsed.query;

  const rows = await loadCaseRows({ code, ...bounds, v: (params.get("v") ?? "").slice(0, 2000) });
  if (!rows) return Response.json({ error: "ไม่พบกติกา" }, { status: 404 });

  const needle = q.trim();
  const searched = needle ? rows.filter((r) => r.vn.includes(needle) || r.hn?.includes(needle)) : rows;
  if (cf.query.facet) {
    const label = cf.query.facet === "status" ? (v: string) => CASE_STATUS_LABEL[v as CaseStatus] ?? v : undefined;
    return Response.json(facetRows(filterRows(searched, cf.query.filters, FILTER_GET, cf.query.facet), FILTER_GET[cf.query.facet], cf.query.facetQ, label));
  }
  const filtered = filterRows(searched, cf.query.filters, FILTER_GET);
  const val = (r: CaseRow) => (sort === "status" ? STATUS_ORDER.indexOf(r.status) : sort ? r[sort] : STATUS_ORDER.indexOf(r.status));
  const sign = sort && dir === "desc" ? -1 : 1;
  // sort เสถียร: ค่าเริ่มต้น = สถานะ (ในสถานะเดียวกันคงลำดับยอดมากไปน้อยจาก checkRules) ; ค่าว่างไว้ท้ายเสมอ
  filtered.sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "th")) * sign;
  });

  const out = format === "xlsx" ? filtered : filtered.slice((page - 1) * pageSize, page * pageSize);
  const names = await loadNames(out.flatMap((r) => (r.hn ? [r.hn] : []))).catch(() => new Map<string, string>());
  const named = out.map((r) => ({ ...r, name: r.hn ? (names.get(r.hn) ?? null) : null }));
  if (format === "xlsx")
    return xlsxResponse<XlsxRow>(`ar-funds-${code}-${month}.xlsx`, XLSX_COLUMNS, named.map(({ status, ...r }) => ({ ...r, status_label: CASE_STATUS_LABEL[status] })));
  const body: CasesPage = { rows: named, total: filtered.length };
  return Response.json(body);
}
