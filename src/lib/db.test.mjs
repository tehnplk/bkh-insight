// รัน: node --test src/lib/db.test.mjs
// insightExclusive ตัวจริงบน pg-pool ตัวจริง กับ client และ server จำลอง (fake-pg.mjs) ; ไม่ต่อฐานข้อมูล
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, mock, test } from "node:test";
import { reset, server } from "./fake-pg.mjs";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = { "server-only": stub(""), "mysql2/promise": stub("export default {};"), pg: new URL("./fake-pg.mjs", import.meta.url).href };
registerHooks({ resolve: (spec, ctx, next) => (STUBS[spec] ? { url: STUBS[spec], shortCircuit: true } : next(spec, ctx)) });
for (const k of ["HOST", "PORT", "USER", "PASSWORD", "DATABASE"]) process.env[`INSIGHT_${k}`] = "1";
const { InsightBusyError, InsightJobError, insightExclusive, insightQuery, insightTransaction } = await import("./db.ts");

const unhandled = [];
for (const name of ["unhandledRejection", "uncaughtException"]) process.on(name, (e) => unhandled.push(e));
const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const never = new Promise(() => {});
const MS = 600_000;
const job = (fn) => insightExclusive("ar_sync", MS, fn);
/** คำสั่งที่ถึง server (ไม่นับคำสั่งของคิว) */
const sqls = () => server.log.map((x) => x.sql).filter((s) => !s.includes("ar_sync") && !s.includes("hashtext($1)"));
const jobError = (reason, commitUnknown) => (e) => {
  assert.ok(e instanceof InsightJobError, String(e));
  assert.deepEqual([e.reason, e.commitUnknown], [reason, commitUnknown]);
  return true;
};
/** คิวว่างแล้ว: งานใหม่เริ่มได้ และไม่มี client ค้างนอก pool */
const free = async () => {
  await flush();
  assert.equal(server.locks.size, 0);
  assert.equal(await job(async () => "ok"), "ok");
  assert.equal(server.pool.totalCount, server.pool.idleCount);
};

beforeEach(async () => {
  delete globalThis.__insightPool;
  reset();
});
afterEach(async () => {
  mock.timers.reset();
  await flush();
  assert.deepEqual(unhandled.splice(0), []);
});

test("idle connection dies before any queued job: no crash, only the code is logged (never the host), the pool keeps one listener and reconnects", async () => {
  const { error } = console;
  const logged = [];
  console.error = (...a) => (a[0] === "insight pool" ? logged.push(a.join(" ")) : error(...a)); // node เตือนเรื่องชนิด module ผ่าน console.error ด้วย
  try {
    for (const [code, text] of [["ECONNRESET", "ECONNRESET"], ["57P01", "57P01"], [undefined, "connection error"], ["10.0.0.9 admin", "connection error"], [5, "connection error"]]) {
      assert.deepEqual(await insightQuery("READ"), []);
      const client = server.clients.at(-1);
      assert.equal(server.pool.idleCount, 1);
      client.drop(Object.assign(new Error("read failed 10.0.0.9:5432 user admin database insight"), { code }));
      assert.deepEqual([logged.splice(0), server.pool.totalCount, server.pool.listenerCount("error")], [[`insight pool ${text}`], 0, 1]);
      assert.equal(await job(async () => "ok"), "ok"); // client ใหม่
      server.clients.at(-1).drop();
      logged.length = 0;
    }
  } finally {
    console.error = error;
  }
});

test("normal job: one client for lock, every query and unlock ; lock held until the last write ; client goes back with only the pool's listener", async () => {
  const out = await job(async (db) => {
    assert.equal(server.locks.get("ar_sync")?.id, server.log[0].id);
    await db.query("READ", [1]);
    const r = await db.transaction(async (tx) => (await tx("SELECT pg_advisory_xact_lock(hashtext('ar_ledger'))"), await tx("WRITE", [2]), "saved"));
    assert.deepEqual([...server.locks.keys()], ["ar_sync"]); // ar_ledger คืนตอน COMMIT คิวยังถืออยู่
    await db.query("LOG");
    return r;
  });
  assert.equal(out, "saved");
  assert.equal(new Set(server.log.map((x) => x.id)).size, 1);
  assert.deepEqual(server.log.map((x) => x.sql), [
    "SELECT pg_try_advisory_lock(hashtext($1)) AS ok", "READ", "BEGIN", "SELECT pg_advisory_xact_lock(hashtext('ar_ledger'))", "WRITE", "COMMIT", "LOG",
    "SELECT pg_advisory_unlock(hashtext($1)) AS ok",
  ]);
  assert.deepEqual([server.log[0].params, server.log.at(-1).params, server.log[1].params], [["ar_sync"], ["ar_sync"], [1]]);
  for (let i = 0; i < 20; i++) await job(async () => {});
  assert.deepEqual([server.connects, server.clients[0].listenerCount("error"), server.pool.listenerCount("error")], [1, 1, 1]);
  await free();
});

test("errors thrown by fn: ROLLBACK, unlock, client reused ; a failed ROLLBACK destroys the client", async () => {
  const boom = new Error("boom");
  await assert.rejects(job((db) => db.transaction(async (tx) => { await tx("WRITE"); throw boom; })), boom);
  assert.deepEqual(sqls(), ["BEGIN", "WRITE", "ROLLBACK"]);
  await free();
  assert.equal(server.connects, 1);
  server.onQuery = (sql) => { if (sql === "ROLLBACK") throw new Error("rollback failed"); };
  await assert.rejects(job((db) => db.transaction(async () => { throw boom; })), jobError("lost", false));
  assert.equal(server.clients[0].released.at(-1), true);
  server.onQuery = null;
  await free();
});

test("busy: in the same process no client is used at all, even for a burst of 200 ; other pool users are unaffected ; nested call is busy too", async () => {
  let finish;
  const running = job(() => new Promise((r) => (finish = r)));
  await flush();
  const before = [server.connects, server.log.length];
  const burst = await Promise.allSettled(Array.from({ length: 200 }, () => job(async () => assert.fail("must not start"))));
  assert.ok(burst.every((r) => r.reason instanceof InsightBusyError));
  assert.deepEqual([server.connects, server.log.length, server.pool.waitingCount], [...before, 0]);
  await Promise.all([insightQuery("OTHER"), insightTransaction((tx) => tx("SETTLE"))]);
  assert.ok(server.connects <= 10);
  finish("done");
  assert.equal(await running, "done");
  await assert.rejects(job((db) => job(() => db.query("NESTED"))), InsightBusyError);
  await free();
});

test("busy in another process: PostgreSQL says no, the client returns to the pool without unlocking or running fn, and the next try works", async () => {
  const other = { id: "other process" };
  server.locks.set("ar_sync", other);
  for (let i = 0; i < 3; i++) await assert.rejects(job(async () => assert.fail("must not start")), InsightBusyError);
  assert.deepEqual([server.connects, server.log.length, server.locks.get("ar_sync")], [1, 3, other]);
  assert.deepEqual([server.clients[0].released.filter(Boolean), server.clients[0].listenerCount("error")], [[], 1]);
  server.locks.clear();
  await free();
});

test("first 200 calls at once: exactly one runs, one connection", async () => {
  const all = await Promise.allSettled(Array.from({ length: 200 }, () => job(async () => (await flush(), 1))));
  assert.deepEqual([all.filter((r) => r.status === "fulfilled").length, server.connects], [1, 1]);
  await free();
});

test("connection lost while fn reads HIS: job stops at once, no crash, and the old job can never write again", async () => {
  let readHis, oldJob;
  const run = job((db) => (oldJob = (async () => {
    await new Promise((r) => (readHis = r));
    await db.transaction((tx) => tx("LATE WRITE"));
  })()));
  const stopped = assert.rejects(run, jobError("lost", false));
  await flush();
  const client = server.clients[0];
  client.drop();
  await stopped;
  client.emit("error", new Error("late socket error")); // listener ยังอยู่ ไม่ทำให้ Node ล้ม
  assert.deepEqual([client.released, server.pool.totalCount], [[true], 0]);
  await free(); // งานใหม่ใช้ client อื่น
  readHis();
  await assert.rejects(oldJob, jobError("lost", false));
  assert.deepEqual([sqls(), server.connects], [[], 2]);
});

test("connection lost during a write: rolled back, never retried on another client ; a server FATAL counts as lost", async () => {
  for (const fatal of [false, true]) {
    let rolled = 0;
    delete globalThis.__insightPool;
    reset({
      onRollback: () => rolled++,
      onQuery: (sql, c) => {
        if (sql !== "WRITE") return;
        if (fatal) throw Object.assign(new Error("terminating connection"), { severity: "FATAL", code: "57P01" });
        c.drop();
      },
    });
    const seen = [];
    await assert.rejects(job(async (db) => {
      const locked = (sql) => db.transaction(async (tx) => (await tx("SELECT pg_advisory_xact_lock(hashtext('ar_ledger'))"), tx(sql)));
      await locked("WRITE").catch((e) => seen.push(e));
      await locked("SECOND").catch((e) => seen.push(e)); // งานที่กลืน error ก็เขียนต่อไม่ได้
      await db.query("LOG").catch((e) => seen.push(e));
      return "looks fine";
    }), jobError("lost", false));
    await flush();
    assert.ok(seen.length === 3 && seen.every(jobError("lost", false)));
    assert.deepEqual([sqls().filter((s) => ["SECOND", "LOG", "COMMIT"].includes(s)), rolled, server.connects], [[], 1, 1]);
    server.onQuery = null;
    await free();
  }
});

test("COMMIT answer lost or failed: result unknown, client destroyed", async () => {
  for (const at of [(c) => c.drop(), () => { throw new Error("commit failed"); }]) {
    delete globalThis.__insightPool;
    reset({ onQuery: (sql, c) => sql === "COMMIT" && at(c) });
    await assert.rejects(job((db) => db.transaction((tx) => tx("WRITE"))), jobError("lost", true));
    assert.deepEqual(server.clients[0].released, [true]);
    server.onQuery = null;
    await free();
  }
});

test("timeout: during the HIS read, waiting for ar_ledger, and at COMMIT (unknown) ; the client is destroyed and late work cannot write", async () => {
  const LOCK = "SELECT pg_advisory_xact_lock(hashtext('ar_ledger'))";
  for (const [name, unknown] of [["his", false], ["ledger", false], ["commit", true]]) {
    delete globalThis.__insightPool;
    reset();
    const settle = { id: "ar-settle" };
    if (name === "ledger") server.locks.set("ar_ledger", settle);
    if (name === "commit") server.onQuery = (sql) => (sql === "COMMIT" ? never : undefined);
    mock.timers.enable({ apis: ["setTimeout"] });
    let readHis, oldJob;
    const run = job((db) => (oldJob = (async () => {
      if (name === "his") await new Promise((r) => (readHis = r));
      await db.transaction(async (tx) => (await tx(LOCK), tx("WRITE")));
    })()));
    const stopped = assert.rejects(run, jobError("timeout", unknown), name);
    oldJob?.catch(() => {});
    await flush(10);
    mock.timers.tick(MS - 1);
    await flush();
    assert.equal(server.clients[0].released.length, 0);
    mock.timers.tick(1);
    await stopped;
    assert.deepEqual([server.clients[0].released, server.pool.totalCount], [[true], 0]);
    mock.timers.reset();
    const wrote = sqls().filter((s) => s === "WRITE").length;
    server.onQuery = null;
    if (name === "ledger") server.locks.delete("ar_ledger"); // ar-settle เสร็จทีหลัง: session ที่ตายแล้วไม่เขียน
    readHis?.();
    await assert.rejects(oldJob, jobError("timeout", unknown));
    await flush(10);
    assert.equal(sqls().filter((s) => s === "WRITE").length, wrote);
    assert.equal(wrote, name === "commit" ? 1 : 0);
    await free();
  }
});

test("unlock false, failing or hanging: the finished result is kept but the client is destroyed ; a hanging lock statement ends as lost", async () => {
  for (const unlock of [() => [{ ok: false }], () => { throw new Error("x"); }, () => never]) {
    delete globalThis.__insightPool;
    reset({ unlock });
    mock.timers.enable({ apis: ["setTimeout"] });
    const run = job(async () => "done");
    await flush(10);
    mock.timers.tick(10_000);
    assert.equal(await run, "done");
    mock.timers.reset();
    assert.deepEqual([server.clients[0].released, server.locks.size], [[true], 0]);
    server.unlock = null;
    await free();
  }
  delete globalThis.__insightPool;
  reset({ onQuery: (sql) => (sql.includes("pg_try") ? never : undefined) });
  mock.timers.enable({ apis: ["setTimeout"] });
  const stopped = assert.rejects(job(async () => assert.fail("must not start")), jobError("lost", false));
  await flush(10);
  mock.timers.tick(10_000);
  await stopped;
});

test("leftover work after a normal finish cannot use the pooled client ; a failed checkout frees the queue", async () => {
  let saved;
  await job(async (db) => { saved = db; });
  await assert.rejects(saved.query("LATE"), jobError("finished", false));
  await assert.rejects(saved.transaction((tx) => tx("LATE")), jobError("finished", false));
  assert.deepEqual(sqls(), []);
  const { connect } = server.pool;
  server.pool.connect = async () => { throw new Error("timeout exceeded when trying to connect"); };
  await assert.rejects(job(async () => {}), /timeout exceeded/);
  server.pool.connect = connect;
  await free();
});
