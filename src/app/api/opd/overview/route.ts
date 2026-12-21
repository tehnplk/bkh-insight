import type { NextRequest } from "next/server";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";
import { hisQuery } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { badRequest, int, isAuthed, loadDepartments, parseRange, unauthorized } from "@/app/api/fund/_lib/fund";
import { fiscalYearOf, fiscalYearRange, parseFiscalYear } from "@/app/api/fund/uc-dashboard/dashboard";
import {
  DAILY_MAX_DAYS, DAILY_MIN_DATE, FIRST_FY, MEASURES, STAGES, STAGE_LABEL, aggregate, avgMin, buildDaily, buildGroups, buildOverview, compareYears, monthRanges, prevMonth,
  sameDayLastYear, spanMonths,
  type Carrier, type CompareResponse, type DailyResponse, type DayAgg, type MonthRange, type OverviewResponse, type RawRow, type Stage,
} from "./overview";
import { MONTH_SQL } from "./sql";

/** โหลดพร้อมกันทีละกี่เดือน (his เป็น replica แต่ไม่ยิงหนัก) */
const CONCURRENCY = 2;
/** POST ดึงใหม่: ข้อมูลใน cache อายุไม่ถึงค่านี้ใช้ของเดิม กันกดถี่ */
const REFRESH_MIN_AGE_MS = 30_000;
const monthTag = (month: string) => `opd-overview:${month}`;
const KNOWN = new Set<string>(["VISITS", ...STAGES]);

type Raw = { vstdate: string; main_dep: string | null; appt: number | string; has_lab: number | string; has_rx: number | string; carrier: string; stage: string; n: number | string; sum_sec: number | string | null };

// เดือนที่จบไปก่อนเดือนที่แล้วแทบไม่เปลี่ยน (weeks) ; เดือนนี้และเดือนก่อนยังบันทึกเวลาย้อนหลังได้ (minutes)
// end ของเดือนนี้ = วันนี้ จึงขึ้น entry ใหม่ทุกวัน
// CACHE_V อยู่ใน cache key: เพิ่มทุกครั้งที่ MONTH_SQL หรือรูปแถวเปลี่ยน entry เก่า (อายุ weeks) จึงไม่ถูกใช้ (2 = เพิ่ม carrier 21 ธ.ค. 2569)
const CACHE_V = 2;
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- _v มีไว้ให้อยู่ใน cache key เท่านั้น
async function loadMonth(start: string, end: string, live: boolean, _v: number): Promise<{ rows: RawRow[]; computed_at: string }> {
  "use cache";
  if (live) cacheLife("minutes");
  else cacheLife("weeks");
  cacheTag(monthTag(start.slice(0, 7)));
  const raws = await hisQuery<Raw>(MONTH_SQL, Array.from({ length: 5 }, () => [start, end]).flat());
  return {
    rows: raws.flatMap((r) =>
      int(r.n) > 0 && KNOWN.has(r.stage)
        ? [{ date: String(r.vstdate).slice(0, 10), dep: r.main_dep ?? "", appt: int(r.appt) === 1, lab: int(r.has_lab) === 1, rx: int(r.has_rx) === 1, carrier: r.carrier as Carrier, stage: r.stage as Stage | "VISITS", n: int(r.n), sec: int(r.sum_sec) }]
        : [],
    ),
    computed_at: new Date().toISOString(),
  };
}

/** ทีละ CONCURRENCY เดือน */
async function loadMonths(ranges: MonthRange[]) {
  const out: Awaited<ReturnType<typeof loadMonth>>[] = [];
  for (let i = 0; i < ranges.length; i += CONCURRENCY) out.push(...(await Promise.all(ranges.slice(i, i + CONCURRENCY).map((r) => loadMonth(r.start, r.end, r.live, CACHE_V)))));
  return out;
}

/** GET ?fy=<พ.ศ.>[&compare=1] -> ส่วนหลักของปีงบ หรือ (compare) เทียบ 3 ปีงบและปีงบก่อนช่วงเดียวกัน
 *  GET ?start=&end=[&format=xlsx] -> ตารางรายวัน (ไม่เกิน DAILY_MAX_DAYS วัน) + แถวย่อแยก Lab/จ่ายยา (groups ไม่อยู่ใน Excel) */
export async function GET(request: NextRequest) {
  // auth อ่าน cookie จึงเช็คนอกฟังก์ชันที่ cache
  if (!(await isAuthed())) return unauthorized();
  const sp = request.nextUrl.searchParams;
  const today = todayIso();
  if (sp.has("start") || sp.has("end")) return daily(sp, today);
  const currentFy = fiscalYearOf(today);
  const fy = sp.get("fy") ? parseFiscalYear(sp.get("fy")!, currentFy) : currentFy;
  if (fy === null || fy < FIRST_FY) return badRequest("fy ไม่ถูกต้อง");
  const compare = sp.get("compare");
  if (compare !== null && compare !== "1") return badRequest("compare ไม่ถูกต้อง");

  try {
    if (compare) return Response.json(await loadCompare(fy, today));
    const ranges = monthRanges(fy, today);
    const [deps, loaded] = await Promise.all([loadDepartments(), loadMonths(ranges)]);
    const names = new Map(deps.map((d) => [d.code, d.name]));
    const { start, end } = fiscalYearRange(fy, today);
    const live = ranges.some((r) => r.live);
    const stamps = loaded.filter((_, i) => !live || ranges[i].live).map((m) => m.computed_at).sort();
    const body: OverviewResponse = {
      ...buildOverview(loaded.flatMap((m) => m.rows), { fy, start, through: end, depName: (c) => names.get(c) ?? c }),
      live,
      computed_at: stamps[0] ?? new Date().toISOString(),
    };
    return Response.json(body);
  } catch (e) {
    console.error("opd/overview", e);
    return Response.json({ error: `อ่านข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
}

type DailyXlsx = Record<string, string | number | null>;
const DAILY_XLSX: XlsxColumn<DailyXlsx>[] = [
  { key: "date", header: "วันรับบริการ", width: 12 },
  { key: "visits", header: "ครั้ง", width: 10, type: "count" },
  { key: "appt", header: "ผู้ป่วยนัด (ครั้ง)", width: 14, type: "count" },
  ...MEASURES.flatMap((s): XlsxColumn<DailyXlsx>[] => [
    { key: `${s}_min`, header: `${STAGE_LABEL[s]} เฉลี่ย (นาที)`, width: 14 },
    { key: `${s}_n`, header: `${STAGE_LABEL[s]} วัดได้ (ครั้ง)`, width: 14, type: "count" },
  ]),
];
const xlsxRow = (d: DayAgg, date: string): DailyXlsx => ({
  date,
  visits: d.agg.visits,
  appt: d.appt,
  ...Object.fromEntries(MEASURES.flatMap((s) => {
    const m = avgMin(d.agg, s);
    return [[`${s}_min`, m === null ? null : Math.round(m * 10) / 10], [`${s}_n`, d.agg.n[s]]];
  })),
});

/** ตารางรายวัน: อ่านเดือนเต็มผ่าน loadMonth ด้วยช่วงเดียวกับส่วนหลัก (ใช้ cache และปุ่มดึงใหม่ร่วมกัน) แล้วตัดเฉพาะวันในช่วง */
async function daily(sp: URLSearchParams, today: string) {
  const parsed = parseRange(sp, DAILY_MAX_DAYS);
  if (!parsed.ok) return badRequest(parsed.error);
  const { start, end } = parsed.range;
  if (start < DAILY_MIN_DATE || end > today) return badRequest("ช่วงวันที่ต้องอยู่ระหว่างต้นปีงบ " + FIRST_FY + " ถึงวันนี้");
  const format = sp.get("format");
  if (format !== null && format !== "xlsx") return badRequest("format ไม่ถูกต้อง");
  try {
    const [deps, loaded] = await Promise.all([loadDepartments(), loadMonths(spanMonths(start, end, today))]);
    const names = new Map(deps.map((d) => [d.code, d.name]));
    const rows = loaded.flatMap((m) => m.rows);
    const body: DailyResponse = { start, end, ...buildDaily(rows, start, end), groups: buildGroups(rows, start, end, (c) => names.get(c) ?? c) };
    if (format) return xlsxResponse(`opd-daily-${start}-${end}.xlsx`, DAILY_XLSX, [...body.days.map((d) => xlsxRow(d, d.date)), xlsxRow(body.total, "รวม")]);
    return Response.json(body);
  } catch (e) {
    console.error("opd/overview daily", e);
    return Response.json({ error: `อ่านข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
}

async function loadCompare(fy: number, today: string): Promise<CompareResponse> {
  const years = compareYears(fy);
  const byYear = years.map((y) => monthRanges(y, today));
  const loaded = await loadMonths(byYear.flat());
  let k = 0;
  const rows = byYear.map((ranges) => loaded.slice(k, (k += ranges.length)).flatMap((m) => m.rows));
  const prevIdx = years.indexOf(fy - 1);
  const prevEnd = sameDayLastYear(fiscalYearRange(fy, today).end);
  const prevRows = prevIdx < 0 ? [] : rows[prevIdx].filter((r) => r.date <= prevEnd);
  return {
    fy,
    years: years.map((y, i) => ({ fy: y, ...fiscalYearRange(y, today), agg: aggregate(rows[i]) })),
    prev_same:
      prevIdx < 0
        ? null
        : { end: prevEnd, agg: aggregate(prevRows), appt: prevRows.reduce((s, r) => s + (r.appt && r.stage === "VISITS" ? r.n : 0), 0) },
  };
}

/** ปุ่ม "ดึงใหม่": ล้าง cache ของเดือนนี้และเดือนก่อน ; revalidateTag เพราะ updateTag ใช้ได้แค่ใน Server Action */
export async function POST() {
  if (!(await isAuthed())) return unauthorized();
  const today = todayIso();
  const cur = today.slice(0, 7);
  try {
    // cache ว่างจะดึงสดตรงนี้เลย (อายุ ~0) จึงไม่ต้องล้าง
    const { computed_at } = await loadMonth(`${cur}-01`, today, true, CACHE_V);
    if (Date.now() - Date.parse(computed_at) >= REFRESH_MIN_AGE_MS) {
      revalidateTag(monthTag(cur), { expire: 0 });
      revalidateTag(monthTag(prevMonth(cur)), { expire: 0 });
    }
  } catch (e) {
    return Response.json({ error: `ดึงข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
  return Response.json({ ok: true });
}
