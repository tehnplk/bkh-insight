// รัน: node --test src/app/api/fund/ar-trial-balance/trial-balance.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// trial-balance.ts import "../ar-journal/journal" แบบไม่มีนามสกุล (ตามที่ Next/TS ต้องการ) จึงเติม .ts ให้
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
const { fiscalStart, loadTrialBalance, snapshotChanges, trialBalance, RETAINED_NAME } = await import("./trial-balance.ts");

const AR = "1102050101.202", REV = "4301020105.202", UNDER = "4301020105.231", OVER = "4301020105.232";
const g = (bucket, kind, amount, o = {}) => ({
  bucket, account_code: AR, account_name: "UC-IP", kind, revenue_code: REV, diff_under_code: UNDER, diff_over_code: OVER, n: 1, amount, ...o,
});
const allKinds = (bucket) => [g(bucket, "set", "1000"), g(bucket, "cancel", "-100"), g(bucket, "settle", "-700"), g(bucket, "diff", "-50"), g(bucket, "diff", "20")];
const row = (tb, type, code) => tb.rows.find((r) => r.type === type && r.code === code);

test("Dr = Cr for opening, period and closing when every kind is in every bucket", () => {
  const tb = trialBalance(["prior", "ytd", "month"].flatMap(allKinds));
  const t = tb.totals;
  assert.equal(t.opening_dr, t.opening_cr);
  assert.equal(t.dr, t.cr);
  assert.equal(t.closing_dr, t.closing_cr);
  assert.equal(t.dr, 1000 + 100 + 700 + 50 + 20);
  // ลูกหนี้: แต่ละ bucket สุทธิ 1000 − 100 − 700 − 50 + 20 = 170
  assert.deepEqual(row(tb, "ar", AR), { type: "ar", code: AR, name: "UC-IP", opening_dr: 340, opening_cr: null, dr: 1020, cr: 850, closing_dr: 510, closing_cr: null });
  assert.equal(tb.missing, 0);
});

test("fiscal year close: nominal opening is ytd only, prior goes to the retained row", () => {
  const tb = trialBalance([g("prior", "set", "1000"), g("prior", "settle", "-600"), g("ytd", "set", "200"), g("month", "set", "50")]);
  assert.deepEqual(row(tb, "revenue", REV), { type: "revenue", code: REV, name: "รายได้", opening_dr: null, opening_cr: 200, dr: 0, cr: 50, closing_dr: null, closing_cr: 250 });
  const retained = row(tb, "retained", null);
  assert.equal(retained.name, RETAINED_NAME);
  assert.deepEqual([retained.opening_cr, retained.closing_cr, retained.dr, retained.cr], [1000, 1000, 0, 0]);
  // บัญชีจริงยกมาสะสมข้ามปี
  assert.equal(row(tb, "ar", AR).opening_dr, 1000 - 600 + 200);
  assert.equal(row(tb, "cash", null).opening_dr, 600);
  assert.equal(tb.totals.opening_dr, tb.totals.opening_cr);
  assert.equal(tb.rows.at(-1).type, "retained");
});

test("October has no ytd: fiscalStart is the month itself", () => {
  assert.equal(fiscalStart("2025-10"), "2025-10-01");
  assert.equal(fiscalStart("2026-09"), "2025-10-01");
  assert.equal(fiscalStart("2026-01"), "2025-10-01");
  const tb = trialBalance([g("prior", "set", "500"), g("month", "set", "10")]);
  assert.equal(row(tb, "revenue", REV).opening_cr, null);
  assert.equal(row(tb, "revenue", REV).closing_cr, 10);
});

test("negative opening balance sits on the credit side", () => {
  const tb = trialBalance([g("ytd", "set", "100"), g("ytd", "settle", "-150")]);
  const ar = row(tb, "ar", AR);
  assert.deepEqual([ar.opening_dr, ar.opening_cr, ar.closing_dr, ar.closing_cr], [null, 50, null, 50]);
});

test("missing codes are listed per type, cash is not counted", () => {
  const tb = trialBalance([
    g("month", "set", "100", { revenue_code: null }),
    g("month", "diff", "-10", { diff_under_code: null }),
    g("month", "settle", "-50"),
    g("month", "set", "5", { account_code: null, account_name: null, revenue_code: null }),
  ]);
  assert.deepEqual(tb.rows.map((r) => [r.type, r.code]), [["ar", AR], ["ar", null], ["cash", null], ["revenue", null], ["diff_under", null]]);
  assert.equal(row(tb, "revenue", null).cr, 105);
  assert.equal(tb.missing, 3);
});

test("snapshotChanges counts changed, added and removed accounts", () => {
  const snap = JSON.parse(JSON.stringify(trialBalance(allKinds("month"))));
  assert.equal(snapshotChanges(trialBalance(allKinds("month")), snap), 0);
  // บัญชีรายได้ของลูกหนี้ถูกแก้หลังปิด: REV หาย, รหัสใหม่เพิ่ม
  const moved = trialBalance(allKinds("month").map((x) => ({ ...x, revenue_code: "4301020105.299" })));
  assert.equal(snapshotChanges(moved, snap), 2);
  const changed = trialBalance([...allKinds("month"), g("month", "set", "1")]);
  assert.equal(snapshotChanges(changed, snap), 2); // ลูกหนี้ + รายได้
});

test("เงินรับล่วงหน้า (fwf) เป็นบัญชีงบดุล ยกมาข้ามปีงบ ไม่เข้าผลสะสมปีงบก่อน", () => {
  const tb = trialBalance([g("prior", "set", "1000"), g("prior", "settle", "-600", { source: "fwf" }), g("month", "settle", "-100", { source: "fwf" })]);
  assert.deepEqual(row(tb, "pool", "2103010103.502"), {
    type: "pool", code: "2103010103.502", name: "รายได้ค่ารักษาแรงงานต่างด้าวรับล่วงหน้า", opening_dr: 600, opening_cr: null, dr: 100, cr: 0, closing_dr: 700, closing_cr: null,
  });
  assert.equal(tb.totals.closing_dr, tb.totals.closing_cr);
});

test("เหมาจ่าย: เงินโอนเข้า .214 กับ settle ของ capitation หักกันในแถวรายได้เดียว ส่วนต่างลง .229 ; Dr = Cr", () => {
  const cap = { account_code: "1102050101.201", revenue_code: "4301020105.201", diff_under_code: null, diff_over_code: null, source: "capitation", clear_code: "4301020105.214", clear_short_code: "4301020105.229" };
  const tb = trialBalance([
    g("month", "set", "1500", cap),
    g("month", "transfer", "-1000", { account_code: "4301020105.214", account_name: null, revenue_code: null, diff_under_code: null, diff_over_code: null, source: "transfer" }),
    g("month", "settle", "-900", cap),
    g("month", "diff", "-600", cap),
  ]);
  assert.deepEqual([row(tb, "revenue", "4301020105.214").dr, row(tb, "revenue", "4301020105.214").cr, row(tb, "revenue", "4301020105.214").closing_cr], [900, 1000, 100]);
  assert.equal(row(tb, "diff_under", "4301020105.229").closing_dr, 600);
  assert.equal(row(tb, "ar", "1102050101.201").closing_dr, null);
  assert.equal(tb.totals.closing_dr, tb.totals.closing_cr);
  assert.equal(tb.missing, 0);
});

test("เงินโอนเข้าลูกหนี้ settles_by_stm ไม่ลงบัญชี: ลูกหนี้คงเหลือ = ตั้งหนี้ − STM settle ไม่หักซ้ำ ; เงินฝากเท่ายอด STM", () => {
  const t = { account_name: null, revenue_code: null, diff_under_code: null, diff_over_code: null, source: "transfer" };
  const tb = trialBalance([
    g("month", "set", "1000"),
    g("month", "settle", "-700"),
    g("month", "transfer", "-700", { ...t, settles_by_stm: true }),
    g("month", "transfer", "-50", { ...t, account_code: "4301020105.214" }),
  ]);
  assert.equal(row(tb, "ar", AR).closing_dr, 300);
  assert.equal(row(tb, "cash", null).closing_dr, 750);
  assert.equal(row(tb, "revenue", "4301020105.214").closing_cr, 50);
  assert.equal(tb.totals.closing_dr, tb.totals.closing_cr);
});

test("เงินโอนงบปีก่อน (equity 3102010102.201) เป็นบัญชีงบดุล ยกมาข้ามปีงบ ไม่เข้าผลสะสมปีงบก่อน ; เรียงก่อนแถว retained", () => {
  const t = { account_code: "3102010102.201", account_name: null, revenue_code: null, diff_under_code: null, diff_over_code: null, source: "transfer" };
  const tb = trialBalance([g("prior", "set", "1000"), g("prior", "transfer", "-300", t), g("month", "transfer", "-200", t)]);
  assert.deepEqual(row(tb, "equity", "3102010102.201"), {
    type: "equity", code: "3102010102.201", name: "กำไร/ขาดทุนสะสมจากข้อผิดพลาดเงินกองทุน UC ปีก่อน", opening_dr: null, opening_cr: 300, dr: 0, cr: 200, closing_dr: null, closing_cr: 500,
  });
  const types = tb.rows.map((r) => r.type);
  assert.ok(types.indexOf("equity") < types.indexOf("retained"));
  assert.equal(tb.totals.closing_dr, tb.totals.closing_cr);
  assert.equal(tb.missing, 0);
});

test("ส่วนต่างหนี้ปีงบก่อน (prior_year) ลง equity ยกมาข้ามปีงบ ไม่เข้าผลสะสมปีงบก่อน (UC 3102010102.201, อื่น .102) ; Dr = Cr", () => {
  const p = { source: "stm", prior_year: true };
  const tb = trialBalance([
    g("prior", "set", "1000"), g("ytd", "settle", "-700"), g("ytd", "diff", "-300", p), g("month", "diff", "-20", { source: "stm" }),
    g("prior", "set", "50", { account_code: "1102050102.801" }), g("ytd", "diff", "-50", { ...p, account_code: "1102050102.801" }),
  ]);
  assert.equal(row(tb, "equity", "3102010102.201").opening_dr, 300);
  assert.equal(row(tb, "equity", "3102010102.201").closing_dr, 300);
  assert.equal(row(tb, "equity", "3102010102.102").closing_dr, 50);
  assert.equal(row(tb, "diff_under", UNDER).dr, 20);
  assert.equal(tb.rows.filter((r) => r.type === "retained").length, 1); // แค่รายได้ตั้งหนี้ปีก่อน
  assert.equal(tb.totals.opening_dr, tb.totals.opening_cr);
  assert.equal(tb.totals.closing_dr, tb.totals.closing_cr);
});

const deduction = (bucket, amount) =>
  g(bucket, "deduction", amount, { account_code: null, account_name: null, revenue_code: null, diff_under_code: null, diff_over_code: null, source: "stm" });

test("ส่วนปรับลดค่าแรง (4301020105.265): เงินฝากเหลือยอดโอนสุทธิ ลูกหนี้ไม่เปลี่ยน ; ปิดเข้าผลสะสมปีงบก่อนทุก 1 ต.ค. ; Dr = Cr", () => {
  const D = "4301020105.265";
  const base = [g("month", "set", "8000000"), g("month", "settle", "-6121061.38", { source: "stm" })];
  const tb = trialBalance([...base, deduction("month", "1118527.00")]);
  assert.equal(row(tb, "cash", null).closing_dr, 5002534.38);
  assert.equal(row(tb, "diff_under", D).closing_dr, 1118527);
  assert.deepEqual(row(tb, "ar", AR), row(trialBalance(base), "ar", AR));
  assert.equal(tb.totals.dr, tb.totals.cr);
  assert.equal(tb.totals.closing_dr, tb.totals.closing_cr);
  assert.equal(tb.missing, 0);

  const next = trialBalance([deduction("prior", "100"), deduction("ytd", "30"), deduction("month", "5")]);
  const { opening_dr, dr, closing_dr } = row(next, "diff_under", D);
  assert.deepEqual([opening_dr, dr, closing_dr], [30, 5, 35]);
  assert.equal(row(next, "retained", null).closing_dr, 100);
  assert.equal(row(next, "cash", null).closing_cr, 135);
  assert.equal(next.totals.opening_dr, next.totals.opening_cr);
  assert.equal(next.totals.closing_dr, next.totals.closing_cr);
});

test("loadTrialBalance รวมยอด deduction (ใช้ทั้งหน้างบทดลองและ snapshot ตอนปิดงวด) ; error 42703 ของ query ใดก็ไม่ถูกกลืน", async () => {
  const calls = [];
  const query = async (sql, params) => {
    calls.push(params);
    return sql.includes("ar_settle_batch") ? [deduction("month", "10")] : [];
  };
  const tb = await loadTrialBalance(query, "2026-11", "2026-11-30");
  assert.equal(row(tb, "diff_under", "4301020105.265").dr, 10);
  assert.deepEqual(calls, Array(4).fill(["2026-10-01", "2026-11-01", "2026-11-30"]));
  for (const table of ["ar_settle_batch", "FROM ar_ledger l", "FROM ar_transfer", "FROM fwf_card_release"]) {
    const broken = async (sql) => {
      if (sql.includes(table)) throw Object.assign(new Error(table), { code: "42703" });
      return [];
    };
    await assert.rejects(loadTrialBalance(broken, "2026-11", "2026-11-30"), { code: "42703" });
  }
});

test("เงินเรียกคืน UC IP (.231) รวมแถวเดียวกับส่วนต่างของ .202 และปิดเข้าผลสะสมปีงบก่อนเหมือนกัน", () => {
  const recall = (bucket, amount) => g(bucket, "transfer", amount, { account_code: UNDER, account_name: null, revenue_code: null, diff_under_code: null, diff_over_code: null, source: "transfer" });
  const tb = trialBalance([recall("prior", "7"), g("month", "diff", "-50", { source: "stm" }), recall("month", "20529.31")]);
  assert.deepEqual(tb.rows.filter((r) => r.code === UNDER).map((r) => [r.type, r.name, r.opening_dr, r.dr, r.closing_dr]), [["diff_under", "ส่วนต่างค่ารักษาที่สูงกว่าข้อตกลง", null, 20579.31, 20579.31]]);
  assert.equal(row(tb, "retained", null).closing_dr, 7);
  assert.equal(row(tb, "cash", null).closing_cr, 20536.31);
  assert.equal(tb.totals.closing_dr, tb.totals.closing_cr);
});

test("loadTrialBalance รวมโอนบัตรต่างด้าวหมดอายุ (release): .502 ลดตามยอด Cr .503/.504 ตาม op_pct เงินฝาก .101 Dr / .102 Cr ; Dr = Cr", async () => {
  const release = { bucket: "month", account_code: null, account_name: null, kind: "release", source: "fwf", revenue_code: null, diff_under_code: null, diff_over_code: null, op_pct: "60", n: 1, amount: "1000" };
  const query = async (sql) => (sql.includes("FROM fwf_card_release") ? [release] : []);
  const tb = await loadTrialBalance(query, "2026-11", "2026-11-30");
  const at = (code) => tb.rows.find((r) => r.code === code);
  assert.deepEqual([at("2103010103.502").dr, at("2103010103.502").closing_dr], [1000, 1000]);
  assert.equal(at("4301020106.503").cr, 600);
  assert.equal(at("4301020106.504").cr, 400);
  assert.equal(at("1101030102.101").dr, 1000);
  assert.equal(at("1101030102.102").cr, 1000);
  assert.equal(tb.totals.dr, tb.totals.cr);
  assert.equal(tb.missing, 0);
});

test("หน่วยงานชำระหนี้ (ตั้ง ยกเลิกที่ลงผิด กลับยกเลิก รับชำระจากใบเสร็จ): ลูกหนี้ .106 เหลือ 0 รายได้อยู่ครบ เงินเข้าเท่าใบเสร็จ และสมดุล", () => {
  const a = { account_code: "1102050102.106", account_name: "ชำระเงิน OP", revenue_code: "4301020104.106", diff_under_code: null, diff_over_code: null };
  const tb = trialBalance([
    g("ytd", "set", "3079", { ...a, source: "rcpt_debt" }),
    g("month", "cancel", "-3079", { ...a, source: "rcpt_debt" }),
    g("month", "reverse", "3079", { ...a, source: "rcpt_debt" }),
    g("month", "settle", "-3079", { ...a, source: "arrears" }),
  ]);
  const t = tb.totals;
  assert.deepEqual([t.opening_dr, t.dr, t.closing_dr], [t.opening_cr, t.cr, t.closing_cr]);
  const net = (type, code) => { const r = row(tb, type, code); return (r.closing_dr ?? 0) - (r.closing_cr ?? 0); };
  assert.deepEqual([net("ar", a.account_code), net("revenue", a.revenue_code), net("cash", null)], [0, -3079, 3079]);
});
