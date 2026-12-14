// รัน: node --test src/app/api/fund/inst-received/inst.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_RIGHTS, buildCases, buildReport, channelOf, parseRights, splitByWeight } from "./inst.ts";

const item = (icode, adp_code = "8701") => ({ icode, name: `ชื่อ ${icode}`, price: 700, unit: "อัน", adp_code, active: true });
const items = [item("A"), item("B", "8902"), item("C")];
const line = (vn, icode, claim, pttype = "77") => ({ vn, vstdate: "2026-01-05", pttype, icode, qty: 1, claim });
const rep = (vn, extra = {}) => ({ vn, rep_no: `R${vn}`, status: "pass", codes: [], inst_rep: 0, ...extra });

test("splitByWeight: ผลรวมเท่าเดิมถึงสตางค์", () => {
  assert.deepEqual(splitByWeight(100, [1, 1, 1]), [33.33, 33.34, 33.33]);
  assert.deepEqual(splitByWeight(650, [600, 190]), [493.67, 156.33]);
  assert.deepEqual(splitByWeight(0, [600, 190]), [0, 0]);
  assert.deepEqual(splitByWeight(50, [0, 0]), [50, 0]);
  for (const total of [0.01, 1234.57, 999.99]) {
    const sum = splitByWeight(total, [350, 600, 190, 700]).reduce((s, n) => s + Math.round(n * 100), 0);
    assert.equal(sum, Math.round(total * 100));
  }
});

test("เหตุที่ยอดรับไม่เท่ายอดเบิก ตามลำดับ", () => {
  const one = (r, stm) => buildCases(items, [line("1", "A", 700)], r ? [rep("1", r)] : [], stm == null ? [] : [{ vn: "1", inst: stm }])[0];
  assert.equal(one({ inst_rep: 700 }, 700).reason, null);
  assert.equal(one(null).reason, "no_rep");
  assert.equal(one({ status: "c", codes: ["354", "357"] }).reason, "c357");
  assert.equal(one({ status: "c", codes: ["801"] }).reason, "c_other");
  assert.equal(one({ status: "deny", codes: [] }).reason, "c_other");
  assert.equal(one({ inst_rep: 700 }).reason, "wait_stm");
  assert.equal(one({ inst_rep: 500 }, 500).reason, "underpaid");
  assert.deepEqual([one({ inst_rep: 500 }, 500).received, one({ inst_rep: 500 }, 500).missing], [500, 200]);
});

test("VN เดียวหลายอุปกรณ์แบ่งยอดรับ และนับ VN เดียว", () => {
  const cases = buildCases(items, [line("1", "A", 700), line("1", "C", 300), line("2", "B", 4400, "74")], [rep("1", { inst_rep: 500 }), rep("2", { status: "c", codes: ["357"] })], [{ vn: "1", inst: 500 }]);
  assert.deepEqual(cases.map((c) => c.received), [350, 150, 0]);
  assert.equal(new Set(cases.map((c) => c.id)).size, 3);
  const r = buildReport(items, cases, DEFAULT_RIGHTS);
  assert.deepEqual(r.by[0], { visits: 1, qty: 2, claim: 1000, received: 500, missing: 500 });
  assert.deepEqual(r.total, { visits: 2, qty: 3, claim: 5400, received: 500, missing: 4900 });
  assert.deepEqual(r.reasons.map((x) => [x.key, x.total.missing]), [["c357", 4400], ["underpaid", 500]]);
  // ทุกเหตุรวมกัน = ไม่พบยอดรับ และทุกอุปกรณ์รวมกัน = ยอดรวม
  assert.equal(r.reasons.reduce((s, x) => s + x.total.missing, 0), r.total.missing);
  assert.equal(r.items.reduce((s, x) => s + x.total.received, 0), r.total.received);
});

test("parseRights: allowlist และลำดับคงที่ ; ช่องทางสิทธิคนพิการ", () => {
  assert.deepEqual(parseRights(null), ["77", "74"]);
  assert.deepEqual(parseRights("D1,77"), ["77", "D1"]);
  assert.equal(parseRights("77,89"), null);
  assert.equal(channelOf("8902"), "Disability");
  assert.equal(channelOf("8708"), "e-Claim");
});
