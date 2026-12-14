import type { NextRequest } from "next/server";
import { cacheLife } from "next/cache";
import { hisQuery, insightQuery } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type RowGetters } from "@/lib/grid-query";
import { todayIso } from "@/lib/thai-date";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { badRequest, inList, isAuthed, unauthorized } from "../_lib/fund";
import { latestRepSql } from "../_lib/rep";
import { fiscalYearOf, fiscalYearRange, parseFiscalYear } from "../uc-dashboard/dashboard";
import {
  INST_CODES, REASONS, RIGHT_KEYS, buildCases, buildReport, channelOf, parseRights, rightText,
  type CasePage, type CaseRow, type InstItem, type InstRep, type InstReport, type ItemRow, type Line, type Reason, type Right, type Sum, type Transfer,
} from "./inst";

const ITEMS_SQL = `SELECT n.icode, n.name, n.price, n.unit, n.nhso_adp_code AS adp_code, n.istatus
FROM nondrugitems n
WHERE n.income = '02' AND ${inList("n.nhso_adp_code", INST_CODES.length)}
ORDER BY n.nhso_adp_code, n.icode`;

// เริ่มจาก ix_icode (~6,900 แถวทุกปี) แล้วกรองวันรับบริการที่ ovst (PK) จึงไม่สแกน opitemrece ตามช่วงวัน ; ทุกสิทธิของรายงานเสมอ เพราะแบ่งยอดรับทั้ง VN
// shortcut: เฉพาะผู้ป่วยนอก (อุปกรณ์กลุ่มนี้ยังไม่เคยมีแถวผู้ป่วยใน) ; เพิ่ม AN + REP/STM IP เมื่อเริ่มจ่ายให้ผู้ป่วยใน
const linesSql = (icodes: number) => `SELECT o.vn, v.vstdate, o.pttype, o.icode, o.qty, o.sum_price
FROM (
  SELECT vn, icode, pttype, qty, sum_price
  FROM opitemrece FORCE INDEX (ix_icode)
  WHERE ${inList("icode", icodes)} AND vn IS NOT NULL AND paidst = '02' AND ${inList("pttype", RIGHT_KEYS.length)}
) o
JOIN ovst v ON v.vn = o.vn
WHERE v.vstdate BETWEEN ? AND ?
ORDER BY v.vstdate, o.vn, o.icode`;

const REP_SQL = latestRepSql("seq_no", "vn", "OP", "COALESCE((r.fund_amounts->>'อวัยวะเทียม/อุปกรณ์บำบัดรักษา (INST) / OPINST')::numeric, 0) AS inst_rep");

// ทุก REP ของ VN (รวมฉบับอุทธรณ์) และทุก section ของ STM ; กรอง scheme เพราะ tran_id ชนข้าม scheme
const STM_SQL = `SELECT r.seq_no AS vn, SUM((s.fund_amounts->>'INST')::numeric) AS inst
FROM rep_row r
JOIN stm_row s ON s.tran_id = r.tran_id
JOIN stm_file f ON f.id = s.stm_file_id AND f.scheme = r.scheme
WHERE r.patient_type = 'OP' AND r.seq_no = ANY($1::text[]) AND s.fund_amounts ? 'INST'
GROUP BY r.seq_no`;

const THROUGH_SQL = `SELECT period_month, run_no FROM stm_file WHERE scheme = 'UCS' AND patient_type = 'OP' ORDER BY period_month DESC, run_no DESC LIMIT 1`;

/** กองทุน SMT "ค่าบริการฟื้นฟูสมรรถภาพด้านการแพทย์" = 6 หลักท้ายของ fund_key */
const TRANSFER_SQL = `SELECT id, transfer_date, ref_doc_no, amount, receipt_no, receipt_date
FROM ar_transfer
WHERE fund_key LIKE '%|010701' AND cancelled_at IS NULL AND transfer_date BETWEEN $1::date AND $2::date
ORDER BY transfer_date, id`;

type RawItem = Omit<InstItem, "price" | "active"> & { price: number | string | null; istatus: string | null };
type RawLine = Omit<Line, "qty" | "claim"> & { qty: number | string; sum_price: number | string };

// cache สั้นกันอ่าน HOSxP ซ้ำตอนเปิด modal/เปลี่ยนหน้า/เรียง/ส่งออก
async function load(start: string, end: string): Promise<{ items: InstItem[]; cases: CaseRow[] }> {
  "use cache";
  cacheLife("minutes");
  const items = (await hisQuery<RawItem>(ITEMS_SQL, [...INST_CODES])).map(({ istatus, price, ...r }) => ({ ...r, price: Number(price ?? 0), active: istatus === "Y" }));
  if (!items.length) return { items, cases: [] };
  const raws = await hisQuery<RawLine>(linesSql(items.length), [...items.map((i) => i.icode), ...RIGHT_KEYS, start, end]);
  const lines: Line[] = raws.map(({ sum_price, ...r }) => ({ ...r, vstdate: String(r.vstdate).slice(0, 10), qty: Number(r.qty), claim: Number(sum_price) }));
  const vns = [...new Set(lines.map((l) => l.vn))];
  const [reps, stm] = await Promise.all([
    insightQuery<Omit<InstRep, "inst_rep"> & { inst_rep: string }>(REP_SQL, [vns]),
    insightQuery<{ vn: string; inst: string }>(STM_SQL, [vns]),
  ]);
  return {
    items,
    cases: buildCases(items, lines, reps.map((r) => ({ ...r, inst_rep: Number(r.inst_rep) })), stm.map((s) => ({ vn: s.vn, inst: Number(s.inst) }))),
  };
}

const SORTABLE = ["vstdate", "vn", "pttype", "icode", "qty", "claim", "received", "missing", "rep_no", "reason"] as const;
const FILTER_GET = { pttype: (r) => r.pttype, icode: (r) => r.icode, reason: (r) => r.reason } satisfies RowGetters<CaseRow, string>;
const FILTERABLE = Object.keys(FILTER_GET) as (keyof typeof FILTER_GET)[];

type CaseXlsx = Omit<CaseRow, "codes" | "reason"> & { codes: string; reason: string };
const CASE_COLUMNS: XlsxColumn<CaseXlsx>[] = [
  { key: "vstdate", header: "วันรับบริการ", width: 12 },
  { key: "vn", header: "VN", width: 14 },
  { key: "pttype", header: "สิทธิ", width: 22 },
  { key: "icode", header: "รหัส", width: 10 },
  { key: "name", header: "รายการ", width: 48 },
  { key: "qty", header: "ชิ้น", width: 8, type: "count" },
  { key: "claim", header: "ยอดเบิก (บาท)", type: "money" },
  { key: "received", header: "ได้รับ (บาท)", type: "money" },
  { key: "missing", header: "ไม่พบยอดรับ (บาท)", type: "money" },
  { key: "rep_no", header: "เลขที่ REP", width: 14 },
  { key: "reason", header: "เหตุ", width: 38 },
  { key: "codes", header: "รหัส C", width: 12 },
];

/** ตารางรายราย (สัญญา DataGrid) cf: pttype/icode/reason */
function casesResponse(params: URLSearchParams, pool: CaseRow[], fy: number) {
  const grid = parseGridQuery(params, SORTABLE);
  if (!grid.ok) return badRequest(grid.error);
  const cf = parseColumnFilters(params, FILTERABLE);
  if (!cf.ok) return badRequest(cf.error);
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const { filters, facet, facetQ } = cf.query;
  const found = pool.filter((r) => !q || r.vn.includes(q) || r.rep_no?.includes(q));
  if (facet) {
    const names = new Map(pool.map((r) => [r.icode, r.name]));
    const label = { pttype: rightText, icode: (v: string) => names.get(v) ?? v, reason: (v: string) => REASONS[v as Reason] ?? v }[facet];
    return Response.json(facetRows(filterRows(found, filters, FILTER_GET, facet), FILTER_GET[facet], facetQ, label));
  }
  const rows = [...filterRows(found, filters, FILTER_GET)];
  if (sort) {
    const sign = dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      const x = a[sort], y = b[sort];
      if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1; // ว่างไว้ท้ายเสมอ
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "th", { numeric: true })) * sign;
    });
  }
  if (format === "xlsx")
    return xlsxResponse<CaseXlsx>(`inst-cases-${fy}.xlsx`, CASE_COLUMNS, rows.map((r) => ({
      ...r, pttype: rightText(r.pttype), reason: r.reason ? REASONS[r.reason] : "", codes: r.codes.join(", "),
    })));
  return Response.json({ rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length } satisfies CasePage);
}

/** ตารางต่ออุปกรณ์ ชุดเดียวกับหน้า */
function itemsXlsx(rows: ItemRow[], rights: Right[], by: Sum[], total: Sum, fy: number) {
  type Row = Record<string, string | number | null>;
  const groups = [...rights.map((k) => ({ key: k as string, label: rightText(k) })), { key: "total", label: "รวม" }];
  const columns: XlsxColumn<Row>[] = [
    { key: "icode", header: "รหัส", width: 10 },
    { key: "name", header: "รายการ", width: 48 },
    { key: "price", header: "ราคา (บาท)", width: 12, type: "money" },
    { key: "unit", header: "หน่วย", width: 10 },
    { key: "adp_code", header: "รหัสเบิก", width: 10 },
    { key: "channel", header: "ช่องทางสิทธิคนพิการ", width: 18 },
    ...groups.flatMap((g): XlsxColumn<Row>[] => [
      { key: `${g.key}_qty`, header: `${g.label} ชิ้น`, type: "count" },
      { key: `${g.key}_claim`, header: `${g.label} ยอดเบิก (บาท)`, width: 20, type: "money" },
      { key: `${g.key}_received`, header: `${g.label} ได้รับ (บาท)`, width: 20, type: "money" },
      { key: `${g.key}_missing`, header: `${g.label} ไม่พบยอดรับ (บาท)`, width: 22, type: "money" },
    ]),
  ];
  const sums = (by: Sum[], total: Sum) =>
    Object.fromEntries([...by, total].flatMap((s, i) => (["qty", "claim", "received", "missing"] as const).map((k) => [`${groups[i].key}_${k}`, s[k]])));
  return xlsxResponse<Row>(
    `inst-received-${fy}.xlsx`,
    columns,
    [
      ...rows.map((r) => ({ icode: r.icode, name: r.name, price: r.price, unit: r.unit, adp_code: r.adp_code, channel: channelOf(r.adp_code), ...sums(r.by, r.total) })),
      { name: "รวม", ...sums(by, total) },
    ],
    { rowStyle: (r) => (r.icode ? undefined : { bold: true }) },
  );
}

/**
 * GET ?fy&rights=77,74 -> InstReport (ไม่ส่ง = ปีงบปัจจุบัน, 77+74) ; &format=xlsx[&all=1] = ตารางต่ออุปกรณ์
 * GET ?fy&rights&view=cases + สัญญา DataGrid -> CasePage ; ไม่มีชื่อ/HN/เลขบัตร
 */
export async function GET(request: NextRequest) {
  // auth อ่าน cookie จึงเช็คนอกฟังก์ชันที่ cache
  if (!(await isAuthed())) return unauthorized();
  const params = request.nextUrl.searchParams;
  const today = todayIso();
  const currentFy = fiscalYearOf(today);
  const fy = params.get("fy") ? parseFiscalYear(params.get("fy")!, currentFy) : currentFy;
  if (fy === null) return badRequest("fy ไม่ถูกต้อง");
  const rights = parseRights(params.get("rights"));
  if (!rights) return badRequest("rights ไม่ถูกต้อง");
  const { start, end } = fiscalYearRange(fy, today);

  try {
    const { items, cases } = await load(start, end);
    const rows = cases.filter((r) => (rights as string[]).includes(r.pttype));
    if (params.get("view") === "cases") return casesResponse(params, rows, fy);

    const report = buildReport(items, rows, rights);
    if (params.get("format") === "xlsx")
      return itemsXlsx(params.get("all") === "1" ? report.items : report.items.filter((i) => i.total.qty), rights, report.by, report.total, fy);

    const [through, transfers] = await Promise.all([
      insightQuery<{ period_month: string; run_no: number }>(THROUGH_SQL),
      insightQuery<Omit<Transfer, "amount"> & { amount: string }>(TRANSFER_SQL, [start, end]),
    ]);
    return Response.json({
      ...report, fy, stm_through: through[0] ?? null, transfers: transfers.map((t) => ({ ...t, amount: Number(t.amount) })),
    } satisfies InstReport);
  } catch (e) {
    console.error("fund/inst-received", e);
    return Response.json({ error: "อ่านข้อมูลไม่สำเร็จ ลองใหม่อีกครั้ง" }, { status: 500 });
  }
}
