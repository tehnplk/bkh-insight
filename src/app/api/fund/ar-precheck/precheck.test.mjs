// รัน: node --test src/app/api/fund/ar-precheck/precheck.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// precheck.ts import ไฟล์ข้างเคียงแบบไม่มีนามสกุล (ตามที่ Next/TS ต้องการ) จึงเติม .ts ให้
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
const { DEBT_LABEL, MAX_STALE_VNS, buildRows, isMismatch, isStaleSlip, lockOverdue, matches, parseStaleVns, planStaleSlip, lockLabel, sortRows, statusText, summarize } = await import("./precheck.ts");

const src = (key, extra = {}) => ({
  key, vn: key, an: null, hn: `hn${key}`, patient_name: `name ${key}`, date: "2026-11-01", regdate: null,
  pttype: "89", pttype_name: "UC", fund: "UCS", fund_name: "สิทธิหลักประกันสุขภาพ",
  has_stat: 1, income: "100.00", paid_money: "40.00", rcpt_money: "40.00", uc_money: "60.00",
  debt_amount: "60.00", finance_lock: "Y", ...extra,
});
const rx = (key, rx_total = "100.00", rx_pay = "40.00", rx_debt = "60.00") => ({ key, n_items: "3", rx_total, rx_pay, rx_debt });
const TODAY = "2026-11-18"; // พ.
const statusOf = (type, s, r = [rx(s.key)]) => buildRows(type, [s], r, [], TODAY)[0].status;

test("OPD status order: no_stat > total > split > debt > unpaid > ok", () => {
  assert.equal(statusOf("opd", src("1", { has_stat: 0, income: null })), "no_stat");
  // ไม่มีข้อมูลสรุปนำหน้าแม้ยอดอื่นจะไม่ตรงด้วย
  assert.equal(statusOf("opd", src("1", { has_stat: 0, income: null }), [rx("1", "999")]), "no_stat");
  assert.equal(statusOf("opd", src("1", { debt_amount: null }), [rx("1", "99.99")]), "total");
  assert.equal(statusOf("opd", src("1", { debt_amount: null }), [rx("1", "100", "50", "50")]), "split");
  // ใบลูกหนี้มากกว่ารายการลูกหนี้ (paidst 02)
  assert.equal(statusOf("opd", src("1", { debt_amount: "70" })), "debt");
  assert.equal(statusOf("opd", src("1", { rcpt_money: "10" })), "unpaid");
  assert.equal(statusOf("opd", src("1")), "ok");
  // ไม่มีรายการในใบสั่งยา = ยอด 0
  assert.equal(statusOf("opd", src("1", { income: "0", paid_money: "0", rcpt_money: "0", uc_money: "0", debt_amount: null }), []), "ok");
  // ไม่มีใบลูกหนี้ (0) แต่มีรายการลูกหนี้ 60
  assert.equal(statusOf("opd", src("1", { debt_amount: null })), "keyed_after");
  assert.equal(statusOf("opd", src("1"), []), "total");
});

test("IPD ปีงบ 2570: ยอดที่ต้องตั้งหนี้ = uc_money เมื่อ lock, ไม่ lock = 0 และสถานะ unlocked", () => {
  const [locked, open] = buildRows("ipd", [src("A", { an: "A", finance_lock: "Y" }), src("B", { an: "B", finance_lock: "N" })], [rx("A"), rx("B")], [], TODAY);
  assert.deepEqual([locked.debt, locked.diff_debt, locked.status], [60, 0, "ok"]);
  assert.deepEqual([open.debt, open.diff_debt, open.status], [0, 60, "unlocked"]);
  // split มาก่อน unlocked
  assert.equal(statusOf("ipd", src("C", { an: "C", finance_lock: "N" }), [rx("C", "100", "41", "59")]), "split");
  assert.equal(statusOf("ipd", src("D", { an: "D", finance_lock: "Y", rcpt_money: "0" })), "unpaid");
});

test("IPD ปีงบ 2569 ตั้งหนี้ตามวันจำหน่ายไม่รอ lock ; ตั้งแต่ 1 ต.ค. 2569 ต้อง lock ; ข้อที่ตรวจก่อนยังใช้ และแสดง lock จริง", () => {
  const ip = (date, finance_lock, extra = {}) => src("A", { vn: null, an: "A", date, finance_lock, debt_amount: null, ...extra });
  const row = (s, r = [rx("A")]) => buildRows("ipd", [s], r, [], TODAY)[0];
  const brief = (s) => { const r = row(s); return [r.debt, r.diff_debt, r.status, lockLabel(r.finance_lock)]; };
  for (const lock of ["N", null]) {
    assert.deepEqual(brief(ip("2026-09-30", lock)), [60, 0, "ok", "ยังไม่ล็อก"]);
    assert.deepEqual(brief(ip("2026-10-01", lock)), [0, 60, "unlocked", "ยังไม่ล็อก"]);
  }
  for (const date of ["2026-09-30", "2026-10-01"]) assert.deepEqual(brief(ip(date, "Y")), [60, 0, "ok", "ล็อกแล้ว"]);
  assert.equal(row(ip("2026-09-30", "N", { has_stat: 0 })).status, "no_stat");
  assert.equal(row(ip("2026-09-30", "N"), [rx("A", "99")]).status, "total");
  assert.equal(row(ip("2026-09-30", "N"), [rx("A", "100", "41", "59")]).status, "split");
  assert.equal(row(ip("2026-09-30", "N", { rcpt_money: "0" })).status, "unpaid");
  // OPD ไม่ใช้กติกานี้
  assert.equal(statusOf("opd", src("1", { date: "2026-09-30", finance_lock: "N" })), "overdue_lock");
  const { total } = summarize(buildRows("ipd", [ip("2026-09-30", "N"), { ...ip("2026-10-01", "N"), key: "B" }], [rx("A"), rx("B")], [], TODAY));
  assert.deepEqual([total.debt, total.diff_debt, total.mismatch], [60, 60, 1]);
  assert.deepEqual(DEBT_LABEL, { opd: "ตั้งหนี้แล้ว", ipd: "ยอดที่ต้องตั้งหนี้" });
});

test("compare in satang: 0.1 + 0.2 equals 0.3", () => {
  const s = src("1", { income: "0.3", paid_money: "0.3", rcpt_money: "0.3", uc_money: "0", debt_amount: null });
  const [r] = buildRows("opd", [s], [{ key: "1", n_items: 2, rx_total: 0.1 + 0.2, rx_pay: 0.1 + 0.2, rx_debt: 0 }], [], TODAY);
  assert.equal(r.status, "ok");
  assert.equal(r.diff_total, 0);
});

test("ledger: string → number, missing = 0, insight failed = null everywhere", () => {
  const rows = buildRows("opd", [src("1"), src("2")], [rx("1"), rx("2")], [{ key: "1", booked: "60.00" }], TODAY);
  assert.deepEqual(rows.map((r) => r.booked), [60, 0]);
  assert.equal(summarize(rows).total.booked, 60);
  const failed = buildRows("opd", [src("1")], [rx("1")], null, TODAY);
  assert.equal(failed[0].booked, null);
  assert.equal(summarize(failed).total.booked, null);
});

test("summary totals and per-fund groups", () => {
  const rows = buildRows(
    "opd",
    [src("1"), src("2", { rcpt_money: "0" }), src("3", { fund: "OFC", fund_name: "ข้าราชการ", income: "50.10" })],
    [rx("1"), rx("2"), rx("3", "50.20", "0.10", "50.10")],
    [{ key: "1", booked: "60" }],
    TODAY,
  );
  const { total, funds } = summarize(rows);
  assert.equal(total.count, 3);
  assert.equal(total.rx_total, 250.2);
  assert.equal(total.income, 250.1);
  assert.equal(total.rcpt_money, 80);
  assert.equal(total.mismatch, 2);
  assert.equal(total.diff_total, 0.1);
  assert.deepEqual(funds.map((f) => [f.fund, f.count, f.mismatch, f.uc_money]), [["UCS", 2, 1, 120], ["OFC", 1, 1, 60]]);
});

test("OPD admitted visit keeps AN, search and sort by admit", () => {
  const rows = buildRows("opd", [src("1", { an: "690000001" }), src("2")], [], [], TODAY);
  assert.deepEqual(rows.map((r) => r.admit), ["yes", "no"]);
  assert.ok(matches(rows[0], "690000001") && matches(rows[1], "hn2") && !matches(rows[1], "6900"));
  assert.deepEqual(sortRows([...rows], "admit", "desc").map((r) => r.key), ["1", "2"]);
  assert.deepEqual(sortRows([...rows], "admit", "asc").map((r) => r.key), ["1", "2"]);
});

test("OPD admitted: ใบลูกหนี้ค้างเมื่อมีใบแต่รายการย้ายไป AN หมด ไม่งั้นตรวจที่ผู้ป่วยใน", () => {
  const admitted = (extra) => src("1", { an: "690000001", ...extra });
  // ยังค้างในสมุด = stale_slip ; ไม่มีในสมุด (ar-sync ไม่ตั้งหนี้ visit ที่ admit) = stale_fixed
  assert.equal(buildRows("opd", [admitted({ debt_amount: "50" })], [], [{ key: "1", booked: "50", balance: "50" }], TODAY)[0].status, "stale_slip");
  assert.equal(statusOf("opd", admitted({ debt_amount: "50" }), []), "stale_fixed");
  assert.equal(statusOf("opd", admitted({ debt_amount: null }), []), "admitted");
  // ยังมีรายการที่ vn = ตรวจที่ผู้ป่วยใน แม้ยอดไม่ตรง ; admit นำหน้าการล็อก
  assert.equal(statusOf("opd", admitted({ finance_lock: null }), [rx("1", "999")]), "admitted");
  // ไม่มีข้อมูลสรุปยังนำหน้า
  assert.equal(statusOf("opd", admitted({ has_stat: 0 }), []), "no_stat");
  assert.ok(isMismatch("stale_slip") && !isMismatch("admitted"));
});

test("lockOverdue: เกิน 3 วันทำการ (จ.-ศ.) หลังวันรับบริการ", () => {
  // ศ. 13 พ.ย. 2569: จ. 16, อ. 17, พ. 18 = 3 ยังไม่เกิน ; พฤ. 19 = 4 เกิน
  assert.equal(lockOverdue("2026-11-13", "2026-11-18"), false);
  assert.equal(lockOverdue("2026-11-13", "2026-11-19"), true);
  // เสาร์-อาทิตย์ไม่นับ
  assert.equal(lockOverdue("2026-11-13", "2026-11-15"), false);
  assert.equal(lockOverdue("2026-11-18", "2026-11-18"), false);
  assert.equal(lockOverdue("2026-01-01", "2026-11-18"), true);
});

test("OPD ยังไม่ล็อก: ภายใน 3 วันทำการ = รอ, เกิน = ค้างล็อก (NULL และ N เหมือนกัน)", () => {
  assert.equal(statusOf("opd", src("1", { date: "2026-11-13", finance_lock: null })), "pending_lock");
  assert.equal(statusOf("opd", src("1", { date: "2026-11-13", finance_lock: "N" }), [rx("1", "999")]), "pending_lock");
  assert.equal(statusOf("opd", src("1", { date: "2026-11-12", finance_lock: "N" })), "overdue_lock");
  assert.ok(isMismatch("overdue_lock") && !isMismatch("pending_lock"));
});

test("OPD ล็อกแล้ว: ใบลูกหนี้ตรงรายการแต่ vn_stat ค้าง / คีย์รายการหลังออกใบ", () => {
  // rx_debt 60, ใบ 60, vn_stat.uc_money 50 (ค้าง)
  assert.equal(statusOf("opd", src("1", { uc_money: "50", paid_money: "50", rcpt_money: "50" })), "stale_stat");
  // ใบ 50 น้อยกว่ารายการลูกหนี้ 60
  assert.equal(statusOf("opd", src("1", { debt_amount: "50" })), "keyed_after");
  // ค่าใช้จ่ายไม่ตรงนำหน้า
  assert.equal(statusOf("opd", src("1", { uc_money: "50" }), [rx("1", "110", "50", "60")]), "total");
  // ยกเว้นค่าธรรมเนียม 30 บาทด้วยการลบรายการ: income คำนวณใหม่ 445 แต่ paid_money ค้าง 30 (ข้อมูลจริง 12 พ.ย. 2569)
  const exempt = src("1", { income: "445", paid_money: "30", rcpt_money: "0", uc_money: "445", debt_amount: "445" });
  assert.equal(statusOf("opd", exempt, [rx("1", "445", "0", "445")]), "stale_stat");
  // มีรายการค่าธรรมเนียม 30 บาท (paidst 03) จริงและยอดสรุปตรง = ok
  const fee = src("1", { income: "475", paid_money: "30", rcpt_money: "30", uc_money: "445", debt_amount: "445" });
  assert.equal(statusOf("opd", fee, [rx("1", "475", "30", "445")]), "ok");
  assert.ok(isMismatch("stale_stat") && isMismatch("keyed_after"));
  // นับ "ไม่ตรง" ไม่รวมรายที่รอ
  const rows = buildRows("opd", [src("1"), src("2", { finance_lock: null, date: "2026-11-17" }), src("3", { debt_amount: "50" })], [rx("1"), rx("2"), rx("3")], [], TODAY);
  assert.deepEqual(rows.map((r) => r.status), ["ok", "pending_lock", "keyed_after"]);
  assert.equal(summarize(rows).total.mismatch, 1);
});

test("OPD ใบค้าง: สมุดคงเหลือ 0 (ปรับปรุง/กลับรายการ/ไม่ตั้งเพราะ admit) = stale_fixed (ไม่นับไม่ตรง) ; ยังค้าง/ติดลบ/อ่านสมุดไม่ได้ ยังเป็น stale_slip", () => {
  const stale = src("1", { an: "690000001", debt_amount: "50" });
  const status = (booked) => buildRows("opd", [stale], [], booked, TODAY)[0].status;
  assert.equal(status([{ key: "1", booked: "50.00", balance: "0.00" }]), "stale_fixed");
  assert.equal(status([{ key: "1", booked: "50.00", balance: "50.00" }]), "stale_slip");
  assert.equal(status([{ key: "1", booked: "50.00", balance: "-50.00" }]), "stale_slip");
  // ar-sync ไม่ตั้งหนี้ OPD ของ visit ที่ admit: ไม่มีแถว หรือตั้งแล้วกลับรายการ (booked 0)
  assert.equal(status([]), "stale_fixed");
  assert.equal(status([{ key: "1", booked: "0.00", balance: "0.00" }]), "stale_fixed");
  assert.equal(status(null), "stale_slip");
  // booked ยังเป็นยอดของ HOSxP ไม่รวม manual
  assert.equal(buildRows("opd", [stale], [], [{ key: "1", booked: "50.00", balance: "0.00" }], TODAY)[0].booked, 50);
  assert.ok(!isMismatch("stale_fixed"));
});

test("moved_an: รายการย้ายไป AN ที่ admit ผ่าน VN อื่น ต้องพบ AN, ไม่เหลือรายการ, ไม่มีใบลูกหนี้ และ uc_money > 0", () => {
  // เคสจริง VN 690412140341: vn_stat.income 0 แต่ uc_money 6,138.50
  const moved = (extra) => src("1", { income: "0", paid_money: "0", rcpt_money: "0", uc_money: "6138.50", debt_amount: null, moved_an: "690003012", ...extra });
  const [r] = buildRows("opd", [moved()], [], [], TODAY);
  assert.deepEqual([r.status, statusText(r), r.admit], ["moved_an", "รายการย้ายไป AN 690003012", "no"]);
  assert.ok(isMismatch("moved_an") && matches(r, "690003012"));
  // income ค้างด้วย (เดิมเป็น total) และยังไม่ล็อก (VN ไม่เหลือรายการให้ล็อก)
  assert.equal(statusOf("opd", moved({ income: "6138.50" }), []), "moved_an");
  for (const date of ["2026-11-17", "2026-11-01"]) assert.equal(statusOf("opd", moved({ finance_lock: null, date }), []), "moved_an");
  // หา AN ไม่ได้ = สถานะเดิม
  assert.equal(statusOf("opd", moved({ moved_an: undefined }), []), "stale_stat");
  assert.equal(statusOf("opd", moved({ moved_an: undefined, finance_lock: null }), []), "overdue_lock");
  // ยังมีรายการ / มีใบลูกหนี้ / uc 0 / ผูก AN แล้ว / ไม่มีข้อมูลสรุป = สถานะเดิม
  assert.equal(statusOf("opd", moved(), [rx("1", "0", "0", "0")]), "stale_stat");
  assert.equal(statusOf("opd", moved({ debt_amount: "50" }), []), "split");
  assert.equal(statusOf("opd", moved({ uc_money: "0" }), []), "ok");
  assert.equal(statusOf("opd", moved({ an: "690000001" }), []), "admitted");
  assert.equal(statusOf("opd", moved({ has_stat: 0 }), []), "no_stat");
});

test("isStaleSlip: ค่าจาก mysql2 (has_stat 0/1, debt NULL, n_items string)", () => {
  const v = { vn: "1", an: "690000001", has_stat: 1, debt_amount: "50.00", n_items: "0" };
  assert.ok(isStaleSlip(v));
  assert.ok(!isStaleSlip({ ...v, has_stat: 0 }));
  assert.ok(!isStaleSlip({ ...v, an: null }));
  assert.ok(!isStaleSlip({ ...v, debt_amount: null }));
  assert.ok(!isStaleSlip({ ...v, n_items: 2 }));
});

test("parseStaleVns: VN 12 หลัก ไม่ซ้ำ ไม่เกิน MAX_STALE_VNS", () => {
  assert.deepEqual(parseStaleVns(["691001000001", "691001000001"]), ["691001000001"]);
  assert.ok("error" in parseStaleVns([]));
  assert.ok("error" in parseStaleVns("691001000001"));
  assert.ok("error" in parseStaleVns(["69100100000"]));
  assert.ok("error" in parseStaleVns(["691001000001; --"]));
  assert.ok("error" in parseStaleVns(Array.from({ length: MAX_STALE_VNS + 1 }, (_, i) => String(691001000000 + i))));
});

test("planStaleSlip: ลดให้คงเหลือ 0 ต่อ debt_id ข้ามพร้อมเหตุผล", () => {
  const visit = (vn, extra = {}) => ({ vn, an: "690000001", has_stat: 1, debt_amount: "50.00", n_items: 0, ...extra });
  const debt = (vn, ref, balance, settled = false) => ({ vn, ref, balance, settled });
  const vns = ["A", "B", "C", "D", "E", "F"];
  const { requests, skipped } = planStaleSlip(
    vns,
    [visit("A", { debt_amount: "80.10" }), visit("B", { n_items: "3" }), visit("C"), visit("D"), visit("E")],
    [debt("A", "11", "50.00"), debt("A", "12", "30.10"), debt("D", "41", "50.00", true), debt("E", "51", "0.00"), debt("E", "52", "50.00"), debt("C2", "99", "50.00")],
    new Set(["52"]),
  );
  // vn เดียวหลายใบ = หลายคำขอ ยอดเป็นสตางค์
  assert.deepEqual(requests, [{ vn: "A", ref: "11", amount: "-50.00" }, { vn: "A", ref: "12", amount: "-30.10" }]);
  assert.deepEqual(skipped.map((s) => [s.vn, s.ref]), [["B", null], ["C", null], ["D", "41"], ["E", "51"], ["E", "52"], ["F", null]]);
  assert.match(skipped[0].reason, /ไม่ได้เป็นใบลูกหนี้ค้าง/);
  assert.match(skipped[1].reason, /ยังไม่ลงสมุด/);
  assert.match(skipped[2].reason, /STM/);
  assert.match(skipped[3].reason, /ไม่มากกว่า 0/);
  assert.match(skipped[4].reason, /รออนุมัติ/);
  assert.match(skipped[5].reason, /ไม่พบ visit/);
});
