// รัน: node --test src/app/api/ipd/overview/overview.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { GENERAL_LABEL, TOTAL_LABEL, adjrwMatrix, avgLos, buildView, change, cmi, fiscalMonths, keepKnown, parseList, partialDays, rangeMonths, sameDayLastYear, select, stat, toggleWard, wardList } from "./overview.ts";

const row = (o) => ({ month: "2025-10", ward: "01", ward_name: "สามัญชาย", fund: "UCS", home: false, n: 10, adjrw_sum: 10, adjrw_n: 10, los_sum: 30, deaths: 0, ...o });

function data(rows, prev = [], o = {}) {
  return { fy: 2569, range: null, months: fiscalMonths(2569), through: "2025-11-15", rows, prev, prev_same: null, funds: [], fetched_at: "", ...o };
}

test("CMI divides by cases with AdjRW, not all cases", () => {
  const s = stat([row({ n: 10, adjrw_sum: 9, adjrw_n: 6 })]);
  assert.equal(cmi(s), 1.5);
  assert.equal(cmi(stat([row({ adjrw_sum: 0, adjrw_n: 0 })])), null);
});

test("multi-ward aggregation sums every field; CMI = sum adjrw / sum adjrw_n across wards", () => {
  const rows = [
    row({ ward: "01", n: 10, adjrw_sum: 12, adjrw_n: 10, los_sum: 40, deaths: 1 }),
    row({ ward: "02", ward_name: "สามัญหญิง", n: 5, adjrw_sum: 3, adjrw_n: 2, los_sum: 10, deaths: 0 }),
    row({ ward: "03", ward_name: "ตา", n: 100, adjrw_sum: 100, adjrw_n: 100, los_sum: 100 }),
  ];
  const v = buildView(data(rows), [], ["01", "02"]);
  assert.deepEqual(
    { n: v.kpi.cur.n, adjrw: v.kpi.cur.adjrw, adjrwN: v.kpi.cur.adjrwN, deaths: v.kpi.cur.deaths, los: v.kpi.cur.los },
    { n: 15, adjrw: 15, adjrwN: 12, deaths: 1, los: 50 },
  );
  assert.equal(cmi(v.kpi.cur), 15 / 12);
  // ward ที่ไม่ได้เลือกยังอยู่ในรายการ ward (แสดงจาง) แต่ไม่อยู่ในตารางรายเดือน
  assert.deepEqual(v.wards.map((w) => [w.code, w.selected]), [["03", false], ["01", true], ["02", true]]);
  assert.deepEqual(adjrwMatrix(data(rows), [], ["01", "02"]).map((r) => r.key), ["01", "02", "general", "total"]);
});

test("months fill to 12: future months null, past months without rows are zero", () => {
  const v = buildView(data([row({ month: "2025-11" })]), [], []);
  assert.equal(v.months.length, 12);
  assert.equal(v.months[0].cur.n, 0);
  assert.equal(v.months[1].cur.n, 10);
  assert.equal(v.months[2].cur, null);
  assert.equal(v.months[0].prev, null); // ไม่มีข้อมูลปีงบก่อน
});

test("current-month incomplete flag when < 90% has AdjRW", () => {
  const v = buildView(data([row({ month: "2025-10", adjrw_n: 10 }), row({ month: "2025-11", n: 10, adjrw_n: 4 })]), [], []);
  assert.deepEqual(v.incomplete.map((m) => m.month), ["2025-11"]);
  assert.equal(v.incomplete[0].pending, 0.6);
});

test("same-period comparison uses prev_same; monthly line uses the full previous FY", () => {
  const prev = [row({ month: "2024-10", n: 8 }), row({ month: "2024-11", n: 8 }), row({ month: "2024-12", n: 50 })];
  const prevSame = [row({ month: "2024-10", n: 8 }), row({ month: "2024-11", n: 4 })];
  const v = buildView(data([row({ month: "2025-10" }), row({ month: "2025-11" })], prev, { prev_same: prevSame }), [], []);
  assert.equal(v.kpi.cur.n, 20);
  assert.equal(v.kpi.prev.n, 12);
  assert.deepEqual(v.months.slice(0, 4).map((m) => m.prev.n), [8, 8, 50, 0]);
  // ปีงบที่จบแล้ว (prev_same null) เทียบทั้งปี
  assert.equal(buildView(data([row({})], prev), [], []).kpi.prev.n, 66);
  assert.equal(sameDayLastYear("2026-12-08"), "2025-12-08");
  assert.equal(sameDayLastYear("2028-02-29"), "2027-02-28");
});

test("Home ward is left out of average LOS unless only Home ward is selected", () => {
  const rows = [row({ ward: "01", n: 10, los_sum: 40 }), row({ ward: "17", ward_name: "Home ward", home: true, n: 5, los_sum: 500 })];
  const both = stat(rows);
  assert.equal(avgLos(both), 4);
  assert.equal(both.homeExcluded, true);
  const home = stat(select(rows, [], ["17"]));
  assert.equal(avgLos(home), 100);
  assert.equal(home.homeExcluded, false);
  // Home ward ไม่ได้สีของ categorical ; สีผูกกับรหัส ward
  assert.deepEqual(wardList([...rows, row({ ward: "02", ward_name: "x" })]).map((w) => [w.code, w.color]), [["01", "--chart-1"], ["02", "--chart-2"], ["17", "--chart-other"]]);
});

test("fund filter", () => {
  const rows = [row({ fund: "UCS", n: 3 }), row({ fund: "OFC", n: 4 }), row({ fund: "SSS", n: 5 })];
  assert.equal(buildView(data(rows), ["UCS", "OFC"], []).kpi.cur.n, 7);
  assert.equal(buildView(data(rows), [], []).kpi.cur.n, 12);
  assert.deepEqual(parseList("UCS, OFC,,"), ["UCS", "OFC"]);
});

test("stored wards/funds not in this FY are dropped; full selection = all", () => {
  const all = ["01", "02", "03"];
  assert.deepEqual(keepKnown(["99", "02"], all), ["02"]);
  assert.deepEqual(keepKnown(["03", "01", "02"], all), []);
  assert.deepEqual(keepKnown(["99"], all), []);
  // ward ที่จำไว้แต่ไม่มีในปีงบนี้ ไม่ทำให้หน้าว่าง
  assert.equal(buildView(data([row({})]), [], ["99"]).kpi.cur.n, 10);
});

test("clicking a ward toggles it in the selection", () => {
  const all = ["01", "02", "03"];
  assert.deepEqual(toggleWard([], "02", all), ["01", "03"]);
  assert.deepEqual(toggleWard(["01"], "03", all), ["01", "03"]);
  assert.deepEqual(toggleWard(["01", "03"], "02", all), []);
  assert.deepEqual(toggleWard(["01"], "01", all), []);
});

test("change: percent or difference; no base = null", () => {
  assert.equal(change(110, 100), 10);
  assert.equal(change(1, 0), null);
  assert.equal(change(2.5, 2, "diff"), 0.5);
  assert.equal(change(null, 1), null);
});

test("Sum AdjRW matrix: hospital sheet order, subtotal/total sums, blanks vs zero, filters", () => {
  const w = (ward, ward_name, o) => row({ ward, ward_name, ...o });
  const rows = [
    w("19", "มินิธัญญารักษ์", { adjrw_sum: 1 }),
    w("16", "Ward ตา", { adjrw_sum: 2 }),
    w("01", "ward ชาย", { adjrw_sum: 3.25 }),
    w("01", "ward ชาย", { month: "2025-11", adjrw_sum: 1.5 }),
    w("02", "ward หญิง", { adjrw_sum: 4.5, fund: "OFC" }),
    w("06", "ตึกพิเศษ", { adjrw_sum: 0.1234 }),
    w("03", "ตึกแม่และเด็ก", { adjrw_sum: 5 }),
    w("99", "ward ใหม่", { adjrw_sum: 6 }),
    w("17", "Home ward", { home: true, adjrw_sum: 7 }),
    w("04", "ตึกสูติกรรม", { month: "2025-11", n: 2, adjrw_sum: 0, adjrw_n: 0 }),
  ];
  const m = adjrwMatrix(data(rows), [], []);
  assert.deepEqual(m.map((r) => r.key), ["01", "02", "06", "general", "03", "04", "16", "17", "19", "99", "total"]);
  const by = Object.fromEntries(m.map((r) => [r.key, r]));
  assert.equal(by.general.label, GENERAL_LABEL);
  assert.equal(by.total.label, TOTAL_LABEL);
  assert.deepEqual(by.general.values.slice(0, 3), [7.8734, 1.5, null]); // ธ.ค. ยังไม่ถึง (through พ.ย.) = ว่าง
  assert.equal(by.general.total, 9.3734);
  assert.equal(by.total.total, 30.3734);
  assert.equal(by["01"].values.length, 12);
  // ไม่มีผู้ป่วยในเดือน = ว่าง ; มีผู้ป่วยแต่ยังไม่มี AdjRW = 0
  assert.deepEqual(by["04"].values.slice(0, 2), [null, 0]);
  // ตัวกรอง: ไม่มี ward ทั่วไปที่เลือก = ไม่มีแถวรวม ward ทั่วไป ; กองทุนกรองทุกแถว
  assert.deepEqual(adjrwMatrix(data(rows), [], ["16", "03"]).map((r) => r.key), ["03", "16", "total"]);
  const ofc = adjrwMatrix(data(rows), ["OFC"], ["01", "02"]);
  assert.deepEqual(ofc.map((r) => [r.key, r.total]), [["01", null], ["02", 4.5], ["general", 4.5], ["total", 4.5]]);
  // จับด้วยชื่อเมื่อรหัสไม่ตรง
  assert.deepEqual(adjrwMatrix(data([w("X1", "ตึกพิเศษ 2", {}), w("01", "ชาย", {})]), [], []).map((r) => r.key), ["01", "X1", "general", "total"]);
  assert.deepEqual(adjrwMatrix(data([]), [], []), []);
});

test("date range: months it covers, partial first/last month, same period last year", () => {
  assert.deepEqual(rangeMonths("2025-11-20", "2026-02-03"), ["2025-11", "2025-12", "2026-01", "2026-02"]);
  assert.deepEqual(rangeMonths("2026-03-05", "2026-03-09"), ["2026-03"]);
  assert.deepEqual(rangeMonths("2025-10-01", "2026-09-30"), fiscalMonths(2569));
  assert.equal(partialDays("2025-11", "2025-11-20", "2026-02-03"), "20–30");
  assert.equal(partialDays("2025-12", "2025-11-20", "2026-02-03"), null);
  assert.equal(partialDays("2026-02", "2025-11-20", "2026-02-03"), "1–3");
  assert.equal(partialDays("2028-02", "2028-02-01", "2028-02-29"), null); // ปีอธิกสุรทิน
  assert.equal(partialDays("2026-03", "2026-03-05", "2026-03-05"), "5");
  // ช่วงเดือนไม่ครบปีงบ: ทุกเดือนมีค่า เทียบเดือนเดียวกันของช่วงปีก่อน (prev = ช่วงเดียวกันปีก่อน, prev_same null)
  const range = { start: "2025-11-20", end: "2026-01-10" };
  const d = data([row({ month: "2025-11", n: 4 }), row({ month: "2026-01", n: 6 })], [row({ month: "2024-11", n: 2 }), row({ month: "2025-01", n: 1 })], {
    fy: null, range, months: rangeMonths(range.start, range.end), through: range.end,
  });
  const v = buildView(d, [], []);
  assert.deepEqual(v.months.map((m) => [m.month, m.cur.n, m.prev.n]), [["2025-11", 4, 2], ["2025-12", 0, 0], ["2026-01", 6, 1]]);
  assert.deepEqual([v.kpi.cur.n, v.kpi.prev.n], [10, 3]);
  const total = adjrwMatrix(d, [], []).at(-1);
  assert.equal(total.values.length, 3);
  assert.equal(total.total, 20); // adjrw_sum 10 ต่อแถว
});
