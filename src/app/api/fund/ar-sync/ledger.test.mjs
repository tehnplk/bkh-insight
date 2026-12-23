// รัน: node --test src/app/api/fund/ar-sync/ledger.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { classifyVisits, ruleSide } from "../../admin/ar-funds/rules.ts";
import { MISSING_RULE, movedText, caseError, failedRunRule, mayHaveSaved, recomputeError, recomputeView, ADJUST_ADVICE, HELD_ADVICE, HOLD_LABEL, SETTLED_SYNC, IPD_LOCK_FROM, IP_CR_SPLIT, MAX_HELD, backfillStart, caseOutcome, heldLog, mergeHeld, LEDGER_START, ipdDue, allocateCr, capDiff, chunkRange, crRef, isSubRef, lensRef, subRefs, dailyWindows, monthRange, parseCase, planCancels, planIpd, planOpd, planRecompute, resolve, toCents } from "./ledger.ts";

// journal.ts และ settle.ts import ไฟล์อื่นแบบไม่มีนามสกุล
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
const { isCutDebt } = await import("../ar-settle/settle.ts");

const rights = [
  { code: "UCS", name: "UC", main_hcode: "11252", books_ar: true },
  { code: "PP", name: "P&P", main_hcode: null, books_ar: true },
  { code: "SSS", name: "SSS", main_hcode: "10676", books_ar: true },
  { code: "FREE", name: "สวัสดิการ", main_hcode: null, books_ar: false },
];
const rule = (right_code, patient_type, loc, account_code, cap = null, debt_pct = null) => ({ right_code, patient_type, loc, account_code, cap, debt_pct });
const rules = {
  rights,
  pttypes: new Map([["89", "UCS"], ["74", "UCS"], ["53", "PP"], ["S1", "SSS"], ["26", "FREE"]]),
  rules: [
    rule("UCS", "OP", "main", "1102050101.201"),
    rule("UCS", "OP", "province_moph", "1102050101.203", "700.00"),
    rule("UCS", "OP", "province_other", "1102050102.201", "700.00"),
    rule("UCS", "OP", "outside", "1102050101.216"),
    rule("UCS", "OP", "unknown", "1102050101.216"),
    rule("UCS", "IP", "any", "1102050101.202"),
    rule("PP", "OP", "any", "1102050101.209"),
    rule("SSS", "OP", "main", "1102050101.301", null, "45.00"),
    rule("SSS", "OP", "any", "1102050101.309"),
    rule("SSS", "IP", "main", "1102050101.302", null, "55.00"),
    rule("SSS", "IP", "any", "1102050101.308"),
  ],
  cup: new Set(["07526"]),
};
const cov = (o) => ({ patient_type: "OP", pttype: "89", hipdata_code: "UCS", hospmain: null, hospmain_chwpart: null, hospmain_type: null, ...o });
const acc = (o) => resolve(cov(o), rules).account_code;

test("resolve: pttype -> right -> rule by location, then any ; unmapped/no rule = null", () => {
  assert.equal(acc({ hospmain: "11252", hospmain_chwpart: "65", hospmain_type: "7" }), "1102050101.201");
  assert.equal(acc({ hospmain: "07526", hospmain_chwpart: "64" }), "1102050101.201"); // CUP = main
  assert.equal(acc({ hospmain: "10676", hospmain_chwpart: "65", hospmain_type: 5 }), "1102050101.203");
  assert.equal(acc({ hospmain: "11253", hospmain_chwpart: "65", hospmain_type: "7" }), "1102050101.203");
  for (const t of ["11", "12", "15", null]) assert.equal(acc({ hospmain: "41429", hospmain_chwpart: "65", hospmain_type: t }), "1102050102.201");
  assert.equal(acc({ hospmain: "10676", hospmain_chwpart: "64", hospmain_type: "5" }), "1102050101.216");
  assert.equal(acc({ hospmain: "10676" }), "1102050101.216"); // ไม่พบใน hospcode
  assert.equal(acc({}), "1102050101.216"); // ไม่มี hospmain
  assert.equal(acc({ pttype: "74", hospmain: "11252" }), "1102050101.201"); // WEL = UC
  assert.equal(acc({ pttype: "53", hospmain: "10676", hospmain_chwpart: "65", hospmain_type: "5" }), "1102050101.209"); // P&P ทุกที่
  assert.equal(acc({ patient_type: "IP", hospmain: "10676", hospmain_chwpart: "64" }), "1102050101.202");
  assert.equal(acc({ pttype: "S1", hospmain: "10676" }), "1102050101.301");
  assert.equal(acc({ pttype: "S1", hospmain: "11252", hospmain_chwpart: "65", hospmain_type: "7" }), "1102050101.309");
  assert.equal(acc({ pttype: "S1", patient_type: "IP", hospmain: "10676" }), "1102050101.302");
  assert.equal(acc({ pttype: "S1", patient_type: "IP" }), "1102050101.308");
  assert.equal(acc({ pttype: "00" }), null);
  assert.equal(acc({ pttype: null }), null);
  assert.equal(acc({ pttype: "53", patient_type: "IP" }), null); // กลุ่มสิทธิมี แต่ไม่มีกติกา IP
  assert.deepEqual(resolve(cov({ pttype: "26" }), rules), { account_code: null, rule: null, books: false });
});

test("capDiff: cap 700, SSS 45%/55%, none", () => {
  const [main, moph] = rules.rules;
  const op = rules.rules[7], ip = rules.rules[9];
  assert.equal(capDiff(90000, moph), -20000);
  assert.equal(capDiff(50000, moph), 0);
  assert.equal(capDiff(10001, op), -5501); // ลูกหนี้ 45.0045 -> 45.00
  assert.equal(capDiff(10000, ip), -4500);
  assert.equal(capDiff(10000, main), 0);
  assert.equal(capDiff(10000, null), 0);
});

const debt = (id, amount, o = {}) => ({
  debt_id: id, vn: `6810010000${id}`, debt_date: "2025-10-02", vstdate: "2025-10-02", pttype: "S1", hipdata_code: "SSS", amount, hospmain: "", hospmain_chwpart: null, hospmain_type: null, ...o,
});
const state = (ref, balance, o = {}) => ({
  source: "rcpt_debt", ref, vn: `vn${ref}`, an: null, ref_date: "2025-10-02", patient_type: "OP", pttype: "S1", hipdata_code: "SSS",
  hospmain: null, hospmain_chwpart: null, hospmain_type: null, account_code: "1102050101.309", balance, diff: 0, cancelled: false, settled: false, total: balance + (o.diff ?? 0), ...o,
});

test("planOpd: set on debt_date, adjust by difference on sync date, idempotent, skips zero/cancelled/duplicates", () => {
  const states = new Map([["2", state("2", 10000)], ["3", state("3", 5000)], ["4", state("4", 7000, { cancelled: true })]]);
  const out = planOpd(
    [debt(1, 123.456), debt(1, 123.456), debt(2, 120), debt(3, 50), debt(4, 99), debt(5, 0)],
    states, rules, "2025-11-09",
  );
  assert.deepEqual(out.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), [
    ["set", "1", "123.46", "2025-10-02"],
    ["adjust", "2", "20.00", "2025-11-09"],
  ]);
  assert.equal(out[0].account_code, "1102050101.309"); // S1 ไม่มีหน่วยบริการประจำ = ไม่ใช่ main
  assert.equal(out[0].hospmain, null); // '' -> null
  assert.equal(out[1].account_code, "1102050101.309"); // คัดลอกจากแถว set
});

test("planOpd set: dated by service date, falls back to debt_date, entry_date clamped to LEDGER_START", () => {
  const set = (o) => planOpd([debt(1, 10, o)], new Map(), rules, "2026-11-09")[0];
  const later = set({ vstdate: "2026-10-20", debt_date: "2026-11-02 08:00:00" });
  assert.deepEqual([later.ref_date, later.entry_date], ["2026-10-20", "2026-10-20"]);
  const noOvst = set({ vstdate: null, debt_date: "2026-11-02 08:00:00" });
  assert.deepEqual([noOvst.ref_date, noOvst.entry_date], ["2026-11-02", "2026-11-02"]);
  // หนี้ตั้งในช่วงสมุด แต่รับบริการก่อนวันเริ่มสมุด: ref_date คงวันจริง entry_date = LEDGER_START
  const early = set({ vstdate: "2025-09-28", debt_date: "2025-10-03" });
  assert.deepEqual([early.ref_date, early.entry_date], ["2025-09-28", LEDGER_START]);
});

test("planCancels: minus the ledger balance on cancel date, skip never-set, dedupe", () => {
  const states = new Map([["2", state("2", 12000)], ["4", state("4", 7000, { cancelled: true })]]);
  const { entries, skipped } = planCancels(
    [
      { debt_id: 2, cancel_datetime: "2025-10-05 10:00:00" },
      { debt_id: 2, cancel_datetime: "2025-10-06 10:00:00" },
      { debt_id: 4, cancel_datetime: "2025-10-06 10:00:00" },
      { debt_id: 9, cancel_datetime: "2025-10-06 10:00:00" },
    ],
    states,
  );
  assert.deepEqual(entries.map((e) => [e.kind, e.ref, e.amount, e.entry_date, e.ref_date]), [["cancel", "2", "-120.00", "2025-10-05", "2025-10-02"]]);
  assert.equal(skipped, 1);
});

const ipd = (an, uc_money, o = {}) => ({ an, dchdate: "2025-10-03", pttype: "89", hipdata_code: "UCS", uc_money, hospmain: "11252", hospmain_chwpart: "65", hospmain_type: 7, ...o });
const ist = (an, balance, ref_date = "2025-10-03") => ({ ...state(an, balance), source: "ipt", ref: an, vn: null, an, ref_date, patient_type: "IP", pttype: "89", account_code: "1102050101.202" });

test("planIpd: set on dchdate, adjust/reverse on sync date, re-lock, reverse only inside the window", () => {
  const w = { from: "2025-10-01", to: "2025-10-31" };
  const states = new Map([
    ["A2", ist("A2", 10000)], // ยอดเปลี่ยน
    ["A3", ist("A3", 0)], // เคยกลับรายการ แล้วตั้งหนี้อีกครั้ง
    ["A4", ist("A4", 5000)], // ไม่เข้าเงื่อนไขตั้งหนี้แล้ว (his ไม่คืนแถว)
    ["A5", ist("A5", 5000, "2025-12-01")], // นอก window: ไม่แตะ
    ["A6", ist("A6", 0)], // กลับรายการแล้ว: ไม่ซ้ำ
  ]);
  const rows = [ipd("A1", "1000.50"), ipd("A2", 150), ipd("A3", 80), ipd("A7", 0)];
  const back = planIpd(rows, states, rules, w, "2026-11-09");
  assert.deepEqual(back.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), [
    ["set", "A1", "1000.50", "2025-10-03"],
    ["adjust", "A2", "50.00", "2026-11-09"],
    ["adjust", "A3", "80.00", "2026-11-09"],
    ["reverse", "A4", "-50.00", "2026-11-09"],
  ]);
  assert.equal(back[0].account_code, "1102050101.202");
  assert.equal(back[0].ref_date, "2025-10-03");
});

test("date windows: ≤31-day chunks, daily windows clamp to ledger start, month range", () => {
  assert.deepEqual(chunkRange("2026-07-13", "2026-11-09").map((c) => c.from), ["2026-07-13", "2026-08-13", "2026-09-13", "2026-10-14"]);
  assert.equal(chunkRange("2026-07-13", "2026-11-09").at(-1).to, "2026-11-09");
  assert.deepEqual(chunkRange("2026-01-02", "2026-01-01"), []);
  assert.deepEqual(dailyWindows("2026-11-09", "2026-11-01"), {
    opd: { from: "2026-10-27", to: "2026-11-09" },
    cancel: { from: "2026-10-31", to: "2026-11-09" },
    ipd: { from: "2026-07-13", to: "2026-11-09" },
    rep: { from: "2026-09-26", before: "2026-10-27" },
  });
  assert.deepEqual(dailyWindows("2025-10-05", null).rep, { from: "2025-10-01", before: "2025-10-01" }); // ว่าง lateRepVns ไม่อ่าน
  assert.deepEqual(dailyWindows("2025-10-05", null).ipd, { from: "2025-10-01", to: "2025-10-05" });
  assert.deepEqual(monthRange("2026-02", "2026-11-09"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(monthRange("2026-11", "2026-11-09"), { from: "2026-11-01", to: "2026-11-09" });
  assert.deepEqual(monthRange("2025-12", "2026-11-09"), { from: "2025-12-01", to: "2025-12-31" });
  assert.equal(monthRange("2025-09", "2026-11-09"), null);
  assert.equal(monthRange("2026-12", "2026-11-09"), null);
  assert.equal(monthRange("2026-13", "2026-11-09"), null);
});

test("parseCase: vn 12 digits or an 9–12 digits, exactly one", () => {
  assert.deepEqual(parseCase({ vn: "690511062430" }), { vn: "690511062430" });
  assert.deepEqual(parseCase({ an: "690001234" }), { an: "690001234" });
  for (const bad of [null, {}, { vn: "690511062430", an: "690001234" }, { vn: "69051106243" }, { vn: 690511062430 }, { an: "69000123x" }, { an: "6900012" }, { vn: "' OR 1=1" }])
    assert.ok("error" in parseCase(bad), JSON.stringify(bad));
});

// จำลอง ledger หลัง INSERT: ใช้ตรวจว่ากดดึงใหม่ซ้ำแล้วไม่ได้รายการเพิ่ม
const applied = (states, entries) => {
  const next = new Map([...states].map(([k, v]) => [k, { ...v }]));
  for (const e of entries) {
    const s = next.get(e.ref);
    if (e.kind === "set") next.set(e.ref, { ...e, balance: toCents(e.amount), diff: 0, cancelled: false, settled: false, total: toCents(e.amount) });
    else {
      s.total += toCents(e.amount);
      if (e.kind === "diff") s.diff += toCents(e.amount);
      else Object.assign(s, { balance: s.balance + toCents(e.amount), cancelled: s.cancelled || e.kind === "cancel" });
    }
  }
  return next;
};

test("case resync OPD: set then cancel in one run, adjust on change, second run books nothing", () => {
  const today = "2026-11-15";
  // VN มีหนี้ 2 ใบ: ใบ 2 ยอดเปลี่ยน (ยังไม่เคยลงยกเลิก), ใบ 7 ยังไม่เคยตั้งและถูกยกเลิกแล้ว (H1 ไม่คืนแถว ABORT แต่ H2 คืน)
  const debts = [debt(2, 150), debt(7, 80)];
  const cancels = [{ debt_id: 7, cancel_datetime: "2026-11-14 09:00:00" }];
  let states = new Map([["2", state("2", 10000)]]);
  const opd = planOpd(debts, states, rules, today);
  assert.deepEqual(opd.map((e) => [e.kind, e.ref, e.amount]), [["adjust", "2", "50.00"], ["set", "7", "80.00"]]);
  states = applied(states, opd);
  const { entries } = planCancels(cancels, states);
  assert.deepEqual(entries.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), [["cancel", "7", "-80.00", "2026-11-14"]]);
  states = applied(states, entries);
  assert.deepEqual(planOpd(debts, states, rules, today), []);
  assert.deepEqual(planCancels(cancels, states).entries, []);
});

test("ipdDue: before IPD_LOCK_FROM by discharge date alone, from that day only when locked", () => {
  assert.equal(IPD_LOCK_FROM, "2026-10-01");
  const due = (date) => ["Y", "N", null].map((lock) => ipdDue(date, lock));
  assert.deepEqual(due("2025-10-01"), [true, true, true]);
  assert.deepEqual(due("2026-09-30"), [true, true, true]);
  assert.deepEqual(due("2026-10-01"), [true, false, false]);
});

test("case resync IPD: whole-ledger window reverses an old AN whose finance_lock is no longer Y, once", () => {
  const today = "2027-03-01";
  const w = { from: LEDGER_START, to: today };
  // จำหน่ายเกิน 120 วัน รายวันไม่เห็นแล้ว ; his ไม่คืนแถว (finance_lock <> 'Y') states มาจาก [an]
  let states = new Map([["A9", ist("A9", 5000, IPD_LOCK_FROM)]]);
  const out = planIpd([], states, rules, w, today);
  assert.deepEqual(out.map((e) => [e.kind, e.ref, e.amount, e.entry_date, e.note]), [["reverse", "A9", "-50.00", today, "ยกเลิกปิดสิทธิ (finance_lock ไม่ใช่ Y)"]]);
  // ปีงบ 2569 ไม่ดู lock หมายเหตุจึงไม่โทษ lock
  assert.deepEqual(planIpd([], new Map([["A8", ist("A8", 5000, "2026-09-30")]]), rules, w, today).map((e) => [e.kind, e.note]), [["reverse", "ไม่เข้าเงื่อนไขตั้งหนี้แล้ว (วันจำหน่ายหรือข้อมูลใน HOSxP เปลี่ยน)"]]);
  states = applied(states, out);
  assert.deepEqual(planIpd([], states, rules, w, today), []);
  // ปิดสิทธิอีกครั้งด้วยยอดใหม่ แล้วกดซ้ำ
  const rows = [ipd("A9", 70, { dchdate: IPD_LOCK_FROM })];
  const again = planIpd(rows, states, rules, w, today);
  assert.deepEqual(again.map((e) => [e.kind, e.amount, e.note]), [["adjust", "70.00", "ปิดสิทธิอีกครั้ง"]]);
  assert.deepEqual(planIpd(rows, applied(states, again), rules, w, today), []);
});

// UC ในจังหวัด สังกัด สธ. (เพดาน 700) และ SSS main (45%) ใช้ทดสอบ diff
const uc = { pttype: "89", hipdata_code: "UCS", hospmain: "10676", hospmain_chwpart: "65", hospmain_type: "5" };
const capState = (ref, balance, diff, o = {}) => state(ref, balance, { ...uc, account_code: "1102050101.203", diff, ...o });

test("planOpd cap: set full + diff on service date, adjust recomputes diff, settled keeps diff, free right not booked", () => {
  const set = planOpd([debt(1, 900, uc)], new Map(), rules, "2026-11-09");
  assert.deepEqual(set.map((e) => [e.kind, e.amount, e.entry_date, e.account_code]), [
    ["set", "900.00", "2025-10-02", "1102050101.203"],
    ["diff", "-200.00", "2025-10-02", "1102050101.203"],
  ]);
  assert.equal(set[1].note, "ลูกหนี้ไม่เกิน 700 บาท");
  assert.equal(set[0].hospmain_type, "5");
  // ยอด HOSxP 900 -> 1000: adjust +100 ส่วนต่าง -200 -> -300 ; 900 -> 500: adjust -400 และยกเลิกส่วนต่าง +200
  const up = planOpd([debt(2, 1000, uc)], new Map([["2", capState("2", 90000, -20000)]]), rules, "2026-11-09");
  assert.deepEqual(up.map((e) => [e.kind, e.amount, e.entry_date]), [["adjust", "100.00", "2026-11-09"], ["diff", "-100.00", "2026-11-09"]]);
  const down = planOpd([debt(3, 500, uc)], new Map([["3", capState("3", 90000, -20000)]]), rules, "2026-11-09");
  assert.deepEqual(down.map((e) => [e.kind, e.amount]), [["adjust", "-400.00"], ["diff", "200.00"]]);
  assert.equal(down[1].note, "ยกเลิกส่วนต่างตามเพดาน/สัดส่วน");
  // ไม่เปลี่ยน = ไม่มีแถว ; ตัดด้วย STM แล้ว = ปรับยอดได้แต่ไม่แตะ diff
  assert.deepEqual(planOpd([debt(4, 900, uc)], new Map([["4", capState("4", 90000, -20000)]]), rules, "2026-11-09"), []);
  const settled = planOpd([debt(5, 1000, uc)], new Map([["5", capState("5", 90000, 0, { settled: true })]]), rules, "2026-11-09");
  assert.deepEqual(settled.map((e) => [e.kind, e.amount]), [["adjust", "100.00"]]);
  // SSS main 45%
  const sss = planOpd([debt(6, 1000, { hospmain: "10676" })], new Map(), rules, "2026-11-09");
  assert.deepEqual(sss.map((e) => [e.kind, e.amount, e.account_code]), [["set", "1000.00", "1102050101.301"], ["diff", "-550.00", "1102050101.301"]]);
  // สวัสดิการ: ไม่ตั้ง ; ที่ตั้งไว้แล้วปรับเป็น 0
  assert.deepEqual(planOpd([debt(7, 100, { pttype: "26" })], new Map(), rules, "2026-11-09"), []);
  const free = planOpd([debt(8, 100, { pttype: "26" })], new Map([["8", state("8", 10000, { pttype: "26" })]]), rules, "2026-11-09");
  assert.deepEqual(free.map((e) => [e.kind, e.amount, e.note]), [["adjust", "-100.00", "สิทธินี้ไม่ตั้งลูกหนี้"]]);
});

test("planCancels / planIpd reverse: close both the full amount and the cap diff", () => {
  const { entries } = planCancels([{ debt_id: 2, cancel_datetime: "2026-11-05 10:00:00" }], new Map([["2", capState("2", 90000, -20000)]]));
  assert.deepEqual(entries.map((e) => [e.kind, e.amount, e.entry_date]), [["cancel", "-900.00", "2026-11-05"], ["diff", "200.00", "2026-11-05"]]);
  const w = { from: "2025-10-01", to: "2025-10-31" };
  const sssIp = { ...ist("A1", 100000), pttype: "S1", hipdata_code: "SSS", hospmain: "10676", account_code: "1102050101.302", diff: -45000 };
  const rev = planIpd([], new Map([["A1", sssIp]]), rules, w, "2026-11-09");
  assert.deepEqual(rev.map((e) => [e.kind, e.amount]), [["reverse", "-1000.00"], ["diff", "450.00"]]);
  const set = planIpd([ipd("A2", 1000, { pttype: "S1", hipdata_code: "SSS", hospmain: "10676" })], new Map(), rules, w, "2026-11-09");
  assert.deepEqual(set.map((e) => [e.kind, e.amount, e.account_code]), [["set", "1000.00", "1102050101.302"], ["diff", "-450.00", "1102050101.302"]]);
});

test("planRecompute: move account, add missing diff on set date, skip settled, reverse free right, keep when no rule, idempotent", () => {
  const rs = (ref, balance, o = {}) => ({ ...state(ref, balance), set_date: "2026-10-05", ...o });
  const states = [
    rs("1", 90000, { ...uc, account_code: "1102050101.201" }), // .201 -> .203 + diff -200
    rs("2", 90000, { ...uc, account_code: "1102050101.203", settled: true }), // ตัดแล้ว: ย้ายไม่ได้ลง diff
    rs("3", 10000, { pttype: "26", account_code: null }), // สวัสดิการ: กลับรายการ
    rs("4", 10000, { pttype: "00", account_code: "1102050101.401" }), // ไม่มีกติกา: คงบัญชีเดิม
    rs("5", 0, { ...uc, account_code: "1102050101.203", cancelled: true }), // ยกเลิกแล้ว
  ];
  const plan = planRecompute(states, rules);
  assert.deepEqual(plan.map((p) => [p.state.ref, p.to, p.entries.map((e) => [e.kind, e.amount, e.entry_date, e.account_code]), p.noRule, p.settledSkip]), [
    ["1", "1102050101.203", [["diff", "-200.00", "2026-10-05", "1102050101.203"]], false, false],
    ["2", "1102050101.203", [], false, true],
    ["3", null, [["reverse", "-100.00", "2026-10-05", null]], false, false],
    ["4", "1102050101.401", [], true, false],
    ["5", "1102050101.203", [], false, false],
  ]);
  // หลังลงแล้วกดซ้ำ ไม่มีอะไรเปลี่ยน
  const after = [{ ...states[0], account_code: "1102050101.203", diff: -20000 }, states[1], { ...states[2], balance: 0 }, states[3], states[4]];
  assert.ok(planRecompute(after, rules).every((p) => p.entries.length === 0 && p.to === p.state.account_code));
});

// ---- ช่วง 4a: แยก HC + INST ของ UC OP ใน CUP (.201) เป็นหนี้ CR (.216) ----
const cup = { pttype: "89", hipdata_code: "UCS", hospmain: "07526", hospmain_chwpart: "65", hospmain_type: "18" };
const vnOf = (id) => `6810010000${id}`;
const crState = (id, balance, o = {}) => state(crRef(String(id)), balance, { ...cup, vn: vnOf(id), account_code: "1102050101.216", ...o });
const mainState = (id, balance, o = {}) => state(String(id), balance, { ...cup, vn: vnOf(id), account_code: "1102050101.201", ...o });

test("allocateCr: per vn in debt_id order, capped at each debt", () => {
  const out = allocateCr([{ ref: "12", vn: "A", cap: 500 }, { ref: "3", vn: "A", cap: 300 }, { ref: "4", vn: "B", cap: 100 }], new Map([["A", 700], ["B", 0]]));
  assert.deepEqual([...out], [["3", 300], ["12", 400]]);
});

test("planOpd CR: new .201 debt splits HC+INST, sum unchanged, idempotent ; non-.201 not split", () => {
  const today = "2026-11-25";
  const cr = new Map([[vnOf(1), 30000], [vnOf(2), 5000]]);
  const debts = [debt(1, 1000, cup), debt(2, 100, uc)]; // 2 = ในจังหวัด .203 ไม่แยก
  const out = planOpd(debts, new Map(), rules, today, cr);
  assert.deepEqual(out.map((e) => [e.kind, e.ref, e.account_code, e.amount, e.entry_date]), [
    ["set", "1", "1102050101.201", "700.00", "2025-10-02"],
    ["set", "1:CR", "1102050101.216", "300.00", "2025-10-02"],
    ["set", "2", "1102050101.203", "100.00", "2025-10-02"],
  ]);
  assert.equal(out[1].vn, vnOf(1));
  const states = applied(new Map(), out);
  assert.deepEqual(planOpd(debts, states, rules, today, cr), []);
  // CR เกินยอดหนี้ = แยกได้ไม่เกินยอด ; หนี้หลักห้ามยอด 0 จึงตั้งเต็มแล้วปรับลด
  const full = planOpd([debt(1, 100, cup)], new Map(), rules, today, cr);
  assert.deepEqual(full.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), [["set", "1", "100.00", "2025-10-02"], ["adjust", "1", "-100.00", "2025-10-02"], ["set", "1:CR", "100.00", "2025-10-02"]]);
  assert.ok(full.every((e) => Number(e.amount) !== 0));
  assert.deepEqual(planOpd([debt(1, 100, cup)], applied(new Map(), full), rules, today, cr), []);
});

test("planOpd CR: existing unsplit debt splits on its set date, later changes adjust on sync date, settled not split", () => {
  const today = "2026-11-25";
  const cr = new Map([[vnOf(1), 20000]]);
  let states = new Map([["1", mainState(1, 100000)]]);
  const first = planOpd([debt(1, 1000, cup)], states, rules, today, cr);
  assert.deepEqual(first.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), [["adjust", "1", "-200.00", "2025-10-02"], ["set", "1:CR", "200.00", "2025-10-02"]]);
  states = applied(states, first);
  // HOSxP: ยอดรวม 1,100 และ HC+INST 250
  const next = planOpd([debt(1, 1100, cup)], states, rules, today, new Map([[vnOf(1), 25000]]));
  assert.deepEqual(next.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), [["adjust", "1:CR", "50.00", today], ["adjust", "1", "50.00", today]]);
  // ไม่ใช่ .201 แล้ว (สิทธิไม่ตั้งลูกหนี้) = CR กลับเป็น 0 และหนี้หลักเป็น 0
  const free = new Map([["1", { ...states.get("1"), pttype: "26" }], ["1:CR", states.get("1:CR")]]);
  assert.deepEqual(planOpd([debt(1, 1000, cup)], free, rules, today, cr).map((e) => [e.ref, e.amount]), [["1:CR", "-200.00"], ["1", "-800.00"]]);
  // ตัดเหมาจ่ายแล้วและยังไม่เคยแยก: ไม่แยก
  assert.deepEqual(planOpd([debt(1, 1000, cup)], new Map([["1", mainState(1, 100000, { settled: true })]]), rules, today, cr), []);
});

test("planCancels CR: cancelling a debt_id closes both refs once", () => {
  const states = new Map([["1", mainState(1, 80000)], ["1:CR", crState(1, 20000)]]);
  const cancels = [{ debt_id: 1, cancel_datetime: "2025-10-05 10:00:00" }];
  const { entries } = planCancels(cancels, states);
  assert.deepEqual(entries.map((e) => [e.kind, e.ref, e.amount, e.account_code]), [["cancel", "1", "-800.00", "1102050101.201"], ["cancel", "1:CR", "-200.00", "1102050101.216"]]);
  assert.deepEqual(planCancels(cancels, applied(states, entries)).entries, []);
});

test("planRecompute CR: splits .201 on set date, adjusts existing CR, keeps CR account, skips settled, idempotent", () => {
  const rs = (s) => ({ ...s, set_date: "2026-10-05" });
  const states = [rs(mainState(1, 100000)), rs(mainState(2, 80000)), rs(crState(2, 10000)), rs(mainState(3, 50000, { settled: true }))];
  const cr = new Map([[vnOf(1), 30000], [vnOf(2), 15000], [vnOf(3), 1000]]);
  const plan = planRecompute(states, rules, cr);
  assert.deepEqual(plan.map((p) => [p.state.ref, p.to, p.entries.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), p.settledSkip]), [
    ["1", "1102050101.201", [["adjust", "1", "-300.00", "2026-10-05"], ["set", "1:CR", "300.00", "2026-10-05"]], false],
    ["2", "1102050101.201", [["adjust", "2", "-50.00", "2026-10-05"]], false],
    ["3", "1102050101.201", [], true],
    ["2:CR", "1102050101.216", [["adjust", "2:CR", "50.00", "2026-10-05"]], false],
  ]);
  const after = [rs(mainState(1, 70000)), rs(crState(1, 30000)), rs(mainState(2, 75000)), rs(crState(2, 15000)), states[3]];
  assert.ok(planRecompute(after, rules, cr).every((p) => p.entries.length === 0 && p.to === p.state.account_code));
});

// ---- visit ที่ admit แล้ว (ovst.an): ไม่ตั้งหนี้ OPD ทุกบัญชี (โปรแกรม Claim ตั้งที่ผู้ป่วยใน) ----
test("planOpd admit: not set ; set debt (+CR, +cap diff) reversed on set date once ; touched skipped and counted ; others unaffected", () => {
  const today = "2026-11-27";
  const an = "690012345";
  const counts = {};
  // ใหม่ ยังไม่เคยตั้ง = ไม่ตั้ง (แม้มี CR ใน map)
  assert.deepEqual(planOpd([debt(1, 1000, { ...cup, an })], new Map(), rules, today, new Map([[vnOf(1), 30000]]), counts), []);
  // ตั้งแล้ว (หลัก + CR) และ .203 มี diff เพดาน = กลับรายการทั้งหมดลงวันตั้งหนี้
  let states = new Map([
    ["1", mainState(1, 70000)], ["1:CR", crState(1, 30000)],
    ["2", state("2", 90000, { ...uc, account_code: "1102050101.203", diff: -20000 })],
  ]);
  const out = planOpd([debt(1, 1000, { ...cup, an }), debt(2, 900, { ...uc, an }), debt(3, 50, uc)], states, rules, today, new Map(), counts);
  assert.deepEqual(out.map((e) => [e.kind, e.ref, e.amount, e.entry_date, e.account_code]), [
    ["reverse", "1", "-700.00", "2025-10-02", "1102050101.201"],
    ["reverse", "1:CR", "-300.00", "2025-10-02", "1102050101.216"],
    ["reverse", "2", "-900.00", "2025-10-02", "1102050101.203"],
    ["diff", "2", "200.00", "2025-10-02", "1102050101.203"],
    ["set", "3", "50.00", "2025-10-02", "1102050101.203"], // ไม่ admit ตั้งตามเดิม
  ]);
  states = applied(states, out);
  assert.deepEqual(planOpd([debt(1, 1000, { ...cup, an }), debt(2, 900, { ...uc, an })], states, rules, today, new Map(), counts), []);
  // ตัดแล้ว/ปรับด้วยมือ (touched) ไม่แตะ แต่นับ ; ยกเลิกแล้วข้ามเงียบ
  const touched = new Map([["4", state("4", 5000, { touched: true, settled: true })], ["5", state("5", 0, { cancelled: true })]]);
  assert.deepEqual(planOpd([debt(4, 50, { an }), debt(5, 50, { an })], touched, rules, today, new Map(), counts), []);
  assert.equal(counts.opd_admit_skipped, 1);
});

test("planRecompute admit: reverse main + CR on set date, touched = held, idempotent ; summarized apart from free-right reversals", () => {
  const rs = (s) => ({ ...s, set_date: "2026-10-05" });
  const states = [rs(mainState(1, 70000)), rs(crState(1, 30000)), rs(mainState(2, 5000, { touched: true })), rs(mainState(3, 4000))];
  const admitted = new Set([vnOf(1), vnOf(2)]);
  const held = new Map();
  const plan = planRecompute(states, rules, new Map([[vnOf(1), 30000]]), admitted, new Map(), held);
  assert.deepEqual(plan.map((p) => [p.state.ref, p.entries.map((e) => [e.kind, e.amount, e.entry_date]), p.settledSkip]), [
    ["1", [["reverse", "-700.00", "2026-10-05"]], false],
    ["2", [], false],
    ["3", [], false],
    ["1:CR", [["reverse", "-300.00", "2026-10-05"]], false],
  ]);
  assert.deepEqual([...held.values()], [{ patient_type: "OP", ref: "2", reason: "admit" }]);
  const after = [rs(mainState(1, 0)), rs(crState(1, 0)), states[2], states[3]];
  assert.ok(planRecompute(after, rules, new Map(), admitted).every((p) => p.entries.length === 0));
});

// ---- แยกค่าพาหนะส่งต่อของ UC IP (.202) เป็นหนี้ CR (.217) ----
test("planIpd CR: new .202 splits refer on dchdate, sum = uc_money, idempotent ; full CR ; non-.202 not split", () => {
  const w = { from: "2025-10-01", to: "2025-10-31" };
  const today = "2026-11-27";
  const cr = new Map([["A1:CR", 50000], ["A2:CR", 50000], ["A3:CR", 50000]]);
  const rows = [ipd("A1", 10000), ipd("A2", 500), ipd("A3", 1000, { pttype: "S1", hipdata_code: "SSS", hospmain: "10676" })];
  const out = planIpd(rows, new Map(), rules, w, today, cr);
  assert.deepEqual(out.map((e) => [e.kind, e.ref, e.account_code, e.amount, e.entry_date]), [
    ["set", "A1", "1102050101.202", "9500.00", "2025-10-03"],
    ["set", "A1:CR", "1102050101.217", "500.00", "2025-10-03"],
    ["set", "A2", "1102050101.202", "500.00", "2025-10-03"],
    ["adjust", "A2", "1102050101.202", "-500.00", "2025-10-03"],
    ["set", "A2:CR", "1102050101.217", "500.00", "2025-10-03"],
    ["set", "A3", "1102050101.302", "1000.00", "2025-10-03"],
    ["diff", "A3", "1102050101.302", "-450.00", "2025-10-03"],
  ]);
  assert.equal(out[1].an, "A1");
  assert.equal(out[1].note, "แยกค่าพาหนะส่งต่อไปบัญชี CR");
  assert.deepEqual(planIpd(rows, applied(new Map(), out), rules, w, today, cr), []);
});

test("planIpd CR: existing unsplit splits on dchdate, change adjusts on sync date, touched not split, settled CR keeps, reverse closes both once", () => {
  const w = { from: "2025-10-01", to: "2025-10-31" };
  const today = "2026-11-27";
  const cr = new Map([["A1:CR", 50000]]);
  let states = new Map([["A1", ist("A1", 1000000)]]);
  const first = planIpd([ipd("A1", 10000)], states, rules, w, today, cr);
  assert.deepEqual(first.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), [["adjust", "A1", "-500.00", "2025-10-03"], ["set", "A1:CR", "500.00", "2025-10-03"]]);
  states = applied(states, first);
  // HOSxP: ยอดรวม 12,000 ค่าพาหนะ 1,000
  const next = planIpd([ipd("A1", 12000)], states, rules, w, today, new Map([["A1:CR", 100000]]));
  assert.deepEqual(next.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), [["adjust", "A1:CR", "500.00", today], ["adjust", "A1", "1500.00", today]]);
  // ปรับด้วยมือ/ตัดแล้ว (touched) และยังไม่เคยแยก: ไม่แยก
  assert.deepEqual(planIpd([ipd("A1", 10000)], new Map([["A1", { ...ist("A1", 1000000), touched: true }]]), rules, w, today, cr), []);
  // CR ตัดด้วย STM แล้ว: ไม่ย้ายยอดระหว่างสอง ref ยอดที่เปลี่ยนลงหนี้หลัก
  const paid = new Map([["A1", ist("A1", 950000)], ["A1:CR", { ...ist("A1:CR", 50000), an: "A1", account_code: "1102050101.217", settled: true }]]);
  assert.deepEqual(planIpd([ipd("A1", 11000)], paid, rules, w, today, new Map()).map((e) => [e.ref, e.amount]), [["A1", "1000.00"]]);
  // ไม่เข้าเงื่อนไขตั้งหนี้แล้ว: กลับรายการทั้งหนี้หลักและ CR ครั้งเดียว (ref CR ไม่ถูกนับเป็น AN)
  const rev = planIpd([], states, rules, w, today, cr);
  assert.deepEqual(rev.map((e) => [e.kind, e.ref, e.amount]), [["reverse", "A1", "-9500.00"], ["reverse", "A1:CR", "-500.00"]]);
  const gone = applied(states, rev);
  assert.deepEqual(planIpd([], gone, rules, w, today, cr), []);
  // ตั้งหนี้อีกครั้ง: CR กลับมาตามยอด หนี้หลักรับส่วนที่เหลือ
  const relock = planIpd([ipd("A1", 10000)], gone, rules, w, today, cr);
  assert.deepEqual(relock.map((e) => [e.ref, e.amount, e.note]), [["A1:CR", "500.00", "แยกค่าพาหนะส่งต่อไปบัญชี CR"], ["A1", "9500.00", "ตั้งหนี้อีกครั้ง"]]);
});

test("planRecompute IP CR: splits .202 on set date, touched skipped and counted, keeps .217, idempotent ; OP vn map not used for IP", () => {
  const rs = (s) => ({ ...s, set_date: "2025-10-03" });
  const states = [rs(ist("A1", 1000000)), rs({ ...ist("A2", 800000), touched: true }), rs(ist("A3", 20000))];
  const ipCr = new Map([["A1:CR", 50000], ["A2:CR", 50000], ["A3:CR", 50000]]);
  const plan = planRecompute(states, rules, new Map([["A1", 99999]]), new Set(), ipCr);
  assert.deepEqual(plan.map((p) => [p.state.ref, p.to, p.entries.map((e) => [e.kind, e.ref, e.account_code, e.amount, e.entry_date]), p.settledSkip]), [
    ["A1", "1102050101.202", [["adjust", "A1", "1102050101.202", "-500.00", "2025-10-03"], ["set", "A1:CR", "1102050101.217", "500.00", "2025-10-03"]], false],
    ["A2", "1102050101.202", [], true],
    ["A3", "1102050101.202", [["adjust", "A3", "1102050101.202", "-200.00", "2025-10-03"], ["set", "A3:CR", "1102050101.217", "200.00", "2025-10-03"]], false],
  ]);
  const cr = (an, b) => rs({ ...ist(`${an}:CR`, b), an, account_code: "1102050101.217" });
  const after = [rs(ist("A1", 950000)), cr("A1", 50000), states[1], { ...states[2], balance: 0 }, cr("A3", 20000)];
  assert.ok(planRecompute(after, rules, new Map(), new Set(), ipCr).every((p) => p.entries.length === 0 && p.to === p.state.account_code));
});

// ---- หนี้ย่อยของ IP: "<an>:CR" = ค่าพาหนะ (CARREF), "<an>:LENS" = เลนส์ (LENS) ----
const ipSplitRules = [["CARREF", "202611271710_ar_fund_ip_refer"], ["LENS", "202612011500_ar_fund_lens"]].map(([code, file]) => {
  const sql = readFileSync(new URL(`../../../../../db/migrations/${file}.sql`, import.meta.url), "utf8");
  return {
    code, name: code, match_mode: "items", hipdata_codes: ["UCS"], pttypes: [], incomes: [], icodes: sql.match(/'\{(\d{7}(?:,\d{7})*)\}'/)[1].split(","),
    icd10: [], icd_scope: "any", required_icodes: [], adp_types: [], exclude_icodes: [], rep_keys: [], account_op: null, account_ip: IP_CR_SPLIT.to, activities: [],
  };
});
const brief = (es) => es.map((e) => [e.kind, e.ref, e.account_code, e.amount, e.entry_date]);
const totalOf = (states) => [...states.values()].reduce((n, x) => n + x.balance, 0);
const lensW = { from: "2025-10-01", to: "2025-10-31" };
const lensDay = "2026-12-01";
const planA1 = (uc, states, amounts) => planIpd([ipd("A1", uc)], states, rules, lensW, lensDay, amounts);
const split = (cr, lens) => new Map([["A1:CR", cr], ["A1:LENS", lens]]);
const sub = (ref, balance, o = {}) => ({ ...ist(ref, balance), an: "A1", account_code: "1102050101.217", ...o });

test("IP splits: CARREF -> :CR, LENS -> :LENS, no shared icode, other devices excluded, missing LENS rule = refer only, not used for OP", () => {
  const [carref, lens] = ipSplitRules;
  assert.deepEqual(IP_CR_SPLIT.parts.map((p) => [p.code, p.suffix]), [["CARREF", ":CR"], ["LENS", ":LENS"]]);
  assert.deepEqual(subRefs("IP", "A1"), [crRef("A1"), lensRef("A1")]);
  assert.deepEqual(subRefs("OP", "1"), [crRef("1")]);
  assert.deepEqual(["690000001", "690000001:CR", "690000001:LENS"].map(isSubRef), [false, true, true]);
  assert.deepEqual(lens.icodes, ["3002187", "3002188"]);
  assert.deepEqual(lens.icodes.filter((c) => carref.icodes.includes(c)), []);
  const it = (icode, amount) => ({ vn: "A1", icode, income: "02", pttype: "89", fund: "UCS", amount });
  const items = [it("3003050", "500"), it("3002187", "2800"), it("9999999", "1500")];
  const amounts = (rs) => classifyVisits(rs, items, new Map()).get("A1").map((f) => [f.code, f.amount]);
  assert.deepEqual(amounts(ipSplitRules), [["CARREF", 500], ["LENS", 2800]]);
  assert.deepEqual(amounts([carref]), [["CARREF", 500]]);
  assert.deepEqual([ruleSide(lens, "OP"), ruleSide(lens, "IP")], [false, true]);
});

test("planIpd lens: new debt books three refs, sum = uc_money, refer first when capped, idempotent", () => {
  const both = split(50000, 280000);
  const fresh = planA1(18512, new Map(), both);
  assert.deepEqual(brief(fresh), [
    ["set", "A1", "1102050101.202", "15212.00", "2025-10-03"],
    ["set", "A1:CR", "1102050101.217", "500.00", "2025-10-03"],
    ["set", "A1:LENS", "1102050101.217", "2800.00", "2025-10-03"],
  ]);
  assert.deepEqual(fresh.map((e) => [e.an, e.note]), [["A1", null], ["A1", "แยกค่าพาหนะส่งต่อไปบัญชี CR"], ["A1", "แยกค่าเลนส์ไปบัญชี CR"]]);
  assert.deepEqual(planA1(18512, applied(new Map(), fresh), both), []);
  assert.deepEqual(brief(planA1(18512, new Map(), split(0, 280000))).map((e) => [e[1], e[3]]), [["A1", "15712.00"], ["A1:LENS", "2800.00"]]);
  // ยอดใน HOSxP น้อยกว่าค่าพาหนะ + เลนส์: ให้ค่าพาหนะก่อน หนี้หลักเป็น 0 ; ไม่มีแถวยอด 0
  const capped = planA1(3000, new Map(), both);
  assert.deepEqual(brief(capped).map((e) => [e[0], e[1], e[3]]), [
    ["set", "A1", "3000.00"],
    ["adjust", "A1", "-500.00"],
    ["set", "A1:CR", "500.00"],
    ["adjust", "A1", "-2500.00"],
    ["set", "A1:LENS", "2500.00"],
  ]);
  assert.deepEqual(planA1(3000, applied(new Map(), capped), both), []);
  assert.deepEqual(brief(planA1(400, new Map(), both)).map((e) => [e[0], e[1], e[3]]), [["set", "A1", "400.00"], ["adjust", "A1", "-400.00"], ["set", "A1:CR", "400.00"]]);
});

test("planIpd lens: added to an existing CR on dchdate, later changes on sync date per ref, unlock/relock, back to 0 when not .202", () => {
  const both = split(50000, 280000);
  const old = new Map([["A1", ist("A1", 1801200)], ["A1:CR", sub("A1:CR", 50000)]]);
  const add = planA1(18512, old, both);
  assert.deepEqual(brief(add), [
    ["adjust", "A1", "1102050101.202", "-2800.00", "2025-10-03"],
    ["set", "A1:LENS", "1102050101.217", "2800.00", "2025-10-03"],
  ]);
  const states = applied(old, add);
  assert.equal(totalOf(states), 1851200);
  assert.deepEqual(planA1(18512, states, both), []);
  // เลนส์เปลี่ยน ยอดรวมเท่าเดิม: ปรับเฉพาะเลนส์กับหนี้หลัก หมายเหตุของเลนส์
  assert.deepEqual(planA1(18512, states, split(50000, 70000)).map((e) => [e.ref, e.amount, e.entry_date, e.note]), [
    ["A1:LENS", "-2100.00", lensDay, "แยกค่าเลนส์ไปบัญชี CR"],
    ["A1", "2100.00", lensDay, "แยกค่าเลนส์ไปบัญชี CR"],
  ]);
  // ไม่มีกติกา LENS แล้ว หรือหนี้ไม่ใช่ .202 แล้ว: หนี้ย่อยกลับเป็น 0 ยอดรวมเท่าเดิม
  assert.deepEqual(planA1(18512, states, new Map([["A1:CR", 50000]])).map((e) => [e.ref, e.amount]), [["A1:LENS", "-2800.00"], ["A1", "2800.00"]]);
  const sss = new Map([...states].map(([k, v]) => [k, { ...v, pttype: "S1", hospmain: "99999" }]));
  assert.deepEqual(planA1(18512, sss, both).map((e) => [e.ref, e.amount]), [["A1:CR", "-500.00"], ["A1:LENS", "-2800.00"], ["A1", "3300.00"]]);
  // ไม่เข้าเงื่อนไขตั้งหนี้แล้ว: กลับรายการทั้งสาม ref ครั้งเดียว แล้วตั้งหนี้อีกครั้งกลับมาเท่าเดิม
  const rev = planIpd([], states, rules, lensW, lensDay, both);
  assert.deepEqual(rev.map((e) => [e.kind, e.ref, e.amount]), [["reverse", "A1", "-15212.00"], ["reverse", "A1:CR", "-500.00"], ["reverse", "A1:LENS", "-2800.00"]]);
  const gone = applied(states, rev);
  assert.deepEqual(planIpd([], gone, rules, lensW, lensDay, both), []);
  const relock = planA1(18512, gone, both);
  assert.deepEqual(relock.map((e) => [e.ref, e.amount, e.note]), [
    ["A1:CR", "500.00", "แยกค่าพาหนะส่งต่อไปบัญชี CR"],
    ["A1:LENS", "2800.00", "แยกค่าเลนส์ไปบัญชี CR"],
    ["A1", "15212.00", "ตั้งหนี้อีกครั้ง"],
  ]);
  assert.deepEqual(planA1(18512, applied(gone, relock), both), []);
});

test("planIpd lens: any settled ref freezes every split (change goes to main), touched refs block a first split only", () => {
  const both = split(50000, 280000);
  const main = ist("A1", 1801200), cr = sub("A1:CR", 50000), lens = sub("A1:LENS", 280000);
  const paid = { settled: true, touched: true };
  const states = (...xs) => new Map(xs.map((x) => [x.ref, x]));
  // มี CR แล้ว ยังไม่มี LENS: หลักหรือ CR ตัดแล้ว/แตะแล้ว = ไม่แยก LENS
  for (const st of [states({ ...main, ...paid }, cr), states(main, { ...cr, ...paid }), states({ ...main, touched: true }, cr), states(main, { ...cr, touched: true })])
    assert.deepEqual(planA1(18512, st, both), []);
  assert.deepEqual(planA1(18512, states({ ...main, balance: 1851200, touched: true }), both), []);
  // ตัด ref ใดก็ตามแล้ว: ยอดย่อยคงเดิม ยอดที่เปลี่ยนลงหนี้หลัก
  const m = { ...main, balance: 1521200 };
  for (const st of [states({ ...m, ...paid }, cr, lens), states(m, { ...cr, ...paid }, lens), states(m, cr, { ...lens, ...paid })])
    assert.deepEqual(planA1(18612, st, split(0, 70000)).map((e) => [e.ref, e.amount]), [["A1", "100.00"]]);
  // แยกแล้วและแค่ปรับด้วยมือ (ยังไม่ตัด): ไม่ลดหนี้ย่อย
  assert.deepEqual(planA1(18512, states({ ...m, touched: true }, cr, lens), split(50000, 70000)), []);
});

test("planRecompute lens: splits on the set date, keeps .217, counts frozen debts, idempotent", () => {
  const rs = (x, o = {}) => ({ ...x, set_date: "2025-10-03", ...o });
  const run = (...states) => planRecompute(states, rules, new Map(), new Set(), split(50000, 280000));
  const rows = (plan) => brief(plan.flatMap((p) => p.entries));
  const main = rs(ist("A1", 1801200)), cr = rs(sub("A1:CR", 50000)), lens = rs(sub("A1:LENS", 280000));
  assert.deepEqual(rows(run(rs(ist("A1", 1851200)))), [
    ["adjust", "A1", "1102050101.202", "-500.00", "2025-10-03"],
    ["adjust", "A1", "1102050101.202", "-2800.00", "2025-10-03"],
    ["set", "A1:CR", "1102050101.217", "500.00", "2025-10-03"],
    ["set", "A1:LENS", "1102050101.217", "2800.00", "2025-10-03"],
  ]);
  assert.deepEqual(rows(run(main, cr)), [
    ["adjust", "A1", "1102050101.202", "-2800.00", "2025-10-03"],
    ["set", "A1:LENS", "1102050101.217", "2800.00", "2025-10-03"],
  ]);
  const done = [{ ...main, balance: 1521200 }, cr, lens];
  assert.ok(run(...done).every((p) => !p.entries.length && !p.settledSkip && p.to === p.state.account_code));
  // ยอดของหนี้ย่อยต่างจาก HOSxP: ปรับทั้งสองฝั่งลงวันตั้งหนี้
  assert.deepEqual(rows(run({ ...main, balance: 1731200 }, cr, { ...lens, balance: 70000 })), [
    ["adjust", "A1", "1102050101.202", "-2100.00", "2025-10-03"],
    ["adjust", "A1:LENS", "1102050101.217", "2100.00", "2025-10-03"],
  ]);
  // ตัดแล้วหรือแตะแล้ว (ref ใดก็ตาม) และยังไม่มี LENS = ไม่แยก นับหนึ่งรายต่อ AN
  for (const o of [{ settled: true, touched: true }, { touched: true }])
    for (const st of [[{ ...main, ...o }, cr], [main, { ...cr, ...o }], [{ ...main, ...o, balance: 1851200 }]]) {
      const plan = run(...st);
      assert.deepEqual([rows(plan), plan.filter((p) => p.settledSkip).length], [[], 1]);
    }
});

// ---- หนี้ที่ตัดหรือปรับด้วยมือแล้ว (touched) ตัดสินทั้งครอบครัว: ปิดหนี้หรือลดจนคงเหลือติดลบ = พัก ไม่ลงแถวใดเลย ----
const PAID = { settled: true, touched: true }, MANUAL = { touched: true };
const asMap = (...xs) => new Map(xs.map((x) => [x.ref, x]));
const heldOf = (held) => [...held.values()].map((h) => [h.patient_type, h.ref, h.reason]);
/** ครอบครัว 18,512 = หลัก 15,212 + CR 500 + LENS 2,800 ; o ใส่ที่ ref ลำดับ at */
const family3 = (at, o, all = {}) => [ist("A1", 1521200), sub("A1:CR", 50000), sub("A1:LENS", 280000)].map((x, i) => ({ ...x, ...all, ...(i === at && o) }));
const FREE = { pttype: "26", hipdata_code: null };

test("held IPD: any touched ref (settled or manual only) keeps the whole family on not_due/zero/no_ar ; untouched family keeps the old behaviour", () => {
  const both = split(50000, 280000);
  for (const at of [0, 1, 2]) for (const o of [PAID, MANUAL]) {
    for (const [reason, uc, all] of [["not_due", null, {}], ["zero", 0, {}], ["zero", -5, {}], ["no_ar", 18512, FREE], ["no_ar", 20000, FREE]]) {
      const held = new Map();
      const rows = uc === null ? [] : [ipd("A1", uc)];
      assert.deepEqual(planIpd(rows, asMap(...family3(at, o, all)), rules, lensW, lensDay, both, held), [], `${reason} ${at}`);
      assert.deepEqual(heldOf(held), [["IP", "A1", reason]]);
      const free = new Map();
      const entries = planIpd(rows, asMap(...family3(at, {}, all)), rules, lensW, lensDay, both, free);
      assert.equal(entries.reduce((n, e) => n + toCents(e.amount), 0), -1851200 + Math.min(uc, 0) * 100);
      assert.equal(free.size, 0);
    }
    // ไม่มีอะไรจะลง = ไม่ใช่รายที่พัก
    const held = new Map();
    assert.deepEqual(planIpd([ipd("A1", 18512)], asMap(...family3(at, o)), rules, lensW, lensDay, both, held), []);
    assert.deepEqual(planIpd([], asMap(...family3(at, o).map((x) => ({ ...x, balance: 0 }))), rules, lensW, lensDay, both, held), []);
    assert.equal(held.size, 0);
  }
});

test("held negative: reductions use the family total of every source and every planned row incl. diff, in satang ; increases and reductions down to zero still post", () => {
  const run = (uc, states, held) => planIpd([ipd("A1", uc)], states, rules, lensW, lensDay, split(50000, 280000), held).map((e) => [e.kind, e.ref, e.amount]);
  // รับแล้วจนหนี้หลักคงเหลือ 1,000.01
  const fam = () => asMap(...family3(0, { ...PAID, total: 100001 }));
  for (const [uc, rows] of [[17511.99, [["adjust", "A1", "-1000.01"]]], [17511.98, null], [1, null], [18513, [["adjust", "A1", "1.00"]]]]) {
    const held = new Map();
    assert.deepEqual(run(uc, fam(), held), rows ?? [], `${uc}`);
    assert.deepEqual(heldOf(held), rows ? [] : [["IP", "A1", "negative"]]);
  }
  // คงเหลือติดลบอยู่แล้ว: ลดอีกพัก เพิ่มลงได้
  const neg = () => asMap(...family3(0, { ...PAID, total: -400000 }));
  const held = new Map();
  assert.deepEqual([run(18511, neg(), held), held.size, run(18513, neg(), new Map())], [[], 1, [["adjust", "A1", "1.00"]]]);
  // แค่ diff ทำให้ติดลบ: SSS 55% ค่ารักษา 1,000 ปรับด้วยมือ -500 คงเหลือ 500 ; diff -450 เหลือ 50 ลงได้ ปรับ -600 พัก
  const sss = (manual) => asMap({ ...ist("A1", 100000), pttype: "S1", hospmain: "10676", account_code: "1102050101.302", ...MANUAL, total: 100000 + manual });
  for (const [manual, n] of [[-50000, 1], [-55000, 1], [-55001, 0]]) {
    const h = new Map();
    assert.deepEqual([run(1000, sss(manual), h).length, heldOf(h)], [n, n ? [] : [["IP", "A1", "negative"]]], `${manual}`);
  }
  // ยอดลด 100 แต่ diff คืน 45 (SSS): ใช้ผลรวม -55 ไม่ใช่ -100
  const cap = (total) => asMap({ ...ist("A1", 100000), diff: -45000, pttype: "S1", hospmain: "10676", account_code: "1102050101.302", ...MANUAL, total });
  for (const [total, n] of [[5500, 2], [5499, 0]]) assert.equal(run(900, cap(total), new Map()).length, n);
  // ทีละ ref: หนี้หลักเหลือ 0 แต่ CR ค้าง 500 ครอบครัวเหลือ 400 หลังลด 100 = พัก (หนี้หลักจะเป็น -100) ; ไม่มีหนี้ย่อยก็พักด้วยยอดครอบครัว
  for (const [states, uc, n] of [
    [family3(0, { ...PAID, total: 0 }), 18411, 0], [[{ ...ist("A1", 1851200), ...PAID, total: 0 }], 18411, 0], [family3(0, { ...PAID, total: 0 }), 18513, 1],
    [family3(0, { ...PAID, total: 10000 }), 18412, 1], [family3(0, { ...PAID, total: 9999 }), 18412, 0],
    // ยอดติดลบเดิมของ ref ที่ไม่ถูกลดไม่นับ แต่ยอดรวมครอบครัวต้องไม่ติดลบ
    [family3(1, { ...PAID, total: -5000 }), 18412, 1], [family3(1, { ...PAID, total: -1801200 }), 18412, 0],
  ]) {
    const h = new Map();
    assert.equal(run(uc, asMap(...states), h).length, n);
    assert.deepEqual(heldOf(h), n ? [] : [["IP", "A1", "negative"]]);
  }
  // ไม่ touched: ลดได้เหมือนเดิม
  assert.equal(run(18411, asMap(...family3(0, { total: 0 })), new Map()).length, 1);
});

test("held OPD: zero/no_ar/negative per debt family, touched only on :CR counts ; admit uses the same family rule", () => {
  const today = "2026-12-01";
  const fam = (o) => [mainState(1, 70000, o), crState(1, 30000, o)];
  for (const at of [0, 1]) for (const o of [PAID, MANUAL]) {
    const st = (all) => asMap(...fam(all).map((x, i) => (i === at ? { ...x, ...o } : x)));
    for (const [reason, amount, extra, all] of [["zero", 0, {}, {}], ["no_ar", 1000, {}, FREE], ["admit", 1000, { an: "690012345" }, {}], ["admit", 0, { an: "690012345" }, {}]]) {
      const held = new Map(), counts = {};
      assert.deepEqual(planOpd([debt(1, amount, { ...cup, ...extra })], st(all), rules, today, new Map([[vnOf(1), 30000]]), counts, held), [], `${reason} ${at}`);
      assert.deepEqual([heldOf(held), counts.opd_admit_skipped], [[["OP", "1", reason]], reason === "admit" ? 1 : undefined]);
      const untouched = planOpd([debt(1, amount, { ...cup, ...extra })], asMap(...fam(all)), rules, today, new Map([[vnOf(1), 30000]]), {}, new Map());
      assert.equal(untouched.reduce((n, e) => n + toCents(e.amount), 0), -100000);
    }
    // หนี้หลักคงเหลือ 100: ลดได้ถึง 100
    const paid = () => asMap(...fam({}).map((x, i) => ({ ...x, ...(i === at && o), ...(!i && { total: 10000 }) })));
    const held = new Map();
    assert.equal(planOpd([debt(1, 900, cup)], paid(), rules, today, new Map([[vnOf(1), 30000]]), {}, held).length, 1);
    assert.deepEqual(planOpd([debt(1, 899.99, cup)], paid(), rules, today, new Map([[vnOf(1), 30000]]), {}, held), []);
    assert.deepEqual(heldOf(held), [["OP", "1", "negative"]]);
    // รายที่พักไม่นับเป็นคงการแยกเดิมด้วย (HOSxP ไม่มี CR แล้ว)
    const counts = {};
    assert.deepEqual([planOpd([debt(1, 899.99, cup)], paid(), rules, today, new Map(), counts), counts], [[], {}]);
  }
});

test("planCancels unchanged (waits for finance question 20): a slip cancelled in HOSxP is still reversed in full on every ref, even after settlement or a manual adjustment", () => {
  const slip = { debt_id: 1, cancel_datetime: "2026-11-30 10:00:00" };
  for (const at of [0, 1]) for (const o of [PAID, MANUAL, {}]) {
    const st = asMap(...[mainState(1, 70000), crState(1, 30000)].map((x, i) => (i === at ? { ...x, ...o, total: 0 } : x)));
    const { entries, touched } = planCancels([slip, slip], st);
    assert.deepEqual(entries.map((e) => [e.kind, e.ref, e.amount, e.entry_date]), [["cancel", "1", "-700.00", "2026-11-30"], ["cancel", "1:CR", "-300.00", "2026-11-30"]]);
    // นับครอบครัวละครั้งเฉพาะที่ touched เพื่อเตือนอย่างเดียว
    assert.equal(touched, o.touched ? 1 : 0);
  }
  const touchedBy = (...states) => planCancels([slip], asMap(...states)).touched;
  assert.deepEqual([
    touchedBy(mainState(1, 0, MANUAL)), touchedBy(mainState(1, -100, MANUAL)), touchedBy(mainState(1, 70000, { ...MANUAL, cancelled: true })),
    touchedBy(mainState(1, 90000, { ...MANUAL, diff: -20000 })), touchedBy(mainState(1, -100, MANUAL), crState(1, 100)), touchedBy(),
    touchedBy(mainState(1, 0, MANUAL), crState(1, 100, { cancelled: true })),
  ], [0, 0, 0, 1, 1, 0, 0]);
  // ใบเดียวนับซ้ำได้: แยกเป็น CR ทั้งใบ หนี้หลักเป็น 0 จึงไม่มีแถว cancel ถ้า HOSxP ยังคืนใบนี้ หนี้หลักกลับมาแล้วถูกลดอีก
  let st = asMap(mainState(1, 0), crState(1, 30000, MANUAL));
  const first = planCancels([slip], asMap(...[...st.values()].map((x) => ({ ...x }))));
  st = applied(st, first.entries);
  st = applied(st, planOpd([debt(1, 300, cup)], st, rules, "2026-12-01", new Map([[vnOf(1), 30000]])));
  assert.deepEqual([first.touched, balancesOf(st), planCancels([slip], st).touched], [1, { 1: 30000, "1:CR": 0 }, 1]);
});

test("held OPD keeps its CR share: other debts of the same VN are not changed by it, in sync and in recompute", () => {
  const vn = vnOf(1), today = "2026-12-01";
  const cr = new Map([[vn, 30000]]);
  // หนี้ 1 ถือ CR 300 ; หนี้ 2 ของ VN เดียวกันไม่มี CR
  const one = [mainState(1, 70000, { vn }), { ...crState(1, 30000, { vn }), ...PAID }];
  const two = mainState(2, 50000, { vn });
  for (const amount of [0, 100]) { // zero และ negative (คงเหลือน้อยกว่าที่ลด)
    const held = new Map();
    const st = asMap({ ...one[0], total: 0 }, one[1], two);
    assert.deepEqual(planOpd([debt(1, amount, { ...cup, vn }), debt(2, 500, { ...cup, vn })], st, rules, today, cr, {}, held), [], `${amount}`);
    assert.equal(held.size, 1);
    // ไม่มีหนี้ที่พัก: หนี้ 2 ได้ CR ตามเดิม
    assert.deepEqual(planOpd([debt(2, 500, { ...cup, vn })], asMap(two), rules, today, cr).map((e) => [e.ref, e.amount]), [["2", "-300.00"], ["2:CR", "300.00"]]);
  }
  const rs = (x) => ({ ...x, set_date: "2026-10-05" });
  const held = new Map();
  const plan = planRecompute([...one.map((x) => rs({ ...x, ...FREE })), rs(two)], rules, cr, new Set(), new Map(), held);
  assert.deepEqual([plan.flatMap((p) => p.entries), heldOf(held)], [[], [["OP", "1", "no_ar"]]]);
});

test("planRecompute held: books_ar=false and negative use the whole family with no change on any ref ; sub-refs of a touched family never merge, manual-only accounts still move, settled accounts never do", () => {
  const rs = (x) => ({ ...x, set_date: "2025-10-03" });
  const run = (states, r = rules, held = new Map()) => [planRecompute(states.map(rs), r, new Map(), new Set(), split(50000, 280000), held), held];
  const moved = { ...rules, rules: rules.rules.map((r) => (r.account_code === "1102050101.202" ? { ...r, account_code: "1102050101.999" } : r)) };
  const capped = { ...rules, rules: rules.rules.map((r) => (r.account_code === "1102050101.202" ? { ...r, account_code: "1102050101.999", cap: "700" } : r)) };
  for (const at of [0, 1, 2]) for (const o of [PAID, MANUAL]) {
    const [free, held] = run(family3(at, o, { ...FREE }));
    assert.deepEqual([free.flatMap((p) => p.entries), free.map((p) => p.to === p.state.account_code), heldOf(held)], [[], [true, true, true], [["IP", "A1", "no_ar"]]]);
    // เปลี่ยนเป็นบัญชีที่ไม่แยก: ปรับด้วยมือ = หนี้หลักย้ายบัญชีตามกติกา, ตัดแล้ว = คงบัญชี ; หนี้ย่อยคงยอดและบัญชี นับหนึ่งราย ไม่ใช่รายที่พัก
    const [plan, none] = run(family3(at, o), moved);
    assert.deepEqual(plan.map((p) => [p.state.ref, p.to, p.entries.length]), [["A1", o === PAID ? "1102050101.202" : "1102050101.999", 0], ["A1:CR", "1102050101.217", 0], ["A1:LENS", "1102050101.217", 0]]);
    assert.deepEqual([plan.filter((p) => p.settledSkip).length, none.size], [1, 0]);
    // ยอดกองทุนย่อยลดหรือหายไป: ไม่ลดหนี้ย่อย
    for (const amounts of [new Map(), split(50000, 70000)])
      assert.deepEqual(planRecompute(family3(at, o).map(rs), rules, new Map(), new Set(), amounts).flatMap((p) => p.entries), []);
  }
  // เพดานใหม่ลงที่หนี้หลักที่ปรับด้วยมือ: ติดลบ = พักทั้งการย้ายบัญชีและ diff ; คงเหลือพอ = ลงทั้งคู่
  for (const [total, to, n] of [[1451199, "1102050101.202", 0], [1451200, "1102050101.999", 1]]) {
    const [plan, held] = run([{ ...ist("A1", 1521200), ...MANUAL, total }], capped);
    assert.deepEqual([plan[0].to, plan[0].entries.length, held.size], [to, n, n ? 0 : 1]);
  }
  // ไม่ touched: รวมกลับและกลับรายการเหมือนเดิม
  assert.deepEqual(run(family3(0, {}), moved)[0].flatMap((p) => p.entries).length, 4);
  assert.deepEqual(run(family3(0, {}, FREE))[0].flatMap((p) => p.entries.map((e) => e.kind)), ["reverse", "reverse", "reverse"]);
});

test("heldLog/mergeHeld: total stays right past the cap, old rows and bad shapes are ignored, newest run wins, incomplete runs are marked", () => {
  const item = (ref, reason = "zero", patient_type = "IP") => ({ patient_type, ref, reason });
  assert.equal(heldLog(new Map()), undefined);
  const many = new Map(Array.from({ length: MAX_HELD + 5 }, (_, i) => [`IP:${690000000 + i}`, item(String(690000000 + i))]));
  const log = heldLog(many);
  assert.deepEqual([log.total, log.items.length, "partial" in log, heldLog(many, true).partial], [MAX_HELD + 5, MAX_HELD, false, true]);
  // เก็บเฉพาะสามช่องนี้
  assert.ok(log.items.every((x) => Object.keys(x).join() === "patient_type,ref,reason"));
  assert.deepEqual(mergeHeld([{ found_at: "t", held: log }]).cut, [{ found_at: "t", total: MAX_HELD + 5, shown: MAX_HELD, partial: false }]);

  const merged = mergeHeld([
    { found_at: "3", held: { total: 1, items: [item("690000001", "not_due")], partial: true } },
    { found_at: "2", held: { total: 3, items: [item("690000001"), item("690000001", "admit", "OP"), item("55", "admit", "OP")] } },
    ...[null, undefined, {}, 5, "x", { total: 2, items: "x" }, { items: null }].map((held) => ({ found_at: "1", held })),
  ]);
  assert.deepEqual(merged.cases.map((c) => [c.patient_type, c.ref, c.reason, c.found_at]), [
    ["IP", "690000001", "not_due", "3"], ["OP", "690000001", "admit", "2"], ["OP", "55", "admit", "2"],
  ]);
  assert.deepEqual(merged.cut, [{ found_at: "3", total: 1, shown: 1, partial: true }]);
  // รอบรายวันที่สำเร็จล่าสุดไม่มีรายที่พัก: บอกว่าเป็น 0 ไม่ใช้รอบเก่าแทน ; รอบที่ใหม่กว่าไม่สำเร็จ/ยังไม่มีผลต้องบอกแม้ไม่มีรายชื่อ
  const run = (found_at, mode, status, held = null) => ({ found_at, mode, status, held });
  const one = { total: 1, items: [item("690000007")] };
  const okDaily = run("2", "daily", "ok");
  assert.deepEqual(mergeHeld([okDaily]), { cases: [], cut: [], daily: { found_at: "2", total: 0 }, incomplete: [] });
  assert.deepEqual(mergeHeld([run("2", "daily", "ok", one)]).daily, { found_at: "2", total: 1 });
  // daily ที่ไม่มีรายที่พักไม่บังรายของ backfill หรือรายราย ไม่ว่าใหม่หรือเก่ากว่า
  for (const [mode, status] of [["backfill", "failed"], ["backfill", "ok"], ["case", "ok"]]) for (const found_at of ["1", "3"]) {
    const rows = [okDaily, run(found_at, mode, status, one)].sort((a, b) => b.found_at - a.found_at);
    const m = mergeHeld(rows);
    assert.deepEqual([m.cases.map((c) => [c.ref, c.found_at]), m.daily, m.incomplete], [[["690000007", found_at]], { found_at: "2", total: 0 }, []]);
  }
  const bads = [{ found_at: "5", status: "unfinished" }, { found_at: "4", status: "failed" }, { found_at: "3", status: "failed" }];
  const failedRuns = [run("5", "daily", "unfinished"), run("4", "daily", "failed"), run("3", "daily", "failed", { ...one, partial: true }), okDaily];
  const failed = mergeHeld(failedRuns);
  assert.deepEqual([failed.cases.map((c) => c.found_at), failed.daily, failed.incomplete], [["3"], { found_at: "2", total: 0 }, bads]);
  assert.deepEqual([mergeHeld([run("4", "daily", "failed")]).daily, mergeHeld([]).incomplete], [null, []]);
  const last = (o, rows = [okDaily]) => mergeHeld(rows, { mode: "backfill", started_at: "9", finished_at: "9", error: null, ...o }).incomplete;
  assert.deepEqual([last({}), last({ error: "x" }), last({ finished_at: null }), last({ mode: "daily", error: "x" })], [[], [{ found_at: "9", status: "failed" }], [{ found_at: "9", status: "unfinished" }], []]);
  assert.deepEqual(last({ error: "x" }, failedRuns), [{ found_at: "9", status: "failed" }, ...bads]);
  const bad = [null, {}, item("690000001:CR"), item("1"), item("<b>"), item("690000001", "toString"), item("690000001", "x"), item(690000001), item("55", "zero", "XX"), item("5".repeat(13), "zero", "OP")];
  assert.deepEqual(mergeHeld([{ found_at: "1", held: { total: 1, items: [...bad, { ...item("690000009"), hn: "1", name: "x" }] } }]).cases, [{ ...item("690000009"), found_at: "1" }]);
});

test("caseOutcome: held or changed never says the amounts match ; backfillStart resumes at the stopped month without repeating finished ones", () => {
  const out = (o) => caseOutcome({ entries: 0, held: [], changed: false, matched: 1, by_rule: 0, manual: false, no_account: false, counts: { opd_rows: 1 }, ...o });
  const claims = (text) => /ตรงกับ HOSxP แล้ว|ไม่ต้องลงรายการ/.test(text);
  for (const k of ["opd_split_kept", "ipd_split_kept"]) {
    const r = out({ counts: { [k]: 1 } });
    assert.ok(r.warn && r.text.startsWith("การแยกหนี้ย่อยไม่ตรงกับ HOSxP") && !claims(r.text));
  }
  const MATCH = "ยอดที่ลงจาก HOSxP ตรงกับ HOSxP แล้ว ไม่มีรายการใหม่", RULE = "ไม่ต้องลงรายการตามกติกา", BY_HAND = "มีรายการปรับด้วยมือ ซึ่งไม่ได้เทียบกับ HOSxP ให้ตรวจจากยอดคงเหลือ";
  assert.deepEqual(out({}), { warn: false, text: MATCH });
  assert.deepEqual(out({ matched: 0, by_rule: 2 }), { warn: false, text: RULE });
  assert.deepEqual(out({ matched: 0 }), { warn: false, text: RULE }); // HOSxP ไม่ส่งแถวใดและสมุดเป็น 0
  assert.deepEqual(out({ by_rule: 2 }), { warn: false, text: `${MATCH} · อีก 2 ใบ${RULE}` });
  assert.deepEqual([out({ manual: true }), out({ manual: true, matched: 0, by_rule: 1 })], [{ warn: false, text: `${MATCH} · ${BY_HAND}` }, { warn: false, text: `${RULE} · ${BY_HAND}` }]);
  assert.deepEqual(out({ entries: 2 }), { warn: false, text: "ลงสมุดเพิ่ม 2 รายการ" });
  for (const [reason, label] of Object.entries(HOLD_LABEL)) {
    const r = out({ held: [reason] });
    assert.ok(r.warn && r.text.includes(label) && !claims(r.text));
  }
  assert.ok(out({ entries: 1, held: ["zero"] }).text.startsWith("ลงสมุดเพิ่ม 1 รายการ · พักรายการไว้"));
  // ใบค้างหลัง admit/ค่าบริการ 50 บาท ปรับเป็น 0 ได้ แต่ใบที่ยกเลิกแล้วห้ามขอซ้ำ (ลดสองครั้ง) ; หนี้ที่ตัดแล้วไม่ชี้ไปที่ "ดึงใหม่"
  assert.ok(["ปรับลดให้คงเหลือ 0 ได้", "ยังไม่ถูกยกเลิก", "ลดสองครั้ง"].every((t) => ADJUST_ADVICE.includes(t)) && out({ held: ["zero"] }).text.endsWith(ADJUST_ADVICE));
  assert.deepEqual(HELD_ADVICE.slice(1, 3), [SETTLED_SYNC, ADJUST_ADVICE]);
  assert.ok(["ใช้ \"ดึงใหม่\" ไม่ได้", "ดึงยอดล่าสุด", "ออกใน 14 วัน", "จำหน่ายใน 120 วัน", "ดึงยอดย้อนหลัง", "ยังไม่ปิดงวด"].every((s) => SETTLED_SYNC.includes(s)));
  const cancelled = out({ entries: 2, counts: { opd_cancel_touched: 1 } });
  assert.ok(cancelled.warn && cancelled.text.includes("ตรวจว่าคงเหลือติดลบหรือไม่ก่อนตัดหนี้"));
  assert.deepEqual(out({ changed: true }), { warn: true, text: "ข้อมูลเปลี่ยนระหว่างอ่าน จึงยังไม่ได้ลงรายการที่เปลี่ยน กดดึงใหม่อีกครั้ง" });
  const missing = out({ counts: { opd_missing: 2 } });
  assert.ok(missing.warn && missing.text.startsWith("สมุดมีใบลูกหนี้ที่ HOSxP ไม่ส่งมาแล้ว 2 ใบ"));
  assert.deepEqual(out({ counts: { opd_cancel_left: 1 } }), { warn: true, text: "สมุดยังมียอดของใบลูกหนี้ที่ยกเลิกใน HOSxP แล้ว 1 ใบ ห้ามตัดหนี้หรือขอปรับปรุงลูกหนี้จนกว่าการเงินจะตรวจ" });
  // ทุกตัวนับและหนี้ไม่มีบัญชีต้องเตือน และไม่อ้างว่าตรงหรือไม่ต้องลงรายการ
  const WARN = {
    opd_differs: "ยอดในสมุดของใบลูกหนี้ 1 ใบไม่เป็นไปตาม HOSxP และกติกา", ipd_differs: "ยอดในสมุดของ AN นี้ไม่เป็นไปตาม HOSxP และกติกา", opd_moved: "ใบลูกหนี้ 1 ใบมีหนี้ในสมุดอยู่คนละ VN กับ HOSxP ระบบไม่ย้าย VN ให้ ห้ามตัดหนี้หรือขอปรับปรุงลูกหนี้ของทั้งสอง VN จนกว่าการเงินและทีมพัฒนาจะตรวจ",
    opd_missing: "สมุดมีใบลูกหนี้ที่ HOSxP ไม่ส่งมาแล้ว 1 ใบ ยอดรวมของใบนั้นคงเดิม", ipd_missing: "สมุดยังมียอดของ AN นี้ แต่ HOSxP ไม่ส่ง AN นี้มา",
  };
  for (const [k, text] of Object.entries(WARN)) for (const r of [out({ counts: { [k]: 1 } }), out({ matched: 0, by_rule: 1, counts: { [k]: 1 } })]) assert.ok(r.warn && r.text.startsWith(text) && !claims(r.text), r.text);
  assert.ok(out({ no_account: true }).warn && !claims(out({ no_account: true }).text));
  // missing_zero นับรวมใน missing: แยกข้อความตามจำนวน ไม่ตัดคำเตือน
  for (const k of ["opd", "ipd"]) {
    const zero = out({ counts: { [`${k}_missing`]: 1, [`${k}_missing_zero`]: 1 } });
    assert.ok(zero.warn && /คงเหลือเป็น 0 แล้ว แต่(ใบ| AN )นี้ยังไม่ผ่านการกระทบยอด/.test(zero.text) && !/คงเดิม/.test(zero.text) && !claims(zero.text), zero.text);
  }
  // ข้อความเต็ม: ใบย้ายและใบที่หายห้ามทั้งตัดหนี้และขอปรับปรุง (ใบที่หาย OP ครอบทุกใบของ VN เพราะ B1 ทำให้การแยกของใบอื่นอาจผิด)
  const EXACT = {
    opd_moved: "ใบลูกหนี้ 1 ใบมีหนี้ในสมุดอยู่คนละ VN กับ HOSxP ระบบไม่ย้าย VN ให้ ห้ามตัดหนี้หรือขอปรับปรุงลูกหนี้ของทั้งสอง VN จนกว่าการเงินและทีมพัฒนาจะตรวจ",
    opd_missing: "สมุดมีใบลูกหนี้ที่ HOSxP ไม่ส่งมาแล้ว 1 ใบ ยอดรวมของใบนั้นคงเดิม ห้ามตัดหนี้ทุกใบของ VN นี้และห้ามขอปรับปรุงลูกหนี้จนกว่าการเงินจะตรวจใบใน HOSxP และตรวจว่าย้ายไป VN อื่นหรือไม่",
    ipd_missing: "สมุดยังมียอดของ AN นี้ แต่ HOSxP ไม่ส่ง AN นี้มา (ไม่พบหรือไม่เข้าเงื่อนไขตั้งหนี้) ยอดในสมุดคงเดิม ห้ามตัดหนี้และห้ามขอปรับปรุงลูกหนี้ของ AN นี้จนกว่าการเงินจะตรวจวันจำหน่าย การล็อก และทุกรายการของ AN ในสมุด เงินที่รับแล้วยังลงไว้ตามเดิม",
  };
  for (const [k, text] of Object.entries(EXACT)) assert.deepEqual(out({ counts: { [k]: 1 } }), { warn: true, text });
  assert.deepEqual(out({ counts: { opd_missing: 1, opd_missing_zero: 1 } }).text, "สมุดมีใบลูกหนี้ที่ HOSxP ไม่ส่งมาแล้ว 1 ใบ คงเหลือเป็น 0 แล้ว แต่ใบนี้ยังไม่ผ่านการกระทบยอด ห้ามตัดหนี้ทุกใบของ VN นี้จนกว่าการเงินจะตรวจใบนี้และใบอื่นของ VN เดียวกัน");
  assert.deepEqual(out({ counts: { ipd_missing: 1, ipd_missing_zero: 1 } }).text, "HOSxP ไม่ส่ง AN นี้มา (ไม่พบหรือไม่เข้าเงื่อนไขตั้งหนี้) คงเหลือเป็น 0 แล้ว แต่ AN นี้ยังไม่ผ่านการกระทบยอด ห้ามตัดหนี้และห้ามขอปรับปรุงลูกหนี้ของ AN นี้จนกว่าการเงินจะตรวจวันจำหน่าย การล็อก และทุกรายการของ AN ในสมุด เงินที่รับแล้วยังลงไว้ตามเดิม");
  // หน้าสมุดลูกหนี้และผลดึงย้อนหลังใช้ข้อความเดียวกัน
  const page = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const ledgerPage = page("../../../(app)/fund/ar-ledger/ar-ledger.tsx"), backfill = page("../../../(app)/admin/ar-accounts/ar-accounts.tsx");
  assert.equal(movedText("1"), EXACT.opd_moved);
  assert.ok(ledgerPage.includes("{movedText(formatCount(d.lastSync.counts.opd_moved))}") && backfill.includes('movedText(n("opd_moved"))'));
  assert.ok(ledgerPage.includes("{MISSING_RULE}") && backfill.includes('ใบที่ HOSxP ไม่ส่งมาแล้ว ${n("opd_missing")} ใบ ${MISSING_RULE}'));
  assert.equal(MISSING_RULE, "ห้ามตัดหนี้ทุกใบของ VN นั้นและห้ามขอปรับปรุงจนกว่าการเงินจะตรวจ");
  for (const p of [ledgerPage, backfill]) assert.ok(!p.includes("ระบบไม่ปรับยอดรวม") && !p.includes("ให้การเงินตรวจก่อนขอปรับปรุง"));
  assert.match(out({ counts: { opd_missing: 3, opd_missing_zero: 1 } }).text, /ไม่ส่งมาแล้ว 2 ใบ ยอดรวมของใบนั้นคงเดิม.* · .*ไม่ส่งมาแล้ว 1 ใบ คงเหลือเป็น 0 แล้ว/);

  const months = ["2025-10", "2025-11", "2025-12", "2026-01"];
  const prev = [{ month: "2025-10", status: "done" }, { month: "2025-11", status: "error" }, { month: "2025-12", status: "pending" }];
  assert.deepEqual(backfillStart(prev, months, "2025-11", "2025-12"), { resume: true, done: [prev[0]], list: ["2025-11", "2025-12"] });
  assert.deepEqual(backfillStart(prev, months, "2025-10", "2025-11"), { resume: false, done: [], list: ["2025-10", "2025-11"] });
});

// ---- หนี้ย่อยของครอบครัวที่ touched (allowedSplit) ใช้ฟังก์ชันเดียวกันทั้ง sync และ recompute ----
const net = (entries, ref) => entries.filter((e) => e.ref === ref).reduce((n, e) => n + toCents(e.amount), 0);
const balancesOf = (states) => Object.fromEntries([...states].map(([k, v]) => [k, v.balance]));
/** states หลัง recompute: ลงแถวและย้ายบัญชี */
const recomputed = (states, r, cr, ipCr) => {
  const plan = planRecompute([...states.values()].map((x) => ({ ...x, set_date: "2025-10-03" })), r, cr, new Set(), ipCr);
  const next = applied(states, plan.flatMap((p) => p.entries));
  for (const p of plan) next.get(p.state.ref).account_code = p.to;
  return [next, plan];
};
const movedTo = (from, to) => ({ ...rules, rules: rules.rules.map((r) => (r.account_code === from ? { ...r, account_code: to } : r)) });

test("split of a touched family, main moved off .202 (-500 / -2,800 / +3,300, LENS adjusted -200): nothing merges in either order ; untouched families still merge to the same result", () => {
  const moved = movedTo("1102050101.202", "1102050101.999");
  const both = split(50000, 280000);
  const sync = (s) => applied(s, planIpd([ipd("A1", 18512)], s, moved, lensW, lensDay, both));
  const rec = (s) => recomputed(s, moved, new Map(), both)[0];
  for (const steps of [[sync, rec, sync], [rec, sync, rec]]) {
    for (const at of [0, 1, 2]) for (const o of [PAID, MANUAL]) {
      const start = asMap(...family3(at, o).map((x) => ({ ...x, total: x.balance - (x.touched ? 20000 : 0) })));
      const end = steps.reduce((s, f) => f(s), start);
      assert.deepEqual([balancesOf(end), [...end.values()].map((x) => x.total)], [balancesOf(start), [...start.values()].map((x) => x.total)]);
      assert.deepEqual([...end.values()].map((x) => x.account_code), [o === PAID ? "1102050101.202" : "1102050101.999", "1102050101.217", "1102050101.217"]);
    }
    assert.deepEqual(balancesOf(steps.reduce((s, f) => f(s), asMap(...family3(0, {})))), { A1: 1851200, "A1:CR": 0, "A1:LENS": 0 });
  }
  const counts = {};
  planIpd([ipd("A1", 18512)], asMap(...family3(2, MANUAL)), moved, lensW, lensDay, both, new Map(), counts);
  assert.deepEqual(counts, { ipd_split_kept: 1 });
});

test("split of a touched IPD family, every combination: main moves by 0..HIS change, sub-refs never drop or come back from 0, the total equals HIS unless held, one rule for manual and settled", () => {
  for (const o of [MANUAL, PAID]) for (const at of [0, 1, 2]) for (const [cr0, lens0] of [[50000, 280000], [0, 280000], [50000, 0]])
    for (const uc of [100, 3000, 18412, 18512, 18612, 19000]) for (const cr of [0, 40000, 50000, 60000]) for (const lens of [0, 70000, 280000, 290000, 600000]) {
      const start = asMap({ ...ist("A1", 1851200 - cr0 - lens0) }, sub("A1:CR", cr0), sub("A1:LENS", lens0));
      Object.assign([...start.values()][at], o);
      const held = new Map(), counts = {};
      const entries = planIpd([ipd("A1", uc)], start, rules, lensW, lensDay, split(cr, lens), held, counts);
      const label = JSON.stringify([o, at, cr0, lens0, uc, cr, lens]);
      if (held.size) {
        assert.deepEqual([entries, counts], [[], {}], label);
        continue;
      }
      const change = uc * 100 - 1851200, main = net(entries, "A1"), subs = [["A1:CR", cr0], ["A1:LENS", lens0]].map(([ref, had]) => [net(entries, ref), had]);
      assert.ok(main * Math.sign(change) >= 0 && Math.abs(main) <= Math.abs(change), label);
      assert.equal(main + subs[0][0] + subs[1][0], change, label);
      for (const [n, had] of subs) assert.ok(n === 0 || (n > 0 && had > 0 && o === MANUAL), label);
      const after = applied(start, entries);
      for (const x of after.values()) assert.ok(x.total >= 0, label);
      assert.deepEqual(planIpd([ipd("A1", uc)], after, rules, lensW, lensDay, split(cr, lens)), [], label);
      // recompute หลัง sync หรือก่อน sync ได้ผลเดียวกัน
      const before = recomputed(start, rules, new Map(), split(cr, lens))[0];
      assert.deepEqual(balancesOf(before), balancesOf(start), label);
      assert.deepEqual(balancesOf(recomputed(after, rules, new Map(), split(cr, lens))[0]), balancesOf(after), label);
    }
  // เพิ่มที่หนี้ย่อยได้เท่าที่ยอดรวมเพิ่ม
  const up = (uc, lens) => planIpd([ipd("A1", uc)], asMap(...family3(0, MANUAL)), rules, lensW, lensDay, split(50000, lens)).map((e) => [e.ref, e.amount]);
  assert.deepEqual([up(18612, 290000), up(18612, 310000), up(18612, 285000), up(18512, 290000)], [[["A1:LENS", "100.00"]], [["A1", "100.00"]], [["A1:LENS", "50.00"], ["A1", "50.00"]], []]);
});

test("OPD: no first split and no CR from 0 on a touched debt, in sync and recompute (counted) ; another debt of the VN may take what it can hold", () => {
  const vn = vnOf(1), cr = new Map([[vn, 30000]]), d = (id, amount) => debt(id, amount, { ...cup, vn });
  for (const o of [MANUAL, PAID]) for (const start of [[mainState(1, 100000, { vn, ...o })], [mainState(1, 100000, { vn }), crState(1, 0, { vn, ...o })]]) {
    const counts = {};
    assert.deepEqual(planOpd([d(1, 1000)], asMap(...start), rules, "2026-12-01", cr, counts), []);
    const [, plan] = recomputed(asMap(...start), rules, cr);
    assert.deepEqual([counts, plan.flatMap((p) => p.entries), plan.filter((p) => p.settledSkip).length], [{ opd_split_kept: 1 }, [], 1]);
    // หนี้ 2 รับได้ทั้งหมด: หนี้ 1 ไม่มีส่วนที่แยกไม่ได้ ; รับได้บางส่วน: หนี้ 1 ยังถูกนับ
    for (const [amount, kept] of [[500, {}], [100, { opd_split_kept: 1 }]]) {
      const c = {}, st = asMap(...start, mainState(2, amount * 100, { vn }));
      const entries = planOpd([d(1, 1000), d(2, amount)], st, rules, "2026-12-01", cr, c);
      assert.deepEqual([net(entries, "2:CR"), net(entries, "2"), net(entries, "1"), c], [Math.min(amount * 100, 30000), -Math.min(amount * 100, 30000), 0, kept]);
      assert.deepEqual(balancesOf(recomputed(st, rules, cr)[0]), balancesOf(applied(st, entries)));
    }
  }
  // ไม่ touched: แยกครั้งแรกเหมือนเดิม
  assert.equal(net(planOpd([d(1, 1000)], asMap(mainState(1, 100000, { vn })), rules, "2026-12-01", cr), "1:CR"), 30000);
});

test("OPD VN with several debts, one touched or settled: its CR is reserved once, others never exceed their own debt or HIS, sync and recompute agree in both orders", () => {
  const vn = vnOf(1), today = "2026-12-01";
  for (const o of [MANUAL, PAID]) for (const at of [1, 2, 3]) for (const onSub of [false, true]) for (const left of [false, "rule", "stored"])
    for (const his of [0, 10000, 30000, 40000, 200000]) for (const others of [0, 20000]) {
      const states = [1, 2, 3].flatMap((id) => {
        const had = id === at ? 30000 : others;
        // left = สิทธิของรายที่ touched เป็น P&P แล้ว แต่ CR ยังอยู่ ; stored = บัญชีหนี้หลักในสมุดย้ายออกจาก .201 แล้วด้วย
        const c = id === at && left ? { pttype: "53" } : {};
        const t = (sub) => (id === at && sub === onSub ? o : {});
        return [mainState(id, 50000 - had, { vn, ...c, ...(id === at && left === "stored" && { account_code: "1102050101.209" }), ...t(false) }), ...(had ? [crState(id, had, { vn, ...c, ...t(true) })] : [])];
      });
      const start = asMap(...states), cr = new Map([[vn, his]]);
      const label = JSON.stringify([o, at, onSub, left, his, others]);
      const sync = (s) => applied(s, planOpd([1, 2, 3].map((id) => debt(id, 500, { ...cup, vn })), s, rules, today, cr));
      const rec = (s) => recomputed(s, rules, cr)[0];
      const ends = [[sync], [rec], [sync, rec, sync], [rec, sync, rec]].map((steps) => {
        const b = balancesOf(steps.reduce((s, f) => f(s), start));
        return Object.fromEntries([1, 2, 3].flatMap((id) => [`${id}`, `${id}:CR`]).map((ref) => [ref, b[ref] ?? 0]));
      });
      for (const e of ends) assert.deepEqual(e, ends[0], label);
      const crOf = (id) => ends[0][`${id}:CR`];
      for (const id of [1, 2, 3]) assert.ok(ends[0][id] + crOf(id) === 50000 && crOf(id) >= 0 && crOf(id) <= 50000, label);
      assert.equal(crOf(at), 30000, label);
      const free = [1, 2, 3].filter((id) => id !== at);
      assert.ok(free.reduce((n, id) => n + crOf(id), 0) <= Math.max(his - 30000, 0), label);
      // HOSxP มีน้อยกว่าที่กันไว้: นับที่รายที่ touched เท่านั้น ยอดไม่ย้ายไปครอบครัวอื่น
      const counts = {};
      planOpd([1, 2, 3].map((id) => debt(id, 500, { ...cup, vn })), start, rules, today, cr, counts);
      // ตัดแล้วดูบัญชีในสมุด: สิทธิเปลี่ยนแต่บัญชียังเป็น .201 = ไม่นับถ้ายอดตรง
      if (his < 30000 || left === "stored" || (left && o === MANUAL)) assert.deepEqual(counts, { opd_split_kept: 1 }, label);
    }
  // ใต้ระดับ allocateCr: กันเต็มยอดก่อน ยอดต่อหนี้ไม่เกิน cap ส่วนที่ขาดอยู่ที่รายที่กัน
  const share = (his, ...ds) => Object.fromEntries(allocateCr(ds, new Map([["A", his]])));
  const a = (ref, cap, keep, last) => ({ ref, vn: "A", cap, keep, last });
  assert.deepEqual(share(400, a("1", 500), a("2", 500, 300)), { 2: 300, 1: 100 });
  assert.deepEqual(share(200, a("1", 500), a("2", 500, 300)), { 2: 200 });
  assert.deepEqual(share(400, a("1", 500), a("2", 100, 300)), { 2: 100, 1: 100 });
  assert.deepEqual(share(400, a("1", 500), a("2", 0, 300)), { 2: 0, 1: 100 });
  assert.deepEqual(share(700, a("1", 500, 0, true), a("2", 500, 300)), { 2: 500, 1: 200 });
});

test("books_ar=false on a touched family whose main ref is already 0 but a sub-ref is not: still held and reported, in sync and recompute", () => {
  for (const o of [PAID, MANUAL]) {
    const fam = [{ ...ist("A1", 0), ...FREE, ...o }, { ...sub("A1:CR", 50000), ...FREE }];
    const held = new Map(), counts = {};
    assert.deepEqual(planIpd([ipd("A1", 500)], asMap(...fam), rules, lensW, lensDay, split(50000, 0), held, counts), []);
    assert.deepEqual([heldOf(held), counts], [[["IP", "A1", "no_ar"]], {}]);
    const again = new Map();
    planRecompute(fam.map((x) => ({ ...x, set_date: "2025-10-03" })), rules, new Map(), new Set(), split(50000, 0), again);
    assert.deepEqual(heldOf(again), [["IP", "A1", "no_ar"]]);
  }
});

// ---- ครอบครัวที่ตัดแล้ว (ref ใดก็ตาม): recompute ไม่แก้บัญชี ข้อมูลสิทธิ ส่วนต่าง และหนี้ย่อย (ผู้ใช้เลือก S5 ข้อ ก) ----
const rsOf = (x) => ({ ...x, set_date: "2025-10-03" });
const flags = (plan) => [plan.filter((p) => p.settledSkip).length, plan.filter((p) => p.noAccount).length, plan.filter((p) => p.noRule).length];
const ruleFor = (o) => ({ ...rules, rules: rules.rules.map((r) => (r.account_code === "1102050101.202" ? { ...r, ...o } : r)) });

test("settled on the main ref, :CR or :LENS: no rule change moves an account or posts a row, counted once ; the rest of the UC IP payment still passes isCutDebt and settle journals keep their accounts", () => {
  const RULES = {
    "บัญชีใหม่": [ruleFor({ account_code: "1102050101.999" }), 1], "บัญชีใหม่ + เพดาน": [ruleFor({ account_code: "1102050101.999", cap: "700" }), 1],
    "บัญชีเดิม + %": [ruleFor({ debt_pct: "55" }), 1], "กติกาถูกลบ": [{ ...rules, rules: [] }, 1], "กติกาเดิม": [rules, 0],
  };
  const journal = (states) => journalLines(states.map((x) => ({
    month: "2026-10", kind: "settle", source: "stm", account_code: x.account_code, account_name: "", settles_by_stm: true, revenue_code: null, diff_under_code: null, diff_over_code: null, amount: "-100.00", n: 1,
  })));
  for (const at of [0, 1, 2]) for (const [name, [r, skip]] of Object.entries(RULES)) {
    const start = family3(at, PAID);
    const held = new Map();
    const plan = planRecompute(start.map(rsOf), r, new Map(), new Set(), split(50000, 280000), held);
    assert.deepEqual([plan.flatMap((p) => p.entries), plan.map((p) => p.to), held.size, flags(plan)], [[], start.map((x) => x.account_code), 0, [skip, 0, 0]], `${at} ${name}`);
    const after = start.map((x, i) => ({ ...x, account_code: plan[i].to }));
    assert.ok(after.every((x) => isCutDebt({ ...x, settles_by_stm: true })));
    assert.deepEqual(journal(after), journal(start));
    // หนี้ย่อยที่ยังไม่มี เป็น 0 มากไป หรือน้อยไป: ไม่เพิ่ม ลด หรือแยก นับหนึ่งราย
    for (const amounts of [new Map(), split(60000, 280000), split(50000, 70000)]) {
      const p = planRecompute(start.map(rsOf), r, new Map(), new Set(), amounts);
      assert.deepEqual([p.flatMap((x) => x.entries), flags(p)[0]], [[], 1]);
    }
  }
  // กติกาถูกลบ: นับครั้งเดียว แต่ไม่นับเมื่อสิทธิไม่ตั้งลูกหนี้ (พัก) หรือยังไม่ตัด (noRule)
  const noRules = { ...rules, rules: [] }, held = new Map();
  assert.deepEqual(flags(planRecompute(family3(1, { ...PAID }).map((x) => rsOf({ ...x, ...FREE })), noRules, new Map(), new Set(), new Map(), held)), [0, 0, 0]);
  assert.deepEqual(heldOf(held), [["IP", "A1", "no_ar"]]);
  assert.deepEqual(flags(planRecompute([rsOf({ ...ist("A1", 0), ...PAID, ...FREE })], noRules)), [0, 0, 0]); // ยอด 0 จึงไม่พักและไม่นับ
  for (const o of [MANUAL, {}]) assert.deepEqual(flags([planRecompute([rsOf({ ...ist("A1", 100), ...o })], noRules)[0]]), [0, 0, 1]);
  // ปรับด้วยมืออย่างเดียวยังย้ายบัญชีเหมือนเดิม จึงตัด STM UC IP ไม่ได้
  const [main] = planRecompute(family3(2, MANUAL).map(rsOf), RULES["บัญชีใหม่"][0], new Map(), new Set(), split(50000, 280000));
  assert.deepEqual([main.to, isCutDebt({ ...main.state, account_code: main.to, settles_by_stm: true })], ["1102050101.999", false]);
});

test("recomputeView: any failed request (busy, changed, 503, 504, network, unreadable body) drops the old preview and held list, for preview and apply ; only a successful preview can be confirmed", () => {
  const held = { total: 1, items: [] }, body = { held, moves: [] };
  assert.deepEqual([recomputeView(false, body), recomputeView(true, body), recomputeView(false, { held: null })], [{ preview: body, held }, { preview: undefined, held }, { preview: { held: null }, held: null }]);
  for (const apply of [false, true]) assert.deepEqual(recomputeView(apply, null), { preview: undefined, held: null });
  // หน้าเว็บใช้ผลนี้ทุกครั้งก่อนแสดง error ไม่แยกตาม code
  const page = readFileSync(new URL("../../../(app)/admin/ar-accounts/ar-accounts.tsx", import.meta.url), "utf8");
  const [, run] = page.split("function Recompute(")[1].match(/startTransition\(async \(\) => \{([\s\S]*?)\n {4}\}\);/);
  assert.ok(run.indexOf("setPreview(view.preview)") < run.indexOf("if (!body) return") && run.indexOf("setHeld(view.held)") < run.indexOf("if (!body) return") && !run.includes(".code"));
});

test("failed requests: no status, 5xx or an unreadable body may have saved ; a failed preview says nothing is saved, an unsure confirmation never does ; failed runs say when settling is allowed again", () => {
  const E = { error: "ชุดที่ยังไม่เสร็จไม่ถูกบันทึก" };
  for (const [status, body] of [[null, null], [null, undefined], [500, E], [502, null], [503, E], [504, null], [200, null], [409, null]]) assert.ok(mayHaveSaved(status, body), `${status}`);
  for (const status of [400, 401, 403, 409]) assert.ok(!mayHaveSaved(status, E), `${status}`);
  assert.ok(!mayHaveSaved(200, {}));
  const text = recomputeError(true, E.error, true);
  assert.equal(text, 'ไม่ทราบผลการปรับสมุด ระบบอาจบันทึกไปแล้ว ตรวจสมุดลูกหนี้ก่อน แล้วกด "ดูผลก่อนปรับ" ใหม่');
  assert.equal(recomputeError(true, "E", false), 'E · ต้องกด "ดูผลก่อนปรับ" ใหม่ก่อนยืนยัน');
  for (const unsure of [false, true]) assert.equal(recomputeError(false, "E", unsure), 'E · การดูผลไม่บันทึกข้อมูล กด "ดูผลก่อนปรับ" ใหม่');
  // รายราย: ไม่ทราบผลห้ามบอกหรือสื่อว่าไม่ได้บันทึก ; 409 และ 4xx อื่นคงเหตุผลของ server
  const unknown = "ไม่ทราบผลการดึงใหม่ ระบบอาจบันทึกไปแล้ว โหลดหน้าใหม่แล้วตรวจสมุดลูกหนี้ก่อนลองอีกครั้ง";
  for (const [status, body] of [[null, null], [500, { error: "ดึงใหม่ไม่สำเร็จ" }], [502, null], [503, E], [504, null], [200, null], [409, null], [404, null]])
    assert.equal(caseError(body?.error ?? "x", mayHaveSaved(status, body)), unknown, `${status}`);
  for (const status of [400, 401, 404, 409]) assert.equal(caseError("เหตุผลจาก server", mayHaveSaved(status, { error: "เหตุผลจาก server" })), "เหตุผลจาก server");
  assert.equal(failedRunRule("daily"), "ยอดอาจลงไม่ครบ ห้ามตัดหนี้และตัดเหมาจ่ายจนกว่าจะดึงยอดรอบใหม่ที่ครอบวันเดียวกันสำเร็จ");
  assert.equal(failedRunRule("backfill"), "ยอดอาจลงไม่ครบ ห้ามตัดหนี้และตัดเหมาจ่ายจนกว่าจะดึงย้อนหลังเดือนเดียวกันใหม่สำเร็จ");
  // หน้าเว็บส่งสถานะจริงเข้าฟังก์ชันเหล่านี้ และคำตอบ 200 ที่อ่านไม่ได้ไม่ใช่สำเร็จ
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const admin = read("../../../(app)/admin/ar-accounts/ar-accounts.tsx"), ledger = read("../../../(app)/fund/ar-ledger/ar-ledger.tsx");
  const one = read("../../../(app)/fund/_components/case-resync.tsx"), excel = read("../ar-precheck/route.ts");
  assert.ok(["if (!res?.ok || !body) {", "const unsure = mayHaveSaved(res?.status ?? null, body);", "text: caseError(error, unsure)"].every((x) => one.includes(x)));
  assert.ok(excel.includes('{ key: "status_label", header: STATUS_HEAD, width: 20 }')); // หัว Excel บอกว่าสถานะไม่ได้เทียบยอดที่ลงสมุด
  assert.ok(["const unsure = mayHaveSaved(res?.status ?? null, body);", "recomputeError(apply, r.ok ? UNREADABLE : r.error, r.unsure)", "if (!r.ok || !r.body) {", 'r.unsure ? ` · ${failedRunRule("backfill")}`'].every((x) => admin.includes(x)));
  assert.ok(["if (!res?.ok || !body) {", "mayHaveSaved(res?.status ?? null, body)", "{failedRunRule(lastFailed.mode)}", "{failedRunRule(unfinished.mode)}"].every((x) => ledger.includes(x)));
});

test("settled + admit: account stays too, reported as held only (not in settled_skipped) ; manual-only admit still moves ; nothing to reverse = counted as skipped", () => {
  const admitted = new Set([vnOf(1)]);
  const moved = movedTo("1102050101.201", "1102050101.209");
  for (const at of [0, 1]) for (const [o, to] of [[PAID, "1102050101.201"], [MANUAL, "1102050101.209"]]) {
    const fam = (zero) => [mainState(1, zero ? 0 : 70000), crState(1, zero ? 0 : 30000)].map((x, i) => rsOf({ ...x, ...(i === at && o) }));
    const held = new Map();
    const plan = planRecompute(fam(false), moved, new Map(), admitted, new Map(), held);
    assert.deepEqual([plan.flatMap((p) => p.entries), plan.map((p) => p.to), heldOf(held), flags(plan)], [[], [to, "1102050101.216"], [["OP", "1", "admit"]], [0, 0, 0]]);
    const none = new Map();
    const zero = planRecompute(fam(true), moved, new Map(), admitted, new Map(), none);
    assert.deepEqual([zero[0].to, none.size, flags(zero)], [to, 0, [o === PAID ? 1 : 0, 0, 0]]);
  }
});

test("settled family without an account (main or sub-ref): never filled in, reported separately even when held ; untouched and manual-only debts are still filled in", () => {
  for (const nullAt of [0, 1, 2]) for (const at of [0, 1, 2]) {
    const fam = family3(at, PAID).map((x, i) => rsOf(i === nullAt ? { ...x, account_code: null } : x));
    const plan = planRecompute(fam, rules, new Map(), new Set(), split(50000, 280000));
    assert.deepEqual([plan.flatMap((p) => p.entries), plan.map((p) => p.to), plan.filter((p) => p.noAccount).length], [[], fam.map((x) => x.account_code), 1]);
    const held = new Map();
    const free = planRecompute(fam.map((x) => ({ ...x, ...FREE })), rules, new Map(), new Set(), new Map(), held);
    assert.deepEqual([free[nullAt].to, free.filter((p) => p.noAccount).length, heldOf(held)], [null, 1, [["IP", "A1", "no_ar"]]]);
  }
  for (const o of [{}, MANUAL]) {
    const [p] = planRecompute([rsOf({ ...ist("A1", 1521200), account_code: null, ...o })], rules);
    assert.deepEqual([p.to, p.noAccount], ["1102050101.202", false]);
  }
});

test("a settlement on a sub-ref only never changes the main debt's diff (recompute and sync) ; a normal HIS increase or decrease still posts ; unsettled families still follow the rule", () => {
  const pct = ruleFor({ account_code: "1102050101.302", debt_pct: "55" });
  const fam = (at, o) => family3(at, o).map((x, i) => (i ? x : { ...x, diff: -100000, total: x.total - 100000, account_code: "1102050101.302" }));
  for (const at of [0, 1, 2]) {
    const plan = planRecompute(fam(at, PAID).map(rsOf), pct, new Map(), new Set(), new Map());
    assert.deepEqual([plan.flatMap((p) => p.entries), flags(plan)[0]], [[], 1]);
    for (const [uc, n] of [[18512, null], [18612, "100.00"], [18412, "-100.00"]]) {
      const held = new Map();
      const entries = planIpd([ipd("A1", uc)], asMap(...fam(at, PAID)), pct, lensW, lensDay, new Map(), held);
      assert.deepEqual([entries.map((e) => [e.kind, e.ref, e.amount]), held.size], [n ? [["adjust", "A1", n]] : [], 0]);
    }
  }
  for (const o of [{}, MANUAL]) {
    assert.ok(planRecompute(fam(1, o).map(rsOf), pct, new Map(), new Set(), new Map()).some((p) => p.entries.some((e) => e.kind === "diff")));
    assert.ok(planIpd([ipd("A1", 18612)], asMap(...fam(1, o)), pct, lensW, lensDay).some((e) => e.kind === "diff"));
  }
});

// หนี้ 1 = รายที่ตัดแล้ว, หนี้ 2 ไม่ touched (500 บาท) ; คืน CR ของหนี้ 2 และตัวนับของแต่ละขั้น
const vnSteps = (first, cr2, his, r, { amount = 1000, steps = 6, startWith = 0 } = {}) => {
  const vn = vnOf(1), cr = new Map([[vn, his]]);
  let st = asMap(...first.map((x) => ({ ...x, vn })), mainState(2, 50000 - cr2, { vn }), ...(cr2 ? [crState(2, cr2, { vn })] : []));
  const before = balancesOf(st);
  const out = [];
  for (let i = startWith; i < startWith + steps; i++) {
    const counts = {};
    let entries, kept;
    if (i % 2) {
      const [next, plan] = recomputed(st, r, cr);
      [entries, kept] = [plan.flatMap((p) => p.entries), plan.filter((p) => p.settledSkip).length];
      st = next;
    } else {
      entries = planOpd([debt(1, amount, { ...cup, vn }), debt(2, 500, { ...cup, vn })], st, r, "2026-12-01", cr, counts, new Map());
      kept = counts.opd_split_kept ?? 0;
      st = applied(st, entries);
    }
    out.push({ n: entries.length, kept, cr2: st.get("2:CR")?.balance ?? 0 });
  }
  for (const ref of ["1", "1:CR"]) if (before[ref] !== undefined) assert.equal(st.get(ref).balance, before[ref]);
  assert.equal(st.get("1").account_code, first[0].account_code);
  return out;
};

test("crClaim: a settled debt uses its stored account and cancelled state only, so sync and recompute give the other debt of the VN the same CR, whatever the new rule or the order", () => {
  const to203 = movedTo("1102050101.201", "1102050101.203");
  const only1 = { ...rules, pttypes: new Map([...rules.pttypes, ["90", "NEW"]]), rights: [...rights, { code: "NEW", name: "", main_hcode: null, books_ar: true }], rules: [...rules.rules, rule("NEW", "OP", "any", "1102050101.203")] };
  const main = (o) => mainState(1, 70000, o), sub1 = (o) => crState(1, 30000, o);
  for (const startWith of [0, 1]) for (const cr2 of [0, 20000]) {
    const run = (first, his, r = only1, o = {}) => vnSteps(first, cr2, his, r, { startWith, ...o });
    const stable = (out, want, kept) => {
      assert.ok(out.slice(1).every((x) => x.n === 0), JSON.stringify(out));
      assert.deepEqual([...new Set(out.map((x) => x.cr2))], [want], JSON.stringify(out));
      if (kept !== undefined) assert.ok(out.every((x) => x.kept === kept), JSON.stringify(out));
    };
    // ตัวอย่าง: .201 ในสมุด CR 300 HOSxP 500 ; กติกาให้หนี้ 1 ไป .203 หรือกติกาเดิม หนี้ 2 ได้ 0 เท่ากัน (W7) และส่วนที่แยกไม่ได้นับทุกครั้ง
    for (const pt of [{ pttype: "90" }, {}]) for (const onSub of [false, true])
      stable(run([main({ ...pt, ...(!onSub && PAID) }), sub1({ ...pt, ...(onSub && PAID) })], 50000), 0, 1);
    // กติกาของ .201 ทั้งกลุ่มย้ายไป .203: หนี้ 2 (ไม่ touched) ออกจาก .201 จึงไม่มี CR
    assert.deepEqual(new Set(run([main(PAID), sub1()], 50000, to203).slice(1).map((x) => x.cr2)), new Set([0]));
    for (const pt of [{ pttype: "90" }, {}]) {
      // ไม่ใช่ .201 ในสมุด หรือไม่มีบัญชี: ไม่มี :CR = ไม่กันและไม่รับ หนี้ 2 ได้ทั้งหมด ; มี :CR = กันเต็มยอด หนี้ 2 ได้ที่เหลือ
      for (const account_code of ["1102050101.203", null]) {
        stable(run([mainState(1, 100000, { ...pt, ...PAID, account_code })], 50000), 50000);
        stable(run([main({ ...pt, ...PAID, account_code }), sub1(pt)], 50000), 20000);
      }
      // .201 ในสมุดแต่ไม่มี :CR: รับเฉพาะที่หนี้ 2 รับไม่หมด และไม่ลง
      stable(run([mainState(1, 100000, { ...pt, ...PAID })], 30000), 30000, pt.pttype ? undefined : 0); // กติกาใหม่ = recompute นับเพราะบัญชีต่าง
      // ยกเลิกแล้ว: CR เป็น 0 ไม่กัน ; CR ยังมียอด กันไว้แต่ไม่รับเพิ่ม (เหมือนเดิม)
      stable(run([mainState(1, 0, { ...pt, ...PAID, cancelled: true }), crState(1, 0, { ...pt, cancelled: true })], 30000), 30000);
      stable(run([mainState(1, 0, { ...pt, ...PAID, cancelled: true }), crState(1, 10000, pt)], 30000), 20000);
      // รายที่ตัดแล้วถูกพักใน sync (ยอด 0 หรือลดจนติดลบ): sync ใช้ยอดในสมุดเหมือน recompute
      for (const amount of [0, 100]) stable(run([main({ ...pt, ...PAID, total: 0 }), sub1(pt)], 50000, only1, { amount }), 0);
    }
  }
});

// ---- ผู้ประกันตนคนพิการ (D1): กลุ่ม SSI -> .307 (migration 202612231000 ; การเงิน 23 ธ.ค. 2569) ----
test("D1 moves to .307 in recompute (.201 + :CR, .203 + cap diff, .216, .202 + :CR/:LENS): family totals unchanged, sub-refs at 0, idempotent, sync agrees ; settled family frozen", () => {
  const A307 = "1102050101.307";
  const d1Rules = {
    ...rules,
    rights: [...rights, { code: "SSI", name: "SSI", main_hcode: null, books_ar: true }],
    pttypes: new Map([...rules.pttypes, ["D1", "SSI"]]),
    rules: [...rules.rules, rule("SSI", "OP", "any", A307), rule("SSI", "IP", "any", A307)],
  };
  const d1 = { pttype: "D1" };
  const ipD1 = { ...ist("A1", 1000000), ...d1 };
  const states = asMap(
    mainState(1, 70000, d1), crState(1, 30000, d1), // .201 แยก CR
    state("2", 90000, { ...uc, ...d1, account_code: "1102050101.203", diff: -20000, total: 70000 }), // เพดาน 700
    state("3", 40000, { ...cup, ...d1, hospmain: "10676", hospmain_chwpart: "64", vn: vnOf(3), account_code: "1102050101.216" }),
    mainState(4, 20000, { ...d1 }), crState(4, 0, { ...d1, total: -30000, settled: true, touched: true }), // :CR ตัดด้วย STM แล้ว
    ipD1, sub("A1:CR", 50000, d1), sub("A1:LENS", 280000, d1),
    mainState(5, 60000), // สิทธิอื่นไม่ถูกย้าย
  );
  const cr = new Map([[vnOf(1), 30000]]), ipCr = split(50000, 280000);
  const [after, plan] = recomputed(states, d1Rules, cr, ipCr);
  const at = (ref) => [after.get(ref).account_code, after.get(ref).balance, after.get(ref).diff];
  assert.deepEqual(["1", "1:CR", "2", "3", "A1", "A1:CR", "A1:LENS", "5"].map((r) => [r, ...at(r)]), [
    ["1", A307, 100000, 0], ["1:CR", "1102050101.216", 0, 0], ["2", A307, 90000, 0], ["3", A307, 40000, 0],
    ["A1", A307, 1330000, 0], ["A1:CR", "1102050101.217", 0, 0], ["A1:LENS", "1102050101.217", 0, 0], ["5", "1102050101.201", 60000, 0],
  ]);
  assert.equal(totalOf(after), totalOf(states));
  // เหมาจ่ายตัดเฉพาะบัญชี .201/.209/.701 และ OP ANYWHERE : ไม่มีหนี้ D1 ที่ยังไม่ตัดเหลือในบัญชีเหล่านั้น
  assert.deepEqual([...after.values()].filter((s) => s.pttype === "D1" && s.balance && s.account_code !== A307).map((s) => s.ref), ["4"]);
  // หนี้ที่ :CR ตัดไปแล้วคงทุก ref จนกว่าจะแก้แถวที่ตัดผิด
  assert.deepEqual(["4", "4:CR"].map((r) => at(r).slice(0, 2)), [["1102050101.201", 20000], ["1102050101.216", 0]]);
  assert.equal(plan.filter((p) => p.settledSkip).length, 1);
  assert.deepEqual(recomputed(after, d1Rules, cr, ipCr)[1].flatMap((p) => p.entries), []);
  // ดึงยอดหลังปรับแล้ว: ไม่มีแถวเพิ่ม ; หนี้ D1 ใหม่ลง .307 เต็มยอด ไม่แยก CR/เลนส์
  const today = "2026-12-24";
  assert.deepEqual(planOpd([debt(1, 1000, { ...cup, ...d1 })], after, d1Rules, today, cr), []);
  assert.deepEqual(brief(planOpd([debt(6, 1000, { ...cup, ...d1 })], new Map(), d1Rules, today, new Map([[vnOf(6), 30000]]))), [["set", "6", A307, "1000.00", "2025-10-02"]]);
  assert.deepEqual(brief(planIpd([ipd("A1", 13300, d1)], new Map(), d1Rules, today, undefined, ipCr)).map((e) => e.slice(0, 4)), [["set", "A1", A307, "13300.00"]]);
});
