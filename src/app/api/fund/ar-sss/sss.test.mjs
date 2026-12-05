// รัน: node --test src/app/api/fund/ar-sss/sss.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { MAX_GAP_CENTS, debtKey, parseLetter, planSss, sssEntries, sssFingerprintInput, sssNote, validMonth } from "./sss.ts";

const op = (ref, charge, balance = Math.round(charge * 45) / 100, extra = {}) =>
  ({ patient_type: "OP", ref, vn: `6907${ref}`, an: null, ref_date: "2026-07-01", account_code: "1102050101.301", charge, balance, settled: false, ...extra });
const ip = (ref, adjrw, charge = 20000, extra = {}) =>
  ({ patient_type: "IP", ref, vn: null, an: ref, ref_date: "2026-07-10", account_code: "1102050101.302", charge, balance: charge * 0.55, settled: false, adjrw, ...extra });
const none = new Set();
const letter = (x = {}) => ({ op_amount: 0, op_visits: 0, ip_amount: 0, ip_cases: 0, ip_adjrw: 0, ip_rate: 0, ...x });
const sum = (rows) => rows.reduce((s, r) => s + r.received, 0);

// ก.ค. 2569 ตามหนังสือจัดสรร: OP 621 ครั้ง 164,555.89 ; IP 11 ราย AdjRW 6.8146 × 6,398.78 = 43,605.13 ; รวม 208,161.02
const JULY_OP = Array.from({ length: 621 }, (_, i) => op(String(100000 + i), ((i * 7919) % 300000) / 100 + 10.37));
const JULY_ADJ = [0.3333, 0.4441, 0.5557, 0.6669, 0.2221, 0.8883, 0.9997, 0.1119, 0.7771, 0.6667, 0];
JULY_ADJ[10] = Math.round((6.8146 - JULY_ADJ.slice(0, 10).reduce((s, x) => s + x, 0)) * 10000) / 10000;
const JULY_IP = JULY_ADJ.map((a, i) => ip(`69000${i}`, a));
const JULY = letter({ op_amount: 164555.89, op_visits: 621, ip_amount: 43605.13, ip_cases: 11, ip_adjrw: 6.8146, ip_rate: 6398.78 });

test("ก.ค. 2569: ยอดรวม OP และ IP ตรงหนังสือถึงสตางค์ ยืนยันได้", () => {
  const p = planSss([...JULY_OP, ...JULY_IP], JULY, none);
  assert.deepEqual(p.blocks, []);
  const rows = (t) => p.rows.filter((r) => r.patient_type === t);
  assert.equal(sum(rows("OP")), 16455589);
  assert.equal(sum(rows("IP")), 4360513);
  assert.equal(p.totals.op_received + p.totals.ip_received, 20816102);
  assert.equal(p.totals.ip_adjrw, 6.8146);
  // IP แต่ละราย = ROUND(AdjRW × อัตรา) ยกเว้นรายที่รับเศษ ต่างไม่เกิน 1 บาท
  for (const r of rows("IP")) assert.ok(Math.abs(r.received - Math.round(r.adjrw * 639878)) <= MAX_GAP_CENTS);
  // OP ตามสัดส่วนค่ารักษา: ต่างจากสัดส่วนจริงไม่เกินเศษที่ปัด
  const charge = rows("OP").reduce((s, r) => s + Math.round(r.charge * 100), 0);
  for (const r of rows("OP")) assert.ok(Math.abs(r.received - (Math.round(r.charge * 100) * 16455589) / charge) <= 621);
  // ทุกรายปิดเป็น 0: diff = ได้รับ − คงเหลือ
  for (const r of p.rows) assert.equal(r.diff, r.received - Math.round(r.balance * 100));
});

test("OP: สัดส่วนค่ารักษา เศษสตางค์ลงรายที่ค่ารักษามากที่สุด", () => {
  const p = planSss([op("1", 100), op("2", 100), op("3", 100)], letter({ op_amount: 100, op_visits: 3 }), none);
  assert.deepEqual(p.rows.map((r) => r.received), [3334, 3333, 3333]);
  assert.deepEqual(p.blocks, []);
});

test("diff: ได้รับต่ำกว่าคงเหลือ = ติดลบ ; สูงกว่า = บวก ; เกินค่ารักษาเต็ม = เตือน แต่ยังยืนยันได้", () => {
  const p = planSss([op("1", 1000, 450), op("2", 100, 45)], letter({ op_amount: 1100, op_visits: 2 }), none);
  // ได้ 1,000 และ 100: ทั้งสองรายได้มากกว่าคงเหลือ
  assert.deepEqual(p.rows.map((r) => r.diff), [55000, 5500]);
  assert.equal(p.totals.over, 60500);
  assert.equal(p.totals.under, 0);
  const q = planSss([op("1", 1000, 450), op("2", 1000, 450)], letter({ op_amount: 500, op_visits: 2 }), none);
  assert.deepEqual(q.rows.map((r) => r.diff), [-20000, -20000]);
  assert.equal(q.totals.under, 40000);
  const big = planSss([op("1", 100, 45)], letter({ op_amount: 150, op_visits: 1 }), none);
  assert.equal(big.rows[0].over_charge, true);
  assert.deepEqual(big.blocks, []);
  assert.match(big.warnings.join(), /มากกว่าค่ารักษาเต็ม 1 ราย/);
});

test("เอาออก: ไม่ได้รับเงิน ไม่ลงแถว และสัดส่วนคิดเฉพาะรายที่เลือก ; จำนวนไม่ตรงหนังสือ = เตือน", () => {
  const debts = [op("1", 100), op("2", 300)];
  const p = planSss(debts, letter({ op_amount: 200, op_visits: 2 }), new Set([debtKey(debts[0])]));
  assert.deepEqual(p.rows.map((r) => [r.included, r.received]), [[false, 0], [true, 20000]]);
  assert.match(p.warnings.join(), /1 ราย ไม่เท่าจำนวนครั้งในหนังสือ 2/);
  assert.deepEqual(p.blocks, []);
  assert.deepEqual(sssEntries(p).map((e) => e.ref), ["2", "2"]);
});

test("หนี้ที่เคยรับเงินแล้วเลือกไม่ได้ (locked) และไม่อยู่ในสัดส่วน", () => {
  const p = planSss([op("1", 100, 45, { settled: true }), op("2", 100)], letter({ op_amount: 100, op_visits: 1 }), none);
  assert.ok(p.rows[0].locked);
  assert.equal(p.rows[0].included, false);
  assert.equal(p.rows[1].received, 10000);
});

test("IP: จำนวนราย ΣAdjRW และ AdjRW ว่าง ไม่ตรง = ยืนยันไม่ได้ พร้อมบอกราย", () => {
  const base = { ip_amount: 1000, ip_cases: 2, ip_adjrw: 1.5, ip_rate: 1000 };
  const ok = planSss([ip("A1", 1), ip("A2", 0.5)], letter({ ...base, ip_amount: 1500 }), none);
  assert.deepEqual(ok.blocks, []);
  const count = planSss([ip("A1", 1.5)], letter({ ...base, ip_amount: 1500 }), none);
  assert.match(count.blocks.join(), /1 ราย ไม่เท่าหนังสือ 2 ราย/);
  const missing = planSss([ip("A1", 1.5), ip("A2", null)], letter({ ...base, ip_amount: 1500 }), none);
  assert.match(missing.blocks.join(), /ไม่มี AdjRW ใน HOSxP 1 ราย: A2/);
  const sumOff = planSss([ip("A1", 1), ip("A2", 0.4999)], letter({ ...base, ip_amount: 1499.9 }), none);
  assert.match(sumOff.blocks.join(), /ΣAdjRW ของรายที่เลือก 1.4999 ไม่เท่าหนังสือ 1.5000/);
  // เศษเกิน 1 บาท
  const gap = planSss([ip("A1", 1), ip("A2", 0.5)], letter({ ...base, ip_amount: 1501.01 }), none);
  assert.match(gap.blocks.join(), /เกิน 1.00 บาท/);
  // ตัดเศษ 1 บาทพอดีได้ ลงรายที่ AdjRW มากสุด
  const edge = planSss([ip("A1", 1), ip("A2", 0.5)], letter({ ...base, ip_amount: 1501 }), none);
  assert.deepEqual(edge.blocks, []);
  assert.deepEqual(edge.rows.map((r) => r.received), [100100, 50000]);
});

test("ยอดเป็น 0 แต่เลือกไว้ หรือมียอดแต่ไม่ได้เลือก = ยืนยันไม่ได้", () => {
  assert.match(planSss([op("1", 100)], letter({ ip_amount: 1, ip_cases: 0 }), none).blocks.join(), /ยอด OP เป็น 0/);
  assert.match(planSss([], letter({ op_amount: 10 }), none).blocks.join(), /ไม่ได้เลือกหนี้ผู้ป่วยนอก/);
});

test("sssEntries: settle ติดลบเท่าที่ได้รับ และ diff ปิดเป็น 0 ไม่มีแถวยอด 0", () => {
  const p = planSss([op("1", 1000, 450), op("2", 1000, 500)], letter({ op_amount: 1000, op_visits: 2 }), none);
  assert.deepEqual(sssEntries(p), [
    { patient_type: "OP", ref: "1", kind: "settle", amount: "-500.00" },
    { patient_type: "OP", ref: "1", kind: "diff", amount: "50.00" },
    { patient_type: "OP", ref: "2", kind: "settle", amount: "-500.00" },
  ]);
});

test("ลายนิ้วมือไม่ขึ้นกับลำดับ แต่เปลี่ยนเมื่อคงเหลือหรือ AdjRW เปลี่ยน", () => {
  const acc = [{ code: "1102050101.301", diff_under_code: "4301020106.315", diff_over_code: "4301020106.315" }];
  const a = sssFingerprintInput("2026-07", [op("1", 100), ip("A", 1)], acc);
  assert.equal(a, sssFingerprintInput("2026-07", [ip("A", 1), op("1", 100)], acc));
  assert.notEqual(a, sssFingerprintInput("2026-07", [op("1", 100, 44), ip("A", 1)], acc));
  assert.notEqual(a, sssFingerprintInput("2026-07", [op("1", 100), ip("A", 1.0001)], acc));
  assert.notEqual(a, sssFingerprintInput("2026-07", [op("1", 100), ip("A", 1)], [{ ...acc[0], diff_over_code: null }]));
});

test("parseLetter และ validMonth", () => {
  assert.deepEqual(parseLetter({ op_amount: "164,555.89", op_visits: 621, ip_amount: "43605.13", ip_cases: "11", ip_adjrw: "6.8146", ip_rate: "6398.78" }), {
    op_amount: 164555.89, op_visits: 621, ip_amount: 43605.13, ip_cases: 11, ip_adjrw: 6.8146, ip_rate: 6398.78,
  });
  assert.match(parseLetter({ op_amount: 1.001, op_visits: 0, ip_amount: 0, ip_cases: 0, ip_adjrw: 0, ip_rate: 0 }).error, /ยอด OP/);
  assert.match(parseLetter({ op_amount: 1, op_visits: 1.5, ip_amount: 0, ip_cases: 0, ip_adjrw: 0, ip_rate: 0 }).error, /จำนวนครั้ง/);
  assert.match(parseLetter({ op_amount: 0, op_visits: 0, ip_amount: 0, ip_cases: 0, ip_adjrw: 0, ip_rate: 0 }).error, /มากกว่า 0/);
  assert.equal(validMonth("2026-10", "2026-12-04"), true);
  assert.equal(validMonth("2026-09", "2026-12-04"), false);
  assert.equal(validMonth("2027-01", "2026-12-04"), false);
});

test("หมายเหตุลงท้ายด้วยเลขที่ใบเสร็จ ให้สมุดเงินรับ GL อ่านได้ด้วย regex เดียวกับ MANUAL_SQL", () => {
  const note = sssNote("settle", "2026-10", " 12/345 ");
  assert.equal(note.match(/ใบเสร็จ (.+)$/)[1], "12/345");
  assert.equal(sssNote("diff", "2026-10", "12/345").match(/ใบเสร็จ (.+)$/)[1], "12/345");
});
