// รัน: node --test scripts/ar-sync-daily.test.mjs (ไม่ต่อฐานข้อมูล ไม่เรียกแอปจริง ใช้ server จำลองในเครื่อง)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RETRY_MS, TRIES, run, send, summary } from "./ar-sync-daily.mjs";

const AN = "690001234";
const held = { total: 205, items: [{ patient_type: "IP", ref: AN, reason: "zero" }] };
const busy = { status: 409, body: { error: `กำลังทำ ${AN}`, code: "busy" } };
const ok = { status: 200, body: { id: "1", counts: { ipd_rows: 10, ipd_set: 2 }, held } };
/** รันกับคำตอบตามลำดับ (ตัวสุดท้ายซ้ำ) คืน exit code, จำนวนครั้งที่เรียก, เวลาที่รอ และ log */
async function play(...answers) {
  const out = { calls: 0, waits: [], lines: [] };
  out.code = await run({
    post: async () => {
      const a = answers[Math.min(out.calls++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return a;
    },
    log: (s) => out.lines.push(s),
    wait: async (ms) => out.waits.push(ms),
  });
  out.text = out.lines.join("\n");
  return out;
}

test("summary prints numeric counters and the held total only, with or without held, and nothing from errors", () => {
  assert.equal(summary(200, ok.body), 'ar-sync 200 {"ipd_rows":10,"ipd_set":2,"held":205}');
  assert.equal(summary(200, { counts: { a: 1 } }), 'ar-sync 200 {"a":1,"held":0}');
  assert.equal(summary(200, { counts: { opd_cancel_touched: 2 } }), 'ar-sync 200 {"opd_cancel_touched":2,"held":0}');
  // counts เก่าหรือผิดรูปแบบที่มีรายชื่อปนมา
  assert.equal(summary(500, { error: `duplicate key ${AN}`, counts: { a: 1, held, x: AN } }), 'ar-sync 500 {"a":1,"held":0}');
  for (const body of [null, AN, [], { counts: AN.split("") }, { held: { total: AN } }]) assert.ok(!summary(500, body).includes(AN), JSON.stringify(body));
});

test("busy is retried at a fixed interval, then succeeds or fails after TRIES ; other answers and thrown errors are never retried", async () => {
  const late = await play(busy, busy, ok);
  assert.deepEqual([late.code, late.calls, late.waits], [0, 3, [RETRY_MS, RETRY_MS]]);
  const never = await play(busy);
  assert.deepEqual([never.code, never.calls, never.waits.length], [1, TRIES, TRIES - 1]);
  assert.ok((TRIES - 1) * RETRY_MS > 10 * 60_000); // นานกว่างานหนึ่งงาน (JOB_MS)
  for (const answer of [
    { status: 409, body: { error: `งวดปิดแล้ว ${AN}` } }, { status: 409, body: null }, { status: 503, body: { error: AN, code: "busy" } }, { status: 500, body: { ...ok.body, error: AN } },
    { status: 401, body: {} }, { status: 302, body: null }, Object.assign(new Error(`timeout ${AN}`), { code: 23 }), Object.assign(new Error(AN), { code: "ECONNREFUSED" }),
  ]) {
    const r = await play(answer);
    assert.deepEqual([r.code, r.calls, r.waits], [1, 1, []], JSON.stringify(answer));
    assert.ok(!r.text.includes(AN), r.text);
  }
  for (const r of [late, never]) assert.ok(!r.text.includes(AN));
});

test("send: posts the daily body, reads JSON or null, and rejects when the answer takes too long", async () => {
  let slow = false, seen;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      seen = [req.method, req.url, req.headers.cookie, body];
      if (!slow) res.writeHead(req.headers.cookie === "bad" ? 502 : 200).end(req.headers.cookie === "bad" ? "<html>" : '{"counts":{}}');
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = new URL(`http://127.0.0.1:${server.address().port}/api/fund/ar-sync`);
  assert.deepEqual(await send(url, "a=1", 5_000), { status: 200, body: { counts: {} } });
  assert.deepEqual(seen, ["POST", "/api/fund/ar-sync", "a=1", '{"mode":"daily"}']);
  assert.deepEqual(await send(url, "bad", 5_000), { status: 502, body: null });
  slow = true;
  await assert.rejects(send(url, "a=1", 50));
  server.closeAllConnections();
  server.close();
});

test("the real script: new cookie on each try, exit code 1 on failure, never prints the token, the secret or an AN", async () => {
  const secret = "test-only-value-not-a-real-key";
  const cookies = [];
  const server = http.createServer((req, res) => {
    cookies.push(req.headers.cookie);
    req.resume().on("end", () => res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: `failed at ${AN}`, counts: { opd_rows: 3 }, held })));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const exec = () => new Promise((resolve) => {
    let text = "";
    const child = spawn(process.execPath, [fileURLToPath(new URL("./ar-sync-daily.mjs", import.meta.url))], {
      env: { ...process.env, AUTH_SECRET: secret, AR_SYNC_URL: `http://127.0.0.1:${server.address().port}` },
    });
    for (const s of [child.stdout, child.stderr]) s.on("data", (c) => (text += c));
    child.on("close", (code) => resolve([code, text]));
  });
  const results = [await exec(), await exec()];
  server.closeAllConnections();
  server.close();
  for (const [code, text] of results) {
    assert.equal(code, 1, text);
    assert.ok(text.includes('ar-sync 500 {"opd_rows":3,"held":205}'), text);
    for (const hidden of [AN, secret, "session-token", "eyJ", ...cookies]) assert.ok(!text.includes(hidden));
  }
  assert.equal(new Set(cookies).size, 2);
  assert.ok(cookies.every((c) => c.includes("authjs.session-token=") && c.includes("__Secure-authjs.session-token=")));
});
