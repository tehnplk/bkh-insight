// รัน: node --test src/app/api/fund/stm-cases/cases.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { RANGE, exportLimitError, parseCaseFilter } from "./cases.ts";

test("เพดาน Excel: เกิน = ข้อความบอกจำนวน, doc เดียวไม่ตรวจ", () => {
  assert.equal(exportLimitError(100_000, 100_000, false), null);
  assert.match(exportLimitError(159_000, 100_000, false), /100,000.*159,000/);
  assert.equal(exportLimitError(159_000, 100_000, true), null);
});

const parse = (qs) => parseCaseFilter(new URLSearchParams(qs), 2570, 4);

test("doc มาก่อนช่วงเวลา และตัดช่องว่าง", () => {
  assert.deepEqual(parse("doc=%2011252_OP202512_01%20&fy=2569"), { ok: true, filter: { kind: "doc", doc: "11252_OP202512_01" } });
  assert.equal(parse(`doc=${"x".repeat(65)}`).ok, false);
});

test("ไม่มี fy = ทุกปีงบ, range = ให้ route อ่าน start/end", () => {
  assert.deepEqual(parse(""), { ok: true, filter: { kind: "all" } });
  assert.deepEqual(parse("doc=&fy="), { ok: true, filter: { kind: "all" } });
  assert.deepEqual(parse(`fy=${RANGE}`), { ok: true, filter: { kind: "range" } });
});

test("ปีงบ พ.ศ. = 1 ต.ค. ปีก่อน ถึง 30 ก.ย. ค.ศ.", () => {
  assert.deepEqual(parse("fy=2569"), { ok: true, filter: { kind: "fy", fy: 2569, start: "2025-10-01", end: "2026-09-30" } });
  assert.equal(parse("fy=2566").ok, true);
});

test("fy นอกช่วงหรือผิดรูปแบบ = error", () => {
  for (const fy of ["2565", "2571", "69", "2569x", "abcd"]) assert.equal(parse(`fy=${fy}`).ok, false, fy);
});
