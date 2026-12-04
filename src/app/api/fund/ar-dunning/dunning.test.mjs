// รัน: node --test src/app/api/fund/ar-dunning/dunning.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { addMonths, debtState, envelopeAddress, groupPatients, imageMime, keyOf, parseAgency, parseIssue, parseSetting, planLetters, thaiBaht, thaiDigits, thaiLongDate } from "./dunning.ts";

const RULES = { wait_days: 30, interval_months: 1, max_rounds: 3 };
const debt = (ref, o = {}) => ({
  source: "arrears", ref, vn: null, an: null, patient_type: "OP", ref_date: "2026-10-01", pttype: "10", balance: "500.00", hn: "1001", service_date: "2026-10-01", agency: false, ...o,
});
const sent = (ref, round_no, issued_on, patient_type = "OP") => ({ patient_type, ref, round_no, issued_on });
const refused = (ref) => ({ patient_type: "OP", ref, status: "refused", status_date: "2026-11-01", note: "ไม่อนุมัติ", created_by: "a" });
const map = (xs) => new Map(xs.map((x) => [keyOf(x), x]));

test("ครั้งแรกรอ wait_days จากวันรับบริการ/จำหน่าย", () => {
  assert.deepEqual(debtState(debt("PA-1"), undefined, undefined, RULES, "2026-10-30"), { stage: "wait", sent: 0, next_round: 1, due_on: "2026-10-31" });
  assert.equal(debtState(debt("PA-1"), undefined, undefined, RULES, "2026-10-31").stage, "due");
  assert.equal(debtState(debt("PA-1"), undefined, undefined, { ...RULES, wait_days: 0 }, "2026-10-01").stage, "due");
});

test("ครั้งถัดไปห่างจากครั้งก่อน ≥ interval เดือน และไม่เกิน max_rounds", () => {
  assert.deepEqual(debtState(debt("PA-1"), sent("PA-1", 1, "2026-11-05"), undefined, RULES, "2026-12-04"), { stage: "interval", sent: 1, next_round: 2, due_on: "2026-12-05" });
  assert.equal(debtState(debt("PA-1"), sent("PA-1", 2, "2026-11-05"), undefined, RULES, "2026-12-05").next_round, 3);
  assert.deepEqual(debtState(debt("PA-1"), sent("PA-1", 3, "2026-11-05"), undefined, RULES, "2027-06-01"), { stage: "done", sent: 3, next_round: null, due_on: null });
  assert.equal(addMonths("2027-01-31", 1), "2027-02-28");
});

test("16/44: กันด้วยสิทธิทุก source (รวมค้างชำระ) จนบันทึกหน่วยงานไม่จ่าย", () => {
  for (const d of [debt("6810001", { source: "rcpt_debt", pttype: "16", agency: true }), debt("6810001", { pttype: "44", agency: true })]) {
    assert.equal(debtState(d, undefined, undefined, RULES, "2027-01-01").stage, "agency");
    assert.equal(debtState(d, undefined, { ...refused("6810001"), status: "billed" }, RULES, "2027-01-01").stage, "agency");
    assert.equal(debtState(d, undefined, refused("6810001"), RULES, "2027-01-01").stage, "due");
  }
  // ใบลูกหนี้สิทธิอื่นใน .106 (ไม่ใช่กลุ่ม SELF_AGENCY) ไม่ติดด่าน
  assert.equal(debtState(debt("6810002", { source: "rcpt_debt", pttype: "09" }), undefined, undefined, RULES, "2027-01-01").stage, "due");
});

test("หนึ่งฉบับต่อ HN: ทุกรายการที่พ้นช่วงรอและไม่ติดด่าน ; นับเพิ่มเฉพาะที่ถึงรอบ ; ครั้งที่ = สูงสุดของที่นับ ; กันหนี้ซ้ำ", () => {
  const debts = [
    debt("PA-1", { balance: "100.50" }), // ถึงรอบครั้งแรก
    debt("PA-1", { source: "rcpt_debt", balance: "999" }), // แถว set ซ้ำ (patient_type, ref) ใช้แถวแรก
    debt("PA-2", { balance: "200.25", ref_date: "2026-11-20" }), // ยังไม่พ้นช่วงรอ ไม่อยู่ในฉบับ
    debt("PA-3", { balance: "50" }), // ส่งครั้งที่ 1 เมื่อ 20 พ.ย. ยังไม่ครบรอบ: อยู่ในฉบับแต่ไม่นับ (ไม่ถี่กว่าเดือนละครั้ง)
    debt("PA-4", { balance: "30" }), // ส่งครบ 3 ครั้งแล้ว แสดงแต่ไม่นับ
    debt("6810009", { source: "rcpt_debt", pttype: "16", agency: true, balance: "900" }), // หน่วยงานยังไม่ตอบ
    debt("PA-9", { hn: "2002", balance: "10" }),
    debt("PA-X", { hn: null }), // ไม่พบ HN ไม่อยู่ในผล
  ];
  const sentMap = map([sent("PA-3", 1, "2026-11-20"), sent("PA-4", 3, "2026-09-01")]);
  const ps = groupPatients(debts, sentMap, new Map(), RULES, "2026-12-03");
  const p = ps.find((x) => x.hn === "1001");
  assert.equal(ps.length, 2);
  assert.equal(p.debts, 5);
  assert.equal(p.total, 1280.75);
  assert.equal(p.due_count, 1);
  assert.equal(p.letter_total, 180.5);
  assert.equal(p.stage, "due");
  assert.equal(p.round, 1);
  assert.equal(p.last_sent, "2026-11-20");
  assert.equal(p.next_due, "2026-12-20");
  assert.equal(p.agency_pending, 1);
  const [l] = planLetters(ps, ["1001"]);
  assert.equal(l.round_no, 1);
  assert.equal(l.total, 180.5);
  assert.deepEqual(l.items.map((i) => [i.item.ref, i.round_no, i.counted]), [["PA-1", 1, true], ["PA-3", 1, false], ["PA-4", 3, false]]);
  // ครั้งที่บนหัว = สูงสุดของรายการที่นับ ไม่ใช่ของรายการที่ส่งครบแล้ว
  const later = groupPatients([debt("PA-3"), debt("PA-4")], map([sent("PA-3", 1, "2026-11-01"), sent("PA-4", 3, "2026-09-01")]), new Map(), RULES, "2026-12-03");
  assert.deepEqual(planLetters(later, ["1001"]).map((x) => [x.round_no, x.items.map((i) => [i.round_no, i.counted])]), [[2, [[2, true], [3, false]]]]);
  // HN ที่ไม่มีรายการถึงรอบไม่ออก แม้มีรายการรอรอบหรือส่งครบแล้ว
  const none = groupPatients([debt("PA-2", { ref_date: "2026-11-20" }), debt("PA-3"), debt("PA-4")], sentMap, new Map(), RULES, "2026-12-03");
  assert.deepEqual(planLetters(none, ["1001"]), []);
});

test("ที่อยู่บนซอง: ช่องว่างตัดทิ้ง รหัสไปรษณีย์ต้องเป็น 5 หลัก", () => {
  assert.deepEqual(envelopeAddress({ addrpart: "12/3", addr_soi: "5", moopart: " ", road: null, po_code: "65110", area: "ต.ในเมือง อ.เมืองพิษณุโลก จ.พิษณุโลก" }), {
    street: "12/3 ซอย5", area: "ต.ในเมือง อ.เมืองพิษณุโลก จ.พิษณุโลก", postcode: "65110",
  });
  assert.deepEqual(envelopeAddress({ addrpart: null, addr_soi: null, moopart: "4", road: "สิงหวัฒน์", po_code: "6511", area: null }), { street: "หมู่ 4 ถนนสิงหวัฒน์", area: "", postcode: "" });
  assert.deepEqual(envelopeAddress({ addrpart: "", addr_soi: "", moopart: "", road: "", po_code: "-", area: "" }), { street: "", area: "", postcode: "" });
});

test("เลขไทยและวันที่ พ.ศ. เต็ม", () => {
  assert.equal(thaiDigits("ที่ พล 0333.309/"), "ที่ พล ๐๓๓๓.๓๐๙/");
  assert.equal(thaiLongDate("2026-12-03"), "๓ ธันวาคม ๒๕๖๙");
  assert.equal(thaiLongDate(""), "");
  assert.equal(thaiBaht(1234.5), "๑,๒๓๔.๕๐");
});

test("ตรวจ body", () => {
  const base = {
    doc_prefix: "ที่ พล 0333.309/", org_address: "โรงพยาบาล", postcode: "65110", phone: "", fax: "", issuer_unit: "", signer_name: "", signer_position: "",
    slogan1: "", slogan2: "", body_intro: "x", body_closing: "y", banks: [{ bank: "กรุงไทย", account_no: "1", account_name: "รพ." }, { bank: "", account_no: "", account_name: "" }],
    wait_days: 30, interval_months: 1, max_rounds: 3, envelope: "DL",
  };
  const ok = parseSetting(base);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.banks.length, 1);
  assert.equal(parseSetting({ ...base, wait_days: -1 }).ok, false);
  assert.equal(parseSetting({ ...base, envelope: "A4" }).ok, false);
  assert.equal(parseIssue({ hns: [] }).ok, false);
  assert.deepEqual(parseIssue({ hns: ["1", "1"] }), { ok: true, value: ["1"] });
  const ref = [{ patient_type: "OP", ref: "1" }];
  assert.equal(parseAgency({ refs: ref, status: "refused", status_date: "2026-12-01", note: " " }, "2026-12-03").ok, false);
  assert.equal(parseAgency({ refs: ref, status: "billed", status_date: "2026-12-04", note: "" }, "2026-12-03").ok, false);
  assert.equal(parseAgency({ refs: ref, status: "billed", status_date: "2026-02-30", note: "" }, "2026-12-03").ok, false);
  assert.equal(parseAgency({ refs: ref, status: "refused", status_date: "2026-12-01", note: "ไม่อนุมัติ" }, "2026-12-03").ok, true);
  assert.equal(imageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png");
  assert.equal(imageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(imageMime(new TextEncoder().encode("<svg")), null);
});
