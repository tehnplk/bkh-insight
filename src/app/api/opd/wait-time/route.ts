import type { NextRequest } from "next/server";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";
import { hisQuery, insightQuery } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { badRequest, isAuthed, loadDepartments, parseCodes, parseRange, unauthorized } from "@/app/api/fund/_lib/fund";
import { HOSPITAL_SQL } from "@/app/api/fdh/chi/sql";
import { DAILY_MIN_DATE, FIRST_FY, depLabel, sameDayLastYear, spanMonths, type MonthRange } from "@/app/api/opd/overview/overview";
import { WAIT_TIME_SQL } from "@/app/api/opd/overview/sql";
import { onepageXlsx, overviewXlsx } from "./excel";
import {
  MAX_DAYS, aggregateRange, buildView, clipRanges, eachDay, readBeforeEnd, timeCoverage, trendUnit,
  type CompareResponse, type RangeAgg, type WaitTimeResponse,
} from "./wait-time";

/** โหลดพร้อมกันทีละกี่ช่วง (his เป็น replica แต่ไม่ยิงหนัก) */
const CONCURRENCY = 2;
/** POST ดึงใหม่: ข้อมูลใน cache อายุไม่ถึงค่านี้ใช้ของเดิม กันกดถี่ */
const REFRESH_MIN_AGE_MS = 30_000;
const monthTag = (month: string) => `opd-wait-time:${month}`;
type Filter = Parameters<typeof buildView>[1];
type Span = { start: string; end: string };

// อายุ cache แบบเดียวกับ /opd/overview ; เก็บเฉพาะยอดรวม ไม่เก็บราย visit
// CACHE_V อยู่ใน cache key: เพิ่มทุกครั้งที่ SQL หรือรูปของ RangeAgg เปลี่ยน entry เก่า (อายุ weeks) จึงไม่ถูกใช้
const CACHE_V = 1;
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- _v มีไว้ให้อยู่ใน cache key เท่านั้น
async function loadRange(start: string, end: string, live: boolean, _v: number): Promise<RangeAgg & { computed_at: string }> {
  "use cache";
  if (live) cacheLife("minutes");
  else cacheLife("weeks");
  cacheTag(monthTag(start.slice(0, 7)));
  const rows = await hisQuery<Record<string, unknown>>(WAIT_TIME_SQL, Array.from({ length: 5 }, () => [start, end]).flat());
  return { ...aggregateRange(rows), computed_at: new Date().toISOString() };
}

/** ช่วงที่ต้องอ่าน แยกตามเดือน: เดือนเต็มใช้ cache รายเดือน เดือนที่ไม่เต็มอ่านเฉพาะวันที่ต้องใช้ */
const rangesOf = ({ start, end }: Span, today: string) => clipRanges(spanMonths(start, end, today), start, end);

/** ทีละ CONCURRENCY ช่วง */
async function loadRanges(ranges: MonthRange[]) {
  const out: Awaited<ReturnType<typeof loadRange>>[] = [];
  for (let i = 0; i < ranges.length; i += CONCURRENCY) out.push(...(await Promise.all(ranges.slice(i, i + CONCURRENCY).map((r) => loadRange(r.start, r.end, r.live, CACHE_V)))));
  return out;
}

/** วันที่มีรอบส่งส่วนกลาง (ไม่นับทดลองส่ง 1 visit) ที่ได้รับการยืนยันครบทุก visit ในรอบนั้น ; อ่านไม่ได้ = null หน้าส่วนอื่นยังใช้ได้ */
async function loadSentDays(start: string, end: string): Promise<Set<string> | null> {
  try {
    const rows = await insightQuery<{ visit_date: string }>(
      "SELECT DISTINCT visit_date FROM opd_wait_moph_send WHERE visit_date BETWEEN $1 AND $2 AND scope <> 'single' AND status = 'sent' AND accepted_n = visits_n",
      [start, end],
    );
    return new Set(rows.map((r) => String(r.visit_date).slice(0, 10)));
  } catch (e) {
    console.error("opd/wait-time sent days", e);
    return null;
  }
}

async function loadMain({ start, end }: Span, today: string, filter: Filter): Promise<WaitTimeResponse> {
  const ranges = rangesOf({ start, end }, today);
  const [departments, loaded, sentDays, [hospital]] = await Promise.all([loadDepartments(), loadRanges(ranges), loadSentDays(start, end), hisQuery<{ hospitalname: string | null }>(HOSPITAL_SQL)]);
  const names = new Map(departments.map((d) => [d.code, depLabel(d.name)]));
  const named = (code: string) => ({ code, name: names.get(code) ?? code });
  const unit = trendUnit(start, end);
  const view = buildView(loaded, filter, unit === "month" ? ranges.map((r) => ({ key: r.month, start: r.start, end: r.end })) : unit === "day" ? eachDay(start, end) : []);
  const cells = loaded.flatMap((r) => r.cells);
  const days = [...new Set(cells.flatMap((c) => c.days.map((d) => d[0])))];
  const now = new Date().toISOString();
  const live = loaded.filter((_, i) => ranges[i].live);
  return {
    ...view,
    start,
    end,
    unit,
    deps: view.deps.map((d) => ({ ...named(d.code), agg: d.agg })),
    dep_options: [...new Set([...cells.map((c) => c.dep), ...(filter.deps ?? [])])].map(named).sort((a, b) => a.name.localeCompare(b.name, "th")),
    sent: sentDays && { days: days.filter((d) => sentDays.has(d)).length, of: days.length },
    open_day: loaded.some((r, i) => readBeforeEnd(r.computed_at, ranges[i].end)),
    hospital: hospital?.hospitalname?.trim() ?? "",
    made_at: now,
    computed_at: (live.length ? live : loaded).map((r) => r.computed_at).sort()[0] ?? now,
  };
}

/** ช่วงที่เลือกและช่วงวันเดียวกันของ 2 ปีก่อน */
async function loadCompare(span: Span, today: string, filter: Filter): Promise<CompareResponse> {
  const spans = [span];
  while (spans.length < 3) {
    const prev = { start: sameDayLastYear(spans[0].start), end: sameDayLastYear(spans[0].end) };
    if (prev.start < DAILY_MIN_DATE) break;
    spans.unshift(prev);
  }
  const years: CompareResponse["years"] = [];
  let prev_deps: CompareResponse["prev_deps"] = [];
  for (const s of spans) {
    const view = buildView(await loadRanges(rangesOf(s, today)), filter);
    years.push({ ...s, time: timeCoverage(s.start, s.end), total: view.total });
    if (s === spans.at(-2)) prev_deps = view.deps;
  }
  return { years, prev_deps };
}

function parseSpan(sp: URLSearchParams, today: string): Span | string {
  const parsed = parseRange(sp, MAX_DAYS);
  if (!parsed.ok) return parsed.error;
  const { start, end } = parsed.range;
  return start < DAILY_MIN_DATE || end > today ? `ช่วงวันที่ต้องอยู่ระหว่างต้นปีงบ ${FIRST_FY} ถึงวันนี้` : { start, end };
}

/** GET ?start=&end=<YYYY-MM-DD ไม่เกิน MAX_DAYS วัน>[&deps=<รหัส,รหัส>][&appt=1|0] -> ข้อมูลของทั้งสองมุมมอง
 *  &compare=1 -> เทียบช่วงวันเดียวกันของปีก่อน (มุมมองสรุปหน้าเดียวโหลดหลังส่วนหลัก)
 *  &format=xlsx[&view=onepage] -> ไฟล์ Excel ของมุมมองนั้น */
export async function GET(request: NextRequest) {
  // auth อ่าน cookie จึงเช็คนอกฟังก์ชันที่ cache
  if (!(await isAuthed())) return unauthorized();
  const sp = request.nextUrl.searchParams;
  const today = todayIso();
  const span = parseSpan(sp, today);
  if (typeof span === "string") return badRequest(span);
  const deps = parseCodes(sp.get("deps"));
  if (deps === "invalid") return badRequest("deps ไม่ถูกต้อง");
  const appt = sp.get("appt");
  if (appt !== null && appt !== "1" && appt !== "0") return badRequest("appt ไม่ถูกต้อง");
  const [compare, format, view] = [sp.get("compare"), sp.get("format"), sp.get("view")];
  if (compare !== null && compare !== "1") return badRequest("compare ไม่ถูกต้อง");
  if (format !== null && format !== "xlsx") return badRequest("format ไม่ถูกต้อง");
  if (view !== null && view !== "onepage") return badRequest("view ไม่ถูกต้อง");
  const filter: Filter = { deps, appt: appt === null ? null : appt === "1" };

  try {
    if (compare) return Response.json(await loadCompare(span, today, filter));
    const body = await loadMain(span, today, filter);
    if (!format) return Response.json(body);
    const filters = [
      deps && `แผนก ${deps.map((c) => body.dep_options.find((d) => d.code === c)?.name ?? c).join(", ")}`,
      appt && (appt === "1" ? "ผู้ป่วยนัด" : "ผู้ป่วยไม่นัด"),
    ];
    return view ? onepageXlsx(body, await loadCompare(span, today, filter), filters) : overviewXlsx(body, filters);
  } catch (e) {
    console.error("opd/wait-time", e);
    return Response.json({ error: `อ่านข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
}

/** ปุ่ม "ดึงใหม่" ?start=&end=: ล้าง cache ของทุกเดือนที่ช่วงนั้นแตะ ; revalidateTag เพราะ updateTag ใช้ได้แค่ใน Server Action */
export async function POST(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const today = todayIso();
  const span = parseSpan(request.nextUrl.searchParams, today);
  if (typeof span === "string") return badRequest(span);
  try {
    // ส่วนที่ cache ว่างจะดึงสดตรงนี้เลย (อายุ ~0) จึงไม่ต้องล้าง
    const ranges = rangesOf(span, today);
    const loaded = await loadRanges(ranges);
    loaded.forEach((r, i) => {
      if (Date.now() - Date.parse(r.computed_at) >= REFRESH_MIN_AGE_MS) revalidateTag(monthTag(ranges[i].month), { expire: 0 });
    });
  } catch (e) {
    return Response.json({ error: `ดึงข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
  return Response.json({ ok: true });
}
