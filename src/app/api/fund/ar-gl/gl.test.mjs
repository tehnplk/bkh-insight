// รัน: node --test src/app/api/fund/ar-gl/gl.test.mjs
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// gl.ts/journal.ts import ไฟล์ข้างเคียงแบบไม่มีนามสกุล (ตามที่ Next/TS ต้องการ) จึงเติม .ts ให้
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const { glVoucher, glBook, glCode, GL_BOOKS } = await import("./gl.ts");

const UC = { account_code: "1102050101.201", account_name: "UC-OP ใน CUP", revenue_code: "4301020105.201", diff_under_code: "4301020105.239", diff_over_code: null };
const OFC = { account_code: "1102050101.401", account_name: "OFC-OP", revenue_code: "4301020105.401", diff_under_code: null, diff_over_code: null };
const g = (acc, kind, amount, o = {}) => ({ ...acc, kind, source: "rcpt_debt", n: 1, amount, ...o });
const pick = (l) => [l.code, l.dr, l.cr];

test("หักกลบ set/adjust/diff ต่อบัญชี เรียง ลูกหนี้ Dr → Cr → ส่วนต่าง Dr", () => {
  const v = glVoucher("2026-10-05", [
    g(OFC, "set", "500"),
    g(UC, "set", "1000.50"),
    g(UC, "adjust", "-100.25"),
    g(UC, "diff", "-200"),
  ]);
  assert.deepEqual(v.lines.map(pick), [
    ["1102050101.201", 700.25, 0],
    ["1102050101.401", 500, 0],
    ["4301020105.201", 0, 900.25],
    ["4301020105.401", 0, 500],
    ["4301020105.239", 200, 0],
  ]);
  assert.equal(v.dr, 1400.25);
  assert.equal(v.cr, 1400.25);
  assert.equal(v.error, null);
});

test("ยอดสุทธิติดลบกลับฝั่ง ไม่มีค่าติดลบและไม่มีบรรทัด 0", () => {
  const v = glVoucher("2026-10-06", [g(UC, "set", "50"), g(UC, "cancel", "-80"), g(OFC, "set", "10"), g(OFC, "cancel", "-10")]);
  assert.deepEqual(v.lines.map(pick), [["1102050101.201", 0, 30], ["4301020105.201", 30, 0]]);
  assert.ok(v.lines.every((l) => l.dr >= 0 && l.cr >= 0 && l.dr + l.cr > 0));
});

test("map .203 → .20301 ตั้งแต่ปีงบ 2570 เท่านั้น", () => {
  const acc = { account_code: "1102050101.203", account_name: "UC นอก CUP", revenue_code: "4301020105.203", diff_under_code: null, diff_over_code: null };
  assert.deepEqual(glVoucher("2026-10-01", [g(acc, "set", "10")]).lines.map(pick), [["1102050101.20301", 10, 0], ["4301020105.20301", 0, 10]]);
  assert.deepEqual(glVoucher("2026-09-30", [g(acc, "set", "10")]).lines.map(pick), [["1102050101.203", 10, 0], ["4301020105.203", 0, 10]]);
  assert.equal(glCode("1102050101.201", "2026-10-01"), "1102050101.201");
});

test("บัญชีไม่ระบุที่ยอดไม่ 0 = ใบใช้ไม่ได้ ; หักกลบเป็น 0 ในวันเดียว = ใช้ได้", () => {
  const none = { account_code: null, account_name: null, revenue_code: null, diff_under_code: null, diff_over_code: null };
  const bad = glVoucher("2026-10-07", [g(UC, "set", "100"), g(none, "set", "6490")]);
  assert.match(bad.error, /ยังไม่กำหนดบัญชี/);
  assert.deepEqual(bad.lines.map(pick), [["1102050101.201", 100, 0], ["4301020105.201", 0, 100]]);
  const ok = glVoucher("2026-10-07", [g(UC, "set", "100"), g(none, "set", "6490"), g(none, "reverse", "-6490")]);
  assert.equal(ok.error, null);
});

test("สมุดขาย OP/IP กรองตามฝั่งและ source ของหนี้ แยกใบตามวัน ไม่มีรับชำระ", () => {
  const r = (date, o) => ({ entry_date: date, patient_type: "OP", ...g(UC, "set", "10"), ...o });
  const rows = [
    r("2026-10-02"),
    r("2026-10-01"),
    r("2026-10-01", { patient_type: "IP", source: "ipt", amount: "7" }),
    r("2026-10-01", { patient_type: "IP", source: "ipt", kind: "diff", amount: "-2" }),
    r("2026-10-01", { source: "stm", kind: "settle", amount: "-5" }),
    r("2026-10-01", { kind: "settle", amount: "-5" }),
    r("2026-10-01", { patient_type: "IP", source: "ipt", kind: "settle", amount: "-5" }),
  ];
  assert.deepEqual(glBook(rows, "op").map((v) => [v.date, v.dr]), [["2026-10-01", 10], ["2026-10-02", 10]]);
  const [ip] = glBook(rows, "ip");
  assert.deepEqual(ip.lines.map(pick), [["1102050101.201", 5, 0], ["4301020105.201", 0, 7], ["4301020105.239", 2, 0]]);
});

test("สมุดทั่วไป: ตัดเหมาจ่ายและเงินรับล่วงหน้าต่างด้าว ไม่รวมตั้งหนี้และรับเงิน STM/manual", () => {
  const cap = { clear_code: "4301020105.214", clear_short_code: "4301020105.229", source: "capitation" };
  const FWF = { account_code: "1102050101.501", account_name: "ต่างด้าว OP", revenue_code: "4301020104.501", diff_under_code: "4301020105.241", diff_over_code: null };
  const r = (acc, kind, amount, o) => ({ entry_date: "2026-10-31", patient_type: "OP", ...g(acc, kind, amount, o) });
  const [v, ...rest] = glBook([
    r(UC, "settle", "-800", cap),
    r(UC, "diff", "-200", cap),
    r(FWF, "settle", "-300", { source: "fwf" }),
    r(FWF, "diff", "-50", { source: "fwf" }),
    r(UC, "set", "1000"),
    r(UC, "settle", "-40", { source: "stm" }),
    r(UC, "diff", "-10", { source: "stm" }),
    r(UC, "settle", "-40", { source: "manual" }),
  ], "general");
  assert.equal(rest.length, 0);
  assert.deepEqual(v.lines.map(pick), [
    ["1102050101.201", 0, 1000],
    ["1102050101.501", 0, 350],
    ["2103010103.502", 300, 0],
    ["4301020105.214", 800, 0],
    ["4301020105.229", 200, 0],
    ["4301020105.241", 50, 0],
  ]);
  assert.equal(v.error, null);
});

test("แต่ละแถวอยู่ได้ไม่เกินหนึ่งสมุด และ settle/diff ของ stm/manual (สมุดเงินรับ) ไม่อยู่ในสมุดใดเลย", () => {
  for (const source of ["rcpt_debt", "ipt", "stm", "manual", "fwf", "capitation"])
    for (const patient_type of ["OP", "IP"])
      for (const kind of ["set", "adjust", "cancel", "reverse", "diff", "settle"]) {
        const row = { entry_date: "2026-10-01", patient_type, ...g(UC, kind, "1", { source }) };
        const books = Object.keys(GL_BOOKS).filter((b) => GL_BOOKS[b].pick(row));
        assert.ok(books.length <= 1, `${source} ${patient_type} ${kind}: ${books}`);
        if (source === "stm" || source === "manual") assert.deepEqual(books, [], `${source} ${kind}`);
      }
});

test("หนี้ก่อน 1 ต.ค. 2569 ไม่อยู่ในไฟล์ แยกให้การเงินตรวจ ; วันที่มีแต่หนี้เก่าใช้ไม่ได้", () => {
  const r = (date, o) => ({ entry_date: date, patient_type: "OP", ...g(UC, "set", "10"), ...o });
  const [a, b] = glBook([
    r("2026-10-03"),
    r("2026-10-03", { kind: "cancel", amount: "-4", prior_ref: true }),
    r("2026-10-04", { kind: "reverse", amount: "-6", prior_ref: true }),
  ], "op");
  assert.deepEqual(a.lines.map(pick), [["1102050101.201", 10, 0], ["4301020105.201", 0, 10]]);
  assert.equal(a.error, null);
  assert.deepEqual(a.prior.lines.map(pick), [["1102050101.201", 0, 4], ["4301020105.201", 4, 0]]);
  assert.deepEqual([b.lines.length, b.prior.lines.map(pick)], [0, [["1102050101.201", 0, 6], ["4301020105.201", 6, 0]]]);
  assert.match(b.error, /หนี้ก่อน 1 ต.ค. 2569/);
});

test("รหัสบัญชีผิดรูปแบบ = ใบใช้ไม่ได้", () => {
  const bad = glVoucher("2026-10-31", [{ ...g(UC, "settle", "-5"), source: "capitation", clear_code: "4301-214", clear_short_code: null }]);
  assert.match(bad.error, /4301-214/);
});
