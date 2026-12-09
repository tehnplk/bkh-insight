// รัน: node --test src/lib/xlsx.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { xlsxResponse } from "./xlsx.ts";

const read = async (res) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  return wb.getWorksheet("data");
};
const cols = [{ key: "name", header: "ปีงบ 2569" }, { key: "v", header: "ต.ค. 68", type: "decimal4" }];
const rows = [{ name: "ward A", v: "1.5", kind: "ward" }, { name: "รวม", v: 3, kind: "total" }];

test("ไม่ส่ง opts: หัวคอลัมน์แถวแรก ไม่มีเส้น/สี (ผู้เรียกเดิมไม่เปลี่ยน)", async () => {
  const ws = await read(await xlsxResponse("a.xlsx", cols, rows));
  assert.equal(ws.getCell("A1").value, "ปีงบ 2569");
  assert.equal(ws.getCell("B2").value, 1.5);
  assert.equal(ws.getCell("B2").border?.top, undefined);
  assert.equal(ws.views[0].ySplit, 1);
});

test("title + borders + rowStyle: แถวชื่อรายงาน ผสานช่อง หัวค้าง แถวรวมมีสีและตัวหนาเฉพาะแถวนั้น", async () => {
  const ws = await read(await xlsxResponse("a.xlsx", cols, rows, {
    title: "รายงาน", borders: true, rowStyle: (r) => (r.kind === "total" ? { fill: "FFFFC000", bold: true } : undefined),
  }));
  assert.equal(ws.getCell("A1").value, "รายงาน");
  assert.equal(ws.getCell("B1").master.address, "A1");
  assert.equal(ws.getCell("A2").value, "ปีงบ 2569");
  assert.equal(ws.views[0].ySplit, 2);
  assert.equal(ws.getCell("B3").value, 1.5);
  assert.equal(ws.getCell("B3").numFmt, "#,##0.0000");
  assert.equal(ws.getCell("B3").border.top.style, "thin");
  assert.equal(ws.getCell("A3").fill?.fgColor, undefined);
  assert.notEqual(ws.getCell("A3").font?.bold, true);
  assert.equal(ws.getCell("B4").fill.fgColor.argb, "FFFFC000");
  assert.equal(ws.getCell("B4").font.bold, true);
  assert.equal(ws.getCell("B4").numFmt, "#,##0.0000");
  assert.equal(ws.getCell("A4").border.left.style, "thin");
});
