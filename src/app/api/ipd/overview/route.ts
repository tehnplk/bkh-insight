import type { NextRequest } from "next/server";
import { cacheLife } from "next/cache";
import { hisQuery } from "@/lib/db";
import { THAI_MONTHS_SHORT, formatThaiDate, todayIso } from "@/lib/thai-date";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { badRequest, fundSql, int, isAuthed, loadLookups, parseRange, unauthorized } from "@/app/api/fund/_lib/fund";
import { fiscalYearOf, fiscalYearRange, parseFiscalYear } from "@/app/api/fund/uc-dashboard/dashboard";
import { HOSPITAL_SQL } from "@/app/api/fdh/chi/sql";
import { RANGE_MAX_DAYS, adjrwMatrix, fiscalMonths, parseList, rangeMonths, sameDayLastYear, type OverviewResponse, type OverviewRow } from "./overview";

// ipt (InnoDB) ตามวันจำหน่าย ไม่แตะ opitemrece ; ทั้งปีงบไม่ถึง 1 วินาที
// Home ward ตรวจจากชื่อแบบเดียวกับ isHomeCare ของ /api/home/overview
// เสียชีวิตของ Semi ICU/High flow = dchstts 09 หรือ dchtype 08/09 (มี High flow 1 ราย dchstts 08 + dchtype 09 จึงอาจเกิน `deaths` ของหน้า 1) ; ส่งต่อ = dchtype 04 ; กลับบ้าน = dchtype 01 ; อื่นๆ = ที่เหลือ คิดในแอป
// Semi ICU = ห้อง 002 "SEMI ICU หญิง" (ward 02) / 003 "SEMI ICU ชาย" (ward 01) เตียง SEMIF*/SEMIM* (เพิ่มห้อง Semi ใหม่ต้องแก้ SQL นี้) ; ICD-9 9390 ชื่อ "CPAP" ใน HOSxP แต่โรงพยาบาลใช้ลง High flow
const SQL = `SELECT DATE_FORMAT(i.dchdate, '%Y-%m') AS month, i.ward AS ward, COALESCE(w.name, i.ward) AS ward_name,
  ${fundSql("t")} AS fund,
  (w.name REGEXP 'home[[:space:]]*ward') AS is_home_ward,
  COUNT(*) AS n, SUM(i.adjrw) AS adjrw_sum, SUM(i.adjrw > 0) AS adjrw_n,
  SUM(DATEDIFF(i.dchdate, i.regdate)) AS los_sum, SUM(i.dchstts = '09') AS deaths,
  SUM(i.semi) AS semi_n, SUM(i.semi AND i.hf) AS hf_semi_n, SUM(NOT i.semi AND i.hf) AS hf_other_n,
  SUM(i.semi AND i.dead) AS semi_dead, SUM(i.semi AND NOT i.dead AND i.dchtype = '04') AS semi_refer, SUM(i.semi AND NOT i.dead AND i.dchtype = '01') AS semi_home,
  SUM(i.hf AND i.dead) AS hf_dead, SUM(i.hf AND NOT i.dead AND i.dchtype = '04') AS hf_refer, SUM(i.hf AND NOT i.dead AND i.dchtype = '01') AS hf_home
FROM (
  SELECT p.dchdate, p.regdate, p.ward, p.pttype, p.adjrw, p.dchstts, p.dchtype,
    COALESCE(p.dchstts = '09' OR p.dchtype IN ('08','09'), 0) AS dead,
    EXISTS (SELECT 1 FROM iptbedmove m WHERE m.an = p.an AND (m.nroomno IN ('002','003') OR m.obedno LIKE 'SEMI%')) AS semi,
    EXISTS (SELECT 1 FROM iptoprt o WHERE o.an = p.an AND o.icd9 = '9390') AS hf
  FROM ipt p WHERE p.dchdate BETWEEN ? AND ?
) i
LEFT JOIN ward w ON w.ward = i.ward
LEFT JOIN pttype t ON t.pttype = i.pttype
GROUP BY DATE_FORMAT(i.dchdate, '%Y-%m'), i.ward, w.name, ${fundSql("t")}, (w.name REGEXP 'home[[:space:]]*ward')`;

type Raw = Record<"month" | "ward" | "ward_name" | "fund", string | null> & Record<"is_home_ward" | "n" | "adjrw_sum" | "adjrw_n" | "los_sum" | "deaths" | "semi_n" | "hf_semi_n" | "hf_other_n" | "semi_dead" | "semi_refer" | "semi_home" | "hf_dead" | "hf_refer" | "hf_home", number | string | null>;
type Life = "minutes" | "hours" | "weeks";

// ปีงบปัจจุบันยังจำหน่ายเพิ่มและจัดกลุ่ม DRG ย้อนหลัง (minutes) ปีงบก่อนยังจัดกลุ่มเดือนท้ายได้ (hours) ก่อนนั้นแทบไม่เปลี่ยน (weeks)
// end ของปีงบปัจจุบัน = วันนี้ จึงขึ้น entry ใหม่ทุกวัน
async function loadRange(start: string, end: string, life: Life): Promise<{ rows: OverviewRow[]; fetched_at: string }> {
  "use cache";
  if (life === "minutes") cacheLife("minutes");
  else if (life === "hours") cacheLife("hours");
  else cacheLife("weeks");
  const raws = await hisQuery<Raw>(SQL, [start, end]);
  return {
    rows: raws.map((r) => ({
      month: String(r.month),
      ward: r.ward || "",
      ward_name: r.ward_name || r.ward || "ไม่ระบุ",
      fund: String(r.fund),
      home: Number(r.is_home_ward) === 1,
      n: int(r.n),
      adjrw_sum: Math.round(Number(r.adjrw_sum ?? 0) * 10_000) / 10_000,
      adjrw_n: int(r.adjrw_n),
      los_sum: int(r.los_sum),
      deaths: int(r.deaths),
      semi_n: int(r.semi_n),
      hf_semi_n: int(r.hf_semi_n),
      hf_other_n: int(r.hf_other_n),
      semi_dead: int(r.semi_dead),
      semi_refer: int(r.semi_refer),
      semi_home: int(r.semi_home),
      hf_dead: int(r.hf_dead),
      hf_refer: int(r.hf_refer),
      hf_home: int(r.hf_home),
    })),
    fetched_at: new Date().toISOString(),
  };
}

/** รหัสกองทุน/ward คั่นด้วยจุลภาค (กรองในหน่วยความจำ ไม่เข้า SQL) */
const LIST_RE = /^[\w,-]{0,500}$/;

/** GET ?fy=<พ.ศ.> หรือ ?start=&end=<ISO>[&format=xlsx&funds=&wards=] -> แถวรวมของปีงบ/ช่วง และปีก่อน (หน้ากรองกองทุน/ward เองจากก้อนนี้) */
export async function GET(request: NextRequest) {
  // auth อ่าน cookie จึงเช็คนอกฟังก์ชันที่ cache
  if (!(await isAuthed())) return unauthorized();
  const sp = request.nextUrl.searchParams;
  const today = todayIso();
  const currentFy = fiscalYearOf(today);
  const funds = sp.get("funds") ?? "";
  const wards = sp.get("wards") ?? "";
  if (!LIST_RE.test(funds) || !LIST_RE.test(wards)) return badRequest("funds/wards ไม่ถูกต้อง");

  // มี start/end = โหมดช่วงวันที่จำหน่าย (ไม่สน fy) เทียบช่วงเดียวกันปีก่อน ; ไม่งั้นปีงบ
  let fy: number | null = null;
  let range: OverviewResponse["range"] = null;
  if (sp.has("start") || sp.has("end")) {
    const r = parseRange(sp, RANGE_MAX_DAYS);
    if (!r.ok) return badRequest(r.error);
    if (r.range.end > today) return badRequest("end ต้องไม่เกินวันนี้");
    range = { start: r.range.start, end: r.range.end };
  } else {
    fy = sp.get("fy") ? parseFiscalYear(sp.get("fy")!, currentFy) : currentFy;
    if (fy === null) return badRequest("fy ไม่ถูกต้อง");
  }

  const cur = range ?? fiscalYearRange(fy!, today);
  const prev = range ? { start: sameDayLastYear(range.start), end: sameDayLastYear(range.end) } : fiscalYearRange(fy! - 1, today);
  const life = (end: string): Life => {
    const y = fiscalYearOf(end);
    return y === currentFy ? "minutes" : y === currentFy - 1 ? "hours" : "weeks";
  };

  try {
    const [lk, [h], a, b, c] = await Promise.all([
      loadLookups(),
      hisQuery<{ hospitalname: string | null }>(HOSPITAL_SQL),
      loadRange(cur.start, cur.end, life(cur.end)),
      loadRange(prev.start, prev.end, life(prev.end)),
      fy === currentFy ? loadRange(prev.start, sameDayLastYear(today), "hours") : null,
    ]);
    const body: OverviewResponse = {
      fy,
      range,
      months: range ? rangeMonths(range.start, range.end) : fiscalMonths(fy!),
      through: cur.end,
      rows: a.rows,
      prev: b.rows,
      prev_same: c?.rows ?? null,
      funds: [...new Set(a.rows.map((r) => r.fund))].sort().map((code) => ({ code, name: lk.fundName(code) })),
      fetched_at: a.fetched_at,
      hospital: h?.hospitalname?.trim() ?? "",
    };
    if (sp.get("format") === "xlsx") return excel(body, parseList(funds), parseList(wards));
    return Response.json(body);
  } catch (e) {
    console.error("ipd/overview", e);
    return Response.json({ error: `อ่านข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
}

type XRow = Record<string, string | number | null>;
// สีพื้นแถวรวมตามไฟล์ของโรงพยาบาล: รวม ward ทั่วไป = เหลือง, รวมทุกแผนก = ส้ม
const ROW_FILL: Record<string, string> = { subtotal: "FFFFFF00", total: "FFFFC000" };

/** แบบเดียวกับไฟล์ Excel ของโรงพยาบาล: แถว = หอผู้ป่วย + แถวรวม, คอลัมน์ = เดือน + รวม (ช่องว่าง = ไม่มีผู้ป่วย/ยังไม่ถึง) */
function excel(data: OverviewResponse, funds: string[], wards: string[]) {
  const hospital = data.hospital;
  const range = data.range;
  const scope = range ? `${formatThaiDate(range.start)} – ${formatThaiDate(range.end)}` : `ปีงบ ${data.fy}`;
  const rows: XRow[] = adjrwMatrix(data, funds, wards).map((r) => ({
    kind: r.kind,
    ward: r.label,
    ...Object.fromEntries(r.values.map((v, i) => [`m${i}`, v])),
    total: r.total,
  }));
  const columns: XlsxColumn<XRow>[] = [
    { key: "ward", header: scope, width: 26 },
    ...data.months.map((m, i) => ({ key: `m${i}`, header: `${THAI_MONTHS_SHORT[+m.slice(5, 7) - 1]} ${String(+m.slice(0, 4) + 543).slice(2)}`, width: 12, type: "decimal4" as const })),
    { key: "total", header: range ? "รวม" : "รวมปีงบ", width: 14, type: "decimal4" },
  ];
  return xlsxResponse(range ? `ipd-adjrw-${range.start}_${range.end}.xlsx` : `ipd-adjrw-${data.fy}.xlsx`, columns, rows, {
    title: (range
      ? `วิเคราะห์ข้อมูล SumAdjRW รายเดือน วันที่จำหน่าย ${scope} แยกแผนกบริการ ${hospital}`
      : `วิเคราะห์ข้อมูล SumAdjRW รายเดือนปีงบประมาณ ${data.fy} แยกแผนกบริการ ${hospital}`
    ).trim(),
    borders: true,
    rowStyle: (r) => (r.kind === "ward" ? undefined : { fill: ROW_FILL[String(r.kind)], bold: true }),
  });
}
