import type { NextRequest } from "next/server";
import { escapeLike, hisQuery, insightQuery } from "@/lib/db";
import { facetRows, inFilterSql, parseColumnFilters, parseGridQuery, type FacetPage } from "@/lib/grid-query";
import { columnFilterWhere, loadFacet, type ColumnFilterDefs, type SqlValue } from "@/lib/column-filter-sql";
import { dxGroupSql, parseDx } from "@/lib/dx-groups";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { formatBaht } from "@/lib/number-format";
import { sexAgeText } from "@/lib/sex-age";
import {
  FULL_NAME_SQL, activePttypes, badRequest, depSql, effectiveCodes, fundOf, inList, isAuthed, fundFilterDef, loadDepartments, loadLookups, parseCodes, parseRange, unauthorized,
  type Lookups,
} from "@/app/api/fund/_lib/fund";
import { APPROVE_CODE_SQL, CLAIM_JOINS, FDH_COLS, FDH_JOIN, IS_OFC_SQL, STATUS_SQL } from "@/app/api/fund/_lib/claim";
import { REP_FILTER_LABEL, latestRepSql, loadRepFilterValues, repLabel } from "@/app/api/fund/_lib/rep";
import { loadSubfunds, subfundText } from "@/app/api/fund/_lib/subfund";
import { subfundFilterLabel, subfundFilterValues } from "@/app/api/admin/ar-funds/rules";
import type { RepCand } from "@/app/api/ipd/admissions/admissions";
import { loadSrmCache } from "@/app/api/opd/right-check/cache";
import { fromCache, srmFilterLabel, srmFilterValues, srmText } from "@/app/api/opd/right-check/srm";
import { CLAIM_LABEL, claimCounts, claimText } from "@/app/api/fdh/claim-batch/claim";
import { loadClaims, type ClaimCand } from "@/app/api/fdh/claim-batch/load";
import { closedByRange } from "@/app/api/fdh/c-check/closed";
import {
  ADMIT_LABEL, OPD_MAX_DAYS, admitStatus, buildRows, closeText, dischargeLabel, type AppClose, type RawOpRep, type RawVisit, type VisitRow, type VisitsPage,
} from "./admissions";

// key ที่ DataGrid ส่งเป็น sort -> SQL (allowlist จึงต่อเข้า ORDER BY ได้)
const SORT_SQL = {
  vn: "o.vn", hn: "o.hn", vstdate: "o.vstdate", vsttime: "o.vsttime", dep_name: "dep_name", pttype_name: "pttype_name", pdx: "vs.pdx", ovst_status: "os.export_code",
  income: "vs.income", uc_money: "vs.uc_money",
} as const;
type SortKey = keyof typeof SORT_SQL;
const SORTABLE = Object.keys(SORT_SQL) as SortKey[];
// shortcut: Excel ดึงไม่เกินนี้ (ทุกสิทธิ 31 วันราว 18,000 visit) ถ้าเกินจริงให้แบ่งดึงเป็นชุด
const XLSX_MAX = 30_000;

// เลขที่ใบเสร็จ: rcpt_print (index vn) เฉพาะ status OK (ABORT = ยกเลิก) visit จ่ายหลายใบคั่นด้วย ", "
// visit ผู้ป่วยนอก (visit ที่ admit แสดงเฉพาะรายที่ยังมีรายการค้างฝั่ง OPD ดู whereFor) PDx/มูลค่าจาก vn_stat ชื่อโรคจาก icd101 (PK)
// authen/เลขปิดสิทธิ/สถานะปิดสิทธิ ใช้หลักเดียวกับ STATUS_SQL ของ fund/_lib/claim.ts (CLAIM_JOINS: c = nhso_confirm_privilege, vp = visit_pttype)
// เลขปิดสิทธิ: OFC = Approval Code จาก EDC ตัวล่าสุด (ตัวท้ายของ ovst_seq.edc_approve_list_text) ไม่ fallback
// สูตรเดียวกับ PERMITNO ของ fdh/files/sql.ts ; สิทธิอื่น = ยืนยันกับ สปสช. แล้ว (ไม่ถูกยกเลิก) หรือ EP
// ใช้ทั้งแสดงผล สถานะ ตัวกรอง unclosed และ facet codes (prove-query ผ่านแล้ว)
const CLOSE_CODE_SQL = `IF(${IS_OFC_SQL}, ${APPROVE_CODE_SQL},
         COALESCE(IF(c.nhso_status = 'Y' AND c.nhso_cancel_datetime IS NULL, NULLIF(c.nhso_authen_code, ''), NULL),
                  IF(vp.auth_code LIKE 'EP%', vp.auth_code, NULL)))`;
const AUTH_CODE_SQL = `COALESCE(IF(vp.auth_code LIKE 'PP%', vp.auth_code, NULL), (SELECT s2.claim_code FROM nhso_smartcard_agent s2
         WHERE s2.vn = o.vn AND s2.claim_code LIKE 'PP%' ORDER BY s2.nhso_smartcard_agent_id DESC LIMIT 1))`;
// ปิดสิทธิแล้ว = HOSxP มีเลขปิดสิทธิ หรือปิดผ่านระบบนี้ (n = จำนวน VN จาก closedByRange ส่งเป็น ? ก่อนค่าอื่นของ expr)
const CLOSED_ANY_SQL = (n: number) => (n ? `(${CLOSE_CODE_SQL} IS NOT NULL OR ${inList("o.vn", n)})` : `${CLOSE_CODE_SQL} IS NOT NULL`);
const CODES_SQL = (n: number) => `CONCAT(IF(${AUTH_CODE_SQL} IS NULL, 'N', 'Y'), IF(${CLOSED_ANY_SQL(n)}, 'Y', 'N'))`;
// ปิดสิทธิผ่านระบบนี้ (insight) ของ VN ในหน้า: unique (vn, zone) WHERE ok จึงหนึ่งแถวต่อ VN (prove-query ผ่าน)
const APP_CLOSE_SQL = "SELECT vn, authen_code, response_at FROM nhso_save_endpoint_log WHERE ok AND zone = 'prod' AND vn = ANY($1::text[])";
const CLAIM_STATUS_SQL = `IF(${IS_OFC_SQL},
         CASE WHEN ${APPROVE_CODE_SQL} IS NOT NULL THEN 'closed' WHEN ${AUTH_CODE_SQL} IS NOT NULL THEN 'authen_only' ELSE 'none' END,
         ${STATUS_SQL})`;
const RCPT_SQL = `(SELECT GROUP_CONCAT(r.rcpno ORDER BY r.finance_number SEPARATOR ', ') FROM rcpt_print r
         WHERE r.vn = o.vn AND r.status = 'OK')`;
// visit ที่ admit (ovst.an = ipt.an) HOSxP ย้ายเฉพาะรายการลูกหนี้ไป AN (vn เป็น NULL) ; ค้างฝั่งผู้ป่วยนอก = รายการที่ยังมี vn = visit
// และ paidst 00 ค้างชำระ / 02 ลูกหนี้สิทธิ (01/03 ผู้ป่วยจ่ายแล้ว, 04 ส่วนลด ไม่นับ) ; ix_vn type=ref ตรวจเฉพาะ visit ที่มี an
const LEFT_ITEMS = "FROM opitemrece r FORCE INDEX (ix_vn) WHERE r.vn = o.vn AND r.paidst IN ('00','02')";
const LEFT_EXISTS = `EXISTS (SELECT 1 ${LEFT_ITEMS})`;
const NOT_ADMIT = "(o.an IS NULL OR o.an = '')";
const ADMIT_SQL = `CASE WHEN ${NOT_ADMIT} THEN 'none' WHEN ${LEFT_EXISTS} THEN 'left' ELSE 'clear' END`;
// null = ไม่มีรายการค้าง (SUM ของ 0 แถวเป็น NULL อยู่แล้ว แต่กัน sum_price เป็น NULL ทุกแถว)
const OPD_LEFT_SQL = `IF(o.an <> '', (SELECT IF(COUNT(*) = 0, NULL, IFNULL(SUM(r.sum_price), 0)) ${LEFT_ITEMS}), NULL)`;
const FROM = `FROM ovst o
LEFT JOIN patient p ON p.hn = o.hn
LEFT JOIN vn_stat vs ON vs.vn = o.vn
LEFT JOIN icd101 cd ON cd.code = vs.pdx
LEFT JOIN ovstost os ON os.ovstost = o.ovstost
LEFT JOIN pttype t ON t.pttype = o.pttype
LEFT JOIN kskdepartment k ON k.depcode = o.main_dep
LEFT JOIN ovst_seq sq ON sq.vn = o.vn
${CLAIM_JOINS}`;
const SELECT = `SELECT o.vn, o.hn, ${FULL_NAME_SQL} AS patient_name, o.vstdate, o.vsttime,
       ${depSql("o")} AS dep_code, k.department AS dep_name,
       o.pttype, t.name AS pttype_name, vp.hospmain, vp.hospsub, vs.pdx, cd.name AS pdx_name, os.name AS ovst_status, os.export_code AS ovst_export, vs.income, vs.uc_money,
       ${AUTH_CODE_SQL} AS auth_code,
       ${CLOSE_CODE_SQL} AS close_code,
       ${CLAIM_STATUS_SQL} AS claim_status,
       ${RCPT_SQL} AS rcpt_no,
       NULLIF(o.an, '') AS an, ${OPD_LEFT_SQL} AS opd_left, ${FDH_COLS},
       vs.sex, vs.age_y, vs.age_m, vs.age_d
${FROM}
${FDH_JOIN}`;

// ตัวกรองหัวคอลัมน์: key = id คอลัมน์ของหน้า -> SQL ของค่า (allowlist) และชื่อที่แสดง
// fund/ovst_status เป็นค่าที่คำนวณในโค้ด (pttype -> กองทุน, ovstost -> สถานะการจำหน่าย) จึงกรองผ่านรหัสต้นทาง
const CODES_LABEL: Record<string, string> = {
  YY: "มี Authen และเลขปิดสิทธิ",
  YN: "มี Authen ไม่พบเลขปิดสิทธิ",
  NY: "ไม่พบ Authen มีเลขปิดสิทธิ",
  NN: "ไม่พบ Authen และเลขปิดสิทธิ",
};
/** ตัวกรองหัวคอลัมน์ (allowlist): ค่าที่คำนวณในโค้ดต้องใช้ lookup จึงสร้างต่อ request */
function filterDefs(lk: Lookups, statusOf: Map<string, string>, appVns: string[]): ColumnFilterDefs {
  return {
    vn: { expr: "o.vn" },
    hn: { expr: "o.hn" },
    patient_name: { expr: FULL_NAME_SQL },
    fund: fundFilterDef(lk, "o.pttype"),
    pttype_name: { expr: "o.pttype", label: "t.name" },
    hospmain: { expr: "vp.hospmain" },
    // เลขปิดสิทธิรวมรายที่ปิดผ่านระบบนี้ (appVns) ; facet ของ codes ทำใน GET (expr มี ? จึงใช้ loadFacet ไม่ได้)
    codes: {
      expr: CODES_SQL(appVns.length),
      value: (raw) => raw ?? "",
      labelOf: (v) => CODES_LABEL[v] ?? v,
      where: (values, ph, start) => {
        // CONCAT ของ Y/N ไม่มีทางว่าง ; ส่ง "" ให้ inFilterSql จะใช้ expr ซ้ำ ? ของ appVns จึงไม่ตรงกับ params
        const real = values.filter((v) => v !== "");
        if (!real.length) return { sql: "1 = 0", params: [] };
        const f = inFilterSql(CODES_SQL(appVns.length), real, ph, start + appVns.length);
        return { sql: f.sql, params: [...appVns, ...f.params] };
      },
    },
    vstdate: { expr: "DATE_FORMAT(o.vstdate, '%Y-%m-%d')" },
    vsttime: { expr: "TIME_FORMAT(o.vsttime, '%H:%i')" },
    dep_name: { expr: depSql("o"), label: "k.department" },
    pdx: { expr: "vs.pdx", label: "cd.name" },
    // สถานะการจำหน่ายคำนวณจาก ovstost (export_code + ชื่อ) จึงกรองผ่านรหัส ovstost
    ovst_status: {
      expr: "o.ovstost",
      value: (raw) => (raw && statusOf.get(raw)) || "",
      where: (values, ph, start) => {
        const set = new Set(values);
        const codes = [...statusOf].filter(([, label]) => label && set.has(label)).map(([code]) => code);
        const ors = codes.length ? [`o.ovstost IN (${codes.map((_, i) => ph(start + i)).join(", ")})`] : [];
        if (set.has("")) ors.push("o.ovstost IS NULL OR os.ovstost IS NULL");
        return { sql: ors.length ? `(${ors.join(" OR ")})` : "1 = 0", params: codes };
      },
    },
    rcpt_no: { expr: RCPT_SQL, display: (v) => v.replaceAll(":", "/") },
    admit: { expr: ADMIT_SQL, labels: ADMIT_LABEL },
  };
}
// rep (สถานะ REP), rep_no (เลขที่ REP ล่าสุด), srm_status (ผลตรวจสิทธิ srm_right_check) และ claim (สถานะเคลม) ใช้ข้อมูล insight ส่วน subfund (กองทุนย่อย) คำนวณในโค้ด
// จึงไม่อยู่ใน filterDefs: route จัดค่าในโค้ดแล้วกรองด้วย VN ที่ตรง
const KEY_FILTERS = ["rep", "rep_no", "subfund", "srm_status", "claim"] as const;
const FILTERABLE = ["vn", "hn", "patient_name", "fund", "hospmain", "pttype_name", "codes", "vstdate", "vsttime", "dep_name", "pdx", "ovst_status", "rcpt_no", "admit", ...KEY_FILTERS] as const;
type FilterKey = (typeof FILTERABLE)[number];

// REP ล่าสุดต่อ VN (seq_no = ovst.vn) ตรวจกับฐานจริงแล้ว: ใช้ rep_row_seq_no_idx, 30,000 VN ราว 0.3 วินาที
const REP_SQL = latestRepSql("seq_no", "vn", "OP");

type XlsxRow = VisitRow & Record<"admit_label" | "rep_no" | "rep_label" | "claim_label" | "subfund_label" | "srm_right" | "srm_hcode" | "srm_status", string>;
const XLSX_COLUMNS: XlsxColumn<XlsxRow>[] = [
  { key: "vn", header: "VN", width: 14 },
  { key: "admit_label", header: "สถานะ Admit", width: 30 },
  { key: "hn", header: "HN", width: 10 },
  { key: "patient_name", header: "ชื่อ-สกุล", width: 28 },
  { key: "sex_age", header: "เพศ/อายุ", width: 18 },
  { key: "fund", header: "กองทุน", width: 8 },
  { key: "hospmain", header: "HCODE(HIS)", width: 10 },
  { key: "srm_right", header: "สิทธิ(SRM)", width: 28 },
  { key: "srm_hcode", header: "HCODE(SRM)", width: 12 },
  { key: "srm_status", header: "ผลตรวจสิทธิ", width: 14 },
  { key: "pttype_name", header: "สิทธิ(HIS)", width: 28 },
  { key: "auth_code", header: "Authen", width: 16 },
  { key: "close_code", header: "ปิดสิทธิ/Approval Code", width: 24 },
  { key: "vstdate", header: "วันที่มา", width: 12 },
  { key: "vsttime", header: "เวลา", width: 8 },
  { key: "dep_name", header: "แผนก", width: 22 },
  { key: "pdx", header: "PDx", width: 8 },
  { key: "pdx_name", header: "ชื่อโรคหลัก", width: 36 },
  { key: "ovst_status", header: "สถานะผู้ป่วย", width: 18 },
  { key: "rcpt_no", header: "เลขที่ใบเสร็จ", width: 16 },
  { key: "claim_label", header: "สถานะเคลม", width: 30 },
  { key: "rep_no", header: "เลขที่ REP", width: 14 },
  { key: "rep_label", header: "สถานะ REP", width: 24 },
  { key: "subfund_label", header: "กองทุนย่อย", width: 36 },
  { key: "income", header: "มูลค่า (บาท)", width: 14, type: "money" },
  { key: "uc_money", header: "ลูกหนี้สิทธิ (บาท)", width: 14, type: "money" },
];

/** Excel: คอลัมน์ "สถานะ Admit" (ในหน้าเป็นป้ายใต้ VN) ไม่ admit = ว่าง */
type ClaimRaw = Pick<RawVisit, "pttype" | "vstdate" | "uc_money" | "claim_status" | "fdh_resv" | "fdh_resv_at" | "fdh_msg" | "fdh_msg_at">;
/** ผู้สมัครของสถานะเคลม: OP ปิดสิทธิแล้ว = claim_status closed (OFC = มี Approval Code) */
const claimCand = (k: string, r: ClaimRaw, fund: string): ClaimCand => ({
  k, fund, date: r.vstdate, amount: Number(r.uc_money ?? 0), closed: r.claim_status === "closed",
  fdh: { resv: r.fdh_resv, resv_at: r.fdh_resv_at, msg: r.fdh_msg, msg_at: r.fdh_msg_at },
});

function admitText(r: VisitRow): string {
  const s = admitStatus(r);
  if (s === "none") return "";
  return s === "left" ? `Admit AN ${r.an} · ค้าง OPD ${formatBaht(r.opd_left ?? 0)}` : `Admit AN ${r.an}`;
}

/**
 * GET ?start&end[&pttypes=89,77][&deps=053][&dx=malnutrition,injury_no_ext[&dxpos=pdx|sdx]][&unclosed=1][&cf={...}] + พารามิเตอร์ DataGrid: visit ผู้ป่วยนอกในช่วงวันรับบริการ
 * &facet=<คอลัมน์>[&facetQ=] -> ค่าที่ไม่ซ้ำของคอลัมน์ (ตัวกรองหัวคอลัมน์)
 */
export async function GET(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const params = request.nextUrl.searchParams;
  const range = parseRange(params, OPD_MAX_DAYS);
  if (!range.ok) return badRequest(range.error);
  const { start, end } = range.range;
  const rawPttypes = parseCodes(params.get("pttypes"));
  if (rawPttypes === "invalid") return badRequest("pttypes ไม่ถูกต้อง");
  const rawDeps = parseCodes(params.get("deps"));
  if (rawDeps === "invalid") return badRequest("deps ไม่ถูกต้อง");
  const dxSel = parseDx(params.get("dx"), params.get("dxpos"));
  if (dxSel === "invalid") return badRequest("dx หรือ dxpos ไม่ถูกต้อง");
  // มีรหัสในกลุ่มที่เลือก (OR ข้ามกลุ่ม) ตามตำแหน่งรหัส แบบเดียวกับ /api/ipd/admissions (prove-query ผ่าน: ovstdiag ix_vn_icd_unique)
  const dx = dxSel && dxGroupSql({ icd10: "dg.icd10", vn: "dg.vn", diagtype: "dg.diagtype" }, dxSel.keys, dxSel.pos);
  // unclosed=1: เฉพาะ visit ที่ยังไม่มีเลขปิดสิทธิ (ช่อง "ไม่พบเลขปิดสิทธิ")
  const unclosed = params.get("unclosed") === "1";
  const grid = parseGridQuery<SortKey>(params, SORTABLE);
  if (!grid.ok) return badRequest(grid.error);
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const cf = parseColumnFilters<FilterKey>(params, FILTERABLE);
  if (!cf.ok) return badRequest(cf.error);
  const { filters, facet, facetQ } = cf.query;
  const xlsx = format === "xlsx";

  try {
    const needStatus = !!filters.ovst_status || facet === "ovst_status";
    // VN ที่ปิดสิทธิผ่านระบบนี้ในช่วง (ปิดได้เฉพาะวันรับบริการ) ใช้กับตัวกรอง unclosed และ codes เท่านั้น
    const needAppClosed = unclosed || !!filters.codes || facet === "codes";
    const [lk, deps, ovstost, appVns] = await Promise.all([
      loadLookups(),
      rawDeps ? loadDepartments() : null,
      needStatus ? hisQuery<{ code: string; name: string | null; export_code: string | null }>("SELECT ovstost AS code, name, export_code FROM ovstost") : [],
      needAppClosed ? closedByRange(start, end) : [],
    ]);
    // เลือกครบทุกค่าที่เปิดใช้ = ไม่กรอง (ชุดเดียวกับตัวเลือกของหน้า)
    const pttypes = effectiveCodes(rawPttypes, activePttypes(lk));
    const depCodes = deps && effectiveCodes(rawDeps, deps.filter((d) => d.active).map((d) => d.code));
    const defs = filterDefs(lk, new Map(ovstost.map((s) => [s.code, dischargeLabel(s.export_code, s.name) ?? ""])), appVns);
    const toFund = (pttype: string | null) => fundOf(lk, pttype);
    /** VN ที่สถานะ REP / กองทุนย่อย / ผลตรวจสิทธิ ตรงตัวกรองหัวคอลัมน์ rep / subfund / srm_status (null = ไม่กรอง) */
    let repVns: string[] | null = null;
    let repNoVns: string[] | null = null;
    let subVns: string[] | null = null;
    let srmVns: string[] | null = null;
    let claimVns: string[] | null = null;
    /** ค่าตัวกรอง claim ของทุก visit ที่ผ่านตัวกรองอื่น (มีเมื่อใช้ตัวกรอง claim) ใช้นับปุ่มในแถบสรุปด้วย */
    const claimVals: { vals: { k: string; v: string }[] | null } = { vals: null };

    /** WHERE ตามตัวกรองทั้งหมด ยกเว้นตัวกรองหัวคอลัมน์ของ except (ใช้ตอนหาค่า facet ของคอลัมน์นั้น) */
    const whereFor = (except: FilterKey | null) => {
      // visit ที่ admit: แสดงเฉพาะรายที่ยังมีรายการค้างฝั่งผู้ป่วยนอก (ไม่มีค้าง = ไม่มีอะไรเบิกฝั่ง OP เดือนละราว 630 visit)
      // เว้นแต่กรอง cf admit = clear (ปุ่ม "Admit ไม่มีค้าง" ในแถบสรุป) หรือกำลังหาค่า facet ของ admit (ให้เห็นจำนวนครบทุกค่า)
      const showClear = except === "admit" || !!filters.admit?.includes("clear");
      const parts = ["o.vstdate BETWEEN ? AND ?", ...(showClear ? [] : [`(${NOT_ADMIT} OR ${LEFT_EXISTS})`])];
      const args: SqlValue[] = [start, end];
      if (pttypes) {
        parts.push(inList("o.pttype", pttypes.length));
        args.push(...pttypes);
      }
      if (depCodes) {
        parts.push(inList(depSql("o"), depCodes.length));
        args.push(...depCodes);
      }
      if (dx) {
        parts.push(`EXISTS (SELECT 1 FROM ovstdiag dg WHERE dg.vn = o.vn AND ${dx.sql})`);
        args.push(...dx.params);
      }
      if (q) {
        const like = `%${escapeLike(q)}%`;
        parts.push(`(o.vn LIKE ? OR o.hn LIKE ? OR ${FULL_NAME_SQL} LIKE ?)`);
        args.push(like, like, like);
      }
      if (unclosed) {
        parts.push(`NOT ${CLOSED_ANY_SQL(appVns.length)}`);
        args.push(...appVns);
      }
      for (const [key, vns] of [["rep", repVns], ["rep_no", repNoVns], ["subfund", subVns], ["srm_status", srmVns], ["claim", claimVns]] as const)
        if (vns && except !== key) {
          parts.push(vns.length ? inList("o.vn", vns.length) : "1 = 0");
          args.push(...vns);
        }
      const cfw = columnFilterWhere(defs, { ...filters, rep: undefined, rep_no: undefined, subfund: undefined, srm_status: undefined, claim: undefined }, except);
      return { sql: `WHERE ${[...parts, ...cfw.parts].join("\n  AND ")}`, params: [...args, ...cfw.params] };
    };

    // ตัวกรอง/facet ของ REP กองทุนย่อย และผลตรวจสิทธิ: ไม่ใช้ = ไม่มี query เพิ่ม ; ใช้ = จัดค่าของทุก visit ที่ผ่านตัวกรองอื่น (31 วันราว 18,000 VN)
    // VN ที่ตรงส่งเป็น IN ของ his (MariaDB แปลง IN ยาวเป็นตารางค่าแล้ว eq_ref ด้วย ix_vn_unique ตรวจแล้ว)
    // กองทุนย่อยเกิน 1,000 VN อ่าน opitemrece ตามช่วงวัน (ix_vstdate) ครั้งเดียว ~0.5 วินาที/31 วัน
    // ผลตรวจสิทธิ: cache ไม่เกิน 24 ชม. ต่อ HN (PK hn) เทียบกับสิทธิของแต่ละ visit ด้วย compareSrm สูตรเดียวกับคอลัมน์
    // ตัวที่เป็น facet ทำทีหลังสุด จึงได้ค่าตามตัวกรองตัวอื่นด้วย
    /** REP ล่าสุดของทุก visit ที่ผ่านตัวกรองอื่นยกเว้น key */
    const repVals = async (key: "rep" | "rep_no") => {
      const w = whereFor(key);
      return loadRepFilterValues(await hisQuery<RepCand>(`SELECT o.vn AS k, o.pttype ${FROM}\n${w.sql}`, w.params), REP_SQL, "vn", toFund);
    };
    const keyFilters = {
      rep: async () => {
        const vals = await repVals("rep");
        if (facet === "rep") return facetRows(vals, (r) => r.v, facetQ, (v) => REP_FILTER_LABEL[v] ?? v);
        const sel = new Set(filters.rep);
        repVns = vals.filter((r) => sel.has(r.v)).map((r) => r.k);
      },
      rep_no: async () => {
        const vals = await repVals("rep_no");
        if (facet === "rep_no") return facetRows(vals, (r) => r.no, facetQ);
        const sel = new Set(filters.rep_no);
        repNoVns = vals.filter((r) => sel.has(r.no)).map((r) => r.k);
      },
      subfund: async () => {
        const w = whereFor("subfund");
        const keys = (await hisQuery<{ k: string }>(`SELECT o.vn AS k ${FROM}\n${w.sql}`, w.params)).map((r) => r.k);
        const vals = subfundFilterValues(keys, await loadSubfunds("OP", keys, lk, { range: { start, end } }));
        if (facet === "subfund") return facetRows(vals, (r) => r.v, facetQ, subfundFilterLabel);
        const sel = new Set(filters.subfund);
        subVns = [...new Set(vals.filter((r) => sel.has(r.v)).map((r) => r.k))];
      },
      srm_status: async () => {
        const w = whereFor("srm_status");
        const cands = await hisQuery<{ vn: string; hn: string; pttype: string | null; hospmain: string | null }>(
          `SELECT o.vn, o.hn, o.pttype, vp.hospmain ${FROM}\n${w.sql}`, w.params);
        const cache = await loadSrmCache(cands.map((c) => c.hn));
        const vals = srmFilterValues(cands.map((c) => ({ ...c, fund: toFund(c.pttype) })), cache);
        if (facet === "srm_status") return facetRows(vals, (r) => r.v, facetQ, srmFilterLabel);
        const sel = new Set(filters.srm_status);
        srmVns = vals.filter((r) => sel.has(r.v)).map((r) => r.k);
      },
      // สถานะเคลม: 31 วันราว 18,000 VN (his ~1.3 วินาที + insight ~0.6 วินาที) จึงคำนวณเฉพาะเมื่อใช้ตัวกรองนี้
      claim: async () => {
        const w = whereFor("claim");
        const cands = await hisQuery<ClaimRaw & { k: string }>(
          `SELECT o.vn AS k, o.pttype, o.vstdate, vs.uc_money, ${CLAIM_STATUS_SQL} AS claim_status, ${FDH_COLS} ${FROM}\n${FDH_JOIN}\n${w.sql}`, w.params);
        const claims = await loadClaims("OP", cands.map((c) => claimCand(c.k, c, toFund(c.pttype))), REP_SQL, "vn");
        const vals = cands.map((c) => ({ k: c.k, v: claims.get(c.k)?.status ?? "" }));
        if (facet === "claim") return facetRows(vals, (r) => r.v, facetQ, (v) => CLAIM_LABEL[v as keyof typeof CLAIM_LABEL] ?? v);
        claimVals.vals = vals;
        const sel = new Set(filters.claim);
        claimVns = vals.filter((r) => sel.has(r.v)).map((r) => r.k);
      },
    };
    for (const key of [...KEY_FILTERS.filter((k) => k !== facet), ...KEY_FILTERS.filter((k) => k === facet)])
      if (filters[key] || facet === key) {
        const page = await keyFilters[key]();
        if (page) return Response.json(page);
      }
    if (facet === "codes") {
      // ? ของ expr (appVns) มาก่อน WHERE ; GROUP BY 1 จึงไม่ต้องส่ง appVns ซ้ำ
      const w = whereFor("codes");
      const counts = await hisQuery<{ v: string; n: number }>(
        `SELECT ${CODES_SQL(appVns.length)} AS v, COUNT(*) AS n ${FROM}\n${w.sql}\nGROUP BY 1`, [...appVns, ...w.params]);
      const needle = facetQ.toLowerCase();
      const values = counts
        .map((r) => ({ value: r.v, label: CODES_LABEL[r.v] ?? r.v, count: Number(r.n) }))
        .filter((v) => !needle || `${v.value} ${v.label}`.toLowerCase().includes(needle))
        .sort((x, y) => y.count - x.count);
      return Response.json({ values, truncated: false } satisfies FacetPage);
    }
    if (facet) return Response.json(await loadFacet(hisQuery, defs, facet, facetQ, FROM, whereFor(facet)));

    const { sql: where, params: args } = whereFor(null);
    const order = `${SORT_SQL[sort ?? "vstdate"]} ${(sort ? dir : "desc") === "desc" ? "DESC" : "ASC"}, o.vn`;
    const [limit, offset] = xlsx ? [XLSX_MAX, 0] : [pageSize, (page - 1) * pageSize];
    const [raws, count] = await Promise.all([
      hisQuery<RawVisit>(`${SELECT}\n${where}\nORDER BY ${order}\nLIMIT ? OFFSET ?`, [...args, limit, offset]),
      xlsx ? null : hisQuery<{ total: number }>(`SELECT COUNT(*) AS total ${FROM}\n${where}`, args),
    ]);
    // ดู REP ทุก VN ไม่กรองกองทุน ; อ่าน insight ไม่ได้ = ไม่มีสถานะ REP แต่รายการยังแสดง
    const vns = raws.map((r) => r.vn).filter(Boolean);
    let reps: RawOpRep[] | undefined = [];
    let repError = false;
    if (vns.length) {
      try {
        reps = await insightQuery<RawOpRep>(REP_SQL, [vns]);
      } catch (e) {
        console.error("opd/admissions rep", e);
        reps = undefined;
        repError = true;
      }
    }
    // ปิดสิทธิผ่านระบบนี้: อ่านไม่ได้ = แสดงเฉพาะเลขของ HOSxP พร้อมคำเตือนในแถบสรุป
    const appClose = vns.length
      ? await insightQuery<AppClose & { vn: string }>(APP_CLOSE_SQL, [vns])
          .then((rs) => new Map(rs.map(({ vn, ...r }) => [vn, r])))
          .catch((e) => {
            console.error("opd/admissions app close", e);
            return undefined;
          })
      : new Map<string, AppClose>();
    // กองทุนย่อย: อ่านไม่ได้ = คอลัมน์ว่าง แต่รายการยังแสดง
    const subfunds = await loadSubfunds("OP", vns, lk, { range: { start, end }, names: !xlsx }).catch((e) => {
      console.error("opd/admissions subfund", e);
      return undefined;
    });
    // ผลตรวจสิทธิ สปสช. ที่บันทึกไว้ไม่เกิน 24 ชั่วโมง: อ่านไม่ได้ = คอลัมน์ว่าง แต่รายการยังแสดง
    const rights = await loadSrmCache(raws.map((r) => r.hn)).catch((e) => {
      console.error("opd/admissions srm", e instanceof Error ? e.message : e);
      return undefined;
    });
    const built = buildRows(raws, reps, toFund, appClose);
    // สถานะเคลม: ใช้ REP ที่โหลดแล้ว ; อ่าน insight ไม่ได้ = คอลัมน์ว่าง แต่รายการยังแสดง
    const claims = await loadClaims(
      "OP", raws.map((r, i) => claimCand(r.vn, r, built[i].fund)), REP_SQL, "vn",
      // REP โหลดไม่ได้ = ให้ loadClaims อ่านเอง (ไม่งั้นรายที่มี REP จะขึ้นยังไม่ส่ง)
      reps && new Map(built.flatMap((r) => (r.rep ? [[r.vn, r.rep] as const] : []))),
    ).catch((e) => {
      console.error("opd/admissions claim", e);
      return undefined;
    });
    const rows = built.map((r, i) => {
      const c = rights?.get(r.hn);
      const his = { vn: r.vn, hn: r.hn, name: r.patient_name, fund: r.fund, pttype_name: r.pttype_name, hospmain: r.hospmain, hospsub: r.hospsub };
      const claim = claims?.get(r.vn);
      return {
        ...r, sex_age: sexAgeText(raws[i].sex, raws[i].age_y, raws[i].age_m, raws[i].age_d),
        subfunds: subfunds && (subfunds.get(r.vn) ?? []), ...(c && { right: fromCache(his, c) }), ...(claim && { claim }),
      };
    });
    if (xlsx) {
      const out: XlsxRow[] = rows.map((r) => ({
        ...r,
        close_code: closeText(r),
        admit_label: admitText(r),
        rep_no: r.rep?.rep_no ?? "",
        rep_label: repLabel(r.rep),
        claim_label: claimText(r.claim),
        subfund_label: subfundText(r.subfunds),
        ...srmText(r.right),
      }));
      return xlsxResponse(`opd-admissions-${start}_${end}.xlsx`, XLSX_COLUMNS, out);
    }
    const body: VisitsPage = {
      rows, total: Number(count?.[0]?.total ?? 0), rep_error: repError, subfund_error: !subfunds, claim_error: !claims, app_close_error: !appClose,
      ...(claimVals.vals && { claim_counts: claimCounts(claimVals.vals) }),
    };
    return Response.json(body);
  } catch (e) {
    console.error("opd/admissions", e);
    return Response.json({ error: `อ่านข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
}
