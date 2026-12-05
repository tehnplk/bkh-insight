// รัน: node --test src/components/thai-date-picker/thai-date-picker.test.mjs
// render ปฏิทินและ ReceiptNote จริงเป็น HTML (ไม่มี browser) ; การเปิด popover, โฟกัส และคีย์บอร์ดต้องตรวจใน browser
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const src = new URL("../../", import.meta.url);
registerHooks({
  resolve: (spec, ctx, next) => (spec.startsWith("@/") ? next(new URL(`${spec.slice(2)}.ts`, src).href, ctx) : next(spec, ctx)),
  load(url, ctx, next) {
    if (!url.endsWith(".tsx")) return next(url, ctx);
    const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX };
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions }).outputText };
  },
});
const { ThaiDatePicker } = await import("./thai-date-picker.tsx");
const { ThaiDateStepper } = await import("../thai-date-stepper/thai-date-stepper.tsx");
const { ReceiptNote, receiptMissing } = await import("../../app/(app)/fund/_components/receipt-note.tsx");

const html = (C, props) => renderToStaticMarkup(createElement(C, { label: "วันที่ใบเสร็จ", onChange() {}, ...props }));
const focusDay = (h) => /<button[^>]*data-iso="([^"]+)" tabindex="0"/i.exec(h)?.[1];
const stepOff = (h) => ["วันก่อนหน้า", "วันถัดไป"].map((l) => new RegExp(`aria-label="${l}" disabled=""`).test(h));

for (const [name, C] of [["ThaiDatePicker", ThaiDatePicker], ["ThaiDateStepper", ThaiDateStepper]]) {
  test(`${name} ยังไม่ได้เลือก: บอกสถานะทั้งที่เห็นและ screen reader ไม่มีวันที่เลือก ปุ่มเลื่อนวันกดไม่ได้ ปฏิทินเริ่มที่ max ในช่วงที่เลือกได้`, () => {
    for (const [range, day] of [[{ min: "2026-11-20", max: "2026-12-01" }, "2026-12-01"], [{ max: "2026-11-26" }, "2026-11-26"], [{ min: "2026-11-20" }, "2026-11-20"]]) {
      const h = html(C, { value: "", ...range });
      assert.match(h, /aria-hidden="true" class="text-muted">ยังไม่ได้เลือก<\/span><span id="[^"]+-value" class="sr-only">ยังไม่ได้เลือก<\/span>/);
      assert.equal(focusDay(h), day);
      assert.ok(!h.includes('aria-pressed="true"') && !/NaN|undefined/.test(h));
      assert.deepEqual(stepOff(h), [true, true]);
    }
    const days = [...html(C, { value: "", min: "2026-11-20", max: "2026-11-26" }).matchAll(/data-iso="([^"]+)" tabindex="-?\d"( disabled="")?/gi)];
    assert.deepEqual(days.filter(([, , off]) => !off).map(([, iso]) => iso), ["20", "21", "22", "23", "24", "25", "26"].map((d) => `2026-11-${d}`));
    // ก่อน hydrate ยังไม่รู้วันนี้และไม่มีช่วง: ตัวเลือกปีต้องไม่บาน
    assert.ok(html(C, { value: "" }).match(/<option/g).length < 40);
  });

  test(`${name} มีวันที่: แสดงและเลือกวันนั้นเหมือนเดิม ปุ่มเลื่อนวันปิดตาม min/max เท่านั้น`, () => {
    const h = html(C, { value: "2026-11-26", max: "2026-11-26" });
    assert.match(h, /aria-hidden="true">26 พ\.ย\. 2569<\/span><span id="[^"]+-value" class="sr-only">26 พฤศจิกายน 2569<\/span>/);
    assert.match(h, /data-iso="2026-11-26"[^>]*aria-pressed="true"/);
    assert.deepEqual([focusDay(h), stepOff(h)], ["2026-11-26", [false, true]]);
    assert.ok(!h.includes("ยังไม่ได้เลือก"));
  });
}

test("receiptMissing/ReceiptNote: ต้องเลือกวันที่ก่อนเสมอ แล้วเลขที่เมื่อบังคับ ; ครบแล้วแสดงเลขที่และวันที่เต็ม พ.ศ.", () => {
  assert.equal(receiptMissing("", ""), "เลือกวันที่ใบเสร็จก่อน");
  assert.equal(receiptMissing("40485/60", "", "วันที่รับเงิน"), "เลือกวันที่รับเงินก่อน");
  assert.equal(receiptMissing("", "", "วันที่ออกใบเสร็จ", false), "เลือกวันที่ออกใบเสร็จก่อน");
  assert.equal(receiptMissing(" ", "2026-11-26"), "กรอกเลขที่ใบเสร็จก่อน");
  assert.equal(receiptMissing("", "2026-11-26", "วันที่ออกใบเสร็จ", false), null);
  assert.equal(receiptMissing("40485/60", "2026-11-26"), null);
  const note = (date, missing) => renderToStaticMarkup(createElement(ReceiptNote, { id: "n", no: " 40485/60 ", date, missing }));
  assert.match(note("", "เลือกวันที่ใบเสร็จก่อน"), /^<p id="n"[^>]*><span role="status"[^>]*>เลือกวันที่ใบเสร็จก่อน<\/span><\/p>$/);
  assert.match(note("2026-11-26", null).replace(/<[^>]+>/g, ""), /^ใบเสร็จ 40485\/60 วันที่ 26 พฤศจิกายน 2569$/);
});

test("formatThaiMonth: YYYY-MM เป็นเดือนย่อ พ.ศ. ; ค่าว่างหรือผิดรูปแบบคืน \"\"", async () => {
  const { formatThaiMonth } = await import("@/lib/thai-date");
  assert.equal(formatThaiMonth("2026-11"), "พ.ย. 2569");
  assert.equal(formatThaiMonth("2026-10-01"), "ต.ค. 2569");
  for (const bad of ["", null, undefined, "2026-13", "2026-00", "11/2026"]) assert.equal(formatThaiMonth(bad), "", String(bad));
});
