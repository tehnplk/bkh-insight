// รัน: node --test src/app/api/fund/ar-gl/gl.test.mjs
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// gl.ts/journal.ts import ไฟล์ข้างเคียงแบบไม่มีนามสกุลและใช้ "@/" (ตามที่ Next/TS ต้องการ) จึงแปลงให้
const src = new URL("../../../../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, src).href, ctx);
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const { glVoucher, glBook, glCode, GL_BOOKS } = await import("./gl.ts");
const { bookExports, bookMissing } = await import("./books.ts");
const { glHash } = await import("./receipt/history.ts");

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

const PA = { account_code: "1102050102.106", account_name: "ค้างชำระ OP", revenue_code: "4301020104.106", diff_under_code: null, diff_over_code: null };
test("สมุดขาย (ข้อ 1, 3): ใบเดียวต่อวัน OP ก่อนแล้ว IP ไม่หักกลบข้ามฝั่ง, ค้างชำระ .106 อยู่ด้วย, ไม่มีรับชำระ", () => {
  const r = (date, o) => ({ entry_date: date, patient_type: "OP", ...g(UC, "set", "10"), ...o });
  const rows = [
    r("2026-10-02"),
    r("2026-10-01", { patient_type: "IP", source: "ipt", amount: "7" }),
    r("2026-10-01", { patient_type: "IP", source: "ipt", kind: "diff", amount: "-2" }),
    r("2026-10-01"),
    r("2026-10-01", { ...PA, source: "arrears", amount: "20" }),
    r("2026-10-01", { ...PA, source: "arrears", kind: "settle", amount: "-15" }),
    r("2026-10-01", { source: "stm", kind: "settle", amount: "-5" }),
    r("2026-10-01", { kind: "settle", amount: "-5" }),
    r("2026-10-01", { patient_type: "IP", source: "ipt", kind: "settle", amount: "-5" }),
  ];
  const [a, b] = glBook(rows, "sales");
  assert.deepEqual([a.date, b.date, b.dr], ["2026-10-01", "2026-10-02", 10]);
  // บัญชี .201/รายได้ .201 ใช้ทั้งสองฝั่งในตัวอย่างนี้ จึงมีสองบรรทัด (ช่วง OP แล้วช่วง IP)
  assert.deepEqual(a.lines.map(pick), [
    ["1102050101.201", 10, 0], ["1102050102.106", 20, 0], ["4301020104.106", 0, 20], ["4301020105.201", 0, 10],
    ["1102050101.201", 5, 0], ["4301020105.201", 0, 7], ["4301020105.239", 2, 0],
  ]);
  assert.deepEqual([a.dr, a.cr, a.error], [37, 37, null]);
  // ช่วงหนึ่งหักกลบเป็น 0 ไม่ทำให้ทั้งใบใช้ไม่ได้
  const [z] = glBook([r("2026-10-03"), r("2026-10-03", { kind: "cancel", amount: "-10" }), r("2026-10-03", { patient_type: "IP", source: "ipt" })], "sales");
  assert.deepEqual([z.lines.length, z.error], [2, null]);
});

test("สมุดทั่วไป: ตัดเหมาจ่าย, เงินรับล่วงหน้าต่างด้าว และปรับปรุงด้วยมือ (ข้อ 2) ไม่รวมตั้งหนี้และรับเงิน STM/manual", () => {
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
    r(UC, "adjust", "-30", { source: "manual" }),
  ], "general");
  assert.equal(rest.length, 0);
  assert.deepEqual(v.lines.map(pick), [
    ["1102050101.201", 0, 1030],
    ["1102050101.501", 0, 350],
    ["2103010103.502", 300, 0],
    ["4301020105.201", 30, 0],
    ["4301020105.214", 800, 0],
    ["4301020105.229", 200, 0],
    ["4301020105.241", 50, 0],
  ]);
  assert.equal(v.error, null);
});

test("สมุดทั่วไป (ข้อ 5, 5 ธ.ค. 2569): โอนคงเหลือบัตรต่างด้าวหมดอายุลงวันที่โอน Dr .502 / Cr .503 OP + .504 IP ตาม op_pct และ Dr .101 / Cr .102 ; ไม่กำหนดสัดส่วน = ใบวันนั้นใช้ไม่ได้", () => {
  const rel = { entry_date: "2026-11-15", patient_type: "", account_code: null, account_name: null, kind: "release", source: "fwf", revenue_code: null, diff_under_code: null, diff_over_code: null, prior_ref: false, n: 2, amount: "1500", op_pct: "40.00" };
  const [v] = glBook([rel], "general");
  assert.equal(v.date, "2026-11-15");
  assert.deepEqual(v.lines.map(pick), [["1101030102.101", 1500, 0], ["1101030102.102", 0, 1500], ["4301020106.503", 0, 600], ["4301020106.504", 0, 900], ["2103010103.502", 1500, 0]]);
  assert.equal(v.error, null);
  assert.deepEqual(glBook([rel], "sales"), []);
  const [u] = glBook([{ ...rel, op_pct: null }], "general");
  assert.match(u.error, /ยังไม่กำหนดบัญชี.*ยังไม่กำหนดสัดส่วน OP\) -1500\.00/);
});

test("แต่ละแถวอยู่ได้ไม่เกินหนึ่งช่วงของหนึ่งสมุด ; settle/diff ของ stm/manual (สมุดเงินรับ) ไม่อยู่ในสมุดใดเลย ; รับชำระจากใบเสร็จ HOSxP อยู่สมุดกลับรายการค้างชำระเท่านั้น", () => {
  for (const source of ["rcpt_debt", "ipt", "stm", "manual", "fwf", "capitation", "arrears"])
    for (const patient_type of ["OP", "IP"])
      for (const kind of ["set", "adjust", "cancel", "reverse", "diff", "settle"]) {
        const row = { entry_date: "2026-10-01", patient_type, ...g(UC, kind, "1", { source }) };
        const hits = Object.keys(GL_BOOKS).flatMap((b) => GL_BOOKS[b].blocks.filter((pick) => pick(row)).map(() => b));
        assert.ok(hits.length <= 1, `${source} ${patient_type} ${kind}: ${hits}`);
        // ค้างชำระมีแค่ set/adjust/settle (constraint)
        if (source === "arrears" && kind === "settle") assert.deepEqual(hits, ["arrears"]);
        if ((source === "stm" || source === "manual") && kind === "settle") assert.deepEqual(hits, [], `${source} ${kind}`);
        if ((source === "stm" || source === "manual") && kind === "diff") assert.deepEqual(hits, [], `${source} ${kind}`);
        if (source === "manual" && kind === "adjust") assert.deepEqual(hits, ["general"]);
        if (source === "arrears" && kind === "set") assert.deepEqual(hits, ["sales"]);
      }
});

test("ประวัติ (ข้อ 4): ใหม่ → ยอดเดิมโหลดซ้ำ → ยืนยันแล้วไม่มีไฟล์ ; ยอดเปลี่ยนไม่ปล่อยพร้อมยอดเก่า → ใหม่ ; ใบที่หายแสดงใน missing ; ใบใช้ไม่ได้ไม่ปล่อย", () => {
  const r = (date, amount) => ({ entry_date: date, patient_type: "OP", ...g(UC, "set", amount) });
  const vs = glBook([r("2026-11-01", "10"), r("2026-11-02", "5")], "sales");
  const rec = (v, o = {}) => ({ id: "1", kind: "sales", key: v.date, smt_batch: null, doc_date: v.date, hash: glHash(v.lines), lines: v.lines, exported_by: "ก", exported_at: "2026-11-03 09:00", confirmed_by: null, confirmed_at: null, ...o });
  const states = (history, rows = vs) => bookExports("sales", rows, history).map((e) => [e.date, e.state, e.file]);
  assert.deepEqual(states([]), [["2026-11-01", "new", "gl-sales-2026-11-01.xlsx"], ["2026-11-02", "new", "gl-sales-2026-11-02.xlsx"]]);
  assert.deepEqual(states([rec(vs[0])]).map((x) => x[1]), ["again", "new"]);
  assert.deepEqual(states([rec(vs[0], { confirmed_by: "ข", confirmed_at: "2026-11-04 10:00" })]).map((x) => x[1]), ["imported", "new"]);
  // ประวัติของสมุดอื่นที่ key เดียวกันไม่เกี่ยว
  assert.deepEqual(states([rec(vs[0], { kind: "general" })]).map((x) => x[1]), ["new", "new"]);
  const changed = glBook([r("2026-11-01", "12")], "sales");
  const [held] = bookExports("sales", changed, [rec(vs[0])]);
  assert.equal(held.state, "held");
  assert.match(held.reasons[0], /ข้อมูลเปลี่ยนจากที่ส่งออก.*1102050101\.201 Dr 10\.00 → 12\.00/);
  const [after] = bookExports("sales", changed, [rec(vs[0], { confirmed_by: "ข", confirmed_at: "2026-11-04 10:00" })]);
  assert.deepEqual([after.state, after.reasons.length], ["held", 1]);
  assert.match(after.reasons[0], /เปลี่ยนหลังนำเข้า GL แล้ว/);
  assert.deepEqual(bookMissing("sales", "2026-11", changed, [rec(vs[0]), rec(vs[1], { id: "2" }), rec(vs[1], { id: "3", kind: "general" })]).map((h) => h.id), ["2"]);
  const none = { account_code: null, account_name: null, revenue_code: null, diff_under_code: null, diff_over_code: null };
  const [bad] = bookExports("sales", glBook([{ ...r("2026-11-05", "10"), ...none }], "sales"), []);
  assert.equal(bad.state, "held");
});

test("หนี้ก่อน 1 ต.ค. 2569 ไม่อยู่ในไฟล์ แยกให้การเงินตรวจ ; วันที่มีแต่หนี้เก่าใช้ไม่ได้", () => {
  const r = (date, o) => ({ entry_date: date, patient_type: "OP", ...g(UC, "set", "10"), ...o });
  const [a, b] = glBook([
    r("2026-10-03"),
    r("2026-10-03", { kind: "cancel", amount: "-4", prior_ref: true }),
    r("2026-10-04", { kind: "reverse", amount: "-6", prior_ref: true }),
  ], "sales");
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

test("กลับรายการค้างชำระ: ใบเดียววันสิ้นเดือน Dr รายได้ / Cr ลูกหนี้ แยก .106/.107 สุทธิใบเสร็จที่ยกเลิก รวมหนี้ก่อน 1 ต.ค. 2569 ไม่มีบรรทัดเงินสด ; สมดุล", () => {
  const acc = (n, name) => ({ account_code: `1102050102.${n}`, account_name: name, revenue_code: `4301020104.${n}`, diff_under_code: null, diff_over_code: null });
  const r = (date, patient_type, amount, o = {}) => ({ entry_date: date, patient_type, ...g(patient_type === "OP" ? acc(106, "ค้างชำระ OP") : acc(107, "ค้างชำระ IP"), "settle", amount, { source: "arrears", ...o }) });
  const rows = [
    r("2026-12-03", "OP", "-27800.00", { prior_ref: true }),
    r("2026-12-15", "OP", "-3079.00", { prior_ref: true }), // หน่วยงาน 16/44
    r("2026-12-20", "OP", "62.50"),
    r("2026-12-22", "IP", "-330.00"),
    r("2026-12-22", "OP", "500", { kind: "set" }),
    r("2026-12-22", "OP", "-40", { source: "manual" }),
  ];
  const [v, ...rest] = glBook(rows, "arrears");
  assert.deepEqual([rest.length, v.date, v.error, v.prior, v.dr, v.cr], [0, "2026-12-31", null, null, 31146.5, 31146.5]);
  assert.deepEqual(v.lines.map(pick), [["1102050102.106", 0, 30816.5], ["1102050102.107", 0, 330], ["4301020104.106", 30816.5, 0], ["4301020104.107", 330, 0]]);
  // แถวเดียวกันไม่อยู่ในสมุดอื่น
  assert.deepEqual([glBook(rows, "sales").flatMap((x) => x.lines.map(pick)), glBook(rows, "general")], [[["1102050102.106", 500, 0], ["4301020104.106", 0, 500]], []]);
  // ยอดเปลี่ยนหลังส่งออก (ใบเสร็จถูกเลื่อนหรือยกเลิกเข้าเดือนเดิม) = ไม่ปล่อย
  const rec = { id: "1", kind: "arrears", key: v.date, smt_batch: null, doc_date: v.date, hash: glHash(v.lines), lines: v.lines, exported_by: "ก", exported_at: "2027-01-03 09:00", confirmed_by: null, confirmed_at: null };
  assert.deepEqual([rows, rows.slice(1)].map((x) => bookExports("arrears", glBook(x, "arrears"), [rec])[0].state), ["again", "held"]);
});
