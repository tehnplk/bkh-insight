// รัน: node --test src/app/api/opd/wait-time/wait-time.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { STAGE_LABEL, aggregate, avgMin as overviewAvg, sameDayLastYear, spanMonths } from "../overview/overview.ts";
import { MONTH_SQL, WAIT_TIME_SQL } from "../overview/sql.ts";
import {
  BUCKETS, DEP_TOP, DOWS, MAX_DAYS, MEASURES, STEPS, WITHIN_BUCKETS, aggregateRange, avgMin, bucketOf, buildView, busiestHour, clipRanges, comparablePrev, daysIn, diffMin, dowOf, eachDay, keyPoints,
  longestStep, rankDepartments, ratio, readBeforeEnd, slotMin, timeCoverage, topDepartments, trendUnit, within,
} from "./wait-time.ts";

const visit = (o = {}) => ({ vstdate: "2026-12-07", hr: 8, main_dep: "010", appt: 0, is_er: 0, has_lab: 0, has_xray: 0, has_rx: 1, wait_screen: 600, screen: "60", wait_doctor: 1200, doctor: "300", lab: null, xray: null, wait_drug: 900, drug: 300, total: 3600, ...o });
const NONE = { wait_screen: null, wait_doctor: null, doctor: null, wait_drug: null, total: null };
const all = { deps: null, appt: null };
const view = (rows, filter = all) => buildView([aggregateRange(rows)], filter);
const many = (n, o) => Array.from({ length: n }, () => visit(o));

const span = (key, start, end) => ({ key, start, end });

test("average across months = Σsec ÷ Σn, not the average of averages", () => {
  const m1 = aggregateRange(many(3));
  const m2 = aggregateRange([visit({ vstdate: "2027-01-04", total: 7200, main_dep: "020" })]);
  const axis = [span("2026-11", "2026-11-20", "2026-11-30"), span("2026-12", "2026-12-01", "2026-12-31"), span("2027-01", "2027-01-01", "2027-01-05")];
  const v = buildView([m1, m2], all, axis);
  assert.equal(avgMin(v.total, "TOTAL"), 75);
  assert.deepEqual(v.points.map((p) => [p.key, p.agg && avgMin(p.agg, "TOTAL")]), [["2026-11", null], ["2026-12", 60], ["2027-01", 120]]);
  assert.deepEqual(v.deps.map((d) => [d.code, d.agg.visits]), [["010", 3], ["020", 1]]);
  // ยอดใน cache ต้องไม่ถูกแก้ตอนรวม
  assert.equal(avgMin(buildView([m1, m2], all, axis).total, "TOTAL"), 75);
});

test("daily trend: one point per day, a day without visits is null (not 0), points add up to the total", () => {
  const rows = [visit({ vstdate: "2026-12-31" }), visit({ vstdate: "2027-01-02", appt: 1 }), visit({ vstdate: "2027-01-02", total: null, main_dep: "020" })];
  const v = buildView([aggregateRange(rows)], all, eachDay("2026-12-30", "2027-01-02"));
  assert.deepEqual(v.points.map((p) => [p.key, p.agg && [p.agg.visits, p.agg.n.TOTAL]]), [["2026-12-30", null], ["2026-12-31", [1, 1]], ["2027-01-01", null], ["2027-01-02", [2, 1]]]);
  assert.equal(v.total.visits, 3);
  // ตัวกรองมีผลกับแนวโน้มด้วย
  assert.deepEqual(buildView([aggregateRange(rows)], { deps: ["020"], appt: null }, eachDay("2027-01-02", "2027-01-02")).points[0].agg.visits, 1);
  assert.deepEqual(v.total.dows.map((s) => s.visits), [0, 0, 0, 1, 0, 2, 0]);
});

test("NULL is not measurable, never 0; 0 seconds counts", () => {
  const { total } = view([visit({ wait_drug: 0 }), visit({ wait_drug: null, total: null, wait_screen: null })]);
  assert.equal(total.visits, 2);
  assert.deepEqual([total.n.WAIT_DRUG, avgMin(total, "WAIT_DRUG")], [1, 0]);
  assert.deepEqual([total.n.WAIT_SCREEN, avgMin(total, "WAIT_SCREEN")], [1, 10]);
  assert.equal(avgMin(total, "LAB"), null);
  assert.equal(total.buckets.reduce((a, b) => a + b, 0), total.n.TOTAL);
  assert.deepEqual(total.hours[8], { visits: 2, n: 1, sec: 3600 });
  assert.equal(slotMin(total.hours[9]), null);
  assert.equal(ratio(0, 0), null);
});

test("DECIMAL strings are summed as numbers", () => {
  assert.equal(avgMin(view([visit({ doctor: "300" }), visit({ doctor: "540" })]).total, "DOCTOR"), 7);
});

test("bucket edges: exactly 90 is in 90–120, exactly 120 is within target, 240 is not over 240", () => {
  const at = (min) => BUCKETS[bucketOf(min * 60)];
  assert.deepEqual([0, 29.9, 30, 60, 89.9, 90, 120].map(at), ["0–30", "0–30", "30–60", "60–90", "60–90", "90–120", "90–120"]);
  assert.deepEqual([bucketOf(7201), bucketOf(150 * 60), bucketOf(180 * 60), bucketOf(240 * 60), bucketOf(14401)], [4, 4, 5, 6, 7]);
  assert.equal(BUCKETS[WITHIN_BUCKETS - 1], "90–120");
  const { total } = view([visit({ total: 7200 }), visit({ total: 7201 }), visit({ total: null })]);
  assert.deepEqual([within(total), total.n.TOTAL], [1, 2]);
});

test("weekday runs Monday to Sunday", () => {
  assert.deepEqual(["2026-12-07", "2026-12-12", "2026-12-13"].map((d) => DOWS[dowOf(d)]), ["จันทร์", "เสาร์", "อาทิตย์"]);
  assert.equal(view([visit({ vstdate: "2026-12-13" })]).total.dows[6].visits, 1);
});

test("complete needs screening wait, doctor wait, doctor, drug wait and total; lab and x-ray are optional", () => {
  const { total } = view([visit(), visit({ doctor: null }), visit({ wait_doctor: null }), visit({ lab: 60, xray: 60 })]);
  assert.equal(total.complete, 2);
  assert.equal(total.n.TOTAL, 4);
});

test("filters by department and appointment; empty main_dep becomes UNKNOWN", () => {
  const rows = [visit({ appt: 1 }), visit({ main_dep: null }), visit({ main_dep: "", appt: "1" }), visit({ main_dep: "020" })];
  const visits = (deps, appt) => view(rows, { deps, appt }).total.visits;
  assert.deepEqual([visits(["UNKNOWN"], null), visits(null, true), visits(["010", "020"], false), visits(["999"], null)], [2, 2, 1, 0]);
  assert.deepEqual([...new Set(aggregateRange(rows).cells.flatMap((c) => c.days.map((d) => d[0])))], ["2026-12-07"]);
});

// ข้อมูลชุดเดียวกันผ่านทั้งสองหน้าต้องได้ n และค่าเฉลี่ยเท่ากันทุกขั้นตอน (SQL ของ overview = แถว VISITS + แถวละขั้นตอนที่วัดได้)
test("same visits give the same count and average as /opd/overview for every step", () => {
  const col = { WAIT_SCREEN: "wait_screen", SCREEN: "screen", WAIT_DOCTOR: "wait_doctor", DOCTOR: "doctor", LAB: "lab", XRAY: "xray", WAIT_DRUG: "wait_drug", DRUG: "drug", TOTAL: "total" };
  const rows = Array.from({ length: 200 }, (_, i) => visit(Object.fromEntries(Object.values(col).map((c, k) => [c, (i * 7 + k * 3) % 5 === 0 ? null : (i * 137 + k * 911) % 9000]))));
  const o = aggregate(rows.flatMap((r) => {
    const base = { date: r.vstdate, dep: r.main_dep, appt: false, lab: false, rx: true, carrier: "" };
    return [{ ...base, stage: "VISITS", n: 1, sec: 0 }, ...Object.entries(col).flatMap(([stage, c]) => (r[c] === null ? [] : [{ ...base, stage, n: 1, sec: r[c] }]))];
  }));
  const { total } = view(rows);
  assert.equal(total.visits, o.visits);
  for (const m of MEASURES) assert.deepEqual([total.n[m], total.sec[m], avgMin(total, m)], [o.n[m], o.sec[m], overviewAvg(o, m)], m);
  assert.ok(STEPS.every((s) => STAGE_LABEL[s]));
});

// นิยามเวลาต้องเป็นข้อความชุดเดียวกับ MONTH_SQL (ต่างแค่ 3 คอลัมน์ที่เพิ่ม) และตัดค่านอก 0–8 ชั่วโมงเหมือนกัน
test("SQL is the overview's per-visit query plus hr, is_er, has_xray", () => {
  const inner = (sql) => sql.slice(sql.indexOf("FROM (\n") + 7, sql.indexOf("\n) x"));
  const plain = inner(WAIT_TIME_SQL)
    .replace(" y.hr, y.is_er, y.has_xray,", "")
    .replace(" HOUR(o.vsttime) AS hr, IF(er.vn IS NOT NULL, 1, 0) AS is_er, IF(xr.vn IS NOT NULL, 1, 0) AS has_xray,", "");
  assert.equal(plain, inner(MONTH_SQL));
  for (const [stage, col, name] of [["WAIT_SCREEN", "ws", "wait_screen"], ["WAIT_DOCTOR", "wd", "wait_doctor"], ["DOCTOR", "dc", "doctor"], ["LAB", "lab", "lab"], ["XRAY", "xr", "xray"], ["WAIT_DRUG", "wdr", "wait_drug"], ["TOTAL", "tot", "total"]]) {
    assert.ok(WAIT_TIME_SQL.includes(`IF(x.${col} BETWEEN 0 AND 28800, x.${col}, NULL) AS ${name}`), name);
    assert.ok(MONTH_SQL.includes(`WHEN '${stage}' THEN x.${col} `), stage);
  }
});

test("SQL is one read-only statement with 10 params and no VN or HN in the result", () => {
  assert.equal(WAIT_TIME_SQL.split("?").length - 1, 10);
  assert.match(WAIT_TIME_SQL, /^SELECT /);
  assert.ok(!WAIT_TIME_SQL.includes(";"));
  assert.ok(!/\b(vn|hn)\b/i.test(WAIT_TIME_SQL.slice(0, WAIT_TIME_SQL.indexOf("FROM ("))));
});

/* ---------- เทียบปีก่อน และสรุปหน้าเดียว ---------- */

test("one day reads only that day; full ended months keep the shared monthly cache key; cut months are short-lived", () => {
  const today = "2026-12-24";
  const read = (start, end) => clipRanges(spanMonths(start, end, today), start, end).map((r) => [r.start, r.end, r.live]);
  assert.deepEqual(read(today, today), [[today, today, true]]);
  assert.deepEqual(read("2026-05-10", "2026-05-10"), [["2026-05-10", "2026-05-10", true]]);
  // ข้ามเดือนและข้ามปีงบ: เดือนกลางเต็มเดือนใช้ cache ยาว
  assert.deepEqual(read("2026-08-15", "2026-10-03"), [["2026-08-15", "2026-08-31", true], ["2026-09-01", "2026-09-30", false], ["2026-10-01", "2026-10-03", true]]);
  // ข้ามปีปฏิทิน
  assert.deepEqual(read("2025-12-31", "2026-01-31"), [["2025-12-31", "2025-12-31", true], ["2026-01-01", "2026-01-31", false]]);
  // เดือนนี้ถึงวันนี้ ไม่อ่านเกินวันนี้
  assert.deepEqual(read("2026-11-01", today), [["2026-11-01", "2026-11-30", true], ["2026-12-01", today, true]]);
});

test("range length picks the trend: 1 day none, up to 62 days daily, longer monthly; a leap year fits in the limit", () => {
  assert.deepEqual([trendUnit("2026-12-24", "2026-12-24"), trendUnit("2026-12-23", "2026-12-24")], [null, "day"]);
  assert.deepEqual([daysIn("2026-07-01", "2026-08-31"), trendUnit("2026-07-01", "2026-08-31"), trendUnit("2026-07-01", "2026-09-01")], [62, "day", "month"]);
  assert.equal(daysIn("2027-10-01", "2028-09-30"), MAX_DAYS);
  assert.equal(eachDay("2027-10-01", "2028-09-30").length, 366);
});

test("same days last year: 29 Feb becomes 28 Feb and the range stays valid", () => {
  assert.deepEqual([sameDayLastYear("2028-02-29"), sameDayLastYear(sameDayLastYear("2028-02-29"))], ["2027-02-28", "2026-02-28"]);
  assert.equal(daysIn(sameDayLastYear("2028-02-29"), sameDayLastYear("2028-02-29")), 1);
});

test("data read before the last day ends (Thai time) is marked as not complete", () => {
  assert.equal(readBeforeEnd("2026-12-24T03:00:00.000Z", "2026-12-24"), true);
  assert.equal(readBeforeEnd("2026-12-24T16:59:59.000Z", "2026-12-24"), true); // 23:59 น.
  assert.equal(readBeforeEnd("2026-12-24T17:00:00.000Z", "2026-12-24"), false); // 00:00 น. ของวันถัดไป
});

test("times exist from 10 Feb 2568: a period only partly covered is never used as the comparison", () => {
  assert.deepEqual([timeCoverage("2024-10-01", "2024-12-24"), timeCoverage("2024-10-01", "2025-09-30"), timeCoverage("2025-10-01", "2025-12-24")], ["none", "partial", "ok"]);
  const total = view([visit()]).total;
  const year = (start, time) => ({ start, end: start, time, total });
  const prev = (...years) => comparablePrev({ years, prev_deps: [] })?.start;
  assert.equal(prev(year("2024-12-24", "none"), year("2025-12-24", "ok"), year("2026-12-24", "ok")), "2025-12-24");
  assert.equal(prev(year("2024-12-24", "partial"), year("2025-12-24", "ok")), undefined);
  assert.equal(prev(year("2024-12-24", "none")), undefined);
});

test("difference uses the rounded values on screen; missing side = null", () => {
  assert.equal(diffMin(95.26, 100.24), -4.9);
  assert.equal(diffMin(null, 100), null);
  assert.equal(diffMin(100, null), null);
});

test("busiest hour and longest step", () => {
  const { total } = view([visit({ hr: 7 }), visit({ hr: 9 }), visit({ hr: 9, wait_doctor: null })]);
  assert.deepEqual([busiestHour(total).hour, busiestHour(total).slot.visits], [9, 2]);
  assert.equal(longestStep(total), "WAIT_DOCTOR");
  assert.equal(busiestHour(view([]).total), null);
  assert.equal(longestStep(view([visit(NONE)]).total), null);
});

test("departments: top ones plus others summed from n/sec, previous year grouped the same way", () => {
  const name = (d) => ({ ...d, name: d.code });
  const rows = Array.from({ length: DEP_TOP + 2 }, (_, i) => many(40 - i, { main_dep: String(100 + i), total: (i + 1) * 600 })).flat();
  const deps = view(rows).deps.map(name);
  const prev = view([...many(3, { main_dep: "100", total: 1200 }), ...many(2, { main_dep: "111", total: 600 }), visit({ main_dep: "999", total: 3600 })]).deps;
  const out = topDepartments(deps, prev);
  assert.equal(out.length, DEP_TOP + 1);
  assert.equal(out.reduce((s, d) => s + d.agg.visits, 0), rows.length);
  const others = out.at(-1);
  assert.equal(avgMin(others.agg, "TOTAL"), (30 * 110 + 29 * 120) / 59);
  assert.equal(avgMin(others.prev, "TOTAL"), (2 * 10 + 60) / 3); // รวมแผนกที่มีแต่ปีก่อน
  assert.equal(avgMin(out[0].prev, "TOTAL"), 20);
  assert.equal(out[1].prev, null);
  assert.ok(topDepartments(deps, null).every((d) => d.prev === null));
  assert.equal(topDepartments(deps.slice(0, 3), prev).length, 3);

  const r = rankDepartments(deps); // 40..29 ครั้ง: ตัดแผนกที่วัดได้ 29 ครั้ง
  assert.equal(r.of, DEP_TOP + 1);
  assert.deepEqual([r.fastest[0].code, r.slowest[0].code, r.fastest.length, r.slowest.length], ["100", "110", 5, 5]);
});

test("key points only state numbers: normal, no previous year, still loading, nothing measured", () => {
  const { total } = view([visit({ total: 5400 }), visit({ total: 9000 }), visit(NONE)]);
  const prevTotal = view([visit({ total: 7500 })]).total;
  const year = { start: "", end: "", time: "ok" };
  const cmp = { years: [{ ...year, total: prevTotal }, { ...year, total }], prev_deps: [] };
  assert.deepEqual(keyPoints(total, cmp, STAGE_LABEL), [
    "เวลารวมเฉลี่ย 120.0 นาที เสร็จภายใน 120 นาที 50.0% (1 จาก 2 ครั้งที่วัดได้)",
    "ขั้นตอนที่นานที่สุดคือรอพบแพทย์ เฉลี่ย 20.0 นาที (วัดได้ 2 ครั้ง)",
    "เปิดบัตรมากที่สุดช่วง 08:00–08:59 น. 3 ครั้ง เวลารวมเฉลี่ยของช่วงนี้ 120.0 นาที",
    "เวลารวมเฉลี่ยเร็วขึ้น 5.0 นาทีจากช่วงเดียวกันปีก่อน (125.0 นาที)",
    "วัดเวลารวมได้ 2 จาก 3 ครั้ง (66.7%)",
  ]);
  assert.equal(keyPoints(total, null, STAGE_LABEL).length, 4);
  assert.equal(keyPoints(total, { ...cmp, years: [] }, STAGE_LABEL)[3], "ไม่มีเวลารวมของช่วงเดียวกันปีก่อนให้เทียบ");
  assert.match(keyPoints(total, { ...cmp, years: [{ ...year, total }, { ...year, total }] }, STAGE_LABEL)[3], /^เวลารวมเฉลี่ยเท่ากับช่วงเดียวกันปีก่อน/);
  assert.deepEqual(keyPoints(view([visit(NONE)]).total, null, STAGE_LABEL), ["เปิดบัตรมากที่สุดช่วง 08:00–08:59 น. 1 ครั้ง วัดเวลารวมของช่วงนี้ไม่ได้", "วัดเวลารวมได้ 0 จาก 1 ครั้ง (0.0%)"]);
  assert.deepEqual(keyPoints(view([]).total, null, STAGE_LABEL), []);
});
