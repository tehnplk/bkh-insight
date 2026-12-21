// ภาพรวมผู้ป่วยนอก (/opd/overview) แบบ pure: เวลารับบริการรายขั้นตอนจาก ovst_service_time และตารางอื่นของ HOSxP
// ไม่มี import ค่า จึงใช้ได้ทั้ง route, หน้า (client) และ overview.test.mjs

/** ขั้นตอนที่วัดเวลา (ลำดับ = ลำดับในหน้า) ; แถว VISITS ของ SQL = จำนวน visit ทั้งหมด */
export const STAGES = ["WAIT_SCREEN", "SCREEN", "WAIT_DOCTOR", "DOCTOR", "LAB", "XRAY", "WAIT_DRUG", "DRUG", "TOTAL"] as const;
export type Stage = (typeof STAGES)[number];
/** รอพบแพทย์แยกตามใบสั่งแล็บ (ค่าย่อย ไม่ใช่ขั้นตอน: รวมกันได้ WAIT_DOCTOR) เพราะผู้ป่วยที่มีแล็บต้องรอผลก่อนพบแพทย์ */
export const WAIT_SPLIT = ["WAIT_DOCTOR_LAB", "WAIT_DOCTOR_NOLAB"] as const;
export type WaitSplit = (typeof WAIT_SPLIT)[number];
export type Measure = Stage | WaitSplit;
export const isSplit = (s: Measure): s is WaitSplit => s === "WAIT_DOCTOR_LAB" || s === "WAIT_DOCTOR_NOLAB";
/** STAGES ที่มีค่าย่อยต่อท้ายรอพบแพทย์ (แถว/คอลัมน์ของตาราง) */
export const MEASURES: Measure[] = STAGES.flatMap((s): Measure[] => (s === "WAIT_DOCTOR" ? [s, ...WAIT_SPLIT] : [s]));
export const STAGE_LABEL: Record<Measure, string> = {
  WAIT_SCREEN: "รอคัดกรอง",
  SCREEN: "คัดกรอง",
  WAIT_DOCTOR: "รอพบแพทย์",
  WAIT_DOCTOR_LAB: "รอพบแพทย์ มีแล็บ",
  WAIT_DOCTOR_NOLAB: "รอพบแพทย์ ไม่มีแล็บ",
  DOCTOR: "พบแพทย์",
  LAB: "แล็บ",
  XRAY: "เอกซเรย์",
  WAIT_DRUG: "รอยาหลังพบแพทย์",
  DRUG: "ห้องยาจัดยา",
  TOTAL: "เวลารวม",
};
/** จุดเริ่ม→จุดจบของแต่ละขั้นตอน (HOSxP ไม่เก็บเวลาอ่านผลเอกซเรย์ จึงวัดถึงรังสีรับงาน) ; \n = ขึ้นบรรทัดใหม่ */
export const STAGE_SPAN: Record<Measure, string> = {
  WAIT_SCREEN: "ลงทะเบียนเสร็จ→เริ่มคัดกรอง\nER: ถึงเริ่มบริการ ER (ไม่มีใช้เวลา triage)",
  SCREEN: "รวมเวลาคัดกรองทุกรอบ",
  WAIT_DOCTOR: "จบคัดกรองรอบแรก→เริ่มพบแพทย์\nER: นับจากเริ่มบริการ ER",
  WAIT_DOCTOR_LAB: "เฉพาะครั้งที่มีใบสั่งแล็บ",
  WAIT_DOCTOR_NOLAB: "เฉพาะครั้งที่ไม่มีใบสั่งแล็บ",
  DOCTOR: "รวมเวลาพบแพทย์ทุกรอบ",
  LAB: "สั่งแล็บ→รายงานผล",
  XRAY: "ขอเอกซเรย์→รังสีรับงาน",
  WAIT_DRUG: "จบพบแพทย์รอบสุดท้าย→จ่ายยา\nไม่มียาหรือส่งยาถึงบ้าน = 0 นาที นับรวมในค่าเฉลี่ย",
  DRUG: "คีย์ใบสั่งยา→จ่ายยา\nส่งยาถึงบ้าน = 0 นาที",
  TOTAL: "ลงทะเบียนเสร็จ→จ่ายยา\nไม่มียา = ถึงจบพบแพทย์ ; ส่งยาถึงบ้าน = ถึงจบพบแพทย์รอบสุดท้าย",
};
/** สีผูกกับขั้นตอน (ไม่ใช่อันดับ) ของกราฟเส้นรายเดือน ; DRUG ไม่อยู่ในกราฟ (สีครบ 7 แล้ว) */
export const STAGE_COLOR: Record<Stage, string> = {
  WAIT_SCREEN: "--chart-1",
  SCREEN: "--chart-2",
  WAIT_DOCTOR: "--chart-3",
  DOCTOR: "--chart-4",
  LAB: "--chart-5",
  XRAY: "--chart-6",
  WAIT_DRUG: "--chart-7",
  DRUG: "--chart-other",
  TOTAL: "--accent-text",
};
/** ovst_service_time มีตั้งแต่ พ.ย. 2567 ปีงบก่อนนี้ไม่มีเวลารายขั้นตอน */
export const FIRST_FY = 2568;

/** ผู้ส่งยาถึงบ้าน (carrier ของ MONTH_SQL) ; "" = ไม่ส่งยา ; ลำดับ = ลำดับกลุ่มในหน้า */
export const CARRIERS = ["post", "rider", "other", "unknown", ""] as const;
export type Carrier = (typeof CARRIERS)[number];

/** แถวจาก SQL ต่อ (วันรับบริการ, แผนกหลัก, นัด, มีใบสั่งแล็บ, มีบันทึกจ่ายยา, ผู้ส่งยา, ขั้นตอน) ; sec = ผลรวมวินาทีของ n visit ที่วัดได้ */
export type RawRow = { date: string; dep: string; appt: boolean; lab: boolean; rx: boolean; carrier: Carrier; stage: Stage | "VISITS"; n: number; sec: number };

/** ผลรวมที่บวกกันได้: เฉลี่ย = sec ÷ n ; สัดส่วนที่วัดได้ = n ÷ visits (ค่าย่อย = ÷ visit ของกลุ่มนั้น ดู baseVisits) */
export type Agg = { visits: number; lab_visits: number; n: Record<Measure, number>; sec: Record<Measure, number> };

export type DepAgg = { code: string; name: string; agg: Agg };

/** response ของ GET /api/opd/overview?fy=<ปีงบ พ.ศ.> */
export type OverviewResponse = {
  fy: number;
  /** 12 เดือนของปีงบ YYYY-MM (ต.ค.→ก.ย.) */
  months: string[];
  /** วันรับบริการแรก/สุดท้ายที่อ่าน (ปีงบปัจจุบันจบที่วันนี้) ISO */
  start: string;
  through: string;
  total: Agg;
  /** 30 วันสุดท้ายของช่วงที่อ่าน (ไม่ย้อนก่อนต้นปีงบ) */
  last30: { from: string; agg: Agg };
  /** ต่อเดือนตาม months ; null = เดือนที่ยังไม่ถึง */
  by_month: (Agg | null)[];
  appt: Agg;
  walkin: Agg;
  /** 10 แผนกที่มี visit มากที่สุด */
  deps: DepAgg[];
  /** มีเดือนที่ cache สั้น (เดือนนี้/เดือนก่อน) ปุ่มดึงใหม่จึงมีผล */
  live: boolean;
  /** เวลาที่ดึงจาก HOSxP ของเดือนที่เก่าที่สุดในกลุ่มที่ยังเปลี่ยนได้ (ISO UTC) */
  computed_at: string;
};

/** response ของ GET /api/opd/overview?fy=&compare=1 (โหลดหลังส่วนหลัก) */
export type CompareResponse = {
  fy: number;
  /** ปีงบที่เลือกและ 2 ปีก่อน (ไม่ก่อน FIRST_FY) เรียงเก่า→ใหม่ */
  years: { fy: number; start: string; end: string; agg: Agg }[];
  /** ปีงบก่อนถึงวันเดียวกันของปีก่อน (ปีงบที่จบแล้ว = ทั้งปี) ; null = ไม่มีปีงบก่อน */
  prev_same: { end: string; agg: Agg; appt: number } | null;
};

const pad2 = (n: number) => String(n).padStart(2, "0");
const zero = () => Object.fromEntries(MEASURES.map((s) => [s, 0])) as Record<Measure, number>;
export const emptyAgg = (): Agg => ({ visits: 0, lab_visits: 0, n: zero(), sec: zero() });

/** บวกแถวเข้า agg (แก้ agg เดิม) */
export function addRow(agg: Agg, r: RawRow): Agg {
  if (r.stage === "VISITS") {
    agg.visits += r.n;
    if (r.lab) agg.lab_visits += r.n;
    return agg;
  }
  for (const s of r.stage === "WAIT_DOCTOR" ? [r.stage, WAIT_SPLIT[r.lab ? 0 : 1]] : [r.stage]) {
    agg.n[s] += r.n;
    agg.sec[s] += r.sec;
  }
  return agg;
}

export const aggregate = (rows: RawRow[]) => rows.reduce(addRow, emptyAgg());

/** เฉลี่ยเป็นนาที ; ไม่มี visit ที่วัดได้ = null */
export const avgMin = (a: Agg, s: Measure) => (a.n[s] ? a.sec[s] / a.n[s] / 60 : null);
/** ตัวหารของ coverage: visit ทั้งหมด หรือของกลุ่มมี/ไม่มีแล็บ */
export const baseVisits = (a: Agg, s: Measure) => (s === "WAIT_DOCTOR_LAB" ? a.lab_visits : s === "WAIT_DOCTOR_NOLAB" ? a.visits - a.lab_visits : a.visits);
/** สัดส่วน visit ที่วัดขั้นตอนนี้ได้ (0..1) ; ไม่มี visit = null */
export const coverage = (a: Agg, s: Measure) => (baseVisits(a, s) ? a.n[s] / baseVisits(a, s) : null);

/** 12 เดือนของปีงบ พ.ศ. (ปีงบ 2570 = 2026-10..2027-09) */
export function fiscalMonths(fy: number): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = ((9 + i) % 12) + 1;
    return `${m >= 10 ? fy - 544 : fy - 543}-${pad2(m)}`;
  });
}

/** เดือนก่อนหน้าของ YYYY-MM */
export function prevMonth(month: string): string {
  const y = +month.slice(0, 4), m = +month.slice(5, 7);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad2(m - 1)}`;
}

export type MonthRange = { month: string; start: string; end: string; live: boolean };

/** ช่วงวันที่ loadMonth อ่านของเดือนหนึ่ง (เดือนปัจจุบันตัดที่วันนี้) ; live = เดือนนี้หรือเดือนก่อน (cache สั้น)
 *  ทุกทางที่อ่านเดือนต้องผ่านตัวนี้ cache key จึงตรงกัน */
function monthRange(month: string, today: string): MonthRange {
  const last = `${month}-${pad2(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate())}`;
  return { month, start: `${month}-01`, end: last < today ? last : today, live: month >= prevMonth(today.slice(0, 7)) };
}

/** ช่วงวันของแต่ละเดือนในปีงบที่เริ่มแล้ว */
export const monthRanges = (fy: number, today: string): MonthRange[] =>
  fiscalMonths(fy)
    .filter((m) => m <= today.slice(0, 7))
    .map((m) => monthRange(m, today));

/** เดือนปฏิทินที่ช่วง start..end แตะ (end ไม่เกินวันนี้) */
export function spanMonths(start: string, end: string, today: string): MonthRange[] {
  const out: MonthRange[] = [];
  for (let m = start.slice(0, 7); m <= end.slice(0, 7); m = addDays(`${m}-01`, 32).slice(0, 7)) out.push(monthRange(m, today));
  return out;
}

/** ISO ± วัน */
export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** วันเดียวกันของปีก่อน (29 ก.พ. → 28 ก.พ.) */
export function sameDayLastYear(iso: string): string {
  const md = iso.slice(5, 10);
  return `${+iso.slice(0, 4) - 1}-${md === "02-29" ? "02-28" : md}`;
}

/** ปีงบที่ใช้เทียบ: ปีที่เลือกและ 2 ปีก่อน ที่ไม่ก่อน FIRST_FY เรียงเก่า→ใหม่ */
export const compareYears = (fy: number) => [fy - 2, fy - 1, fy].filter((y) => y >= FIRST_FY);

/** ตัดรหัสนำหน้า "053-คลินิกพรีเมียม" → "คลินิกพรีเมียม" */
export const depLabel = (name: string) => name.replace(/^\d{3}\s*-\s*/, "") || name;

/** ส่วนหลักของหน้า จากแถวรายวันของปีงบ (ทุกเดือนที่อ่าน) */
export function buildOverview(
  rows: RawRow[],
  opts: { fy: number; start: string; through: string; depName: (code: string) => string },
): Omit<OverviewResponse, "live" | "computed_at"> {
  const months = fiscalMonths(opts.fy);
  const last = opts.through.slice(0, 7);
  const from = addDays(opts.through, -29) < opts.start ? opts.start : addDays(opts.through, -29);
  const byMonth = new Map(months.filter((m) => m <= last).map((m) => [m, emptyAgg()]));
  const total = emptyAgg(), recent = emptyAgg(), appt = emptyAgg(), walkin = emptyAgg();
  const deps = new Map<string, Agg>();
  for (const r of rows) {
    addRow(total, r);
    const m = byMonth.get(r.date.slice(0, 7));
    if (m) addRow(m, r);
    if (r.date >= from) addRow(recent, r);
    addRow(r.appt ? appt : walkin, r);
    let d = deps.get(r.dep);
    if (!d) deps.set(r.dep, (d = emptyAgg()));
    addRow(d, r);
  }
  return {
    fy: opts.fy,
    months,
    start: opts.start,
    through: opts.through,
    total,
    last30: { from, agg: recent },
    by_month: months.map((m) => byMonth.get(m) ?? null),
    appt,
    walkin,
    deps: [...deps]
      .sort(([a, x], [b, y]) => y.visits - x.visits || a.localeCompare(b))
      .slice(0, 10)
      .map(([code, agg]) => ({ code, name: code ? depLabel(opts.depName(code)) : "ไม่ระบุ", agg })),
  };
}

/** ตารางรายวัน: ช่วงยาวสุด (วัน รวมวันแรกและวันสุดท้าย) */
export const DAILY_MAX_DAYS = 90;
/** วันแรกที่เลือกได้ = ต้นปีงบ FIRST_FY */
export const DAILY_MIN_DATE = `${FIRST_FY - 544}-10-01`;

export type DayAgg = { date: string; agg: Agg; appt: number };

/** response ของ GET /api/opd/overview?start=&end= ; days ครบทุกวันของช่วง (วันที่ไม่มี visit = 0) เรียงเก่า→ใหม่ */
export type DailyResponse = { start: string; end: string; days: DayAgg[]; total: DayAgg; groups: GroupData };

/** แถวรายวันของช่วง start..end (แถวนอกช่วงไม่นับ) ; total.date = "" */
export function buildDaily(rows: RawRow[], start: string, end: string): Omit<DailyResponse, "start" | "end" | "groups"> {
  const byDate = new Map<string, DayAgg>();
  for (let d = start; d <= end; d = addDays(d, 1)) byDate.set(d, { date: d, agg: emptyAgg(), appt: 0 });
  const total: DayAgg = { date: "", agg: emptyAgg(), appt: 0 };
  for (const r of rows) {
    const day = byDate.get(r.date);
    if (!day) continue;
    for (const x of [day, total]) {
      addRow(x.agg, r);
      if (r.appt && r.stage === "VISITS") x.appt += r.n;
    }
  }
  return { days: [...byDate.values()], total };
}

/* ---------- เวลารวมแยกกลุ่ม มี/ไม่มี Lab, มี/ไม่มีบันทึกจ่ายยา และผู้ส่งยาถึงบ้าน ---------- */

export type GroupBy = "lab" | "rx" | "carrier";
/** แถวย่อของช่วงรายวัน (ส่งให้หน้ากรองแผนกเองโดยไม่ยิงใหม่) เฉพาะขั้นตอน TOTAL
 *  [ลำดับวันในช่วง, ลำดับใน deps, มีใบสั่งแล็บ, มีบันทึกจ่ายยา, ลำดับใน CARRIERS, ครั้ง, เวลารวมวัดได้ (ครั้ง), ผลรวมวินาที] */
export type GroupRow = [day: number, dep: number, lab: 0 | 1, rx: 0 | 1, carrier: number, visits: number, n: number, sec: number];
/** deps เรียงตามครั้งมากไปน้อย ; แผนกว่าง = code "-" */
export type GroupData = { deps: { code: string; name: string }[]; rows: GroupRow[] };

export function buildGroups(rows: RawRow[], start: string, end: string, depName: (code: string) => string): GroupData {
  const days = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
  const acc = new Map<string, { day: number; dep: string; lab: 0 | 1; rx: 0 | 1; carrier: number; visits: number; n: number; sec: number }>();
  const depVisits = new Map<string, number>();
  for (const r of rows) {
    if (r.stage !== "VISITS" && r.stage !== "TOTAL") continue;
    const day = Math.round((Date.parse(r.date) - Date.parse(start)) / 86_400_000);
    if (day < 0 || day >= days) continue;
    const dep = r.dep || "-";
    const carrier = CARRIERS.indexOf(r.carrier);
    const key = `${day}|${dep}|${+r.lab}|${+r.rx}|${carrier}`;
    let g = acc.get(key);
    if (!g) acc.set(key, (g = { day, dep, lab: r.lab ? 1 : 0, rx: r.rx ? 1 : 0, carrier, visits: 0, n: 0, sec: 0 }));
    if (r.stage === "VISITS") {
      g.visits += r.n;
      depVisits.set(dep, (depVisits.get(dep) ?? 0) + r.n);
    } else {
      g.n += r.n;
      g.sec += r.sec;
    }
  }
  const codes = [...depVisits].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([c]) => c);
  const idx = new Map(codes.map((c, i) => [c, i]));
  return {
    deps: codes.map((code) => ({ code, name: code === "-" ? "ไม่ระบุ" : depLabel(depName(code)) })),
    // แถวที่มีแต่ TOTAL โดยไม่มี VISITS เกิดไม่ได้ (ทุก visit มีแถว VISITS) จึงข้ามแผนกที่ไม่อยู่ใน idx
    rows: [...acc.values()].flatMap((g) => (idx.has(g.dep) ? [[g.day, idx.get(g.dep)!, g.lab, g.rx, g.carrier, g.visits, g.n, g.sec] as GroupRow] : [])),
  };
}

/** Agg ต่อกลุ่ม ([มี, ไม่มี] หรือตามลำดับ CARRIERS) ที่มีแค่ visits และ TOTAL (ใช้ avgMin/coverage ของ TOTAL ได้) */
export type GroupAggs = Agg[];

/** รวมแถวย่อเป็นรายวัน รวมทั้งช่วง และรายแผนก ; deps = code ที่เลือก (ว่าง = ทุกแผนก) */
export function groupView(g: GroupData, days: number, by: GroupBy, deps: string[]) {
  const pick = deps.length ? new Set(deps) : null;
  const size = by === "carrier" ? CARRIERS.length : 2;
  const aggs = (): GroupAggs => Array.from({ length: size }, emptyAgg);
  const byDay = Array.from({ length: days }, aggs);
  const total = aggs();
  const byDep = g.deps.map((d) => ({ ...d, agg: aggs() }));
  for (const [day, dep, lab, rx, carrier, visits, n, sec] of g.rows) {
    if (pick && !pick.has(g.deps[dep].code)) continue;
    const i = by === "carrier" ? carrier : (by === "lab" ? lab : rx) ? 0 : 1;
    for (const p of [byDay[day], total, byDep[dep].agg]) {
      if (!p) continue;
      p[i].visits += visits;
      p[i].n.TOTAL += n;
      p[i].sec.TOTAL += sec;
    }
  }
  return { days: byDay, total, deps: byDep.filter((d) => d.agg.some((a) => a.visits > 0)) };
}
