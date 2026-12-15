// รัน: node --test src/app/api/fund/ar-adjust/route.test.mjs
// เรียก route จริงของคำขอปรับปรุงลูกหนี้กับฐานจำลอง (ไม่ต่อฐานข้อมูล): ชนิด adjust/diff ตอนขอและตอนอนุมัติ
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import ts from "typescript";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "@/auth": stub("export const auth = async () => globalThis.session;"),
  "@/lib/db": stub(
    "export const insightQuery = (sql, params) => globalThis.db(sql, params);" +
      "export const insightTransaction = async (fn) => { globalThis.log.push('BEGIN'); try { const r = await fn(globalThis.db); globalThis.log.push('COMMIT'); return r; } catch (e) { globalThis.log.push('ROLLBACK'); throw e; } };",
  ),
  "@/lib/thai-date": stub('export const todayIso = () => "2026-12-15";'), // ต้นปีงบ = 2026-10-01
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
const { GET, PATCH, POST } = await import("./route.ts");

// หนี้: 1 = บริการปีงบก่อน (กรณีจริง .401 คงเหลือ 150), 2 = ปีงบนี้ มี diff_under_code, 3 = ปีงบนี้ ไม่มี diff_under_code, 4 = บัญชีตัดเหมาจ่าย
const debt = (ref, extra) => ({
  source: "rcpt_debt", ref, vn: "690713075343", an: null, patient_type: "OP", ref_date: "2026-07-13", pttype: "10", hipdata_code: "OFC", hospmain: null,
  hospmain_chwpart: null, account_code: "1102050101.401", diff_under_code: "4301020104.405", clear_code: null, ...extra,
});
let debts, balances, requests, ledger, migrated;
beforeEach(() => {
  debts = { 1: debt("1"), 2: debt("2", { ref_date: "2026-11-01" }), 3: debt("3", { ref_date: "2026-11-01", diff_under_code: null }), 4: debt("4", { account_code: "1102050101.201", clear_code: "4301020105.214" }) };
  balances = { 1: "150.00", 2: "500.00", 3: "500.00", 4: "100.00" };
  requests = [];
  ledger = [];
  migrated = true;
  globalThis.session = { user: { name: "ผู้ขอ", role: "user" } };
  globalThis.log = [];
  globalThis.db = async (sql, params) => {
    if (sql.startsWith("SELECT pg_advisory_xact_lock")) return [];
    if (sql.startsWith("SELECT s.source")) return debts[params[1]] ? [debts[params[1]]] : [];
    if (sql.startsWith("SELECT COALESCE(SUM(amount)")) return [{ balance: balances[params[1]] ?? "0" }];
    if (sql.startsWith("INSERT INTO ar_adjust_request")) {
      if (/kind\)/.test(sql) && !migrated) throw Object.assign(new Error("column kind does not exist"), { code: "42703" });
      const id = String(requests.length + 1);
      requests.push({ id, patient_type: params[0], ref: params[1], amount: params[2], reason: params[3], requested_by: params[4], status: "pending", kind: /'diff'/.test(sql) ? "diff" : "adjust" });
      return [{ id }];
    }
    if (sql.startsWith("SELECT r.patient_type")) return requests.filter((r) => r.id === params[0]);
    if (sql.startsWith("INSERT INTO ar_ledger")) {
      ledger.push({ kind: params[13], ref: params[0], entry_date: params[5], account: params[10], amount: params[11], note: params[12] });
      return [{ id: String(ledger.length) }];
    }
    if (sql.startsWith("UPDATE ar_adjust_request")) {
      Object.assign(requests.find((r) => r.id === params[0]), { status: params[1] });
      return [];
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
  };
});
const call = (fn, method, body) => fn(new Request("http://x/api/fund/ar-adjust", { method, body: JSON.stringify(body) }));
const ask = (body) => call(POST, "POST", { patient_type: "OP", reason: "การเงินให้ปิด", ...body });
const asAdmin = () => (globalThis.session = { user: { name: "ผู้ดูแล", role: "admin" } });

test("ปิดเป็นส่วนต่าง: ขอแล้วอนุมัติ ลง manual diff ติดลบพร้อมเลขคำขอ ; หนี้ปีงบก่อนไม่ต้องมี diff_under_code", async () => {
  debts[1].diff_under_code = null;
  const res = await ask({ ref: "1", amount: -150, kind: "diff" });
  assert.equal(res.status, 200);
  assert.equal(requests[0].kind, "diff");
  asAdmin();
  assert.equal((await call(PATCH, "PATCH", { id: "1", approve: true })).status, 200);
  assert.deepEqual(ledger, [{ kind: "diff", ref: "1", entry_date: "2026-12-15", account: "1102050101.401", amount: "-150.00", note: "ส่วนต่างได้รับต่ำกว่าตามคำขอ #1: การเงินให้ปิด" }]);
  assert.deepEqual(globalThis.log, ["BEGIN", "COMMIT"]);
});

test("preview: คงเหลือ บัญชี และบัญชีคู่จาก journalLines (ปีงบก่อน .102 ; ปีงบนี้ diff_under_code)", async () => {
  const get = async (ref) => (await GET(new Request(`http://x/api/fund/ar-adjust?patient_type=OP&ref=${ref}`))).json();
  assert.deepEqual(await get("1"), { balance: "150.00", account_code: "1102050101.401", diff_code: "3102010102.102", error: null });
  assert.equal((await get("2")).diff_code, "4301020104.405");
  assert.match((await get("3")).error, /ยังไม่กำหนดบัญชีส่วนต่าง/);
});

test("ปิดเป็นส่วนต่างตอนขอ: ยอดบวก 400, เกินคงเหลือ/ไม่มีบัญชีคู่/บัญชีเหมาจ่าย 409, ก่อนรัน migration 503 ; ไม่บันทึกคำขอ", async () => {
  for (const [body, status, text] of [
    [{ ref: "1", amount: 150 }, 400, /เฉพาะลดหนี้/],
    [{ ref: "1", amount: -150.01 }, 409, /คงเหลือตอนนี้ 150\.00 บาท ปิดได้ไม่เกินคงเหลือ/],
    [{ ref: "3", amount: -10 }, 409, /ยังไม่กำหนดบัญชีส่วนต่าง/],
    [{ ref: "4", amount: -10 }, 409, /ตัดด้วยเหมาจ่ายสิ้นเดือน/],
  ]) {
    const res = await ask({ ...body, kind: "diff" });
    assert.equal(res.status, status, JSON.stringify(body));
    assert.match((await res.json()).error, text);
  }
  assert.equal((await ask({ ref: "1", amount: -1, kind: "x" })).status, 400);
  migrated = false;
  assert.equal((await ask({ ref: "1", amount: -1, kind: "diff" })).status, 503);
  assert.equal(requests.length, 0);
});

test("ปรับหนี้แบบเดิม: ไม่ส่ง kind ใช้ได้ก่อนรัน migration และลง manual adjust ; ยอดเพิ่มหนี้ได้", async () => {
  migrated = false;
  assert.equal((await ask({ ref: "3", amount: 20 })).status, 200);
  assert.equal(requests[0].kind, "adjust");
  asAdmin();
  assert.equal((await call(PATCH, "PATCH", { ids: ["1"], approve: true })).status, 200);
  assert.deepEqual(ledger.map((l) => [l.kind, l.amount, l.note]), [["adjust", "20.00", "ปรับปรุงตามคำขอ #1: การเงินให้ปิด"]]);
});

test("อนุมัติหลายรายการ: คงเหลือลดระหว่างรอ หรือบัญชีคู่หายระหว่างรอ = error รายรายการ ไม่ลงสมุด ; รายการอื่นลงได้", async () => {
  await ask({ ref: "1", amount: -150, kind: "diff" });
  await ask({ ref: "2", amount: -100, kind: "diff" });
  await ask({ ref: "2", amount: -50, kind: "diff" });
  balances[1] = "100.00"; // STM/ar-sync ลดหนี้ระหว่างรออนุมัติ
  debts[2].diff_under_code = null; // ผู้ดูแลแก้บัญชีระหว่างรอ
  asAdmin();
  const { results } = await (await call(PATCH, "PATCH", { ids: ["1", "2", "3"], approve: true })).json();
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /ลดตามคำขอแล้วจะติดลบ/);
  assert.match(results[1].error, /ยังไม่กำหนดบัญชีส่วนต่าง/);
  assert.equal(ledger.length, 0);
  debts[2].diff_under_code = "4301020104.405";
  assert.equal((await call(PATCH, "PATCH", { id: "3", approve: true })).status, 200);
  assert.deepEqual(ledger.map((l) => [l.kind, l.amount]), [["diff", "-50.00"]]);
});
