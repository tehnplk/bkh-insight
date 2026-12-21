// ภาพรวมผู้ป่วยใน (/ipd/overview) แบบ pure
// ไม่มี import ค่า จึงใช้ได้ทั้ง route, หน้า (client) และ overview.test.mjs

/** ผลรวมต่อ (เดือนจำหน่าย, ward, กองทุน) จาก ipt */
export type OverviewRow = {
  month: string;
  ward: string;
  ward_name: string;
  fund: string;
  /** Home ward: ผู้ป่วยอยู่บ้าน ไม่นับในวันนอนเฉลี่ยเมื่อมี ward อื่นรวมอยู่ด้วย */
  home: boolean;
  n: number;
  adjrw_sum: number;
  /** จำนวนรายที่มี AdjRW > 0 (จัดกลุ่ม DRG แล้ว) ตัวหารของ CMI */
  adjrw_n: number;
  los_sum: number;
  deaths: number;
  /** AN ที่เคยอยู่เตียง Semi ICU ; ในนั้นที่ใช้ High flow ; High flow ที่ไม่ได้อยู่ Semi ICU */
  semi_n: number;
  hf_semi_n: number;
  hf_other_n: number;
  /** จำหน่ายของ Semi ICU (semi_*) และ High flow ทั้งหมด (hf_* = ใน + นอก Semi ICU) : เสียชีวิต / ส่งต่อ / กลับบ้าน (อื่นๆ = รวม − สามค่านี้) */
  semi_dead: number;
  semi_refer: number;
  semi_home: number;
  hf_dead: number;
  hf_refer: number;
  hf_home: number;
};

/** response ของ GET /api/ipd/overview?fy=<ปีงบ พ.ศ.> หรือ ?start=&end= (ช่วงวันที่จำหน่าย ISO) */
export type OverviewResponse = {
  /** ปีงบที่เลือก ; null = โหมดช่วงวันที่ */
  fy: number | null;
  /** ช่วงวันที่จำหน่ายที่เลือก ; null = โหมดปีงบ */
  range: { start: string; end: string } | null;
  /** โหมดปีงบ: 12 เดือนของปีงบ (ต.ค.→ก.ย.) ; โหมดช่วง: เดือนที่ช่วงครอบ ; YYYY-MM */
  months: string[];
  /** วันจำหน่ายสุดท้ายที่อ่าน (ปีงบปัจจุบัน = วันนี้) ISO */
  through: string;
  rows: OverviewRow[];
  /** ปีงบก่อนทั้งปี (กราฟเทียบ) ; โหมดช่วง = ช่วงเดียวกันปีก่อน (sameDayLastYear ทั้งสองปลาย) */
  prev: OverviewRow[];
  /** ปีงบก่อนถึงวันเดียวกันของปีก่อน (ตัวเลขเทียบช่วงเดียวกัน) ; null = เท่ากับ prev (ปีงบที่จบแล้ว) */
  prev_same: OverviewRow[] | null;
  funds: { code: string; name: string }[];
  /** เวลาที่ดึงจาก HOSxP ของปีงบที่เลือก (ISO UTC) */
  fetched_at: string;
  /** ชื่อโรงพยาบาล (opdconfig) ใช้ในหัวรายงานตอนพิมพ์และ Excel ; "" = ไม่พบ */
  hospital: string;
};

export type Stat = {
  n: number;
  adjrw: number;
  adjrwN: number;
  deaths: number;
  /** วันนอนรวมและจำนวนรายที่ใช้คิดวันนอนเฉลี่ย */
  los: number;
  losN: number;
  /** วันนอนเฉลี่ยไม่รวม Home ward (มีทั้ง Home ward และ ward อื่น) */
  homeExcluded: boolean;
  semi: number;
  hfSemi: number;
  hfOther: number;
  semiDead: number;
  semiRefer: number;
  semiHome: number;
  hfDead: number;
  hfRefer: number;
  hfHome: number;
};

/** เดือนที่จัดกลุ่ม DRG ไม่ถึงสัดส่วนนี้ = ยังไม่ครบ (เดือนก่อนๆ ≥ 99%) */
export const GROUPED_MIN = 0.9;

const pad2 = (n: number) => String(n).padStart(2, "0");
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** 12 เดือนของปีงบ พ.ศ. (ปีงบ 2569 = 2025-10..2026-09) */
export function fiscalMonths(fy: number): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = ((9 + i) % 12) + 1;
    return `${m >= 10 ? fy - 544 : fy - 543}-${pad2(m)}`;
  });
}

/** วันเดียวกันของปีก่อน (29 ก.พ. → 28 ก.พ.) */
export function sameDayLastYear(iso: string): string {
  const md = iso.slice(5, 10);
  return `${+iso.slice(0, 4) - 1}-${md === "02-29" ? "02-28" : md}`;
}

/** ช่วงวันที่จำหน่ายยาวสุดที่เลือกได้ (วัน รวมวันแรกและวันสุดท้าย) ; ipt ไม่ล็อก HOSxP จึงยอมได้ทั้งปี */
export const RANGE_MAX_DAYS = 366;

/** เดือนที่ช่วง start..end ครอบ (YYYY-MM เรียงจากเก่า) */
export function rangeMonths(start: string, end: string): string[] {
  const out: string[] = [];
  let y = +start.slice(0, 4);
  let m = +start.slice(5, 7);
  while (`${y}-${pad2(m)}` <= end.slice(0, 7)) {
    out.push(`${y}-${pad2(m)}`);
    if (++m > 12) [y, m] = [y + 1, 1];
  }
  return out;
}

/** วันที่ที่ช่วงครอบในเดือนที่ไม่เต็มเดือน เช่น "10–31" หรือ "5" ; เต็มเดือน = null */
export function partialDays(month: string, start: string, end: string): string | null {
  const last = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
  const from = start.slice(0, 7) === month ? +start.slice(8, 10) : 1;
  const to = end.slice(0, 7) === month ? +end.slice(8, 10) : last;
  if (from === 1 && to === last) return null;
  return from === to ? String(from) : `${from}–${to}`;
}

export function stat(rows: OverviewRow[]): Stat {
  const s = { n: 0, adjrw: 0, adjrwN: 0, deaths: 0, los: 0, losN: 0, homeLos: 0, homeN: 0, semi: 0, hfSemi: 0, hfOther: 0, semiDead: 0, semiRefer: 0, semiHome: 0, hfDead: 0, hfRefer: 0, hfHome: 0 };
  for (const r of rows) {
    s.n += r.n;
    s.semi += r.semi_n;
    s.hfSemi += r.hf_semi_n;
    s.hfOther += r.hf_other_n;
    s.semiDead += r.semi_dead;
    s.semiRefer += r.semi_refer;
    s.semiHome += r.semi_home;
    s.hfDead += r.hf_dead;
    s.hfRefer += r.hf_refer;
    s.hfHome += r.hf_home;
    s.adjrw += r.adjrw_sum;
    s.adjrwN += r.adjrw_n;
    s.deaths += r.deaths;
    if (r.home) {
      s.homeLos += r.los_sum;
      s.homeN += r.n;
    } else {
      s.los += r.los_sum;
      s.losN += r.n;
    }
  }
  const onlyHome = s.losN === 0;
  return {
    n: s.n,
    adjrw: round4(s.adjrw),
    adjrwN: s.adjrwN,
    deaths: s.deaths,
    los: onlyHome ? s.homeLos : s.los,
    losN: onlyHome ? s.homeN : s.losN,
    homeExcluded: !onlyHome && s.homeN > 0,
    semi: s.semi,
    hfSemi: s.hfSemi,
    hfOther: s.hfOther,
    semiDead: s.semiDead,
    semiRefer: s.semiRefer,
    semiHome: s.semiHome,
    hfDead: s.hfDead,
    hfRefer: s.hfRefer,
    hfHome: s.hfHome,
  };
}

/** CMI = Sum AdjRW ÷ รายที่มี AdjRW (ไม่ใช่ ÷ ทุกราย เพราะรายที่ยังไม่จัดกลุ่มจะดึง CMI ลง) */
export const cmi = (s: Stat) => (s.adjrwN ? s.adjrw / s.adjrwN : null);
export const avgLos = (s: Stat) => (s.losN ? s.los / s.losN : null);
export const deathRate = (s: Stat) => (s.n ? (s.deaths / s.n) * 100 : null);

/** % เปลี่ยนแปลง (kind "pct") หรือผลต่าง (kind "diff" เช่น อัตราตายเป็นจุด %) ; เทียบไม่ได้ = null */
export function change(cur: number | null, prev: number | null, kind: "pct" | "diff" = "pct"): number | null {
  if (cur === null || prev === null) return null;
  if (kind === "diff") return cur - prev;
  return prev ? ((cur - prev) / prev) * 100 : null;
}

/** "a,b" → ["a","b"] (ค่าว่างตัดทิ้ง) */
export const parseList = (raw: string | null | undefined) => (raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : []);

/** เลือกเฉพาะกองทุน/ward ที่ระบุ (รายการว่าง = ทั้งหมด) */
export function select(rows: OverviewRow[], funds: string[], wards: string[]): OverviewRow[] {
  const f = funds.length ? new Set(funds) : null;
  const w = wards.length ? new Set(wards) : null;
  return rows.filter((r) => (!f || f.has(r.fund)) && (!w || w.has(r.ward)));
}

export type Ward = { code: string; name: string; home: boolean; color: string };

/**
 * ward ที่มีในปีงบ เรียงตามรหัส สีผูกกับ ward (ไม่ใช่อันดับ) จึงไม่เปลี่ยนตามกองทุน/ward ที่เลือก
 * shortcut: ward ที่ 8 ขึ้นไปและ Home ward ใช้ --chart-other ร่วมกัน ถ้าเปิด ward เกิน 7 ให้รวมเป็น "อื่นๆ"
 */
export function wardList(rows: OverviewRow[]): Ward[] {
  const byCode = new Map<string, { name: string; home: boolean }>();
  for (const r of rows) if (!byCode.has(r.ward)) byCode.set(r.ward, { name: r.ward_name, home: r.home });
  let slot = 0;
  return [...byCode]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, w]) => ({ code, ...w, color: !w.home && slot < 7 ? `--chart-${++slot}` : "--chart-other" }));
}

/** ตัดค่าที่ไม่มีในปีงบนี้ทิ้ง (ค่าที่จำไว้จากปีงบอื่น) ; เลือกครบทุกค่า = [] (ทั้งหมด) เรียงตาม all */
export function keepKnown(selected: string[], all: string[]): string[] {
  const want = new Set(selected);
  const kept = all.filter((v) => want.has(v));
  return kept.length === all.length ? [] : kept;
}

/** คลิกแท่ง ward: สลับ ward นั้นในชุดที่เลือก ([] = ทุก ward) ; เอาออกจนหมดหรือเลือกครบ = [] */
export function toggleWard(selected: string[], code: string, all: string[]): string[] {
  const cur = selected.length ? selected : all;
  const next = cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code];
  return next.length ? keepKnown(next, all) : [];
}

export type MonthPoint = { month: string; cur: Stat | null; prev: Stat | null };
export type WardStat = Ward & { stat: Stat; selected: boolean };
export type OverviewView = {
  /** 12 เดือน: cur = null เดือนที่ยังไม่ถึง ; prev = null ทุกเดือนเมื่อไม่มีข้อมูลปีงบก่อน */
  months: MonthPoint[];
  /** ปีงบนี้ถึงวันนี้ เทียบปีงบก่อนช่วงเดียวกัน (prev = null เมื่อไม่มีข้อมูลปีงบก่อน) */
  kpi: { cur: Stat; prev: Stat | null };
  /** เดือนที่ยังจัดกลุ่ม DRG ไม่ครบ (pending = สัดส่วนที่ยังไม่มี AdjRW) */
  incomplete: { month: string; pending: number }[];
  /** ทุก ward ของปีงบตามกองทุนที่เลือก เรียง Sum AdjRW มากไปน้อย selected = อยู่ในชุดที่เลือก */
  wards: WardStat[];
};

function byMonth(rows: OverviewRow[]): Map<string, OverviewRow[]> {
  const out = new Map<string, OverviewRow[]>();
  for (const r of rows) out.set(r.month, [...(out.get(r.month) ?? []), r]);
  return out;
}

/** ทุกตัวเลขของหน้าจากก้อนเดียวของ API ตามกองทุน/ward ที่เลือก (รายการว่าง = ทั้งหมด) */
export function buildView(data: OverviewResponse, funds: string[], wards: string[]): OverviewView {
  const all = wardList(data.rows);
  const sel = keepKnown(wards, all.map((w) => w.code));
  const cur = select(data.rows, funds, sel);
  const prev = select(data.prev, funds, sel);
  const hasPrev = data.prev.length > 0;
  const curBy = byMonth(cur);
  const prevBy = byMonth(prev);
  const last = data.through.slice(0, 7);

  const months = data.months.map((month) => ({
    month,
    cur: month <= last ? stat(curBy.get(month) ?? []) : null,
    prev: hasPrev ? stat(prevBy.get(`${+month.slice(0, 4) - 1}${month.slice(4)}`) ?? []) : null,
  }));

  const fundRows = select(data.rows, funds, []);
  const wardStats = all
    .map((w) => ({ ...w, stat: stat(fundRows.filter((r) => r.ward === w.code)), selected: !sel.length || sel.includes(w.code) }))
    .sort((a, b) => b.stat.adjrw - a.stat.adjrw || a.code.localeCompare(b.code));

  return {
    months,
    kpi: { cur: stat(cur), prev: hasPrev ? stat(data.prev_same ? select(data.prev_same, funds, sel) : prev) : null },
    incomplete: months.flatMap(({ month, cur: s }) => (s && s.n && s.adjrwN / s.n < GROUPED_MIN ? [{ month, pending: 1 - s.adjrwN / s.n }] : [])),
    wards: wardStats,
  };
}

/**
 * ลำดับแถวของตาราง Sum AdjRW รายเดือนแยกแผนก ตามไฟล์ Excel ของโรงพยาบาล
 * "วิเคราะห์ข้อมูล SumAdjRw รายเดือนปีงบประมาณ … แยกแผนกบริการ" ; รหัสจากตาราง ward ของ HOSxP
 * จับด้วยรหัสก่อน รหัสไม่พบในข้อมูลจึงจับด้วยคำในชื่อ ward ; general = แถวที่รวมเป็น "รวม ward ทั่วไป"
 */
export const WARD_LAYOUT = {
  general: [
    { code: "01", name: "ชาย" },
    { code: "02", name: "หญิง" },
    { code: "06", name: "พิเศษ" },
  ],
  others: [
    { code: "03", name: "แม่และเด็ก" },
    { code: "04", name: "สูติ" },
    { code: "16", name: "ตา" },
    { code: "17", name: "home" },
    { code: "18", name: "แพทย์แผนไทย" },
    { code: "19", name: "มินิธัญญารักษ์" },
  ],
};
export const GENERAL_LABEL = "รวม ward ทั่วไป";
export const TOTAL_LABEL = "รวม AdjRW ทุกแผนก";

export type MatrixRow = {
  key: string;
  label: string;
  kind: "ward" | "subtotal" | "total";
  /** Sum AdjRW ต่อเดือนของปีงบ ; null = เดือนที่ยังไม่ถึง หรือไม่มีผู้ป่วยจำหน่าย (ช่องว่าง ไม่ใช่ 0) */
  values: (number | null)[];
  /** รวมปีงบ ; null = ไม่มีผู้ป่วยจำหน่ายทั้งปีงบ */
  total: number | null;
};

/** จัด ward ตาม WARD_LAYOUT: [ward ทั่วไป, ward อื่นตามลำดับ (ที่ไม่อยู่ในรายการต่อท้ายตามรหัส)] */
function layoutWards(wards: Ward[]): [Ward[], Ward[]] {
  const left = new Map(wards.map((w) => [w.code, w]));
  const pick = (slots: { code: string; name: string }[]) => {
    const found: (Ward | undefined)[] = slots.map((s) => left.get(s.code));
    found.forEach((w) => w && left.delete(w.code));
    return slots.flatMap((s, i) => {
      const w = found[i] ?? [...left.values()].find((x) => x.name.toLowerCase().includes(s.name.toLowerCase()));
      if (w) left.delete(w.code);
      return w ? [w] : [];
    });
  };
  const general = pick(WARD_LAYOUT.general);
  const others = pick(WARD_LAYOUT.others);
  return [general, [...others, ...left.values()]];
}

/** ตาราง Sum AdjRW แถว = ward ที่เลือก คอลัมน์ = เดือนของ data.months + รวม พร้อมแถวรวม ward ทั่วไป และรวมทุกแผนก */
export function adjrwMatrix(data: OverviewResponse, funds: string[], wards: string[]): MatrixRow[] {
  const all = wardList(data.rows);
  const sel = keepKnown(wards, all.map((w) => w.code));
  const rows = select(data.rows, funds, sel);
  const last = data.through.slice(0, 7);
  const line = (key: string, label: string, kind: MatrixRow["kind"], codes: Set<string>): MatrixRow => {
    const values = data.months.map((month) => {
      if (month > last) return null;
      const s = stat(rows.filter((r) => r.month === month && codes.has(r.ward)));
      return s.n ? s.adjrw : null;
    });
    const s = stat(rows.filter((r) => codes.has(r.ward)));
    return { key, label, kind, values, total: s.n ? s.adjrw : null };
  };
  const chosen = all.filter((w) => !sel.length || sel.includes(w.code));
  const [general, others] = layoutWards(chosen);
  const wardLine = (w: Ward) => line(w.code, w.name, "ward", new Set([w.code]));
  return chosen.length
    ? [
        ...general.map(wardLine),
        ...(general.length ? [line("general", GENERAL_LABEL, "subtotal", new Set(general.map((w) => w.code)))] : []),
        ...others.map(wardLine),
        line("total", TOTAL_LABEL, "total", new Set(chosen.map((w) => w.code))),
      ]
    : [];
}

/* ---------- บทสรุปอัตโนมัติ (ส่วน "วิเคราะห์ข้อมูล จากกราฟ") ---------- */

const nf = (d: number) => new Intl.NumberFormat("th-TH", { minimumFractionDigits: d, maximumFractionDigits: d });
/** รูปแบบตัวเลขของหน้า (วันนอน/% 1 ตำแหน่ง, AdjRW 2, CMI 4) ใช้ทั้งหน้าและบทสรุป */
export const f1 = nf(1), f2 = nf(2), f4 = nf(4);
/** เท่ากับ formatCount ของ @/lib/number-format (ไฟล์นี้ import ค่าไม่ได้) */
const count = (n: number) => nf(0).format(n);
// shortcut: สำเนา THAI_MONTHS_SHORT ของ @/lib/thai-date เพราะไฟล์นี้ import ค่าไม่ได้ ; ถ้า test อ่าน alias ได้ให้ import แทน
const MONTHS_SHORT = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const monthText = (m: string) => `${MONTHS_SHORT[+m.slice(5, 7) - 1]} ${+m.slice(0, 4) + 543}`;
const dateText = (iso: string) => `${+iso.slice(8, 10)} ${monthText(iso)}`;
const monthsText = (a: string, b: string) =>
  a === b ? monthText(a) : a.slice(0, 4) === b.slice(0, 4) ? `${MONTHS_SHORT[+a.slice(5, 7) - 1]}–${monthText(b)}` : `${monthText(a)}–${monthText(b)}`;
const lastDay = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
const cmiStr = (n: number | null) => (n === null ? "–" : f4.format(n));
/** +12.34 / −12.34 (U+2212) */
const signed = (n: number, fmt: (a: number) => string) => {
  const s = fmt(Math.abs(n));
  return /[1-9]/.test(s) ? `${n < 0 ? "−" : "+"}${s}` : s;
};
const dir = (pct: number) => (Math.abs(pct) < 0.05 ? "เท่าเดิม" : `${pct > 0 ? "เพิ่มขึ้น" : "ลดลง"} ${f1.format(Math.abs(pct))}%`);
/** " ลดลง 22.0% (จาก 1,953)" ; เทียบไม่ได้ = "" */
function vs(cur: number | null, prev: number | null, fmt: (n: number) => string) {
  const c = change(cur, prev);
  return c === null ? "" : ` ${dir(c)} (จาก ${fmt(prev!)})`;
}

/**
 * บทสรุปจากตัวเลขของหน้า (กองทุน/หอที่เลือก) เป็นย่อหน้า ; ข้อเท็จจริงเท่านั้น ไม่อ้างสาเหตุ
 * ช่วงที่เทียบ: ปีงบ = เดือนที่จบแล้ว เทียบเดือนเดียวกันของปีงบก่อน (ไม่มีเดือนที่จบ = ทั้งที่มี เทียบ prev_same) ; ช่วงวันที่ = ทั้งช่วงเทียบช่วงเดียวกันปีก่อน
 */
export function buildAnalysis(data: OverviewResponse, funds: string[], wards: string[]): string[] {
  const sel = keepKnown(wards, wardList(data.rows).map((w) => w.code));
  const cur = select(data.rows, funds, sel);
  const last = data.through.slice(0, 7);
  const upTo = data.months.filter((m) => m <= last);
  const lastDone = +data.through.slice(8, 10) === lastDay(last);
  const done = data.range ? upTo : upTo.filter((m) => m < last || lastDone);
  const partial = !done.length;
  const months = partial ? upTo : done;
  if (!months.length) return [];
  const inMonths = new Set(months);
  const prevMonths = new Set(months.map((m) => `${+m.slice(0, 4) - 1}${m.slice(4)}`));
  const curRows = cur.filter((r) => inMonths.has(r.month));
  const prevRows = select(partial && data.prev_same ? data.prev_same : data.prev, funds, sel).filter((r) => prevMonths.has(r.month));
  const c = stat(curRows);
  const p = stat(prevRows);
  const hasPrev = p.n > 0;

  const span = monthsText(months[0], months.at(-1)!);
  const period = data.range
    ? `ช่วงวันที่จำหน่าย ${dateText(data.range.start)} – ${dateText(data.range.end)}${hasPrev ? " เทียบกับช่วงเดียวกันปีก่อน" : ""}`
    : `${span}${partial ? ` ถึงวันที่ ${dateText(data.through)}` : ""} (ปีงบ ${data.fy}${partial ? " ยังไม่ครบเดือน" : ""})${hasPrev ? ` เทียบกับช่วงเดียวกันของปีงบ ${data.fy! - 1}` : ""}`;

  // หมายเหตุ: เดือนที่ไม่นำมาเทียบ และรายที่ยังไม่ได้จัดกลุ่ม DRG ในช่วงที่เทียบ
  const notes = upTo.filter((m) => !inMonths.has(m)).map((m) => {
    const s = stat(cur.filter((r) => r.month === m));
    const pending = s.n - s.adjrwN;
    return `ข้อมูล ${monthText(m)} ยังไม่ครบเดือน (ถึง ${dateText(data.through)})${pending > 0 ? ` และยังไม่ได้จัดกลุ่ม DRG ${count(pending)} ราย` : ""} จึงไม่นำมาเทียบ`;
  });
  if (c.n - c.adjrwN > 0) notes.push(`ในช่วงที่เทียบยังไม่ได้จัดกลุ่ม DRG ${count(c.n - c.adjrwN)} ราย (ไม่นับใน CMI)`);
  const note = notes.length ? [`หมายเหตุ: ${notes.join(" ; ")}`] : [];
  if (!c.n) return [`${period}: ไม่มีผู้ป่วยจำหน่าย`, ...note];

  const out: string[] = [];

  // ก. ภาพรวม + เดือนล่าสุดที่ครบเทียบเดือนก่อนหน้า
  let overall = `${period}: จำหน่าย ${count(c.n)} ราย${vs(c.n, p.n, count)}, Sum AdjRW ${f2.format(c.adjrw)}${vs(c.adjrw, p.adjrw, (n) => f2.format(n))}, CMI ${cmiStr(cmi(c))}${vs(cmi(c), cmi(p), cmiStr)}`;
  const full = data.range ? months.filter((m) => !partialDays(m, data.range!.start, data.range!.end)) : done;
  if (full.length >= 2) {
    const [a, b] = full.slice(-2).map((m) => stat(curRows.filter((r) => r.month === m)));
    if (a.n) overall += ` ; ${monthText(full.at(-1)!)} เทียบกับ ${monthText(full.at(-2)!)}: จำหน่าย ${count(b.n)} ราย${vs(b.n, a.n, count)}, Sum AdjRW ${f2.format(b.adjrw)}${vs(b.adjrw, a.adjrw, (n) => f2.format(n))}`;
  }
  out.push(overall);

  const names = new Map([...data.prev, ...data.rows].map((r) => [r.ward, r.ward_name]));
  const codes = [...new Set([...curRows, ...prevRows].map((r) => r.ward))].sort();
  const per = codes.map((code) => ({
    name: names.get(code) ?? code,
    cur: stat(curRows.filter((r) => r.ward === code)),
    prev: stat(prevRows.filter((r) => r.ward === code)),
  }));

  // ข. หอที่ทำให้ Sum AdjRW เปลี่ยนมากสุด
  if (hasPrev && per.length >= 2) {
    const moved = per
      .map((w) => ({ ...w, d: w.cur.adjrw - w.prev.adjrw }))
      .filter((w) => Math.abs(w.d) >= 0.005)
      .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
      .slice(0, 2);
    if (moved.length) {
      const one = (w: (typeof moved)[number]) => `${w.name} ${signed(w.d, (n) => f2.format(n))} (จำหน่าย ${signed(w.cur.n - w.prev.n, count)} ราย)`;
      let text = `หอที่ Sum AdjRW เปลี่ยนมากสุด: ${moved.map(one).join(" รองลงมา ")}`;
      const total = c.adjrw - p.adjrw;
      const top = moved[0];
      const rest = change(c.adjrw - top.cur.adjrw, p.adjrw - top.prev.adjrw);
      if (total && top.d / total >= 0.5 && rest !== null) text += ` ; ถ้าไม่นับ ${top.name} Sum AdjRW ${dir(rest)}`;
      out.push(text);
    }
  }

  // ค. หอเด่น: Sum AdjRW สูงสุด, CMI สูงสุด (≥ 20 ราย), CMI เปลี่ยนเกิน ±0.1 (≥ 20 รายทั้งสองช่วง)
  const here = per.filter((w) => w.cur.n);
  if (here.length >= 2) {
    const big = here.reduce((a, b) => (b.cur.adjrw > a.cur.adjrw ? b : a));
    const parts = [`หอที่ Sum AdjRW สูงสุดคือ ${big.name} ${f2.format(big.cur.adjrw)} (CMI ${cmiStr(cmi(big.cur))}, วันนอนเฉลี่ย ${avgLos(big.cur) === null ? "–" : f1.format(avgLos(big.cur)!)} วัน)`];
    const many = here.filter((w) => w.cur.n >= 20 && cmi(w.cur) !== null);
    if (many.length) {
      const hi = many.reduce((a, b) => (cmi(b.cur)! > cmi(a.cur)! ? b : a));
      parts.push(`หอที่ CMI สูงสุด (หอที่มีตั้งแต่ 20 ราย) คือ ${hi.name} ${cmiStr(cmi(hi.cur))}`);
    }
    const shift = hasPrev
      ? many
          .filter((w) => w.prev.n >= 20 && cmi(w.prev) !== null && Math.abs(cmi(w.cur)! - cmi(w.prev)!) > 0.1)
          .sort((a, b) => Math.abs(cmi(b.cur)! - cmi(b.prev)!) - Math.abs(cmi(a.cur)! - cmi(a.prev)!))
          .slice(0, 3)
      : [];
    if (shift.length) parts.push(`หอที่ CMI เปลี่ยนเกิน 0.1 จากปีก่อน: ${shift.map((w) => `${w.name} ${cmiStr(cmi(w.cur))} (จาก ${cmiStr(cmi(w.prev))})`).join(", ")}`);
    out.push(parts.join(" ; "));
  }

  // ง. วันนอนเฉลี่ย และผู้เสียชีวิต
  const los = avgLos(c);
  const rate = deathRate(c)!;
  const prevRate = deathRate(p);
  const died = here.filter((w) => w.cur.deaths).sort((a, b) => b.cur.deaths - a.cur.deaths);
  out.push(
    [
      los === null ? "" : `วันนอนเฉลี่ย ${f1.format(los)} วัน${c.homeExcluded ? " (ไม่รวม Home ward)" : ""}${vs(los, avgLos(p), (n) => `${f1.format(n)} วัน`)}`,
      c.deaths
        ? `ผู้เสียชีวิต ${count(c.deaths)} ราย อัตราตาย ${f2.format(rate)}%${hasPrev && prevRate !== null ? ` (ปีก่อน ${count(p.deaths)} ราย ${f2.format(prevRate)}%)` : ""} อยู่ที่ ${died.map((w) => `${w.name} ${count(w.cur.deaths)} ราย`).join(", ")}`
        : `ไม่มีผู้เสียชีวิต${hasPrev ? ` (ปีก่อน ${count(p.deaths)} ราย)` : ""}`,
    ].filter(Boolean).join(" ; "),
  );

  return [...out, ...note];
}
