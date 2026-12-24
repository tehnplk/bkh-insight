// ระยะเวลารอคอย OPD (/opd/wait-time) แบบ pure: รวมแถวราย visit ของ WAIT_TIME_SQL เป็นยอดที่บวกกันได้ (n, sec)
// นิยามเวลาและชื่อขั้นตอนใช้ของ /opd/overview ; ไม่มี import ค่า จึงใช้ได้ทั้ง route, หน้า (client) และ wait-time.test.mjs
import type { Stage } from "../overview/overview";

/** ขั้นตอนของการ์ดและตาราง */
export const STEPS = ["WAIT_SCREEN", "WAIT_DOCTOR", "DOCTOR", "LAB", "XRAY", "WAIT_DRUG"] as const satisfies readonly Stage[];
export type Step = (typeof STEPS)[number];
export const MEASURES = [...STEPS, "TOTAL"] as const;
export type Measure = (typeof MEASURES)[number];
const TOTAL_AT = MEASURES.indexOf("TOTAL");
/** คอลัมน์ของ WAIT_TIME_SQL */
const COL: Record<Measure, string> = { WAIT_SCREEN: "wait_screen", WAIT_DOCTOR: "wait_doctor", DOCTOR: "doctor", LAB: "lab", XRAY: "xray", WAIT_DRUG: "wait_drug", TOTAL: "total" };
/** ข้อมูลครบถ้วน = วัดได้ครบทุกค่านี้ (แล็บ/เอกซเรย์ไม่ได้มีทุกครั้ง) */
export const COMPLETE = ["WAIT_SCREEN", "WAIT_DOCTOR", "DOCTOR", "WAIT_DRUG", "TOTAL"] as const satisfies readonly Measure[];

/** เป้าหมายเวลารวม (นาที) ; ครบ 120 นาทีพอดีนับว่าภายในเป้าหมาย */
export const TARGET_MIN = 120;
export const BUCKETS = ["0–30", "30–60", "60–90", "90–120", "120–150", "150–180", "180–240", "มากกว่า 240"] as const;
/** ช่วงที่ไม่เกินเป้าหมาย = ช่วงแรกๆ ของ BUCKETS กี่ช่วง */
export const WITHIN_BUCKETS = 4;
export const DOWS = ["จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์", "อาทิตย์"] as const;

/** ครั้งทั้งหมด + ครั้งที่วัดเวลารวมได้และผลรวมวินาที */
export type Slot = { visits: number; n: number; sec: number };
/** ยอดที่บวกข้ามวัน/แผนกได้ */
export type Sums = { visits: number; complete: number; n: Record<Measure, number>; sec: Record<Measure, number>; buckets: number[] };
export type Agg = Sums & { hours: Slot[]; dows: Slot[] };
/** ยอดของหนึ่งวัน เก็บเป็น array ตามลำดับ MEASURES/BUCKETS ให้ cache เล็ก */
type DayRow = [date: string, visits: number, complete: number, n: number[], sec: number[], buckets: number[]];
/** ยอดของหนึ่งช่วงที่เก็บใน cache (ไม่มีราย visit) */
export type RangeAgg = { cells: { dep: string; appt: boolean; hours: Slot[]; days: DayRow[] }[] };

const zero = () => Object.fromEntries(MEASURES.map((m) => [m, 0])) as Record<Measure, number>;
const slots = (n: number): Slot[] => Array.from({ length: n }, () => ({ visits: 0, n: 0, sec: 0 }));
const emptySums = (): Sums => ({ visits: 0, complete: 0, n: zero(), sec: zero(), buckets: BUCKETS.map(() => 0) });
const emptyAgg = (): Agg => ({ ...emptySums(), hours: slots(24), dows: slots(7) });

/** ช่วงของเวลารวม: ต่ำกว่า 90 นาทีไม่รวมขอบบน ตั้งแต่ 90 รวมขอบบน (120 พอดี = ภายในเป้าหมาย) */
export function bucketOf(sec: number): number {
  const m = sec / 60;
  return m < 30 ? 0 : m < 60 ? 1 : m < 90 ? 2 : m <= 120 ? 3 : m <= 150 ? 4 : m <= 180 ? 5 : m <= 240 ? 6 : 7;
}

/** 0 = จันทร์ … 6 = อาทิตย์ */
export const dowOf = (iso: string) => (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;

function addVisit(day: Sums, hour: Slot, r: Record<string, unknown>) {
  // NULL = วัดไม่ได้ (ไม่ใช่ 0) ; HOSxP คืน DECIMAL เป็น string
  const v = Object.fromEntries(MEASURES.map((m) => [m, r[COL[m]] == null ? null : Number(r[COL[m]])])) as Record<Measure, number | null>;
  day.visits++;
  hour.visits++;
  if (COMPLETE.every((m) => v[m] !== null)) day.complete++;
  for (const m of MEASURES) {
    const x = v[m];
    if (x === null) continue;
    day.n[m]++;
    day.sec[m] += x;
  }
  if (v.TOTAL === null) return;
  day.buckets[bucketOf(v.TOTAL)]++;
  hour.n++;
  hour.sec += v.TOTAL;
}

/** ยุบแถวราย visit เป็นยอดต่อ (แผนก, นัด, วัน) และชั่วโมงของทั้งช่วง ; ไม่ระบุแผนก = "UNKNOWN" แบบ loadDepartments */
export function aggregateRange(rows: Record<string, unknown>[]): RangeAgg {
  const cells = new Map<string, { dep: string; appt: boolean; hours: Slot[]; days: Map<string, Sums> }>();
  for (const r of rows) {
    const dep = String(r.main_dep ?? "") || "UNKNOWN", appt = Number(r.appt) === 1, date = String(r.vstdate).slice(0, 10);
    let cell = cells.get(`${dep}|${appt}`);
    if (!cell) cells.set(`${dep}|${appt}`, (cell = { dep, appt, hours: slots(24), days: new Map() }));
    let day = cell.days.get(date);
    if (!day) cell.days.set(date, (day = emptySums()));
    addVisit(day, cell.hours[Number(r.hr)], r);
  }
  return {
    cells: [...cells.values()].map((c) => ({
      ...c,
      days: [...c.days].map(([date, s]): DayRow => [date, s.visits, s.complete, MEASURES.map((m) => s.n[m]), MEASURES.map((m) => s.sec[m]), s.buckets]),
    })),
  };
}

function addDay(a: Sums, [, visits, complete, n, sec, buckets]: DayRow) {
  a.visits += visits;
  a.complete += complete;
  MEASURES.forEach((m, i) => {
    a.n[m] += n[i];
    a.sec[m] += sec[i];
  });
  buckets.forEach((x, i) => (a.buckets[i] += x));
}

function addSlot(a: Slot, b: Slot) {
  a.visits += b.visits;
  a.n += b.n;
  a.sec += b.sec;
}

/** บวก b เข้า a (แก้ a เดิม) */
function merge(a: Agg, b: Agg) {
  a.visits += b.visits;
  a.complete += b.complete;
  for (const m of MEASURES) {
    a.n[m] += b.n[m];
    a.sec[m] += b.sec[m];
  }
  b.buckets.forEach((n, i) => (a.buckets[i] += n));
  b.hours.forEach((s, i) => addSlot(a.hours[i], s));
  b.dows.forEach((s, i) => addSlot(a.dows[i], s));
}

/** เฉลี่ยเป็นนาที = ผลรวมวินาที ÷ ครั้งที่วัดได้ ; ไม่มีครั้งที่วัดได้ = null */
export const avgMin = (a: Pick<Sums, "n" | "sec">, m: Measure) => (a.n[m] ? a.sec[m] / a.n[m] / 60 : null);
export const slotMin = (s: Slot) => (s.n ? s.sec / s.n / 60 : null);
/** ครั้งที่เวลารวมไม่เกินเป้าหมาย (ตัวหาร = n.TOTAL) */
export const within = (a: Pick<Sums, "buckets">) => a.buckets.slice(0, WITHIN_BUCKETS).reduce((x, y) => x + y, 0);
/** สัดส่วน (0..1) ; ตัวหาร 0 = null */
export const ratio = (part: number, whole: number) => (whole ? part / whole : null);

/* ---------- ช่วงวันที่ ---------- */

/** ช่วงยาวสุดที่เลือกได้ (วัน) = หนึ่งปีรวมปีอธิกสุรทิน */
export const MAX_DAYS = 366;
/** ช่วงไม่เกินเท่านี้แสดงแนวโน้มรายวัน ยาวกว่าเป็นรายเดือน */
export const DAILY_TREND_DAYS = 62;
/** วันในสัปดาห์เทียบกันได้เมื่อมีครบทุกวันอย่างน้อยหนึ่งรอบ */
export const DOW_MIN_DAYS = 7;

const DAY_MS = 86_400_000;
export const daysIn = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;
/** แนวโน้มรายวันหรือรายเดือน ; วันเดียวไม่มีแนวโน้ม */
export const trendUnit = (start: string, end: string) => (daysIn(start, end) === 1 ? null : daysIn(start, end) <= DAILY_TREND_DAYS ? ("day" as const) : ("month" as const));

/** ตัดเดือนที่ช่วงแตะให้เหลือเฉพาะวันที่ต้องใช้ ; เดือนที่ไม่ถูกตัดใช้ cache รายเดือนร่วมกันทุกช่วง ส่วนที่ถูกตัดใช้ cache สั้น */
export const clipRanges = <R extends { start: string; end: string; live: boolean }>(months: R[], start: string, end: string): R[] =>
  months.map((r) => (r.start < start || r.end > end ? { ...r, start: r.start < start ? start : r.start, end: r.end > end ? end : r.end, live: true } : r));

/** จุดของกราฟแนวโน้ม: key = YYYY-MM-DD หรือ YYYY-MM ; start/end = วันที่อ่านจริงของจุดนั้น */
export type Span = { key: string; start: string; end: string };
export const eachDay = (start: string, end: string): Span[] =>
  Array.from({ length: daysIn(start, end) }, (_, i) => {
    const d = new Date(Date.parse(start) + i * DAY_MS).toISOString().slice(0, 10);
    return { key: d, start: d, end: d };
  });

/** อ่านจาก HOSxP ก่อนวันสุดท้ายของช่วงจบ (เวลาไทย) = ข้อมูลยังไม่ครบวัน */
export const readBeforeEnd = (computedAt: string, end: string) => new Date(Date.parse(computedAt) + 7 * 3_600_000).toISOString().slice(0, 10) <= end;

export type View = {
  total: Agg;
  /** ตามลำดับ axis ; agg null = ไม่มีผู้รับบริการ */
  points: (Span & { agg: Sums | null })[];
  /** เรียงตามจำนวนครั้งมาก→น้อย */
  deps: { code: string; agg: Agg }[];
};

/** รวมทุกช่วงตามตัวกรอง (deps null = ทุกแผนก, appt null = ทั้งนัดและไม่นัด) */
export function buildView(ranges: RangeAgg[], filter: { deps: string[] | null; appt: boolean | null }, axis: Span[] = []): View {
  const total = emptyAgg();
  const deps = new Map<string, Agg>();
  const points = new Map(axis.map((s) => [s.key, emptySums()]));
  for (const c of ranges.flatMap((r) => r.cells)) {
    if ((filter.deps && !filter.deps.includes(c.dep)) || (filter.appt !== null && c.appt !== filter.appt)) continue;
    const agg = emptyAgg();
    c.hours.forEach((h, i) => addSlot(agg.hours[i], h));
    for (const d of c.days) {
      addDay(agg, d);
      addSlot(agg.dows[dowOf(d[0])], { visits: d[1], n: d[3][TOTAL_AT], sec: d[4][TOTAL_AT] });
      const point = points.get(d[0]) ?? points.get(d[0].slice(0, 7));
      if (point) addDay(point, d);
    }
    const dep = deps.get(c.dep) ?? emptyAgg();
    deps.set(c.dep, dep);
    merge(dep, agg);
    merge(total, agg);
  }
  return {
    total,
    points: axis.map((s) => ({ ...s, agg: points.get(s.key)!.visits ? points.get(s.key)! : null })),
    deps: [...deps].map(([code, agg]) => ({ code, agg })).sort((a, b) => b.agg.visits - a.agg.visits || a.code.localeCompare(b.code)),
  };
}

/* ---------- เทียบปีก่อน และมุมมองสรุปหน้าเดียว ---------- */

/** HOSxP เริ่มบันทึกเวลาพบแพทย์และจ่ายยาต่อเนื่องตั้งแต่วันนี้ (10 ก.พ. 2568) ก่อนหน้านั้นนับได้แต่จำนวนครั้ง */
export const TIME_START = "2025-02-10";
/** ช่วงนี้มีเวลารายขั้นตอนไหม: ok = ทั้งช่วง (เทียบได้), partial = มีแค่บางส่วน (แสดงได้แต่ไม่เทียบ), none = ไม่มี */
export type TimeCoverage = "ok" | "partial" | "none";
export const timeCoverage = (start: string, end: string): TimeCoverage => (start >= TIME_START ? "ok" : end >= TIME_START ? "partial" : "none");

export type YearAgg = { start: string; end: string; time: TimeCoverage; total: Agg };
/** response ของ GET /api/opd/wait-time?compare=1 (โหลดหลังส่วนหลัก) */
export type CompareResponse = {
  /** ช่วงที่เลือก (ตัวสุดท้าย) และช่วงวันเดียวกันของ 2 ปีก่อน (ไม่ก่อนวันแรกที่เลือกได้) เรียงเก่า→ใหม่ */
  years: YearAgg[];
  /** แผนกของช่วงวันเดียวกันปีก่อน */
  prev_deps: { code: string; agg: Agg }[];
};

/** ช่วงเดียวกันปีก่อนที่เทียบเวลาได้จริง ; null = ไม่มีปีก่อน หรือปีก่อนมีเวลาไม่ครบช่วง */
export function comparablePrev(c: CompareResponse): YearAgg | null {
  const prev = c.years.at(-2);
  return prev?.time === "ok" ? prev : null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
/** ต่างจากปีก่อน (นาที, ติดลบ = เร็วขึ้น) คิดจากค่าที่ปัดแล้ว จึงตรงกับที่ลบเลขที่แสดง */
export function diffMin(cur: number | null, prev: number | null): number | null {
  return cur === null || prev === null ? null : round1(round1(cur) - round1(prev));
}

/** ชั่วโมงที่เปิดบัตรมากที่สุด (เท่ากัน = ชั่วโมงแรก) */
export function busiestHour(a: Agg): { hour: number; slot: Slot } | null {
  const max = Math.max(...a.hours.map((h) => h.visits));
  const hour = a.hours.findIndex((h) => h.visits === max);
  return max ? { hour, slot: a.hours[hour] } : null;
}
export const hourText = (h: number) => `${String(h).padStart(2, "0")}:00–${String(h).padStart(2, "0")}:59 น.`;

/** ขั้นตอนที่เฉลี่ยนานที่สุด */
export function longestStep(a: Agg): Step | null {
  return STEPS.reduce<Step | null>((best, s) => (avgMin(a, s) !== null && (best === null || avgMin(a, s)! > avgMin(a, best)!) ? s : best), null);
}

export type DepRow = { code: string; name: string; agg: Agg };
/** แผนกหลักของสรุปหน้าเดียว (ที่เหลือรวมเป็น "อื่นๆ") และเกณฑ์ขั้นต่ำของการจัดอันดับ */
export const DEP_TOP = 10;
export const RANK_SIZE = 5;
export const RANK_MIN_N = 30;

/** DEP_TOP แผนกที่ครั้งมากที่สุด + "อื่นๆ" รวมจาก n/sec ; prev ของ "อื่นๆ" = ทุกแผนกปีก่อนที่ไม่อยู่ในแผนกหลัก */
export function topDepartments(deps: DepRow[], prevDeps: { code: string; agg: Agg }[] | null): (DepRow & { prev: Agg | null })[] {
  const top = deps.slice(0, DEP_TOP), rest = deps.slice(DEP_TOP);
  const prev = new Map(prevDeps?.map((d) => [d.code, d.agg]));
  const rows = top.map((d) => ({ ...d, prev: prev.get(d.code) ?? null }));
  if (!rest.length) return rows;
  const codes = new Set(top.map((d) => d.code));
  const others = emptyAgg(), othersPrev = emptyAgg();
  for (const d of rest) merge(others, d.agg);
  for (const d of prevDeps ?? []) if (!codes.has(d.code)) merge(othersPrev, d.agg);
  return [...rows, { code: "", name: `อื่นๆ (${rest.length} แผนก)`, agg: others, prev: prevDeps ? othersPrev : null }];
}

/** แผนกที่เวลารวมเฉลี่ยน้อยสุด/มากสุด เฉพาะที่วัดเวลารวมได้ตั้งแต่ RANK_MIN_N ครั้ง */
export function rankDepartments(deps: DepRow[]): { of: number; fastest: DepRow[]; slowest: DepRow[] } {
  const ranked = deps.filter((d) => d.agg.n.TOTAL >= RANK_MIN_N).sort((a, b) => avgMin(a.agg, "TOTAL")! - avgMin(b.agg, "TOTAL")!);
  return { of: ranked.length, fastest: ranked.slice(0, RANK_SIZE), slowest: ranked.slice(-RANK_SIZE).reverse() };
}

const n0 = new Intl.NumberFormat("th-TH", { maximumFractionDigits: 0 });
const n1 = new Intl.NumberFormat("th-TH", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** ประเด็นสำคัญ: ประโยคจากตัวเลขที่แสดงเท่านั้น ไม่สรุปสาเหตุ ; cmp null = ยังโหลดไม่เสร็จหรือโหลดไม่ได้ (ไม่มีบรรทัดเทียบปีก่อน) */
export function keyPoints(a: Agg, cmp: CompareResponse | null, label: Record<Step, string>): string[] {
  const out: string[] = [];
  const avg = avgMin(a, "TOTAL");
  if (avg !== null) out.push(`เวลารวมเฉลี่ย ${n1.format(avg)} นาที เสร็จภายใน ${TARGET_MIN} นาที ${n1.format(ratio(within(a), a.n.TOTAL)! * 100)}% (${n0.format(within(a))} จาก ${n0.format(a.n.TOTAL)} ครั้งที่วัดได้)`);
  const step = longestStep(a);
  if (step) out.push(`ขั้นตอนที่นานที่สุดคือ${label[step]} เฉลี่ย ${n1.format(avgMin(a, step)!)} นาที (วัดได้ ${n0.format(a.n[step])} ครั้ง)`);
  const busy = busiestHour(a);
  if (busy) {
    const m = slotMin(busy.slot);
    out.push(`เปิดบัตรมากที่สุดช่วง ${hourText(busy.hour)} ${n0.format(busy.slot.visits)} ครั้ง ${m === null ? "วัดเวลารวมของช่วงนี้ไม่ได้" : `เวลารวมเฉลี่ยของช่วงนี้ ${n1.format(m)} นาที`}`);
  }
  if (cmp) {
    const prev = comparablePrev(cmp);
    const old = prev && avgMin(prev.total, "TOTAL");
    const d = diffMin(avg, old);
    out.push(
      d === null
        ? "ไม่มีเวลารวมของช่วงเดียวกันปีก่อนให้เทียบ"
        : `เวลารวมเฉลี่ย${d === 0 ? "เท่ากับ" : `${d < 0 ? "เร็วขึ้น" : "ช้าลง"} ${n1.format(Math.abs(d))} นาทีจาก`}ช่วงเดียวกันปีก่อน (${n1.format(old!)} นาที)`,
    );
  }
  if (a.visits) out.push(`วัดเวลารวมได้ ${n0.format(a.n.TOTAL)} จาก ${n0.format(a.visits)} ครั้ง (${n1.format((a.n.TOTAL / a.visits) * 100)}%)`);
  return out;
}

/** response ของ GET /api/opd/wait-time */
export type WaitTimeResponse = Omit<View, "deps"> & {
  start: string;
  end: string;
  /** หน่วยของ points ; null = วันเดียว (ไม่มีแนวโน้ม) */
  unit: "day" | "month" | null;
  deps: DepRow[];
  /** แผนกที่มีผู้รับบริการในช่วง (ไม่ตามตัวกรอง) และแผนกที่กรองอยู่ เรียงตามชื่อ */
  dep_options: { code: string; name: string }[];
  /** วันที่ส่งส่วนกลางครบ จากวันที่มีผู้รับบริการในช่วง (ไม่ตามตัวกรอง) ; null = อ่านตารางการส่งไม่ได้ */
  sent: { days: number; of: number } | null;
  /** วันสุดท้ายของช่วงยังไม่จบตอนที่อ่าน */
  open_day: boolean;
  /** ชื่อโรงพยาบาลจาก opdconfig (หัวรายงาน) */
  hospital: string;
  /** เวลาที่จัดทำรายงาน (ISO UTC) */
  made_at: string;
  /** เวลาที่ดึงจาก HOSxP ของส่วนที่เก่าที่สุดในกลุ่มที่ยังเปลี่ยนได้ (ISO UTC) */
  computed_at: string;
};
