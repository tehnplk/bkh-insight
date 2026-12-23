// รัน: node --test src/app/api/fund/ar-settle/settle.test.mjs
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import * as lib from "./settle.ts";
import {
  CLOSE_LOCKED, CLOSE_WARN, LOCK_REASON, closeWarnText, postFailure, seePreview,
  APPEAL_REASON, HOLD_REASON, PP_ACCOUNT, canSettle, cutOf, cutSummary, debtKey, debtPlans, isCurrentView, isCutDebt, keyTotals, leftWarning, lineKey, noReceiptReason,
  parseSettleBody, pickReceipt, planSettle, postReceipt, ppTotals, previewRows, receiptParts, receiptReason, repDebts, repGate, repGateReason, shouldClose, summarize, withPp,
} from "./settle.ts";

// journal.ts import ไฟล์อื่นแบบไม่มีนามสกุล จึงเติม .ts ให้ (เหมือน flow.test.mjs)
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
const { journalLines } = await import("../ar-journal/journal.ts");
const { fiscalYearOf } = await import("../uc-dashboard/dashboard.ts");

const debt = (ref, balance, o = {}) => ({
  source: "ipt", ref, vn: null, an: "A1", patient_type: "IP", ref_date: "2026-10-01", pttype: "89", hipdata_code: "UCS",
  hospmain: null, hospmain_chwpart: null, account_code: "1102050101.202", settles_by_stm: true, balance, owed: balance, manual: "0", settled: false, touched: false, ...o,
});
const opDebt = (ref, balance, o = {}) => debt(ref, balance, { source: "rcpt_debt", vn: "660000000001", an: null, patient_type: "OP", account_code: "1102050101.216", ...o });
const line = (o = {}) => ({ id: "1", patient_type: "IP", rep_no: "R1", tran_id: "T1", hn: "1", vn: null, an: "A1", paid_total: "800.00", done: false, ...o });
const opLine = (o = {}) => line({ patient_type: "OP", vn: "660000000001", an: null, ...o });
const fmt2 = (n) => n.toFixed(2);
const sum = (es) => es.reduce((s, e) => s + Math.round(Number(e.amount) * 100), 0);
const plan = (lines, debts, close = () => false) => planSettle(lines, debts, { entryDate: "2026-11-20", close });
const preview = (lines, debts, missing = [], pt = "IP") => previewRows(lines, debts, missing, pt);

test("ตรงยอด: settle เท่าหนี้ คงเหลือ 0", () => {
  const [r] = preview([line()], [debt("A1", "800.00")]);
  assert.deepEqual([r.group, r.status, r.remaining, r.closable], ["match", "match", 0, false]);
  const es = plan([line()], [debt("A1", "800.00")]);
  assert.deepEqual(es.map((e) => [e.kind, e.amount, e.entry_date, e.stm_row_id]), [["settle", "-800.00", "2026-11-20", "1"]]);
});

test("ได้รับต่ำกว่า: ไม่ติ๊ก = คงเหลือ (รับบางส่วน), ติ๊ก = diff ปิดเป็น 0", () => {
  const [r] = preview([line()], [debt("A1", "1000.00")]);
  assert.deepEqual([r.group, r.status, r.remaining, r.close_default], ["diff", "under", 200, false]);
  assert.deepEqual(plan([line()], [debt("A1", "1000.00")]).map((e) => e.kind), ["settle"]);
  const closed = plan([line()], [debt("A1", "1000.00")], () => true);
  assert.deepEqual(closed.map((e) => [e.kind, e.amount]), [["settle", "-800.00"], ["diff", "-200.00"]]);
  assert.equal(100000 + sum(closed), 0);
});

test("ได้รับสูงกว่า: ไม่ติ๊กเอง (ข้อ ก.) = คงเหลือติดลบ ; ติ๊ก = ปิดด้วย diff บวก", () => {
  const [r] = preview([line({ paid_total: 1200 })], [debt("A1", "1000.00")]);
  assert.deepEqual([r.status, r.close_default, r.closable], ["over", false, true]);
  assert.equal(shouldClose(r, new Set()), false);
  assert.equal(shouldClose(r, new Set([r.key])), true);
  assert.deepEqual(plan([line({ paid_total: 1200 })], [debt("A1", "1000.00")], (x) => shouldClose(x, new Set())).map((e) => [e.kind, e.amount]), [["settle", "-1200.00"]]);
  const es = plan([line({ paid_total: 1200 })], [debt("A1", "1000.00")], (x) => shouldClose(x, new Set([x.key])));
  assert.deepEqual(es.map((e) => [e.kind, e.amount]), [["settle", "-1200.00"], ["diff", "200.00"]]);
});

test("หลายหนี้ต่อ VN: คงเหลือมากก่อน ส่วนขาดค้างที่หนี้เล็ก", () => {
  const debts = [opDebt("11", "30.00"), opDebt("12", "70.00")];
  const es = plan([opLine({ paid_total: 80 })], debts);
  assert.deepEqual(es.map((e) => [e.ref, e.kind, e.amount]), [["12", "settle", "-70.00"], ["11", "settle", "-10.00"]]);
  const [r] = preview([opLine({ paid_total: 80 })], debts, [], "OP");
  assert.deepEqual([r.key, r.balance, r.remaining], ["OP:660000000001", 100, 20]);
  const closed = plan([opLine({ paid_total: 80 })], debts, () => true);
  assert.deepEqual(closed.at(-1), { ...closed.at(-1), ref: "11", kind: "diff", amount: "-20.00", stm_row_id: "1" });
});

test("สองบรรทัดของรายเดียว: ตัดต่อกัน diff อ้างบรรทัดสุดท้าย", () => {
  const lines = [line({ id: "5", paid_total: 300 }), line({ id: "9", paid_total: 200 })];
  const [r] = preview(lines, [debt("A1", "1000.00")]);
  assert.deepEqual([r.lines, r.paid, r.remaining], [2, 500, 500]);
  const es = plan(lines, [debt("A1", "1000.00")], () => true);
  assert.deepEqual(es.map((e) => [e.kind, e.amount, e.stm_row_id]), [["settle", "-300.00", "5"], ["settle", "-200.00", "9"], ["diff", "-500.00", "9"]]);
});

test("ตัดแล้วรับบางส่วน: ไม่ settle ซ้ำ ปิดส่วนต่างภายหลังได้", () => {
  const done = line({ done: true });
  const [r] = preview([done], [debt("A1", "200.00")]);
  assert.deepEqual([r.group, r.status, r.paid, r.closable], ["done", "partial", 0, true]);
  assert.deepEqual(plan([done], [debt("A1", "200.00")]), []);
  assert.deepEqual(plan([done], [debt("A1", "200.00")], () => true).map((e) => [e.kind, e.amount, e.stm_row_id]), [["diff", "-200.00", "1"]]);
  assert.equal(preview([done], [debt("A1", "0")])[0].status, "settled");
});

test("ถูกเรียกคืนหลังตัดหนี้: settle บวก หนี้เพิ่ม", () => {
  const settled = [debt("A1", "0", { touched: true, settled: true, owed: "100.00" })];
  const [r] = preview([line({ paid_total: -100 })], settled);
  assert.deepEqual([r.group, r.status, r.remaining], ["diff", "recall", 100]);
  assert.deepEqual(plan([line({ paid_total: -100 })], settled).map((e) => [e.kind, e.amount, e.note]), [["settle", "100.00", "STM เรียกคืน"]]);
});

test("หนี้ IP ที่เป็น 0 ก่อนตัด (hold_closed): เอกสารที่ตัดทั้งบรรทัดพักทั้งยอดบวกและเรียกคืน ไม่ลง settle/diff ไม่นับในแผน ; มีเงื่อนไขไม่ครบไม่พัก ; ไม่มีหนี้ จ่าย 0 บัญชีไม่ตัด และ OP คงเดิม", () => {
  const zero = (o) => debt("A1", "0.00", o), cr = (balance, o) => debt("A1:CR", balance, o);
  for (const paid_total of ["10000.00", -100])
    for (const ds of [[zero()], [zero(), cr("0")], [zero({ touched: true }), cr("0", { touched: true })]]) { // ปรับด้วยมืออย่างเดียวก็ยังไม่ได้รับเงิน
      const rows = preview([line({ paid_total })], ds);
      assert.deepEqual(rows.map((r) => [r.group, r.status, r.balance, r.remaining, r.closable, r.close_default, r.close_amount]), [["held", "hold_closed", 0, null, false, false, 0]]);
      assert.deepEqual(summarize(rows).plan, { settle_n: 0, settle_amount: 0 });
      assert.equal(summarize(rows).groups.held.paid, Number(paid_total));
      for (const close of [() => false, () => true]) assert.deepEqual(plan([line({ paid_total })], ds, close), []);
    }
  for (const [l, ds] of [
    [line(), [zero({ settled: true })]], // ตัดหรือปิดด้วย diff จนเป็น 0
    [line(), [zero(), cr("0", { settled: true })]], // ref อื่นของ AN ตัดแล้ว
    [line(), [zero(), cr("500.00")]], // เป็น 0 บางหนี้
    [line(), [zero(), cr("-500.00")]],
  ]) {
    assert.notEqual(preview([l], ds)[0].status, "hold_closed");
    assert.ok(plan([l], ds).length);
  }
  assert.deepEqual(preview([line({ done: true })], [zero()]).map((r) => r.status), ["settled"]);
  assert.ok(plan([line({ done: true }), line({ id: "2" })], [zero()]).length); // มีบรรทัดที่ตัดแล้ว
  for (const [l, ds, status] of [[line(), [], "no_debt"], [line({ paid_total: 0 }), [zero()], "zero"], [line(), [zero({ settles_by_stm: false })], "not_stm"]]) {
    assert.equal(preview([l], ds)[0].status, status);
    assert.deepEqual(plan([l], ds, () => true), []);
  }
});

test("หนี้ OP ที่ตัดได้เป็น 0 ก่อนตัด (hold_closed): หนี้ .201 ที่ยังเปิดหรือตัดแล้วไม่บัง ; มีหนี้ที่ตัดได้คงเหลือหรือ settled, มีแต่เงิน PP, ไม่มีหนี้ที่ตัดได้ = คงเดิม", () => {
  const cap = (o) => opDebt("9", "700.00", { account_code: "1102050101.201", settles_by_stm: false, ...o });
  const rows = (ls, ds) => preview(ls, ds, [], "OP");
  for (const ds of [[opDebt("1", "0")], [opDebt("1", "0"), opDebt("2", "0", { touched: true })], [opDebt("1", "0"), cap()], [opDebt("1", "0"), cap({ settled: true })]])
    for (const paid_total of ["500.00", "-50.00"]) {
      assert.deepEqual(rows([opLine({ paid_total })], ds).map((x) => [x.group, x.status, x.closable]), [["held", "hold_closed", false]]);
      assert.deepEqual(plan([opLine({ paid_total })], ds, () => true), []);
    }
  for (const ds of [[opDebt("1", "0"), opDebt("2", "500.00")], [opDebt("1", "0", { settled: true, owed: "300.00" })]]) {
    assert.equal(plan([opLine({ paid_total: "500.00" })], ds).reduce((s, e) => s + Number(e.amount), 0), -500);
    assert.notEqual(rows([opLine({ paid_total: "500.00" })], ds)[0].status, "hold_closed");
  }
  assert.equal(rows([opLine({ paid_total: "40.00", pp: "40.00" })], [opDebt("1", "0")])[0].status, "pp");
  assert.equal(rows([opLine()], [cap()])[0].status, "not_stm");
  assert.match(HOLD_REASON.hold_closed, /ผู้ป่วยนอก: ตรวจใบที่ยกเลิก ใบใหม่ที่ออกแทน และการ admit แล้วถามการเงิน \(คำถามข้อ 20\) ห้ามปรับหนี้/);
});

test("OP ใบที่เป็น 0 ไม่ดึงรายอื่นเข้ากลุ่มพัก: พักเฉพาะรายที่เดิมจะลงเงินกับใบที่เป็น 0 (over/recall) กลุ่มอื่นเหมือนเดิม", () => {
  const zero = opDebt("1", "0"), open = (b) => opDebt("2", b), cap = opDebt("9", "0", { account_code: "1102050101.201", settles_by_stm: false });
  const none = opDebt("8", "0", { account_code: null, settles_by_stm: false });
  for (const [l, ds, group, status] of [
    [{ paid_total: "500.00" }, [zero], "held", "hold_closed"],
    [{ paid_total: "-50.00" }, [zero], "held", "hold_closed"],
    [{ paid_total: "500.00" }, [], "none", "no_debt"],
    [{ paid_total: "500.00", vn: null }, [], "none", "no_ref"],
    [{ paid_total: "500.00" }, [cap], "none", "not_stm"],
    [{ paid_total: "500.00" }, [none], "none", "no_account"],
    [{ paid_total: "0.00" }, [zero], "none", "zero"],
    [{ paid_total: "40.00", pp: "40.00" }, [zero], "pp", "pp"],
    [{ paid_total: "500.00" }, [zero, open("500.00")], "match", "match"],
    [{ paid_total: "400.00" }, [zero, open("500.00")], "diff", "under"],
    [{ paid_total: "600.00" }, [zero, open("500.00")], "diff", "over"],
    [{ done: true }, [zero], "done", "settled"],
  ]) {
    const [x] = preview([opLine(l)], ds, [], "OP");
    assert.deepEqual([x.group, x.status], [group, status], JSON.stringify([l, ds.map((d) => d.ref)]));
  }
});

// ยอดก่อนตัด (balance), ยอดที่ควรได้ (owed), settled, เงินรอบนี้ (null = ตัดไปแล้ว กดยืนยันซ้ำ) -> คำเตือน ; ไม่มีรายใดติ๊กเอง (ข้อ ก.)
for (const [name, ds, paid, warn] of [
  ["รับเกินปกติ", [["1", 1000, 1000, false]], 1200],
  ["ตัดครบแล้วเอกสารใหม่จ่ายเพิ่ม", [["1", 0, 1000, true]], 100],
  ["รับบางส่วนแล้วรับเกิน", [["1", 400, 1000, true]], 500],
  ["รับต่ำกว่า", [["1", 1000, 1000, false]], 400],
  ["PP ที่ปิดด้วย diff แล้วมีเงินจริง", [["1", 0, 300, true]], 100],
  ["หนี้ย่อยเป็น 0 เพราะย้ายยอดกลับหนี้หลัก", [["1", 300, 300, false], ["1:CR", 0, 0, false]], 400],
  ["ใบถูกยกเลิกหลังรับเงิน กดยืนยันซ้ำ", [["1", -500, 0, true]], null, "gone"],
  ["ใบถูกยกเลิก ชุดเดิมปิดไปแล้ว เอกสารใหม่จ่ายเพิ่ม", [["1", 0, 0, true]], 100, "gone"],
  ["ปรับด้วยมือเป็น 0 หลังรับเงิน", [["1", -500, 0, true]], 100, "gone"],
  ["ใบเดิมถูกยกเลิก ใบใหม่รับเกิน", [["1", 0, 0, false], ["2", 500, 500, false]], 600, "gone"],
  ["ใบเดิมถูกยกเลิก ใบใหม่ตรงยอด", [["1", 0, 0, false], ["2", 500, 500, false]], 500],
  ["ใบเดิมถูกยกเลิก ใบใหม่รับต่ำกว่า", [["1", 0, 0, false], ["2", 500, 500, false]], 400],
  ["ใบเดิมติดลบ ใบใหม่รับไม่เกินแต่ปิดแล้วโดนใบเดิม", [["1", -500, 0, true], ["2", 600, 600, false]], 50, "gone"],
  ["รับเกินที่ไม่ได้ปิด กดยืนยันซ้ำ", [["1", -200, 1000, true]], null, "left"],
  ["รับเกินที่ไม่ได้ปิด เอกสารใหม่จ่ายเพิ่ม", [["1", -200, 1000, true]], 50, "left"],
  ["ติดลบแล้วเรียกคืนบางส่วน", [["1", -200, 1000, true]], -50, "left"],
  ["เรียกคืนหลังตัดครบ", [["1", 0, 1000, true]], -50],
  ["ติดลบแล้วเรียกคืนจนเป็น 0 ไม่มีอะไรให้ปิด", [["1", -200, 1000, true]], -200],
  ["ใบเดียวกัน หนี้หลักไม่มียอดที่ควรได้ติดลบ หนี้ย่อยยังมียอด", [["1", 0, 0, true], ["1:CR", 100, 100, false]], 500, "empty"],
  ["เหมือนข้อก่อน ตัดแล้วและกดยืนยันซ้ำ", [["1", -400, 0, true], ["1:CR", 0, 100, true]], null, "empty"],
  ["เหมือนข้อก่อน คงเหลือรวมเป็นบวก", [["1", -100, 0, true], ["1:CR", 300, 300, false]], null, "empty"],
  ["หนี้หลักที่เป็น 0 ไม่ได้รับเงินเกิน", [["1", 0, 0, true], ["2", 100, 100, false], ["1:CR", 0, 50, true]], 100],
  ["ใบหนึ่งติดลบ หนี้ย่อยอีกใบยังค้าง รวมติดลบ", [["3", 0, 100, true], ["1:CR", 500, 500, false]], 550, "mixed"],
  ["เหมือนข้อก่อน รวมเป็นบวก", [["3", 100, 100, false], ["1:CR", 500, 500, false]], 550, "mixed"],
  ["เหมือนข้อก่อน ตัดแล้วและกดยืนยันซ้ำ", [["3", -550, 100, true], ["1:CR", 500, 500, false]], null, "mixed"],
])
  for (const pt of ["OP", "IP"])
    test(`ปิดส่วนต่าง ${pt}: ${name} = ไม่ติ๊กเอง${warn ? ` และเตือน (${warn})` : ""} ; ${pt === "OP" && warn && warn !== "left" ? "ติ๊กเองก็ปิดไม่ได้" : "ติ๊กเองยังปิดได้"}`, () => {
      const mk = pt === "OP" ? opDebt : debt, l = pt === "OP" ? opLine : line;
      const debts = ds.map(([ref, balance, owed, settled]) => mk(ref, fmt2(balance), { owed: fmt2(owed), settled, touched: settled }));
      const lines = [l(paid === null ? { done: true } : { paid_total: fmt2(paid) })];
      const [x] = preview(lines, debts, [], pt);
      assert.deepEqual([x.close_default, x.close_warn], [false, warn]);
      const diffs = (close) => plan(lines, debts, close).filter((e) => e.kind === "diff").length;
      assert.equal(diffs((v) => shouldClose(v, new Set())), 0);
      assert.equal(diffs((v) => shouldClose(v, new Set([v.key]))) > 0, x.closable);
      const can = x.closable && !warn && !(paid < 0);
      assert.deepEqual([lib.inBulk(x, "over"), lib.inBulk(x, "all")], [can && x.remaining < 0, can && x.remaining !== 0]);
      const locked = pt === "OP" && !!warn && warn !== "left";
      if (warn) assert.deepEqual([x.closable, closeWarnText(x)], locked ? [false, `${LOCK_REASON[warn]} ${warn === "mixed" ? lib.MIXED_LOCKED : CLOSE_LOCKED}`] : [true, CLOSE_WARN[warn]]);
      assert.deepEqual(summarize([x]).locked, locked ? { n: 1, amount: x.remaining } : { n: 0, amount: 0 });
    });

test("หนี้ย่อย :CR เป็น 0 (P3): นับยอดที่ควรได้ของหนี้หลัก .201 ใบเดียวกันด้วย = ไม่ใช่ gone แต่ยังเป็น empty เมื่อบัญชีเดียวกับใบที่รับเกิน (R2) ; ทั้งหนี้หลักและ :CR เป็น 0 = ปิดไม่ได้ ; ใบอื่นที่ไม่มีหนี้ที่ตัดได้ไม่เกี่ยว", () => {
  const main = (ref, owed) => opDebt(ref, owed, { account_code: "1102050101.201", settles_by_stm: false });
  const cr = opDebt("1:CR", "0"), slip = opDebt("2", "400.00");
  const run = (ds) => preview([opLine({ paid_total: "500.00" })], ds, [], "OP").map((x) => [x.status, x.closable, x.close_default, x.close_warn])[0];
  assert.deepEqual(run([main("1", "500.00"), cr, slip]), ["over", false, false, "empty"]);
  assert.deepEqual(run([main("1", "0"), cr, slip]), ["over", false, false, "gone"]);
  assert.deepEqual(run([cr, slip]), ["over", false, false, "gone"]);
  assert.deepEqual(run([main("1", "0"), slip]), ["over", true, false, undefined]); // ใบ 1 ไม่มีหนี้ที่เอกสารนี้ตัดได้
});

test("A6: ใบ 1 มี .201 เปิด 2,000 และ CR 0, CR ใบ 3 เหลือ 100, เงิน CR 500 = รับได้แต่ปิดไม่ได้ แม้ยอดที่ควรได้รวมของใบ 1 เป็นบวก ; หลังตัดและยืนยันซ้ำก็ปิดไม่ได้", () => {
  const ds = (one, three, settled) => [
    opDebt("1", "2000.00", { account_code: "1102050101.201", settles_by_stm: false }),
    opDebt("1:CR", one, { owed: "0", settled, touched: settled }), opDebt("3:CR", three, { owed: "100.00", settled, touched: settled }),
  ];
  const l = opLine({ paid_total: "500.00" });
  assert.deepEqual(brief(plan([l], ds("0", "100.00", false), () => true)), [["3:CR", "settle", "-100.00", null], ["1:CR", "settle", "-400.00", null]]);
  for (const x of [...preview([l], ds("0", "100.00", false), [], "OP"), ...preview([{ ...l, done: true }], ds("-400.00", "0", true), [], "OP")]) {
    assert.deepEqual([x.status, x.remaining, x.closable, x.close_default, x.close_warn], ["over", -400, false, false, "empty"]);
    assert.match(closeWarnText(x), /รวมของใบยังเป็นบวก.*ใบที่ HOSxP ยกเลิก/);
    assert.deepEqual(summarize([x]).locked, { n: 1, amount: -400 });
  }
  assert.deepEqual(plan([{ ...l, done: true }], ds("-400.00", "0", true), () => true), []);
  // ใบ 3 รับเกินเองโดยไม่มีหนี้อื่นที่ไม่มียอดที่ควรได้ = รับเกินปกติ
  assert.deepEqual(preview([l], [ds("0", "100.00")[2]], [], "OP").map((r) => [r.closable, r.close_warn]), [[true, undefined]]);
});

test("A6 คงเหลือเท่ากัน: เงินเกินตกใบใดก็ปิดไม่ได้ ทั้งก่อนและหลังตัด ไม่ขึ้นกับเลขที่ ref", () => {
  for (const [none, full] of [["1", "3"], ["3", "1"]]) {
    const ds = (done) => [
      ...["1", "3"].map((r) => opDebt(r, "2000.00", { account_code: "1102050101.201", settles_by_stm: false })),
      opDebt(`${none}:CR`, "0", { owed: "0" }), opDebt(`${full}:CR`, done ? "-50.00" : "0", { owed: "100.00", settled: true, touched: true }),
    ];
    const l = opLine({ paid_total: "50.00" });
    for (const [x] of [preview([l], ds(false), [], "OP"), preview([{ ...l, done: true }], ds(true), [], "OP")])
      assert.deepEqual([x.remaining, x.closable, x.close_default, x.close_warn], [-50, false, false, "empty"], none);
  }
});

test("คงเหลือรวมยังเป็นบวกแต่เงินตกใบที่ถูกยกเลิกจนติดลบ: OP ปิดไม่ได้ (gone)", () => {
  const ds = [opDebt("3", "0", { owed: "0" }), opDebt("1:CR", "900.00")];
  const [x] = preview([opLine({ paid_total: "500.00" })], ds, [], "OP");
  assert.deepEqual([x.status, x.remaining, x.closable, x.close_warn], ["mixed", 400, false, "gone"]);
  assert.deepEqual(plan([opLine({ paid_total: "500.00" })], ds, () => true).map((e) => [e.ref, e.kind, e.amount]), [["3", "settle", "-500.00"]]);
});

test("OP gone/empty ที่รู้เหตุ (การเงิน 3 ธ.ค. 2569 ข้อ 1): ทุกหนี้ที่ยอดที่ควรได้ ≤ 0 ปรับลดด้วยมือหรือกลับรายการเพราะ admit และไม่มีใบที่ HOSxP ยกเลิก = ติ๊กเองได้พร้อมคำเตือน ; ไม่งั้นยังล็อก", () => {
  const run = (zero, other = {}) => {
    const [x] = preview([opLine({ paid_total: "1000.00" })], [opDebt("3", "0", { owed: "0", ...zero }), opDebt("1", "900.00", other)], [], "OP");
    return [x.remaining, x.closable, x.close_default, x.close_warn];
  };
  assert.deepEqual(run({ admit_reversed: true }), [-100, true, false, "gone"]);
  for (const [zero, other] of [[{}, {}], [{ admit_reversed: true, cancelled: true }, {}], [{ admit_reversed: true }, { cancelled: true }]])
    assert.deepEqual(run(zero, other), [-100, false, false, "gone"], JSON.stringify([zero, other]));
  const [locked] = preview([opLine({ paid_total: "1000.00" })], [opDebt("3", "0", { owed: "0" }), opDebt("1", "900.00")], [], "OP");
  assert.match(closeWarnText(locked), /ใบที่ HOSxP ยกเลิก.*ปรับลดด้วยมือหรือการ admit/);
  // ปรับลดเป็น 0 ด้วยมือ แล้วปิดยอดที่รับเกินภายหลังจากแถวที่ตัดแล้ว (ไม่มีเงินใหม่ จึงไม่พักด้วย hold_adjusted)
  const done = [opDebt("3", "0", { owed: "0", manual: "-500.00", touched: true }), opDebt("1", "-100.00", { owed: "900.00", settled: true, touched: true })];
  const [x] = preview([opLine({ paid_total: "1000.00", done: true, settled: "1000.00" })], done, [], "OP");
  assert.deepEqual([x.remaining, x.closable, x.close_warn], [-100, true, "gone"]);
  const [c] = preview([opLine({ paid_total: "1000.00", done: true, settled: "1000.00" })], [{ ...done[0], cancelled: true }, done[1]], [], "OP");
  assert.deepEqual([c.closable, c.close_warn], [false, "gone"]); // ใบที่ HOSxP ยกเลิกยังล็อกแม้ปรับลดด้วยมือ
  assert.deepEqual(plan([opLine({ paid_total: "1000.00", done: true, settled: "1000.00" })], done, () => true).map((e) => [e.ref, e.kind, e.amount]), [["1", "diff", "100.00"]]);
  // mixed ยังล็อกเสมอ
  const [m] = preview([opLine({ paid_total: "500.00" })], [opDebt("3", "0", { owed: "0", admit_reversed: true }), opDebt("1:CR", "900.00")], [], "OP");
  assert.deepEqual([m.status, m.closable], ["mixed", false]);
});

test("ใบเสร็จถัดไปของไฟล์เดียวกันที่ยอดตรงพอดี: อยู่ในช่องติ๊กทุกราย (IP) เมื่อ ref ที่ติดลบมียอดที่ควรได้ ; ref ที่ไม่มียอดที่ควรได้ = empty (IP ติ๊กเองได้ OP ปิดไม่ได้)", () => {
  const l = [ucLine({ IP: 1200, AE: 50 }, {}, { done_keys: ["IP"], settled: "1200.00" })];
  const run = (owed, cr) => cutPreview(l, [debt("A1", fmt2(owed - 1200), { owed: fmt2(owed), settled: true, touched: true }), { ...sub(CR, fmt2(cr)), owed: fmt2(cr) }], ["AE"])
    .map((r) => [r.closable, lib.inBulk(r), r.close_warn])[0];
  assert.deepEqual(run(1000, 50), [true, true, undefined]);
  assert.deepEqual(run(0, 50), [true, false, "empty"]);
  const op = [opLine({ paid_total: "1200.00", done: true, settled: "1200.00" }), opLine({ id: "2", paid_total: "50.00" })];
  const [x] = preview(op, [opDebt("1", "-1200.00", { owed: "0", settled: true, touched: true }), opDebt("1:CR", "50.00", { owed: "50.00" })], [], "OP");
  assert.deepEqual([x.closable, x.close_default, x.close_warn], [false, false, "empty"]);
});

// P4: [ref, คงเหลือ, owed, manual (เฉพาะแถวที่ลดหนี้), settled] ก่อนตัด ; เงินรับลง ref ที่ปรับลดด้วยมือและไม่มียอดเหลือ หรือทำให้ ref ใดติดลบขณะที่มี ref ปรับลด = พักทั้งราย ; เรียกคืนอย่างเดียวไม่พัก
const HOLD = "hold_adjusted";
for (const [name, ds, paid, status] of [
  ["ปรับหนี้หลักเป็น 0 แต่หนี้อื่นตัดแล้ว", [["A0", 0, 300, 0, true], ["A1", 0, 0, -1000, false]], 1000, HOLD],
  ["ตัดแล้วถูกเรียกคืนครบ แล้วปรับเป็น 0", [["A1", 0, 0, -1000, true]], 1000, HOLD],
  ["รับ 400 แล้วปรับลด 600 จนเหลือ 0", [["A1", 0, 400, -600, true]], 600, HOLD],
  ["รับ 400 แล้วปรับลด 600 เรียกคืนบางส่วน", [["A1", 0, 400, -600, true]], -50, "recall"],
  ["รับ 400 แล้วปรับลด 600 เรียกคืน 400", [["A1", 0, 400, -600, true]], -400, "recall"],
  ["เรียกคืนลงหนี้ที่ปรับเป็น 0 และไม่มียอดที่ควรได้", [["A1", 0, 0, -1000, true]], -50, "recall"],
  ["ปรับลด 600 แล้วจ่าย 1,000 ครั้งเดียว", [["A1", 400, 400, -600, false]], 1000, HOLD],
  ["ติดลบ 100 อยู่ก่อนแล้ว", [["A1", -100, 400, -600, true]], 50, HOLD],
  ["รับเกินลงหนี้อื่น ขณะที่มีหนี้ปรับลดบางส่วน", [["A1", 500, 500, 0, false], ["B", 300, 300, -200, false]], 900, HOLD],
  ["พอดีทุกหนี้ รวมหนี้ที่ปรับลดบางส่วน", [["A1", 500, 500, 0, false], ["B", 300, 300, -200, false]], 800, "match"],
  ["ปรับลดบางส่วน ตัดจนเหลือ 0 แล้วมีเงินเพิ่ม", [["A1", 0, 400, -600, true]], 50, HOLD],
  ["ไม่มียอดที่ควรได้และติดลบอยู่", [["A1", -500, 0, -500, true]], 50, HOLD],
  ["เงินเกินล้นไปหนี้ที่ปรับเป็น 0", [["A1", 500, 500, 0, false], ["B", 0, 0, -300, false]], 600, HOLD],
  ["เงินพอดีหนี้ที่เปิด ไม่ถึงหนี้ที่ปรับเป็น 0", [["A1", 500, 500, 0, false], ["B", 0, 0, -300, false]], 500, "match"],
  ["เงินไม่พอหนี้ที่เปิด", [["A1", 500, 500, 0, false], ["B", 0, 0, -300, false]], 400, "under"],
  ["ปรับลดบางส่วน ยังมีคงเหลือ", [["A1", 400, 400, -600, false]], 400, "match"],
  ["ปรับลดบางส่วน ยังมีคงเหลือ แล้วรับเกิน", [["A1", 400, 400, -600, false]], 500, HOLD],
  ["ปรับเป็น 0 แล้ว HOSxP เพิ่มยอด", [["A1", 300, 300, -1000, false]], 300, "match"],
  ["ปรับลด 1,000 แล้วเพิ่มกลับ 1,000 จ่ายพอดี", [["A1", 1000, 1000, -1000, false]], 1000, "match"],
  ["ปรับลด 1,000 แล้วเพิ่มกลับ 1,000 จ่ายเกิน", [["A1", 1000, 1000, -1000, false]], 1100, HOLD],
  ["ปรับลด 1,000 เพิ่มกลับ ตัดครบแล้ว มีเงินเพิ่ม", [["A1", 0, 1000, -1000, true]], 50, HOLD],
  ["ปรับลด 600 แล้วเพิ่ม 700 จ่ายพอดี", [["A1", 1100, 1100, -600, false]], 1100, "match"],
  ["ปรับลด 600 แล้วเพิ่ม 700 จ่ายเกิน", [["A1", 1100, 1100, -600, false]], 1200, HOLD],
  ["ปรับเพิ่มอย่างเดียว จ่ายเกิน", [["A1", 1200, 1200, 0, false]], 1300, "over"],
  ["ปรับเพิ่มอย่างเดียว ตัดครบแล้ว มีเงินเพิ่ม", [["A1", 0, 1200, 0, true]], 50, "over"],
  ["ตัดครบโดยไม่เคยปรับด้วยมือ มีเงินเพิ่ม", [["A1", 0, 400, 0, true]], 50, "over"],
])
  for (const pt of ["OP", "IP"])
    test(`ปรับลดด้วยมือ (P4) ${pt} ทั้งบรรทัด: ${name} = ${status}`, () => {
      const mk = pt === "OP" ? opDebt : debt, l = pt === "OP" ? opLine : line;
      const debts = ds.map(([ref, balance, owed, manual, settled]) => mk(ref, fmt2(balance), { owed: fmt2(owed), manual: fmt2(manual), settled, touched: settled || manual !== 0 }));
      const lines = [l({ paid_total: fmt2(paid) })];
      const [x] = preview(lines, debts, [], pt);
      assert.equal(x.status, status);
      if (status !== HOLD) return assert.equal(plan(lines, debts).reduce((s, e) => s + Number(e.amount), 0), -paid);
      assert.deepEqual([x.group, x.remaining, x.closable, x.close_default], ["held", null, false, false]);
      assert.ok(HOLD_REASON[HOLD]);
      for (const close of [() => false, () => true]) assert.deepEqual(plan(lines, debts, close), []);
    });

test("ปรับลดด้วยมือ (P4): (a) ดูยอดก่อนตัดรอบนี้ หลายบรรทัดที่ทำให้ ref เดียวกันเป็น 0 พอดีไม่พักตัวเอง แต่บรรทัดที่ทำให้ติดลบพัก ; เรียกคืนแล้วจ่ายใหม่ในไฟล์เดียวใช้กติกาเงินรับ", () => {
  const partial = [debt("A1", "400.00", { owed: "400.00", manual: "-600.00", touched: true })];
  const two = (a, b) => [line({ paid_total: a }), line({ id: "2", paid_total: b })];
  assert.deepEqual(plan(two("300.00", "100.00"), partial, () => true).map((e) => [e.kind, e.amount]), [["settle", "-300.00"], ["settle", "-100.00"]]);
  assert.equal(preview(two("400.00", "50.00"), partial)[0].status, HOLD);
  const zero = [debt("A1", "0", { owed: "400.00", manual: "-600.00", touched: true, settled: true })];
  assert.deepEqual(plan([line({ paid_total: "-400.00" })], zero).map((e) => [e.kind, e.amount]), [["settle", "400.00"]]);
  assert.equal(preview(two("-400.00", "400.00"), zero)[0].status, HOLD);
  const minus = [debt("A1", "-100.00", { owed: "400.00", manual: "-600.00", touched: true, settled: true })];
  assert.equal(preview(two("-400.00", "300.00"), minus)[0].status, HOLD); // ก่อนตัดติดลบ แม้หลังตัดเป็น 0
});

test("ปรับลดด้วยมือ (b) ดูทุกหนี้ของ VN/AN: หนี้ที่เอกสารนี้ตัดไม่ได้ (.201 บัญชีสิทธิอื่น ไม่มีบัญชี) ถูกปรับลด แล้วเงินทำให้หนี้ใดติดลบ = พัก ; พอดี ต่ำกว่า หรือเรียกคืนไม่พัก ; VN อื่นไม่เกี่ยว", () => {
  const down = { manual: "-500.00", touched: true };
  const out = (mk, ref, o) => mk(ref, "1500.00", { settles_by_stm: false, ...down, ...o });
  for (const [pt, l, mine, outs] of [
    ["OP", opLine, opDebt("1:CR", "100.00"), [out(opDebt, "1", { account_code: "1102050101.201" }), out(opDebt, "2", { account_code: "1102050101.201" }), out(opDebt, "2", { account_code: null })]],
    ["IP", line, debt("A1", "100.00", { account_code: "1102050102.802" }), [out(debt, "B1", { account_code: "1102050101.402" }), out(debt, "B1", { account_code: null, balance: "0" })]],
  ])
    for (const other of outs)
      for (const [paid, status] of [["150.00", HOLD], ["100.00", "match"], ["80.00", "under"], ["-20.00", "recall"]]) {
        const ls = [l({ paid_total: paid })];
        for (const ds of [[other, mine], [mine, other]]) {
          const [x] = preview(ls, ds, [], pt);
          assert.deepEqual([x.status, x.close_default], [status, false], `${pt} ${other.account_code} ${paid}`);
          if (status === HOLD) assert.deepEqual(plan(ls, ds, () => true), []);
        }
        const far = { ...other, ...(pt === "OP" ? { vn: "660000000002" } : { an: "A9" }) };
        if (status === HOLD) assert.deepEqual(preview(ls, [mine, far], [], pt).map((x) => [x.status, x.closable]), [["over", true]]);
        assert.equal(preview(ls, [mine, { ...other, manual: "0" }], [], pt)[0].status === "over", status === HOLD);
      }
});

test("ปรับลดด้วยมือ UC IP: หนี้ย่อยที่ไม่มีบัญชี (นอก item.debts) ถูกปรับลด = (b) เงินเกินพัก, (c) AE/INST ที่ลงหนี้หลักแทนพัก, ยอดของไฟล์ตรงพอดีไม่อยู่ในช่องติ๊กทุกราย ; บัญชีสิทธิอื่นใช้เหตุเดิม", () => {
  const main = (b, o) => debt("A1", b, o);
  const out = (ref, o = {}) => ({ ...sub(ref, "0"), account_code: null, manual: "-300.00", touched: true, ...o });
  held([ucLine({ IP: 600 })], [main("500.00"), out(LENS)], ["IP"], HOLD);
  assert.deepEqual(brief(cutSettle([ucLine({ IP: 500 })], [main("500.00"), out(LENS)], ["IP"])), [["A1", "settle", "-500.00", "IP"]]);
  held([ucLine({ AE: 100 })], [main("500.00"), out(CR)], ["AE"], HOLD);
  held([ucLine({ INST: 100 }, { inst_rep: 100 })], [main("500.00"), out(LENS)], ["INST"], HOLD);
  assert.deepEqual(brief(cutSettle([ucLine({ AE: 100 })], [main("500.00"), out(LENS)], ["AE"])), [["A1", "settle", "-100.00", "AE"]]);
  held([ucLine({ IP: 600 })], [main("500.00"), out(LENS, { account_code: "1102050101.402" })], ["IP"], "hold_account");
  const l = [ucLine({ IP: 1100, AE: 100 }, {}, { done_keys: ["IP"], settled: "1100.00" })];
  const run = (...o) => cutPreview(l, [main("-100.00", { owed: "1000.00", settled: true, touched: true }), sub(CR, "100.00"), ...o], ["AE"]).map((r) => [r.status, lib.inBulk(r), r.close_warn])[0];
  assert.deepEqual(run(), ["over", true, undefined]);
  assert.deepEqual(run(out(LENS)), ["over", false, "left"]);
  assert.deepEqual(run(out(LENS, { manual: "0" })), ["over", true, undefined]);
});

test("คงเหลือรวม 0 แต่มีหนี้ติดลบกับหนี้ที่ยังค้าง: ไม่ใช่ตรงยอดหรือตัดครบ แสดงคงเหลือต่อหนี้ ปิดส่วนต่างไม่ได้ ไม่มี diff ทั้งก่อนและหลังตัด ; ไม่มีหนี้ติดลบยังเป็นตรงยอด", () => {
  for (const [pt, l, mk, a, b] of [["OP", opLine, opDebt, "3", "1:CR"], ["IP", line, (r, n, o) => debt(r, n, { account_code: "1102050102.802", ...o }), "A1", "A1:CR"]]) {
    const run = (x, y, o) => preview([l({ paid_total: "500.00", ...o })], [mk(a, x, { owed: "0" }), mk(b, y, { owed: "500.00" })], [], pt)[0];
    const now = run("0", "500.00"), done = run("-500.00", "500.00", { done: true });
    assert.deepEqual([now.group, done.group], ["diff", "done"]);
    for (const x of [now, done]) {
      assert.deepEqual([x.status, x.remaining, x.closable, x.close_default], ["mixed", 0, false, false]);
      assert.equal(x.close_warn, pt === "OP" ? "gone" : "empty"); // OP คนละใบ, IP ครอบครัวเดียวยังมียอด
      assert.ok(closeWarnText(x).endsWith(pt === "OP" ? CLOSE_LOCKED : lib.MIXED_LOCKED));
      assert.deepEqual(new Map(x.refs.map((r) => [r.ref, r.remaining])), new Map([[a, -500], [b, 500]]));
    }
    assert.deepEqual(plan([l({ paid_total: "500.00" })], [mk(a, "0"), mk(b, "500.00")], () => true).map((e) => [e.ref, e.kind, e.amount]), [[a, "settle", "-500.00"]]);
    assert.deepEqual(plan([l({ paid_total: "500.00", done: true })], [mk(a, "-500.00"), mk(b, "500.00")], () => true), []);
    const s = summarize([now, done]);
    assert.deepEqual([s.groups.match.n, s.groups.diff.n, s.groups.done.n, s.plan.settle_n, s.plan.settle_amount], [0, 1, 1, 1, 500]);
    // ไม่มีหนี้ติดลบ
    assert.deepEqual([preview([l({ paid_total: "900.00" })], [mk(a, "400.00"), mk(b.replace("CR", "X"), "500.00")], [], pt)[0]].map((x) => [x.group, x.status, x.refs]), [["match", "match", undefined]]);
    assert.deepEqual([run("0", "0", { done: true })].map((x) => [x.group, x.status, x.refs]), [["done", "settled", undefined]]);
  }
  // เรียกคืนก็เช่นกัน
  const back = preview([opLine({ paid_total: "-100.00" })], [opDebt("1", "-300.00", { owed: "900.00", settled: true }), opDebt("1:CR", "200.00")], [], "OP")[0];
  assert.deepEqual([back.group, back.status, back.remaining], ["diff", "mixed", 0]);
  assert.match(HOLD_REASON.mixed, /ติดลบ.*ยังค้าง.*การเงินตรวจ/);
});

test("mixed (R1): หนี้ที่ยังค้างต้องไม่ถูกปิดเองขณะที่อีกหนี้ติดลบ ; เหตุเรียง gone > empty > mixed > left ; OP ปิดไม่ได้ทุกแบบ ; IP ติ๊กเองได้ถ้ารวมไม่เป็น 0", () => {
  for (const [pt, l, mk] of [["OP", opLine, opDebt], ["IP", line, debt]]) {
    const row = (paid, x, y, o = {}) => preview([l(paid === null ? { done: true } : { paid_total: fmt2(paid) })], [mk("A1", fmt2(x[0]), { owed: fmt2(x[1]), settled: true, touched: true }), mk("A1:CR", fmt2(y[0]), { owed: fmt2(y[1]), ...o })], [], pt)[0];
    for (const [name, x, warn, remaining] of [
      ["gone", row(100, [-500, 0], [700, 0]), "gone", 100],
      ["empty", row(100, [-500, 0], [700, 700]), "empty", 100],
      ["mixed ก่อน left", row(50, [-500, 900], [700, 700]), "mixed", 150],
      ["เรียกคืน", row(-50, [-500, 900], [700, 700]), "mixed", 250],
      ["ตัดแล้ว", row(null, [-500, 900], [700, 700]), "mixed", 200],
      ["รวมเป็น 0", row(200, [-500, 900], [700, 700]), "mixed", 0],
    ]) {
      const open = pt === "IP" && remaining !== 0;
      assert.deepEqual([x.status, x.remaining, x.closable, x.close_default, x.close_warn], ["mixed", remaining, open, false, warn], `${pt} ${name}`);
      assert.equal(x.refs.length, 2);
      const text = closeWarnText(x);
      if (open) assert.equal(text, CLOSE_WARN[warn]);
      else assert.equal(text, `${LOCK_REASON[warn]} ${pt === "OP" && warn !== "mixed" ? CLOSE_LOCKED : lib.MIXED_LOCKED}`);
    }
  }
  assert.match(CLOSE_WARN.mixed, /หนี้ที่ยังค้าง.*ย้อนไม่ได้/);
  assert.match(lib.MIXED_LOCKED, /ล้างหนี้ที่ยังค้าง.*ห้ามปรับหนี้/);
  assert.equal(parseSettleBody({ stm_file_id: "7", receipt_date: "2026-11-20", warned: { "IP:1": "mixed" } }, "2026-12-02", "2025-10-01").warned.get("IP:1"), "mixed");
});

test("mixed (R1) UC IP ทีละใบเสร็จ: ไม่อยู่ในช่องติ๊กทุกราย ติ๊กเองมีคำเตือน แม้ยอดของไฟล์เดียวกันตรงพอดี (ไม่มี left) ; ยังรอส่วนอื่น = ยังไม่เตือน", () => {
  const l = (o = {}) => [ucLine({ IP: 1200, AE: 50, ...o }, {}, { done_keys: ["IP"], settled: "1200.00" })];
  const ds = [debt("A1", "-200.00", { owed: "1000.00", settled: true, touched: true }), sub(CR, "100.00")];
  const pickRow = (lines, debts, keys) => cutPreview(lines, debts, keys).map((r) => [r.status, r.remaining, r.closable, r.close_default, r.close_warn])[0];
  assert.deepEqual(pickRow(l(), ds, ["AE"]), ["mixed", -150, true, false, "mixed"]);
  assert.deepEqual(brief(cutSettle(l(), ds, ["AE"], () => true)), [[CR, "settle", "-50.00", "AE"], ["A1", "diff", "200.00", null], [CR, "diff", "-50.00", null]]);
  assert.deepEqual(pickRow(l({ HC_DRUG: 5 }), ds, ["AE"]), ["mixed", -150, false, false, undefined]);
});

test("R5 UC IP ทีละใบเสร็จ: รวมเป็น 0 แต่มีหนี้ติดลบ = ปิดไม่ได้ ไม่มี diff เลนส์ยังรออุทธรณ์ ; รวมไม่เป็น 0 ติ๊กเองได้และไม่ปิดเลนส์", () => {
  const main = debt("A1", "10000.00"), zero = (x) => assert.deepEqual([x.status, x.remaining, x.closable, x.close_default, x.close_warn], ["mixed", 0, false, false, "mixed"]);
  for (const [paid, small] of [[12800, sub(LENS, "2800.00")], [10300, sub(CR, "300.00")]]) {
    const ls = [ucLine({ IP: paid })];
    zero(cutPreview(ls, [main, small], ["IP"])[0]);
    assert.deepEqual(brief(cutSettle(ls, [main, small], ["IP"], () => true)), [["A1", "settle", `-${paid}.00`, "IP"]]);
    const after = apply(ls, [main, small].map((d) => ({ ...d, settled: d.ref === "A1" })), cutSettle(ls, [main, small], ["IP"]));
    zero(cutPreview(after.lines, after.debts, ["IP"])[0]);
    assert.deepEqual(cutSettle(after.lines, after.debts, ["IP"], () => true), []);
  }
  const ls = [ucLine({ IP: 12900 })];
  assert.deepEqual(cutPreview(ls, [main, sub(LENS, "2800.00")], ["IP"]).map((r) => [r.closable, r.close_default, r.close_warn]), [[true, false, "mixed"]]);
  assert.deepEqual(brief(cutSettle(ls, [main, sub(LENS, "2800.00")], ["IP"], () => true)).slice(1), [["A1", "diff", "2900.00", null]]);
});

test("R2 OP: ใบที่รับเกินและหนี้ที่ไม่มียอดของอีกใบอยู่บัญชีเดียวกัน = empty ปิดไม่ได้ ทั้งก่อนและหลังตัด ไม่ขึ้นกับเลขที่ ; คนละบัญชีหรือใบเดียวกันไม่เตือน", () => {
  const l = opLine({ paid_total: "500.00" });
  const read = (ds, o = {}) => preview([{ ...l, ...o }], ds, [], "OP").map((r) => [r.remaining, r.closable, r.close_default, r.close_warn])[0];
  for (const [one, three] of [["1", "3"], ["3", "1"]]) {
    const base = [opDebt(one, "2000.00", { account_code: "1102050101.201", settles_by_stm: false }), opDebt(`${one}:CR`, "0")];
    assert.deepEqual(read([...base, opDebt(three, "100.00")]), [-400, false, false, "empty"]);
    assert.deepEqual(read([...base, opDebt(three, "-400.00", { owed: "100.00", settled: true, touched: true })], { done: true }), [-400, false, false, "empty"]);
    // OFC .401 รับเกิน 20 ไม่เกี่ยวกับ 1:CR .216 ที่เป็น 0
    assert.deepEqual(read([...base, opDebt(three, "480.00", { account_code: "1102050101.401" })]), [-20, true, false, undefined]);
  }
  // คงเหลือเท่ากันแต่คนละบัญชี: เงินเกินลงใบใดขึ้นกับเลขที่ จึงดูบัญชีของทุกใบที่รับแทนกันได้ ทั้งก่อนและหลังตัด
  for (const [ofc, uc] of [["1", "3"], ["3", "1"]]) {
    const ds = (a, b) => [opDebt(ofc, a, { account_code: "1102050101.401", owed: "900.00", settled: true, touched: true }), opDebt(uc, b, { owed: "500.00", settled: true, touched: true }), opDebt("2", "900.00", { account_code: "1102050101.201", settles_by_stm: false }), opDebt("2:CR", "0")];
    assert.deepEqual(read(ds("0", "0")), [-500, false, false, "empty"]);
    for (const x of [ds("-500.00", "0"), ds("0", "-500.00")]) assert.deepEqual(read(x, { done: true }), [-500, false, false, "empty"]);
  }
  // ใบเดียว: CR ย้ายกลับหนี้หลักของตัวเอง
  assert.deepEqual(read([opDebt("1", "100.00"), opDebt("1:CR", "0")]), [-400, true, false, undefined]);
  assert.deepEqual(read([opDebt("1", "100.00"), opDebt("3", "100.00")]), [-300, true, false, undefined]);
});

test("R3 UC IP: HOSxP ลด :CR/:LENS เป็น 0 แล้วเงิน AE/INST/CATINST ลงหนี้หลักจนติดลบ = empty ไม่อยู่ในช่องติ๊กทุกราย ติ๊กเองได้ ; กองทุนที่ไม่ได้จ่ายไม่เตือน", () => {
  const read = (ls, ds, keys) => cutPreview(ls, ds, keys).map((r) => [r.status, r.closable, lib.inBulk(r), r.close_warn])[0];
  const WARN = ["over", true, false, "empty"], OK = ["over", true, true, undefined];
  const cr = sub(CR, "0"), lens = sub(LENS, "0");
  assert.deepEqual(read([ucLine({ IP: 2000, AE: 300 })], [debt("A1", "2000.00"), cr], ["IP", "AE"]), WARN);
  assert.deepEqual(read([ucLine({ IP: 10000, INST: 2800 }, { inst_rep: 2800 })], [debt("A1", "10000.00"), lens], ["IP", "INST"]), WARN);
  // ติดลบ 300 จากใบก่อนของไฟล์เดียวกัน (ยอดตรงพอดี) แล้ว AE 100
  const prior = [ucLine({ IP: 2300, AE: 100 }, {}, { done_keys: ["IP"], settled: "2300.00" })];
  const minus = debt("A1", "-300.00", { owed: "2000.00", settled: true, touched: true });
  assert.deepEqual(read(prior, [minus, cr], ["AE"]), WARN);
  assert.deepEqual(read(prior, [minus], ["AE"]), OK); // ไม่มี :CR = ข้อยกเว้นยอดตรงพอดีเหมือนเดิม
  const es = cutSettle([ucLine({ IP: 2000, AE: 300 })], [debt("A1", "2000.00"), cr], ["IP", "AE"], () => true);
  assert.equal(es.at(-1).amount, "300.00");
  // กองทุนของหนี้ที่เป็น 0 ไม่ได้จ่าย
  assert.deepEqual(read([ucLine({ IP: 2300 })], [debt("A1", "2000.00"), cr, lens], ["IP"]), OK);
  assert.deepEqual(read([ucLine({ IP: 2000, AE: 300 })], [debt("A1", "2000.00"), lens], ["IP", "AE"]), OK);
  assert.deepEqual(read([ucLine({ IP: 2000, INST: 300 }, { inst_rep: 300 })], [debt("A1", "2000.00"), cr], ["IP", "INST"]), OK);
  // DMIS: REP บอกค่าเลนส์ = ยังไม่ตัดพักด้วยเหตุเดิม ; ตัดแล้ว REP เพิ่งบอก CATINST = เตือน ; ไม่มี CATINST ไม่เกี่ยวกับเลนส์
  const dmis = (catinst, o = {}) => [ucLine({ DMIS: 9800 }, { cataract: 9800 - catinst, catinst }, o)];
  held(dmis(2800), [debt("A1", "7000.00"), lens], ["DMIS"], "hold_lens_admin".replace("_admin", "_over"));
  const done = { done_keys: ["DMIS"], settled: "9800.00" }, over = debt("A1", "-2800.00", { owed: "7000.00", settled: true, touched: true });
  assert.deepEqual(read(dmis(2800, done), [over, lens], ["DMIS"]), WARN);
  assert.deepEqual(read(dmis(0, done), [over, lens], ["DMIS"])[3], "left");
  assert.deepEqual(read(dmis(0), [debt("A1", "7000.00"), lens], ["DMIS"]), OK);
  // เอกสารที่ตัดทั้งบรรทัด (OFC) : กองทุนชื่อ AE ไม่เกี่ยวกับ :CR ของ UC
  const ofc = preview([line({ paid_total: "1100.00", fund_amounts: { INST: 100, AE: 100 } })], [debt("A1", "1000.00", { account_code: "1102050101.402" }), cr]);
  assert.deepEqual(ofc.map((r) => [r.closable, lib.inBulk(r), r.close_warn]), [[true, true, undefined]]);
});

test("ยอดส่วนต่างที่จะลงแยกรับสูงกว่า/ต่ำกว่า: ตรงกับแถว diff ทั้งค่าเริ่มต้นและหลังเปลี่ยนช่องติ๊ก", () => {
  const parts = (es) => {
    const d = es.filter((e) => e.kind === "diff").map((e) => Number(e.amount));
    const s = (xs) => ({ n: xs.length, amount: xs.reduce((a, b) => a + b, 0) });
    return { over: s(d.filter((n) => n > 0)), under: s(d.filter((n) => n < 0)) };
  };
  const check = (rows, settle) => {
    const none = { over: { n: 0, amount: 0 }, under: { n: 0, amount: 0 } };
    assert.deepEqual(none, parts(settle(() => false)));
    const can = rows.filter((r) => r.closable);
    for (const set of [can, can.slice(0, 1), can.slice(1)]) {
      const on = new Set(set.map((r) => r.key));
      const all = lib.closeTotals(none, can.map((row) => ({ on: true, row })));
      assert.deepEqual(lib.closeTotals(none, set.map((row) => ({ on: true, row }))), parts(settle((r) => on.has(r.key))));
      assert.deepEqual(lib.closeTotals(all, set.map((row) => ({ on: false, row }))), parts(settle((r) => r.closable && !on.has(r.key))));
    }
  };
  const vn = (n) => ({ vn: `66000000000${n}` }), l = (n, paid, o) => opLine({ id: String(n), paid_total: paid, ...vn(n), ...o });
  const ls = [l(1, "1200.00"), l(2, "400.00"), l(3, "550.00"), l(4, "40.00", { pp: "40.00" }), l(5, "900.10", { done: true })];
  const ds = [opDebt("1", "1000.00", vn(1)), opDebt("2", "900.00", vn(2)), opDebt("3", "0", { ...vn(3), owed: "100.00", settled: true }), opDebt("3:CR", "500.00", vn(3)), opDebt("4", "60.20", vn(4)), opDebt("5", "0.30", vn(5))];
  check(preview(ls, ds, [], "OP"), (close) => plan(ls, ds, close));
  const an = (n) => ({ an: `A${n}` });
  const ils = [line({ ...an(1), paid_total: "700.00" }), line({ id: "2", ...an(2), paid_total: "300.00" })];
  const ids = [debt("A1", "100.00", an(1)), debt("A1:CR", "900.00", an(1)), debt("A2", "200.10", an(2))];
  check(preview(ils, ids), (close) => plan(ils, ids, close));
  const uls = [ucLine({ IP: 12900 }), ucLine({ IP: 500 }, {}, { id: "2", an: "A2" }), ucLine({ IP: 800, AE: 10 }, {}, { id: "3", an: "A3" })];
  const uds = [debt("A1", "10000.00"), sub(LENS, "2800.00"), debt("A2", "900.00", an(2)), debt("A3", "500.00", an(3)), { ...sub("A3:CR", "400.00"), ...an(3) }];
  check(cutPreview(uls, uds, ["IP", "AE"]), (close) => cutSettle(uls, uds, ["IP", "AE"], close));
});

test("VN ที่มีแต่เงิน PP แต่มีหนี้ติดลบกับหนี้ที่ยังค้าง: ปิด .216 ไม่ได้ ; ไม่มีหนี้ติดลบยังปิดได้เหมือนเดิม", () => {
  const l = opLine({ paid_total: "40.00", pp: "40.00" });
  const [x] = preview([l], [opDebt("1", "300.00"), opDebt("3", "-500.00", { owed: "100.00", settled: true, touched: true })], [], "OP");
  assert.deepEqual([x.group, x.status, x.closable, x.close_default, x.close_warn], ["pp", "pp", false, false, "mixed"]);
  assert.deepEqual(plan([l], [opDebt("1", "300.00"), opDebt("3", "-500.00")], () => true), []);
  assert.deepEqual(preview([l], [opDebt("1", "300.00")], [], "OP").map((r) => [r.closable, r.close_default, r.close_warn]), [[true, false, undefined]]);
});

test("ปรับลดด้วยมือ (P4): คงเหลือต่างกัน เงินลง ref ที่คงเหลือมากกว่าก่อนเสมอ ไม่ขึ้นกับว่า ref ใดถูกปรับหรือเลขที่ ref", () => {
  const low = { manual: "-500.00", touched: true, owed: "0", settled: true };
  for (const [a, b] of [["1", "2"], ["2", "1"]]) {
    const ds = [opDebt(a, "100.00", low), opDebt(b, "300.00", { owed: "300.00" })];
    for (const order of [ds, [...ds].reverse()]) {
      assert.deepEqual(plan([opLine({ paid_total: "300.00" })], order).map((e) => [e.ref, e.amount]), [[b, "-300.00"]]);
      assert.equal(preview([opLine({ paid_total: "350.00" })], order, [], "OP")[0].status, HOLD);
      assert.deepEqual(plan([opLine({ paid_total: "-50.00" })], order).map((e) => [e.ref, e.amount]), [[b, "50.00"]]);
    }
  }
});

test("ปรับลดด้วยมือ (P4): ยอดเท่ากันหลายใบ ผลพักไม่ขึ้นกับชื่อหรือลำดับ ref ; เงินส่วนเกิน 100 ที่ตกใบอื่นก็พัก", () => {
  const down = { manual: "-500.00", touched: true }, done = { owed: "300.00", settled: true, touched: true };
  const run = (make, paids) => {
    const lines = paids.map((p, i) => opLine({ id: `${i + 1}`, paid_total: p }));
    const all = [["1", "2"], ["2", "1"]].flatMap(([x, y]) => [make(x, y), make(x, y).reverse()]);
    const out = new Set(all.map((ds) => JSON.stringify(preview(lines, ds, [], "OP").map((r) => [r.status, r.close_default]))));
    assert.equal(out.size, 1, [...out].join(" / "));
    return JSON.parse([...out][0])[0];
  };
  assert.deepEqual(run((x, y) => [opDebt(x, "0", { ...down, owed: "0" }), opDebt(y, "0", done)], ["100.00"]), [HOLD, false]);
  // ใบที่ปรับลดไม่มียอดที่ควรได้แต่มีคงเหลือจากเรียกคืน เท่ากับใบปกติ
  const left = (x, y) => [opDebt(x, "300.00", { ...down, owed: "0", settled: true }), opDebt(y, "300.00", done)];
  assert.deepEqual(run(left, ["100.00"]), [HOLD, false]);
  assert.deepEqual(run(left, ["-100.00"]), ["recall", false]);
  assert.deepEqual(run((x, y) => [opDebt(x, "0", { ...down, owed: "0" }), opDebt(y, "0", done)], ["-100.00", "100.00"]), ["match", false]);
  // ไม่มีการปรับ: เงินเกินไม่พัก (ไม่ติ๊กเองตามข้อ ก.)
  assert.deepEqual(run((x, y) => [opDebt(x, "0", done), opDebt(y, "0", done)], ["100.00"]), ["over", false]);
});

test("ปรับลดด้วยมือ (P4) UC IP: 1,000 ปรับลด 600 จ่าย 1,000 ครั้งเดียวหรือแยกใบลำดับใดก็ไม่มี diff ค่าเริ่มต้น ; ใบที่ไม่เกินตัดได้ ใบที่เกินพัก", () => {
  const start = [{ ...debt("A1", "400.00"), manual: "-600.00", touched: true }];
  const both = [ucLine({ IP: 400, HC_DRUG: 600 })], auto = (r) => shouldClose(r, new Set(), new Set());
  held(both, start, ["IP", "HC_DRUG"], HOLD);
  held([ucLine({ IP: 1000 })], start, ["IP"], HOLD);
  for (const [order, statuses] of [[["IP", "HC_DRUG"], ["partial", HOLD]], [["HC_DRUG", "IP"], [HOLD, "partial"]]]) {
    let x = { lines: both, debts: start };
    const got = [];
    for (const key of order) {
      got.push(cutPreview(x.lines, x.debts, [key])[0].status);
      const es = cutSettle(x.lines, x.debts, [key], auto);
      assert.ok(es.every((e) => e.kind === "settle" && e.amount === "-400.00"), JSON.stringify([order, es]));
      x = apply(x.lines, x.debts, es);
    }
    assert.deepEqual(got, statuses.map((s) => (s === "partial" ? "match" : s)), order.join());
    assert.deepEqual(balances(x.debts), [0]);
    held(x.lines, x.debts, ["HC_DRUG"], HOLD);
    assert.deepEqual(cutSettle(x.lines, x.debts, ["IP"], () => true), []);
  }
});

test("ปรับลดด้วยมือ (P4) UC IP (c): AE หรือ INST ที่ตกหนี้หลักแทน :CR/:LENS ที่ปรับลด = พักทั้งใบ แม้หนี้หลักไม่ติดลบ ; ใบอื่นตัดได้ ; ไม่มีการปรับเหมือนเดิม", () => {
  const cut = (balance, o) => ({ ...sub(CR, balance), touched: true, ...o }), lens = { ...sub(LENS, "0"), manual: "-5000.00", touched: true };
  const main = (b) => debt("A1", b);
  for (const spill of [0, 1000, 9000]) { // 0 = ยอดของผู้รีวิว, นอกนั้นหนี้หลักยังเหลือ 0 ขึ้นไป
    const inst = [ucLine({ IP: 10000, INST: 5000 }, { inst_rep: 5000 })];
    held(inst, [main(fmt2(10000 + spill)), lens], ["IP", "INST"], HOLD);
    held(inst, [main(fmt2(10000 + spill)), lens], ["INST"], HOLD);
    assert.deepEqual(brief(cutSettle(inst, [main(fmt2(10000 + spill)), lens], ["IP"])), [["A1", "settle", "-10000.00", "IP"]]);
    const ae = [ucLine({ IP: 2000, AE: 300 })];
    for (const cr of [cut("0", { manual: "-300.00" }), cut("100.00", { manual: "-200.00" })]) {
      held(ae, [main(fmt2(2000 + spill)), cr], ["IP", "AE"], HOLD);
      held(ae, [main(fmt2(2000 + spill)), cr], ["AE"], HOLD);
      assert.deepEqual(brief(cutSettle(ae, [main(fmt2(2000 + spill)), cr], ["IP"])), [["A1", "settle", "-2000.00", "IP"]]);
    }
    // ไม่เคยปรับ: ส่วนที่เกิน :CR ลงหนี้หลักเหมือนเดิม
    assert.deepEqual(brief(cutSettle(ae, [main(fmt2(2000 + spill)), sub(CR, "100.00")], ["AE"])), [[CR, "settle", "-100.00", "AE"], ["A1", "settle", "-200.00", "AE"]]);
  }
  // AE พอดี :CR ที่ปรับลดบางส่วนยังตัดได้ ; :CR ที่ปรับลดไม่เกี่ยวกับเงิน IP/HC_DRUG ที่ไม่เกินหนี้หลัก
  assert.deepEqual(brief(cutSettle([ucLine({ AE: 100 })], [main("500.00"), cut("100.00", { manual: "-200.00" })], ["AE"])), [[CR, "settle", "-100.00", "AE"]]);
  assert.deepEqual(brief(cutSettle([ucLine({ HC_DRUG: 100 })], [main("500.00"), cut("0", { manual: "-300.00" })], ["HC_DRUG"])), [["A1", "settle", "-100.00", "HC_DRUG"]]);
  // AE ดูเฉพาะ :CR และ INST ดูเฉพาะ :LENS
  assert.deepEqual(brief(cutSettle([ucLine({ AE: 100 })], [main("500.00"), lens], ["AE"])), [["A1", "settle", "-100.00", "AE"]]);
  assert.deepEqual(brief(cutSettle([ucLine({ INST: 100 }, { inst_rep: 100 })], [main("500.00"), cut("0", { manual: "-300.00" })], ["INST"])), [["A1", "settle", "-100.00", "INST"]]);
});

test("hold_closed มาก่อน hold_adjusted ทั้งบรรทัดและทีละใบเสร็จ ; hold_recall ยังมาก่อน", () => {
  const zero = { owed: "0", manual: "-1000.00", touched: true };
  for (const [l, d, pt] of [[line(), debt("A1", "0", zero), "IP"], [opLine(), opDebt("1", "0", zero), "OP"]]) assert.equal(preview([l], [d], [], pt)[0].status, "hold_closed");
  held([ucLine({ IP: 1000 })], [debt("A1", "0", zero)], ["IP"], "hold_closed");
  held([ucLine({ IP: 1000, AE: -50 })], [debt("A1", "100.00", { ...zero, owed: "100.00" })], ["IP"], "hold_recall");
});

test("หลังตัดมีหนี้ติดลบและรายนั้นมีหนี้ปรับลด: ไม่อยู่ในช่องติ๊กทุกราย แม้ยอดของไฟล์เดียวกันตรงพอดี", () => {
  const l = [ucLine({ IP: 1100, AE: 100 }, {}, { done_keys: ["IP"], settled: "1100.00" })];
  const run = (o) => cutPreview(l, [debt("A1", "-100.00", { owed: "1000.00", settled: true, touched: true }), { ...sub(CR, "100.00"), ...o }], ["AE"])
    .map((r) => [r.status, lib.inBulk(r), r.close_warn])[0];
  assert.deepEqual(run({}), ["over", true, undefined]);
  assert.deepEqual(run({ manual: "-200.00", touched: true }), ["over", false, "left"]);
});

test("ปรับลดด้วยมือ (P4) UC IP ทีละใบเสร็จ: พักเฉพาะใบที่เงินลงหนี้ที่ปรับเป็น 0 ทั้งราย ไม่ย้ายเงินไปหนี้อื่น ; ใบอื่นตัดได้ ; หนี้หลักเป็น 0 เพราะยอดอยู่ที่หนี้ย่อยไม่พัก", () => {
  const z = (ref, o = {}) => ({ ...(ref === "A1" ? debt("A1", "0") : sub(ref, "0")), owed: "0", manual: "0", settled: false, touched: false, ...o });
  const gone = { manual: "-1000.00", touched: true };
  const lens = z(LENS, { owed: "2800.00", settled: true, touched: true });
  held([ucLine({ IP: 1000 })], [z("A1", gone), lens], ["IP"], HOLD);
  // เงิน AE: 500 ลง CR ก่อน ส่วนที่เหลือถึงหนี้หลักจึงพักทั้งใบ ไม่ลงแม้ส่วนของ CR ; AE พอดี CR ไม่ถึงหนี้หลัก จึงตัดได้
  const cr = { ...sub(CR, "500.00"), owed: "500.00", manual: "0" };
  held([ucLine({ AE: 600 })], [z("A1", gone), cr, lens], ["AE"], HOLD);
  const both = [ucLine({ IP: 1000, AE: 500 })];
  held(both, [z("A1", gone), cr, lens], ["IP"], HOLD);
  assert.deepEqual(cutSettle(both, [z("A1", gone), cr, lens], ["AE"], () => true).map((e) => [e.ref, e.kind, e.amount]), [[CR, "settle", "-500.00"]]); // IP ยังค้าง ปิดส่วนต่างไม่ได้
  // เลนส์ที่ปรับเป็น 0 ไม่พอ CATINST = เหตุของ DMIS เอง
  held([ucLine({ DMIS: 9800 }, { cataract: 7000, catinst: 2800 })], [debt("A1", "15712.00"), z(LENS, { manual: "-2800.00", touched: true })], ["DMIS"], "hold_lens_admin");
  // ปกติ: ยอดทั้งหมดอยู่ที่หนี้ย่อย ; หลายกองทุนในใบเดียวทำให้หนี้ที่ปรับลดบางส่วนเป็น 0 ระหว่างทาง
  assert.deepEqual(cutSettle([ucLine({ IP: 1000 })], [z("A1"), cr, lens], ["IP"]).map((e) => [e.ref, e.amount]), [["A1", "-1000.00"]]);
  const part = { ...debt("A1", "400.00"), manual: "-600.00", touched: true };
  assert.deepEqual(cutSettle([ucLine({ IP: 300, HC_DRUG: 100 })], [part], ["IP", "HC_DRUG"]).map((e) => e.amount), ["-300.00", "-100.00"]);
});

test("ลำดับหนี้จากฐานไม่เปลี่ยนแผน: หลาย :CR และหลายใบได้แถวเดียวกันทุกลำดับ", () => {
  const ds = [opDebt("3:CR", "100.00"), opDebt("1:CR", "80.00"), opDebt("2", "50.00"), opDebt("1", "50.00")];
  const l = [opLine({ paid_total: "220.00", cr_paid: "120.00" })];
  const out = (xs) => JSON.stringify([plan(l, xs, () => true), preview(l, xs, [], "OP")]);
  for (let i = 0; i < ds.length; i++) assert.equal(out([...ds.slice(i), ...ds.slice(0, i)]), out(ds));
  assert.equal(out(ds.toReversed()), out(ds));
});

test("UC OP: เงิน HC_DRUG/INST (cr_paid) ลง :CR ก่อนไม่เกินคงเหลือ แม้หนี้หลัก .216 คงเหลือมากกว่า ; ไม่มี cr_paid = แบ่งตามคงเหลือเหมือนเดิม", () => {
  const ds = [opDebt("2", "500.00"), opDebt("1:CR", "100.00")];
  const refs = (l) => plan([opLine(l)], ds).map((e) => [e.ref, e.amount]);
  assert.deepEqual(refs({ paid_total: "300.00", cr_paid: "150.00" }), [["1:CR", "-100.00"], ["2", "-200.00"]]);
  assert.deepEqual(refs({ paid_total: "300.00", cr_paid: "0" }), [["2", "-300.00"]]);
  assert.deepEqual(refs({ paid_total: "300.00" }), [["2", "-300.00"]]);
});

test("UC IP หลายใบเสร็จ: ติดลบจากใบก่อนหน้าของไฟล์เดียวกันยังอยู่ในช่องติ๊กทุกรายตอนใบสุดท้าย ; มีการตัดอื่นปน กดยืนยันซ้ำ หรือยอดที่ควรได้เป็น 0 = ไม่ติ๊กและเตือน", () => {
  const main = (balance, owed, o = {}) => [debt("A1", balance, { owed, settled: true, touched: true, ...o })];
  const second = (o = {}) => ucLine({ IP: 1200, AE: 50 }, {}, { done_keys: ["IP"], settled: "1200.00", ...o });
  const result = (ls, ds, keys = ["AE"]) => {
    const [x] = cutPreview(ls, ds, keys);
    return [x.closable, lib.inBulk(x), x.close_warn];
  };
  assert.deepEqual(result([second()], main("-200.00", "1000.00")), [true, true, undefined]);
  assert.deepEqual(result([second()], main("-250.00", "1000.00")), [true, false, "left"]); // มีเงินจากเอกสารอื่น 50
  assert.deepEqual(result([second({ settled: null })], main("-200.00", "1000.00")), [true, false, "left"]);
  assert.deepEqual(result([ucLine({ AE: 50 })], main("-200.00", "1000.00")), [true, false, "left"]); // ไฟล์นี้ยังไม่เคยตัด
  assert.deepEqual(result([second({ done_keys: ["IP", "AE"], settled: "1250.00" })], main("-250.00", "1000.00")), [true, false, "left"]);
  assert.deepEqual(result([second()], main("-1200.00", "0.00")), [true, false, "gone"]);
  assert.deepEqual(result([ucLine({ IP: 1200 })], main("1000.00", "1000.00", { settled: false }), ["IP"]), [true, true, undefined]);
  // หนี้หลักกลับมาเป็นบวกและหนี้เลนส์ค้าง: ไม่มีหนี้ติดลบ จึงไม่มีคำเตือน ; รับต่ำกว่าไม่อยู่ในช่องติ๊กทุกราย ต้องติ๊กเอง
  assert.deepEqual(result([ucLine({ IP: 100 })], [...main("500.00", "500.00"), sub(LENS, "2800.00")], ["IP"]).slice(1), [false, undefined]);
});

test("UC IP หนี้เป็น 0 ก่อนตัด (hold_closed): พักทุกใบรวมยอดติดลบ ; บัญชีผิดสิทธิบอกเหตุนั้นก่อน ; ตัดกองทุนหนึ่งจนเหลือ 0 แล้วกองทุนอื่นตัดต่อได้", () => {
  const zero = (o) => [debt("A1", "0", o), sub(CR, "0", o), sub(LENS, "0", o)];
  for (const l of [ucLine({ IP: 9500, AE: 500 }), ucLine({ IP: -9500 }), ucLine({ DMIS: 9800 }, { cataract: 7000, catinst: 2800 })])
    for (const key of ["IP", "AE", "DMIS"].filter((k) => l.fund_amounts[k])) held([l], zero(), [key], "hold_closed");
  held([ucLine({ IP: 100 })], zero({ account_code: "1102050101.402" }), ["IP"], "hold_account");
  for (const [l, ds] of [[ucLine({ IP: 100, AE: 50 }, {}, { done_keys: ["IP"] }), zero()], [ucLine({ AE: 50 }), zero({ settled: true })]]) {
    assert.deepEqual(cutSettle([l], ds, ["AE"]).map((e) => [e.ref, e.kind, e.amount]), [["A1", "settle", "-50.00"]]);
    assert.notEqual(cutPreview([l], ds, ["AE"])[0].status, "hold_closed");
  }
});

test("ค: ไม่พบ VN/AN, ยังไม่ลงสมุด, บัญชีไม่ตัด, ไม่ระบุบัญชี, จ่าย 0 ; ไม่ลงแถวใด", () => {
  const cases = [
    [line({ an: null }), [], "no_ref"],
    [line(), [], "no_debt"],
    [line(), [debt("A1", "1.00", { settles_by_stm: false })], "not_stm"],
    [line(), [debt("A1", "1.00", { settles_by_stm: false, account_code: null })], "no_account"],
    [line({ paid_total: 0 }), [debt("A1", "1.00")], "zero"],
  ];
  for (const [l, ds, status] of cases) {
    const [r] = preview([l], ds);
    assert.deepEqual([r.group, r.status], ["none", status]);
    assert.deepEqual(plan([l], ds, () => true), []);
  }
  assert.equal(preview([line({ an: null })], [])[0].key, "row:1");
});

test("ง: รวมหนี้ของ VN เดียวเป็นแถวเดียว", () => {
  const rows = preview([], [], [
    { tran_id: "T1", rep_no: "R1", hn: "1", vn: "660000000001", ref: "11", account_code: "x", balance: "10.50" },
    { tran_id: "T1", rep_no: "R1", hn: "1", vn: "660000000001", ref: "12", account_code: "x", balance: "4.50" },
  ], "OP");
  assert.deepEqual(rows.map((r) => [r.key, r.group, r.balance]), [["OP:660000000001", "missing", 15]]);
});

test("parseSettleBody", () => {
  const ok = parseSettleBody({ stm_file_id: "7", receipt_date: "2026-11-20", receipt_no: " R-1 ", close: ["OP:660000000001"] }, "2026-11-20", "2025-10-01");
  assert.deepEqual(ok, { stm_file_id: "7", rep_no: null, receipt_date: "2026-11-20", receipt_no: "R-1", close: new Set(["OP:660000000001"]), warned: new Map(), fingerprint: null });
  const warned = (w) => parseSettleBody({ stm_file_id: "7", receipt_date: "2026-11-20", warned: w }, "2026-11-20", "2025-10-01");
  assert.deepEqual([...warned({ "OP:660000000001": "gone", "IP:690000001": "left" }).warned], [["OP:660000000001", "gone"], ["IP:690000001", "left"]]);
  for (const w of [{ x: "gone" }, { "OP:660000000001": "other" }, { "OP:660000000001": "toString" }, { "OP:660000000001": true }, "gone", ["gone"]]) assert.match(warned(w).error, /คำเตือน/, JSON.stringify(w));
  assert.equal(parseSettleBody({ stm_file_id: "7", receipt_date: "2026-11-21" }, "2026-11-20", "2025-10-01").error !== undefined, true);
  assert.equal(parseSettleBody({ stm_file_id: "7", receipt_date: "2025-09-30" }, "2026-11-20", "2025-10-01").error !== undefined, true);
  for (const receipt_date of [undefined, null, "", " ", "2026-02-30", "2026-13-01"]) assert.match(parseSettleBody({ stm_file_id: "7", receipt_date, receipt_no: "R-1" }, "2026-11-20", "2025-10-01").error, /^วันที่ออกใบเสร็จ/);
  assert.equal(parseSettleBody({ stm_file_id: "x", receipt_date: "2026-11-20" }, "2026-11-20", "2025-10-01").error !== undefined, true);
  assert.equal(parseSettleBody({ stm_file_id: "7", receipt_date: "2026-11-20", close: ["OP:1 OR 1=1"] }, "2026-11-20", "2025-10-01").error !== undefined, true);
  assert.equal(parseSettleBody({ stm_file_id: "7", receipt_date: "2026-11-20", receipt_no: "  " }, "2026-11-20", "2025-10-01").receipt_no, null);
  // REP: rep_no แทน stm_file_id ต้องมีอย่างใดอย่างหนึ่งเท่านั้น
  const rep = parseSettleBody({ rep_no: "690100077", receipt_date: "2026-11-20", receipt_no: null }, "2026-11-20", "2025-10-01");
  assert.deepEqual([rep.stm_file_id, rep.rep_no, rep.receipt_date, rep.receipt_no], [null, "690100077", "2026-11-20", null]);
  assert.ok(parseSettleBody({ stm_file_id: "7", rep_no: "690100077", receipt_date: "2026-11-20" }, "2026-11-20", "2025-10-01").error);
  assert.ok(parseSettleBody({ receipt_date: "2026-11-20" }, "2026-11-20", "2025-10-01").error);
  assert.ok(parseSettleBody({ rep_no: "6901' OR 1=1", receipt_date: "2026-11-20", receipt_no: null }, "2026-11-20", "2025-10-01").error);
});

test("summarize: นับกลุ่มและยอดรับชำระ ไม่มีแผนปิดส่วนต่างตามค่าเริ่มต้น", () => {
  const rows = preview([line({ id: "1", an: "A1", paid_total: "1200.10" }), line({ id: "2", an: "A2", paid_total: "50.00" })], [debt("A1", "1000.00"), debt("A2", "100.00", { an: "A2" })]);
  const s = summarize(rows);
  assert.deepEqual(s.groups.diff, { n: 2, paid: 1250.1, balance: 1100 });
  assert.deepEqual(s.plan, { settle_n: 2, settle_amount: 1250.1 });
});

test("REP อปท.: ตัดได้เฉพาะบัญชี .801/.802 แม้หนี้บัญชีอื่น settles_by_stm ; REP ของ scheme ที่ไม่รองรับไม่ตัดอะไร", () => {
  const ds = [opDebt("D1", "300.00", { account_code: "1102050102.801", settles_by_stm: false }), opDebt("D2", "500.00", { settles_by_stm: true })];
  const l = opLine({ id: "719772061", paid_total: "300.00" });
  const [r] = preview([l], repDebts("LGO", ds), [], "OP");
  assert.deepEqual([r.group, r.account_code, r.balance], ["match", "1102050102.801", 300]);
  assert.deepEqual(plan([l], repDebts("LGO", ds)).map((e) => [e.ref, e.kind, e.amount, e.stm_row_id]), [["D1", "settle", "-300.00", "719772061"]]);
  assert.deepEqual(plan([l], repDebts("UCS", ds)), []);
  // บรรทัดที่ตัดแล้ว (REP อุทธรณ์ส่ง tran_id เดิม) ไม่ตัดซ้ำ
  assert.deepEqual(plan([{ ...l, done: true }], repDebts("LGO", ds)), []);
});

test("UC IP แยก CR: ค่าพาหนะ (cr_paid) ตัด .217 ก่อนไม่เกินคงเหลือ ที่เหลือ .202 ; ไม่จ่าย AE = .217 ค้าง ; มีแต่หนี้ CR = แบ่งรอบเดียว", () => {
  const ds = [debt("A1", "9500.00"), debt("A1:CR", "500.00", { account_code: "1102050101.217" })];
  const l = line({ paid_total: "3749.21", cr_paid: "500" });
  const [r] = preview([l], ds);
  assert.deepEqual([r.group, r.balance, r.remaining], ["diff", 10000, 6250.79]);
  assert.deepEqual(plan([l], ds).map((e) => [e.ref, e.account_code, e.amount]), [["A1:CR", "1102050101.217", "-500.00"], ["A1", "1102050101.202", "-3249.21"]]);
  // STM จ่าย AE เกินหนี้ CR: CR ได้เท่าคงเหลือ ส่วนเกินไปหนี้หลัก
  assert.deepEqual(plan([line({ paid_total: "1000", cr_paid: "700" })], ds).map((e) => [e.ref, e.amount]), [["A1:CR", "-500.00"], ["A1", "-500.00"]]);
  // ไม่มี AE: CR ค้าง ; ปิดส่วนต่างปิดทั้งสองหนี้
  const none = plan([line({ paid_total: "3000" })], ds, () => true);
  assert.deepEqual(none.map((e) => [e.ref, e.kind, e.amount]), [["A1", "settle", "-3000.00"], ["A1", "diff", "-6500.00"], ["A1:CR", "diff", "-500.00"]]);
  // หนี้หลักตัดไม่ได้ (เช่น ตัดครบแล้วไม่อยู่) = มีแถว settle เดียวต่อหนี้ CR
  assert.deepEqual(plan([line({ paid_total: "800", cr_paid: "500" })], [ds[1]]).map((e) => [e.ref, e.amount]), [["A1:CR", "-800.00"]]);
});

test("repGate: ตัดด้วย REP ได้เมื่อเงินโอน SMT ของ REP รับแล้วทุกแถว ลงบัญชีลูกหนี้ และยอดรวมตรงยอด REP ระดับสตางค์", () => {
  const agg = (o = {}) => ({ n: 1, pending_n: 0, other_n: 0, total: "53873.81", receipt_no: "40485/61", receipt_date: "2026-11-27", receipts: 1, cancelled_n: 0, moved: false, ...o });
  const fmt = (n) => n.toFixed(2);
  const ok = repGate("53873.81", agg());
  assert.deepEqual([ok.status, ok.receipt], ["ready", { receipt_no: "40485/61", receipt_date: "2026-11-27", receipts: 1 }]);
  assert.equal(repGateReason(ok, fmt), null);
  assert.equal(repGate("100", agg({ n: 0, total: null, receipt_date: null })).status, "none");
  // รับแล้วบางแถว (REP เดียวโอนหลายชุด) = ยังรอ
  assert.equal(repGate("100", agg({ n: 2, pending_n: 1 })).status, "pending");
  assert.equal(repGate("53873.81", agg({ other_n: 1 })).status, "other_account");
  const bad = repGate("1160.00", agg({ total: "-50.00" }));
  assert.equal(bad.status, "mismatch");
  assert.equal(repGateReason(bad, fmt), "ยอดโอน -50.00 บาท ไม่ตรงยอด REP ไม่รวม PP 1160.00 บาท");
  // REP เดียวสองชุดโอน (ยอดบวก + หักติดลบ) รวมแล้วตรง = พร้อม ใช้ใบเสร็จล่าสุด
  const two = repGate("2450.00", agg({ n: 2, total: "2450.00", receipts: 2 }));
  assert.deepEqual([two.status, two.receipt.receipts], ["ready", 2]);
  // REP อุทธรณ์ย้าย tran_id ออกไป ยอด REP เดิมลด = ไม่ตรง ต้องตรวจเอง
  assert.equal(repGate("43700.35", agg({ total: "43950.35" })).status, "mismatch");
});

test("debtPlans: แผนต่อหนี้ของรายเดียวตาม planSettle (CR ก่อน, ส่วนต่างเมื่อติ๊ก) ; บัญชีที่ไม่ตัดด้วย STM คงเดิม ; lineKey/debtKey = key ของแถวตัวอย่าง", () => {
  const ds = [debt("A1", "1000.00"), debt("A1:CR", "300.00", { account_code: "1102050101.217" }), debt("A1:X", "50.00", { settles_by_stm: false })];
  const l = line({ paid_total: "900", cr_paid: "300" });
  assert.deepEqual(debtPlans([l], ds, "2026-11-20"), [
    { ref: "A1", before: 1000, settle: -600, after: 400, diff: -400 },
    { ref: "A1:CR", before: 300, settle: -300, after: 0, diff: 0 },
    { ref: "A1:X", before: 50, settle: 0, after: 50, diff: 0 },
  ]);
  const [r] = preview([l], ds);
  assert.deepEqual([lineKey(l), debtKey(ds[0]), r.key], ["IP:A1", "IP:A1", "IP:A1"]);
  assert.equal(lineKey(line({ id: "7", an: null })), "row:7");
});

// ---------- UC ผู้ป่วยใน: ตัดทีละใบเสร็จ ----------
const LENS = "A1:LENS", CR = "A1:CR";
const sub = (ref, balance) => debt(ref, balance, { account_code: "1102050101.217" });
/** บรรทัด UC IP: fund_amounts = funds, paid_total = ผลรวม, rep = { cataract, workload, catinst, inst_rep } หรือ null (ไม่พบ REP) */
const ucLine = (funds, rep = {}, o = {}) => ({
  ...line(), section: "normal", fund_amounts: { ...funds, IP_CALC: 99 }, done_keys: [],
  paid_total: Object.values(funds).reduce((a, b) => a + b, 0).toFixed(2), has_rep: rep !== null, ...rep, ...o,
});
const cutFor = (keys, dates = {}) => ({ keys, dates });
const cutPreview = (lines, debts, keys) => previewRows(lines, debts, [], "IP", cutFor(keys));
const cutSettle = (lines, debts, keys, close = () => false, dates = {}) => planSettle(lines, debts, { entryDate: "2026-11-20", close, cut: cutFor(keys, dates) });
const brief = (es) => es.map((e) => [e.ref, e.kind, e.amount, e.settle_key ?? null]);
/** ลงแถวแล้วคืน { lines, debts } รอบถัดไป (done_keys และคงเหลือใหม่) เหมือนโหลดจากฐานอีกครั้ง */
const apply = (lines, debts, es) => ({
  lines: lines.map((l) => ({ ...l, done_keys: [...l.done_keys, ...es.filter((e) => e.stm_row_id === l.id && e.kind === "settle").map((e) => e.settle_key)] })),
  debts: debts.map((d) => ({ ...d, balance: ((Math.round(Number(d.balance) * 100) + sum(es.filter((e) => e.ref === d.ref))) / 100).toFixed(2) })),
});
const balances = (debts) => debts.map((d) => Number(d.balance));
const held = (lines, debts, keys, status) => {
  const [r] = cutPreview(lines, debts, keys);
  assert.deepEqual([r.group, r.status, r.remaining, r.closable], ["held", status, null, false]);
  assert.ok(HOLD_REASON[status]);
  assert.deepEqual(cutSettle(lines, debts, keys, () => true), []);
};

test("UC IP ต้อกระจก: CATINST ตัดเลนส์ ที่เหลือตัดหนี้หลัก ส่วนขาดปิดเฉพาะหนี้หลัก", () => {
  const debts = [debt("A1", "15712.00"), sub(LENS, "2800.00")];
  const lines = [ucLine({ DMIS: 9800 }, { cataract: "6000", workload: "1000", catinst: "2800" })];
  const [r] = cutPreview(lines, debts, ["DMIS"]);
  assert.deepEqual([r.group, r.status, r.paid, r.remaining, r.account_code], ["diff", "under", 9800, 8712, "1102050101.202"]);
  assert.deepEqual([r.closable, r.close_default, r.close_amount, r.waiting], [true, false, -8712, []]);
  assert.deepEqual(r.refs, [{ ref: "A1", remaining: 8712 }, { ref: LENS, remaining: 0 }]);
  assert.deepEqual(brief(cutSettle(lines, debts, ["DMIS"], () => true)), [
    [LENS, "settle", "-2800.00", "DMIS"], ["A1", "settle", "-7000.00", "DMIS"], ["A1", "diff", "-8712.00", null],
  ]);
  assert.deepEqual(debtPlans(lines, debts, "2026-11-20", cutFor(["DMIS"])), [
    { ref: "A1", before: 15712, settle: -7000, after: 8712, diff: -8712 }, { ref: LENS, before: 2800, settle: -2800, after: 0, diff: 0 },
  ]);
});

test("UC IP จ่ายเท่าหนี้ทุกหนี้: คงเหลือแต่ละ ref = 0 ไม่มีติดลบ", () => {
  const debts = [debt("A1", "12000.00"), sub(CR, "500.00"), sub(LENS, "2800.00")];
  const lines = [ucLine({ IP: 5000, DMIS: 9800, AE: 500 }, { cataract: 7000, catinst: 2800 })];
  const [r] = cutPreview(lines, debts, ["IP", "DMIS", "AE"]);
  assert.deepEqual([r.group, r.status, r.closable], ["match", "match", false]);
  assert.deepEqual(balances(apply(lines, debts, cutSettle(lines, debts, ["IP", "DMIS", "AE"], () => true)).debts), [0, 0, 0]);
});

test("UC IP REP ไม่จ่ายค่าเลนส์: เลนส์ค้างไว้ หลักปิดได้ ; ปิดแล้วเหลือแต่เลนส์ = ปิดไม่ได้อีก", () => {
  const debts = [debt("A1", "15712.00"), sub(LENS, "2800.00")];
  const lines = [ucLine({ DMIS: 7000 }, { cataract: 7000, catinst: null })];
  const es = cutSettle(lines, debts, ["DMIS"], () => true);
  assert.deepEqual(brief(es), [["A1", "settle", "-7000.00", "DMIS"], ["A1", "diff", "-8712.00", null]]);
  const next = apply(lines, debts, es);
  const [r] = cutPreview(next.lines, next.debts, ["DMIS"]);
  assert.deepEqual([r.group, r.status, r.remaining, r.closable], ["done", "partial", 2800, false]);
  assert.deepEqual(cutSettle(next.lines, next.debts, ["DMIS"], () => true), []);
});

test("UC IP หลักเกินเท่ากับเลนส์ขาด: ไม่ขึ้นว่าตรงยอด ปิดไม่ได้และไม่มี diff (R5)", () => {
  const debts = [debt("A1", "7000.00"), sub(LENS, "2800.00")];
  const lines = [ucLine({ DMIS: 9800 }, { cataract: 9800 })];
  const [r] = cutPreview(lines, debts, ["DMIS"]);
  assert.deepEqual([r.group, r.status, r.remaining, r.closable, r.close_default, r.close_amount], ["diff", "mixed", 0, false, false, 2800]);
  assert.deepEqual([lib.bulkClose([r]).all.keys, lib.bulkClose([r]).skip.locked], [[], 1]);
  assert.deepEqual(brief(cutSettle(lines, debts, ["DMIS"], () => true)), [["A1", "settle", "-9800.00", "DMIS"]]);
  // เกินอย่างเดียว = อยู่ในตัวเลือกติ๊กทุกราย ยอดคิดจากหนี้ที่ปิด
  const [over] = cutPreview([ucLine({ IP: 7100 })], [debt("A1", "7000.00")], ["IP"]);
  assert.deepEqual([over.status, over.close_default, lib.bulkClose([over]).over], ["over", false, { keys: [over.key], parts: { over: { n: 1, amount: 100 }, under: { n: 0, amount: 0 } } }]);
});

test("UC IP ค่าพาหนะ: AE ตัด CR ไม่เกินคงเหลือ ที่เหลือหนี้หลัก ไม่แตะเลนส์", () => {
  const debts = [sub(LENS, "2800.00"), sub(CR, "500.00"), debt("A1", "9000.00")];
  assert.deepEqual(brief(cutSettle([ucLine({ AE: 700 })], debts, ["AE"])), [[CR, "settle", "-500.00", "AE"], ["A1", "settle", "-200.00", "AE"]]);
  // เงินหลักเกินหนี้หลัก = คงอยู่หนี้หลัก (ติดลบ) ไม่ล้นไปเลนส์หรือ CR
  assert.deepEqual(brief(cutSettle([ucLine({ IP: 9500, HC_DRUG: 10 })], debts, ["IP", "HC_DRUG"])), [["A1", "settle", "-9500.00", "IP"], ["A1", "settle", "-10.00", "HC_DRUG"]]);
});

test("UC IP INST: เท่าหนี้เลนส์ = เลนส์ ; ไม่มีหนี้เลนส์ = หลัก ; มีเลนส์ค้างแต่ไม่เท่า = พัก", () => {
  const main = debt("A1", "9000.00");
  const inst = (n, o) => ucLine({ INST: n }, { inst_rep: n }, o);
  assert.deepEqual(brief(cutSettle([inst(2800)], [main, sub(LENS, "2800.00")], ["INST"])), [[LENS, "settle", "-2800.00", "INST"]]);
  assert.deepEqual(brief(cutSettle([inst(150)], [main], ["INST"])), [["A1", "settle", "-150.00", "INST"]]);
  assert.deepEqual(brief(cutSettle([inst(150)], [main, sub(LENS, "0")], ["INST"])), [["A1", "settle", "-150.00", "INST"]]);
  held([inst(150)], [main, sub(LENS, "2800.00")], ["INST"], "hold_inst_lens");
  held([ucLine({ INST: 150 }, { inst_rep: 100 })], [main], ["INST"], "hold_inst");
  // หลายบรรทัด: บรรทัดที่เท่าหนี้เลนส์ตัดเลนส์ อีกบรรทัดเป็นอุปกรณ์อื่น ไม่ขึ้นกับลำดับบรรทัด
  for (const [a, b] of [["1", "2"], ["2", "1"]])
    assert.deepEqual(brief(cutSettle([inst(150, { id: a }), inst(2800, { id: b })], [main, sub(LENS, "2800.00")], ["INST"])).sort(), [["A1", "settle", "-150.00", "INST"], [LENS, "settle", "-2800.00", "INST"]]);
});

test("UC IP ผลไม่ขึ้นกับลำดับใบเสร็จ: CATINST กับ INST (อุปกรณ์อื่น/เลนส์ข้างที่สอง) คนละใบ ทั้งบรรทัดเดียวและคนละบรรทัด", () => {
  const rep = { cataract: 7000, catinst: 2800 };
  for (const [lensDebt, inst, want] of [["2800.00", 150, [5000 - 7000 - 150, 0]], ["5600.00", 2800, [5000 - 7000, 0]]]) {
    const start = { debts: [debt("A1", "5000.00"), sub(LENS, lensDebt)] };
    for (const lines of [
      [ucLine({ DMIS: 9800, INST: inst }, { ...rep, inst_rep: inst })],
      [ucLine({ DMIS: 9800 }, rep, { id: "1" }), ucLine({ INST: inst }, { inst_rep: inst }, { id: "2" })],
      [ucLine({ INST: inst }, { inst_rep: inst }, { id: "1" }), ucLine({ DMIS: 9800 }, rep, { id: "2" })],
    ])
      for (const order of [["DMIS", "INST"], ["INST", "DMIS"]]) {
        let s = { ...start, lines };
        for (const k of order) s = { ...s, ...apply(s.lines, s.debts, cutSettle(s.lines, s.debts, [k])) };
        assert.deepEqual(balances(s.debts), want, `${order} ${inst}`);
      }
  }
});

test("UC IP พักทั้ง AN ไม่มีแถว: ไม่มี REP, DMIS ไม่ตรง, ไม่มี/ไม่พอหนี้เลนส์, ไม่มีหนี้หลัก, ยอดกองทุนไม่ครบหรือติดลบ", () => {
  const debts = [debt("A1", "15712.00"), sub(LENS, "2800.00")];
  const rep = { cataract: 7000, catinst: 2800 };
  held([ucLine({ IP: 100, DMIS: 9800 }, null)], debts, ["IP", "DMIS"], "hold_rep");
  held([ucLine({ DMIS: 9800 }, { ...rep, workload: 1 })], debts, ["DMIS"], "hold_dmis");
  held([ucLine({ DMIS: 9800 }, { cataract: -100, catinst: 9900 })], debts, ["DMIS"], "hold_dmis");
  held([ucLine({ DMIS: 9800 }, rep)], [debts[0]], ["DMIS"], "hold_no_lens");
  held([ucLine({ DMIS: 9800 }, rep)], [debts[0], sub(LENS, "2799.99")], ["DMIS"], "hold_lens_over");
  held([ucLine({ DMIS: 9800 }, rep)], [debts[1]], ["DMIS"], "hold_main");
  held([ucLine({ IP: 100 })], [{ ...debts[0], settles_by_stm: false }, sub(CR, "500.00")], ["IP"], "hold_main");
  held([ucLine({ IP: 100 }, {}, { paid_total: "100.01" })], debts, ["IP"], "hold_fund");
  held([ucLine({ IP: 200, AE: -100 })], debts, ["IP"], "hold_recall");
  assert.match(HOLD_REASON.hold_recall, /เรียกคืน/);
  // หนี้เลนส์ไม่พอ CATINST ของ DMIS ที่อยู่ใบอื่น: พักใบ IP ด้วย เพราะตัดแล้ว ar-sync จะไม่แยกหนี้เลนส์ให้อีก
  held([ucLine({ IP: 100, DMIS: 9800 }, rep)], [debts[0]], ["IP"], "hold_no_lens");
  // ไม่มี REP หรือยอดไม่ตรง REP พักทุกใบของ AN แม้ใบนี้ไม่มี DMIS/INST และแม้อยู่คนละบรรทัด ; ไม่มี REP นับส่วนที่ตัดแล้วด้วย
  held([ucLine({ IP: 100, DMIS: 9800 }, null)], debts, ["IP"], "hold_rep");
  held([ucLine({ IP: 100 }), ucLine({ INST: 150 }, null, { id: "2" })], debts, ["IP"], "hold_rep");
  held([ucLine({ IP: 100, DMIS: 9800 }, null, { done_keys: ["DMIS"] })], debts, ["IP"], "hold_rep");
  held([ucLine({ IP: 100 }), ucLine({ DMIS: 9800 }, { ...rep, cataract: 1 }, { id: "2" })], debts, ["IP"], "hold_dmis");
  held([ucLine({ IP: 100, INST: 150 }, { inst_rep: 149 })], debts, ["IP"], "hold_inst");
  // ตัด DMIS/INST ไปแล้ว REP อุทธรณ์เขียนทับยอดภายหลัง = ไม่กระทบใบที่เหลือ ; บรรทัดที่ไม่มี DMIS/INST ไม่ต้องมี REP
  assert.deepEqual(brief(cutSettle([ucLine({ IP: 100, DMIS: 9800 }, { cataract: 1 }, { done_keys: ["DMIS"] })], debts, ["IP"])), [["A1", "settle", "-100.00", "IP"]]);
  assert.deepEqual(brief(cutSettle([ucLine({ IP: 100 }, null)], debts, ["IP"])), [["A1", "settle", "-100.00", "IP"]]);
  // เหตุอื่นนอกการพักยังเป็นกลุ่มไม่พบหนี้
  assert.deepEqual(cutPreview([ucLine({ IP: 100 })], [], ["IP"]).map((r) => [r.group, r.status, r.paid]), [["none", "no_debt", 100]]);
});

test("UC IP สองใบเสร็จ: ใบแรกยังปิดส่วนต่างไม่ได้ ใบสองปิดได้ลงวันที่ใบล่าสุด กดซ้ำไม่มีแถว", () => {
  const debts = [debt("A1", "15000.00"), sub(CR, "500.00"), sub(LENS, "2800.00")];
  const lines = [ucLine({ IP: 1000, DMIS: 9800, AE: 500 }, { cataract: 7000, catinst: 2800 })];
  const dates = { IP: "2026-11-25", DMIS: "2026-11-20", AE: "2026-11-20" };
  const [first] = cutPreview(lines, debts, ["IP"]);
  assert.deepEqual([first.status, first.paid, first.closable, first.waiting], ["partial", 1000, false, ["DMIS", "AE"]]);
  const a = cutSettle(lines, debts, ["IP"], () => true, dates);
  assert.deepEqual(brief(a), [["A1", "settle", "-1000.00", "IP"]]);
  const s = apply(lines, debts, a);
  assert.deepEqual(cutSettle(s.lines, s.debts, ["IP"], () => true, dates), []);
  const b = cutSettle(s.lines, s.debts, ["DMIS", "AE"], () => true, dates);
  assert.deepEqual(b.map((e) => [e.ref, e.kind, e.amount, e.entry_date]), [
    [LENS, "settle", "-2800.00", "2026-11-20"], ["A1", "settle", "-7000.00", "2026-11-20"], [CR, "settle", "-500.00", "2026-11-20"],
    ["A1", "diff", "-7000.00", "2026-11-25"],
  ]);
  const end = apply(s.lines, s.debts, b);
  assert.deepEqual(balances(end.debts), [0, 0, 0]);
  assert.deepEqual(cutSettle(end.lines, end.debts, ["DMIS", "AE"], () => true, dates), []);
  assert.deepEqual(cutPreview(end.lines, end.debts, ["IP"]).map((r) => [r.group, r.status]), [["done", "settled"]]);
  // ใบที่รายนี้ไม่มียอด = ไม่แสดง
  assert.deepEqual(cutPreview(lines, debts, ["HC_DRUG"]), []);
});

test("UC IP d1_normal: ไม่ตัด แสดงเป็นแถวพักแยก และกันการปิดส่วนต่างของ AN นั้น ; แถวแบบเดิม (settle_key NULL) = ตัดแล้วทั้งบรรทัด", () => {
  const debts = [debt("A1", "1000.00")];
  const d1 = ucLine({ IP: 300 }, {}, { id: "9", section: "d1_normal" });
  const lines = [ucLine({ IP: 100 }), d1];
  const rows = cutPreview(lines, debts, ["IP"]);
  assert.deepEqual(rows.map((r) => [r.key, r.group, r.status, r.paid, r.closable]), [
    ["IP:A1", "diff", "partial", 100, false], ["row:9", "held", "hold_dss", 300, false],
  ]);
  assert.deepEqual(rows[0].waiting, ["d1_normal"]);
  assert.deepEqual(brief(cutSettle(lines, debts, ["IP"], () => true)), [["A1", "settle", "-100.00", "IP"]]);
  assert.deepEqual(keyTotals(lines), { totals: { IP: 100 }, done: [] });

  const old = [ucLine({ IP: 100, AE: 50 }, {}, { done: true, done_keys: [""] })];
  assert.deepEqual(keyTotals(old), { totals: { IP: 100, AE: 50 }, done: ["IP", "AE"] });
  const [r] = cutPreview(old, debts, ["IP"]);
  assert.deepEqual([r.group, r.status, r.paid, r.closable, r.waiting], ["done", "partial", 0, true, []]);
  assert.deepEqual(brief(cutSettle(old, debts, ["IP"], () => true)), [["A1", "diff", "-1000.00", null]]);
});

// ใบเสร็จของไฟล์: ยอดที่มีในข้อเท็จจริงของงวดใช้ตามจริง ส่วนยอดที่แยกย่อยไม่ได้ (เช่น AE กับ HC ของ 6810) สมมติให้ผลรวมตรง
const STM_ACCOUNTS = ["1102050101.202", "1102050101.216", "1102050101.217"];
const tr = (batch, fund, amount, o = {}) => ({
  transfer_date: "2026-01-15", batch_no: batch, moph_id: "1102050101.202", fund, account_code: "1102050101.202",
  receipt_date: "2026-01-20", receipt_no: `40485/${batch}`, amount, ...o,
});
const either = { moph_id: "1102050101.222" };
const parts = (totals, rows, deduction = 0, done = []) => receiptParts(totals, deduction, rows, STM_ACCOUNTS, done);
const shape = (ps) => ps.map((p) => [p.smt_batch, p.keys.join("+"), p.amount, p.status]);
const id = (batch) => `2026-01-15|${batch}`;

test("receiptParts: 6810 หัก deduction จาก IP, AE+HC รวมเป็นยอดเดียว, INST ใน .216/222, DMIS ใน .228", () => {
  const totals = { IP: 6121061.38, AE: 15000, HC_DRUG: 3921.8, INST: 150, DMIS: 837000 };
  const rows = [
    tr("A", "010201", "5002534.38"), tr("B", "010406", "18921.80", either), tr("B", "010406", "150.00", { moph_id: "1102050101.216/222" }),
    tr("C", "010406", "837000.00", { moph_id: "4301020105.228" }),
  ];
  const ps = parts(totals, rows, "1118527.00");
  assert.deepEqual(shape(ps), [[id("A"), "IP", 5002534.38, "ready"], [id("B"), "AE+HC_DRUG+INST", 19071.8, "ready"], [id("C"), "DMIS", 837000, "ready"]]);
  assert.deepEqual([ps[0].stm_amount, ps[0].deduction, ps[1].deduction], [6121061.38, 1118527, 0]);
  assert.deepEqual(ps[0].receipt, { receipt_no: "40485/A", receipt_date: "2026-01-20" });
  // ไม่หัก deduction = ยอดไม่ตรง
  const bad = parts(totals, rows)[0];
  assert.deepEqual([bad.status, bad.bad], ["mismatch", { key: "IP", transfer: 5002534.38, stm: 6121061.38 }]);
  assert.equal(receiptReason(bad, (n) => n.toFixed(2)), "ค่ารักษา DRG: ยอดโอน 5002534.38 บาท ไม่ตรงยอด STM 6121061.38 บาท");
});

test("receiptParts: 6910_IP_02 เงินกำไรสะสม 218201 (mophId ว่าง) ใช้เป็น IP ยอดตรง = พร้อมตัด ไม่ตรง = mismatch", () => {
  const row = (amount) => tr("0349", "218201", amount, { moph_id: "" });
  assert.deepEqual(shape(parts({ IP: 12977.04 }, [row("12977.04")])), [[id("0349"), "IP", 12977.04, "ready"]]);
  assert.equal(parts({ IP: 12977.04 }, [row("12977.03")])[0].status, "mismatch");
});

test("receiptParts: 6811 HC_DRUG 759 แยกชุด, 6901 สามชุด, 6908 ชุด 3384Y ใช้กองทุนตรงตัว", () => {
  assert.deepEqual(shape(parts({ IP: 1000, AE: 5000, HC_DRUG: 759 }, [tr("A", "010201", 900), tr("A", "010406", 5000, either), tr("B", "010406", "759.00", either)], 100)),
    [[id("A"), "IP+AE", 5900, "ready"], [id("B"), "HC_DRUG", 759, "ready"]]);
  assert.deepEqual(shape(parts({ IP: 1000, AE: 500, DMIS: 9800 }, [tr("A", "010201", 1000), tr("B", "010406", 500, either), tr("C", "010402", 9800)])),
    [[id("A"), "IP", 1000, "ready"], [id("B"), "AE", 500, "ready"], [id("C"), "DMIS", 9800, "ready"]]);
  const rows = [["010401", 19284], ["010402", 1071400], ["010403", 2800], ["010404", 465]].map(([f, n]) => tr("3384Y", f, n, either));
  assert.deepEqual(shape(parts({ IP: 1000, AE: 19284, DMIS: 1071400, INST: 2800, HC_DRUG: 465 }, [tr("3300Y", "010201", 1000), ...rows])),
    [[id("3300Y"), "IP", 1000, "ready"], [id("3384Y"), "DMIS+AE+HC_DRUG+INST", 1093949, "ready"]]);
});

test("receiptParts: ยอดต่างหนึ่งสตางค์, บัญชีไม่ใช่ลูกหนี้, รอใบเสร็จ, ใบเสร็จปนกัน, กำกวม, กองทุนที่ไม่รู้จัก, กองทุนเดียวสองชุด", () => {
  const one = (o, totals = { IP: 1000 }) => parts(totals, [tr("A", "010201", 1000, o)])[0];
  assert.equal(one({ amount: "1000.01" }).status, "mismatch");
  for (const account_code of ["4301020105.228", "3102010102.201"]) assert.equal(one({ account_code }).status, "other_account");
  const wait = one({ receipt_date: null, receipt_no: null });
  assert.deepEqual([wait.status, wait.receipt], ["pending", null]);
  // แถวที่ migration ถือว่ารับแล้วไม่มีเลขที่ = ใช้ได้ ; ปนกับแถวที่มีเลขที่ในชุดเดียว = ไม่ได้
  assert.deepEqual([one({ receipt_no: null }).status, one({ receipt_no: null }).receipt.receipt_no], ["ready", null]);
  const two = (o) => parts({ IP: 1000, DMIS: 500 }, [tr("A", "010201", 1000), tr("A", "010402", 500, o)])[0];
  assert.equal(two({}).status, "ready");
  for (const o of [{ receipt_no: "X" }, { receipt_no: null }, { receipt_date: "2026-01-21" }]) assert.deepEqual([two(o).status, two(o).receipt], ["mixed", null]);
  assert.equal(two({ receipt_date: null, receipt_no: null }).status, "pending");
  // AE = HC_DRUG แยกไม่ออก ; ไม่มีชุดยอดใดตรง ; แยกไม่ได้ชุดเดียว = ชุดอื่นที่ใช้กองทุนร่วมกันพักด้วย แต่ชุด IP ไม่เกี่ยว
  assert.deepEqual(parts({ AE: 500, HC_DRUG: 500 }, [tr("A", "010406", 500, either)]).map((p) => p.status), ["unmapped"]);
  assert.deepEqual(parts({ AE: 500, HC_DRUG: 500 }, [tr("A", "010406", 1000, either)]).map((p) => p.status), ["ready"]);
  assert.deepEqual(parts({ AE: 500 }, [tr("A", "010406", 499.99, either)]).map((p) => p.status), ["unmapped"]);
  assert.deepEqual(shape(parts({ IP: 1000, AE: 500, HC_DRUG: 300 }, [tr("A", "010406", 500, either), tr("B", "010406", 299, either), tr("C", "010201", 1000)])).map((p) => p[3]), ["unmapped", "unmapped", "ready"]);
  assert.equal(one({ fund: "010406", moph_id: "4301020105.999" }).status, "unmapped");
  assert.deepEqual(parts({ IP: 1000 }, [tr("A", "010201", 1000), tr("B", "010201", 5)]).map((p) => p.status), ["unmapped", "unmapped"]);
  // เงินโอนที่ไฟล์ไม่มียอดกองทุนนั้น = ยอดไม่ตรง
  assert.equal(parts({ IP: 1000 }, [tr("A", "010402", 109400)])[0].status, "mismatch");
});

test("receiptParts: ส่วนที่ยังไม่โอน, ตัดแล้ว และใบที่เลือกให้", () => {
  const rows = [tr("A", "010201", 1000), tr("B", "010402", 500)];
  const ps = parts({ IP: 1000, DMIS: 500, AE: 20 }, rows, 0, ["IP"]);
  assert.deepEqual(shape(ps), [[id("A"), "IP", 1000, "done"], [id("B"), "DMIS", 500, "ready"], [null, "AE", null, "none"]]);
  assert.equal(pickReceipt(ps, null), ps[1]);
  assert.equal(pickReceipt(ps, id("A")), ps[0]);
  assert.equal(pickReceipt(ps, id("X")), undefined);
  assert.deepEqual(ps.map((p) => receiptReason(p, String) === null), [true, true, false]);
  assert.equal(pickReceipt(ps, ""), ps[2]); // แถวของส่วนที่ยังไม่โอน (smt_batch null)
  assert.deepEqual(cutOf(ps, ps[0]), { batch: id("A"), keys: ["IP"], dates: { IP: "2026-01-20", DMIS: "2026-01-20", AE: "" } });
  // ตัดแล้วแต่ไม่มีใบเสร็จ = ใช้ปิดส่วนต่างไม่ได้
  assert.ok(receiptReason(parts({ IP: 1000 }, [], 0, ["IP"])[0], String));
  assert.deepEqual(parts({}, []), []);
});

test("parseSettleBody: smt_batch ใช้กับ stm_file_id เท่านั้น และคู่กับใบเสร็จที่ยืนยัน", () => {
  const parse = (b) => parseSettleBody(b, "2026-11-20", "2025-10-01");
  const ok = parse({ stm_file_id: "7", smt_batch: "2026-01-15|3384Y", receipt_date: "2020-01-01", receipt_no: "X", close: ["IP:690000001"] });
  assert.deepEqual([ok.smt_batch, ok.receipt_date, ok.receipt_no, [...ok.close]], ["2026-01-15|3384Y", "2020-01-01", "X", ["IP:690000001"]]);
  for (const smt_batch of ["3384Y", "2026-01-15|", "2026-01-15|a|b", "2026-01-15|a b", 7, ""]) assert.equal(parse({ stm_file_id: "7", smt_batch, receipt_date: "2026-01-15", receipt_no: null }).error, "smt_batch ไม่ถูกต้อง", String(smt_batch));
  assert.equal(parse({ rep_no: "690100077", smt_batch: "2026-01-15|3384Y", receipt_date: "2026-01-15", receipt_no: null }).error, "smt_batch ไม่ถูกต้อง");
  assert.ok(parse({ stm_file_id: "7", smt_batch: "2026-01-15|3384Y", receipt_date: "2026-01-15", receipt_no: null, close: ["x"] }).error);
});

test("UC IP ตัดได้เฉพาะบัญชีตาม ref: หนี้อยู่บัญชีสิทธิอื่น = พัก ไม่แบ่งเงิน ไม่ปิดส่วนต่าง ไม่ปนยอดคงเหลือ", () => {
  const other = (code) => debt("A1", "5000.00", { account_code: code });
  for (const code of ["1102050101.402", "1102050102.802", "1102050101.217"]) {
    const debts = [other(code), sub(CR, "500.00")];
    held([ucLine({ IP: 1000, AE: 500 })], debts, ["IP", "AE"], "hold_account");
    const [r] = cutPreview([ucLine({ IP: 1000 })], debts, ["IP"]);
    assert.deepEqual([r.account_code, r.balance, r.paid, r.refs], [code, 500, 1000, undefined]);
    assert.deepEqual(debtPlans([ucLine({ IP: 1000 })], debts, "2026-11-20", cutFor(["IP"])).map((p) => [p.settle, p.diff]), [[0, 0], [0, 0]]);
  }
  // มีแต่หนี้สิทธิอื่น (ตัดด้วย STM ได้หรือไม่ก็ตาม) และหนี้ย่อยบัญชีผิด
  for (const o of [{}, { settles_by_stm: false }]) {
    held([ucLine({ IP: 1000 })], [{ ...other("1102050101.402"), ...o }], ["IP"], "hold_account");
    assert.equal(cutPreview([ucLine({ IP: 1000 })], [{ ...other("1102050101.402"), ...o }], ["IP"])[0].balance, null);
  }
  held([ucLine({ IP: 1000 })], [debt("A1", "5000.00"), debt(LENS, "2800.00")], ["IP"], "hold_account");
  // ตัดแล้วหนี้ย้ายไปสิทธิอื่น: ปิดส่วนต่างไม่ได้
  held([ucLine({ IP: 1000 }, {}, { done_keys: ["IP"] })], [other("1102050101.402")], ["IP"], "hold_account");
  // ไม่ระบุบัญชี หรือบัญชีถูกแต่ไม่ได้ตั้งให้ตัด = กลุ่มไม่พบหนี้ตามเดิม ; จ่าย 0 ไม่ใช่การพัก
  assert.equal(cutPreview([ucLine({ IP: 1000 })], [other(null)], ["IP"])[0].status, "no_account");
  assert.equal(cutPreview([ucLine({ IP: 1000 })], [debt("A1", "5000.00", { settles_by_stm: false })], ["IP"])[0].status, "not_stm");
  assert.notEqual(cutPreview([ucLine({})], [other("1102050101.402")], ["IP"])[0].group, "held");
  assert.deepEqual([debt("A1", "1"), sub(CR, "1"), sub(LENS, "1"), sub("A1", "1"), debt(CR, "1")].map(isCutDebt), [true, true, true, false, false]);
  // ไม่ส่ง cut (OFC) = settles_by_stm อย่างเดียวเหมือนเดิม
  assert.deepEqual(plan([line()], [other("1102050101.402")]).map((e) => e.amount), ["-800.00"]);
});

test("UC IP หนี้เลนส์ไม่พอ: แนะนำดึงใหม่เฉพาะ AN ที่ยังไม่มีแถวตัด/ปรับ ; มีแล้ว = แจ้งผู้ดูแล", () => {
  const main = debt("A1", "15712.00");
  const l = (o) => ucLine({ IP: 100, DMIS: 9800 }, { cataract: 7000, catinst: 2800 }, o);
  for (const debts of [[main], [main, sub(LENS, "100.00")]]) {
    held([l()], debts.map((d) => ({ ...d, touched: false })), ["DMIS"], debts.length > 1 ? "hold_lens_over" : "hold_no_lens");
    held([l()], debts.map((d, i) => ({ ...d, touched: !i })), ["DMIS"], "hold_lens_admin"); // ตัดจากไฟล์อื่นหรือปรับด้วยมือ
    held([l({ done_keys: ["IP"] })], debts, ["DMIS"], "hold_lens_admin");
    held([l(), ucLine({ IP: 5 }, {}, { id: "2", done_keys: [""] })], debts, ["DMIS"], "hold_lens_admin");
  }
  assert.deepEqual(Object.entries(HOLD_REASON).filter(([, v]) => v.includes("ดึงใหม่")).map(([k]) => k), ["hold_closed", "hold_no_lens", "hold_lens_over"]);
  assert.match(HOLD_REASON.hold_lens_admin, /แจ้งผู้ดูแล/);
});

test("บรรทัด D1 (เงินมาทาง DSS): OP และ IP พักทุกบรรทัด ไม่มีแถวลงสมุด ปิดส่วนต่างไม่ได้ ; บรรทัดปกติของ VN เดียวกันทำงานเหมือนไม่มีบรรทัด D1", () => {
  const uc = opLine({ paid_total: "700.00", section: "normal", fund_amounts: { PP: 100 } });
  const d1 = opLine({ id: "7", paid_total: "340.00", section: "d1_normal", fund_amounts: { HC: 340 }, cr_paid: "340.00" });
  const op = { scheme: "UCS", patient_type: "OP" };
  const debts = [opDebt("D1", "1000.00"), opDebt("D1:CR", "340.00")];
  const all = () => true;
  const [n, h] = preview(withPp(op, [uc, d1]), debts, [], "OP");
  assert.deepEqual([n], preview(withPp(op, [uc]), debts, [], "OP"));
  assert.deepEqual([h.key, h.ref, h.group, h.status, h.paid, h.balance, h.closable, h.pp], ["row:7", "660000000001", "held", "hold_dss", 340, 1340, false, undefined]);
  assert.match(HOLD_REASON.hold_dss, /โอนแยกทาง DSS .*บันทึกรับเงิน/);
  assert.deepEqual(plan(withPp(op, [uc, d1]), debts, all), plan(withPp(op, [uc]), debts, all));
  assert.deepEqual(ppTotals(withPp(op, [uc, d1])), { paid: 700, debt: 600, pp: 100 });
  // มีแต่ D1 (รวมอุทธรณ์/เรียกคืน): พักอย่างเดียว แม้สั่งปิดทุกราย ; จ่าย 0 ไม่ต้องตาม
  for (const o of [{}, { section: "d1_appeal", paid_total: "-340.00" }]) {
    assert.deepEqual(preview([{ ...d1, ...o }], debts, [], "OP").map((r) => [r.group, r.closable]), [["held", false]]);
    assert.deepEqual(plan([{ ...d1, ...o }], debts, all), []);
  }
  assert.deepEqual(preview([{ ...d1, paid_total: "0" }], debts, [], "OP").map((r) => [r.group, r.status]), [["none", "zero"]]);
  // ที่ตัดไปก่อนมีกติกานี้ (ชุด 26): ยังเห็นว่าตัดแล้ว แต่กดซ้ำหรือปิดส่วนต่างผ่านบรรทัดนี้ไม่ได้
  const old = { ...d1, done: true, settled: "340.00" };
  assert.deepEqual(preview([old], debts, [], "OP").map((r) => [r.group, r.status, r.paid, r.closable]), [["done", "hold_dss", 0, false]]);
  assert.deepEqual(plan([old], debts, all), []);
  const ip = ucLine({ IP: 300 }, {}, { section: "d1_normal", done: true, done_keys: [""] });
  assert.deepEqual(cutPreview([ip], [debt("A1", "1000.00")], ["IP"]).map((r) => [r.key, r.group, r.closable]), [["row:1", "done", false]]);
  assert.deepEqual(cutSettle([ip], [debt("A1", "1000.00")], ["IP"], all), []);
});

test("UC IP ไฟล์ที่มีแต่อุทธรณ์/เรียกคืน: ไม่มีใบเสร็จ POST ตอบ 409 ไม่กลับไปตัดทั้งบรรทัด ; แถวแสดงเป็นพัก", () => {
  const lines = [ucLine({ IP: -500 }, {}, { section: "appeal" }), ucLine({ IP: 300 }, {}, { id: "2", an: "A2", section: "d1_normal" })];
  const { totals, done } = keyTotals(lines);
  // เงินโอนของงวดเดียวกันเป็นของไฟล์ปกติ ไม่ใช่ของไฟล์นี้
  const ps = parts(totals, [tr("A", "010201", 1000)], 0, done);
  assert.deepEqual(ps, []);
  assert.match(noReceiptReason(ps, String), /อุทธรณ์\/เรียกคืนยังตัดรายตัวไม่ได้ รอวิธีลงบัญชีจากการเงิน$/);
  for (const batch of [undefined, id("A")]) assert.deepEqual(postReceipt(ps, batch, String), { error: noReceiptReason(ps, String), status: 409 });
  const cut = cutOf(ps, pickReceipt(ps, ""));
  const debts = [debt("A1", "100.00"), debt("A2", "100.00", { an: "A2" })];
  assert.deepEqual(previewRows(lines, debts, [], "IP", cut).map((r) => [r.key, r.status, r.smt_batch]), [["row:1", "hold_appeal", null], ["row:2", "hold_dss", null]]);
  assert.equal(HOLD_REASON.hold_appeal, APPEAL_REASON);
  assert.deepEqual(planSettle(lines, debts, { entryDate: "2026-11-20", close: () => true, cut }), []);
});

test("postReceipt: เอกสารอื่นไม่ใช้ smt_batch ; UC IP ต้องระบุใบที่มีจริงและใช้ได้ ; ทุกส่วนยังไม่โอน = 409 ก่อนถามใบ", () => {
  const ps = parts({ IP: 1000, DMIS: 500 }, [tr("A", "010201", 1000), tr("B", "010402", 500, { receipt_date: null, receipt_no: null })]);
  const status = (p, b) => postReceipt(p, b, String).status;
  assert.deepEqual([postReceipt(undefined, undefined, String), status(undefined, id("A"))], [{}, 400]);
  assert.deepEqual([status(ps, undefined), status(ps, id("X")), status(ps, id("B")), postReceipt(ps, id("A"), String).part], [400, 404, 409, ps[0]]);
  assert.deepEqual([noReceiptReason(ps, String), status(parts({ IP: 1000 }, []), undefined)], [null, 409]);
});

test("กันตัดผิดใบ: ปุ่มกดได้เมื่อตัวอย่างเป็นผลของคำขอล่าสุดและเป็นใบที่เลือกเท่านั้น", () => {
  const shown = { batch: id("A"), load: "1" };
  assert.equal(isCurrentView({ batch: "", load: "1" }, shown), true); // server เลือกใบให้
  assert.equal(isCurrentView({ batch: id("A"), load: "1" }, shown), true);
  assert.equal(isCurrentView({ batch: id("B"), load: "2" }, shown), false); // เลือก B แล้วยังโหลด/โหลดไม่สำเร็จ
  assert.equal(isCurrentView({ batch: id("A"), load: "3" }, shown), false); // กลับมา A แต่ตัวอย่าง A ใหม่ยังไม่มา
  assert.equal(isCurrentView({ batch: id("B"), load: "1" }, shown), false);
  assert.equal(isCurrentView({ batch: "", load: "0" }, { load: "0" }), true); // เอกสารที่ไม่มีใบเสร็จ
  assert.equal(isCurrentView({ batch: "", load: "0" }, { load: null }), false);
  const ok = { current: true, saving: false, reason: null, needReceipt: false, settleN: 1, closeN: 0 };
  assert.equal(canSettle(ok), true);
  assert.equal(canSettle({ ...ok, settleN: 0, closeN: 1 }), true);
  for (const o of [{ current: false }, { saving: true }, { reason: "x" }, { needReceipt: true }, { settleN: 0 }]) assert.equal(canSettle({ ...ok, ...o }), false);
  // แถวบอกใบของตัวอย่างที่มันอยู่ (modal รายละเอียดใช้ใบนี้) รวมแถว STM ไม่จ่าย ; เอกสารอื่นไม่มี
  const missing = [{ tran_id: "T9", rep_no: "R1", hn: "1", an: "A9", ref: "A9", account_code: "x", balance: "1" }];
  const ps = parts({ IP: 800 }, [tr("A", "010201", 800)]);
  assert.deepEqual(previewRows([ucLine({ IP: 800 })], [debt("A1", "800.00")], missing, "IP", cutOf(ps, ps[0])).map((r) => r.smt_batch), [id("A"), id("A")]);
  assert.equal("smt_batch" in preview([line()], [])[0], false);
});

test("cutSummary: .265 ลงครั้งเดียวเมื่อชุดนี้ตัด IP ; เตือนยอดของใบที่ยังตัดไม่ได้ (พัก/ไม่พบหนี้) ก่อนยืนยัน", () => {
  const lines = [ucLine({ IP: 1000, AE: 50 }), ucLine({ DMIS: 9800 }, null, { id: "2", an: "A2" }), ucLine({ IP: 300 }, {}, { id: "3", an: "A3" }), ucLine({ IP: 7 }, {}, { id: "4", section: "d1_normal" })];
  const debts = [debt("A1", "5000.00"), debt("A2", "5000.00", { an: "A2" })];
  const run = (keys, batches = [], ls = lines) => cutSummary(ls, debts, cutFor(keys), "1118527.00", batches);
  // พัก A2 9,800 + ไม่พบหนี้ A3 300 ; d1 ไม่ใช่ยอดของใบ
  const all = run(["IP", "DMIS", "AE"]);
  assert.deepEqual(all, { labor: 1118527, labor_booked: false, left: 10100 });
  assert.match(leftWarning(all, String), /10100 บาท แต่ชุดนี้จะลงปรับลดค่าแรงเต็ม 1118527 บาท เงินฝาก.*ไม่ตรงเงินโอน/);
  // ชุดก่อนตัด IP แล้ว = ไม่ลงซ้ำ ; ชุดแบบเดิม (null) และชุดปิดส่วนต่าง ([]) ไม่นับ
  assert.deepEqual(run(["IP"], [{ settle_keys: ["AE", "IP"] }]), { labor: 0, labor_booked: true, left: 300 });
  assert.deepEqual(run(["IP"], [{ settle_keys: null }, { settle_keys: [] }, { settle_keys: ["DMIS"] }]).labor, 1118527);
  // ใบที่ไม่ตัด IP หรือ IP ตัดไม่ได้เลย = ไม่ลง .265 แต่ยังเตือนว่าเงินไม่เข้าสมุด
  const dmis = run(["DMIS"]);
  assert.deepEqual(dmis, { labor: 0, labor_booked: false, left: 9800 });
  assert.match(leftWarning(dmis, String), /9800 บาท เงินส่วนนี้จะยังไม่เข้าสมุดรายวัน/);
  assert.deepEqual(run(["IP"], [], [lines[2]]), { labor: 0, labor_booked: false, left: 300 });
  // ตัดครบ = ไม่เตือน ; กดซ้ำหลังตัดแล้วไม่มีอะไรลง
  assert.deepEqual([run(["AE"]).left, leftWarning(run(["AE"]), String)], [0, null]);
  assert.deepEqual(run(["IP"], [], [ucLine({ IP: 1000 }, {}, { done_keys: ["IP"] })]), { labor: 0, labor_booked: false, left: 0 });
});

// ---------- UC ผู้ป่วยนอก: กันเงิน PP ----------
const UCS_OP = { scheme: "UCS", patient_type: "OP" };
const ppLine = (paid, funds, o = {}) => opLine({ paid_total: paid, fund_amounts: funds, ...o });
const settled = (es) => 0 - sum(es.filter((e) => e.kind === "settle")) / 100;

test("UC OP กัน PP: PP + INST ตัดเฉพาะ INST ; พรีวิว = แผน = ยอดที่ลง = paid_total − PP ; ปิดส่วนต่างคิดจากยอดหลังกัน PP", () => {
  const [l] = withPp(UCS_OP, [ppLine("950.50", { PP: 150.5, INST: 800 })]);
  const debts = [opDebt("11", "1000.00")];
  const [r] = preview([l], debts, [], "OP");
  assert.deepEqual([r.group, r.status, r.paid, r.pp, r.remaining, r.close_default, r.close_amount], ["diff", "under", 800, 150.5, 200, false, -200]);
  const es = plan([l], debts, () => true);
  assert.deepEqual(es.map((e) => [e.ref, e.kind, e.amount]), [["11", "settle", "-800.00"], ["11", "diff", "-200.00"]]);
  assert.deepEqual([settled(es), summarize([r]).plan.settle_amount, debtPlans([l], debts, "2026-11-20")[0].settle], [800, 800, -800]);
  assert.deepEqual(ppTotals([l]), { paid: 950.5, debt: 800, pp: 150.5 });
  // หนี้เท่ายอดหลังกัน PP = ตรงยอด (ถ้ารวม PP จะเป็นได้รับสูงกว่าและติ๊กปิดเอง)
  const [m] = preview([l], [opDebt("11", "800.00")], [], "OP");
  assert.deepEqual([m.group, m.closable, m.close_default], ["match", false, false]);
});

test("UC OP PP ล้วน: ไม่ตัดหนี้ใด (รวม .401 ของผู้ป่วยข้าราชการ) ไม่นับว่ารอตัด ; PP ติดลบหักออกเหมือนกัน", () => {
  for (const debts of [[opDebt("11", "2225.00", { account_code: "1102050101.401" })], [opDebt("11", "2225.00")], []]) {
    const [l] = withPp(UCS_OP, [ppLine("2225.00", { PP: 2225 })]);
    const [r] = preview([l], debts, [], "OP");
    assert.deepEqual([r.group, r.status, r.paid, r.pp, r.remaining, r.closable], ["pp", "pp", 0, 2225, null, debts[0]?.account_code === PP_ACCOUNT]);
    assert.deepEqual(plan([l], debts), []);
    assert.equal(settled(plan([l], debts, () => true)), 0);
    const g = summarize([r]);
    assert.deepEqual([g.groups.pp.n, g.groups.none.n, g.plan.settle_n, g.plan.settle_amount], [1, 0, 0, 0]);
    assert.deepEqual(ppTotals([l]), { paid: 2225, debt: 0, pp: 2225 });
  }
  // เงินที่ไม่ใช่ PP ยังตัด .401 ได้ตามเดิม
  const mixed = withPp(UCS_OP, [ppLine(2325, { PP: 2225, HC: 100 })]);
  assert.equal(settled(plan(mixed, [opDebt("11", "2225.00", { account_code: "1102050101.401" })])), 100);
  // เรียกคืน PP −200 พร้อมจ่าย INST 500 (สุทธิ 300) = ตัด 500 ; เรียกคืน PP ล้วน = ไม่ตัด ไม่ใช่ "ถูกเรียกคืน" ; สุทธิ 0 ก็ยังตัด INST
  assert.equal(settled(plan(withPp(UCS_OP, [ppLine(300, { PP: -200, INST: 500 })]), [opDebt("11", "900.00")])), 500);
  assert.equal(settled(plan(withPp(UCS_OP, [ppLine(0, { PP: -500, INST: 500 })]), [opDebt("11", "900.00")])), 500);
  const [back] = preview(withPp(UCS_OP, [ppLine(-200, { PP: -200 })]), [opDebt("11", "900.00")], [], "OP");
  assert.deepEqual([back.status, back.paid, back.pp], ["pp", 0, -200]);
  // หลายบรรทัดของ VN เดียว: บรรทัด PP ล้วนไม่ทำให้ยอดเพี้ยน
  const two = withPp(UCS_OP, [ppLine(150, { PP: 150 }, { id: "1" }), ppLine(700, { HC: 700 }, { id: "2" })]);
  const [r] = preview(two, [opDebt("11", "700.00")], [], "OP");
  assert.deepEqual([r.group, r.paid, r.pp, r.lines], ["match", 700, 150, 2]);
});

test("UC OP บรรทัดที่ตัดแล้ว: ตัดรวม PP ไปก่อน = ไม่แก้และไม่นับเป็น PP ที่กันไว้ ; ตัดหลังกติกานี้ = ยังแสดง PP ที่กัน ยอดกระทบไฟล์ได้", () => {
  const f = { PP: 150, INST: 800 };
  const lines = withPp(UCS_OP, [
    ppLine("950.00", f, { id: "1", vn: "660000000001", done: true, settled: "950.00" }),
    ppLine("950.00", f, { id: "2", vn: "660000000002", done: true, settled: "800.00" }),
    ppLine("150.00", { PP: 150 }, { id: "3", vn: "660000000003", done: true, settled: "150.00" }),
    ppLine("150.00", { PP: 150 }, { id: "4", vn: "660000000004" }),
  ]);
  const debts = ["1", "2", "3", "4"].map((n) => opDebt(n, "0", { vn: `66000000000${n}` }));
  const rows = preview(lines, debts, [], "OP");
  assert.deepEqual(rows.map((r) => [r.group, r.pp]), [["done", 0], ["done", 150], ["done", 0], ["pp", 150]]);
  assert.deepEqual(plan(lines, debts, () => true), []);
  assert.deepEqual(ppTotals(lines), { paid: 2200, debt: 1900, pp: 300 });
});

test("กัน PP เฉพาะไฟล์ UCS OP: OFC/BMT/UC IP ที่มี key ชื่อ PP ตัดเต็มยอด ; UC OP ที่ไม่มี PP เหมือนเดิม", () => {
  const l = ppLine("950.00", { PP: 150, INST: 800 });
  for (const file of [{ scheme: "OFC", patient_type: "OP" }, { scheme: "BMT", patient_type: "OP" }, { scheme: "BKK", patient_type: "OP" }, { scheme: "UCS", patient_type: "IP" }, { scheme: "LGO", patient_type: "OP" }]) {
    const same = [l];
    assert.equal(withPp(file, same), same);
  }
  const debts = [opDebt("11", "950.00")];
  assert.deepEqual([settled(plan([l], debts)), preview([l], debts, [], "OP")[0].group, "pp" in preview([l], debts, [], "OP")[0], ppTotals([l])], [950, "match", false, undefined]);
  for (const funds of [{ HC: 80 }, null, undefined]) {
    const old = opLine({ paid_total: 80, fund_amounts: funds }), [now] = withPp(UCS_OP, [old]);
    const ds = [opDebt("11", "30.00"), opDebt("12", "70.00")];
    assert.deepEqual(plan([now], ds, () => true), plan([old], ds, () => true));
    assert.deepEqual(preview([now], ds, [], "OP").map(({ pp, ...r }) => (assert.equal(pp, 0), r)), preview([old], ds, [], "OP"));
  }
  assert.equal(preview(withPp(UCS_OP, [opLine({ paid_total: 0 })]), [opDebt("11", "1.00")], [], "OP")[0].status, "zero");
});

/** สมุดรายวันของแถวที่ลง (บัญชีคู่ตาม ar_account, prior_year ตามกติกาของ SQL) */
const DIFF_UNDER = { "1102050101.216": "4301020105.258" };
const journal = (es) => journalLines(es.map((e) => ({
  account_code: e.account_code, account_name: null, kind: e.kind, source: e.source, prior_year: e.kind === "diff" && fiscalYearOf(e.ref_date) < fiscalYearOf(e.entry_date),
  revenue_code: null, diff_under_code: DIFF_UNDER[e.account_code] ?? null, diff_over_code: null, n: 1, amount: e.amount,
})));

test("UC OP PP ล้วน หนี้ .216: ไม่ติ๊ก = ไม่มีแถว ; ติ๊ก = diff อย่างเดียวทั้งยอดคงเหลือ Dr .258 (ปีงบก่อน 3102010102.201 ตามข้อ 9 วันที่ 3 ธ.ค. 2569) / Cr .216 ไม่มีเงินฝาก ; กดซ้ำไม่มีแถว", () => {
  const lines = withPp(UCS_OP, [ppLine("150.00", { PP: 150 })]);
  for (const [ref_date, dr] of [["2026-10-05", "4301020105.258"], ["2026-09-30", "3102010102.201"]]) {
    const debts = [opDebt("11", "200.25", { ref_date }), opDebt("12", "50.00", { ref_date })];
    const [r] = preview(lines, debts, [], "OP");
    assert.deepEqual([r.group, r.status, r.paid, r.pp, r.closable, r.close_default, r.close_amount], ["pp", "pp", 0, 150, true, false, -250.25]);
    assert.deepEqual([summarize([r]).plan.settle_n, lib.bulkClose([r]).all.keys, lib.bulkClose([r]).skip.pp], [0, [], 1]);
    // ไม่ติ๊ก = ไม่มีแถว
    assert.deepEqual(plan(lines, debts, (x) => shouldClose(x, new Set())), []);
    const es = plan(lines, debts, (x) => shouldClose(x, new Set([r.key])));
    assert.deepEqual(es.map((e) => [e.ref, e.kind, e.amount, e.entry_date, e.stm_row_id]), [["11", "diff", "-200.25", "2026-11-20", "1"], ["12", "diff", "-50.00", "2026-11-20", "1"]]);
    assert.match(es[0].note, /ไม่ใช่รับเงิน PP/);
    assert.equal(sum(es) / 100, r.close_amount);
    assert.deepEqual(debtPlans(lines, debts, "2026-11-20").map((p) => [p.settle, p.diff]), [[0, -200.25], [0, -50]]);
    assert.deepEqual(journal(es).map((l) => [l.kind, l.dr_code, l.cr_code, l.amount]), [["ส่วนต่าง", dr, PP_ACCOUNT, 250.25]]);
    assert.ok(journal(es).every((l) => l.dr_type !== "cash" && l.cr_type !== "cash"));
    // หลังลงแล้ว: แถว diff อ้างบรรทัด PP (done) แต่ไม่มี settle = ยังเป็นกลุ่ม pp ปิดซ้ำไม่ได้ และ PP ยังนับว่ากันไว้
    const after = lines.map((l) => ({ ...l, done: true, settled: null }));
    const [again] = preview(after, debts.map((d) => ({ ...d, balance: "0" })), [], "OP");
    assert.deepEqual([again.group, again.closable, again.pp], ["pp", false, 150]);
    assert.deepEqual(plan(after, debts.map((d) => ({ ...d, balance: "0" })), () => true), []);
  }
});

test("UC OP PP ล้วน: ปิดเฉพาะ .216 ที่คงเหลือบวก หนี้บัญชีอื่นของ VN ไม่ถูกปิดทั้งก่อนและหลัง ; มียอดอื่นด้วยใช้ checkbox เดิม", () => {
  const lines = withPp(UCS_OP, [ppLine("150.00", { PP: 150 })]);
  const other = opDebt("21", "2225.00", { account_code: "1102050101.401" });
  const [r] = preview(lines, [other, opDebt("11", "200.00")], [], "OP");
  assert.deepEqual([r.account_code, r.balance, r.closable, r.close_amount], [PP_ACCOUNT, 2425, true, -200]);
  assert.deepEqual(plan(lines, [other, opDebt("11", "200.00")], () => true).map((e) => [e.ref, e.kind, e.amount]), [["11", "diff", "-200.00"]]);
  // หลังปิด .216 แล้ว (done จากแถว diff) กดซ้ำต้องไม่ปิด .401
  const after = lines.map((l) => ({ ...l, done: true, settled: null }));
  assert.equal(preview(after, [other, opDebt("11", "0")], [], "OP")[0].closable, false);
  assert.deepEqual(plan(after, [other, opDebt("11", "0")], () => true), []);
  // ปิดไม่ได้: มีแต่บัญชีอื่น, คงเหลือ 0/ติดลบ, .216 ที่ไม่ได้ตั้งให้ตัดรายตัว, ยังไม่มีหนี้
  for (const debts of [[other], [opDebt("11", "0")], [opDebt("11", "-5.00")], [opDebt("11", "200.00", { settles_by_stm: false })], []]) {
    const [x] = preview(lines, debts, [], "OP");
    assert.deepEqual([x.group, x.closable, x.close_default, x.close_amount], ["pp", false, false, 0]);
    assert.deepEqual(plan(lines, debts, () => true), []);
  }
  assert.deepEqual(plan(lines, [opDebt("11", "200.00"), opDebt("12", "-5.00")], () => true), []); // mixed (R1): ปิดไม่ได้
  // PP + ยอดอื่น: ตัดยอดที่ไม่ใช่ PP แล้วปิดทุกหนี้ตามเดิม
  const mixed = withPp(UCS_OP, [ppLine("250.00", { PP: 150, HC: 100 })]);
  assert.deepEqual(plan(mixed, [opDebt("11", "200.00")], () => true).map((e) => [e.kind, e.amount, e.note]), [["settle", "-100.00", "รับชำระตาม STM"], ["diff", "-100.00", "ได้รับต่ำกว่าลูกหนี้"]]);
  // เอกสารที่ไม่กัน PP (OFC) ไม่เข้ากติกานี้
  assert.equal(preview([ppLine("150.00", { PP: 150 })], [opDebt("11", "150.00")], [], "OP")[0].group, "match");
});

test("ผลของคำขอตัดหนี้ที่ไม่สำเร็จ: ไม่มีคำตอบ 5xx หรืออ่านคำตอบไม่ได้ = ไม่ทราบผล ให้ตรวจประวัติก่อนลองใหม่ ; 4xx ใช้เหตุของ server", () => {
  for (const [status, error] of [[undefined], [500], [502], [504, "x"], [503, "ยังไม่ได้รัน migration"], [200]]) {
    const r = postFailure(status, error);
    assert.equal(r.unknown, true, String(status));
    assert.match(r.error, /^ยังไม่ทราบว่าตัดลูกหนี้สำเร็จหรือไม่.*ประวัติการตัด.*ก่อนลองใหม่/);
    assert.doesNotMatch(r.error, /ไม่ได้บันทึก|ไม่สำเร็จ/);
    if (error) assert.ok(r.error.includes(error));
  }
  assert.deepEqual(postFailure(409, "เหตุของ server"), { unknown: false, error: "เหตุของ server" });
  assert.deepEqual(postFailure(400, undefined), { unknown: false, error: "ตัดลูกหนี้ไม่สำเร็จ (HTTP 400)" });
});

test("การยืนยันหายเมื่อลายนิ้วมือหรือ load เปลี่ยน แม้ลายนิ้วมือกลับมาเป็นค่าเดิม (A → B → A)", () => {
  const at = (fingerprint, load = "1") => ({ load, fingerprint });
  const start = { ...at("A"), changed: false, confirm: "A|ใบเสร็จ" };
  assert.equal(seePreview(start, at("A")), start);
  const b = seePreview(start, at("B"));
  assert.deepEqual(b, { ...at("B"), changed: true, confirm: null });
  assert.deepEqual(seePreview(b, at("A")), { ...at("A"), changed: true, confirm: null });
  assert.deepEqual(seePreview(start, at("A", "2")), { ...at("A", "2"), changed: false, confirm: null });
});

// ---------- ไม่มีค่าเริ่มต้นปิดส่วนต่าง (ผู้ใช้เลือกข้อ ก. 2 ธ.ค. 2569) และตัวเลือกติ๊กทุกราย (22 ธ.ค. 2569) ----------
/** เอกสารสุ่ม: OP / IP ทั้งบรรทัด / UC IP ทีละใบเสร็จ (รับเกิน ต่ำกว่า ตรง ตัดแล้ว mixed empty gone พัก PP หนี้ย่อย) */
function randomDoc(rnd, kind) {
  const pick = (...xs) => xs[Math.floor(rnd() * xs.length)];
  const pt = kind === "OP" ? "OP" : "IP";
  const lines = [], debts = [];
  for (let i = 1; i <= 8; i++) {
    const id = pt === "OP" ? `66000000001${i}` : `A${i}`, at = pt === "OP" ? { vn: id, an: null } : { an: id };
    const settled = rnd() < 0.25;
    const mk = (ref, o = {}) => {
      const balance = pick("0", "300.00", "500.00", "800.00", "1000.00", "1500.00", "-200.00");
      return (pt === "OP" ? opDebt : debt)(ref, balance, { ...at, owed: pick(balance, balance, "0", "500.00"), manual: pick("0", "0", "0", "-100.00"), settled, touched: settled, ...o });
    };
    if (kind === "cut") lines.push(ucLine({ IP: Number(pick(0, 500, 1000, 1500)), AE: Number(pick(0, 0, 300)) }, {}, { id: String(i), ...at, done_keys: rnd() < 0.2 ? ["IP"] : [] }));
    else {
      const paid = pick("0.00", "500.00", "1000.00", "1200.00");
      lines.push((pt === "OP" ? opLine : line)({ id: String(i), ...at, paid_total: paid, done: rnd() < 0.2, ...(pt === "OP" && rnd() < 0.2 && { pp: pick(paid, "100.00") }) }));
    }
    debts.push(mk(pt === "OP" ? `${i}` : id));
    if (rnd() < 0.5) debts.push(mk(`${pt === "OP" ? i : id}:CR`, { account_code: pt === "OP" ? "1102050101.216" : "1102050101.217" }));
    if (pt === "OP" && rnd() < 0.3) debts.push(mk(`${i + 20}`));
  }
  return { pt, lines, debts, cut: kind === "cut" ? cutFor(["IP", "AE"]) : undefined };
}
const seeded = (seed) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const docRows = (d) => previewRows(d.lines, d.debts, [], d.pt, d.cut);
const docPlan = (d, close) => planSettle(d.lines, d.debts, { entryDate: "2026-11-20", close, cut: d.cut });
/** แถว diff แยกได้รับสูงกว่า/ต่ำกว่า (n = จำนวนแถว) แบบเดียวกับ close_parts */
const diffParts = (es) => {
  const d = es.filter((e) => e.kind === "diff").map((e) => Math.round(Number(e.amount) * 100));
  const s = (xs) => ({ n: xs.length, amount: xs.reduce((a, b) => a + b, 0) / 100 });
  return { over: s(d.filter((n) => n > 0)), under: s(d.filter((n) => n < 0)) };
};
const KINDS3 = ["OP", "IP", "cut"];

test("ข้อ ก.: ไม่มีรายใดติ๊กปิดส่วนต่างเป็นค่าเริ่มต้น ทุกเอกสาร ทุกแบบของแถว ; แท็บเก่าที่ส่งแค่ keep หรือไม่ส่ง close ปิดอะไรไม่ได้", () => {
  const rnd = seeded(20261202);
  const seen = new Set();
  for (let n = 0; n < 400; n++)
    for (const kind of KINDS3) {
      const d = randomDoc(rnd, kind), rows = docRows(d);
      for (const r of rows) {
        assert.equal(r.close_default, false, `${kind} ${r.group} ${r.status}`);
        seen.add(`${kind}:${r.group}:${r.status}${r.close_warn ? `:${r.close_warn}` : ""}`);
      }
      const none = docPlan(d, (r) => shouldClose(r, new Set()));
      assert.deepEqual(none.filter((e) => e.kind === "diff"), [], kind);
      // แท็บเก่าส่ง keep (ค่าเริ่มต้นที่ไม่เอาออก) : server ไม่มีค่าเริ่มต้นแล้ว จึงไม่ปิด
      assert.deepEqual(docPlan(d, (r) => shouldClose(r, new Set(), new Set())), none);
      const s = summarize(rows);
      assert.ok(!("closing" in s) && !("close_n" in s.plan));
    }
  // ครอบคลุมแถวที่เคยติ๊กเป็นค่าเริ่มต้น (รับเกิน ตัดแล้ว) และแบบอื่น
  for (const k of ["OP:diff:over", "IP:diff:over", "cut:diff:over", "OP:done:over", "IP:done:over", "OP:diff:mixed:mixed", "IP:diff:under", "OP:pp:pp"])
    assert.ok([...seen].some((s) => s.startsWith(k)), k);
});

test("ตัวเลือกติ๊กทุกราย (OP, IP, UC IP ทีละใบเสร็จ): ทั้งเอกสาร เฉพาะแถวที่ปิดได้ ไม่มีคำเตือน และไม่ใช่เงิน PP ; over = รับเกินเท่านั้น, all = รวมรับต่ำกว่า ; ยอดตรงกับ planSettle", () => {
  const rnd = seeded(7);
  const out = { over: new Set(), all: new Set(), none: new Set() };
  const skipped = { recall: 0, warn: 0, locked: 0, waiting: 0, lens: 0, held: 0, pp: 0 };
  let both = 0;
  for (let n = 0; n < 400; n++)
    for (const kind of KINDS3) {
      const d = randomDoc(rnd, kind), rows = docRows(d), bulk = lib.bulkClose(rows);
      const settles = docPlan(d, () => false);
      for (const mode of ["over", "all"]) {
        const keys = new Set(bulk[mode].keys);
        assert.equal(keys.size, bulk[mode].keys.length);
        for (const r of rows) {
          const want = r.closable && !r.close_warn && !r.recalled && r.group !== "pp" && (mode === "all" ? r.remaining !== 0 : r.remaining < 0);
          assert.equal(keys.has(r.key), want, `${mode} ${r.group} ${r.status} ${r.close_warn}`);
          assert.equal(lib.inBulk(r, mode), want);
          const at = `${kind}:${r.group}:${r.status}${r.close_warn ? `:${r.close_warn}` : ""}`;
          if (want) out[mode].add(at);
          else if (mode === "all") out.none.add(at);
        }
        // POST ที่สร้างจากตัวเลือก: ลง diff เฉพาะรายเหล่านั้น settle ไม่เปลี่ยน ; ยอดที่แสดงตรงกับแถวที่ลง
        const sel = lib.closeSelection(bulk[mode], []);
        assert.deepEqual(new Set(sel.keys), keys);
        const es = docPlan(d, (r) => shouldClose(r, new Set(sel.keys)));
        assert.deepEqual(sel.parts, diffParts(es));
        assert.deepEqual(bulk[mode].parts, sel.parts);
        assert.deepEqual(es.filter((e) => e.kind === "settle"), settles);
        assert.deepEqual(new Set(es.filter((e) => e.kind === "diff").map((e) => (d.pt === "OP" ? `OP:${e.vn}` : `IP:${e.an}`))), keys);
        if (mode === "over") assert.deepEqual(bulk.over.parts.under, { n: 0, amount: 0 });
        else if (bulk.all.parts.over.n && bulk.all.parts.under.n) both++;
      }
      assert.ok(bulk.over.keys.every((k) => bulk.all.keys.includes(k)));
      // ทุกรายที่ปิดได้อยู่ในตัวเลือก หรือนับเป็น "ถูกเรียกคืน" / "ต้องตรวจ" / "มีแต่เงิน PP"
      assert.equal(rows.filter((r) => r.closable).length, bulk.all.keys.length + bulk.skip.recall + bulk.skip.warn + bulk.skip.pp);
      const s = summarize(rows);
      assert.deepEqual([bulk.skip.locked, bulk.skip.held], [s.locked.n, s.groups.held.n]);
      for (const k of Object.keys(skipped)) skipped[k] += bulk.skip[k];
    }
  assert.ok(both > 50, String(both)); // มีทั้งแถวบวกและลบในเอกสารเดียว
  assert.deepEqual([...out.over].sort(), ["IP:diff:over", "OP:diff:over", "cut:diff:over"]);
  // รับต่ำกว่า และตัดแล้วที่ยังค้าง (partial) ทั้งสามแบบ
  for (const kind of KINDS3) for (const k of ["diff:under", "done:partial"]) assert.ok(out.all.has(`${kind}:${k}`), `${kind}:${k}`);
  assert.ok([...out.all].every((s) => /^(OP|IP|cut):(diff:(over|under)|done:partial)$/.test(s)), [...out.all].join());
  for (const k of ["OP:diff:recall", "OP:pp:pp", "OP:held:", "IP:held:", "cut:held:", ":mixed", ":gone", ":empty", ":left", "match:match"]) assert.ok([...out.none].some((s) => s.includes(k)), `none ${k}`);
  for (const k of ["recall", "warn", "locked", "held", "pp"]) assert.ok(skipped[k] > 0, k);
});

test("จำนวนรายที่ไม่ติ๊กให้: รอตัดใบเสร็จอื่น และหนี้เลนส์ที่รออุทธรณ์ แยกจากปิดไม่ได้", () => {
  const skip = (rows) => Object.fromEntries(Object.entries(lib.bulkClose(rows).skip).filter(([, n]) => n));
  // ใบ IP ยังรอใบ AE
  const wait = cutPreview([ucLine({ IP: 5000, AE: 300 })], [debt("A1", "9000.00")], ["IP"]);
  assert.deepEqual([wait[0].closable, lib.bulkClose(wait).all.keys, skip(wait)], [false, [], { waiting: 1 }]);
  // หนี้หลักครบ เหลือเลนส์
  const lens = cutPreview([ucLine({ IP: 5000 })], [debt("A1", "5000.00"), sub(LENS, "2800.00")], ["IP"]);
  assert.deepEqual([lens[0].closable, skip(lens)], [false, { lens: 1 }]);
  // หนี้หลักขาดด้วย: ปิดเฉพาะหนี้หลัก เลนส์ค้างไว้
  const lines = [ucLine({ IP: 4000 })], debts = [debt("A1", "5000.00"), sub(LENS, "2800.00")];
  const all = lib.bulkClose(cutPreview(lines, debts, ["IP"])).all;
  assert.deepEqual(all, { keys: ["IP:A1"], parts: { over: { n: 0, amount: 0 }, under: { n: 1, amount: -1000 } } });
  assert.deepEqual(brief(cutSettle(lines, debts, ["IP"], (r) => shouldClose(r, new Set(all.keys)))).filter(([, k]) => k === "diff"), [["A1", "diff", "-1000.00", null]]);
});

test("รายที่ถูกเรียกคืนในเอกสารนี้ไม่อยู่ในตัวเลือกติ๊กทุกราย (ผู้ใช้เลือก 23 ธ.ค. 2569) ทั้งยังไม่ตัด ตัดแล้ว และปนกับเงินรับ ; ติ๊กเองปิดได้ ; เรียกคืน PP อย่างเดียวไม่นับ", () => {
  const owe = { settled: true, touched: true, owed: "1000.00" };
  for (const [pt, l, debts] of [["OP", opLine, (b) => [opDebt("11", b, owe)]], ["IP", line, (b) => [debt("A1", b, owe)]]]) {
    const two = (a, b, o) => [l({ paid_total: a, ...o }), l({ id: "2", paid_total: b, ...o })];
    for (const [name, lines, balance, status] of [
      ["ยังไม่ตัด", [l({ paid_total: "-100.00" })], "400.00", "recall"],
      ["ตัดแล้ว", [l({ paid_total: "-100.00", done: true })], "500.00", "partial"],
      ["ปนกัน รวมเป็นบวก", two("300.00", "-100.00"), "400.00", "under"],
      ["ปนกัน รับเกิน", two("600.00", "-100.00"), "400.00", "over"],
      ["ปนกัน ตัดแล้ว", two("300.00", "-100.00", { done: true }), "200.00", "partial"],
      ["กองทุนหนึ่งติดลบ ยอดรวมเป็นบวก", [l({ paid_total: "200.00", fund_amounts: { HC: 300, INST: -100 } })], "400.00", "under"],
    ]) {
      const rows = preview(lines, debts(balance), [], pt), bulk = lib.bulkClose(rows);
      assert.deepEqual([rows[0].status, rows[0].closable, rows[0].recalled], [status, true, true], `${pt} ${name}`);
      assert.deepEqual([bulk.over.keys, bulk.all.keys, bulk.skip.recall], [[], [], 1], `${pt} ${name}`);
      const sel = lib.closeSelection(bulk.all, [{ on: true, row: rows[0] }]);
      const diffs = plan(lines, debts(balance), (r) => shouldClose(r, new Set(sel.keys)));
      assert.deepEqual(diffParts(diffs), sel.parts);
      assert.equal(diffs.filter((e) => e.kind === "diff").length, 1);
    }
  }
  const pp = preview(withPp(UCS_OP, [opLine({ paid_total: "300.00", fund_amounts: { PP: -200, INST: 500 } })]), [opDebt("11", "800.00")], [], "OP");
  assert.deepEqual([pp[0].recalled, lib.bulkClose(pp).all.keys.length], [undefined, 1]);
});

test("ตัวเลือกติ๊กทุกราย + ติ๊กเอง: ติ๊กเองชนะ รายที่เอาออกไม่ปิด ; เปลี่ยนตัวเลือกล้างเฉพาะที่ตัวเลือกนั้นติ๊ก ; แถวมีคำเตือนต้องติ๊กเอง ; ยอดตรงกับแถวที่ลง", () => {
  const rnd = seeded(11);
  const checked = { over: 0, all: 0 };
  for (let n = 0; n < 600; n++)
    for (const mode of ["over", "all"]) {
      const d = randomDoc(rnd, KINDS3[n % 3]), rows = docRows(d), bulk = lib.bulkClose(rows)[mode];
      const can = rows.filter((r) => r.closable), mine = can.filter((r) => lib.inBulk(r, mode));
      const warned = can.find((r) => !lib.inBulk(r, "all"));
      if (mine.length < 2 || !warned) continue;
      checked[mode]++;
      const [drop] = mine, extra = mine.at(-1);
      const picks = [{ on: false, row: drop }, { on: true, row: warned }, { on: true, row: extra }];
      const post = (sel) => docPlan(d, (r) => shouldClose(r, new Set(sel.keys)));
      const on = lib.closeSelection(bulk, picks);
      assert.deepEqual(new Set(on.keys), new Set([...bulk.keys.filter((k) => k !== drop.key), warned.key]));
      assert.ok(post(on).every((e) => e.kind !== "diff" || `${d.pt}:${d.pt === "OP" ? e.vn : e.an}` !== drop.key));
      assert.deepEqual(on.parts, diffParts(post(on)));
      const off = lib.closeSelection(null, picks); // กลับไปติ๊กเองทีละราย: ที่ติ๊กเองยังอยู่
      assert.deepEqual(new Set(off.keys), new Set([warned.key, extra.key]));
      assert.deepEqual(off.parts, diffParts(post(off)));
    }
  assert.ok(checked.over > 10 && checked.all > 10, JSON.stringify(checked));
  assert.deepEqual(lib.closeSelection(null, []), { keys: [], parts: { over: { n: 0, amount: 0 }, under: { n: 0, amount: 0 } } });
});

test("STM แบบ csmbs (OFC/BKK/BMT) ตัดได้เฉพาะบัญชีของสิทธิตัวเอง ; ไฟล์ UC ไม่ตัดบัญชีของสิทธิเหล่านี้และ อปท. ; ยังต้องเป็น settles_by_stm", () => {
  const bkk = opDebt("1", "500.00", { account_code: "1102050102.803" });
  const ofc = opDebt("2", "500.00", { account_code: "1102050101.401" });
  const uc = opDebt("3", "500.00", { account_code: "1102050101.216" });
  const off = opDebt("4", "500.00", { account_code: "1102050102.111", settles_by_stm: false });
  const cut = (scheme) => lib.stmDebts(scheme, [bkk, ofc, uc, off]).filter((d) => d.settles_by_stm).map((d) => d.ref);
  assert.deepEqual([cut("BKK"), cut("OFC"), cut("BMT"), cut("UCS")], [["1"], ["2"], [], ["3"]]);
  // ไฟล์ กทม. ของ VN ที่มีหนี้ OFC: เงินลง .803 เท่านั้น
  const es = plan([opLine({ paid_total: "500.00" })], lib.stmDebts("BKK", [bkk, ofc]));
  assert.deepEqual(es.map((e) => [e.ref, e.account_code, e.amount]), [["1", "1102050102.803", "-500.00"]]);
  const [r] = preview([opLine()], lib.stmDebts("BMT", [ofc]), [], "OP");
  assert.equal(r.status, "not_stm");
  assert.equal(lib.stmCuts("BKK", { account_code: "1102050102.804", settles_by_stm: true }), true);
  assert.equal(lib.stmCuts("UCS", { account_code: "1102050102.801", settles_by_stm: true }), false);
});

test("ปิดส่วนต่างต้องมีบัญชีส่วนต่างของฝั่งที่ลง (closeBlock): ไม่มี = ปิดไม่ได้ บอกเหตุ ไม่ลง diff แม้ติ๊ก แต่รับเงินได้ ; ไม่ส่งค่า (ข้อมูลเก่า) = ไม่ตรวจ", () => {
  const bmt = (o) => opDebt("1", "1000.00", { account_code: "1102050102.110", diff_under_code: null, diff_over_code: null, ...o });
  const [under] = preview([opLine()], [bmt()], [], "OP");
  assert.deepEqual([under.status, under.closable], ["under", false]);
  assert.match(under.close_block, /ได้รับต่ำกว่า ของ 1102050102\.110/);
  assert.equal(closeWarnText(under), under.close_block);
  assert.deepEqual(plan([opLine()], [bmt()], () => true).map((e) => e.kind), ["settle"]);
  // ได้รับสูงกว่าใช้ diff_over_code
  const [over] = preview([opLine({ paid_total: "1200.00" })], [bmt({ diff_under_code: "4301020104.807" })], [], "OP");
  assert.match(over.close_block, /ได้รับสูงกว่า/);
  const [ok] = preview([opLine({ paid_total: "1200.00" })], [bmt({ diff_over_code: "4301020104.808" })], [], "OP");
  assert.deepEqual([ok.closable, ok.close_block], [true, undefined]);
  assert.equal(summarize([under], "OP").locked.n, 1);
  assert.equal(preview([opLine()], [opDebt("1", "1000.00")], [], "OP")[0].closable, true);
});

test("สิทธิที่ไม่รู้จัก (ไม่อยู่ใน STM_ACCOUNTS หรือ accounts ว่าง): ไม่ตัดหนี้ใด สถานะ no_scheme", () => {
  const d = opDebt("1", "500.00", { account_code: "1102050101.401" });
  const debts = lib.stmDebts("XYZ", [d]);
  assert.equal(debts[0].settles_by_stm, false);
  const [r] = preview([opLine({ paid_total: "500.00" })], debts, [], "OP");
  assert.deepEqual([r.group, r.status, lib.STATUS_LABEL[r.status]], ["none", "no_scheme", "ยังไม่กำหนดบัญชีของสิทธินี้"]);
  assert.deepEqual(plan([opLine({ paid_total: "500.00" })], debts, () => true), []);
});

test("STM รถไฟ (SRT): ตัดเฉพาะหนี้ .108/.109 ที่แถว set เป็น hipdata SRT แม้บัญชีไม่ได้เปิด settles_by_stm ; หนี้ OFC ใน .109 ไม่แตะ ; ไฟล์อื่นไม่ตัด .108/.109 ; ปิดส่วนต่างถูก closeBlock", () => {
  const agency = { account_code: "1102050102.109", settles_by_stm: false, diff_under_code: null, diff_over_code: null };
  const srt = debt("A1", "1000.00", { ...agency, hipdata_code: "SRT", pttype: "T1" });
  const ofc13 = debt("A1:X", "800.00", { ...agency, hipdata_code: "OFC", pttype: "13" });
  const cut = (scheme) => lib.stmDebts(scheme, [srt, ofc13]).filter((d) => d.settles_by_stm).map((d) => d.ref);
  assert.deepEqual([cut("SRT"), cut("OFC"), cut("BKK"), cut("BMT"), cut("UCS")], [["A1"], [], [], [], []]);
  const debts = lib.stmDebts("SRT", [srt, ofc13]);
  const es = plan([line({ paid_total: "900.00" })], debts, () => true);
  assert.deepEqual(es.map((e) => [e.ref, e.kind, e.account_code, e.amount]), [["A1", "settle", "1102050102.109", "-900.00"]]);
  const [r] = preview([line({ paid_total: "900.00" })], debts);
  assert.deepEqual([r.status, r.closable], ["under", false]);
  assert.match(r.close_block, /ได้รับต่ำกว่า ของ 1102050102\.109/);
  // หนี้ SRT ที่ไม่รู้ hipdata (เช่น REP ที่ STM ไม่จ่าย) ไม่ตัด
  assert.equal(lib.stmCuts("SRT", { account_code: "1102050102.108", settles_by_stm: true }), false);
  assert.equal(lib.stmOnlyText("SRT"), "หนี้สิทธิรถไฟตัดด้วย STM ที่หน้าตัดลูกหนี้");
  assert.equal(lib.stmOnlyText("OFC"), null);
});

test("REP อปท. ที่มี PP: ค่ารักษา 280 + PP 100 หนี้ 430 ตัดตามค่ารักษา 280 คงเหลือ 150 และพร้อมตัดเมื่อยอดโอน = ผลรวมค่ารักษา", () => {
  // paid_total ของ REP = net_nhso อย่างเดียว (REP_PAY) ; PP 100 ไม่เข้ายอดจ่ายและไม่เข้ายอดเทียบเงินโอน
  const l = opLine({ id: "840063480", paid_total: "280.00" });
  const ds = repDebts("LGO", [opDebt("D1", "430.00", { account_code: "1102050102.801", settles_by_stm: false })]);
  const [r] = preview([l], ds, [], "OP");
  assert.deepEqual([r.paid, r.balance, r.remaining], [280, 430, 150]);
  assert.deepEqual(plan([l], ds).map((e) => [e.kind, e.amount]), [["settle", "-280.00"]]);
  const agg = { n: 1, pending_n: 0, other_n: 0, total: "280.00", receipt_no: "1/1", receipt_date: "2026-11-27", receipts: 1, cancelled_n: 0, moved: false };
  assert.equal(repGate("280.00", agg).status, "ready");
  assert.equal(repGate("380.00", agg).status, "mismatch"); // รวม PP แล้วยอดไม่ตรงเงินโอน (พฤติกรรมเดิมที่แก้)
});
