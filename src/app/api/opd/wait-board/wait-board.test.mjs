// รัน: node --test src/app/api/opd/wait-board/wait-board.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { MONTH_SQL } from "../overview/sql.ts";
import { DAY_SQL } from "./sql.ts";
import { GROUPS, avgMin, boardAgg, buildBoard, buildDay, dayBefore, isIsoDate, parseBoard, parseSkip, sendRows, skipFromUrl, summarize, toRecords } from "./wait-board.ts";

// SUM ของ MySQL คืนเป็น string
const raw = (opd_code, grp, patient_count, o = {}) => ({
  opd_code, opd_name: `แผนก ${opd_code}`, grp, patient_count, ws_n: 0, ws_sum: "0", wd_n: 0, wd_sum: "0", wdr_n: 0, wdr_sum: "0", ...o,
});
const day = () =>
  buildDay([
    raw("02", "W1", 10, { wd_n: 2, wd_sum: "1200" }),
    raw("01", "A1", 3, { ws_n: 3, ws_sum: "269", wd_n: 1, wd_sum: "6000", wdr_n: 3, wdr_sum: "0" }),
    raw("", "W1", 4, { wd_n: 4, wd_sum: "99999" }),
    raw(null, "W2", 1),
  ]);

test("ทุกแผนกครบ 8 กลุ่ม เรียงคงที่ กลุ่ม 0 รายเป็น 0/null และตัดแผนกว่างพร้อมนับ", () => {
  const { rows, skipped } = day();
  assert.equal(skipped, 5);
  const recs = toRecords(rows, "11253", "2026-12-13");
  assert.deepEqual(recs.map((r) => r.opd_code + r.patient_group), ["01", "02"].flatMap((c) => GROUPS.map((g) => c + g)));
  assert.deepEqual(recs[0], {
    hospcode: "11253", opd_code: "01", opd_name: "แผนก 01", record_date: "2026-12-13", patient_group: "A1", patient_count: 3,
    avg_wait_screen: 1, avg_wait_doctor: 100, avg_wait_drug: 0, // 269/3/60 = 1.49 ; วัดได้ 0 นาทีไม่ใช่ null
  });
  assert.deepEqual([recs[1].patient_count, recs[1].avg_wait_screen, recs[1].avg_wait_doctor, recs[1].avg_wait_drug], [0, null, null, null]);
  assert.deepEqual(buildDay([]), { rows: [], skipped: 0 });
  assert.throws(() => buildDay([raw("01", "X9", 1)]), /กลุ่มผู้ป่วย/);
});

test("ไม่มีชื่อแผนกใช้รหัสแทน", () => {
  assert.equal(buildDay([raw("77", "A1", 1, { opd_name: "" })]).rows[0].opd_name, "77");
});

test("สรุปจาก sum/n ไม่ใช่เฉลี่ยของเฉลี่ย", () => {
  const { groups, total } = summarize(day().rows);
  assert.equal(total.patients, 13);
  assert.equal(avgMin(total, "doctor"), 40); // (6000+1200)/3/60 ; เฉลี่ยของเฉลี่ย = 55
  assert.equal(groups.W1.patients, 10); // ไม่รวมแผนกว่าง
  assert.equal(avgMin(total, "screen"), 1);
});

const onBoard = (o) => ({ ...toRecords(day().rows, "11253", "2026-12-13")[0], sent_at: "2026-12-14 08:00:00", ...o });

test("กระดาน: กรองโรงพยาบาล/วันที่ ตรวจชนิด และถ่วงด้วย patient_count", () => {
  const rows = [onBoard(), onBoard({ hospcode: "10676", patient_count: "แถวของที่อื่นไม่ตรวจ" }), onBoard({ record_date: "2026-12-12" }), null];
  assert.equal(parseBoard({ rows }, "11253", "2026-12-13").length, 1);
  for (const bad of [{}, null, { rows: {} }]) assert.throws(() => parseBoard(bad, "11253", "2026-12-13"), /รูปแบบ/);
  for (const o of [{ patient_count: "3" }, { patient_count: -1 }, { avg_wait_drug: "18" }, { avg_wait_drug: undefined }, { patient_group: "Z" }, { sent_at: null }]) {
    assert.throws(() => parseBoard({ rows: [onBoard(o)] }, "11253", "2026-12-13"), /รูปแบบ/, JSON.stringify(o));
  }
  // แถวไม่มีค่าไม่เข้าตัวหาร
  const a = boardAgg([onBoard({ patient_count: 1, avg_wait_doctor: 10 }), onBoard({ patient_count: 3, avg_wait_doctor: 30 }), onBoard({ patient_count: 9, avg_wait_doctor: null })]);
  assert.deepEqual([a.patients, a.doctor], [13, 25]);
  assert.equal(boardAgg([]).screen, null);
});

test("เทียบกระดานกับชุดที่จะส่ง", () => {
  const recs = toRecords(day().rows, "11253", "2026-12-13");
  const same = recs.map((r) => ({ ...r, sent_at: "2026-12-14 08:00:00" }));
  assert.equal(buildBoard(same, recs).differs, 0);
  const old = { ...same[0], opd_code: "09", opd_name: "เก่า", patient_count: 2, sent_at: "2026-12-14 09:00:00" };
  const b = buildBoard([{ ...same[0], avg_wait_drug: 5 }, ...same.slice(2), old, { ...old, opd_code: "10", patient_count: 0 }], recs);
  assert.equal(b.differs, 2); // ค่าต่าง 1 + ไม่มีแถว 1
  assert.deepEqual(b.extra, [{ code: "09", name: "เก่า" }]);
  assert.equal(b.sent_at, "2026-12-14 08:00:00"); // เฉพาะแผนกในชุดนี้
  assert.equal(b.total.patients, 13);
  // ไม่ส่งแผนก 02: สรุป กระดาน และจำนวนต่างคิดเฉพาะ 01 ; 02 ที่มีค่าเก่าบนกระดานอยู่ใน extra
  const part = buildBoard(same.map((r) => (r.opd_code === "02" ? { ...r, avg_wait_doctor: 99 } : r)), toRecords(sendRows(day().rows, ["02", "77"]), "11253", "2026-12-13"));
  assert.deepEqual([part.differs, part.total.patients, part.extra], [0, 3, [{ code: "02", name: "แผนก 02" }]]);
  assert.equal(buildBoard([], recs).sent_at, null);
});

test("แผนกที่ไม่ส่ง: ไม่ส่ง field = [] รูปแบบผิด = null ; จาก URL ตัดส่วนที่ผิดออก", () => {
  assert.deepEqual(parseSkip(undefined), []);
  assert.deepEqual(parseSkip(["01", "01", "ER"]), ["01", "ER"]);
  for (const bad of [null, "01", {}, [1], [""], ["0 1"], ["1,2"], ["x".repeat(11)], Array(201).fill("01")]) assert.equal(parseSkip(bad), null, JSON.stringify(bad));
  assert.deepEqual(skipFromUrl("01,,<x>,02,01"), ["01", "02"]);
  assert.deepEqual([skipFromUrl(null), skipFromUrl("")], [[], []]);
  assert.equal(skipFromUrl(Array.from({ length: 300 }, (_, i) => i).join(",")).length, 200);
  assert.deepEqual([...new Set(sendRows(day().rows, ["01", "99"]).map((r) => r.opd_code))], ["02"]);
});

test("วันที่ ISO ต้องมีจริง", () => {
  for (const s of ["2026-12-14", "2028-02-29"]) assert.ok(isIsoDate(s), s);
  for (const s of ["2026-02-29", "2026-13-01", "2026-1-1", "2569-99-99", "", null, 20261214]) assert.ok(!isIsoDate(s), String(s));
  assert.equal(dayBefore("2026-01-01"), "2025-12-31");
});

test("นิยามเวลาใน SQL ตรงกับ /opd/overview และมี param เดียว", () => {
  assert.equal(DAY_SQL.split("?").length - 1, 1);
  assert.ok(!DAY_SQL.includes(";"));
  const wdr = "TIMESTAMPDIFF(SECOND, (SELECT MAX(t5.service_end_datetime) FROM ovst_service_time t5 WHERE t5.vn = y.vn AND t5.ovst_service_time_type_code = 'OPD-DOCTOR' AND t5.service_end_datetime <= y.rx_finish), y.rx_finish)";
  for (const part of [
    "TIMESTAMPDIFF(SECOND, y.reg_end, y.scr_beg) AS ws",
    "TIMESTAMPDIFF(SECOND, y.scr_end1, y.doc_beg) AS wd",
    wdr,
    "IF(o.ovstost = '99' AND EXISTS (SELECT 1 FROM opitemrece i FORCE INDEX (ix_vn) WHERE i.vn = o.vn AND i.icode LIKE '1%'), r.rx_last, s.doc_end1) AS rx_finish",
    ...[["NEW-VISIT', t.service_end", "reg_end"], ["SCREEN', t.service_begin", "scr_beg"], ["SCREEN', t.service_end", "scr_end1"], ["DOCTOR', t.service_begin", "doc_beg"], ["DOCTOR', t.service_end", "doc_end1"]]
      .map(([x, as]) => `MIN(IF(t.ovst_service_time_type_code = 'OPD-${x}_datetime, NULL)) AS ${as}`),
    "BETWEEN 0 AND 28800",
  ]) {
    // ชื่อดิบ scr_*0 ของ DAY_SQL: ต่างแค่ชื่อ เพราะเติมเวลาของ ER ก่อนใช้ (test ถัดไป)
    assert.ok(DAY_SQL.includes(part.replace("AS scr_beg", "AS scr_beg0").replace("AS scr_end1", "AS scr_end0")), `DAY_SQL: ${part}`);
    assert.ok(MONTH_SQL.includes(part), `MONTH_SQL: ${part}`);
  }
});

test("ER: ใช้ OPD-SCREEN ก่อน แล้วเวลาเริ่ม OPD-ER แล้ว triage ทั้งเริ่มและจบคัดกรอง", () => {
  for (const part of [
    "MIN(IF(t.ovst_service_time_type_code = 'OPD-ER', t.service_begin_datetime, NULL)) AS er_beg",
    "COALESCE(s.scr_beg0, s.er_beg, er.triage_datetime) AS scr_beg,",
    "COALESCE(s.scr_end0, s.er_beg, er.triage_datetime) AS scr_end1,",
    "LEFT JOIN er_regist er ON er.vn = o.vn",
  ]) {
    assert.ok(DAY_SQL.includes(part), part);
  }
});
