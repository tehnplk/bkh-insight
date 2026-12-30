// รัน: node --test src/app/api/fund/settle-report/report.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
// รวมยอด ค้นหา ตรวจ param และ route จริงกับฐานจำลอง (ไม่แตะฐานจริง)
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.session;"),
  "@/lib/db": stub("export const hisQuery = null; export const insightQuery = async (...a) => globalThis.insight(...a);"),
};
const src = new URL("../../../../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return { url: STUBS[spec], shortCircuit: true };
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, src).href, ctx);
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const { AMOUNTS, fundName, groupCases, kindsName, parseReport, searchCases, summarize, toCase } = await import("./report.ts");
const { GET } = await import("./route.ts");
const ExcelJS = (await import("exceljs")).default;

const raw = (o) => ({
  scheme: "UCS", patient_type: "IP", rep_no: "691100001", doc_no: "IPUCS256911_01", vn: null, an: "690000001", accounts: "1102050101.202",
  ref_date: "2026-10-05", receipt_date: "2026-11-20", receipt_no: "41200/1", debt: "0", settled: "0", diff_under: "0", diff_over: "0",
  other: "0", stm_elsewhere: "0", balance: "0", paid: "0", funds: {}, multi_rep: false, ...o,
});
const RAWS = [
  // ได้สองประเภท หนี้ก้อนเดียว ปิดส่วนต่างแล้ว
  raw({ debt: "10000.10", settled: "9000.05", diff_under: "1000.05", paid: "9000.05", funds: { AE: 1000.05, IP: 8000 } }),
  raw({ an: "690000002", receipt_date: "2026-12-01", receipt_no: "41200/9", doc_no: "IPUCS256911_01, IPUCS256912_01", debt: "500", settled: "700.1", diff_over: "200.1", paid: "700.1", funds: { IP: 700.1 } }),
  // ตัดช่วงอื่น + ปรับด้วยมือ ยังคงเหลือ
  raw({ rep_no: "691100002", an: "690000003", debt: "3000", settled: "1000", other: "-100", stm_elsewhere: "-400.2", balance: "1499.8", paid: "1400.2", funds: { IP: 1400.2 } }),
  raw({ rep_no: "691100002", patient_type: "OP", an: null, vn: "691005080000", debt: "350", settled: "350", paid: "400", funds: { INST: 350, PP: 50 } }),
  raw({ scheme: "LGO", rep_no: "691100001", patient_type: "OP", an: null, vn: "691005080001", doc_no: null, debt: "0.3", settled: "0.1", balance: "0.2", paid: "0.1", funds: { "กรณี / OPLGO": 0.1 } }),
  raw({ rep_no: "691100003", an: "690000004", debt: "50", diff_under: "50" }),
];
const cases = () => RAWS.map(toCase);
const cents = (v) => Math.round(v * 100);
const balanced = (r) => cents(r.debt) - cents(r.settled) - cents(r.diff_under) + cents(r.diff_over) + cents(r.other) === cents(r.balance);

test("สมการลงตัวทุกแถว ทุกกลุ่ม และยอดรวม", () => {
  const rows = cases();
  for (const r of [...rows, ...groupCases(rows, "rep"), ...groupCases(rows, "fund"), summarize(rows, false).totals]) assert.ok(balanced(r), JSON.stringify(r));
  assert.equal(rows[2].other, -500.2); // ปรับด้วยมือ + STM ช่วงอื่น
});

test("ผลรวมของสองมุมมองเท่ากันทุกคอลัมน์ และยอดจ่ายต่อประเภทรวมเท่ายอดจ่าย", () => {
  const rows = cases();
  const { totals, funds } = summarize(rows, false);
  for (const by of ["rep", "fund"]) {
    const groups = groupCases(rows, by);
    for (const k of AMOUNTS) assert.equal(groups.reduce((s, g) => s + cents(g[k]), 0), cents(totals[k]), `${by} ${k}`);
    assert.equal(groups.reduce((s, g) => s + g.cases, 0), rows.length);
  }
  assert.equal(funds.reduce((s, f) => s + cents(f.amount), 0), cents(totals.paid));
});

test("รายที่ได้หลายประเภทอยู่กลุ่มเดียวพร้อมหนี้ทั้งก้อน แต่นับในยอดจ่ายทุกประเภท", () => {
  const rows = cases();
  const sets = groupCases(rows, "fund");
  assert.deepEqual(sets.map((g) => [g.scheme, g.patient_type, g.kinds, g.cases, g.debt]), [
    ["UCS", "IP", "IP,AE", 1, 10000.1], ["UCS", "IP", "IP", 2, 3500], ["UCS", "OP", "INST,PP", 1, 350], ["LGO", "OP", "OPLGO", 1, 0.3], ["UCS", "IP", "NONE", 1, 50],
  ]);
  assert.deepEqual(summarize(rows, false).funds, [
    { key: "IP", amount: 10100.3, cases: 3 }, { key: "AE", amount: 1000.05, cases: 1 }, { key: "INST", amount: 350, cases: 1 },
    { key: "PP", amount: 50, cases: 1 }, { key: "OPLGO", amount: 0.1, cases: 1 },
  ]);
  assert.equal(kindsName("IP,AE"), "IP + AE");
  assert.match(fundName("INST"), /^INST .*อุปกรณ์/);
  assert.equal(kindsName("NONE"), "ไม่มียอดจ่าย");
});

test("กลุ่ม REP: เลขเดียวกันคนละสิทธิไม่รวมกัน, ใบเสร็จล่าสุดและเอกสารไม่ซ้ำ", () => {
  const reps = groupCases(cases(), "rep");
  assert.equal(reps.filter((r) => r.rep_no === "691100001").length, 2);
  assert.deepEqual([reps[0].receipt_no, reps[0].receipt_date, reps[0].receipts, reps[0].doc_no], ["41200/9", "2026-12-01", 2, "IPUCS256911_01, IPUCS256912_01"]);
});

test("multi_rep: นับรายเพื่อเตือน", () => {
  assert.equal(summarize([toCase(raw({ multi_rep: true })), ...cases()], false).multi, 1);
});

test("ค้นหา: กลุ่มที่ตรงได้ครบทุกราย, VN/AN ตรงตัว, INS = อุปกรณ์", () => {
  const rows = cases();
  assert.deepEqual(searchCases(rows, "rep", "690000001").map((r) => r.ref), ["690000001", "690000002"]);
  assert.equal(searchCases(rows, "rep", "69000000").length, 0); // VN/AN ไม่ครบ
  assert.equal(searchCases(rows, "rep", "ipucs256912").length, 2);
  assert.deepEqual(searchCases(rows, "fund", "ins").map((r) => r.ref), ["691005080000"]);
  assert.deepEqual(searchCases(rows, "cases", "0002").map((r) => r.ref), ["690000002", "690000003", "691005080000"]);
});

test("param: ช่วงวันของปีงบและเดือน, ค่าผิด = error", () => {
  const parse = (qs) => parseReport(new URLSearchParams(qs), "2026-12-30");
  const range = (qs) => { const { from, to } = parse(qs).query; return [from, to]; };
  assert.deepEqual(range(""), ["2026-10-01", "2027-09-30"]);
  assert.deepEqual(range("fy=2569&month=2026-02"), ["2026-02-01", "2026-02-28"]);
  assert.deepEqual(range("month=2026-12"), ["2026-12-01", "2026-12-31"]);
  for (const bad of ["fy=2571", "fy=x", "month=2026-09", "month=2026-1", "scheme=XXX", "type=op", "view=x", "rep=1", "rep=1&scheme=UCS"]) assert.equal(parse(bad).ok, false, bad);
});

/* ---------- route ---------- */

const get = (qs) => GET({ nextUrl: { searchParams: new URLSearchParams(qs) } });
let calls;
beforeEach(() => {
  calls = [];
  globalThis.session = { user: { name: "test" } };
  globalThis.insight = async (sql, args) => {
    calls.push(args);
    return RAWS;
  };
});

test("route: 401/400 ไม่แตะฐาน", async () => {
  for (const bad of ["fy=1", "view=rep&sort=kinds", "cf={\"kinds\":[\"IP\"]}", "view=fund&facet=kinds"]) assert.equal((await get(bad)).status, 400, bad);
  globalThis.session = null;
  assert.equal((await get("")).status, 401);
  assert.equal(calls.length, 0);
});

test("route: เรียง แบ่งหน้า กรอง และยอดรวมเป็นของทั้งผลกรอง", async () => {
  const rep = await (await get("fy=2570&sort=debt&dir=desc&pageSize=1")).json();
  assert.deepEqual(calls[0], ["2026-10-01", "2027-09-30"]);
  assert.deepEqual([rep.total, rep.rows.length, rep.rows[0].rep_no, rep.summary.cases], [5, 1, "691100001", 6]);
  const fund = await (await get("fy=2570&view=fund")).json();
  assert.deepEqual(fund.summary, rep.summary);

  const one = await (await get("fy=2570&view=cases&scheme=UCS&type=IP&rep=691100001")).json();
  assert.deepEqual([one.total, one.summary.sets.map((g) => g.kinds)], [2, ["IP,AE", "IP"]]);
  const set = await (await get("fy=2570&view=cases&scheme=UCS&type=IP&kinds=IP")).json();
  assert.deepEqual(set.rows.map((r) => r.rep_no), ["691100001", "691100002"]);
  assert.equal((await (await get(`fy=2570&view=cases&cf=${encodeURIComponent('{"kinds":["IP,AE"]}')}`)).json()).total, 1);
  assert.deepEqual((await (await get("fy=2570&view=cases&facet=kinds&facetQ=อุปกรณ์")).json()).values, [{ value: "INST,PP", label: kindsName("INST,PP"), count: 1 }]);
});

test("route: Excel ทั้งสามแบบ เงินเป็นตัวเลข และมียอดจ่ายคอลัมน์ละประเภท", async () => {
  for (const view of ["rep", "fund", "cases"]) {
    const res = await get(`fy=2570&view=${view}&format=xlsx&pageSize=1`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const ws = wb.worksheets[0];
    const head = ws.getRow(1).values;
    assert.equal(ws.rowCount, view === "cases" ? 7 : 6, view);
    const sum = (h) => ws.getColumn(head.indexOf(h)).values.slice(2).reduce((s, v) => s + cents(v ?? 0), 0);
    assert.equal(sum("ตั้งลูกหนี้ (บาท)"), 1390040, view);
    assert.equal(sum("จ่าย AE (บาท)"), 100005, view);
    assert.equal(typeof ws.getCell(2, head.indexOf("ตัดได้ (บาท)")).value, "number");
  }
});
