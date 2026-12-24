import { THAI_MONTHS_SHORT, formatThaiDate } from "@/lib/thai-date";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { STAGE_LABEL } from "@/app/api/opd/overview/overview";
import {
  BUCKETS, DOWS, MEASURES, RANK_MIN_N, STEPS, TARGET_MIN, avgMin, busiestHour, comparablePrev, diffMin, hourText, keyPoints, rankDepartments, ratio, slotMin, topDepartments, within,
  type CompareResponse, type Slot, type Sums, type WaitTimeResponse,
} from "./wait-time";

// ไฟล์ Excel ของแต่ละมุมมอง: แผ่นเดียว ทุกส่วนเรียงต่อกัน แยกด้วยคอลัมน์ "ส่วน" ; ช่องว่าง = ไม่มีข้อมูล (ไม่ใช่ 0)

type Row = Record<string, string | number | null>;
type Filters = (string | null)[];
const COLUMNS: XlsxColumn<Row>[] = [
  { key: "part", header: "ส่วน", width: 22 },
  { key: "name", header: "รายการ", width: 34 },
  { key: "visits", header: "ครั้ง", width: 10, type: "count" },
  { key: "complete", header: "ข้อมูลครบถ้วน (ครั้ง)", width: 14, type: "count" },
  ...MEASURES.flatMap((m): XlsxColumn<Row>[] => [
    { key: `${m}_min`, header: `${STAGE_LABEL[m]} เฉลี่ย (นาที)`, width: 14 },
    { key: `${m}_n`, header: `${STAGE_LABEL[m]} วัดได้ (ครั้ง)`, width: 14, type: "count" },
  ]),
  { key: "within", header: `ภายใน ${TARGET_MIN} นาที (ครั้ง)`, width: 14, type: "count" },
  { key: "within_pct", header: `ภายใน ${TARGET_MIN} นาที (% ของที่วัดเวลารวมได้)`, width: 18 },
];
/** เทียบปีก่อน: เวลารวม เว้นแต่ส่วน "ขั้นตอน" ที่เป็นเวลาของขั้นตอนนั้น */
const DIFF_COLUMNS: XlsxColumn<Row>[] = [
  { key: "cur_min", header: "เฉลี่ยช่วงนี้ (นาที)", width: 14 },
  { key: "prev_min", header: "เฉลี่ยช่วงเดียวกันปีก่อน (นาที)", width: 16 },
  { key: "diff_min", header: "ต่างจากปีก่อน (นาที ติดลบ = เร็วขึ้น)", width: 18 },
];

const r1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
const full = (part: string, name: string, a: Sums): Row => ({
  part,
  name,
  visits: a.visits,
  complete: a.complete,
  ...Object.fromEntries(MEASURES.flatMap((m) => [[`${m}_min`, r1(avgMin(a, m))], [`${m}_n`, a.n[m]]])),
  within: within(a),
  within_pct: r1(ratio(within(a) * 100, a.n.TOTAL)),
});
const slot = (part: string, name: string, s: Slot): Row => ({ part, name, visits: s.visits, TOTAL_min: r1(slotMin(s)), TOTAL_n: s.n });
const diff = (cur: number | null, prev: number | null): Row => ({ cur_min: r1(cur), prev_min: r1(prev), diff_min: diffMin(cur, prev) });
const rangeText = (start: string, end: string) => (start === end ? formatThaiDate(start) : `${formatThaiDate(start)}–${formatThaiDate(end)}`);
/** รายวันหรือรายเดือนตามความยาวช่วง ; เดือนบอกวันที่อ่านจริงเสมอ เพราะเดือนหัวท้ายอาจไม่เต็ม */
const trendRows = (d: WaitTimeResponse) =>
  d.points.flatMap(({ key, start, end, agg }) => {
    if (!agg) return [];
    return [d.unit === "day" ? full("รายวัน", formatThaiDate(key), agg) : full("รายเดือน", `${THAI_MONTHS_SHORT[+key.slice(5) - 1]} ${+key.slice(0, 4) + 543} (${rangeText(start, end)})`, agg)];
  });
const title = (d: WaitTimeResponse, name: string, filters: Filters) =>
  [name, d.hospital, `วันรับบริการ ${rangeText(d.start, d.end)}`, ...filters, d.open_day && "ข้อมูลยังไม่ครบวัน"].filter(Boolean).join(" · ");

/** มุมมองภาพรวม */
export function overviewXlsx(d: WaitTimeResponse, filters: Filters) {
  const rows: Row[] = [
    full("รวม", rangeText(d.start, d.end), d.total),
    ...trendRows(d),
    ...d.total.hours.flatMap((s, h) => (s.visits ? [slot("ชั่วโมงที่เปิดบัตร", hourText(h), s)] : [])),
    ...d.total.dows.map((s, i) => slot("วันในสัปดาห์", DOWS[i], s)),
    ...d.total.buckets.map((n, i): Row => ({ part: "ช่วงเวลารวม (นาที)", name: BUCKETS[i], TOTAL_n: n })),
    ...d.deps.map((x) => full("แผนก", x.name, x.agg)),
  ];
  return xlsxResponse(`opd-wait-time-${d.start}_${d.end}.xlsx`, COLUMNS, rows, { title: title(d, "ระยะเวลารอคอย OPD", filters) });
}

/** มุมมองสรุปหน้าเดียว */
export function onepageXlsx(d: WaitTimeResponse, cmp: CompareResponse, filters: Filters) {
  const prev = comparablePrev(cmp);
  const busy = busiestHour(d.total);
  const { of, fastest, slowest } = rankDepartments(d.deps);
  const rank = `เวลารวม (${of} แผนกที่วัดได้ ≥ ${RANK_MIN_N} ครั้ง)`;
  const rows: Row[] = [
    { ...full("รวม", rangeText(d.start, d.end), d.total), ...diff(avgMin(d.total, "TOTAL"), prev && avgMin(prev.total, "TOTAL")) },
    ...(busy ? [slot("ชั่วโมงที่เปิดบัตรมากที่สุด", hourText(busy.hour), busy.slot)] : []),
    ...STEPS.map((s): Row => ({ part: "ขั้นตอน", name: STAGE_LABEL[s], ...diff(avgMin(d.total, s), prev && avgMin(prev.total, s)) })),
    ...trendRows(d),
    ...topDepartments(d.deps, prev && cmp.prev_deps).map((x) => ({ ...full("แผนก", x.name, x.agg), ...diff(avgMin(x.agg, "TOTAL"), x.prev && avgMin(x.prev, "TOTAL")) })),
    ...fastest.map((x) => full(`น้อยที่สุด ${rank}`, x.name, x.agg)),
    ...slowest.map((x) => full(`มากที่สุด ${rank}`, x.name, x.agg)),
    ...cmp.years.map((y): Row => {
      const name = rangeText(y.start, y.end);
      if (y.time === "none") return { part: "ช่วงวันเดียวกันแต่ละปี", name: `${name} ไม่มีข้อมูลเวลา`, visits: y.total.visits };
      return full("ช่วงวันเดียวกันแต่ละปี", y.time === "partial" ? `${name} มีเวลาตั้งแต่ 10 ก.พ. 2568` : name, y.total);
    }),
    ...keyPoints(d.total, cmp, STAGE_LABEL).map((t): Row => ({ part: "ประเด็นสำคัญ", name: t })),
  ];
  return xlsxResponse(`opd-wait-time-onepage-${d.start}_${d.end}.xlsx`, [...COLUMNS, ...DIFF_COLUMNS], rows, { title: title(d, "สรุประยะเวลารอคอย OPD", filters) });
}
