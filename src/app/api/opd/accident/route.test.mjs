// รัน: node --test src/app/api/opd/accident/
// เรียก route จริงกับฐานจำลองและ fetch จำลอง: ปลายทางเป็นระบบจริงเท่านั้น จึงห้ามยิงเน็ต fetch ถูกแทนก่อน import route
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import net from "node:net";
import { afterEach, beforeEach, mock, test } from "node:test";
import ts from "typescript";

net.Socket.prototype.connect = () => assert.fail("เทสต์ห้ามต่อเน็ต");
const BASE = "https://accident.plkhealth.go.th/api";
const TOKEN = "TOKEN-abc-xyz";
globalThis.fetch = async (url, init) => {
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "manual");
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers["Content-Type"], "application/json; charset=utf-8");
  const body = JSON.parse(init.body);
  if (url === `${BASE}/sync-log`) {
    assert.equal(init.headers.Authorization, undefined);
    t.sync.push(body);
    return t.onSync();
  }
  assert.equal(url, `${BASE}/patient`);
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(t.busy, false, "ต้องส่งทีละราย");
  t.busy = true;
  await new Promise(setImmediate);
  t.busy = false;
  t.sent.push(body);
  return t.onSend(body, t.sent.length);
};

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.t.session;"),
  "@/lib/db": stub(`
    export class InsightBusyError extends Error {}
    export const escapeLike = null, insightTransaction = null, insightExecute = null;
    export const hisQuery = async (sql, params) => globalThis.t.his(sql, params);
    export const insightQuery = async (sql, params) => globalThis.t.query(sql, params);
    export const insightExclusive = async (key, ms, fn) => {
      if (globalThis.t.locked) throw new InsightBusyError(key);
      globalThis.t.locked = true;
      try { return await fn({ query: insightQuery }); } finally { globalThis.t.locked = false; }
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
const settings = await import("./schedule/route.ts");
const { tick } = await import("./runner.ts");
const { REFUSED, TOO_LONG } = await import("./job.ts");
const { safeMessage, tokenConfig } = await import("./send.ts");
const { CASES_SQL, MISSING_V_SQL, dueRun, missingOf, nextRun, overwrites, payloadOf, settingsError, tooLong, windowOf } = await import("./accident.ts");

const CID = "1650100123456";
const row = (i, o = {}) => ({
  hoscode: "11251", hosname: "รพ.ทดสอบ", hn: `00012${i}`, cid: `${1650100123456 + i}`, patient_name: "นายสมชาย ใจกล้า", vn: `69122210000${i}`, visit_date: "2026-12-22", visit_time: "08:00:00",
  sex: "ชาย", age: 30, house_no: "12/3", moo: "4", road: " ", tumbon: "บางกระทุ่ม", amphoe: "บางกระทุ่ม", changwat: "พิษณุโลก",
  cc: "cc: รถล้มหัวแตก", triage: "Urgent", status: "กลับบ้าน", pdx: "S010-Open wound of scalp", ext_dx: null, dx_list: "S010 | V299", source: "auto", alcohol: 0, ...o,
});
const created = () => Response.json({ ok: true }, { status: 201 });
const at = (iso) => Date.parse(`${iso}:00+07:00`);
const logged = [];
console.error = (...a) => logged.push(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(" "));

let t;
beforeEach(() => {
  process.env.PLK_ACCIDENT_TOKEN = TOKEN;
  logged.length = 0;
  mock.timers.enable({ apis: ["Date"], now: at("2026-12-23T10:20") });
  t = globalThis.t = {
    session: { user: { name: "ผู้ดูแล", role: "admin" } }, // super user: ไม่มี userId
    rows: [row(0), row(1), row(2)], noV: () => [], noVReads: [], sent: [], sync: [], runs: [], db: [], locked: false, busy: false,
    onSend: created, onSync: created,
    schedule: { enabled: true, start_date: "2026-12-22", end_date: null, off_reason: null, updated_by: null, updated_at: "2026-12-22 09:00:00.123456+07", last_at: null, last_ms: null },
    his(sql, params) {
      if (sql === MISSING_V_SQL) {
        t.noVReads.push(params);
        return t.noV();
      }
      if (sql.includes("FROM ovst v")) {
        assert.equal(sql, CASES_SQL);
        t.range = params;
        return t.rows;
      }
      return [{ hoscode: "11251", hosname: "รพ.ทดสอบ" }];
    },
    query(sql, p) {
      if (t.schedule === null) throw Object.assign(new Error("no table"), { code: "42P01" });
      t.db.push([sql, p]);
      if (sql.startsWith("SELECT s.enabled")) return [structuredClone(t.schedule)];
      if (sql.startsWith("SELECT DISTINCT")) return t.last ?? [];
      if (sql.startsWith("SELECT s.id")) return [];
      if (sql.startsWith("UPDATE opd_accident_schedule SET enabled = false")) {
        Object.assign(t.schedule, { enabled: false, off_reason: p[0] });
        return [];
      }
      if (sql.startsWith("UPDATE opd_accident_schedule")) {
        if (p[4] !== t.schedule.updated_at) return [];
        Object.assign(t.schedule, { enabled: p[0], start_date: p[1], end_date: p[2], updated_by: p[3] });
        return [{ id: 1 }];
      }
      if (sql.startsWith("INSERT INTO opd_accident_send (")) {
        const [auto, start, end, by, user] = p;
        t.runs.push({ auto, start, end, by, user, status: "pending", rows: [] });
        if (auto) t.schedule.last_ms = Date.now();
        return [{ id: String(t.runs.length) }];
      }
      const run = t.runs[p[0] - 1];
      if (sql.startsWith("INSERT INTO opd_accident_send_row")) run.rows.push({ vn: p[1], day: p[2], result: p[3], http: p[4], message: p[5] });
      else if (sql.includes("total_n")) run.total = p[1];
      else if (sql.includes("finished_at")) Object.assign(run, { status: p[1], message: p[2], sync: p[3] });
      else assert.fail(sql);
      return [];
    },
  };
});
afterEach(() => mock.timers.reset());

const post = (body = { start: "2026-12-22", end: "2026-12-23" }) => POST(new Request("http://x/", { method: "POST", body: JSON.stringify(body) }));
const put = (o = {}) => settings.PUT(new Request("http://x/", { method: "PUT", body: JSON.stringify({ enabled: true, start_date: "2026-12-22", end_date: null, updated_at: t.schedule?.updated_at, ...o }) }));
const get = (qs = "") => GET({ nextUrl: new URL(`http://x/?start=2026-12-22&end=2026-12-23${qs}`) });
const allDb = () => JSON.stringify([t.db, t.runs]) + logged.join("\n");

test("SQL: ช่วงวันที่ 2 param และ \\r\\n ถึง HOSxP เป็น backslash", () => {
  assert.equal(CASES_SQL.split("?").length - 1, 2);
  assert.ok(CASES_SQL.includes(String.raw`'[\r\n]'`));
  assert.ok(!CASES_SQL.includes(";"));
  assert.equal(MISSING_V_SQL.split("?").length - 1, 2);
});

test("ช่วงของรอบ: ทั้งช่วงตั้งแต่วันเริ่มถึงวันนี้หรือวันสิ้นสุด และ 7 วันหลังวันสิ้นสุด", () => {
  const open = { start_date: "2026-12-22", end_date: null };
  assert.equal(windowOf(open, "2026-12-21"), null);
  assert.deepEqual(windowOf(open, "2027-01-15"), { start: "2026-12-22", end: "2027-01-15" });
  const closed = { ...open, end_date: "2027-01-05" };
  assert.deepEqual(windowOf(closed, "2027-01-02"), { start: "2026-12-22", end: "2027-01-02" });
  assert.deepEqual(windowOf(closed, "2027-01-12"), { start: "2026-12-22", end: "2027-01-05" });
  assert.equal(windowOf(closed, "2027-01-13"), null);
  assert.equal(tooLong(windowOf(open, "2027-01-21")), false); // วันที่ 31
  assert.equal(tooLong(windowOf(open, "2027-01-22")), true);
});

test("ถึงเวลาส่ง: ชั่วโมงละรอบ รอบแรกทันทีที่เปิด", () => {
  const s = { ...t.schedule };
  const now = at("2026-12-23T10:20");
  assert.ok(dueRun(s, now));
  assert.equal(dueRun({ ...s, enabled: false }, now), null);
  assert.equal(dueRun({ ...s, last_ms: at("2026-12-23T10:01") }, now), null);
  assert.ok(dueRun({ ...s, last_ms: at("2026-12-23T09:59") }, now));
  assert.equal(nextRun({ ...s, last_ms: at("2026-12-23T10:01") }, now), "2026-12-23 11:00");
  assert.equal(nextRun({ ...s, start_date: "2026-12-29" }, now), "2026-12-29 00:00");
  assert.equal(nextRun({ ...s, last_ms: at("2027-01-21T23:01") }, at("2027-01-21T23:30")), null); // รอบถัดไปเกิน 31 วัน
});

test("ตรวจการตั้งค่า", () => {
  const now = at("2026-12-23T10:20");
  const e = (o) => settingsError({ enabled: true, start_date: "2026-12-22", end_date: null, ...o }, now);
  assert.equal(e(), null);
  assert.equal(e({ end_date: "2027-01-05" }), null);
  assert.equal(e({ end_date: "2027-01-21" }), null);
  assert.match(e({ end_date: "2027-01-22" }), /31 วัน/);
  assert.match(e({ start_date: "2026-12-21" }), /22 ธ.ค. 2569/);
  assert.match(e({ start_date: "2026-02-30" }), /วันเริ่ม/);
  assert.match(e({ end_date: "2026-12-21" }), /วันสิ้นสุด/);
  assert.match(e({ end_date: undefined }), /วันสิ้นสุด/);
  assert.match(e({ enabled: 1 }), /enabled/);
  assert.match(settingsError({ enabled: true, start_date: "2026-12-22", end_date: "2026-12-30" }, at("2027-01-07T00:00")), /ผ่านมาเกิน 7 วัน/);
  assert.match(settingsError({ enabled: true, start_date: "2026-12-22", end_date: null }, at("2027-01-22T00:00")), /31 วัน/);
  assert.equal(settingsError({ enabled: false, start_date: "2026-12-22", end_date: null }, at("2027-01-22T00:00")), null); // ปิดได้เสมอ
});

test("ช่องบังคับ payload และ visit ที่ถูกเขียนทับ", () => {
  assert.deepEqual(missingOf(row(0)), []);
  assert.deepEqual(missingOf(row(0, { cid: " ", visit_time: null })), ["เลขบัตรประชาชน", "เวลารับบริการ"]);
  const p = payloadOf({ ...row(0), extra: "x" });
  assert.equal(p.road, null);
  assert.equal(p.alcohol, 0);
  assert.equal(p.age, 30);
  assert.deepEqual(Object.keys(p).sort(), Object.keys(row(0)).sort());
  const same = { cid: CID };
  assert.deepEqual([...overwrites([row(0, same), row(1, same), row(2, { ...same, visit_date: "2026-12-23" }), row(3)])], [[row(0).vn, row(1).vn]]);
  assert.equal(overwrites([row(0, { cid: null }), row(1, { cid: null })]).size, 0); // ไม่ส่งทั้งคู่
});

test("ปิดข้อมูลผู้ป่วยและ token ใน error ของปลายทาง", () => {
  const c = row(0);
  const echo = JSON.stringify({ error: "invalid", token: TOKEN, got: payloadOf(c) });
  const ascii = echo.replace(/[^\x00-\x7f]/g, (x) => `\\u${x.charCodeAt(0).toString(16).padStart(4, "0")}`);
  for (const text of [echo, ascii, `${ascii} trailing`, `bad row: ${c.cid} ${c.patient_name} ${c.cc}`, `cid ${CID.slice(0, 9)} name สมชาย / ใจกล้า`, "other 9999999999999"]) {
    const out = safeMessage(text, c, TOKEN);
    for (const x of [TOKEN, CID, CID.slice(0, 9), "สมชาย", "ใจกล้า", "หัวแตก", "Open wound", "V299", c.hn, "9999999999999"]) assert.ok(!out.includes(x), `${x} ใน ${out}`);
  }
  assert.equal(safeMessage('{"error":"visit_date is required"}', c, TOKEN), '{"error":"visit_date is required"}');
  assert.equal(safeMessage("x y ".repeat(1000), c, TOKEN).length, 500);
  assert.equal(safeMessage("<html><title>502 Bad Gateway</title></html>", c, TOKEN), "(หน้า HTML: 502 Bad Gateway)");
});

test("token: ว่างหรือมีอักขระต้องห้าม = ปิดการส่ง", async () => {
  assert.match(tokenConfig({}).error, /PLK_ACCIDENT_TOKEN/);
  assert.match(tokenConfig({ PLK_ACCIDENT_TOKEN: "a b" }).error, /อักขระ/);
  assert.equal(tokenConfig({ PLK_ACCIDENT_TOKEN: ` ${TOKEN} ` }).token, TOKEN);
  process.env.PLK_ACCIDENT_TOKEN = "";
  assert.equal((await post()).status, 503);
  assert.equal((await put()).status, 503);
  assert.equal((await put({ enabled: false })).status, 200);
  t.schedule.enabled = true;
  await tick();
  assert.match((await (await get()).json()).summary.send.reason, /PLK_ACCIDENT_TOKEN/);
  assert.equal(t.sent.length + t.sync.length + t.runs.length, 0);
});

test("สิทธิ์: 401 ไม่มี session, 403 ไม่ใช่ admin, ดูได้ทุกคน", async () => {
  t.session = null;
  for (const r of [post(), put(), get(), settings.GET()]) assert.equal((await r).status, 401);
  t.session = { user: { name: "ผู้ใช้", role: "user", userId: "5" } };
  assert.equal((await post()).status, 403);
  assert.equal((await put()).status, 403);
  assert.equal((await (await get()).json()).summary.send, null);
  assert.equal((await (await settings.GET()).json()).can_edit, false);
  assert.equal(t.sent.length + t.runs.length, 0);
});

test("ส่งเอง: ตามลำดับทีละราย แจ้งจำนวนที่สำเร็จ ไม่เก็บข้อมูลผู้ป่วย", async () => {
  const body = await (await post()).json();
  assert.deepEqual(body, { status: "done", message: null, total_n: 3, sent_n: 3, failed_n: 0, skipped_n: 0 });
  assert.deepEqual(t.sent, t.rows.map(payloadOf));
  assert.deepEqual(t.range, ["2026-12-22", "2026-12-23"]);
  assert.deepEqual(t.sync, [{ hoscode: "11251", hosname: "รพ.ทดสอบ", num_pt_case: 3 }]);
  assert.deepEqual(t.runs[0], { auto: false, start: "2026-12-22", end: "2026-12-23", by: "ผู้ดูแล", user: null, status: "done", message: null, sync: true, total: 3, rows: t.rows.map((r) => ({ vn: r.vn, day: r.visit_date, result: "sent", http: 201, message: null })) });
});

test("400/500/timeout ทำรายถัดไป ; ขาดช่องบังคับ = ข้าม ; ไม่มีข้อมูลผู้ป่วยในฐานหรือ log", async () => {
  t.rows = [row(0), row(1), row(2), row(3, { cid: "" }), row(4)];
  t.onSend = (b, n) => {
    if (n === 1) return Response.json({ error: `bad ${b.cid} ${b.patient_name}`, row: b }, { status: 400 });
    if (n === 2) return new Response("<html><title>500</title></html>", { status: 500 });
    if (n === 3) throw Object.assign(new Error("x"), { name: "TimeoutError" });
    return created();
  };
  const body = await (await post()).json();
  assert.deepEqual([body.status, body.sent_n, body.failed_n, body.skipped_n], ["done", 1, 3, 1]);
  assert.deepEqual(t.runs[0].rows.map((r) => [r.result, r.http]), [["failed", 400], ["failed", 500], ["failed", null], ["skipped", null], ["sent", 201]]);
  assert.equal(t.runs[0].rows[2].message, "ไม่ตอบภายใน 15 วินาที");
  assert.equal(t.runs[0].rows[3].message, "ไม่มีเลขบัตรประชาชน");
  assert.equal(t.sent.length, 4);
  assert.equal(t.sync[0].num_pt_case, 1);
  for (const x of [CID, "สมชาย", "ใจกล้า", "หัวแตก", TOKEN]) assert.ok(!allDb().includes(x), x);
});

test("401: หยุดทั้งรอบ ปิดอัตโนมัติพร้อมเหตุผล ไม่แจ้งจำนวน", async () => {
  t.onSend = (b, n) => (n === 2 ? Response.json({ error: "Unauthorized" }, { status: 401 }) : created());
  await tick();
  assert.equal(t.sent.length, 2);
  assert.equal(t.sync.length, 0);
  assert.equal(t.schedule.enabled, false);
  assert.equal(t.schedule.off_reason, REFUSED);
  assert.deepEqual([t.runs[0].status, t.runs[0].message, t.runs[0].rows.length], ["stopped", REFUSED, 2]);
  assert.equal((await (await settings.GET()).json()).schedule.off_reason, REFUSED);
  mock.timers.setTime(at("2026-12-23T11:00"));
  await tick();
  assert.equal(t.runs.length, 1);
});

test("อัตโนมัติ: ส่งทั้งช่วงทุกชั่วโมง 0 รายก็แจ้ง 0", async () => {
  t.rows = [];
  await tick();
  await tick(); // ชั่วโมงเดิม
  assert.equal(t.runs.length, 1);
  assert.equal(t.sync[0].num_pt_case, 0);
  mock.timers.setTime(at("2027-01-21T11:00"));
  await tick();
  assert.deepEqual(t.range, ["2026-12-22", "2027-01-21"]);
  assert.equal(t.runs[1].auto, true);
  assert.equal(t.runs[1].by, "ระบบส่งอัตโนมัติ");
});

test("อัตโนมัติ: ช่วงเกิน 31 วัน = ปิดเองพร้อมเหตุผล ไม่ส่ง", async () => {
  mock.timers.setTime(at("2027-01-22T00:00"));
  await tick();
  assert.equal(t.schedule.enabled, false);
  assert.equal(t.schedule.off_reason, TOO_LONG);
  assert.equal(t.sent.length + t.sync.length + t.runs.length, 0);
});

test("อัตโนมัติ: ปิดระหว่างรอบ = หยุดก่อนรายถัดไป ไม่แจ้งจำนวน", async () => {
  t.onSend = () => {
    t.schedule.enabled = false;
    return created();
  };
  await tick();
  assert.equal(t.sent.length, 1);
  assert.equal(t.sync.length, 0);
  assert.equal(t.runs[0].status, "stopped");
});

test("ใกล้หมดเวลาของรอบ = หยุดก่อนครบ ไม่แจ้งจำนวน", async () => {
  t.onSend = () => {
    mock.timers.setTime(Date.now() + 570_000);
    return created();
  };
  const body = await (await post()).json();
  assert.deepEqual([body.status, t.sent.length, t.sync.length], ["stopped", 1, 0]);
});

test("รอบซ้อนกันไม่ได้", async () => {
  t.locked = true;
  assert.equal((await post()).status, 409);
  await tick();
  assert.equal(t.runs.length + t.sent.length, 0);
});

test("HOSxP ล่ม: บันทึกรอบ ไม่ส่ง ไม่ลองซ้ำทุกนาที ; sync-log ไม่สำเร็จไม่เปลี่ยนผลราย", async () => {
  const his = t.his;
  t.his = () => { throw new Error("ECONNREFUSED"); };
  await tick();
  await tick();
  assert.deepEqual([t.runs.length, t.runs[0].status, t.sent.length, t.sync.length], [1, "error", 0, 0]);
  t.his = his;
  t.onSync = () => new Response("no", { status: 500 });
  const body = await (await post()).json();
  assert.deepEqual([body.status, body.sent_n], ["done", 3]);
  assert.match(body.message, /HTTP 500 no/);
  assert.equal(t.runs[1].sync, false);
});

test("ช่วงของการส่งเอง: ไม่ก่อน 22 ธ.ค. 2569 ไม่เกิน 31 วัน", async () => {
  assert.equal((await post({ start: "2026-12-21", end: "2026-12-22" })).status, 400);
  assert.equal((await post({ start: "2026-12-22", end: "2027-01-22" })).status, 400);
  assert.equal((await post({ start: "2026-12-22" })).status, 400);
  assert.equal((await post(null)).status, 400);
  assert.equal(t.runs.length, 0);
});

test("ตั้งค่า: 409 เมื่อมีคนแก้ก่อน, 503 ก่อนรัน migration", async () => {
  assert.equal((await put({ end_date: "2027-01-05" })).status, 200);
  assert.equal(t.schedule.end_date, "2027-01-05");
  assert.equal((await put({ updated_at: "2026-12-22 09:00:00+07" })).status, 409);
  assert.equal((await put({ updated_at: "x" })).status, 400);
  t.schedule = null;
  assert.equal((await put({ updated_at: "2026-12-22 09:00:00+07" })).status, 503);
  assert.equal((await post()).status, 503);
  await tick();
  const page = await (await get()).json();
  assert.match(page.summary.send.reason, /migration/);
  assert.equal(page.total, 3); // ยังดูข้อมูลได้
  assert.equal(t.sent.length, 0);
});

test("ตาราง: ไม่มีเลขบัตรและอาการ ; กรอง เรียง facet และเตือน", async () => {
  t.rows = [row(0, { cid: CID }), row(1, { cid: CID, status: "ส่งต่อ" }), row(2, { visit_time: null })];
  t.last = [{ vn: row(0).vn, result: "failed", http_status: 400, message: "bad", sent_at: "2026-12-23 09:00:00+07" }];
  const text = await (await get()).text();
  for (const x of [CID, "หัวแตก", '"cid"', '"cc"']) assert.ok(!text.includes(x), x);
  const page = JSON.parse(text);
  assert.deepEqual(page.summary, { start: "2026-12-22", end: "2026-12-23", total: 3, missing: 1, overwritten: 1, send: { reason: null }, history_error: null, missing_v: [] });
  assert.equal(page.rows[0].overwritten_by, row(1).vn);
  const cf = (o) => `&cf=${encodeURIComponent(JSON.stringify(o))}`;
  assert.deepEqual((await (await get(cf({ result: ["failed"] }))).json()).rows.map((r) => r.vn), [row(0).vn]);
  assert.deepEqual((await (await get(cf({ status: ["ส่งต่อ"] }))).json()).rows.map((r) => r.vn), [row(1).vn]);
  assert.deepEqual((await (await get("&sort=vn&dir=desc")).json()).rows.map((r) => r.vn), [2, 1, 0].map((i) => row(i).vn));
  assert.deepEqual((await (await get("&facet=result")).json()).values.map((v) => [v.label, v.count]), [["ยังไม่ส่ง", 2], ["ไม่สำเร็จ", 1]]);
  assert.equal((await get("&sort=cid")).status, 400);
  assert.equal((await get("&format=xlsx")).status, 200);
});

test("ยังไม่มีรหัส V: อยู่ใน summary เท่านั้น ไม่นับ ไม่ส่ง ; อ่านไม่ได้ = null และตารางยังใช้ได้", async () => {
  const noV = { vn: "691222999999", hn: "0009999", patient_name: "นางไม่มี รหัสวี", visit_date: "2026-12-22", visit_time: "09:00:00", cc: "รถล้ม", status: "กลับบ้าน", dx_list: "S010" };
  t.noV = () => [noV];
  const page = await (await get()).json();
  assert.deepEqual([page.total, page.summary.total, page.summary.missing_v], [3, 3, [noV]]);
  assert.ok(page.rows.every((r) => r.vn !== noV.vn));
  assert.deepEqual(t.noVReads, [["2026-12-22", "2026-12-23"]]);

  // facet, Excel และการส่งไม่อ่านรายเหล่านี้เลย
  assert.equal((await get("&facet=result")).status, 200);
  assert.equal((await get("&format=xlsx")).status, 200);
  await post();
  await tick();
  assert.equal(t.noVReads.length, 1);
  assert.deepEqual(t.sent, [...t.rows, ...t.rows].map(payloadOf));
  assert.deepEqual(t.sync.map((s) => s.num_pt_case), [3, 3]);

  t.noV = () => { throw new Error("ETIMEDOUT"); };
  const res = await get();
  const body = await res.json();
  assert.deepEqual([res.status, body.total, body.summary.missing_v], [200, 3, null]);
});
