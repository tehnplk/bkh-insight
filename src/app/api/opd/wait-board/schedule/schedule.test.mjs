// รัน: node --test src/app/api/opd/wait-board/schedule/schedule.test.mjs ; ตัวรันและ API ทดสอบใน ../route.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_ROUNDS, dueRuns, neverFullDay, nextRun, parseSettings } from "./schedule.ts";

const th = (s) => Date.parse(`${s.replace(" ", "T")}:00+07:00`);
// 2026-12-14 = วันจันทร์
const sched = (rounds, o = {}) => ({
  enabled: true, skip_weekend: false, updated_ms: 0,
  rounds: rounds.map((r) => { const [time, target = "yesterday"] = r.split(" "); return { time, target }; }),
  ...o,
});
const keys = (s, now) => dueRuns(s, th(now)).map((r) => `${r.run_key} > ${r.record_date}`);

test("ถึงรอบตั้งแต่เวลารอบถึง 60 นาทีหลังจากนั้น ; ปิดอยู่ไม่มีรอบ", () => {
  const s = sched(["06:00"]);
  assert.deepEqual(keys(s, "2026-12-15 05:59"), []);
  assert.deepEqual(keys(s, "2026-12-15 06:00"), ["2026-12-15 06:00 > 2026-12-14"]);
  assert.deepEqual(keys(s, "2026-12-15 07:00"), ["2026-12-15 06:00 > 2026-12-14"]);
  assert.deepEqual(keys(s, "2026-12-15 07:01"), []);
  assert.deepEqual(keys({ ...s, enabled: false }, "2026-12-15 06:00"), []);
  assert.deepEqual(keys(sched(["06:30 today", "06:00"]), "2026-12-15 06:40"), ["2026-12-15 06:00 > 2026-12-14", "2026-12-15 06:30 > 2026-12-15"]);
});

test("ข้ามเที่ยงคืน: รอบ 23:30 ยังเป็นของวันเดิมและข้อมูลของวันเดิม ; ข้ามเดือนและปี", () => {
  assert.deepEqual(keys(sched(["23:30 today"]), "2027-01-01 00:10"), ["2026-12-31 23:30 > 2026-12-31"]);
  assert.deepEqual(keys(sched(["23:30"]), "2027-01-01 00:30"), ["2026-12-31 23:30 > 2026-12-30"]);
  assert.deepEqual(keys(sched(["23:30"]), "2027-01-01 00:31"), []);
  assert.deepEqual(keys(sched(["00:05"]), "2027-01-01 00:05"), ["2027-01-01 00:05 > 2026-12-31"]);
});

test("บันทึกตั้งค่าหลังเวลารอบ = ไม่ยิงรอบที่ผ่านไปแล้ว รอบถัดไปทำงานปกติ", () => {
  const s = sched(["06:00"], { updated_ms: th("2026-12-15 06:00") + 1 });
  assert.deepEqual(keys(s, "2026-12-15 06:30"), []);
  assert.deepEqual(keys(s, "2026-12-16 06:00"), ["2026-12-16 06:00 > 2026-12-15"]);
  assert.equal(keys({ ...s, updated_ms: th("2026-12-15 05:59") }, "2026-12-15 06:30").length, 1);
});

test("ข้ามเสาร์-อาทิตย์ดูจากวันของข้อมูล ไม่ใช่วันที่รัน", () => {
  const s = sched(["06:00", "20:00 today"], { skip_weekend: true });
  // เสาร์ 19: ส่งข้อมูลวันศุกร์ได้ แต่ไม่ส่งของวันเสาร์
  assert.deepEqual(keys(s, "2026-12-19 06:00"), ["2026-12-19 06:00 > 2026-12-18"]);
  assert.deepEqual(keys(s, "2026-12-19 20:00"), []);
  // จันทร์ 21: ไม่ส่งของวันอาทิตย์ แต่ส่งของวันจันทร์
  assert.deepEqual(keys(s, "2026-12-21 06:00"), []);
  assert.deepEqual(keys(s, "2026-12-21 20:00"), ["2026-12-21 20:00 > 2026-12-21"]);
});

test("รอบถัดไป", () => {
  const next = (s, now) => { const r = nextRun(s, th(now)); return r && `${r.run_key} > ${r.record_date} ${r.target}`; };
  const s = sched(["20:00 today", "06:00"]);
  assert.equal(next(s, "2026-12-15 05:59"), "2026-12-15 06:00 > 2026-12-14 yesterday");
  assert.equal(next(s, "2026-12-15 06:00"), "2026-12-15 20:00 > 2026-12-15 today");
  assert.equal(next(s, "2026-12-31 20:00"), "2027-01-01 06:00 > 2026-12-31 yesterday");
  assert.equal(next(sched(["06:00"], { skip_weekend: true }), "2026-12-19 06:01"), "2026-12-22 06:00 > 2026-12-21 yesterday");
  assert.equal(next(sched(["06:00 today"], { skip_weekend: true }), "2026-12-18 06:01"), "2026-12-21 06:00 > 2026-12-21 today");
  assert.equal(next({ ...s, enabled: false }, "2026-12-15 05:59"), null);
  assert.equal(next(sched([]), "2026-12-15 05:59"), null);
});

test("ผลไม่ขึ้นกับ TZ ของเครื่อง", () => {
  const tz = process.env.TZ;
  try {
    for (const z of ["UTC", "America/New_York", "Pacific/Auckland"]) {
      process.env.TZ = z;
      assert.deepEqual(keys(sched(["00:05", "06:00"]), "2026-12-15 00:06"), ["2026-12-15 00:05 > 2026-12-14"], z);
      assert.equal(nextRun(sched(["06:00"]), th("2026-12-15 00:06")).run_key, "2026-12-15 06:00", z);
    }
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});

test("ตรวจค่าที่บันทึก: เวลา ช่วงต้องห้าม ซ้ำ จำนวน และชนิด ; เรียงตามเวลาและตัด field อื่น", () => {
  const parse = (rounds, o = {}) => parseSettings({ enabled: true, skip_weekend: false, rounds, ...o });
  const r = (time, target = "today") => ({ time, target });
  assert.deepEqual(parse([r("20:00"), { ...r("06:00", "yesterday"), x: 1 }]).value, { enabled: true, skip_weekend: false, rounds: [r("06:00", "yesterday"), r("20:00")] });
  for (const ok of ["00:00", "00:14", "02:31", "23:59"]) assert.equal(parse([r(ok)]).error, null, ok);
  for (const bad of ["00:15", "01:00", "02:30"]) assert.match(parse([r(bad)]).error, /00:15–02:30/, bad);
  for (const bad of ["24:00", "6:00", "06:60", "06:00:00", "", null, 600]) assert.match(parse([r(bad)]).error, /HH:MM/, String(bad));
  assert.match(parse([r("06:00", "tomorrow")]).error, /yesterday/);
  assert.match(parse([r("06:00"), r("06:00", "yesterday")]).error, /ซ้ำ/);
  const many = Array.from({ length: MAX_ROUNDS + 1 }, (_, i) => r(`${10 + i}:00`));
  assert.match(parse(many).error, /12 รอบ/);
  assert.equal(parse(many.slice(1)).error, null);
  assert.match(parse([]).error, /อย่างน้อย 1 รอบ/);
  assert.equal(parse([], { enabled: false }).error, null);
  for (const b of [null, "x", {}, { enabled: 1, skip_weekend: false, rounds: [] }, { enabled: true, rounds: [r("06:00")] }, { enabled: true, skip_weekend: false, rounds: [null] }]) {
    assert.ok(parseSettings(b).error, JSON.stringify(b));
  }
});

test("เตือนเมื่อมีแต่รอบของวันนี้", () => {
  assert.equal(neverFullDay([]), false);
  assert.equal(neverFullDay([{ time: "20:00", target: "today" }]), true);
  assert.equal(neverFullDay([{ time: "20:00", target: "today" }, { time: "06:00", target: "yesterday" }]), false);
});
