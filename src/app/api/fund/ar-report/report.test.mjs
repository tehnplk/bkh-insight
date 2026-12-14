// รัน: node --test src/app/api/fund/ar-report/report.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { BALANCE_SQL, DAILY_BY_DAY_SQL, DAILY_SQL, parseSigners, splitDays, toReport } from "./report.ts";

test("จำนวนรวมใช้ total_n ไม่ใช่ผลรวมแถว ; เงินรวมปัด 2 ตำแหน่ง ; แถว NULL = ยังไม่กำหนดบัญชี", () => {
  const raw = [
    { account_code: "1102050101.201", account_name: "UC OP ใน CUP", n: "10", gross: "100.10", booked: "90.20", diff: "9.90", total_n: "12" },
    { account_code: "1102050101.216", account_name: "UC CR", n: "3", gross: "0.20", booked: "0.10", diff: "0.10", total_n: "12" },
    { account_code: null, account_name: null, n: "0", gross: "0", booked: "0", diff: "0", total_n: "12" },
  ];
  const { rows, total } = toReport(raw, "daily");
  assert.deepEqual(total, { n: 12, money: [100.3, 90.3, 10] });
  assert.equal(rows[2].account_name, "ยังไม่กำหนดบัญชี");
  assert.deepEqual(rows[0].money, [100.1, 90.2, 9.9]);
  assert.match(DAILY_SQL, /x\.gross - x\.booked AS diff/);
  assert.deepEqual(toReport([], "balance").total, { n: 0, money: [0] });
});

test("SQL: แสดงเฉพาะบัญชีที่มีข้อมูล ; รายงานประจำวันรวมค้างชำระที่ไม่ใช่ settle", () => {
  for (const sql of [DAILY_SQL, BALANCE_SQL]) {
    assert.match(sql, /FROM x\s+LEFT JOIN ar_account/);
    assert.doesNotMatch(sql, /FULL JOIN|ev AS|11020501\(01\|02\)/);
  }
  assert.match(DAILY_SQL, /l\.source = 'arrears' AND l\.kind <> 'settle'/);
  assert.match(DAILY_SQL, /\$3::text/);
  assert.doesNotMatch(BALANCE_SQL, /arrears/);
  assert.match(BALANCE_SQL, /\$2::text/);
});

test("parseSigners: ครบ 3 ช่อง slot ไม่ซ้ำ หัวข้อบังคับ ช่องว่าง = null", () => {
  const ok = parseSigners({ signers: [
    { slot: 3, role_label: "ผู้อำนวยการ", person_name: "  ", position: "ผอ." },
    { slot: 1, role_label: " ก ", person_name: "นาย ข", position: "" },
    { slot: 2, role_label: "ค", person_name: null, position: null },
  ] });
  assert.ok(ok.ok);
  assert.deepEqual(ok.signers.map((s) => [s.slot, s.role_label, s.person_name, s.position]), [[1, "ก", "นาย ข", null], [2, "ค", null, null], [3, "ผู้อำนวยการ", null, "ผอ."]]);
  assert.equal(parseSigners({ signers: [{ slot: 1, role_label: "a" }, { slot: 1, role_label: "b" }, { slot: 2, role_label: "c" }] }).ok, false);
  assert.equal(parseSigners({ signers: [{ slot: 1, role_label: "" }, { slot: 2, role_label: "b" }, { slot: 3, role_label: "c" }] }).ok, false);
  assert.equal(parseSigners(null).ok, false);
});

test("splitDays: ใบละวันที่มีรายการ ; จำนวนรวมใช้ total_n ของวันนั้น ; SQL รายวันนับต่อวัน", () => {
  const days = splitDays([
    { ref_date: "2026-11-01", account_code: "1102050101.201", account_name: "UC", n: "5", gross: "100", booked: "90", diff: "10", total_n: "6" },
    { ref_date: "2026-11-01", account_code: "1102050101.216", account_name: "CR", n: "2", gross: "20", booked: "20", diff: "0", total_n: "6" },
    { ref_date: "2026-11-03", account_code: "1102050101.201", account_name: "UC", n: "1", gross: "7.5", booked: "7.5", diff: "0", total_n: "1" },
  ]);
  assert.deepEqual(days.map((d) => [d.date, d.rows.length, d.total.n, d.total.money]), [
    ["2026-11-01", 2, 6, [120, 110, 10]],
    ["2026-11-03", 1, 1, [7.5, 7.5, 0]],
  ]);
  assert.deepEqual(splitDays([]), []);
  assert.match(DAILY_BY_DAY_SQL, /GROUP BY ref_date, account_code/);
  assert.match(DAILY_BY_DAY_SQL, /FROM d GROUP BY ref_date\)/);
  assert.match(DAILY_BY_DAY_SQL, /JOIN t ON t\.ref_date = x\.ref_date/);
  assert.doesNotMatch(DAILY_SQL, /ref_date,|GROUP BY ref_date/);
  assert.match(DAILY_SQL, /CROSS JOIN t/);
});
