import { auth } from "@/auth";
import { hisQuery, insightQuery } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type GridPage, type RowGetters } from "@/lib/grid-query";
import { todayIso } from "@/lib/thai-date";
import { xlsxResponse } from "@/lib/xlsx";
import { parseRange } from "../../../fund/_lib/fund";
import type { CatalogFileInfo } from "../drug-nhso";
import { LEVELS, LEVEL_LABEL, PROBLEMS, compareDrug, type CatRow, type CompareRow, type DrugUsage, type HisDrug, type Level, type Problem } from "./compare";

export type DrugCompareSummary = {
  /** icode ที่จ่ายในช่วง (OP + IP) */
  dispensed: number;
  /** HOSPDRUGCODE ไม่ซ้ำใน catalog */
  catalog: number;
  /** จำนวนรหัสที่มีปัญหาอย่างน้อยหนึ่งข้อ ตามคำค้นและตัวกรองอื่นนอกจากปัญหา */
  affected: number;
  counts: Record<Problem, number>;
  file: CatalogFileInfo;
};
export type DrugComparePage = GridPage<CompareRow> & { summary: DrugCompareSummary };

// พิสูจน์แล้วด้วย db-cli (1,895 แถว ~1 วินาที) ทุกแถวของ drugitems เพราะต้องรู้ว่ารหัสใน catalog มีใน HOSxP และยัง active ไหม
// TMT = tpu_code_list ไม่มีใช้ TPU เดียวของ tmt_tp_code (เหมือน GPU ของ /fund/stp-check)
const HIS_SQL = `SELECT d.icode,
       CONCAT(d.name, ' ', COALESCE(d.strength, ''), ' ', COALESCE(d.units, '')) AS didname,
       d.istatus,
       ROUND(d.unitprice, 2) AS unit_price,
       ROUND(d.ipd_price, 2) AS ipd_price,
       COALESCE(NULLIF(TRIM(d.tpu_code_list), ''),
                (SELECT CASE WHEN COUNT(DISTINCT t.tpu_code) = 1 THEN MIN(t.tpu_code) END
                   FROM tmt_tp_to_tpu t
                  WHERE t.tp_code = NULLIF(TRIM(d.tmt_tp_code), ''))) AS tpu_code,
       d.sks_product_category_id,
       NULLIF(d.drugaccount, '') AS drugaccount,
       NULLIF(d.did, '') AS did
FROM drugitems d
ORDER BY d.icode`;

// พิสูจน์แล้ว (31 วัน ~2 วินาที) ; ยา = income.drg_chrgitem_id 3/4 และราคาต่อหน่วยตาม ITEM_RATE ของแฟ้ม DRU ใน src/app/api/fdh/files/sql.ts
// (เขียนตรงแทน import เพราะ ITEM_RATE ของแฟ้มมี CASE แยกยา/ไม่ใช่ยา ข้อความ SQL จะไม่ตรงกับที่พิสูจน์) แก้สูตรที่นั่นต้องแก้ที่นี่ด้วย
// opitemrece เป็น MyISAM: อ่านตามช่วงวันด้วย FORCE INDEX (ix_vstdate) ช่วงไม่เกิน 31 วัน (parseRange)
const USAGE_SQL = `SELECT op.icode,
 COUNT(DISTINCT CASE WHEN op.vn IS NOT NULL AND (op.an IS NULL OR op.an = '') THEN op.vn END) AS op_visits,
 COUNT(DISTINCT CASE WHEN op.an IS NOT NULL AND op.an <> '' THEN op.an END) AS ip_admits,
 SUM(op.qty) AS qty,
 SUM(op.sum_price) AS amount,
 MIN(CASE WHEN ABS(COALESCE(op.sum_price, 0) - COALESCE(ROUND(ROUND(op.qty, 0) * ROUND(op.unitprice, 2), 2), 0)) >= 1 AND ROUND(op.qty, 0) > 0 THEN ROUND(op.sum_price / ROUND(op.qty, 0), 2) ELSE ROUND(op.unitprice, 2) END) AS min_price,
 MAX(CASE WHEN ABS(COALESCE(op.sum_price, 0) - COALESCE(ROUND(ROUND(op.qty, 0) * ROUND(op.unitprice, 2), 2), 0)) >= 1 AND ROUND(op.qty, 0) > 0 THEN ROUND(op.sum_price / ROUND(op.qty, 0), 2) ELSE ROUND(op.unitprice, 2) END) AS max_price,
 DATE_FORMAT(MIN(op.vstdate), '%Y-%m-%d') AS first_date,
 DATE_FORMAT(MAX(op.vstdate), '%Y-%m-%d') AS last_date
FROM opitemrece op FORCE INDEX (ix_vstdate)
INNER JOIN income inc ON inc.income = op.income AND inc.drg_chrgitem_id IN (3, 4)
INNER JOIN drugitems d ON d.icode = op.icode
WHERE op.vstdate BETWEEN ? AND ?
  AND op.qty <> 0
  AND (op.vn IS NOT NULL OR (op.an IS NOT NULL AND op.an <> ''))
GROUP BY op.icode`;

const num = (v: unknown) => (v == null || v === "" ? null : Number(v));
const str = (v: unknown) => (v == null ? null : String(v));

// DataGrid ยิงทุกครั้งที่เปลี่ยนหน้า/เรียง/เปิดตัวกรอง จึงจำผล HOSxP ไว้ต่อ process: รายการยา 5 นาที (เหมือน lab-fdh compare) ยอดจ่ายช่วงล่าสุด 2 นาที
const HIS_TTL = 5 * 60_000;
const USAGE_TTL = 2 * 60_000;
let hisCache: { at: number; rows: Promise<HisDrug[]> } | null = null;
let usageCache: { at: number; key: string; rows: Promise<DrugUsage[]> } | null = null;

function loadHis(): Promise<HisDrug[]> {
  if (hisCache && Date.now() - hisCache.at < HIS_TTL) return hisCache.rows;
  const rows = hisQuery<Record<string, unknown>>(HIS_SQL).then((rs) =>
    rs.map((r) => ({
      icode: String(r.icode), didname: String(r.didname ?? ""), istatus: str(r.istatus), unit_price: num(r.unit_price), ipd_price: num(r.ipd_price),
      tpu_code: str(r.tpu_code), sks_product_category_id: str(r.sks_product_category_id), drugaccount: str(r.drugaccount), did: str(r.did),
    })),
  );
  hisCache = { at: Date.now(), rows };
  rows.catch(() => (hisCache = null)); // error ไม่จำ
  return rows;
}

function loadUsage(start: string, end: string): Promise<DrugUsage[]> {
  const key = `${start}|${end}`;
  if (usageCache && usageCache.key === key && Date.now() - usageCache.at < USAGE_TTL) return usageCache.rows;
  const rows = hisQuery<Record<string, unknown>>(USAGE_SQL, [start, end]).then((rs) =>
    rs.map((r) => ({
      icode: String(r.icode), op_visits: Number(r.op_visits ?? 0), ip_admits: Number(r.ip_admits ?? 0), qty: Number(r.qty ?? 0), amount: Number(r.amount ?? 0),
      min_price: num(r.min_price), max_price: num(r.max_price), first_date: String(r.first_date), last_date: String(r.last_date),
    })),
  );
  usageCache = { at: Date.now(), key, rows };
  rows.catch(() => usageCache?.rows === rows && (usageCache = null));
  return rows;
}

const ORDER = Object.keys(PROBLEMS);
const levelIdx = (r: CompareRow) => LEVELS.indexOf(r.level);
const SORT = {
  code: (r: CompareRow) => r.code, name: (r: CompareRow) => r.name, problem: (r: CompareRow) => ORDER.indexOf(r.problem), level: levelIdx,
  op_visits: (r: CompareRow) => r.op_visits ?? -1, ip_admits: (r: CompareRow) => r.ip_admits ?? -1, amount: (r: CompareRow) => r.amount ?? -1,
  cat_price: (r: CompareRow) => r.cat_price ?? -1,
} as const;
type SortKey = keyof typeof SORT;
type FilterKey = "problem" | "level";
const FILTER_GET: RowGetters<CompareRow, FilterKey> = { problem: (r) => r.problem, level: (r) => r.level };
const FACET_LABEL: Record<FilterKey, (v: string) => string> = {
  problem: (v) => PROBLEMS[v as Problem]?.label ?? v,
  level: (v) => LEVEL_LABEL[v as Level] ?? v,
};

/** GET + พารามิเตอร์ DataGrid + start/end (≤ 31 วัน): ปัญหาของ Drug Catalog สปสช. เทียบยาใน HOSxP และยาที่จ่ายในช่วง หนึ่งแถวต่อหนึ่งปัญหา (format=xlsx = ทั้งหมดตามตัวกรอง) */
export async function GET(request: Request) {
  if (!(await auth())) return Response.json({ error: "unauthorized" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const range = parseRange(params);
  if (!range.ok) return Response.json({ error: range.error }, { status: 400 });
  const grid = parseGridQuery<SortKey>(params, Object.keys(SORT) as SortKey[]);
  if (!grid.ok) return Response.json({ error: grid.error }, { status: 400 });
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const cf = parseColumnFilters<FilterKey>(params, ["problem", "level"]);
  if (!cf.ok) return Response.json({ error: cf.error }, { status: 400 });
  const { filters, facet, facetQ } = cf.query;
  const { start, end } = range.range;

  const [cat, [file]] = await Promise.all([
    insightQuery<CatRow>(
      `SELECT hosp_drug_code AS code, unit_price, date_effective, date_approved, line_no, product_cat, tmt_id, generic_name, trade_name, ised, ised_approved
       FROM drug_catalog_nhso ORDER BY hosp_drug_code, line_no`,
    ),
    insightQuery<NonNullable<CatalogFileInfo>>(
      "SELECT file_name, row_count, item_count, imported_by, imported_at FROM catalog_file WHERE kind = 'drug_nhso' ORDER BY imported_at DESC, id DESC LIMIT 1",
    ),
  ]);
  // ยังไม่นำเข้า catalog = เทียบไม่ได้ (ไม่งั้นทุกยาที่จ่ายจะขึ้นว่าไม่มีใน catalog) และไม่ต้องอ่าน HOSxP
  const [his, usage] = cat.length ? await Promise.all([loadHis(), loadUsage(start, end)]) : [[], []];
  const all = cat.length ? compareDrug(his, usage, cat, todayIso()) : [];
  const needle = q.toLowerCase();
  const searched = needle ? all.filter((r) => `${r.code} ${r.name} ${r.tmt_his ?? ""} ${r.tmt_cat ?? ""}`.toLowerCase().includes(needle)) : all;
  if (facet) return Response.json(facetRows(filterRows(searched, filters, FILTER_GET, facet), FILTER_GET[facet], facetQ, FACET_LABEL[facet]));

  const rows = filterRows(searched, filters, FILTER_GET);
  const sign = dir === "desc" ? -1 : 1;
  const cmp = (x: string | number, y: string | number) => (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "th"));
  // ค่าเริ่มต้น: ระดับ (error ก่อน) แล้วมูลค่าที่จ่ายมากก่อน
  rows.sort((a, b) =>
    (sort ? sign * cmp(SORT[sort](a), SORT[sort](b)) : levelIdx(a) - levelIdx(b) || (b.amount ?? -1) - (a.amount ?? -1)) ||
    a.code.localeCompare(b.code) || ORDER.indexOf(a.problem) - ORDER.indexOf(b.problem),
  );

  if (format === "xlsx") {
    const out = rows.map((r) => ({ ...r, problem_label: PROBLEMS[r.problem].label, level_label: LEVEL_LABEL[r.level], fix: PROBLEMS[r.problem].fix }));
    return xlsxResponse<(typeof out)[number]>(`drug-catalog-nhso-fix-${start}-${end}.xlsx`, [
      { key: "code", header: "icode", width: 10 },
      { key: "name", header: "ชื่อยา", width: 36 },
      { key: "level_label", header: "ระดับ", width: 8 },
      { key: "problem_label", header: "ปัญหา", width: 26 },
      { key: "detail", header: "รายละเอียด", width: 36 },
      { key: "fix", header: "วิธีแก้", width: 60 },
      { key: "op_visits", header: "ผู้ป่วยนอก (ครั้ง)", width: 10, type: "count" },
      { key: "ip_admits", header: "ผู้ป่วยใน (ราย)", width: 10, type: "count" },
      { key: "amount", header: "มูลค่า (บาท)", width: 14, type: "money" },
      { key: "min_price", header: "ราคา HOSxP ต่ำสุด (บาท)", width: 12, type: "money" },
      { key: "max_price", header: "ราคา HOSxP สูงสุด (บาท)", width: 12, type: "money" },
      { key: "cat_price", header: "ราคา catalog (บาท)", width: 12, type: "money" },
      { key: "tmt_his", header: "TMT HOSxP", width: 12 },
      { key: "tmt_cat", header: "TMT catalog", width: 12 },
      { key: "ised_cat", header: "ISED catalog", width: 8 },
      { key: "drugaccount", header: "บัญชียาหลัก HOSxP", width: 10 },
      { key: "date_effective", header: "วันที่มีผล", width: 12 },
    ], out);
  }

  const counts = Object.fromEntries(ORDER.map((p) => [p, 0])) as Record<Problem, number>;
  const base = filterRows(searched, filters, FILTER_GET, "problem");
  for (const r of base) counts[r.problem]++;
  const body: DrugComparePage = {
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    total: rows.length,
    summary: {
      dispensed: usage.length, catalog: new Set(cat.map((r) => r.code.trim())).size,
      affected: new Set(base.map((r) => r.code)).size, counts, file: file ?? null,
    },
  };
  return Response.json(body);
}
