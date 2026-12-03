// รัน: node --test src/app/api/fund/schemes/schemes.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { DASHBOARD_SCHEMES, SCHEMES, buildCards, cardLinks, parseDashboardScheme, passRate, total } from "./schemes.ts";

const empty = { rep: [], stm: [], repDates: [], debts: [], smt: [] };
const keys = (cards) => cards.map((c) => c.key);

test("ไม่มีข้อมูล: แสดงเฉพาะ UC, OFC, LGO, SSS ตามลำดับ และทุกช่องเป็น null", () => {
  const cards = buildCards(empty);
  assert.deepEqual(keys(cards), ["UC", "OFC", "LGO", "SSS"]);
  const uc = cards[0];
  assert.equal(uc.rep, null);
  assert.equal(uc.stm, null);
  assert.equal(passRate(uc), null);
  assert.deepEqual(uc.has, { rep: true, stm: true, smt: true, debt: true });
  assert.deepEqual(cards[3].has, { rep: false, stm: false, smt: false, debt: true });
});

test("รวม REP/STM/ลูกหนี้/SMT เข้าการ์ด (ค่าจาก pg เป็น string, null = 0)", () => {
  const cards = buildCards({
    rep: [
      { scheme: "UCS", pt: "OP", n: "100", passed: "90", failed: "10", failed_claim: "5000.50", comp: "72800000", cmi: null },
      { scheme: "UCS", pt: "IP", n: "20", passed: "20", failed: "0", failed_claim: null, comp: "44170000", cmi: "1.2" },
    ],
    stm: [
      { scheme: "UCS", patient_type: "OP", files: "3", net: "4050000", last_period: "2026-08-01" },
      { scheme: "UCS", patient_type: "IP", files: "2", net: "44940000", last_period: "2026-09-01" },
    ],
    repDates: [{ scheme: "UCS", rep_op: "2026-11-28", rep_ip: "2026-11-20" }],
    debts: [
      { right_code: "UCS", patient_type: "OP", open_n: "4", balance: "1000" },
      { right_code: "PP", patient_type: "OP", open_n: "1", balance: "50.25" },
    ],
    smt: [{ src: "UC", fy_amount: "50000000", pending_n: "2", pending: "300" }],
  });
  const uc = cards.find((c) => c.key === "UC");
  assert.deepEqual(uc.rep, { n: 120, passed: 110, failed: 10, failedClaim: 5000.5, comp: { op: 72800000, ip: 44170000 } });
  assert.equal(total(uc.stm.net), 48990000);
  assert.equal(uc.stm.files, 5);
  assert.equal(uc.stm.last, "2026-09-01");
  assert.equal(uc.repThrough, "2026-11-28");
  assert.deepEqual(uc.debt, { openN: 5, balance: 1050.25 });
  assert.deepEqual(uc.smt, { amount: 50000000, pendingN: 2, pending: 300 });
  assert.equal(passRate(uc).toFixed(4), (110 / 120).toFixed(4));
});

test("ซ่อนการ์ดที่ไม่มีข้อมูล แสดงเมื่อมี ; รหัสที่ไม่รู้จักต่อท้าย ; ไม่แสดง SELF/FREE", () => {
  const cards = buildCards({
    ...empty,
    rep: [{ scheme: "BMT", pt: "OP", n: "3", passed: "3", failed: "0", failed_claim: null, comp: "900", cmi: null }],
    debts: [
      { right_code: "SELF", patient_type: "OP", open_n: "9", balance: "9" },
      { right_code: "FREE", patient_type: "OP", open_n: "9", balance: "9" },
      { right_code: "ZZZ", patient_type: "IP", open_n: "1", balance: "10" },
      { right_code: "?", patient_type: "OP", open_n: "1", balance: "5" },
      { right_code: "T1", patient_type: "OP", open_n: "0", balance: "0" },
    ],
  });
  assert.deepEqual(keys(cards), ["UC", "OFC", "LGO", "BMT", "SSS", "?", "T1", "ZZZ"]);
  assert.equal(cards.find((c) => c.key === "?").label, "ไม่พบกลุ่มสิทธิ");
  assert.equal(cards.find((c) => c.key === "ZZZ").art, "other");
  // ยอด 0 ของลูกหนี้ยังนับว่ามีข้อมูล (มีหนี้ที่ปิดแล้ว)
  assert.deepEqual(cards.find((c) => c.key === "T1").debt, { openN: 0, balance: 0 });
});

test("วันที่ REP ล่าสุดไม่สร้างการ์ด และไม่ใส่ในการ์ดที่ไม่มี REP", () => {
  const cards = buildCards({ ...empty, repDates: [{ scheme: "BKK", rep_op: "2026-01-01", rep_ip: null }, { scheme: "OFC", rep_op: null, rep_ip: "2026-02-03" }] });
  assert.deepEqual(keys(cards), ["UC", "OFC", "LGO", "SSS"]);
  assert.equal(cards[1].repThrough, "2026-02-03");
});

test("ลิงก์: ทุกสิทธิที่มี REP มีแดชบอร์ดและคิวแก้ C ตามปีงบ ; LGO ตัดหนี้ REP ไม่มี STM ; การ์ดลูกหนี้อย่างเดียวไปสมุดลูกหนี้", () => {
  const cards = buildCards(empty);
  const labels = (k) => cardLinks(cards.find((c) => c.key === k), 2570).map((l) => l.label);
  assert.deepEqual(labels("UC"), ["แดชบอร์ด", "คิวแก้ C", "REP", "STM"]);
  assert.equal(cardLinks(cards[0], 2570)[0].href, "/fund/schemes/dashboard?scheme=UCS&fy=2570");
  assert.deepEqual(labels("LGO"), ["แดชบอร์ด", "คิวแก้ C", "REP", "ตัดหนี้ REP"]);
  assert.equal(cardLinks(cards.find((c) => c.key === "OFC"), 2570)[0].href, "/fund/schemes/dashboard?scheme=OFC&fy=2570");
  assert.deepEqual(labels("SSS"), ["ลูกหนี้ตามผังบัญชี"]);
  const stp = buildCards({ ...empty, debts: [{ right_code: "STP", patient_type: "OP", open_n: "1", balance: "1" }] }).find((c) => c.key === "STP");
  assert.deepEqual(cardLinks(stp, 2570).map((l) => l.label), ["ติดตามเคลม STP", "ลูกหนี้ตามผังบัญชี"]);
});

test("รหัสในตารางสิทธิไม่ซ้ำข้ามการ์ด", () => {
  for (const pick of [(d) => [d.rep], (d) => [d.stm], (d) => [d.smt], (d) => d.rights]) {
    const codes = SCHEMES.flatMap(pick).filter(Boolean);
    assert.equal(new Set(codes).size, codes.length);
  }
});

test("allowlist ของ dashboard: เฉพาะสิทธิที่มี REP ค่าเป็น rep_row.scheme ; ค่าอื่นเป็น null", () => {
  assert.deepEqual(DASHBOARD_SCHEMES.map((s) => s.value), ["UCS", "OFC", "LGO", "BKK", "BMT", "SRT"]);
  assert.equal(parseDashboardScheme("OFC").key, "OFC");
  assert.equal(parseDashboardScheme("UCS").key, "UC");
  for (const bad of ["UC", "SSS", "ucs", "", null, undefined, "UCS' OR 1=1"]) assert.equal(parseDashboardScheme(bad), null);
  // การ์ดที่ไม่มี REP (SSS) ไม่มีปุ่มแดชบอร์ด
  const sss = buildCards(empty).find((c) => c.key === "SSS");
  assert.ok(!cardLinks(sss, 2570).some((l) => l.label === "แดชบอร์ด"));
});
