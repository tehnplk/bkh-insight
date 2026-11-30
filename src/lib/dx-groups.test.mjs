// รัน: node --test src/lib/dx-groups.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { DX_GROUPS, dxGroupSql, parseDx } from "./dx-groups.ts";

test("parseDx: ไม่ส่ง dx = ไม่กรอง ไม่สน dxpos ที่ถูกต้อง", () => {
  assert.equal(parseDx(null, null), null);
  assert.equal(parseDx("", "pdx"), null);
  assert.equal(parseDx(" , ", null), null);
});

test("parseDx: key ซ้ำตัดออก ตำแหน่งเริ่มต้น all", () => {
  assert.deepEqual(parseDx("malnutrition,malnutrition", null), { keys: ["malnutrition"], pos: "all" });
  assert.deepEqual(parseDx("malnutrition", "sdx"), { keys: ["malnutrition"], pos: "sdx" });
});

test("parseDx: key หรือ dxpos ที่ไม่รู้จัก = invalid", () => {
  assert.equal(parseDx("bogus", null), "invalid");
  assert.equal(parseDx("malnutrition,bogus", null), "invalid");
  assert.equal(parseDx("malnutrition", "x"), "invalid");
  assert.equal(parseDx(null, "x"), "invalid");
});

// S–T ที่ทั้ง AN ไม่มี V–Y
const INJURY =
  "((LEFT(dg.icd10, 3) BETWEEN ? AND ?) AND NOT EXISTS (SELECT 1 FROM iptdiag nx WHERE nx.an = dg.an AND (LEFT(nx.icd10, 3) BETWEEN ? AND ?)))";
const COLS = { icd10: "dg.icd10", an: "dg.an", diagtype: "dg.diagtype" };

test("dxGroupSql: S/T ไม่มี V–Y ใช้ NOT EXISTS ของ AN เดียวกัน", () => {
  assert.deepEqual(parseDx("injury_no_ext", "sdx"), { keys: ["injury_no_ext"], pos: "sdx" });
  assert.deepEqual(dxGroupSql(COLS, ["injury_no_ext"]), { sql: INJURY, params: ["S00", "T98", "V00", "Y99"] });
});

test("dxGroupSql: หลายกลุ่มเป็น OR, NOT EXISTS ไม่กระทบกลุ่มอื่น, params ตามลำดับ ? ไม่ขึ้นกับลำดับที่เลือก", () => {
  const both = { sql: `((LEFT(dg.icd10, 3) BETWEEN ? AND ?) OR ${INJURY})`, params: ["E40", "E46", "S00", "T98", "V00", "Y99"] };
  assert.deepEqual(dxGroupSql(COLS, ["malnutrition", "injury_no_ext"]), both);
  assert.deepEqual(dxGroupSql(COLS, ["injury_no_ext", "malnutrition"]), both);
  assert.equal(dxGroupSql(COLS, ["malnutrition", "injury_no_ext"], "pdx").sql, `(${both.sql} AND dg.diagtype = '1')`);
});

test("dxGroupSql: pdx/sdx กรองเฉพาะแถว S/T ไม่กรอง V–Y", () => {
  assert.equal(dxGroupSql(COLS, ["injury_no_ext"], "pdx").sql, `(${INJURY} AND dg.diagtype = '1')`);
  assert.equal(dxGroupSql(COLS, ["injury_no_ext"], "sdx").sql, `(${INJURY} AND (dg.diagtype IS NULL OR dg.diagtype <> '1'))`);
});

test("dxGroupSql: OPD (ส่ง vn) ใช้ NOT EXISTS ของ ovstdiag ใน VN เดียวกัน", () => {
  const cols = { icd10: "dg.icd10", vn: "dg.vn", diagtype: "dg.diagtype" };
  const injury =
    "((LEFT(dg.icd10, 3) BETWEEN ? AND ?) AND NOT EXISTS (SELECT 1 FROM ovstdiag nx WHERE nx.vn = dg.vn AND (LEFT(nx.icd10, 3) BETWEEN ? AND ?)))";
  const both = `((LEFT(dg.icd10, 3) BETWEEN ? AND ?) OR ${injury})`;
  assert.deepEqual(dxGroupSql(cols, ["injury_no_ext"]), { sql: injury, params: ["S00", "T98", "V00", "Y99"] });
  assert.deepEqual(dxGroupSql(cols, ["injury_no_ext", "malnutrition"]), { sql: both, params: ["E40", "E46", "S00", "T98", "V00", "Y99"] });
  assert.equal(dxGroupSql(cols, ["injury_no_ext"], "pdx").sql, `(${injury} AND dg.diagtype = '1')`);
  assert.equal(dxGroupSql(cols, ["injury_no_ext", "malnutrition"], "sdx").sql, `(${both} AND (dg.diagtype IS NULL OR dg.diagtype <> '1'))`);
  assert.throws(() => dxGroupSql({ icd10: "dg.icd10", vn: "dg.vn" }, ["injury_no_ext"], "pdx"), /diagtype/);
});

test("dxGroupSql: ขาดคอลัมน์ที่ต้องใช้ = throw ไม่ได้ SQL ที่มี undefined", () => {
  assert.throws(() => dxGroupSql({ icd10: "d.icd10" }, ["malnutrition", "injury_no_ext"]), /an หรือ vn/);
  assert.throws(() => dxGroupSql({ icd10: "d.icd10" }, ["malnutrition"], "pdx"), /diagtype/);
});

test("dxGroupSql: ช่วงเป็น bind parameter จาก DX_GROUPS", () => {
  assert.deepEqual(dxGroupSql({ icd10: "d.icd10" }, ["malnutrition"]), {
    sql: "(LEFT(d.icd10, 3) BETWEEN ? AND ?)",
    params: ["E40", "E46"],
  });
  assert.equal(DX_GROUPS.find((g) => g.key === "malnutrition")?.ranges[0].join("-"), "E40-E46");
});

test("dxGroupSql: ตำแหน่งรหัส sdx รวม diagtype ว่าง", () => {
  const cols = { icd10: "dg.icd10", diagtype: "dg.diagtype" };
  assert.equal(dxGroupSql(cols, ["malnutrition"], "pdx").sql, "((LEFT(dg.icd10, 3) BETWEEN ? AND ?) AND dg.diagtype = '1')");
  assert.equal(
    dxGroupSql(cols, ["malnutrition"], "sdx").sql,
    "((LEFT(dg.icd10, 3) BETWEEN ? AND ?) AND (dg.diagtype IS NULL OR dg.diagtype <> '1'))",
  );
});
