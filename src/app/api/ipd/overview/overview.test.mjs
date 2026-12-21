// รัน: node --test src/app/api/ipd/overview/overview.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { GENERAL_LABEL, TOTAL_LABEL, adjrwMatrix, avgLos, buildAnalysis, buildView, change, cmi, fiscalMonths, keepKnown, parseList, partialDays, rangeMonths, sameDayLastYear, select, stat, toggleWard, wardList } from "./overview.ts";

const row = (o) => ({ month: "2025-10", ward: "01", ward_name: "สามัญชาย", fund: "UCS", home: false, n: 10, adjrw_sum: 10, adjrw_n: 10, los_sum: 30, deaths: 0, semi_n: 0, hf_semi_n: 0, hf_other_n: 0, semi_dead: 0, semi_refer: 0, semi_home: 0, hf_dead: 0, hf_refer: 0, hf_home: 0, ...o });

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

test("Semi ICU / High flow counts sum like the other figures and follow fund/ward filters", () => {
  const rows = [
    row({ ward: "01", fund: "UCS", semi_n: 5, hf_semi_n: 2, hf_other_n: 1 }),
    row({ ward: "02", ward_name: "สามัญหญิง", fund: "OFC", semi_n: 3, hf_semi_n: 1, hf_other_n: 0 }),
    row({ ward: "02", ward_name: "สามัญหญิง", month: "2025-11", fund: "UCS", semi_n: 1, hf_semi_n: 1, hf_other_n: 2 }),
  ];
  const all = buildView(data(rows), [], []);
  assert.deepEqual([all.kpi.cur.semi, all.kpi.cur.hfSemi, all.kpi.cur.hfOther], [9, 4, 3]);
  assert.deepEqual(all.months.slice(0, 2).map((m) => [m.cur.semi, m.cur.hfSemi, m.cur.hfOther]), [[8, 3, 1], [1, 1, 2]]);
  const ucs = buildView(data(rows), ["UCS"], []).kpi.cur;
  assert.deepEqual([ucs.semi, ucs.hfSemi, ucs.hfOther], [6, 3, 3]);
  const w02 = buildView(data(rows), [], ["02"]).kpi.cur;
  assert.deepEqual([w02.semi, w02.hfSemi, w02.hfOther], [4, 2, 2]);
});

test("Semi ICU / High flow discharge outcomes sum and follow filters", () => {
  const rows = [
    row({ fund: "UCS", semi_n: 10, semi_dead: 1, semi_refer: 2, semi_home: 6, hf_dead: 1, hf_refer: 0, hf_home: 3 }),
    row({ ward: "02", fund: "OFC", semi_n: 4, semi_dead: 0, semi_refer: 1, semi_home: 3, hf_dead: 2, hf_refer: 1, hf_home: 1 }),
  ];
  const all = buildView(data(rows), [], []).kpi.cur;
  assert.deepEqual([all.semiDead, all.semiRefer, all.semiHome, all.hfDead, all.hfRefer, all.hfHome], [1, 3, 9, 3, 1, 4]);
  const ofc = buildView(data(rows), ["OFC"], []).kpi.cur;
  assert.deepEqual([ofc.semiDead, ofc.semiRefer, ofc.semiHome, ofc.hfDead, ofc.hfRefer, ofc.hfHome], [0, 1, 3, 2, 1, 1]);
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

// ตัวเลขจริงรวมทุกกองทุน (month|ward|home|n|adjrw_sum|adjrw_n|los_sum|deaths) ต.ค.–พ.ย. ปีงบ 2569/2570 และ ธ.ค. 2569 ถึงวันที่ 9
const REAL = `
2025-10|Home ward|1|240|349.2007|240|1729|2 ; Ward ตา|0|186|200.1882|186|0|0 ; Ward แพทย์แผนไทย|0|57|30.0389|57|0|0 ; ตึกชาย|0|247|175.4956|246|923|9 ; ตึกแม่และเด็ก|0|14|3.792|14|23|0 ; ตึกสูติกรรม(LR)|0|20|7.7573|20|37|0 ; ตึกหญิง|0|272|164.9272|272|924|11 ; มินิธัญญารักษ์|0|15|27.3394|15|129|0
2025-11|Home ward|1|220|330.2805|220|1650|0 ; Ward ตา|0|143|160.6221|143|0|0 ; Ward แพทย์แผนไทย|0|23|11.8633|23|0|0 ; ตึกชาย|0|229|161.3222|228|873|5 ; ตึกแม่และเด็ก|0|25|7.0912|25|49|0 ; ตึกสูติกรรม(LR)|0|24|9.9877|24|58|0 ; ตึกหญิง|0|219|139.5752|217|810|2 ; มินิธัญญารักษ์|0|19|35.5444|19|180|0
2026-10|Home ward|1|139|267.7033|139|1172|0 ; Ward ตา|0|1|1.2952|1|1|0 ; Ward แพทย์แผนไทย|0|38|19.7857|38|0|0 ; ตึกชาย|0|234|153.9067|233|812|9 ; ตึกแม่และเด็ก|0|4|1.2101|4|8|0 ; ตึกสูติกรรม(LR)|0|6|2.2603|6|11|0 ; ตึกหญิง|0|267|161.4476|266|794|10 ; มินิธัญญารักษ์|0|15|28.8929|15|141|0
2026-11|Home ward|1|159|295.8448|159|1371|0 ; Ward ตา|0|98|105.4709|95|0|0 ; Ward แพทย์แผนไทย|0|31|16.5491|31|0|0 ; ตึกชาย|0|235|150.1976|235|791|8 ; ตึกแม่และเด็ก|0|12|3.3624|12|25|0 ; ตึกสูติกรรม(LR)|0|13|5.5812|13|40|0 ; ตึกหญิง|0|258|162.2124|255|836|3 ; มินิธัญญารักษ์|0|14|26.6459|14|136|0
2026-12|Home ward|1|10|6.9658|4|82|0 ; Ward ตา|0|53|40.8263|37|1|0 ; Ward แพทย์แผนไทย|0|8|3.0829|6|0|0 ; ตึกชาย|0|69|30.2546|50|216|3 ; ตึกแม่และเด็ก|0|5|1.2101|4|11|0 ; ตึกสูติกรรม(LR)|0|5|1.7508|4|16|0 ; ตึกหญิง|0|70|35.3429|53|243|3 ; มินิธัญญารักษ์|0|3|1.8324|1|38|0`
  .trim()
  .split("\n")
  .flatMap((line) => {
    const [month, first] = line.split(/\|(.*)/s);
    return first.split(" ; ").map((w) => {
      const [ward, home, n, adjrw_sum, adjrw_n, los_sum, deaths] = w.split("|");
      return { month, ward, ward_name: ward, fund: "UCS", home: home === "1", n: +n, adjrw_sum: +adjrw_sum, adjrw_n: +adjrw_n, los_sum: +los_sum, deaths: +deaths, semi_n: 0, hf_semi_n: 0, hf_other_n: 0, semi_dead: 0, semi_refer: 0, semi_home: 0, hf_dead: 0, hf_refer: 0, hf_home: 0 };
    });
  });

test("auto analysis: FY compares finished months with the same months last FY; partial month only in the note", () => {
  const d = data(REAL.filter((r) => r.month >= "2026-10"), REAL.filter((r) => r.month < "2026-10"), {
    fy: 2570, months: fiscalMonths(2570), through: "2026-12-09", prev_same: REAL.filter((r) => r.month < "2026-10"),
  });
  const [overall, moved, wards, losDeaths, note] = buildAnalysis(d, [], []);
  assert.match(overall, /^ต\.ค\.–พ\.ย\. 2569 \(ปีงบ 2570\) เทียบกับช่วงเดียวกันของปีงบ 2569: /);
  assert.match(overall, /จำหน่าย 1,524 ราย ลดลง 22\.0% \(จาก 1,953\)/);
  assert.match(overall, /Sum AdjRW 1,402\.37 ลดลง 22\.7% \(จาก 1,815\.03\)/);
  assert.match(overall, /CMI 0\.9250 ลดลง 0\.7% \(จาก 0\.9313\)/);
  assert.match(overall, /พ\.ย\. 2569 เทียบกับ ต\.ค\. 2569: /);
  assert.match(moved, /^หอที่ Sum AdjRW เปลี่ยนมากสุด: Ward ตา −254\.04 \(จำหน่าย −230 ราย\) รองลงมา Home ward −115\.93 /);
  assert.match(moved, /ถ้าไม่นับ Ward ตา Sum AdjRW ลดลง 10\.9%$/);
  assert.match(wards, /^หอที่ Sum AdjRW สูงสุดคือ Home ward /);
  assert.match(losDeaths, /ผู้เสียชีวิต 30 ราย .*\(ปีก่อน 29 ราย .*อยู่ที่ ตึกชาย 17 ราย, ตึกหญิง 13 ราย$/);
  assert.match(losDeaths, /\(ไม่รวม Home ward\)/);
  const dec = REAL.filter((r) => r.month === "2026-12").reduce((s, r) => s + r.n - r.adjrw_n, 0);
  assert.equal(dec, 64);
  assert.match(note, new RegExp(`ข้อมูล ธ\\.ค\\. 2569 ยังไม่ครบเดือน \\(ถึง 9 ธ\\.ค\\. 2569\\) และยังไม่ได้จัดกลุ่ม DRG ${dec} ราย จึงไม่นำมาเทียบ`));
  assert.match(note, /ในช่วงที่เทียบยังไม่ได้จัดกลุ่ม DRG 8 ราย/);
  // ข้อมูลไม่มี NaN/undefined
  for (const p of buildAnalysis(d, [], [])) assert.doesNotMatch(p, /NaN|undefined|null/);
});

test("auto analysis: no finished month yet, no previous year, ward filter", () => {
  const oct = REAL.filter((r) => r.month === "2026-10");
  const d = data(oct, [], { fy: 2570, months: fiscalMonths(2570), through: "2026-10-15" });
  const out = buildAnalysis(d, [], []);
  assert.match(out[0], /^ต\.ค\. 2569 ถึงวันที่ 15 ต\.ค\. 2569 \(ปีงบ 2570 ยังไม่ครบเดือน\): จำหน่าย 704 ราย, Sum AdjRW/);
  assert.ok(!out.some((p) => p.startsWith("หอที่ Sum AdjRW เปลี่ยน"))); // ไม่มีปีก่อน = ไม่เทียบ
  for (const p of out) assert.doesNotMatch(p, /จาก|NaN|undefined/);
  // ปีงบที่จบแล้ว (through วันสุดท้ายของเดือน) นับเดือนนั้นด้วย
  assert.match(buildAnalysis(data(oct, [], { fy: 2570, months: fiscalMonths(2570), through: "2026-10-31" }), [], [])[0], /^ต\.ค\. 2569 \(ปีงบ 2570\):/);
  // เลือกหอเดียว: ไม่มีย่อหน้าเทียบหอ
  const one = buildAnalysis(data(oct, [], { fy: 2570, months: fiscalMonths(2570), through: "2026-10-31" }), [], ["ตึกชาย"]);
  assert.match(one[0], /จำหน่าย 234 ราย/);
  assert.ok(!one.some((p) => p.startsWith("หอที่")));
  assert.deepEqual(buildAnalysis(data([], [], { fy: 2570, months: fiscalMonths(2570), through: "2026-10-01" }), [], []), ["ต.ค. 2569 ถึงวันที่ 1 ต.ค. 2569 (ปีงบ 2570 ยังไม่ครบเดือน): ไม่มีผู้ป่วยจำหน่าย"]);
});

test("auto analysis: date range compares the whole range with the same range last year", () => {
  const range = { start: "2026-10-15", end: "2026-11-30" };
  const d = data(REAL.filter((r) => r.month >= "2026-10" && r.month <= "2026-11"), REAL.filter((r) => r.month < "2026-10"), {
    fy: null, range, months: rangeMonths(range.start, range.end), through: range.end,
  });
  const [overall] = buildAnalysis(d, [], []);
  assert.match(overall, /^ช่วงวันที่จำหน่าย 15 ต\.ค\. 2569 – 30 พ\.ย\. 2569 เทียบกับช่วงเดียวกันปีก่อน: จำหน่าย 1,524 ราย/);
  assert.doesNotMatch(overall, /เทียบกับ ต\.ค\./); // ต.ค. ไม่เต็มเดือน = ไม่มีเทียบรายเดือน
});
