// รัน: node --test src/app/api/fund/ar-ledger/receipt/route.test.mjs
// เรียก route จริงของบันทึกรับเงินหลายรายกับ tx จำลอง (ไม่ต่อฐานข้อมูล): ทำทั้งใบเสร็จหรือไม่ทำเลย ใต้ lock เดียว
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import ts from "typescript";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub('export const auth = async () => ({ user: { name: "การเงิน" } });'),
  "@/lib/db": stub("export const insightQuery = null, escapeLike = null, insightTransaction = null, hisQuery = null;"),
  "@/lib/xlsx": stub("export const xlsxResponse = null;"),
  // throw ใน fn = ROLLBACK ของ insightTransaction จริง
  "../../ar-sync/sync": stub(
    'export const locked = async (fn) => { globalThis.log.push("LOCK"); try { return await fn(globalThis.fakeTx); } catch (e) { globalThis.log.push("ROLLBACK"); throw e; } };',
  ),
};
const src = new URL("../../../../../", import.meta.url);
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
const { POST } = await import("./route.ts");
const { journalLines, PRIOR_DIFF_ACCOUNT } = await import("../../ar-journal/journal.ts");

const debt = (ref, extra) => ({
  ref, vn: `6901010000${ref}`, an: null, patient_type: "OP", ref_date: "2026-11-01", pttype: "30", hipdata_code: "OFC", hospmain: null, hospmain_chwpart: null,
  account_code: "1102050102.602", settles_by_stm: false, diff_under_code: "4301020104.602", balance: "1000.00", ...extra,
});
let debts, inserts;
beforeEach(() => {
  debts = { 1: debt("1"), 2: debt("2"), 3: debt("3", { account_code: "1102050102.603" }), 4: debt("4", { settles_by_stm: true }), 5: debt("5", { diff_under_code: null }),
    6: debt("6", { clear_code: "4301020105.214" }), 7: debt("7", { clear_code: "4301020105.214" }),
    10: debt("10", { account_code: "1102050102.108", hipdata_code: "SRT" }), 11: debt("11", { account_code: "1102050102.108", hipdata_code: "OFC" }) };
  inserts = [];
  globalThis.log = [];
  globalThis.fakeTx = async (sql, params) => {
    if (sql.startsWith("SELECT s.ref")) return debts[params[1]] ? [debts[params[1]]] : [];
    assert.match(sql, /^INSERT INTO ar_ledger/);
    const rows = JSON.parse(params[11]);
    inserts.push({ ref: params[0], date: params[5], account: params[10], rows });
    return rows.map((r) => ({ kind: r.kind, amount: r.amount, shifted: false }));
  };
});
const post = (body) => POST(new Request("http://x/api/fund/ar-ledger/receipt", { method: "POST", body: JSON.stringify(body) }));
const item = (ref, amount, close = false) => ({ patient_type: "OP", ref, amount, close, ...(close && { balance: Number(debts[ref]?.balance) }) });
const receipt = { receipt_date: "2026-11-30", receipt_no: "123/45" };

test("ใบเสร็จเดียวหลายราย: ลงทุกรายใต้ lock เดียว ใบเสร็จเดียวกัน ปิดส่วนต่างเฉพาะรายที่ติ๊ก", async () => {
  const res = await post({ items: [item("1", 1000), item("2", 400, true)], ...receipt });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).results, [
    { patient_type: "OP", ref: "1", settle: 1000, diff: 0, balance: 0, shifted: false },
    { patient_type: "OP", ref: "2", settle: 400, diff: 600, balance: 0, shifted: false },
  ]);
  assert.deepEqual(globalThis.log, ["LOCK"]);
  assert.deepEqual(inserts, [
    { ref: "1", date: "2026-11-30", account: "1102050102.602", rows: [{ kind: "settle", amount: "-1000.00", note: "รับเงิน ใบเสร็จ 123/45" }] },
    { ref: "2", date: "2026-11-30", account: "1102050102.602", rows: [
      { kind: "settle", amount: "-400.00", note: "รับเงิน ใบเสร็จ 123/45" },
      { kind: "diff", amount: "-600.00", note: "ปิดส่วนต่างหลังรับเงิน ใบเสร็จ 123/45" },
    ] },
  ]);
});

test("รายใดไม่ผ่าน (คนละบัญชี, ตัดด้วย STM, รับเกินคงเหลือ, ไม่พบ, ปิดส่วนต่างของบัญชีที่ไม่มีบัญชีส่วนต่าง) = 409/404 บอกราย และ ROLLBACK ทั้งใบเสร็จ", async () => {
  for (const [bad, status, text] of [
    [item("3", 100), 409, /^OP 3: อยู่คนละบัญชี/],
    [item("4", 100), 409, /^OP 4: บัญชีนี้ตัดด้วย STM/],
    [item("2", 1000.01), 409, /^OP 2: รับได้ไม่เกินคงเหลือ 1000\.00/],
    [item("9", 100), 404, /^OP 9: ไม่พบลูกหนี้/],
    [item("5", 400, true), 409, /^OP 5: ปิดส่วนต่างไม่ได้ เพราะบัญชี 1102050102\.602 ยังไม่กำหนดบัญชีส่วนต่าง/],
  ]) {
    globalThis.log = [];
    const res = await post({ items: [item("1", 100), bad], ...receipt });
    assert.equal(res.status, status);
    assert.match((await res.json()).error, text);
    assert.deepEqual(globalThis.log, ["LOCK", "ROLLBACK"]);
  }
});

test("รายเดียวใช้รูปแบบเดียวกัน ข้อความไม่ขึ้นต้นด้วยราย ; body ผิดตอบ 400 ไม่ขอ lock", async () => {
  const res = await post({ items: [item("1", 2000)], ...receipt });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /^รับได้ไม่เกินคงเหลือ/);
  globalThis.log = [];
  for (const body of [
    { patient_type: "OP", ref: "1", amount: 100, close: false, ...receipt }, // รูปแบบเดิมของแท็บเก่า
    { items: Array.from({ length: 201 }, (_, i) => item(String(i + 1), 1)), ...receipt },
    { items: [item("1", 1), item("1", 2)], ...receipt },
    { items: [item("1", 1)], receipt_date: "2026-11-30", receipt_no: " " },
    { items: [item("1", 1)], receipt_date: "2099-01-01", receipt_no: "1" },
  ]) assert.equal((await post(body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.deepEqual(globalThis.log, []);
});

test("บัญชีไม่มีบัญชีส่วนต่าง: รับเงินโดยไม่ปิดส่วนต่างได้ตามปกติ", async () => {
  const res = await post({ items: [item("5", 400)], ...receipt });
  assert.equal(res.status, 200);
  assert.deepEqual(inserts.map((i) => i.rows.map((r) => r.kind)), [["settle"]]);
});

test("บัญชีตัดเหมาจ่าย (clear_code): รายเดียวและหลายราย 409 ไม่ลง เพราะตัดด้วยเงินโอนสิ้นเดือน รับรายตัวด้วย = นับเงินซ้ำ", async () => {
  for (const [items, text] of [[[item("6", 100), item("7", 100)], /^OP 6: บัญชี .* ตัดด้วยเหมาจ่ายสิ้นเดือน/], [[item("6", 100)], /^บัญชี .* ตัดด้วยเหมาจ่ายสิ้นเดือน บันทึกรับเงินเองไม่ได้$/]]) {
    globalThis.log = [];
    const res = await post({ items, ...receipt });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, text);
    assert.deepEqual(globalThis.log, ["LOCK", "ROLLBACK"]);
  }
});

test("หนี้สิทธิรถไฟ (SRT) ใน .108 ตัดด้วย STM เท่านั้น: รายเดียวและหลายราย 409 ไม่ลง ; หนี้สิทธิอื่นในบัญชีเดียวกันรับได้", async () => {
  for (const items of [[item("10", 100)], [item("11", 100), item("10", 100)]]) {
    globalThis.log = [];
    const res = await post({ items, ...receipt });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /(^|: )หนี้สิทธิรถไฟตัดด้วย STM ที่หน้าตัดลูกหนี้$/);
    assert.deepEqual(globalThis.log, ["LOCK", "ROLLBACK"]);
  }
  assert.equal((await post({ items: [item("11", 100)], ...receipt })).status, 200);
});

test("รับเกินคงเหลือ: ปีงบเดียวกันต้องมี diff_over_code ; ไม่มี = 409 ไม่ลง", async () => {
  const no = await post({ items: [item("1", 1200, true)], ...receipt });
  assert.equal(no.status, 409);
  assert.match((await no.json()).error, /^ปิดส่วนต่างไม่ได้ เพราะบัญชี 1102050102\.602 ยังไม่กำหนดบัญชีส่วนต่าง \(ได้รับสูงกว่า\)/);
  assert.deepEqual(inserts, []);
  debts[1].diff_over_code = "4301020104.603";
  const res = await post({ items: [item("1", 1200, true)], ...receipt });
  assert.deepEqual((await res.json()).results, [{ patient_type: "OP", ref: "1", settle: 1200, diff: -200, balance: 0, shifted: false }]);
  assert.deepEqual(inserts[0].rows.map((r) => [r.kind, r.amount]), [["settle", "-1200.00"], ["diff", "200.00"]]);
});

test("หนี้ปีงบก่อนใน .307 ที่ไม่มีบัญชีส่วนต่าง: ปิดได้ทั้งสองทิศ สมุดรายวันสมดุล ลูกหนี้เป็น 0 ส่วนต่างลง 3102010102.102", async () => {
  const d1 = { account_code: "1102050101.307", ref_date: "2026-05-10", hipdata_code: "UCS", diff_under_code: null, diff_over_code: null };
  const cents = (n) => Math.round(n * 100);
  for (const [ref, balance, amount] of [["1", "7160.75", 8360.46], ["2", "20013.75", 10655.63]]) {
    debts[ref] = debt(ref, { ...d1, balance });
    const res = await post({ items: [item(ref, amount, true)], ...receipt });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).results[0].balance, 0);
    const lines = journalLines(inserts.at(-1).rows.map((r) => ({ source: "manual", n: 1, account_code: d1.account_code, account_name: "ลูกหนี้", prior_year: true, ...r })));
    const net = (code) => cents(lines.reduce((s, l) => s + (l.dr_code === code ? l.amount : 0) - (l.cr_code === code ? l.amount : 0), 0));
    assert.equal(net(d1.account_code), -cents(balance)); // หักหนี้ที่ตั้งไว้พอดี
    assert.equal(net(null), cents(amount)); // เงินฝาก = เงินที่รับจริง
    assert.equal(net(PRIOR_DIFF_ACCOUNT.code), cents(balance) - cents(amount)); // สามบัญชีรวมเป็น 0 ; รับเกิน = Cr, รับต่ำกว่า = Dr
  }
});

test("ปิดส่วนต่างแต่คงเหลือไม่ตรงกับที่ผู้ใช้เห็น = 409 ไม่ลง ; ไม่ปิดส่วนต่าง = ไม่เทียบ", async () => {
  const res = await post({ items: [{ ...item("1", 400, true), balance: 900 }], ...receipt });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /^คงเหลือเปลี่ยนเป็น 1000\.00 บาทแล้ว/);
  assert.deepEqual(inserts, []);
  assert.equal((await post({ items: [{ ...item("1", 400), balance: 900 }], ...receipt })).status, 200);
});
