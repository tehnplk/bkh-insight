// รัน: node --test src/app/api/opd/overview/overview.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { CARD_IDS, MONTH_SQL, baseSql, cardSql, depFilter } from "./sql.ts";
import { CARRIERS, MEASURES, STAGES, addDays, aggregate, avgMin, baseVisits, buildDaily, buildGroups, buildOverview, compareYears, coverage, depLabel, fiscalMonths, monthRanges, sameDayLastYear, spanMonths, groupView } from "./overview.ts";

const row = (date, dep, appt, stage, n, sec = 0, lab = false, rx = false, carrier = "") => ({ date, dep, appt, lab, rx, carrier, stage, n, sec });

test("rows add up: average = Σsec ÷ Σn, coverage = n ÷ visits", () => {
  const a = aggregate([
    row("2026-11-01", "010", false, "VISITS", 10),
    row("2026-11-01", "010", false, "WAIT_DOCTOR", 2, 2 * 600),
    row("2026-11-02", "010", true, "VISITS", 10),
    row("2026-11-02", "010", true, "WAIT_DOCTOR", 3, 3 * 1200),
  ]);
  assert.equal(a.visits, 20);
  assert.equal(avgMin(a, "WAIT_DOCTOR"), (1200 + 3600) / 5 / 60);
  assert.equal(coverage(a, "WAIT_DOCTOR"), 0.25);
  assert.equal(avgMin(a, "LAB"), null);
  assert.equal(coverage(aggregate([]), "LAB"), null);
});

test("wait for doctor splits by lab order: parts add up to the whole, coverage divides by the group's own visits", () => {
  const a = aggregate([
    row("2026-11-01", "010", false, "VISITS", 10, 0, true),
    row("2026-11-01", "010", false, "WAIT_DOCTOR", 4, 4 * 5400, true),
    row("2026-11-01", "010", true, "VISITS", 5, 0, false),
    row("2026-11-01", "010", true, "WAIT_DOCTOR", 1, 1800, false),
    row("2026-11-01", "010", true, "TOTAL", 5, 5 * 3600, false),
  ]);
  assert.deepEqual([avgMin(a, "WAIT_DOCTOR_LAB"), avgMin(a, "WAIT_DOCTOR_NOLAB")], [90, 30]);
  assert.equal(avgMin(a, "WAIT_DOCTOR"), (4 * 5400 + 1800) / 5 / 60);
  assert.equal(a.n.WAIT_DOCTOR_LAB + a.n.WAIT_DOCTOR_NOLAB, a.n.WAIT_DOCTOR);
  assert.deepEqual([baseVisits(a, "WAIT_DOCTOR_LAB"), baseVisits(a, "WAIT_DOCTOR_NOLAB"), baseVisits(a, "WAIT_DOCTOR")], [10, 5, 15]);
  assert.deepEqual([coverage(a, "WAIT_DOCTOR_LAB"), coverage(a, "WAIT_DOCTOR_NOLAB"), coverage(a, "WAIT_DOCTOR")], [0.4, 0.2, 5 / 15]);
  assert.equal(coverage(aggregate([row("2026-11-01", "010", false, "VISITS", 3)]), "WAIT_DOCTOR_LAB"), null);
  assert.equal(a.n.TOTAL, 5);
  assert.deepEqual(MEASURES.filter((s) => STAGES.includes(s)), [...STAGES]);
});

test("stage definitions in the SQL: screen/doctor sum HOSxP service_time_second of finished rounds, wait starts at the end of the first screening", () => {
  for (const [code, col] of [["OPD-SCREEN", "scr_sec"], ["OPD-DOCTOR", "doc_sec"]])
    // ELSE NULL: รอบที่ยังไม่จบ (end ว่าง) หรือไม่มีรอบเลย ต้องไม่เป็น 0 นาที
    assert.ok(MONTH_SQL.includes(`SUM(IF(t.ovst_service_time_type_code = '${code}' AND t.service_end_datetime IS NOT NULL, t.service_time_second, NULL)) AS ${col}`), col);
  // ห้ามกลับไปใช้ end − begin ของแถว (แถวที่เปิดหน้าค้างไว้ยาวเกินจริง)
  assert.ok(!MONTH_SQL.includes("TIMESTAMPDIFF(SECOND, t.service_begin_datetime"));
  assert.ok(MONTH_SQL.includes("MIN(IF(t.ovst_service_time_type_code = 'OPD-SCREEN', t.service_end_datetime, NULL)) AS scr_end0"));
  // ER ไม่มี OPD-SCREEN: ใช้เริ่ม OPD-ER แล้ว triage แทนเฉพาะจุดเริ่ม/จบคัดกรอง ไม่ใช่เวลาคัดกรอง
  assert.ok(MONTH_SQL.includes("COALESCE(s.scr_beg0, s.er_beg, er.triage_datetime) AS scr_beg, COALESCE(s.scr_end0, s.er_beg, er.triage_datetime) AS scr_end1, s.scr_sec,"));
  assert.ok(!/OPD-ER'[^)]*service_time_second/.test(MONTH_SQL));
  assert.ok(MONTH_SQL.includes("TIMESTAMPDIFF(SECOND, y.scr_end1, y.doc_beg) AS wd"));
  // vsttime แทนเวลาลงทะเบียนได้เฉพาะจุดเริ่มของเวลารวม (new_visit) รอคัดกรองใช้ reg_end ตรงๆ
  assert.equal(MONTH_SQL.split("vsttime").length, 2);
  assert.ok(MONTH_SQL.includes("COALESCE(s.reg_end, TIMESTAMP(o.vstdate, o.vsttime)) AS new_visit"));
  assert.ok(MONTH_SQL.includes("TIMESTAMPDIFF(SECOND, y.reg_end, y.scr_beg) AS ws"));
});

test("drug wait and total end at rx_finish: last pharmacy record when drugs were ordered (NULL if none), else end of the first doctor round; drug wait starts at the last doctor round ending by rx_finish", () => {
  // EXISTS ของ opitemrece ต้องอยู่หลัง ovstost 99 และใช้ ix_vn (MyISAM 19 ล้านแถว)
  assert.ok(MONTH_SQL.includes("IF(pd.vn IS NOT NULL, s.doc_endn, IF(o.ovstost = '99' AND EXISTS (SELECT 1 FROM opitemrece i FORCE INDEX (ix_vn) WHERE i.vn = o.vn AND i.icode LIKE '1%'), r.rx_last, s.doc_end1)) AS rx_finish"));
  assert.ok(MONTH_SQL.includes("MAX(d.rx_dispenser_datetime) AS rx_last") && !MONTH_SQL.includes("rx_dispenser_type_id IN"));
  assert.ok(MONTH_SQL.includes("TIMESTAMPDIFF(SECOND, (SELECT MAX(t5.service_end_datetime) FROM ovst_service_time t5 WHERE t5.vn = y.vn AND t5.ovst_service_time_type_code = 'OPD-DOCTOR' AND t5.service_end_datetime <= y.rx_finish), y.rx_finish)) AS wdr"));
  assert.ok(MONTH_SQL.includes("SELECT o.vn, o.vstdate, o.main_dep,") && !MONTH_SQL.includes("y.doc_end1"));
  assert.equal(MONTH_SQL.split("?").length - 1, 10);
  assert.ok(MONTH_SQL.includes("TIMESTAMPDIFF(SECOND, y.new_visit, y.rx_finish) AS tot"));
  // ไม่มียา = 0 นาที ต้องนับเป็นครั้งที่วัดได้
  const a = aggregate([row("2026-11-01", "010", false, "VISITS", 4), row("2026-11-01", "010", false, "WAIT_DRUG", 2, 0), row("2026-11-01", "010", false, "WAIT_DRUG", 1, 3600, false, true)]);
  assert.deepEqual([avgMin(a, "WAIT_DRUG"), coverage(a, "WAIT_DRUG")], [20, 0.75]);
});

test("fiscal months and ranges: Oct..Sep, current month cut at today, live = this + previous month", () => {
  assert.deepEqual([fiscalMonths(2570)[0], fiscalMonths(2570)[11]], ["2026-10", "2027-09"]);
  const r = monthRanges(2570, "2026-12-08");
  assert.deepEqual(r.map((x) => [x.month, x.end, x.live]), [["2026-10", "2026-10-31", false], ["2026-11", "2026-11-30", true], ["2026-12", "2026-12-08", true]]);
  assert.equal(monthRanges(2569, "2026-12-08").length, 12);
});

test("dates: 30-day window, same day last year, compare years from FIRST_FY", () => {
  assert.equal(addDays("2026-12-08", -29), "2026-11-09");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
  assert.equal(sameDayLastYear("2028-02-29"), "2027-02-28");
  assert.deepEqual(compareYears(2570), [2568, 2569, 2570]);
  assert.deepEqual(compareYears(2569), [2568, 2569]);
  assert.deepEqual(compareYears(2568), [2568]);
});

test("department label drops the code prefix", () => {
  assert.equal(depLabel("053-คลินิกพรีเมียม"), "คลินิกพรีเมียม");
  assert.equal(depLabel("ห้องบัตร"), "ห้องบัตร");
});

test("overview: total, per month, last 30 days (not before FY start), appt split, top departments", () => {
  const rows = [
    row("2026-10-02", "010", true, "VISITS", 5),
    row("2026-10-02", "010", true, "TOTAL", 5, 5 * 3600),
    row("2026-11-20", "020", false, "VISITS", 8),
    row("2026-11-20", "020", false, "TOTAL", 4, 4 * 1800),
    row("2026-11-20", "", false, "VISITS", 1),
  ];
  const v = buildOverview(rows, { fy: 2570, start: "2026-10-01", through: "2026-11-25", depName: (c) => `${c}-แผนก${c}` });
  assert.equal(v.total.visits, 14);
  assert.equal(avgMin(v.total, "TOTAL"), (5 * 3600 + 4 * 1800) / 9 / 60);
  assert.equal(v.by_month.length, 12);
  assert.deepEqual(v.by_month.slice(0, 3).map((m) => m && m.visits), [5, 9, null]);
  assert.equal(v.last30.from, "2026-10-27");
  assert.equal(v.last30.agg.visits, 9);
  assert.equal(v.appt.visits, 5);
  assert.equal(v.walkin.visits, 9);
  assert.deepEqual(v.deps.map((d) => [d.code, d.name, d.agg.visits]), [["020", "แผนก020", 8], ["010", "แผนก010", 5], ["", "ไม่ระบุ", 1]]);
  // ต้นปีงบไม่ถึง 30 วัน: ช่วงเริ่มที่วันแรกของปีงบ
  assert.equal(buildOverview(rows, { fy: 2570, start: "2026-10-01", through: "2026-10-10", depName: String }).last30.from, "2026-10-01");
});

test("daily: months a range touches use the same ranges as the main view (shared cache keys)", () => {
  const today = "2026-12-08";
  const span = spanMonths("2026-09-20", "2026-12-08", today);
  assert.deepEqual(span.map((r) => r.month), ["2026-09", "2026-10", "2026-11", "2026-12"]);
  const main = [...monthRanges(2569, today), ...monthRanges(2570, today)];
  for (const r of span) assert.deepEqual(r, main.find((m) => m.month === r.month));
  assert.deepEqual(spanMonths("2026-12-01", "2026-12-01", today).map((r) => r.end), ["2026-12-08"]);
  assert.deepEqual(spanMonths("2027-01-31", "2027-02-01", "2027-03-01").map((r) => [r.month, r.end]), [["2027-01", "2027-01-31"], ["2027-02", "2027-02-28"]]);
});

test("daily: every day of the range (empty days = 0), rows outside dropped, appt counted from VISITS", () => {
  const rows = [
    row("2026-11-30", "010", true, "VISITS", 99),
    row("2026-12-01", "010", true, "VISITS", 4),
    row("2026-12-01", "010", true, "TOTAL", 2, 2 * 3600),
    row("2026-12-01", "020", false, "VISITS", 6),
    row("2026-12-03", "020", false, "VISITS", 1),
  ];
  const v = buildDaily(rows, "2026-12-01", "2026-12-03");
  assert.deepEqual(v.days.map((d) => [d.date, d.agg.visits, d.appt]), [["2026-12-01", 10, 4], ["2026-12-02", 0, 0], ["2026-12-03", 1, 0]]);
  assert.equal(avgMin(v.days[0].agg, "TOTAL"), 60);
  assert.deepEqual([v.total.agg.visits, v.total.appt], [11, 4]);
});

test("groups: lab/rx split sums to the unsplit totals, per day and per department, dep filter applies", () => {
  // แถวที่แยก lab/rx ของวันและแผนกเดียวกัน ต้องรวมกลับได้เท่า buildDaily
  const rows = [
    row("2026-12-01", "010", true, "VISITS", 3, 0, true, true),
    row("2026-12-01", "010", true, "TOTAL", 3, 3 * 3600, true, true),
    row("2026-12-01", "010", false, "VISITS", 2, 0, true, false),
    row("2026-12-01", "010", false, "TOTAL", 1, 1800, true, false),
    row("2026-12-01", "020", false, "VISITS", 5, 0, false, true),
    row("2026-12-01", "020", false, "TOTAL", 5, 5 * 1200, false, true),
    row("2026-12-01", "020", false, "DOCTOR", 5, 5 * 300, false, true),
    row("2026-12-02", "", false, "VISITS", 1, 0, false, false),
    row("2026-11-30", "010", false, "VISITS", 50, 0, true, true),
  ];
  const g = buildGroups(rows, "2026-12-01", "2026-12-02", (c) => `${c}-แผนก${c}`);
  assert.deepEqual(g.deps, [{ code: "010", name: "แผนก010" }, { code: "020", name: "แผนก020" }, { code: "-", name: "ไม่ระบุ" }]);
  const daily = buildDaily(rows, "2026-12-01", "2026-12-02");
  for (const by of ["lab", "rx"]) {
    const v = groupView(g, 2, by, []);
    v.days.forEach(([yes, no], i) => {
      assert.equal(yes.visits + no.visits, daily.days[i].agg.visits);
      assert.equal(yes.n.TOTAL + no.n.TOTAL, daily.days[i].agg.n.TOTAL);
      assert.equal(yes.sec.TOTAL + no.sec.TOTAL, daily.days[i].agg.sec.TOTAL);
    });
    assert.equal(v.total[0].visits + v.total[1].visits, daily.total.agg.visits);
    assert.equal(v.deps.reduce((s, d) => s + d.agg[0].sec.TOTAL + d.agg[1].sec.TOTAL, 0), daily.total.agg.sec.TOTAL);
  }
  const lab = groupView(g, 2, "lab", []);
  assert.deepEqual([lab.total[0].visits, lab.total[1].visits], [5, 6]);
  assert.equal(avgMin(lab.total[0], "TOTAL"), (3 * 3600 + 1800) / 4 / 60);
  const rx = groupView(g, 2, "rx", ["020"]);
  assert.deepEqual([rx.total[0].visits, rx.total[1].visits], [5, 0]);
  assert.deepEqual(rx.deps.map((d) => d.code), ["020"]);
  assert.equal(avgMin(rx.days[0][0], "TOTAL"), 20);
});

const opts = {
  fy: 2570, start: "2026-10-01", through: "2026-12-09", last30: "2026-11-10",
  years: [{ fy: 2569, start: "2025-10-01", end: "2026-09-30" }, { fy: 2570, start: "2026-10-01", end: "2026-12-09" }],
  prev: { fy: 2569, start: "2025-10-01", end: "2025-12-09" },
  day: { start: "2026-11-01", end: "2026-11-07" }, groupBy: "lab", deps: [],
};

test("card SQL: every card builds one statement with the dates inlined in place of the 10 placeholders", () => {
  assert.equal(MONTH_SQL.split("?").length, 11);
  const base = baseSql({ start: "2026-11-01", end: "2026-11-07" });
  assert.ok(!base.includes("?"));
  assert.equal(base.match(/BETWEEN '2026-11-01' AND '2026-11-07'/g).length, 5);
  for (const id of CARD_IDS) {
    const sql = cardSql(id, opts);
    assert.ok(!sql.includes(";") && !sql.includes("?"), id);
  }
  // รายการขั้นตอนของ sql.ts ต้องตรง STAGES ของ overview.ts
  for (const s of STAGES) assert.ok(cardSql("trend", opts).includes(` AS ${s.toLowerCase()}_min`), s);
  // ทุกการ์ดที่มีรอพบแพทย์มีค่าแยกมี/ไม่มีแล็บ ซึ่ง _pct หารด้วย visit ของกลุ่มนั้น
  for (const id of ["kpi", "stage", "appt", "trend", "deps", "compare", "daily"]) {
    const sql = cardSql(id, opts);
    for (const [k, v] of [["lab", 1], ["nolab", 0]])
      assert.ok(sql.includes(`NULLIF(SUM(IF(b.stage = 'VISITS' AND b.has_lab = ${v}, b.n, 0)), 0)) AS wait_doctor_${k}_pct`), `${id} ${k}`);
  }
  assert.equal(cardSql("compare", opts).split("UNION ALL\nSELECT 'fy").length, 2);
  assert.ok(cardSql("kpi", opts).includes("'fy2569_same'"));
  assert.ok(!cardSql("kpi", { ...opts, prev: null }).includes("UNION ALL\nSELECT 3"));
  assert.ok(cardSql("groups", { ...opts, groupBy: "rx" }).includes("b.has_rx = 1"));
  assert.throws(() => baseSql({ start: "2026-11-01' OR 1=1 --", end: "2026-11-07" }));
  assert.throws(() => cardSql("daily", { ...opts, day: undefined }));
});

test("card SQL: department filter inlines only plain codes ('-' = no department), anything else = no filter", () => {
  assert.equal(depFilter([]), "");
  assert.equal(depFilter(["010", "-"]), "WHERE COALESCE(b.main_dep, '') IN ('010', '')\n");
  assert.equal(depFilter(["010", "x' OR '1"]), "");
  assert.ok(cardSql("groups", { ...opts, deps: ["053"] }).includes("IN ('053')"));
});

test("home delivery: no drug wait or pharmacy time, total ends at the last doctor round, carrier by company id", () => {
  assert.ok(MONTH_SQL.includes("LEFT JOIN prscrpt_delivery pd ON pd.vn = o.vn"));
  assert.ok(MONTH_SQL.includes("LEFT JOIN prscrpt_delivery_company pc ON pc.prscrpt_delivery_company_id = pd.prscrpt_delivery_company_id"));
  assert.ok(MONTH_SQL.includes("MAX(IF(t.ovst_service_time_type_code = 'OPD-DOCTOR', t.service_end_datetime, NULL)) AS doc_endn"));
  assert.ok(MONTH_SQL.includes("IF(y.carrier <> '', 0, TIMESTAMPDIFF(SECOND, y.rx1, y.rx4)) AS drug"));
  assert.ok(MONTH_SQL.includes("IF(y.carrier <> '', 0, TIMESTAMPDIFF(SECOND, (SELECT MAX(t5.service_end_datetime)"));
  assert.ok(MONTH_SQL.includes("CASE WHEN pd.vn IS NULL THEN '' WHEN pd.prscrpt_delivery_company_id IN (1, 5) THEN 'post' WHEN pd.prscrpt_delivery_company_id IN (88, 99) THEN 'rider' WHEN pc.prscrpt_delivery_company_id IS NOT NULL THEN 'other' ELSE 'unknown' END AS carrier"));
  // ทุกค่าที่ SQL คืนอยู่ใน CARRIERS และ carrier อยู่ทั้ง SELECT และ GROUP BY ชั้นนอก
  assert.deepEqual([...CARRIERS].sort(), ["", "other", "post", "rider", "unknown"]);
  assert.ok(MONTH_SQL.startsWith("SELECT x.vstdate, x.main_dep, x.appt, x.has_lab, x.has_rx, x.carrier, st.stage,"));
  assert.ok(MONTH_SQL.endsWith("GROUP BY x.vstdate, x.main_dep, x.appt, x.has_lab, x.has_rx, x.carrier, st.stage"));
});

test("groups by carrier: one group per CARRIERS entry, sums back to the unsplit totals, card SQL has the same groups in order", () => {
  const rows = [
    row("2026-12-01", "010", false, "VISITS", 4, 0, false, true, ""),
    row("2026-12-01", "010", false, "TOTAL", 4, 4 * 3600, false, true, ""),
    row("2026-12-01", "010", false, "VISITS", 2, 0, false, false, "post"),
    row("2026-12-01", "010", false, "TOTAL", 2, 2 * 1200, false, false, "post"),
    row("2026-12-01", "020", true, "VISITS", 1, 0, false, false, "rider"),
    row("2026-12-01", "020", true, "TOTAL", 1, 600, false, false, "rider"),
    row("2026-12-02", "020", false, "VISITS", 3, 0, false, false, "unknown"),
    row("2026-12-02", "020", false, "VISITS", 1, 0, false, false, "other"),
  ];
  const g = buildGroups(rows, "2026-12-01", "2026-12-02", (c) => c);
  const v = groupView(g, 2, "carrier", []);
  const at = (c) => CARRIERS.indexOf(c);
  assert.equal(v.total.length, CARRIERS.length);
  assert.deepEqual(v.total.map((a) => a.visits), CARRIERS.map((c) => ({ post: 2, rider: 1, other: 1, unknown: 3, "": 4 })[c]));
  assert.equal(avgMin(v.total[at("post")], "TOTAL"), 20);
  assert.equal(avgMin(v.days[0][at("")], "TOTAL"), 60);
  assert.equal(v.days[1][at("unknown")].visits, 3);
  const daily = buildDaily(rows, "2026-12-01", "2026-12-02");
  assert.equal(v.total.reduce((s, a) => s + a.sec.TOTAL, 0), daily.total.agg.sec.TOTAL);
  // แยก lab/rx ยังเป็นสองกลุ่มแม้แถวต่างกันที่ carrier
  assert.deepEqual(groupView(g, 2, "rx", []).total.map((a) => a.visits), [4, 7]);
  assert.deepEqual(groupView(g, 2, "carrier", ["010"]).deps.map((d) => d.code), ["010"]);
  const sql = cardSql("groups", { ...opts, groupBy: "carrier" });
  const order = CARRIERS.map((c) => sql.indexOf(`b.carrier = '${c}', b.n, 0)) AS visits_${c || "none"}`));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), String(order));
  assert.ok(sql.includes("-(t.visits_post + t.visits_rider + t.visits_other + t.visits_unknown + t.visits_none)"));
});
