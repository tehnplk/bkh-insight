// รัน: node --test src/app/api/fund/ar-dunning/route.test.mjs
// route รายเดือนจริงกับฐานจำลอง (ไม่ต่อฐานข้อมูล): สิทธิปัจจุบันจาก HOSxP และซ่อนรายที่ยอดเป็น 0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import ts from "typescript";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub('export const auth = async () => ({ user: { name: "การเงิน" } });'),
  "@/lib/db": stub("export const insightQuery = async (...a) => globalThis.insight(...a), hisQuery = async (...a) => globalThis.his(...a);"),
  "@/lib/xlsx": stub("export const xlsxResponse = null;"),
  "../ar-cases/session": stub("export const liveAccess = async () => null;"),
};
const src = new URL("../../../../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return { url: STUBS[spec], shortCircuit: true };
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, src).href, ctx);
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
  load(url, ctx, next) {
    if (!url.endsWith(".ts")) return next(url, ctx);
    const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext };
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions }).outputText };
  },
});
const { GET } = await import("./month/route.ts");

const debt = (patient_type, ref, o = {}) => ({
  source: patient_type === "IP" ? "ipt" : "rcpt_debt", ref, vn: patient_type === "OP" ? `V${ref}` : null, an: patient_type === "IP" ? `A${ref}` : null,
  patient_type, ref_date: "2026-11-05", pttype: "01", debt: "100.00", paid: "0", balance: "100.00", paid_on: null, rcpno: null, agency: false, ...o,
});
const DEBTS = [
  debt("OP", "1"), // เปลี่ยนสิทธิใน HOSxP
  debt("IP", "2"), // เปลี่ยนสิทธิใน HOSxP
  debt("OP", "3"), // ไม่พบใน HOSxP
  debt("IP", "4"), // สิทธิใน HOSxP ว่าง
  debt("OP", "5", { pttype: "16", agency: true }),
  debt("OP", "6", { paid: "100.00", balance: "0.00" }), // จ่ายครบ
  debt("OP", "7", { debt: "0.00", balance: "0.00" }), // ปรับเป็น 0
];
globalThis.insight = async (sql) => (sql.includes("FROM ar_dunning_item") ? [] : DEBTS);
globalThis.his = async (sql, params) => {
  if (sql.includes("FROM ovst")) return params.filter((vn) => vn !== "V3").map((vn) => ({ vn, hn: "1001", vstdate: "2026-11-05", pttype: "53" }));
  if (sql.startsWith("SELECT an, pttype FROM ipt")) return params.map((an) => ({ an, pttype: an === "A4" ? "" : "53" }));
  if (sql.includes("FROM ipt")) return params.map((an) => ({ an, hn: "1001", regdate: "2026-11-01" }));
  return []; // ชื่อผู้ป่วยและชื่อสิทธิ
};
const get = async (query = "") => {
  const res = await GET({ nextUrl: new URL(`http://x/api?month=2026-11&${query}`) });
  assert.equal(res.status, 200);
  return res.json();
};
const cf = (v) => `cf=${encodeURIComponent(JSON.stringify(v))}`;

test("สิทธิ = ปัจจุบันใน HOSxP ; ไม่พบ/ว่าง = ค่าในสมุด ; ประเภทหนี้ไม่เปลี่ยน", async () => {
  const rows = (await get()).rows;
  assert.deepEqual(rows.map((r) => `${r.ref}:${r.pttype}`).sort(), ["1:53", "2:53", "3:01", "4:01", "5:53", "6:53"]);
  assert.equal(rows.find((r) => r.ref === "5").kind, "agency");
  assert.deepEqual((await get(cf({ pttype: ["53"] }))).rows.map((r) => r.ref).sort(), ["1", "2", "5", "6"]);
});

test("ยอดเป็น 0 ไม่อยู่ในแถว ยอดรวม และ facet ; จ่ายครบยังแสดง", async () => {
  const page = await get();
  assert.equal(page.total, 6);
  assert.deepEqual(page.summary, { count: 6, debt: 600, paid: 100, balance: 500 });
  assert.equal(page.rows.find((r) => r.ref === "6").status, "paid");
  assert.deepEqual((await get("facet=status")).values.map((v) => v.value).sort(), ["paid", "unpaid"]);
  assert.equal((await get(cf({ status: ["zero"] }))).total, 0);
});
