// รัน: node --test src/app/api/fund/ar-settle/route.test.mjs
// เรียก preview และ POST จริงกับฐานจำลอง (ar_transfer เป็นแถวในหน่วยความจำ) : ใบเสร็จหรือเงินโอนเปลี่ยนระหว่างดูตัวอย่างกับยืนยัน ต้องไม่ลงสมุด (ไม่ต่อฐานข้อมูล)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import ts from "typescript";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub('export const auth = async () => ({ user: { name: "การเงิน" } });'),
  "@/lib/db": stub("export const insightQuery = (...a) => globalThis.fakeTx(...a); export const escapeLike = (s) => s;"),
  "@/lib/xlsx": stub("export const xlsxResponse = (file, columns, rows) => ((globalThis.xlsx = { columns, rows }), new Response());"),
  "../ar-sync/sync": stub('export const locked = async (fn) => { globalThis.log.push(["LOCK"]); return fn(globalThis.fakeTx); };'),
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
  // node อ่าน parameter property ของ class ใน route ไม่ได้ จึงแปลงด้วย typescript
  load(url, ctx, next) {
    if (!url.endsWith(".ts")) return next(url, ctx);
    const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext };
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions }).outputText };
  },
});
const { POST, GET: STM_LIST } = await import("./route.ts");
const { GET: PREVIEW } = await import("./preview/route.ts");
const { GET: REP_LIST } = await import("./rep/route.ts");
const { CASE_NOT_MIGRATED } = await import("./sql.ts");
const { closeSelection, postFailure } = await import("./settle.ts");

const AN = "690000001";
const A = { receipt_no: "40485/60", receipt_date: "2026-11-20" };
const B = { receipt_no: "40485/61", receipt_date: "2026-12-01" };
const PENDING = { receipt_no: null, receipt_date: null };
/** แถว ar_transfer ; แหล่ง งวด/REP ชุดโอน กองทุน และ mophId มาจาก smt_key เหมือนฐานจริง */
const row = (smt_key, amount, extra = {}) => {
  const [, , , ref_doc_no, , moph] = smt_key.split("|");
  return { source: "smt", smt_key, ref_doc_no, transfer_date: "2026-11-18", account_code: moph, amount, cancelled: false, ...A, ...extra };
};
const uc = (amount, extra, fund = "010201", batch = "3271", period = "6908_IP_02") => row(`UC|25691118|${batch}|${period}|69${fund}|1102050101.202`, amount, extra);
const lgo = (amount, extra, rep = "690100077", batch = "3477", scheme = "LGO") =>
  row(`${scheme}|25691118|${batch}|${rep}|68086001|1102050102.801/802`, amount, { account_code: "1102050102.802", ...extra });

const debt = { source: "ipt", ref: AN, vn: null, an: AN, patient_type: "IP", ref_date: "2026-10-05", settles_by_stm: true, touched: false, settled: false, owed: "1500.00", manual: "0" };
const stmLine = { id: "1", patient_type: "IP", rep_no: "R1", tran_id: "T1", hn: "1", vn: null, an: AN, done: false, section: "normal", done_keys: [], has_rep: true };
let db;
beforeEach(() => {
  db = {
    rows: [], rep_total: "1000.00", batches: [],
    file: { id: "7", scheme: "UCS", patient_type: "IP", doc_no: "D", period_month: "2026-08-01", run_no: 2, transfer_date: "2026-11-01", net_total: "1000.00", deduction: "0" },
    lines: [{ ...stmLine, paid_total: "1000.00", fund_amounts: { IP: 1000 } }],
    debts: [{ ...debt, account_code: "1102050101.202", balance: "1500.00" }],
    repDone: false, moved: false, line: {}, openFrom: null, settleBatches: [],
  };
  globalThis.log = [];
  globalThis.fakeTx = async (sql, params = []) => {
    globalThis.log.push([sql, params]);
    const scheme = (r) => r.smt_key?.split("|")[0];
    const match = (ref, sch, cancelled) => db.rows.filter((r) => r.source === "smt" && r.ref_doc_no === ref && scheme(r) === sch && r.cancelled === cancelled);
    if (sql.startsWith("INSERT INTO ar_settle_batch")) return db.batches.push(params), [{ id: "1" }];
    if (sql.startsWith("INSERT INTO ar_ledger")) return JSON.parse(params[0]).map((e) => ({ kind: e.kind, amount: e.amount, shifted: false }));
    if (sql.includes("AS cancelled_n")) {
      // เงื่อนไขของแถวที่ไม่นำมาลงบัญชีต้องเป็น scheme และ REP เดียวกับแถวที่นับ
      assert.match(sql, /c\.source = 'smt' AND c\.cancelled_at IS NOT NULL AND c\.ref_doc_no = (\S+) AND split_part\(c\.smt_key, '\|', 1\) = (\S+) AND NOT EXISTS \(WITH RECURSIVE chain [\s\S]+?\)\) AS cancelled_n,\s+EXISTS \(SELECT 1 FROM rep_row mr JOIN ar_ledger ml ON ml\.rep_tran_id = mr\.tran_id\s[\s\S]+?WHERE mr\.rep_no = \1 AND mr\.scheme = \2 AND \(mb\.rep_no, mb\.rep_scheme\) IS DISTINCT FROM \(mr\.rep_no, mr\.scheme\)\) AS moved\s+FROM ar_transfer t WHERE t\.source = 'smt' AND t\.cancelled_at IS NULL AND t\.ref_doc_no = \1 AND split_part\(t\.smt_key, '\|', 1\) = \2/);
      const agg = (rep, sch, accounts) => {
        const live = match(rep, sch, false), got = live.filter((r) => r.receipt_date).sort((x, y) => y.receipt_date.localeCompare(x.receipt_date));
        return {
          n: live.length, pending_n: live.length - got.length, other_n: live.filter((r) => !accounts.includes(r.account_code)).length,
          total: live.length ? live.reduce((s, r) => s + r.amount, 0).toFixed(2) : null, receipt_no: got[0]?.receipt_no ?? null, receipt_date: got[0]?.receipt_date ?? null,
          receipts: new Set(got.map((r) => `${r.receipt_no}|${r.receipt_date}`)).size, cancelled_n: match(rep, sch, true).length, moved: db.moved,
        };
      };
      if (sql.includes("LEFT JOIN LATERAL")) return [{ rep_no: "690100077", scheme: "LGO", net_total: db.rep_total, paid_rows: 1, settled_rows: db.repDone ? 1 : 0, ...agg("690100077", "LGO", params[3]) }];
      return [agg(params[0], params[1], params[2])];
    }
    if (sql.includes("count(DISTINCT (r.rep_no, r.scheme))")) return [{ total: 1 }];
    if (sql.includes("FROM ar_transfer t")) {
      assert.match(sql, /t\.source = 'smt' AND t\.cancelled_at IS (NOT )?NULL AND split_part\(t\.smt_key,'\|',1\) = 'UC' AND t\.ref_doc_no = \$1/);
      if (sql.includes("IS NOT NULL")) return [{ n: match(params[0], "UC", true).length }];
      return match(params[0], "UC", false).map((r) => {
        const [, , batch_no, , mou, moph_id] = r.smt_key.split("|");
        return { ...r, batch_no, moph_id, fund: mou.slice(-6) };
      });
    }
    if (sql.includes("settles_by_stm") && sql.startsWith("SELECT code")) return [{ code: "1102050101.202" }, { code: "1102050101.217" }];
    if (sql.includes("FROM stm_file WHERE id")) return [db.file];
    if (sql.includes("FROM stm_row r JOIN stm_file f")) return db.lines;
    if (sql.includes("FROM rep_row r JOIN rep_file f")) return [{ ...db.file, id: params[0], doc_no: params[0], scheme: "LGO", net_total: db.rep_total }];
    if (sql.includes("FROM rep_row r WHERE")) return db.repLines ?? [{ ...stmLine, id: "900000001", section: undefined, paid_total: db.rep_total, done: db.repDone, ...db.line }];
    if (sql.includes("WHERE s.kind = 'set'")) return db.debts;
    if (sql.includes("counts, settle_keys, deduction")) return db.settleBatches;
    if (sql.includes("ar_open_from()")) return [{ open_from: db.openFrom }];
    return [];
  };
});

/** ลายนิ้วมือของตัวอย่างตอนนี้ (หน้าเว็บส่งค่าที่เห็น) ; เอกสารหรือใบเสร็จที่เปิดตัวอย่างไม่ได้ = undefined */
const fingerprint = async ({ rep_no, stm_file_id, smt_batch }) => {
  const qs = new URLSearchParams(rep_no ? { rep: rep_no } : { id: stm_file_id, ...(smt_batch && { batch: smt_batch }) });
  const res = await PREVIEW({ nextUrl: new URL(`http://x/?${qs}`) });
  return res.status === 200 ? (await res.json()).summary.fingerprint : undefined;
};
/** ไม่ส่ง fingerprint = ใช้ของตัวอย่างล่าสุด (เหมือนผู้ใช้เพิ่งดูแล้วกดยืนยัน) */
const post = async (raw) => {
  const body = { fingerprint: await fingerprint(raw), ...raw };
  globalThis.log = [];
  const res = await POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }));
  const out = { status: res.status, ...(await res.json()) };
  // ทะเบียนรายที่พัก (SQL ขึ้นต้นด้วย WITH จึงไม่อยู่ใน wrote): เขียนได้เฉพาะเมื่อสำเร็จ หรือ 409 "ไม่มีรายการที่ตัด" (ทุกรายพัก) ; 409/400 อื่นต้องไม่เขียนอะไรเลย
  if (out.status !== 200 && !/^ไม่มีรายการที่ตัดหรือปิดส่วนต่างได้/.test(out.error ?? "")) assert.ok(!globalThis.log.some(([sql]) => sql.includes("INSERT INTO ar_case")), out.error);
  return out;
};
const NO_BULK = { keys: [], parts: { over: { n: 0, amount: 0 }, under: { n: 0, amount: 0 } } };
const wrote = () => globalThis.log.some(([sql]) => /^(INSERT|UPDATE)/.test(sql));
const preview = async (qs) => {
  const res = await PREVIEW({ nextUrl: new URL(`http://x/?${qs}`) });
  assert.equal(res.status, 200);
  return (await res.json()).summary;
};

/** เอกสารที่ใบเสร็จมาจากเงินโอน: ดูตัวอย่างแล้วสร้าง body เหมือนที่หน้าเว็บส่ง */
const KINDS = {
  "UC ผู้ป่วยใน": {
    set: (...receipts) => (db.rows = [uc(1000, receipts[0])]),
    done: () => (db.lines[0].done_keys = ["IP"]),
    body: async () => {
      const { receipt } = await preview("id=7");
      return { stm_file_id: "7", smt_batch: receipt.smt_batch, ...receipt.receipt };
    },
    reason: async () => (await preview("id=7")).receipt.status,
  },
  "REP อปท.": {
    set: (...receipts) => {
      db.rows = receipts.map((r, i) => lgo(1000 / receipts.length, r, undefined, `347${i}`));
      db.debts = [{ ...debt, account_code: "1102050102.802", balance: "1500.00" }];
    },
    done: () => (db.repDone = true),
    body: async () => {
      const { receipt_no, receipt_date } = (await preview("rep=690100077")).rep_gate.receipt;
      return { rep_no: "690100077", receipt_no, receipt_date };
    },
    reason: async () => (await preview("rep=690100077")).rep_gate.status,
  },
};
const savedReceipt = () => {
  const p = db.batches[0];
  const at = p.indexOf("การเงิน");
  return { receipt_date: p[at - 2], receipt_no: p[at - 1] };
};

for (const [name, k] of Object.entries(KINDS)) {
  test(`${name}: ใบเสร็จไม่เปลี่ยนตัดได้ ลงใบของเงินโอน (รวมใบไม่มีเลขที่) และเทียบหลังได้ lock`, async () => {
    for (const r of [A, { ...A, receipt_no: null }]) {
      db.batches = [];
      k.set(r);
      const res = await post(await k.body());
      assert.deepEqual([res.status, res.settle, savedReceipt()], [200, 1, r]);
      const at = (s) => globalThis.log.findIndex(([sql]) => sql.includes(s));
      assert.ok(at("LOCK") === 0 && at("FROM ar_transfer") < at("INSERT INTO ar_settle_batch"));
      const ledger = JSON.parse(globalThis.log.find(([sql]) => sql.startsWith("INSERT INTO ar_ledger"))[1][0]);
      assert.deepEqual(ledger.map((e) => e.entry_date), [r.receipt_date]);
    }
  });

  test(`${name}: ใบเสร็จเปลี่ยนหลังดูตัวอย่าง (วันที่, เลขที่, ไม่มีเลข -> มีเลข และกลับกัน) = 409 บอกใบเดิมและใบใหม่ ไม่เขียน ; ดูใหม่แล้วยืนยันได้`, async () => {
    const none = { ...A, receipt_no: null };
    for (const [before, after] of [[A, B], [A, { ...A, receipt_date: B.receipt_date }], [A, { ...A, receipt_no: B.receipt_no }], [none, A], [A, none]]) {
      db.batches = [];
      k.set(before);
      const body = await k.body();
      k.set(after);
      const res = await post(body);
      assert.equal(res.status, 409);
      assert.match(res.error, /^ยังไม่ได้ตัดลูกหนี้ เพราะใบเสร็จเปลี่ยนจาก .+ เป็น .+แล้วยืนยันอีกครั้ง$/);
      for (const r of [before, after]) assert.ok(res.error.includes(`${r.receipt_no ?? "ไม่มีเลขที่"} วันที่ ${r === B || r.receipt_date === B.receipt_date ? "1 ธันวาคม 2569" : "20 พฤศจิกายน 2569"}`), res.error);
      assert.equal(wrote(), false);
      assert.equal((await post(await k.body())).status, 200);
      assert.deepEqual(savedReceipt(), after);
    }
    // ยกเลิกการรับแล้วยังไม่ลงรับใหม่ = เหตุผลของเงื่อนไขเงินโอน
    k.set(A);
    const body = await k.body();
    k.set(PENDING);
    const res = await post(body);
    assert.equal(res.status, 409);
    assert.match(res.error, /รอออกใบเสร็จ/);
    assert.equal(wrote(), false);
  });

  test(`${name}: ปิดส่วนต่างอย่างเดียวต้องใช้ใบที่ยืนยันเหมือนกัน`, async () => {
    k.set(A);
    k.done();
    const body = { ...(await k.body()), close: [`IP:${AN}`] };
    k.set(B);
    assert.equal((await post(body)).status, 409);
    assert.equal(wrote(), false);
    k.set(A);
    const res = await post(body);
    assert.deepEqual([res.status, res.settle, res.diff, savedReceipt()], [200, 0, 1, A]);
  });

  test(`${name}: ไม่ส่งหรือส่งใบเสร็จที่ยืนยันผิดรูปแบบ = 400 ก่อนแตะฐานข้อมูล`, async () => {
    k.set(A);
    const body = await k.body();
    for (const receipt_date of [undefined, null, "", " ", "20/11/2569", "2026-02-30", "2026-13-01", 20261120]) {
      const res = await post({ ...body, receipt_date });
      assert.equal(res.status, 400, String(receipt_date));
      assert.match(res.error, /^วันที่ใบเสร็จที่ยืนยัน/);
      assert.deepEqual(globalThis.log, []);
    }
    for (const receipt_no of [undefined, "", "  ", 40485, {}, "x".repeat(51)]) {
      const res = await post({ ...body, receipt_no });
      assert.equal(res.status, 400, String(receipt_no));
      assert.match(res.error, /^เลขที่ใบเสร็จที่ยืนยัน/);
      assert.deepEqual(globalThis.log, []);
    }
  });
}

test("REP หลายใบเสร็จ: เทียบกับใบล่าสุดที่ตัวอย่างแสดง ; ใบเก่าเปลี่ยนไม่กระทบ มีใบใหม่กว่า = 409", async () => {
  const k = KINDS["REP อปท."];
  k.set(A, B);
  const body = await k.body();
  assert.deepEqual([body.receipt_no, body.receipt_date, (await preview("rep=690100077")).rep_gate.receipt.receipts], [B.receipt_no, B.receipt_date, 2]);
  assert.equal((await post({ ...body, ...A })).status, 409);
  k.set(A, { receipt_no: "40485/62", receipt_date: "2026-12-02" });
  assert.equal((await post(body)).status, 409);
  assert.equal(wrote(), false);
  k.set({ ...A, receipt_no: "40485/59" }, B);
  assert.equal((await post(body)).status, 200);
  assert.deepEqual(savedReceipt(), B);
});

test("เอกสารที่กรอกใบเสร็จเอง (OFC): ใช้ใบที่กรอกตามเดิม ; ปิดส่วนต่างอย่างเดียวไม่ต้องมีเลขที่ ; เงินโอนที่ไม่ลงบัญชีไม่เกี่ยว", async () => {
  db.file = { ...db.file, scheme: "OFC" };
  // ไฟล์ OFC ตัดได้เฉพาะบัญชีของ OFC (STM_ACCOUNTS)
  db.debts = db.debts.map((d) => ({ ...d, account_code: "1102050101.402" }));
  db.rows = [uc(50, { cancelled: true })];
  const body = { stm_file_id: "7", ...A };
  const none = await post({ ...body, receipt_no: null });
  assert.deepEqual([none.status, none.error], [400, "กรอกเลขที่ใบเสร็จ"]);
  assert.equal((await post({ ...body, receipt_no: " 40485/60 " })).status, 200);
  assert.deepEqual(savedReceipt(), A);
  db.batches = [];
  db.lines[0].done = true;
  const close = await post({ stm_file_id: "7", receipt_date: A.receipt_date, close: [`IP:${AN}`] });
  assert.deepEqual([close.status, close.diff, savedReceipt()], [200, 1, { ...A, receipt_no: null }]);
});

test("REP อปท. +1,000 และ −50 ที่รอใบเสร็จ: เลือกไม่นำ −50 มาลงบัญชีต้องไม่เปลี่ยนเป็นพร้อมตัด ; นำกลับมาแล้วเป็นรอใบเสร็จ ; ลงรับแล้วเป็นยอดไม่ตรง", async () => {
  const k = KINDS["REP อปท."];
  k.set(A);
  const body = await k.body();
  const minus = lgo(-50, PENDING, undefined, "3500");
  db.rows.push(minus);
  const states = [];
  for (const change of [{}, { cancelled: true }, { cancelled: false }, A]) {
    Object.assign(minus, change);
    const res = await post(body);
    assert.equal(res.status, 409);
    assert.equal(wrote(), false);
    const list = await (await REP_LIST({ nextUrl: new URL("http://x/") })).json();
    states.push([await k.reason(), list.rows[0].transfer_status, res.error]);
  }
  assert.deepEqual(states.map(([a]) => a), ["pending", "cancelled", "pending", "mismatch"]);
  assert.deepEqual(states.map(([, b]) => b), ["pending", "cancelled", "pending", "mismatch"]);
  assert.match(states[1][2], /^เงินโอนของ REP นี้มี 1 รายการที่เลือกไม่นำมาลงบัญชี .*นำรายการกลับมา.*ตรวจกับการเงินก่อน$/);
});

test("ค้นรายการไฟล์ STM และ REP ด้วยเลข REP/TRAN_ID/VN/AN ตรงตัว: คำค้นตรงตัวเป็น bind parameter แยกจาก LIKE pattern ทั้งรายการและจำนวน", async () => {
  const sent = (re) => globalThis.log.filter(([sql]) => re.test(sql)).map(([, p]) => p);
  const fake = globalThis.fakeTx;
  globalThis.fakeTx = async (sql, params) => (sql.startsWith("SELECT count(*)::int AS total FROM stm_file") ? (globalThis.log.push([sql, params]), [{ total: 0 }]) : fake(sql, params));
  globalThis.log = [];
  await STM_LIST({ nextUrl: new URL("http://x/?q=%20690700048%20") });
  for (const p of sent(/FROM stm_file f/)) assert.deepEqual(p.slice(0, 2), ["%690700048%", "690700048"]);
  assert.ok(sent(/f\.id = ANY\(ARRAY\(SELECT x\.stm_file_id FROM stm_row x WHERE x\.rep_no = \$2::text OR x\.tran_id = \$2::text OR x\.seq_no = \$2::text OR x\.an = \$2::text\)/).length >= 2);
  globalThis.log = [];
  await STM_LIST({ nextUrl: new URL("http://x/") });
  for (const p of sent(/FROM stm_file f/)) assert.deepEqual(p.slice(0, 2), [null, null]);
  globalThis.log = [];
  await REP_LIST({ nextUrl: new URL("http://x/?q=690400048") });
  const [list, count] = [sent(/LEFT JOIN LATERAL/), sent(/^SELECT count\(DISTINCT \(r/)];
  assert.deepEqual(list[0].slice(1, 3), ["%690400048%", "690400048"]);
  assert.deepEqual(count[0].slice(1), ["%690400048%", "690400048"]);
  assert.ok(sent(/r\.rep_no = ANY\(ARRAY\(SELECT x\.rep_no FROM rep_row x\s+WHERE x\.scheme = ANY\(\$1::text\[\]\) AND \(x\.rep_no LIKE \$2 OR x\.tran_id = \$3::text OR x\.seq_no = \$3::text OR x\.an = \$3::text\)/).length === 2);
});

test("UC ผู้ป่วยใน: แถวที่เหลือตรงยอด STM พอดี แต่มีแถวของงวดเดียวกันที่ไม่ลงบัญชี = ตัดไม่ได้ทุกใบ แม้อยู่คนละชุดโอน", async () => {
  const k = KINDS["UC ผู้ป่วยใน"];
  k.set(A);
  const body = await k.body();
  // ชุดเดียวกัน และคนละชุด (ก่อนเลือกไม่ลงบัญชี กองทุน IP อยู่สองชุดจึงจับคู่ไม่ได้ เอาออกแล้วจะกลายเป็นพร้อมตัด)
  for (const [batch, before] of [["3271", "pending"], ["3500", "unmapped"]]) {
    k.set(A);
    const minus = uc(-50, PENDING, "010201", batch);
    db.rows.push(minus);
    assert.equal((await preview(`id=7&batch=${encodeURIComponent(body.smt_batch)}`)).receipt.status, before);
    minus.cancelled = true;
    const s = await preview("id=7");
    assert.deepEqual([s.receipt.status, s.receipt.cancelled], ["cancelled", 1]);
    const res = await post(body);
    assert.equal(res.status, 409);
    assert.match(res.error, /^เงินโอนของงวดนี้มี 1 รายการที่เลือกไม่นำมาลงบัญชี/);
    assert.equal(wrote(), false);
  }
  // นำกลับมา: ชุดอื่นที่เป็นคนละกองทุนไม่กันใบนี้
  db.lines[0] = { ...db.lines[0], paid_total: "1500.00", fund_amounts: { IP: 1000, AE: 500 } };
  const ae = uc(500, { ...PENDING, cancelled: true }, "010401", "3500");
  db.rows = [uc(1000), ae];
  assert.equal((await post(body)).status, 409);
  ae.cancelled = false;
  assert.equal((await post(body)).status, 200);
});

test("ทุกแถวของเอกสารไม่นำมาลงบัญชี: บอกให้นำกลับมา ไม่บอกให้ดึงจาก SMT (ดึงใหม่ไม่ทับแถวที่ยกเลิก)", async () => {
  db.rows = [uc(1000, { cancelled: true })];
  assert.equal((await preview("id=7")).receipt.status, "cancelled");
  const res = await post({ stm_file_id: "7", smt_batch: "2026-11-18|3271", ...A });
  assert.equal(res.status, 409);
  assert.match(res.error, /ไม่นำมาลงบัญชี/);
  KINDS["REP อปท."].set({ ...A, cancelled: true });
  assert.equal(await KINDS["REP อปท."].reason(), "cancelled");
});

test("เงินโอนของเอกสารอื่น scheme อื่น งวดอุทธรณ์ หรือเพิ่มเอง ที่ไม่นำมาลงบัญชี ไม่กันการตัด", async () => {
  const gone = { cancelled: true };
  const manual = { ...uc(-50, gone), source: "manual", smt_key: null };
  KINDS["UC ผู้ป่วยใน"].set(A);
  db.rows.push(uc(-50, gone, "010201", "3271", "6909_IP_02"), uc(-50, gone, "010201", "3271", "6908_IP_02_อุทธรณ์"), lgo(-50, gone, "6908_IP_02"), manual);
  assert.equal((await post(await KINDS["UC ผู้ป่วยใน"].body())).status, 200);
  KINDS["REP อปท."].set(A);
  db.rows.push(lgo(-50, gone, "690100078"), lgo(-50, gone, "690100077", "3477", "UC"), { ...manual, ref_doc_no: "690100077" });
  assert.equal((await post(await KINDS["REP อปท."].body())).status, 200);
});

for (const [name, k] of Object.entries(KINDS))
  test(`${name}: ตัดแล้วมีเงินโอนที่ไม่นำมาลงบัญชี = ปิดส่วนต่างอย่างเดียวก็ไม่ได้ จนกว่าจะนำกลับมาและลงรับให้ยอดตรง หรือไม่มีแถวนั้น`, async () => {
    k.set(A);
    k.done();
    const body = { ...(await k.body()), close: [`IP:${AN}`] };
    db.rows.push(name.startsWith("UC") ? uc(-50, { ...PENDING, cancelled: true }) : lgo(-50, { ...PENDING, cancelled: true }));
    const res = await post(body);
    assert.equal(res.status, 409);
    assert.match(res.error, /ไม่นำมาลงบัญชี.*ปิดส่วนต่างไม่ได้/);
    assert.equal(wrote(), false);
    // แถวที่ตัดครบแล้วยังแสดงว่า "ตัดแล้ว" ส่วนเหตุผลบอกเรื่องเงินโอน
    assert.equal(await k.reason(), name.startsWith("UC") ? "done" : "cancelled");
    db.rows.pop();
    assert.equal((await post(body)).status, 200);
  });

// บรรทัดของ REP ลงสมุดด้วย REP อื่นแล้ว (REP อุทธรณ์ upsert tran_id เดิม) ; ยอดเงินโอนตรง REP จึงผ่านทุกข้ออื่น
for (const [name, repDone] of [["ทั้งหมด: ปิดส่วนต่างอย่างเดียว", true], ["บางบรรทัด (มีบรรทัดที่ยังไม่ตัด)", false]])
  test(`REP มีบรรทัดลงสมุดด้วย REP อื่น ${name} = 409 ไม่เขียน ; รายการ REP ไม่แสดงว่าตัดแล้วหรือพร้อมตัด ; ไม่มีบรรทัดแบบนี้ตัดหรือปิดส่วนต่างหลังตัดด้วย REP เดียวกันได้`, async () => {
    const k = KINDS["REP อปท."];
    k.set(A);
    db.repDone = repDone;
    const body = { ...(await k.body()), close: [`IP:${AN}`] };
    const listed = async () => (await (await REP_LIST({ nextUrl: new URL("http://x/") })).json()).rows[0].transfer_status;
    db.moved = true;
    for (const b of [body, { ...body, close: undefined }]) {
      const res = await post(b);
      assert.equal(res.status, 409);
      assert.match(res.error, /ลงสมุดไปแล้วด้วย REP อื่น .*ตัดหนี้และปิดส่วนต่างไม่ได้ทั้ง REP .*คำถามข้อ 16/);
      assert.equal(wrote(), false);
    }
    assert.deepEqual([await k.reason(), await listed()], ["moved", "moved"]);
    db.moved = false;
    assert.deepEqual([await k.reason(), await listed()], ["ready", repDone ? "done" : "ready"]);
    const res = await post(body);
    assert.deepEqual([res.status, res.settle, res.diff], [200, repDone ? 0 : 1, 1]);
  });

test("แถวที่ตัดด้วย REP มีชุดตัดหนี้ของ REP นั้นทุกแถว (settle และ diff) ไม่งั้น REP จะถูกพักถาวรเพราะนับเป็นบรรทัดที่ลงสมุดด้วย REP อื่น", async () => {
  const k = KINDS["REP อปท."];
  k.set(A);
  assert.equal((await post({ ...(await k.body()), close: [`IP:${AN}`] })).status, 200);
  const inserts = globalThis.log.filter(([sql]) => sql.startsWith("INSERT INTO ar_ledger"));
  assert.equal(inserts.length, 1);
  const [sql, [rows, batch]] = inserts[0];
  assert.match(sql, /rep_tran_id, settle_batch_id\)\s+SELECT [\s\S]+?rep_tran_id, \$2 FROM/);
  assert.deepEqual([JSON.parse(rows).map((e) => [e.kind, e.rep_tran_id]), batch], [[["settle", "900000001"], ["diff", "900000001"]], "1"]);
  assert.deepEqual(db.batches[0].slice(0, 2), ["690100077", "LGO"]);
});

for (const [name, k] of Object.entries(KINDS))
  test(`${name}: หนี้ IP ทุกส่วนเป็น 0 และยังไม่เคยตัด (รวมที่ปรับด้วยมือ) = POST 409 ไม่เขียนแม้ส่ง close ; ตัวอย่างแสดงเป็นพัก ไม่ติ๊กปิดส่วนต่าง ; หนี้กลับมาหรือเคยตัดแล้วตัดได้`, async () => {
    k.set(A);
    const body = { ...(await k.body()), close: [`IP:${AN}`] };
    const qs = body.rep_no ? `rep=${body.rep_no}` : "id=7";
    db.debts = [{ ...db.debts[0], balance: "0.00", touched: true }];
    for (const b of [body, { ...body, close: undefined }]) {
      const res = await post(b);
      assert.equal(res.status, 409);
      assert.match(res.error, /พักไว้/);
      assert.equal(wrote(), false);
    }
    const s = await preview(qs);
    assert.deepEqual([s.groups.held.n, s.groups.held.paid, s.plan], [1, 1000, { settle_n: 0, settle_amount: 0 }]);
    for (const change of [{ balance: "1500.00" }, { balance: "0.00", touched: true, settled: true }]) {
      db.debts = [{ ...db.debts[0], ...change }];
      assert.equal((await post(body)).status, 200);
    }
  });

test("OFC ผู้ป่วยใน (กรอกใบเสร็จเอง): หนี้เป็น 0 ก่อนตัด = พัก POST 409 ไม่เขียน", async () => {
  Object.assign(db.file, { scheme: "OFC" });
  db.debts = [{ ...debt, account_code: "1102050101.402", balance: "0.00" }];
  const res = await post({ stm_file_id: "7", ...A, close: [`IP:${AN}`] });
  assert.deepEqual([res.status, wrote()], [409, false]);
  assert.equal((await preview("id=7")).groups.held.n, 1);
});

// หนี้ติดลบจากชุดเดิม (ใบถูกยกเลิกหลังรับเงิน) แล้วกดยืนยันเอกสารเดิมซ้ำ
for (const [name, k] of Object.entries(KINDS))
  test(`${name}: แถวที่มีคำเตือนไม่ปิดเองตามค่าเริ่มต้น ; ติ๊กปิดต้องส่งคำเตือนที่เห็นตรงกับที่คำนวณใน lock ไม่งั้น 409 ไม่เขียน`, async () => {
    k.set(A);
    k.done();
    const body = await k.body(), key = `IP:${AN}`;
    const qs = body.rep_no ? "rep=690100077" : "id=7";
    db.debts = [{ ...db.debts[0], balance: "-500.00", settled: true, touched: true, owed: "0.00" }];
    const { bulk } = await preview(qs); // มีคำเตือน ไม่อยู่ในตัวเลือกติ๊กทุกราย
    assert.deepEqual([bulk.over, bulk.all, bulk.skip.warn], [NO_BULK, NO_BULK, 1]);
    const none = await post(body);
    assert.deepEqual([none.status, wrote()], [409, false]);
    for (const warned of [undefined, {}, { [key]: "left" }, { "IP:690000002": "gone" }]) {
      const res = await post({ ...body, close: [key], warned });
      assert.deepEqual([res.status, wrote()], [409, false], JSON.stringify(warned));
      assert.match(res.error, /1 รายที่เลือกปิดส่วนต่าง แต่คำเตือนไม่ตรงกับที่แสดง.*โหลดตัวอย่างใหม่/);
    }
    assert.equal((await post({ ...body, close: [key], warned: { [key]: "x" } })).status, 400);
    const ok = await post({ ...body, close: [key], warned: { [key]: "gone" } });
    assert.deepEqual([ok.status, ok.settle, ok.diff, ok.diff_amount], [200, 0, 1, 500]);
    // รับเกินที่ไม่ได้ปิด (ยังมียอดที่ควรได้) คำเตือนเป็นอีกแบบ
    db.debts = [{ ...db.debts[0], owed: "1000.00" }];
    assert.equal((await post({ ...body, close: [key], warned: { [key]: "gone" } })).status, 409);
    assert.equal((await post({ ...body, close: [key], warned: { [key]: "left" } })).status, 200);
  });

test("หลังดูตัวอย่าง ใบถูกยกเลิกจนมีคำเตือน: ติ๊กเดิมไม่ปิดให้ ตอบ 409 ไม่เขียน ; รับเกินปกติไม่ต้องส่งคำเตือน", async () => {
  Object.assign(db.file, { scheme: "OFC" });
  db.debts = [{ ...debt, account_code: "1102050101.402", balance: "900.00", owed: "900.00" }];
  const body = { stm_file_id: "7", ...A };
  assert.equal((await post(body)).diff, 0); // ไม่ติ๊ก = ไม่ปิด แม้รับเกิน (ข้อ ก.)
  assert.equal((await post({ ...body, close: [`IP:${AN}`] })).diff, 1);
  db.debts = [{ ...db.debts[0], balance: "-100.00", owed: "0.00", settled: true }];
  const res = await post({ ...body, close: [`IP:${AN}`] });
  assert.deepEqual([res.status, wrote()], [409, false]);
  const auto = await post(body); // ไม่ได้ติ๊ก: ลงเฉพาะเงินที่รับ ไม่ปิดส่วนต่าง
  assert.deepEqual([auto.status, auto.settle, auto.diff], [200, 1, 0]);
});

test("DEBTS_SQL: settled ตรงกับ REF_AGG ของ ar-sync และ owed คือแถวที่เหลือ", () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const settled = "COALESCE(bool_or(x.source <> s.source AND x.kind IN ('settle', 'diff')), false) AS settled";
  for (const p of ["./sql.ts", "../ar-sync/sync.ts"]) assert.ok(read(p).includes(settled), p);
  assert.ok(read("./sql.ts").includes("SUM(x.amount) FILTER (WHERE x.source = s.source OR x.kind NOT IN ('settle', 'diff'))"));
  // manual = แถวปรับด้วยมือที่ลดหนี้เท่านั้น ไม่หักกับแถวที่เพิ่ม และไม่นับการบันทึกรับเงินเอง (manual settle/diff)
  assert.ok(read("./sql.ts").includes("COALESCE(SUM(x.amount) FILTER (WHERE x.source = 'manual' AND x.kind NOT IN ('settle', 'diff') AND x.amount < 0), 0) AS manual"));
});

/* ---------- ลายนิ้วมือของแผน (P2) และเอกสาร OP ผ่าน preview/POST จริง ---------- */

const VN = "691020000077";
const stmDoc = (scheme, pt, account_code) => ({
  set: () => {
    Object.assign(db.file, { scheme, patient_type: pt });
    db.line = pt === "OP" ? { patient_type: "OP", vn: VN, an: null } : {};
    db.lines = [{ ...stmLine, paid_total: "1000.00", fund_amounts: { IP: 1000 }, ...db.line }];
    const id = pt === "OP" ? { source: "rcpt_debt", ref: "11", vn: VN, an: null, patient_type: "OP" } : {};
    db.debts = [{ ...debt, ...id, account_code, balance: "1500.00", owed: "1500.00" }];
  },
  key: pt === "OP" ? `OP:${VN}` : `IP:${AN}`, qs: "id=7", body: async () => ({ stm_file_id: "7", ...A }),
});
const repDoc = (pt, account_code) => {
  const base = stmDoc("LGO", pt, account_code);
  return { ...base, set: () => (base.set(), (db.rows = [lgo(1000, A)])), qs: "rep=690100077", body: KINDS["REP อปท."].body };
};
const ucIp = stmDoc("UCS", "IP", "1102050101.202");
const ALL_DOCS = {
  "STM UC ผู้ป่วยนอก": stmDoc("UCS", "OP", "1102050101.216"), "STM OFC ผู้ป่วยนอก": stmDoc("OFC", "OP", "1102050101.401"), "REP อปท. ผู้ป่วยนอก": repDoc("OP", "1102050102.801"),
  "UC ผู้ป่วยใน ทีละใบเสร็จ": { ...ucIp, set: () => (ucIp.set(), (db.rows = [uc(1000, A)])), body: KINDS["UC ผู้ป่วยใน"].body },
  "STM OFC ผู้ป่วยใน": stmDoc("OFC", "IP", "1102050101.402"), "REP อปท. ผู้ป่วยใน": repDoc("IP", "1102050102.802"),
};
const fmt = (n) => n.toFixed(2);
const entriesOf = () => JSON.parse(globalThis.log.find(([sql]) => sql.startsWith("INSERT INTO ar_ledger"))[1][0]).map((e) => [e.ref, e.kind, e.amount]);
const unsaved = (res, why) => {
  assert.deepEqual([res.status, wrote()], [409, false]);
  assert.match(res.error, why);
};
const STALE = /^คำขอนี้ยังไม่ได้บันทึกรายการใด: ข้อมูลไม่ตรงกับตัวอย่างที่ยืนยัน.*คำขอก่อนหน้า.*ประวัติการตัด/;

for (const [name, doc] of Object.entries(ALL_DOCS)) {
  test(`${name}: ดูตัวอย่างหนี้ 1,500 จ่าย 1,000 ไม่ปิดส่วนต่าง แล้วหนี้ลดเหลือ 700 ก่อนยืนยัน = 409 ไม่ลง settle −1,000 และ diff +300 ที่ไม่ได้ดู ; ดูใหม่จึงยืนยันได้`, async () => {
    doc.set();
    const seen = await preview(doc.qs);
    const body = { ...(await doc.body()), fingerprint: seen.fingerprint };
    assert.deepEqual(seen.plan, { settle_n: 1, settle_amount: 1000 });
    Object.assign(db.debts[0], { balance: "700.00", owed: "700.00" });
    unsaved(await post(body), STALE);
    const fresh = await preview(doc.qs);
    assert.deepEqual(fresh.bulk.over.parts.over, { n: 1, amount: 300 });
    assert.equal((await post({ ...body, fingerprint: fresh.fingerprint })).status, 200);
    assert.deepEqual(entriesOf().map((e) => e.slice(1)), [["settle", "-1000.00"]]); // ไม่ติ๊ก = ไม่ปิด
    assert.equal((await post({ ...body, fingerprint: fresh.fingerprint, close: [doc.key] })).status, 200);
    assert.deepEqual(entriesOf().map((e) => e.slice(1)), [["settle", "-1000.00"], ["diff", "300.00"]]);
  });

  test(`${name}: ข้อมูลไม่เปลี่ยนยืนยันได้ ; ไม่ส่งหรือส่งลายนิ้วมือผิด = 409 ไม่เขียน ; ดึงยอด ปรับด้วยมือ ตัดด้วยเอกสารอื่น ย้ายบัญชี ปิดงวดระหว่างนั้น = 409`, async () => {
    doc.set();
    const body = { ...(await doc.body()), fingerprint: (await preview(doc.qs)).fingerprint };
    const base = structuredClone(db.debts);
    for (const change of [
      { balance: "1400.00", owed: "1400.00" }, // ดึงยอด (ยังรับต่ำกว่าเหมือนเดิม)
      { balance: "1400.00", owed: "1400.00", manual: "-100.00", touched: true },
      { balance: "1400.00", settled: true, touched: true },
      { account_code: "1102050101.217" }, { ref_date: "2026-10-06" }, { pttype: "90" }, { ref: `${base[0].ref}9` },
    ]) {
      db.debts = [{ ...base[0], ...change }];
      unsaved(await post(body), /ข้อมูลไม่ตรงกับตัวอย่าง|ปิด|REP|ใบเสร็จ/);
    }
    db.debts = structuredClone(base);
    db.openFrom = "2026-12-01";
    unsaved(await post(body), STALE);
    db.openFrom = null;
    for (const bad of [null, undefined, "", "x", "0".repeat(64), body.fingerprint.toUpperCase(), 7, [body.fingerprint]]) unsaved(await post({ ...body, fingerprint: bad }), STALE);
    assert.equal((await post(body)).status, 200);
  });
}

for (const [name, doc] of Object.entries(ALL_DOCS).filter(([, d]) => d.key.startsWith("OP")))
  test(`${name}: POST จริงกับใบที่ถูกยกเลิก: gone ปิดไม่ได้แม้บังคับส่ง close และ warned = 409 ไม่ลง diff ; รับเงินได้และเห็นยอดติดลบ ; หนี้เป็น 0 ทั้งหมด = พัก ; รับเกินปกติปิดได้`, async () => {
    doc.set();
    const [first] = db.debts;
    db.debts = [{ ...first, balance: "0.00", owed: "0.00" }, { ...first, ref: "13", balance: "400.00", owed: "400.00" }];
    const s = await preview(doc.qs);
    assert.deepEqual(s.locked, { n: 1, amount: -600 });
    const body = { ...(await doc.body()), fingerprint: s.fingerprint };
    for (const warned of [{ [doc.key]: "gone" }, {}, { [doc.key]: "left" }]) unsaved(await post({ ...body, close: [doc.key], warned }), /1 รายที่เลือกปิดส่วนต่าง แต่ยังปิดไม่ได้/);
    assert.equal((await post(body)).status, 200);
    assert.deepEqual(entriesOf(), [["13", "settle", "-400.00"], ["11", "settle", "-600.00"]]);

    db.debts = [{ ...first, balance: "0.00", owed: "0.00" }];
    unsaved(await post({ ...body, fingerprint: undefined }), STALE);
    unsaved(await post({ ...(await doc.body()), close: [doc.key] }), /พักไว้/);
    assert.equal((await preview(doc.qs)).groups.held.n, 1);

    db.debts = [{ ...first, balance: "900.00", owed: "900.00" }];
    assert.deepEqual([(await post(await doc.body())).status, entriesOf()], [200, [["11", "settle", "-1000.00"]]]);
    assert.deepEqual([(await post({ ...(await doc.body()), close: [doc.key] })).status, entriesOf()], [200, [["11", "settle", "-1000.00"], ["11", "diff", "100.00"]]]);
  });

test("ตัดไปแล้วเหลือ −500 และ gone (OP): ยืนยันซ้ำพร้อมบังคับปิด = 409 ไม่มี diff", async () => {
  const doc = ALL_DOCS["STM UC ผู้ป่วยนอก"];
  doc.set();
  db.lines[0].done = true;
  Object.assign(db.debts[0], { balance: "-500.00", owed: "0.00", settled: true, touched: true });
  unsaved(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: "gone" } }), /ไม่มีรายการที่ตัดหรือปิดส่วนต่างได้|ยังปิดไม่ได้/);
  assert.deepEqual((await preview(doc.qs)).locked, { n: 1, amount: -500 });
});

test("P4 ผ่าน POST จริง: เงินจะลงหนี้ที่ปรับเป็น 0 ด้วยมือ (มีหนี้อื่นที่ตัดแล้ว) = พัก 409 ไม่เขียนทุกเอกสาร", async () => {
  for (const [name, doc] of Object.entries(ALL_DOCS)) {
    doc.set();
    const [first] = db.debts;
    const sub = name.startsWith("UC ผู้ป่วยใน") ? { ref: `${AN}:LENS`, account_code: "1102050101.217" } : { ref: `${first.ref}9` };
    db.debts = [
      { ...first, balance: "0.00", owed: "0.00", manual: "-1000.00", touched: true },
      { ...first, ...sub, balance: "0.00", owed: "2800.00", settled: true, touched: true },
    ];
    // เอกสารที่ตัดทั้งบรรทัด: เงินเกินลง ref สุดท้าย จึงให้หนี้ที่ตัดแล้วอยู่ก่อน
    if (!name.startsWith("UC ผู้ป่วยใน")) db.debts[1].ref = `0${first.ref}`;
    for (const forced of [{}, { close: [doc.key], warned: { [doc.key]: "gone" } }]) unsaved(await post({ ...(await doc.body()), ...forced }), /พักไว้/);
    const s = await preview(doc.qs);
    assert.deepEqual([s.groups.held.n, s.plan.settle_n], [1, 0], name);
  }
});

test("P4 ผ่าน POST จริง: 1,000 ปรับลด 600 จ่าย 1,000 = พัก 409 ไม่ลง diff +600 ทุกเอกสาร ; จ่ายพอดี 400 ตัดได้ ; เรียกคืน 400 ลง settle +400", async () => {
  for (const [name, doc] of Object.entries(ALL_DOCS)) {
    doc.set();
    Object.assign(db.debts[0], { balance: "400.00", owed: "400.00", manual: "-600.00", touched: true });
    const s = await preview(doc.qs);
    assert.deepEqual([s.groups.held.n, s.plan], [1, { settle_n: 0, settle_amount: 0 }], name);
    for (const forced of [{}, { close: [doc.key], warned: { [doc.key]: "left" } }]) unsaved(await post({ ...(await doc.body()), ...forced }), /พักไว้/);
    Object.assign(db.debts[0], { balance: "1000.00", owed: "1000.00" });
    assert.deepEqual([(await post(await doc.body())).status, entriesOf().map((e) => e.slice(1))], [200, [["settle", "-1000.00"]]], name);
  }
  const doc = ALL_DOCS["STM OFC ผู้ป่วยใน"];
  doc.set();
  db.lines[0].paid_total = "-400.00";
  Object.assign(db.debts[0], { balance: "0.00", owed: "400.00", manual: "-600.00", settled: true, touched: true });
  assert.deepEqual([(await post(await doc.body())).status, entriesOf().map((e) => e.slice(1))], [200, [["settle", "400.00"]]]);
});

test("หนี้นอกบัญชีที่ตัดได้ถูกปรับลด (ทุกเอกสาร): จ่ายเกิน = พัก 409 ไม่เขียน ; จ่ายพอดีตัดได้ ; ลายนิ้วมือเปลี่ยนเมื่อ manual นอก item.debts เปลี่ยนผล", async () => {
  for (const [name, doc] of Object.entries(ALL_DOCS)) {
    doc.set();
    const [first] = db.debts;
    const out = { ...first, ref: first.patient_type === "OP" ? "9" : `${AN}:LENS`, account_code: null, settles_by_stm: false, balance: "0.00", owed: "0.00" };
    db.debts = [{ ...first, balance: "900.00", owed: "900.00" }, out];
    const before = await preview(doc.qs);
    assert.deepEqual([before.groups.diff.n, before.groups.held.n], [1, 0], name);
    out.manual = "-500.00";
    const after = await preview(doc.qs);
    assert.deepEqual([after.plan, after.groups.held.n], [{ settle_n: 0, settle_amount: 0 }, 1], name);
    assert.notEqual(after.fingerprint, before.fingerprint);
    unsaved(await post({ ...(await doc.body()), fingerprint: before.fingerprint }), STALE);
    for (const forced of [{}, { close: [doc.key], warned: { [doc.key]: "left" } }]) unsaved(await post({ ...(await doc.body()), ...forced }), /พักไว้/);
    db.debts[0] = { ...first, balance: "1000.00", owed: "1000.00" };
    assert.deepEqual([(await post(await doc.body())).status, entriesOf().map((e) => e.slice(1))], [200, [["settle", "-1000.00"]]], name);
  }
});

test("ตัวอย่างของผู้ใช้ (UC OP): .201 เหลือ 1,500 หลังปรับลด 500, 1:CR เหลือ 100, รับ 150 = พัก ไม่ติ๊กปิดให้", async () => {
  const doc = ALL_DOCS["STM UC ผู้ป่วยนอก"];
  doc.set();
  Object.assign(db.lines[0], { paid_total: "150.00", fund_amounts: {} });
  const [first] = db.debts;
  db.debts = [
    { ...first, ref: "1", account_code: "1102050101.201", settles_by_stm: false, balance: "1500.00", owed: "1500.00", manual: "-500.00", touched: true },
    { ...first, ref: "1:CR", balance: "100.00", owed: "100.00" },
  ];
  const s = await preview(doc.qs);
  assert.equal(s.groups.held.n, 1);
  unsaved(await post(await doc.body()), /พักไว้/);
});

for (const [name, doc] of Object.entries(ALL_DOCS).filter(([, d]) => d.key.startsWith("OP")))
  test(`${name}: R1 ใบ 3 รับเกินขณะที่ 1:CR ค้าง 500 (550/650 และใบ 3 เหลือ 100) ไม่ติ๊กอะไร = ลงเฉพาะ settle ไม่ปิดหนี้ที่ค้าง ; บังคับปิดก่อนและหลังตัด = 409 ; R2 = empty`, async () => {
    for (const [paid, left] of [[550, "0.00"], [650, "0.00"], [550, "100.00"]]) {
      doc.set();
      db.rep_total = fmt(paid);
      Object.assign(db.lines[0], { paid_total: fmt(paid), fund_amounts: {}, done: false });
      if (doc.qs.startsWith("rep")) db.rows = [lgo(paid, A)];
      const [first] = db.debts, cr = { ...first, ref: "1:CR", balance: "500.00", owed: "500.00" };
      db.debts = [{ ...first, ref: "3", balance: left, owed: "100.00", settled: left === "0.00", touched: left === "0.00" }, cr];
      const end = Number(left) - paid;
      const s = await preview(doc.qs);
      assert.deepEqual([s.bulk.all, s.bulk.skip.locked, s.locked, s.groups.diff.n], [NO_BULK, 1, { n: 1, amount: end + 500 }, 1]);
      for (const w of ["mixed", "left", "gone"]) unsaved(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: w } }), /1 รายที่เลือกปิดส่วนต่าง แต่ยังปิดไม่ได้/);
      assert.deepEqual([(await post(await doc.body())).status, entriesOf()], [200, [["3", "settle", fmt(-paid)]]]);
      // หลังตัด
      db.lines[0].done = db.repDone = true;
      db.debts = [{ ...first, ref: "3", balance: fmt(end), owed: "100.00", settled: true, touched: true }, cr];
      assert.deepEqual([(await preview(doc.qs)).locked.n, (await preview(doc.qs)).groups.done.n], [1, 1]);
      unsaved(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: "mixed" } }), /ไม่มีรายการที่ตัดหรือปิดส่วนต่างได้/);
      db.repDone = false;
    }
    // R2: ใบ 1 (.201 เปิด 2,000, CR 0) ใบ 3 เหลือ 600 บัญชีเดียวกับ CR รับ 1,000
    doc.set();
    db.rep_total = "1000.00";
    const [first] = db.debts;
    db.debts = [{ ...first, ref: "1", account_code: "1102050101.201", settles_by_stm: false, balance: "2000.00", owed: "2000.00" }, { ...first, ref: "1:CR", balance: "0.00", owed: "0.00" }, { ...first, ref: "3", balance: "600.00", owed: "600.00" }];
    unsaved(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: "empty" } }), /ยังปิดไม่ได้/);
    assert.deepEqual([(await post(await doc.body())).status, entriesOf()], [200, [["3", "settle", "-1000.00"]]]);
  });

for (const [name, doc] of Object.entries(ALL_DOCS).filter(([, d]) => d.key.startsWith("IP")))
  test(`${name}: mixed ไม่ปิดเอง ติ๊กเองต้องส่งคำเตือน mixed ; รวมเป็น 0 ปิดไม่ได้ ; ยอดส่วนต่างในตัวอย่างตรงกับแถวที่ลง`, async () => {
    doc.set();
    const uc = name.startsWith("UC"), [first] = db.debts;
    const cr = (balance) => ({ ...first, ref: `${AN}:CR`, ...(uc && { account_code: "1102050101.217" }), balance, owed: balance });
    db.debts = [{ ...first, balance: "700.00", owed: "700.00" }, cr("200.00")];
    const s = await preview(doc.qs);
    assert.deepEqual([s.bulk.all, s.bulk.skip.warn, s.locked.n, s.groups.diff.n], [NO_BULK, 1, 0, 1]); // mixed มีคำเตือน ต้องติ๊กเอง
    for (const warned of [{}, { [doc.key]: "left" }, { [doc.key]: "empty" }]) unsaved(await post({ ...(await doc.body()), close: [doc.key], warned }), /คำเตือนไม่ตรงกับที่แสดง/);
    assert.deepEqual([(await post(await doc.body())).diff], [0]);
    assert.deepEqual([(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: "mixed" } })).diff, entriesOf().slice(1)], [2, [[AN, "diff", "300.00"], [`${AN}:CR`, "diff", "-200.00"]]]);
    db.debts[1] = cr("300.00");
    assert.notEqual((await preview(doc.qs)).fingerprint, s.fingerprint);
    assert.deepEqual((await preview(doc.qs)).locked, { n: 1, amount: 0 });
    unsaved(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: "mixed" } }), /1 รายที่เลือกปิดส่วนต่าง แต่ยังปิดไม่ได้/);
    // รับเกินปกติ: ตัวอย่างแยกยอดตรงกับแถวที่ลง
    db.debts = [{ ...first, balance: "900.00", owed: "900.00" }];
    assert.deepEqual((await preview(doc.qs)).bulk.over, { keys: [doc.key], parts: { over: { n: 1, amount: 100 }, under: { n: 0, amount: 0 } } });
    assert.deepEqual([(await post({ ...(await doc.body()), close: [doc.key] })).status, entriesOf()[1]], [200, [AN, "diff", "100.00"]]);
  });

test("คงเหลือรวม 0 แต่ใบ 3 ติดลบ 500 และ 1:CR ค้าง 500: นับ กรอง ส่งออก และลายนิ้วมือใช้สถานะจริง ; บังคับปิด = 409 ; รับเงินได้ไม่มี diff ; หลังตัดและยืนยันซ้ำก็ไม่ใช่ตัดครบ", async () => {
  const doc = ALL_DOCS["STM UC ผู้ป่วยนอก"];
  doc.set();
  Object.assign(db.lines[0], { paid_total: "500.00", fund_amounts: {} });
  const [first] = db.debts, d = (ref, balance, owed) => ({ ...first, ref, balance, owed });
  const get = async (qs) => (await PREVIEW({ nextUrl: new URL(`http://x/?${doc.qs}&${qs}`) })).json();
  const groups = (s) => Object.fromEntries(Object.entries(s.groups).filter(([, g]) => g.n).map(([k, g]) => [k, g.n]));
  db.debts = [d("3", "500.00", "500.00")];
  const plain = await preview(doc.qs);
  assert.deepEqual(groups(plain), { match: 1 });
  db.debts = [d("3", "0.00", "0.00"), d("1:CR", "500.00", "500.00")];
  const s = await preview(doc.qs);
  assert.deepEqual([groups(s), s.plan], [{ diff: 1 }, { settle_n: 1, settle_amount: 500 }]);
  assert.notEqual(s.fingerprint, plain.fingerprint);
  for (const [cf, n] of [['{"status":["match"]}', 0], ['{"group":["match"]}', 0], ['{"status":["mixed"]}', 1], ['{"group":["diff"]}', 1]]) assert.equal((await get(`cf=${cf}`)).total, n, cf);
  assert.deepEqual((await get("facet=status")).values.map((v) => v.value ?? v), ["mixed"]);
  globalThis.xlsx = null;
  await PREVIEW({ nextUrl: new URL(`http://x/?${doc.qs}&format=xlsx`) });
  const [row] = globalThis.xlsx.rows;
  assert.ok(globalThis.xlsx.columns.some((c) => c.key === "reason"));
  assert.deepEqual([row.group_label, row.status_label], ["มีส่วนต่าง", "ขาด/เกินคนละหนี้"]);
  assert.match(row.reason, /การเงินตรวจ.*1:CR 500\.00.*3 −500\.00/);
  assert.deepEqual(s.locked, { n: 1, amount: 0 });
  unsaved(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: "gone" } }), /1 รายที่เลือกปิดส่วนต่าง แต่ยังปิดไม่ได้/);
  assert.deepEqual([(await post(await doc.body())).status, entriesOf()], [200, [["3", "settle", "-500.00"]]]);
  db.lines[0].done = true;
  db.debts = [{ ...d("3", "-500.00", "0.00"), settled: true, touched: true }, d("1:CR", "500.00", "500.00")];
  assert.deepEqual([groups(await preview(doc.qs)), (await get('cf={"status":["settled"]}')).total, (await get('cf={"status":["mixed"]}')).total], [{ done: 1 }, 0, 1]);
  unsaved(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: "gone" } }), /ไม่มีรายการที่ตัดหรือปิดส่วนต่างได้/);
});

test("A6 ผ่าน preview/POST จริง (UC OP): เงินที่ลงหนี้ไม่มียอดที่ควรได้จนติดลบ รับได้ แต่บังคับปิด = 409 ทั้งก่อนและหลังตัด ; ลายนิ้วมือเปลี่ยนเมื่อกลายเป็น empty", async () => {
  const doc = ALL_DOCS["STM UC ผู้ป่วยนอก"];
  doc.set();
  Object.assign(db.lines[0], { paid_total: "500.00", fund_amounts: {} });
  const [first] = db.debts, cr = (ref, balance, owed) => ({ ...first, ref, balance, owed });
  db.debts = [{ ...first, ref: "1", account_code: "1102050101.201", settles_by_stm: false, balance: "2000.00", owed: "2000.00" }, cr("1:CR", "0.00", "50.00"), cr("3:CR", "100.00", "100.00")];
  const before = await preview(doc.qs);
  assert.deepEqual([before.groups.diff.n, before.locked.n], [1, 0]);
  db.debts[1].owed = "0.00";
  const s = await preview(doc.qs);
  assert.deepEqual(s.locked, { n: 1, amount: -400 });
  unsaved(await post({ ...(await doc.body()), fingerprint: before.fingerprint }), STALE);
  for (const w of ["empty", "gone", "left"]) unsaved(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: w } }), /1 รายที่เลือกปิดส่วนต่าง แต่ยังปิดไม่ได้/);
  assert.deepEqual([(await post(await doc.body())).status, entriesOf()], [200, [["3:CR", "settle", "-100.00"], ["1:CR", "settle", "-400.00"]]]);
  db.lines[0].done = true;
  db.debts = [db.debts[0], { ...cr("1:CR", "-400.00", "0.00"), settled: true, touched: true }, { ...cr("3:CR", "0.00", "100.00"), settled: true, touched: true }];
  unsaved(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: "empty" } }), /ไม่มีรายการที่ตัดหรือปิดส่วนต่างได้/);
});

test("A6 ผ่าน POST จริง (UC IP): ไม่ปิดเอง ติ๊กเองต้องส่งคำเตือน empty ไม่งั้น 409", async () => {
  const doc = ALL_DOCS["UC ผู้ป่วยใน ทีละใบเสร็จ"];
  doc.set();
  const [first] = db.debts;
  db.debts = [{ ...first, balance: "0.00", owed: "0.00" }, { ...first, ref: `${AN}:CR`, account_code: "1102050101.217", balance: "0.00", owed: "300.00", settled: true, touched: true }];
  assert.deepEqual([(await post(await doc.body())).status, entriesOf()], [200, [[AN, "settle", "-1000.00"]]]);
  for (const warned of [{}, { [doc.key]: "left" }, { [doc.key]: "gone" }]) unsaved(await post({ ...(await doc.body()), close: [doc.key], warned }), /คำเตือนไม่ตรงกับที่แสดง/);
  assert.deepEqual([(await post({ ...(await doc.body()), close: [doc.key], warned: { [doc.key]: "empty" } })).diff_amount, entriesOf()[1]], [1000, [AN, "diff", "1000.00"]]);
});

test("ลายนิ้วมือไม่ขึ้นกับการแบ่งหน้า เรียง ค้นหา กรอง load หรือลำดับแถวจากฐาน ; ใบเสร็จที่กรอกเองไม่รวม", async () => {
  const doc = ALL_DOCS["STM OFC ผู้ป่วยนอก"];
  doc.set();
  const [l] = db.lines, [d] = db.debts;
  db.lines = [0, 1, 2].map((i) => ({ ...l, id: String(i + 1), vn: `${+VN + i}`, paid_total: `${1000 + i}.00` }));
  db.debts = [0, 1, 2].map((i) => ({ ...d, ref: `${11 + i}`, vn: `${+VN + i}` }));
  const { fingerprint: fp } = await preview(doc.qs);
  assert.match(fp, /^[0-9a-f]{64}$/);
  for (const qs of ["page=2&pageSize=1", "sort=paid&dir=desc", "sort=group&dir=asc", `q=${+VN + 1}`, 'cf={"status":["match"]}', "load=9"])
    assert.equal((await preview(`${doc.qs}&${qs}`)).fingerprint, fp, qs);
  db.lines.reverse();
  db.debts.reverse();
  assert.equal((await preview(doc.qs)).fingerprint, fp);
  db.debts = db.debts.map((x) => ({ ...x, balance: "1500.0" })); // ยอดเดิม รูปแบบตัวเลขต่างกัน
  for (const receipt of [A, B]) assert.equal((await post({ stm_file_id: "7", ...receipt, fingerprint: fp })).status, 200);
});

test("UC IP: ชุดอื่นลงส่วนปรับลดค่าแรงไปแล้วระหว่างดูตัวอย่างกับยืนยัน = 409 ; ใบเสร็จเปลี่ยนยังบอกใบเดิมและใบใหม่", async () => {
  const doc = ALL_DOCS["UC ผู้ป่วยใน ทีละใบเสร็จ"];
  doc.set();
  db.file.deduction = "200.00";
  db.rows = [uc(800, A)];
  const seen = await preview(doc.qs);
  assert.equal(seen.cut.labor, 200);
  const body = { ...(await doc.body()), fingerprint: seen.fingerprint };
  assert.deepEqual([(await post(body)).status, entriesOf()], [200, [[AN, "settle", "-1000.00"]]]); // มีส่วนปรับลดค่าแรงและข้อมูลไม่เปลี่ยน ยืนยันได้
  db.settleBatches = [{ id: "1", settle_keys: ["IP"] }];
  unsaved(await post(body), STALE);
  const booked = await preview(doc.qs); // ลงไปแล้ว = 0 ก็ยืนยันได้เมื่อดูตัวอย่างใหม่
  assert.deepEqual([booked.cut.labor, (await post({ ...body, fingerprint: booked.fingerprint })).status], [0, 200]);
  db.settleBatches = [];
  Object.assign(db.rows[0], B);
  unsaved(await post(body), /ใบเสร็จเปลี่ยนจาก/);
});

/* ---------- ข้อ ก. (2 ธ.ค. 2569): ไม่มีค่าเริ่มต้นปิดส่วนต่าง ; ตัวเลือกติ๊กทุกรายที่ไม่มีคำเตือน ทุกเอกสาร (22 ธ.ค. 2569) ---------- */

for (const [name, doc] of Object.entries(ALL_DOCS))
  test(`${name}: ไม่ปิดเอง แท็บเก่าที่ไม่ส่ง close ลงแค่ settle ; ตัวเลือกติ๊กทุกรายครอบทั้งเอกสารไม่ขึ้นกับหน้า เรียง กรอง และ POST ลงตรงยอดที่แสดงทั้งบวกและลบ ; เอาออกแล้วไม่ปิด`, async () => {
    doc.set();
    // รายแรกหนี้ 300 จ่าย 500 (รับเกิน 200) ; รายที่สอง หนี้ 1,500 จ่าย 500 (รับต่ำกว่า 1,000)
    const id2 = doc.key.startsWith("IP") ? { an: "690000002" } : { vn: "691020000078" };
    const [l, d] = [{ ...db.lines[0], ...(doc.qs.startsWith("rep") && { id: "900000001" }) }, db.debts[0]];
    db.lines = [{ ...l, paid_total: "500.00", fund_amounts: { IP: 500 } }, { ...l, id: `${+l.id + 1}`, paid_total: "500.00", fund_amounts: { IP: 500 }, ...id2 }];
    db.repLines = db.lines;
    db.debts = [{ ...d, balance: "300.00", owed: "300.00" }, { ...d, ...id2, ref: id2.an ?? "12" }];
    const key2 = id2.an ? `IP:${id2.an}` : `OP:${id2.vn}`;
    const s = await preview(doc.qs);
    assert.deepEqual(s.plan, { settle_n: 2, settle_amount: 1000 });
    const over = { n: 1, amount: 200 }, under = { n: 1, amount: -1000 };
    assert.deepEqual(s.bulk.over, { keys: [doc.key], parts: { over, under: { n: 0, amount: 0 } } });
    assert.deepEqual(s.bulk.all, { keys: [doc.key, key2], parts: { over, under } });
    for (const qs of ["page=2&pageSize=1", "sort=paid&dir=desc", 'cf={"status":["under"]}', `q=${key2.slice(3)}`])
      assert.deepEqual((await preview(`${doc.qs}&${qs}`)).bulk, s.bulk, qs);
    const body = { ...(await doc.body()), fingerprint: s.fingerprint };
    // แท็บเก่าส่ง keep (เคยหมายถึงเอาค่าเริ่มต้นออก) หรือไม่ส่งอะไร : ไม่มีรายใดถูกปิด
    for (const old of [{}, { keep: [] }, { close: [], keep: [doc.key] }]) {
      assert.equal((await post({ ...body, ...old })).status, 200);
      assert.ok(entriesOf().every(([, kind]) => kind === "settle"));
    }
    const diffs = async (sel) => {
      const res = await post({ ...body, close: sel.keys });
      const got = entriesOf().filter(([, kind]) => kind === "diff").map(([, , a]) => Number(a)).sort((a, b) => b - a);
      assert.deepEqual([res.status, res.diff, res.diff_amount], [200, sel.parts.over.n + sel.parts.under.n, sel.parts.over.amount + sel.parts.under.amount]);
      return got;
    };
    assert.deepEqual(await diffs(s.bulk.over), [200]);
    assert.deepEqual(await diffs(s.bulk.all), [200, -1000]);
    // เอารายที่รอเงินออกเอง (กดจากหน้าใดก็ได้) = คงหนี้ไว้
    const { rows } = await (await PREVIEW({ nextUrl: new URL(`http://x/?${doc.qs}&q=${key2.slice(3)}`) })).json();
    assert.deepEqual(await diffs(closeSelection(s.bulk.all, [{ on: false, row: rows[0] }])), [200]);
  });

test("เอกสารใหญ่ 12,000 ราย (UC OP): ตัวเลือก all ส่งทุกราย ไม่ถูกตัดหรือ 400 และแถวที่ลงตรงกับยอดที่แสดง ; แถวพักและเงิน PP ไม่ถูกเลือก", async () => {
  const doc = ALL_DOCS["STM UC ผู้ป่วยนอก"], N = 12_000;
  doc.set();
  const [l, d] = [db.lines[0], db.debts[0]];
  const vn = (i) => `${691020000000 + i}`;
  db.lines = Array.from({ length: N + 2 }, (_, i) => ({ ...l, id: `${i + 1}`, vn: vn(i), paid_total: "500.00", fund_amounts: i === N ? { PP: 500 } : {} }));
  db.debts = db.lines.map((x, i) => ({ ...d, ref: `${i + 1}`, vn: x.vn, balance: i > N ? "0.00" : i % 3 ? "800.00" : "400.00", owed: i > N ? "0.00" : i % 3 ? "800.00" : "400.00" }));
  const s = await preview(doc.qs), { all, skip } = s.bulk;
  assert.deepEqual(all.parts, { over: { n: N / 3, amount: (N / 3) * 100 }, under: { n: (N / 3) * 2, amount: -(N / 3) * 2 * 300 } });
  assert.deepEqual([all.keys.length, skip.pp, skip.held], [N, 1, 1]);
  assert.ok(![vn(N), vn(N + 1)].some((v) => all.keys.includes(`OP:${v}`)));
  const res = await post({ ...(await doc.body()), fingerprint: s.fingerprint, close: all.keys });
  assert.deepEqual([res.status, res.settle, res.diff, res.diff_amount], [200, N, N, (N / 3) * 100 - (N / 3) * 2 * 300]);
});

test("ทะเบียนรายที่พัก: ยืนยันเอกสารแล้วรายที่พักเข้า ar_case ใน lock หลังลงสมุด ; ทุกรายพัก = เข้าทะเบียนอย่างเดียวแล้วตอบ 409 เดิม ; 409 อื่นไม่เขียนอะไร", async () => {
  const AN2 = "690000002";
  Object.assign(db.file, { scheme: "OFC", doc_no: "STM-OFC-1" });
  db.lines = [{ ...stmLine, paid_total: "1000.00" }, { ...stmLine, id: "2", tran_id: "T2", an: AN2, paid_total: "500.00" }];
  db.debts = [
    { ...debt, account_code: "1102050101.402", balance: "1500.00" },
    { ...debt, ref: AN2, an: AN2, account_code: "1102050101.402", balance: "0.00", owed: "0.00" },
  ];
  const item = { patient_type: "IP", ref: AN2, vn: null, an: AN2, reason: "hold_closed", doc: "STM STM-OFC-1", amount: 500 };
  const at = (s) => globalThis.log.findIndex(([sql]) => sql.includes(s));
  const registered = () => globalThis.log.filter(([sql]) => sql.includes("INSERT INTO ar_case")).map(([, p]) => [JSON.parse(p[0]), p[1]]);
  // ลายนิ้วมือไม่ตรง = 409 ไม่เขียนทั้งสมุดและทะเบียน (post ตรวจทะเบียนให้ทุก 409 อื่น)
  const stale = await post({ stm_file_id: "7", ...A, fingerprint: "0".repeat(64) });
  assert.deepEqual([stale.status, wrote(), at("ar_case")], [409, false, -1]);
  const res = await post({ stm_file_id: "7", ...A });
  assert.equal(res.status, 200);
  assert.ok(at("LOCK") === 0 && at("INSERT INTO ar_ledger") < at("INSERT INTO ar_case"));
  assert.deepEqual(registered(), [[[item], "settle"]]);
  db.lines = [db.lines[1]];
  db.debts = [db.debts[1]];
  const held = await post({ stm_file_id: "7", ...A });
  assert.equal(held.status, 409);
  assert.match(held.error, /^ไม่มีรายการที่ตัดหรือปิดส่วนต่างได้.* · เข้าทะเบียนรายที่พักแล้ว 1 รายการ$/);
  assert.deepEqual([registered(), globalThis.log.some(([sql]) => /^INSERT INTO ar_(ledger|settle_batch)/.test(sql))], [[[[item], "settle"]], false]);
});

test("ยังไม่ได้รัน migration ทะเบียนรายที่พัก: POST ROLLBACK แล้วตอบ 409 ข้อความชัด หน้าเว็บจึงรู้ว่าไม่ได้บันทึก (5xx = ไม่ทราบผล)", async () => {
  Object.assign(db.file, { scheme: "OFC" });
  db.lines = [{ ...stmLine, paid_total: "1000.00" }, { ...stmLine, id: "2", tran_id: "T2", an: "690000002", paid_total: "500.00" }];
  db.debts = [{ ...debt, account_code: "1102050101.402", balance: "1500.00" }, { ...debt, ref: "690000002", an: "690000002", account_code: "1102050101.402", balance: "0.00", owed: "0.00" }];
  const fp = await fingerprint({ stm_file_id: "7" });
  const tx = globalThis.fakeTx;
  globalThis.fakeTx = async (sql, params) => {
    if (sql.includes("INSERT INTO ar_case")) throw Object.assign(new Error('relation "ar_case" does not exist'), { code: "42P01" });
    return tx(sql, params);
  };
  const res = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ stm_file_id: "7", ...A, fingerprint: fp }) }));
  const body = await res.json();
  assert.deepEqual([res.status, body.error], [409, CASE_NOT_MIGRATED]);
  assert.deepEqual(postFailure(res.status, body.error), { unknown: false, error: CASE_NOT_MIGRATED });
  globalThis.fakeTx = tx;
});

test("REP อปท.: ยอดจ่ายของ REP (รายการ ไฟล์ ตัวอย่าง รายละเอียด) = net_nhso เท่านั้น ไม่รวม PP ใน net_affiliation", async () => {
  globalThis.log = [];
  KINDS["REP อปท."].set(A);
  await preview("rep=690100077");
  await REP_LIST({ nextUrl: new URL("http://x/") });
  const repSql = globalThis.log.map(([sql]) => sql).filter((sql) => sql.includes("FROM rep_row r"));
  assert.ok(repSql.length >= 3); // ไฟล์ บรรทัด และรายการ REP
  for (const sql of repSql) assert.doesNotMatch(sql, /net_affiliation/);
  // รายละเอียด: REP อปท. ไม่รวม PP ส่วน scheme อื่น (กลุ่ม "REP งวดนี้ STM ไม่จ่าย") คงสูตรเดิม
  const detail = readFileSync(new URL("./detail/route.ts", import.meta.url), "utf8");
  assert.match(detail, /CASE WHEN r\.scheme = ANY\(\$2::text\[\]\) THEN \$\{REP_PAY\} ELSE \$\{REP_PAY\} \+ COALESCE\(r\.net_affiliation, 0\) END/);
});
