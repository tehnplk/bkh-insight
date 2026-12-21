// รัน: node --test src/app/api/opd/wait-moph/
import assert from "node:assert/strict";
import test from "node:test";
import { DATA_SOURCE, buildPayload, countStages } from "./moph.ts";

const visit = (vn, o = {}) => ({
  hospcode: "11251 ", vn, visit_date: "2026-12-20", prescription_no: vn, triage_level: null, service_type: "1", register_type: "1",
  clinic_code: "001", clinic_type: "G", time_appointment: null, time_arrival: null,
  time_regis: "2026-12-20 08:00:00", time_finished: "2026-12-20 09:30:00.000", result_code: "N", ...o,
});

test("visit ครบช่องตามสเปก ไม่มี visit_id และขั้นตอน/รหัสโรคผูกกับ vn", () => {
  const data = buildPayload(
    [visit("1"), visit("2", { clinic_code: "011", clinic_type: "E", triage_level: 2, time_appointment: "2027-01-05 09:00:00" })],
    [
      { vn: "1", stage_code: "PE", time_start: "2026-12-20 08:40:00", time_end: "2026-12-20 08:50:00", reference_type: "DR", reference_code: "ว12345" },
      { vn: "1", stage_code: "SCR", time_start: "2026-12-20 08:10:00", time_end: "2026-12-20 08:15:00", reference_type: null, reference_code: null },
      { vn: "2", stage_code: "SCR", time_start: "2026-12-20 10:00:00", time_end: "2026-12-20 10:00:00", reference_type: null, reference_code: "" },
      { vn: "9", stage_code: "LAB", time_start: null, time_end: null, reference_type: null, reference_code: null },
    ],
    [{ vn: "1", diagtype: "1", diagcode_type: "WHO", diagcode: "J069" }],
  );
  assert.equal(data.length, 2);
  const [a, b] = data;
  assert.equal("visit_id" in a, false);
  assert.equal(a.hospcode, "11251");
  assert.equal(a.triage_level, "5"); // ไม่ใช่ ER ไม่มีระดับ = ค่าเริ่มต้นของสเปก
  assert.equal(a.time_finished, "2026-12-20 09:30:00");
  assert.equal(a.data_source, DATA_SOURCE);
  assert.deepEqual(a.opd_visit_timestamp.map((s) => s.stage_code), ["SCR", "PE"]); // เรียงตามเวลาเริ่ม
  assert.deepEqual(a.opd_visit_timestamp[1], {
    vn: "1", stage_code: "PE", reference_type: "DR", reference_code: "ว12345", clinic_code: "001", clinic_type: "G",
    time_start: "2026-12-20 08:40:00", time_end: "2026-12-20 08:50:00", detail: null,
  });
  assert.deepEqual(a.diagnosis_opd, [{ diagtype: 1, diagcode_type: "WHO", diagcode: "J069" }]);
  assert.equal(b.triage_level, "2");
  assert.equal(b.opd_visit_timestamp[0].clinic_type, "E");
  assert.equal(b.opd_visit_timestamp[0].reference_code, null);
  assert.deepEqual(b.diagnosis_opd, []);
  assert.deepEqual(countStages(data), { SCR: 2, PE: 1 }); // ขั้นตอนของ vn ที่ไม่อยู่ในวันไม่นับ
});

test("ER ไม่มีระดับ triage = N", () => {
  const [v] = buildPayload([visit("3", { clinic_type: "E" })], [], []);
  assert.equal(v.triage_level, "N");
  assert.deepEqual(v.opd_visit_timestamp, []);
});
