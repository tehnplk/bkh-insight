// รัน: node --test src/app/api/admin/ar-accounts/settings/route.test.mjs
// route จริงกับฐานจำลองที่เก็บสถานะ (ไม่ต่อฐานข้อมูล) ; locked = คิวจริง เหมือน lock ar_ledger ที่การลงรับและตัดหนี้ใช้
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import ts from "typescript";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "@/auth": stub("export const auth = async () => globalThis.session;"),
  "@/lib/db": stub("export const insightQuery = (...a) => globalThis.tx(...a);"),
  "@/app/api/fund/ar-sync/sync": stub("export const locked = (fn) => globalThis.locked(fn);"),
};
const src = new URL("../../../../../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return { url: STUBS[spec], shortCircuit: true };
    return spec.startsWith("@/") ? next(new URL(`${spec.slice(2)}.ts`, src).href, ctx) : next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.endsWith(".ts")) return next(url, ctx);
    const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext };
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions }).outputText };
  },
});
const { POST } = await import("./route.ts");

const CODE = "1102050101.216";
const COLS = ["revenue_code", "diff_under_code", "diff_over_code", "settles_by_stm", "collect_group", "clear_code"];
let db, log;
beforeEach(() => {
  globalThis.session = { user: { name: "ผู้ดูแล", role: "admin" } };
  db = { account: { code: CODE, revenue_code: null, diff_under_code: null, diff_over_code: null, settles_by_stm: true, collect_group: null, clear_code: null }, transfers: [], ledger: [] };
  log = [];
  let tail = Promise.resolve();
  globalThis.locked = (fn) => {
    const run = tail.then(async () => {
      log.push("LOCK");
      try {
        return await fn(globalThis.tx);
      } finally {
        log.push("UNLOCK");
      }
    });
    tail = run.catch(() => {});
    return run;
  };
  globalThis.tx = async (sql, p = []) => {
    log.push(sql);
    await new Promise(setImmediate);
    const found = p[0] === db.account.code;
    if (sql.startsWith("SELECT 1 FROM ar_collect_group")) return [{}];
    if (sql.startsWith("SELECT settles_by_stm FROM ar_account")) {
      assert.match(sql, /WHERE code = \$1 FOR UPDATE$/);
      return found ? [{ settles_by_stm: db.account.settles_by_stm }] : [];
    }
    if (sql.includes("AS transfers")) {
      assert.match(sql, /FROM ar_transfer WHERE account_code = \$1 AND receipt_date IS NOT NULL AND cancelled_at IS NULL\) AS transfers,\s+\(SELECT count\(\*\)::int FROM ar_ledger WHERE account_code = \$1 AND source = 'stm'\) AS settled/);
      return [{
        transfers: db.transfers.filter((t) => t.account_code === p[0] && t.receipt_date && !t.cancelled_at).length,
        settled: db.ledger.filter((l) => l.account_code === p[0] && l.source === "stm").length,
      }];
    }
    if (sql.startsWith("UPDATE ar_account")) {
      if (!found) return [];
      COLS.forEach((k, i) => (db.account[k] = p[i + 1]));
      return [{ code: p[0] }];
    }
    assert.fail(sql);
  };
});

const save = async (change = {}) => {
  const res = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ ...db.account, ...change }) }));
  return { status: res.status, ...(await res.json()) };
};
const received = { account_code: CODE, receipt_date: "2026-11-25", cancelled_at: null };
const stm = { account_code: CODE, source: "stm" };
const refuse = async (change, why) => {
  const before = structuredClone(db.account);
  const res = await save(change);
  assert.deepEqual([res.status, db.account, log.some((s) => s.startsWith("UPDATE"))], [409, before, false]);
  assert.match(res.error, why);
};

for (const on of [true, false])
  test(`${on ? "เปิด" : "ปิด"} settles_by_stm: มีเงินโอนที่รับแล้ว (SMT หรือเพิ่มเอง) หรือแถว source stm = 409 บอกเงื่อนไขและจำนวนเท่านั้น ไม่บันทึกช่องใด ; ไม่มีทั้งคู่บันทึกได้`, async () => {
    db.account.settles_by_stm = !on;
    const change = { settles_by_stm: on, revenue_code: "4301020105.244" };
    const effect = on ? "เงินในสมุดรายวันจะหายไป" : "เงินในสมุดรายวันจะถูกนับสองครั้ง";
    db.transfers = [received, { ...received, smt_key: null }];
    await refuse(change, new RegExp(`เพราะมีเงินโอนที่ลงรับแล้ว 2 รายการ ถ้าเปลี่ยน ${effect}`));
    db.ledger = [stm];
    await refuse(change, /เพราะมีเงินโอนที่ลงรับแล้ว 2 รายการ และแถวที่ตัดด้วย STM หรือ REP 1 แถว/);
    db.transfers = [];
    await refuse(change, new RegExp(`เพราะมีแถวที่ตัดด้วย STM หรือ REP 1 แถว ถ้าเปลี่ยน ${effect}`));
    // ยังไม่รับ ยกเลิกแล้ว บัญชีอื่น และ source อื่นไม่นับ
    db.transfers = [{ ...received, receipt_date: null }, { ...received, cancelled_at: "t" }, { ...received, account_code: "x" }];
    db.ledger = [{ ...stm, source: "rcpt_debt" }, { ...stm, source: "manual" }, { ...stm, account_code: "x" }];
    assert.deepEqual([await save(change), db.account.settles_by_stm, db.account.revenue_code], [{ status: 200, code: CODE }, on, "4301020105.244"]);
  });

test("ค่าอื่นบันทึกได้เมื่อ settles_by_stm ไม่เปลี่ยน แม้มีเงินโอนและแถว stm (ไม่นับ) ; ไม่พบบัญชี 404 ; สิทธิและ body ผิดไม่แตะฐาน", async () => {
  db.transfers = [received];
  db.ledger = [stm];
  for (const settles_by_stm of [true, false]) {
    db.account.settles_by_stm = settles_by_stm;
    log = [];
    assert.equal((await save({ diff_under_code: "4301020105.258", collect_group: 3 })).status, 200);
    assert.deepEqual([db.account.diff_under_code, db.account.collect_group, log.some((s) => s.includes("AS transfers"))], ["4301020105.258", 3, false]);
  }
  const before = structuredClone(db.account);
  assert.deepEqual([(await save({ code: "1102050101.999" })).status, db.account], [404, before]);
  log = [];
  assert.equal((await save({ settles_by_stm: "true" })).status, 400);
  for (const [session, status] of [[null, 401], [{ user: { role: "user" } }, 403]]) {
    globalThis.session = session;
    assert.equal((await save()).status, status);
  }
  assert.deepEqual(log, []);
});

test("ลงรับหรือตัดหนี้พร้อมกันทั้งสองลำดับ: อีกงานเสร็จก่อน = เห็นแล้วตอบ 409 ; บันทึกก่อน = อีกงานเห็นค่าใหม่ใน lock", async () => {
  for (const [list, row] of [["transfers", received], ["ledger", stm]])
    for (const first of ["other", "save"]) {
      Object.assign(db, { transfers: [], ledger: [] });
      db.account.settles_by_stm = true;
      let seen;
      const other = () => globalThis.locked(async () => {
        await new Promise(setImmediate);
        seen = db.account.settles_by_stm;
        db[list].push(row);
      });
      const change = () => save({ settles_by_stm: false });
      let res;
      if (first === "other") {
        const job = other();
        res = await change();
        await job;
      } else {
        res = await change();
        await other();
      }
      assert.deepEqual([res.status, seen, db.account.settles_by_stm], first === "other" ? [409, true, true] : [200, false, false], `${list} ${first}`);
    }
  // อ่านค่าเดิม นับ และเขียนอยู่ใน lock เดียวกัน
  Object.assign(db, { transfers: [], ledger: [] });
  log = [];
  assert.equal((await save({ settles_by_stm: true })).status, 200);
  assert.deepEqual(log.map((s) => s.split(" ")[0]), ["LOCK", "SELECT", "SELECT", "UPDATE", "UNLOCK"]);
});
