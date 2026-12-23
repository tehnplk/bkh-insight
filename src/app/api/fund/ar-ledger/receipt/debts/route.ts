import type { NextRequest } from "next/server";
import { insightQuery } from "@/lib/db";
import { ALL_PAGE_SIZE, parseGridQuery, type GridPage } from "@/lib/grid-query";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { attachPatients, loadNames } from "../../../fwf-card/data";
import { badRequest, isAuthed, unauthorized } from "../../../_lib/fund";
import { STM_ONLY_HIPDATA } from "../../../ar-settle/settle";

// หนี้ที่คงเหลือ > 0 ของบัญชี $1 ที่บันทึกรับเงินเองได้ (ไม่ตัดด้วย STM และไม่ใช่บัญชีตัดเหมาจ่ายที่มี clear_code เช่น .201 ซึ่งหนี้เยอะและ query แพง) ; คงเหลือ = ทุก source เหมือน DEBT_SQL ของ POST
// ref เป็นตัวเลข = เงื่อนไขเดียวกับ POST (ไม่รวมหนี้ย่อย :CR/:LENS) ; $2 ค้นตรงตัวด้วยเลขที่ลูกหนี้/VN/AN (null = ทั้งหมด) ; $3 limit $4 offset
// $5 กองทุนที่ตัดด้วย STM เท่านั้น (STM_ONLY_HIPDATA เช่น SRT) ไม่แสดง ; hipdata_code NULL ยังแสดง
// ORDER BY ต่อท้ายจาก allowlist ใน GET
const DEBTS_SQL = `SELECT d.patient_type, d.ref, d.vn, d.an, d.ref_date::text AS ref_date, d.pttype, d.balance, d.diff_under_code IS NOT NULL AS has_under, d.diff_over_code IS NOT NULL AS has_over,
  COUNT(*) OVER () AS total
FROM (
  SELECT s.patient_type, s.ref, s.vn, s.an, s.ref_date, s.pttype, a.diff_under_code, a.diff_over_code, b.balance
  FROM ar_ledger s
  JOIN ar_account a ON a.code = s.account_code AND NOT a.settles_by_stm AND a.clear_code IS NULL
  CROSS JOIN LATERAL (SELECT SUM(x.amount) AS balance FROM ar_ledger x WHERE x.patient_type = s.patient_type AND x.ref = s.ref) b
  WHERE s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt') AND s.account_code = $1 AND s.ref ~ '^\\d{1,15}$'
    AND ($2::text IS NULL OR s.ref = $2 OR s.vn = $2 OR s.an = $2)
    AND NOT COALESCE(s.hipdata_code = ANY($5::text[]), false)
) d
WHERE d.balance > 0`;
const SORT = { ref_date: "d.ref_date", balance: "d.balance" } as const;
const ACCOUNT = /^\d{10}\.(\d{3}|\d{5})$/;

/** หนี้หนึ่งรายที่เลือกรับเงินได้ (บาท) */
export type OpenDebt = {
  patient_type: "OP" | "IP"; ref: string; vn: string | null; an: string | null; hn: string | null; patient_name: string | null;
  ref_date: string; pttype: string | null; balance: number;
  /** บัญชีมีบัญชีส่วนต่าง ได้รับต่ำกว่า/ได้รับสูงกว่า (canCloseDiff ; POST ตรวจซ้ำ) */
  has_under: boolean; has_over: boolean;
};
type SqlRow = Omit<OpenDebt, "hn" | "patient_name" | "balance"> & { balance: string; total: string };

const xlsxColumns: XlsxColumn<OpenDebt & { key: string }>[] = [
  { key: "ref_date", header: "วันรับบริการ/จำหน่าย", width: 12 },
  { key: "patient_type", header: "OP/IP", width: 6 },
  { key: "key", header: "VN/AN", width: 14 },
  { key: "ref", header: "เลขที่ลูกหนี้", width: 14 },
  { key: "hn", header: "HN", width: 10 },
  { key: "patient_name", header: "ชื่อ-สกุล", width: 28 },
  { key: "pttype", header: "สิทธิ", width: 8 },
  { key: "balance", header: "คงเหลือ (บาท)", width: 14, type: "money" },
];

/** GET ?account=<รหัส> + สัญญา DataGrid (sort ref_date|balance, q = เลขที่ลูกหนี้/VN/AN ตรงตัว) -> GridPage<OpenDebt> ; HN/ชื่อจาก HOSxP ตาม VN/AN */
export async function GET(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const params = request.nextUrl.searchParams;
  const account = params.get("account") ?? "";
  if (!ACCOUNT.test(account)) return badRequest("account ไม่ถูกต้อง");
  const grid = parseGridQuery(params, Object.keys(SORT) as (keyof typeof SORT)[]);
  if (!grid.ok) return badRequest(grid.error);
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const order = `${SORT[sort ?? "ref_date"]} ${dir === "desc" ? "DESC" : "ASC"}, d.ref ${dir === "desc" ? "DESC" : "ASC"}`;
  // shortcut: Excel ได้ไม่เกิน ALL_PAGE_SIZE แถว (เหมือน ar-collect) ถ้าบัญชีเดียวเกินบ่อยค่อยอ่านเป็นชุด
  const [limit, offset] = format === "xlsx" ? [ALL_PAGE_SIZE, 0] : [pageSize, (page - 1) * pageSize];
  const raw = await insightQuery<SqlRow>(`${DEBTS_SQL}\nORDER BY ${order}\nLIMIT $3 OFFSET $4`, [account, q || null, limit, offset, Object.keys(STM_ONLY_HIPDATA)]);
  const withHn = await attachPatients(raw.map((r) => ({
    source: r.patient_type === "OP" ? "rcpt_debt" : "ipt", ref: r.ref, vn: r.vn, an: r.an, patient_type: r.patient_type, ref_date: r.ref_date,
    pttype: r.pttype, hipdata_code: null, hospmain: null, hospmain_chwpart: null, account_code: account, balance: r.balance,
  })));
  const names = await loadNames(withHn.flatMap((d) => (d.hn ? [d.hn] : [])));
  const rows: OpenDebt[] = raw.map((r, i) => {
    const hn = withHn[i].hn;
    return {
      patient_type: r.patient_type, ref: r.ref, vn: r.vn, an: r.an, hn, patient_name: hn ? (names.get(hn) ?? null) : null,
      ref_date: r.ref_date, pttype: r.pttype, balance: Number(r.balance), has_under: r.has_under, has_over: r.has_over,
    };
  });
  if (format === "xlsx") return xlsxResponse(`ar-receipt-debts-${account}.xlsx`, xlsxColumns, rows.map((r) => ({ ...r, key: r.vn ?? r.an ?? r.ref })));
  const body: GridPage<OpenDebt> = { rows, total: Number(raw[0]?.total ?? 0) };
  return Response.json(body);
}
