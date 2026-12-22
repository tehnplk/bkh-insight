// รัน: node --test src/app/api/opd/wait-board/route.test.mjs
// เรียก route จริงกับฐานจำลองและ fetch จำลอง ไม่ต่อฐานและไม่ยิงเน็ต: fetch ถูกแทนก่อน import route และทุก URL ต้องเป็นปลายทางจำลอง
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import net from "node:net";
import { beforeEach, test } from "node:test";
import ts from "typescript";

net.Socket.prototype.connect = () => assert.fail("เทสต์ห้ามต่อเน็ต");
const URL_ = "https://board.test/api/data";
globalThis.fetch = async (url, init = {}) => {
  assert.ok(url === URL_ || (t.noEnv && url.startsWith("https://datacenter.plkhealth.go.th/")), `URL ไม่คาดคิด: ${url}`);
  const method = init.method ?? "GET";
  assert.ok(method === "GET" || method === "POST", method);
  assert.ok(init.signal instanceof AbortSignal);
  t.events.push(method);
  return method === "GET" ? t.onGet() : t.onPost(init);
};

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.t.session;"),
  "@/lib/db": stub(`
    export class InsightBusyError extends Error {}
    export const escapeLike = null, insightTransaction = null;
    export const hisQuery = async (sql, params) => (sql.includes("opdconfig") ? [{ hospitalcode: globalThis.t.hcode }] : sql.startsWith("SELECT spclty AS code") ? globalThis.t.deps() : globalThis.t.his(params));
    export const insightQuery = async (sql, params) => globalThis.t.read(sql, params);
    export const insightExecute = async (sql, params) => globalThis.t.read(sql, params);
    export const insightExclusive = async (key, ms, fn) => {
      if (globalThis.t.locked) throw new InsightBusyError(key);
      globalThis.t.locked = true;
      try { return await fn({ query: async (sql, params) => globalThis.t.query(sql, params) }); } finally { globalThis.t.locked = false; }
    };`),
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
const { GET, POST } = await import("./route.ts");
const { dayBefore } = await import("./wait-board.ts");
const { todayIso } = await import("@/lib/thai-date");
const schedule = await import("./schedule/route.ts");
const { startRunner, tick } = await import("./schedule/runner.ts");
const { register } = await import("../../../../instrumentation.ts");

const TODAY = todayIso();
const DAY = dayBefore(TODAY);
const raw = (n, opd_code = "01") => ({ opd_code, opd_name: "ทั่วไป", grp: "A1", patient_count: n, ws_n: 1, ws_sum: "600", wd_n: 1, wd_sum: "1200", wdr_n: 0, wdr_sum: "0" });
const missingTable = () => { throw Object.assign(new Error("no table"), { code: "42P01" }); };
let t;
beforeEach(() => {
  process.env.PLK_OPD_WAIT_URL = URL_;
  t = globalThis.t = {
    session: { user: { name: "ผู้ดูแล", role: "admin" } }, // super user: ไม่มี userId
    hcode: "11253",
    events: [],
    logs: [],
    his: () => [raw(5)],
    history: () => [],
    deps: () => [{ code: "01", name: "ทั่วไป" }],
    schedule: null, // null = ยังไม่รัน migration
    read(sql, p) {
      if (sql.includes("WHERE run_key = $1")) return t.logs.filter((l) => l.run_key === p[0]);
      if (!sql.includes("opd_wait_schedule")) return t.history();
      if (!t.schedule) missingTable();
      if (sql.startsWith("SELECT")) return [t.schedule];
      if (sql.includes("last_error")) return void Object.assign(t.schedule, { last_error: p[0] });
      if (p[5] !== t.schedule.updated_at) return [];
      Object.assign(t.schedule, { enabled: p[0], rounds: JSON.parse(p[1]), skip: p[2], skip_weekend: p[3], updated_by: p[4] });
      return [{ id: 1 }];
    },
    query(sql, p) {
      if (sql.startsWith("INSERT")) {
        assert.equal(sql.includes("run_key"), p.length === 8); // ส่งเองไม่แตะคอลัมน์ใหม่ จึงใช้ได้ก่อนรัน migration
        if (p[7] && t.logs.some((l) => l.run_key === p[7])) return [];
        t.events.push("INSERT");
        t.logs.push({ date: p[0], hospcode: p[1], rows_n: p[2], patients_n: p[3], payload: JSON.parse(p[4]), by: p[5], user: p[6], run_key: p[7] ?? null, status: "pending" });
        return [{ id: "1" }];
      }
      t.events.push("UPDATE");
      Object.assign(t.logs.at(-1), { status: p[1], http_status: p[2], response: p[3] });
      return [];
    },
    onGet: () => Response.json({ rows: [] }),
    onPost: () => Response.json({ ok: true }),
  };
});

const get = async (date) => {
  const res = await GET({ nextUrl: new URL(`http://x/api${date === undefined ? "" : `?date=${date}`}`) });
  return { status: res.status, body: await res.json() };
};
const post = async (body) => {
  const res = await POST(new Request("http://x/api", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
/** ดูหน้าแล้วกดส่งตามที่เห็น */
const viewAndPost = async (date = DAY) => {
  const { body } = await get(date);
  t.events.length = 0;
  return post({ date, fingerprint: body.fingerprint });
};
const FP = "0".repeat(64);

test("ไม่ login = 401 ; ไม่ใช่ admin ดูได้แต่ส่งไม่ได้ (403)", async () => {
  t.session = null;
  assert.equal((await get(DAY)).status, 401);
  assert.equal((await post({ date: DAY, fingerprint: FP })).status, 401);
  t.session = { user: { name: "ก", role: "user", userId: "7" } };
  const g = await get(DAY);
  assert.equal(g.status, 200);
  assert.equal(g.body.can_send, false);
  assert.match(g.body.reason, /ผู้ดูแลระบบ/);
  assert.equal((await post({ date: DAY, fingerprint: g.body.fingerprint })).status, 403);
  assert.ok(!t.events.includes("POST"));
});

test("GET: ค่าเริ่มต้นเมื่อวาน, วันที่ผิดหรืออนาคต 400, วันนี้ดูและส่งได้", async () => {
  const g = await get();
  assert.equal(g.body.date, DAY);
  assert.equal(g.body.can_send, true);
  assert.equal(g.body.reason, null);
  assert.equal(g.body.rows.length, 8);
  for (const d of ["2026-02-30", "", "9999-01-01"]) assert.equal((await get(d)).status, 400, d);
  const now = await get(TODAY);
  assert.equal(now.body.can_send, true);
  assert.equal(now.body.reason, null);
});

test("ส่งสำเร็จ: บันทึก pending ก่อนส่ง แล้วบันทึกผล ; ส่งทั้งวันในคำขอเดียว", async () => {
  t.onPost = (init) => {
    assert.equal(t.logs[0].status, "pending");
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(init.body), t.logs[0].payload);
    return new Response(`ok\0${"x".repeat(5000)}`, { status: 201 });
  };
  const r = await viewAndPost();
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "sent");
  assert.deepEqual(t.events, ["INSERT", "POST", "UPDATE"]);
  const [log] = t.logs;
  assert.deepEqual([log.date, log.hospcode, log.rows_n, log.patients_n, log.by, log.user, log.status, log.http_status], [DAY, "11253", 8, 5, "ผู้ดูแล", null, "sent", 201]);
  assert.equal(log.response.length, 2000);
  assert.ok(!log.response.includes("\0"));
});

test("skip บางแผนก: fingerprint ของทั้งวัน แต่ส่งและบันทึกเฉพาะแผนกที่เลือก ; รหัสที่วันนั้นไม่มีไม่เป็น error", async () => {
  t.his = () => [raw(5), raw(7, "02"), raw(9, "03")];
  const { body } = await get(DAY);
  assert.equal(body.rows.length, 24);
  let sent;
  t.onPost = (init) => { sent = JSON.parse(init.body); return Response.json({}); };
  const r = await post({ date: DAY, fingerprint: body.fingerprint, skip: ["02", "88"] });
  assert.equal(r.status, 200);
  assert.deepEqual([...new Set(sent.map((x) => x.opd_code))], ["01", "03"]);
  assert.deepEqual([t.logs[0].rows_n, t.logs[0].patients_n], [16, 14]);
  assert.deepEqual(t.logs[0].payload, sent);
  // แผนกที่ไม่ส่งเปลี่ยนใน HOSxP ก็ยัง 409 เพราะผู้ใช้เห็นทั้งวัน
  t.his = () => [raw(5), raw(8, "02"), raw(9, "03")];
  assert.equal((await post({ date: DAY, fingerprint: body.fingerprint, skip: ["02"] })).status, 409);
});

test("skip ทุกแผนก หรือ skip ผิดรูปแบบ = 400 ไม่ส่ง ไม่บันทึก", async () => {
  const { body } = await get(DAY);
  t.events.length = 0;
  for (const skip of [["01"], "01", null, [1], ["0;1"], Array(201).fill("02")]) {
    assert.equal((await post({ date: DAY, fingerprint: body.fingerprint, skip })).status, 400, JSON.stringify(skip));
  }
  assert.deepEqual(t.events, []);
});

test("วันอนาคต วันที่ผิด fingerprint ผิดรูป หรือ body เสีย = 400 ไม่ส่ง", async () => {
  for (const b of [{ date: "9999-01-01", fingerprint: FP }, { date: "2026-02-30", fingerprint: FP }, { date: DAY }, { date: DAY, fingerprint: "x" }, "{", "null"]) {
    assert.equal((await post(b)).status, 400, JSON.stringify(b));
  }
  assert.deepEqual(t.events, []);
});

test("HOSxP เปลี่ยนหลังผู้ใช้ดู = 409 ; ไม่มีผู้ป่วย = 400 ; ไม่ส่งและไม่บันทึก", async () => {
  const { body } = await get(DAY);
  t.events.length = 0;
  t.his = () => [raw(6)];
  assert.equal((await post({ date: DAY, fingerprint: body.fingerprint })).status, 409);
  t.his = () => [];
  assert.equal((await post({ date: DAY, fingerprint: body.fingerprint })).status, 400);
  assert.match((await get(DAY)).body.reason, /ไม่มีข้อมูลผู้ป่วย/);
  assert.ok(!t.events.includes("POST") && !t.logs.length);
});

test("ไม่ตั้ง env หรือไม่ใช่ https = ปิดการส่ง แต่ดูได้", async () => {
  t.noEnv = true;
  for (const v of [undefined, "", "http://board.test/api/data", "ไม่ใช่ url"]) {
    if (v === undefined) delete process.env.PLK_OPD_WAIT_URL;
    else process.env.PLK_OPD_WAIT_URL = v;
    const g = await get(DAY);
    assert.equal(g.body.can_send, false);
    assert.match(g.body.reason, /PLK_OPD_WAIT_URL/);
    assert.equal(g.body.target, null);
    assert.ok(g.body.board);
    assert.equal((await post({ date: DAY, fingerprint: g.body.fingerprint })).status, 503);
  }
  assert.ok(!t.events.includes("POST") && !t.logs.length);
});

test("จังหวัดตอบ 4xx/5xx/3xx = ไม่รับ บันทึก rejected ไม่ส่งซ้ำ", async () => {
  for (const status of [400, 500, 302]) {
    t.logs.length = 0;
    t.onPost = () => new Response("bad", { status });
    const r = await viewAndPost();
    assert.equal(r.status, 502);
    assert.equal(r.body.status, "rejected");
    assert.match(r.body.error, new RegExp(`HTTP ${status}`));
    assert.equal(/ตรวจกระดาน/.test(r.body.error), status === 500);
    assert.deepEqual([t.logs[0].status, t.logs[0].http_status, t.logs[0].response], ["rejected", status, "bad"]);
    assert.equal(t.events.filter((e) => e === "POST").length, 1);
  }
});

test("timeout หรือเน็ตหลุด = ไม่ทราบผล บอกให้ตรวจกระดาน ไม่ส่งซ้ำเอง", async () => {
  for (const [err, why] of [
    [new DOMException("x", "TimeoutError"), /30 วินาที/],
    [Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }), /ECONNRESET/],
  ]) {
    t.logs.length = 0;
    t.onPost = () => { throw err; };
    const r = await viewAndPost();
    assert.equal(r.status, 504);
    assert.equal(r.body.status, "unknown");
    assert.match(r.body.error, /ตรวจกระดานก่อนส่งซ้ำ/);
    assert.match(t.logs[0].response, why);
    assert.equal(t.logs[0].status, "unknown");
    assert.equal(t.events.filter((e) => e === "POST").length, 1);
  }
});

test("บันทึกผลไม่ได้หลังส่ง: ยังบอกผลจริงของจังหวัด", async () => {
  const query = t.query;
  t.query = (sql, p) => { if (sql.startsWith("UPDATE")) throw new Error("lost"); return query(sql, p); };
  const r = await viewAndPost();
  assert.equal(r.status, 200);
  assert.match(r.body.note, /บันทึกผล/);
  assert.equal(t.logs[0].status, "pending");
});

test("บันทึกก่อนส่งไม่ได้ (รวมยังไม่รัน migration) = ไม่ส่ง ; GET ยังดูได้", async () => {
  t.history = missingTable;
  t.query = missingTable;
  const g = await get(DAY);
  assert.equal(g.status, 200);
  assert.equal(g.body.history, null);
  assert.equal(g.body.can_send, false);
  assert.match(g.body.reason, /migration/);
  const r = await post({ date: DAY, fingerprint: g.body.fingerprint });
  assert.equal(r.status, 503);
  t.query = () => { throw new Error("db down"); };
  assert.match((await post({ date: DAY, fingerprint: g.body.fingerprint })).body.error, /ยังไม่ได้ส่ง/);
  assert.ok(!t.events.includes("POST"));
});

test("กดซ้อน: คำขอที่สอง 409 ส่งครั้งเดียว", async () => {
  const { body } = await get(DAY);
  t.events.length = 0;
  const both = await Promise.all([1, 2].map(() => post({ date: DAY, fingerprint: body.fingerprint })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(t.events.filter((e) => e === "POST").length, 1);
});

test("กระดานโหลดไม่ได้หรือรูปแบบเปลี่ยน ไม่ทำให้หน้าล้ม", async () => {
  for (const [onGet, why] of [
    [() => { throw new DOMException("x", "TimeoutError"); }, /10 วินาที/],
    [() => new Response("x", { status: 503 }), /HTTP 503/],
    [() => Response.json({ data: [] }), /รูปแบบ/],
    [() => new Response("<html>"), /./],
  ]) {
    t.onGet = onGet;
    const g = await get(DAY);
    assert.equal(g.status, 200);
    assert.equal(g.body.board, null);
    assert.match(g.body.board_error, why);
    assert.equal(g.body.can_send, true);
  }
});

test("รหัสหน่วยบริการไม่ใช่ 5 หลัก = ไม่ส่ง", async () => {
  t.hcode = null;
  const g = await get(DAY);
  assert.equal(g.body.can_send, false);
  assert.equal((await post({ date: DAY, fingerprint: g.body.fingerprint })).status, 500);
  assert.ok(!t.events.includes("POST"));
});

test("ส่งเองของวันนี้: ใช้ตัวเลขล่าสุดตอนส่ง แม้เปลี่ยนจากที่แสดง", async () => {
  const { body } = await get(TODAY);
  t.his = () => [raw(9)];
  const r = await post({ date: TODAY, fingerprint: body.fingerprint });
  assert.equal(r.status, 200);
  assert.deepEqual([t.logs[0].date, t.logs[0].patients_n, t.logs[0].run_key], [TODAY, 9, null]);
});

/* ---------- รอบอัตโนมัติ ---------- */

const th = (s) => Date.parse(`${s.replace(" ", "T")}:00+07:00`);
const UPDATED = "2026-12-14 10:00:00.123456+07";
const setSchedule = (o = {}) => (t.schedule = {
  enabled: true, rounds: [{ time: "06:00", target: "yesterday" }], skip: [], skip_weekend: false,
  updated_by: "ผู้ดูแล", updated_at: UPDATED, updated_ms: th("2026-12-14 10:00"), last_error: null, last_error_at: null, ...o,
});
const posts = () => t.events.filter((e) => e === "POST").length;

test("รอบอัตโนมัติ: ส่งครั้งเดียวต่อรอบ รันซ้ำไม่ส่ง ; แผนกที่ไม่ส่งใช้ของรอบ", async () => {
  setSchedule({ skip: ["02"], last_error: "เก่า" });
  t.his = ([date]) => { assert.equal(date, "2026-12-14"); return [raw(5), raw(7, "02")]; };
  await tick(th("2026-12-15 05:59"));
  assert.equal(posts(), 0);
  for (const at of ["06:00", "06:01", "07:00"]) await tick(th(`2026-12-15 ${at}`));
  assert.deepEqual(t.events, ["INSERT", "POST", "UPDATE"]);
  const [log] = t.logs;
  assert.deepEqual([log.date, log.run_key, log.by, log.user, log.patients_n, log.status], ["2026-12-14", "2026-12-15 06:00", "ระบบส่งอัตโนมัติ", null, 5, "sent"]);
  assert.equal(t.schedule.last_error, null);
});

test("รอบอัตโนมัติ: ไม่ทำอะไรเมื่อปิด ไม่มีปลายทาง ยังไม่รัน migration เกิน 60 นาที หรือเพิ่งแก้ตั้งค่า", async () => {
  const now = th("2026-12-15 06:30");
  t.his = () => assert.fail("ห้ามอ่าน HOSxP");
  await tick(now); // ยังไม่มีตาราง
  setSchedule({ enabled: false });
  await tick(now);
  setSchedule({ updated_ms: th("2026-12-15 06:10") });
  await tick(now);
  setSchedule();
  await tick(th("2026-12-15 07:01"));
  delete process.env.PLK_OPD_WAIT_URL;
  await tick(now);
  assert.deepEqual([t.events, t.logs, t.schedule.last_error], [[], [], null]);
});

test("รอบอัตโนมัติ: HOSxP ล้ม ไม่มีข้อมูล หรือมีคนส่งอยู่ = เก็บ error แล้วลองใหม่จนส่งได้", async () => {
  setSchedule();
  t.his = () => { throw new Error("his down"); };
  await tick(th("2026-12-15 06:00"));
  assert.match(t.schedule.last_error, /รอบ 06:00 น\.: ยังไม่ได้ส่ง: his down/);
  t.his = () => [];
  await tick(th("2026-12-15 06:01"));
  assert.match(t.schedule.last_error, /ไม่มีข้อมูลผู้ป่วย/);
  t.his = () => [raw(5)];
  t.locked = true;
  await tick(th("2026-12-15 06:02"));
  assert.match(t.schedule.last_error, /ทำอยู่/);
  t.locked = false;
  assert.equal(posts(), 0);
  assert.equal(t.logs.length, 0);
  await tick(th("2026-12-15 06:03"));
  assert.equal(posts(), 1);
  assert.equal(t.schedule.last_error, null);
});

test("รอบอัตโนมัติ: ไม่ทราบผล จังหวัดไม่รับ หรือบันทึกผลไม่ได้ = ไม่ส่งซ้ำ แต่แสดง error", async () => {
  const query = t.query;
  for (const [set, why] of [
    [() => (t.onPost = () => { throw new DOMException("x", "TimeoutError"); }), /ไม่ทราบผล/],
    [() => (t.onPost = () => new Response("bad", { status: 500 })), /HTTP 500/],
    [() => { t.onPost = () => { throw new TypeError("x"); }; t.query = (sql, p) => { if (sql.startsWith("UPDATE")) throw new Error("lost"); return query(sql, p); }; }, /ไม่ทราบผล/],
  ]) {
    setSchedule();
    t.logs.length = t.events.length = 0;
    set();
    for (const at of ["06:00", "06:01", "06:59"]) await tick(th(`2026-12-15 ${at}`));
    assert.equal(posts(), 1);
    assert.match(t.schedule.last_error, why);
  }
});

test("รอบอัตโนมัติ: สองโปรเซสพร้อมกันส่งครั้งเดียว ทั้งชน lock และชน unique", async () => {
  setSchedule();
  const now = th("2026-12-15 06:00");
  await Promise.all([tick(now), tick(now)]);
  assert.equal(posts(), 1);
  // โปรเซสที่สองตรวจ run_key ก่อนโปรเซสแรกบันทึก แล้วได้ lock ทีหลัง
  t.schedule.last_error = null;
  const read = t.read;
  t.read = (sql, p) => (sql.includes("WHERE run_key") ? [] : read(sql, p));
  await tick(now);
  assert.equal(posts(), 1);
  assert.equal(t.logs.length, 1);
  assert.equal(t.schedule.last_error, null);
});

const put = async (body) => {
  const res = await schedule.PUT(new Request("http://x/api", { method: "PUT", body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const BODY = { enabled: true, rounds: [{ time: "20:00", target: "today" }, { time: "06:00", target: "yesterday" }], skip: ["02"], skip_weekend: true, updated_at: UPDATED };

test("PUT ตั้งเวลา: 401/403/400/409/503 ไม่เขียน ; บันทึกได้เรียงรอบและลงชื่อผู้แก้", async () => {
  setSchedule({ enabled: false });
  const before = structuredClone(t.schedule);
  t.session = null;
  assert.equal((await put(BODY)).status, 401);
  t.session = { user: { name: "ก", role: "user", userId: "7" } };
  assert.equal((await put(BODY)).status, 403);
  t.session = { user: { name: "ข", role: "admin", userId: "8" } };
  for (const b of [null, { ...BODY, rounds: [{ time: "01:00", target: "today" }] }, { ...BODY, skip: undefined }, { ...BODY, skip: ["0;1"] }, { ...BODY, updated_at: undefined }, { ...BODY, updated_at: "x" }]) {
    assert.equal((await put(b)).status, 400, JSON.stringify(b));
  }
  assert.equal((await put({ ...BODY, updated_at: "2026-12-14 09:00:00+07" })).status, 409);
  assert.deepEqual(t.schedule, before);
  assert.equal((await put(BODY)).status, 200);
  assert.deepEqual(t.schedule.rounds.map((r) => r.time), ["06:00", "20:00"]);
  assert.deepEqual([t.schedule.enabled, t.schedule.skip, t.schedule.skip_weekend, t.schedule.updated_by], [true, ["02"], true, "ข"]);
  t.schedule = null;
  const r = await put(BODY);
  assert.equal(r.status, 503);
  assert.match(r.body.error, /202612142000/);
});

test("GET ตั้งเวลา: ทุกคนที่ login ดูได้ ; HOSxP ล่มหรือยังไม่รัน migration ไม่ทำให้หน้าล้ม", async () => {
  const read = async () => { const res = await schedule.GET(); return { status: res.status, body: await res.json() }; };
  t.session = null;
  assert.equal((await read()).status, 401);
  t.session = { user: { name: "ก", role: "user", userId: "7" } };
  let g = await read();
  assert.equal(g.status, 200);
  assert.deepEqual([g.body.schedule, g.body.next, g.body.can_edit], [null, null, false]);
  assert.match(g.body.error, /migration/);
  setSchedule();
  t.deps = () => { throw new Error("his down"); };
  delete process.env.PLK_OPD_WAIT_URL;
  g = await read();
  assert.match(g.body.next.run_key, / 06:00$/);
  assert.equal(g.body.departments, null);
  assert.match(g.body.target_error, /PLK_OPD_WAIT_URL/);
});

test("register: เฉพาะ nodejs + production นอก next build ; เรียกซ้ำได้ timer เดียวที่ไม่ค้าง process", async () => {
  const env = { ...process.env };
  try {
    for (const [runtime, node, phase] of [["nodejs", "development", ""], ["edge", "production", ""], ["nodejs", "production", "phase-production-build"]]) {
      Object.assign(process.env, { NEXT_RUNTIME: runtime, NODE_ENV: node, NEXT_PHASE: phase });
      await register();
      assert.equal(globalThis.__opdWaitTimer, undefined);
    }
    process.env.NEXT_PHASE = "phase-production-server";
    await register();
    const timer = globalThis.__opdWaitTimer;
    assert.equal(timer.hasRef(), false);
    assert.equal(globalThis.__opdWaitMophTimer.hasRef(), false);
    await register();
    startRunner();
    assert.equal(globalThis.__opdWaitTimer, timer);
  } finally {
    for (const k of ["__opdWaitTimer", "__opdWaitMophTimer"]) {
      clearInterval(globalThis[k]);
      delete globalThis[k];
    }
    for (const k of ["NEXT_RUNTIME", "NODE_ENV", "NEXT_PHASE"]) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  }
});
