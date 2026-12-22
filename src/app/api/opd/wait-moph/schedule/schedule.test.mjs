// รัน: node --test src/app/api/opd/wait-moph/schedule/schedule.test.mjs ; ตัวรันและ API ทดสอบใน ../route.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { datesOf, dueRun, incompleteDates, lastRun, nextRun, pausedUntil, settingsError, TIMES, windowOf } from "./schedule.ts";

const th = (s) => Date.parse(`${s.replace(" ", "T")}:00+07:00`);
const sched = (o = {}) => ({
  enabled: true, send_time: "23:50", paused_until: null, first_enabled_on: "2026-12-01", updated_by: "ก", updated_at: "", updated_ms: th("2026-12-01 10:00"), last_run: null, complete_dates: [], ...o,
});
const run = (o = {}) => ({ date: "2026-12-22", time: "23:50", done: false, attempts: 0, retry_at: null, error: null, dates: [], ...o });
const due = (o, now) => {
  const d = dueRun(sched(o), th(now));
  return d && `${d.date} ${d.time}`;
};
const days = (from, to) => {
  const out = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

test("ถึงเวลา: ตั้งแต่เวลาเริ่มถึงก่อน 23 นาที ข้ามเที่ยงคืนยังเป็นของวันเดิม ไม่เกิน 00:13 ทุกเวลาที่เลือกได้", () => {
  assert.equal(due({}, "2026-12-22 23:49"), null);
  assert.equal(due({}, "2026-12-22 23:50"), "2026-12-22 23:50");
  assert.equal(due({}, "2026-12-23 00:12"), "2026-12-22 23:50");
  assert.equal(due({}, "2026-12-23 00:13"), null);
  assert.equal(due({}, "2027-01-01 00:05"), "2026-12-31 23:50");
  assert.equal(due({ send_time: "06:00" }, "2026-12-22 06:22"), "2026-12-22 06:00");
  assert.equal(due({ send_time: "06:00" }, "2026-12-22 06:23"), null);
  assert.equal(due({ enabled: false }, "2026-12-22 23:55"), null);
  assert.deepEqual([TIMES[0], TIMES.at(-1), TIMES.length], ["06:00", "23:50", 108]);
  for (const t of TIMES) assert.ok(windowOf("2026-12-22", t).end <= th("2026-12-23 00:13"), t);
});

test("รอบที่เริ่มแล้ว: ทำต่อจนเสร็จ รอเวลาลองใหม่ ; บันทึกตั้งค่าหลังเวลาเริ่มไม่เริ่มรอบของวันนี้ แต่ไม่หยุดรอบที่ทำอยู่", () => {
  const now = "2026-12-22 23:55";
  assert.equal(due({ last_run: run() }, now), "2026-12-22 23:50");
  assert.equal(due({ last_run: run({ done: true }) }, now), null);
  assert.equal(due({ last_run: run({ retry_at: th(now) + 1 }) }, now), null);
  assert.equal(due({ last_run: run({ retry_at: th(now) }) }, now), "2026-12-22 23:50");
  const updated_ms = th("2026-12-22 23:51");
  assert.equal(due({ updated_ms }, now), null);
  assert.equal(due({ updated_ms }, "2026-12-23 23:50"), "2026-12-23 23:50");
  assert.equal(due({ updated_ms, last_run: run() }, now), "2026-12-22 23:50");
});

test("เปลี่ยนเวลา: เวลาที่ผ่านแล้วเริ่มพรุ่งนี้ ; เลื่อนไปหลังรอบที่จบแล้วในวันเดียวกัน = ส่งอีกรอบ ; รอบที่ยังไม่จบใช้เวลาเดิมของมัน", () => {
  const early = run({ time: "15:00", done: true });
  const saved = { updated_ms: th("2026-12-22 16:00"), last_run: early };
  assert.equal(due({ ...saved, send_time: "14:50" }, "2026-12-22 16:01"), null);
  assert.equal(nextRun(sched({ ...saved, send_time: "14:50" }), th("2026-12-22 16:01")), "2026-12-23 14:50");
  assert.equal(nextRun(sched({ ...saved, send_time: "21:00" }), th("2026-12-22 16:01")), "2026-12-22 21:00");
  assert.equal(due({ ...saved, send_time: "21:00" }, "2026-12-22 21:00"), "2026-12-22 21:00");
  assert.equal(due({ ...saved, send_time: "21:00", last_run: run({ time: "21:00", done: true }) }, "2026-12-22 21:05"), null);
  const mid = { updated_ms: th("2026-12-22 15:05"), send_time: "15:10", last_run: run({ time: "15:00" }) };
  assert.equal(due(mid, "2026-12-22 15:12"), "2026-12-22 15:00");
  assert.equal(due(mid, "2026-12-22 15:23"), "2026-12-22 15:10");
});

test("พัก: รวมวันที่เลือก แล้วเริ่มเองวันถัดไป ; พักหรือปิดระหว่างรอบ = หยุดรอบนั้น แม้ข้ามเที่ยงคืน", () => {
  const p = { paused_until: "2026-12-24" };
  for (const d of ["2026-12-22", "2026-12-24"]) assert.equal(due(p, `${d} 23:55`), null);
  assert.equal(due(p, "2026-12-25 00:05"), null);
  assert.equal(due(p, "2026-12-25 23:50"), "2026-12-25 23:50");
  assert.equal(nextRun(sched(p), th("2026-12-22 10:00")), "2026-12-25 23:50");
  assert.equal(nextRun(sched({ paused_until: "2026-12-21" }), th("2026-12-22 10:00")), "2026-12-22 23:50");
  assert.deepEqual(["2026-12-24 23:59", "2026-12-25 00:00"].map((t) => pausedUntil(sched(p), th(t))), ["2026-12-24", null]);
  const last_run = run();
  assert.equal(due({ paused_until: "2026-12-22", last_run }, "2026-12-23 00:05"), null);
  assert.equal(due({ enabled: false, last_run }, "2026-12-22 23:55"), null);
  assert.match(lastRun(sched({ paused_until: "2026-12-22", last_run }), th("2026-12-23 00:05")).error, /พัก/);
});

test("ครั้งถัดไป", () => {
  assert.equal(nextRun(sched(), th("2026-12-22 10:00")), "2026-12-22 23:50");
  assert.equal(nextRun(sched(), th("2026-12-31 23:55")), "2027-01-01 23:50");
  assert.equal(nextRun(sched({ enabled: false }), th("2026-12-22 10:00")), null);
});

test("วันที่ส่ง: วันนั้น ย้อน 3 วันเสมอ แล้ววันที่ 4–14 ที่ยังไม่ครบ เก่าก่อน ; ไม่ก่อนวันที่เปิดครั้งแรก เว้นแต่เคยส่ง", () => {
  const recent = ["2026-12-22", "2026-12-21", "2026-12-20", "2026-12-19"];
  assert.deepEqual(datesOf(sched(), "2026-12-22", []), [...recent, ...days("2026-12-08", "2026-12-18")]);
  const complete_dates = days("2026-12-01", "2026-12-21");
  assert.deepEqual(datesOf(sched({ complete_dates }), "2026-12-22", []), recent);
  assert.deepEqual(datesOf(sched({ complete_dates: complete_dates.filter((d) => !["2026-12-10", "2026-12-15"].includes(d)) }), "2026-12-22", []), [...recent, "2026-12-10", "2026-12-15"]);
  assert.deepEqual(datesOf(sched({ first_enabled_on: "2026-12-22" }), "2026-12-22", []), ["2026-12-22"]);
  const sent = [["2026-12-20", true], ["2026-12-12", false], ["2026-12-11", true]].map(([visit_date, complete]) => ({ visit_date, complete }));
  assert.deepEqual(datesOf(sched({ first_enabled_on: "2026-12-22" }), "2026-12-22", sent), ["2026-12-22", "2026-12-20", "2026-12-12"]);
});

test("วันที่ยังไม่ครบ: ปกติเป็นศูนย์ ; นับวันที่พัก ปิด หรือเหลือ ; ไม่นับวันที่ยังไม่ถึงรอบ", () => {
  const dates = (o) => [{ date: "2026-12-22", visits: 5, left: 0, rejected: [], done: true, error: null, ...o }];
  const s = (o = {}) => sched({ first_enabled_on: "2026-12-15", complete_dates: days("2026-12-15", "2026-12-21"), last_run: run({ done: true, dates: dates() }), ...o });
  assert.deepEqual(incompleteDates(s(), [], th("2026-12-23 08:00")), []);
  assert.deepEqual(incompleteDates(s({ last_run: run({ done: true, dates: dates({ left: 2 }) }) }), [], th("2026-12-23 08:00")), ["2026-12-22"]);
  assert.deepEqual(incompleteDates(s({ last_run: run({ date: "2026-12-21", done: true }) }), [], th("2026-12-22 08:00")), []);
  assert.deepEqual(incompleteDates(s({ paused_until: "2026-12-30" }), [], th("2026-12-25 08:00")), ["2026-12-23", "2026-12-24"]);
  assert.deepEqual(incompleteDates(s(), [{ visit_date: "2026-12-23", complete: true }], th("2026-12-25 08:00")), ["2026-12-24"]);
  assert.equal(incompleteDates(s({ complete_dates: [] }), [], th("2027-02-01 08:00")).length, 14);
});

test("ผลรอบล่าสุด: ไม่ครบ หยุดกลางทาง และรอบที่ไม่ได้ทำงาน ต้องเป็น failed", () => {
  const state = (o, now) => lastRun(sched(o), th(now))?.state ?? null;
  assert.equal(state({ updated_ms: th("2026-12-22 10:00") }, "2026-12-22 12:00"), null);
  assert.equal(state({ last_run: run() }, "2026-12-22 23:55"), "running");
  assert.equal(state({ last_run: run({ retry_at: th("2026-12-22 23:57") }) }, "2026-12-22 23:55"), "waiting");
  assert.equal(state({ last_run: run({ done: true }) }, "2026-12-23 08:00"), "ok");
  assert.equal(state({ last_run: run({ done: true, error: "x" }) }, "2026-12-23 08:00"), "failed");
  assert.equal(state({ last_run: run({ done: true, dates: [{ date: "2026-12-22", visits: 3, left: 1, rejected: ["1"], done: true, error: "ไม่รับ" }] }) }, "2026-12-23 08:00"), "failed");
  assert.match(lastRun(sched({ last_run: run() }), th("2026-12-23 08:00")).error, /หมดช่วงเวลา/);
  assert.match(lastRun(sched({ enabled: false, last_run: run() }), th("2026-12-22 23:55")).error, /ถูกปิด/);
  const missed = lastRun(sched({ last_run: run({ date: "2026-12-21", done: true }) }), th("2026-12-23 08:00"));
  assert.deepEqual([missed.date, missed.state], ["2026-12-22", "failed"]);
  const old = run({ date: "2026-12-02", done: true });
  assert.equal(state({ enabled: false, last_run: old }, "2026-12-23 08:00"), "ok");
  assert.equal(state({ paused_until: "2026-12-22", last_run: old }, "2026-12-23 08:00"), "ok"); // พักไว้ ไม่ใช่ไม่ได้ทำงาน
});

test("ตรวจค่าที่บันทึก: 06:00–23:50 ; พักวันนี้ถึง 60 วัน ; เปิดต้องยืนยันว่าปิด HIS Connect", () => {
  const now = th("2026-12-22 10:00");
  const ok = { enabled: true, send_time: "23:50", paused_until: null, his_connect_off: true };
  const err = (o) => settingsError({ ...ok, ...o }, now);
  assert.equal(err({}), null);
  assert.equal(err({ enabled: false, his_connect_off: undefined }), null);
  for (const send_time of TIMES) assert.equal(err({ send_time }), null, send_time);
  for (const send_time of ["05:59", "23:51", "24:00", "00:10", "20:60", "8:00", "23:50\n", 2350, null]) assert.match(err({ send_time }), /06:00–23:50/, String(send_time));
  for (const paused_until of ["2026-12-22", "2027-02-20"]) assert.equal(err({ paused_until }), null, paused_until);
  for (const paused_until of [undefined, "", "2026-12-21", "2027-02-21", "2027-02-30", "2026-13-01", 20261223]) assert.match(err({ paused_until }), /พัก/, String(paused_until));
  for (const his_connect_off of [undefined, false, "true", 1]) assert.match(err({ his_connect_off }), /HIS Connect/);
  for (const b of [null, [], "x", {}, { ...ok, enabled: "true" }]) assert.match(settingsError(b, now), /enabled/);
});
