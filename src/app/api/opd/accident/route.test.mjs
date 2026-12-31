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
const BOT = "123456:AAbbCCddEEffGGhhIIjjKKll-_0123456789";
const CHAT = "-1001234567890";
globalThis.fetch = async (url, init) => {
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "manual");
  assert.ok(init.signal instanceof AbortSignal);
  if (url === `https://api.telegram.org/bot${BOT}/sendMessage`) {
    t.tgSent.push(JSON.parse(init.body));
    return t.onTelegram(t.tgSent.length);
  }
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
const telegram = await import("./telegram/route.ts");
const { telegramConfig } = await import("./telegram/job.ts");
const tg = await import("./telegram/message.ts");
const { ADMIN_OFF, REFUSED, TOO_LONG } = await import("./job.ts");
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

/** ตาราง opd_accident_telegram จำลอง ; retry เป็น epoch ms ; t.tg null = ก่อน 202612311000, t.tg.old = ก่อน 202612311030 */
function telegramDb(sql, p) {
  const key = sql.match(/^INSERT INTO opd_accident_telegram AS t \((\w+)/)?.[1];
  if (t.tg === null || (t.tg.old && (key === "alert_key" || sql.startsWith("WITH saved")))) throw Object.assign(new Error("no column"), { code: "42703" });
  const { rows } = t.tg;
  const add = (r) => rows.push({ id: String(rows.length + 1), slot: null, status: "pending", tries: 1, retry: null, ...r });
  if (sql.startsWith("SELECT s.telegram_enabled")) {
    const { enabled, times, every, updated_ms, old } = t.tg;
    return [{ enabled, times: times.split(","), every, updated_ms, updated_at: old ? null : t.tg.updated_at }];
  }
  if (sql.startsWith("SELECT (EXTRACT")) {
    const sent = rows.filter((r) => r.slot && r.status === "sent" && r.slot < p[0]).map((r) => Date.parse(r.slot));
    return [{ ms: sent.length ? Math.max(...sent) : null }];
  }
  if (sql.startsWith("SELECT id, slot")) return rows.map((r) => ({ ...r, alert: !!r.alert_key, retry_at: null, started_at: "2026-12-31 18:00:00+07" })).reverse();
  if (sql.startsWith("WITH saved")) {
    if (p[3] !== t.tg.updated_at) return [];
    Object.assign(t.tg, { enabled: p[0], times: p[1], every: p[2], updated_ms: Date.now(), updated_at: `2026-12-31 00:00:00.${String(Date.now()).slice(4, 10)}+07` });
    return [{ id: 1 }];
  }
  if (key) {
    const old = rows.find((r) => r[key] === p[0]);
    if (!old) add({ [key]: p[0] });
    else if (old.status === "failed" && old.retry !== null && old.retry <= Date.now() && old.tries < p[1]) Object.assign(old, { status: "pending", tries: old.tries + 1, retry: null });
    else return [];
    return [structuredClone(old ?? rows.at(-1))];
  }
  if (sql.startsWith("INSERT INTO opd_accident_telegram (sent_by")) {
    add({ by: p[0], user: p[1] });
    return [structuredClone(rows.at(-1))];
  }
  assert.ok(sql.startsWith("UPDATE opd_accident_telegram"), sql);
  Object.assign(rows[p[0] - 1], { status: p[1], http: p[2], message: p[3], retry: p[4] === null ? null : Date.now() + p[4] * 1000 });
  return [];
}

/** รอบอัตโนมัติแบบเดียวกับ ROUNDS ใน telegram/job.ts ใหม่สุดก่อน (ตัว SQL ตรวจกับ PostgreSQL แยก) */
const rounds = () =>
  t.runs
    .map((r, i) => ({ ...r, id: String(i + 1), failed_n: r.rows.filter((x) => x.result === "failed").length, started_at: new Date(r.started + 7 * 3_600_000).toISOString().replace("T", " ") }))
    .filter((r) => r.auto && !(r.status === "pending" && r.started > Date.now() - 11 * 60_000))
    .map((r) => ({ ...r, failed: r.status === "done" ? r.failed_n > 0 && !r.rows.some((x) => x.result === "sent") : r.status !== "stopped" || r.message !== ADMIN_OFF, fresh: r.started > Date.now() - 2 * 3_600_000, http_status: r.rows.find((x) => x.result === "failed")?.http ?? null }))
    .reverse();

let t;
beforeEach(() => {
  process.env.PLK_ACCIDENT_TOKEN = TOKEN;
  process.env.TELEGRAM_BOT_TOKEN = BOT;
  process.env.TELEGRAM_CHAT_ID = CHAT;
  logged.length = 0;
  mock.timers.enable({ apis: ["Date"], now: at("2026-12-23T10:20") });
  t = globalThis.t = {
    session: { user: { name: "ผู้ดูแล", role: "admin" } }, // super user: ไม่มี userId
    rows: [row(0), row(1), row(2)], noV: () => [], noVReads: [], sent: [], sync: [], runs: [], db: [], locked: false, busy: false,
    onSend: created, onSync: created,
    tg: { enabled: false, times: "06:00,18:00", every: null, updated_ms: 0, updated_at: "1970-01-01 07:00:00+07", rows: [] }, tgSent: [], onTelegram: () => Response.json({ ok: true, result: {} }),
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
      if (sql.startsWith("SELECT q.*")) return rounds().slice(0, 2);
      if (sql.startsWith("SELECT (SELECT max(id)")) {
        const good = rounds().filter((r) => !r.failed);
        return [{ last_id: String(t.runs.length), good_id: good[0]?.id ?? null, good_at: good.find((r) => r.status === "done")?.started_at ?? null }];
      }
      if (sql.includes("telegram")) return telegramDb(sql, p);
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
        t.runs.push({ auto, start, end, by, user, status: "pending", rows: [], started: Date.now() });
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
  assert.deepEqual(t.runs[0], { auto: false, start: "2026-12-22", end: "2026-12-23", by: "ผู้ดูแล", user: null, started: Date.now(), status: "done", message: null, sync: true, total: 3, rows: t.rows.map((r) => ({ vn: r.vn, day: r.visit_date, result: "sent", http: 201, message: null })) });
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

/* ---------- Telegram ---------- */

const autoRun = (o = {}) => ({
  id: "9", auto: true, start_date: "2026-12-22", end_date: "2026-12-31", status: "done", total_n: 4, sync_ok: true, message: null, sent_by: "ระบบส่งอัตโนมัติ",
  started_at: "2026-12-31 18:00:03.12+07", running: false, sent_n: 4, failed_n: 0, skipped_n: 0, problems: [], ...o,
});
const build = (o = {}) => tg.buildMessage({ hosname: "รพ.ทดสอบ", range: { start: "2026-12-22", end: "2026-12-31" }, now: at("2026-12-31T18:00"), since: { from: at("2026-12-31T06:00"), to: at("2026-12-31T18:00") }, cases: [], missingV: 0, schedule: { ...t.schedule, last_ms: at("2026-12-31T18:00") }, runs: [autoRun()], ...o });
const has = (text, ...lines) => lines.forEach((l) => assert.ok(tg.plainText(text).split("\n").includes(l), `ไม่มีบรรทัด "${l}" ใน\n${text}`));
const tgGet = (qs = "") => telegram.GET({ nextUrl: new URL(`http://x/${qs}`) });
const tgPut = (o) => telegram.PUT(new Request("http://x/", { method: "PUT", body: JSON.stringify({ times: ["06:00", "18:00"], every: null, updated_at: t.tg?.updated_at ?? null, ...o }) }));
const tgAt = async (iso) => {
  mock.timers.setTime(at(iso));
  await tick();
};
/** เปิด Telegram อย่างเดียว */
const only = () => {
  t.tg.enabled = true;
  t.schedule.enabled = false;
};
const reply = (status, o) => () => Response.json({ ok: false, error_code: status, ...o }, { status });

test("Telegram ข้อความ: ยอดสะสม ตั้งแต่รอบก่อน รายวันรวมวันที่เป็น 0 สถานะ ยานพาหนะ แอลกอฮอล์", () => {
  const text = build({
    missingV: 3,
    cases: [
      row(0, { visit_date: "2026-12-22" }), // นอก 7 วันล่าสุด
      row(1, { visit_date: "2026-12-31", visit_time: "05:59:59", status: "ส่งต่อ", dx_list: "S010 | V435 | V234" }), // ของรอบก่อน
      row(2, { visit_date: "2026-12-31", visit_time: "06:00:00", status: "เสียชีวิต", dx_list: "V499", alcohol: 1 }),
      row(3, { visit_date: "2026-12-30", visit_time: null, status: null, dx_list: "V8" }),
      row(4, { visit_date: "2026-12-31", visit_time: "17:59:00" }),
      row(5, { visit_date: "2026-12-31", visit_time: "18:00:00" }), // ของรอบถัดไป
    ],
  });
  has(
    text, "รพ.ทดสอบ", "ข้อมูล ณ 31 ธ.ค. 2569 18:00 น.", "วันรับบริการ 22 ธ.ค. 2569 ถึง 31 ธ.ค. 2569", "📊 สะสม 6 ราย", "บาดเจ็บ 5 · เสียชีวิต 1", "🕒 ตั้งแต่รอบก่อน 2 ราย", "31 ธ.ค. 2569 06:00 น. ถึง 31 ธ.ค. 2569 18:00 น.", "บาดเจ็บ 1 · เสียชีวิต 1",
    "25 ธ.ค. 2569: บาดเจ็บ 0 · เสียชีวิต 0", "30 ธ.ค. 2569: บาดเจ็บ 1 · เสียชีวิต 0", "31 ธ.ค. 2569: บาดเจ็บ 3 · เสียชีวิต 1",
    "กลับบ้าน 3 (50.0%)", "รับไว้รักษา 0 (0.0%)", "ส่งต่อ 1 (16.7%)", "เสียชีวิต 1 (16.7%)", "ไม่ระบุ 1 (16.7%)", "จักรยานยนต์ 4", "รถยนต์นั่ง 1", "อื่นๆ 1",
    "🍺 ดื่มแอลกอฮอล์ 1 ราย (ที่เหลือรวมไม่ทราบและไม่ได้บันทึก)", "📝 ยังไม่มีรหัส V: 3 ราย รอลงรหัส ไม่รวมในยอดข้างต้น",
  );
  assert.equal(text.match(/^\d+ \S+ 2569: /gm).length, 7);
  assert.ok(!text.includes("จักรยาน 0") && !text.includes("24 ธ.ค."));
  for (const x of ["สมชาย", "ใจกล้า", "00012", "6912221", "16501", "หัวแตก", "บางกระทุ่ม", "S010"]) assert.ok(!text.includes(x), x);

  const none = build({ range: { start: "2026-12-30", end: "2026-12-31" }, missingV: null });
  has(none, "📊 สะสม 0 ราย", "กลับบ้าน 0", "📝 ยังไม่มีรหัส V: ตรวจไม่สำเร็จ");
  assert.equal(none.match(/^\d+ \S+ 2569: /gm).length, 2); // ไม่ก่อนวันเริ่ม
});

test("Telegram กลุ่มยานพาหนะตามรหัส V ที่น้อยที่สุด", () => {
  const cases = { V011: "คนเดินเท้า", V099: "คนเดินเท้า", V100: "จักรยาน", V199: "จักรยาน", V200: "จักรยานยนต์", V299: "จักรยานยนต์", V309: "สามล้อเครื่อง", V499: "รถยนต์นั่ง", V500: "กระบะ/รถตู้", V699: "รถบรรทุก", V700: "รถโดยสาร", V800: "อื่นๆ", V99: "อื่นๆ", v235: "จักรยานยนต์", "V892 | V234": "จักรยานยนต์" };
  for (const [dx, name] of Object.entries(cases)) assert.equal(tg.vehicleOf(dx), name, dx);
  assert.equal(tg.vehicleOf(null), "อื่นๆ");
});

test("Telegram สถานะส่ง สสจ.: ผลรอบ ปิดเอง ไม่มีรอบ เงียบเกิน 2 ชั่วโมง ; escape และความยาว", () => {
  const s = t.schedule;
  const now = at("2026-12-31T18:00");
  const STALE = /เกิน 2 ชั่วโมง/;
  const ok = build();
  has(ok, "ส่งอัตโนมัติ: เปิด ทุก 1 ชั่วโมง", "รอบล่าสุด 31 ธ.ค. 2569 18:00 น.: ส่งครบ", "สำเร็จ 4 จาก 4 · ไม่สำเร็จ 0 · ข้าม 0", "แจ้งจำนวนให้ สสจ.: สำเร็จ");
  assert.doesNotMatch(ok, STALE);
  has(build({ runs: [autoRun({ sent_n: 2, failed_n: 1, skipped_n: 1, sync_ok: false })] }), "รอบล่าสุด 31 ธ.ค. 2569 18:00 น.: จบรอบ มีรายที่ไม่สำเร็จหรือข้าม", "สำเร็จ 2 จาก 4 · ไม่สำเร็จ 1 · ข้าม 1", "แจ้งจำนวนให้ สสจ.: ไม่สำเร็จ");
  has(build({ runs: [autoRun({ status: "error", total_n: null, sync_ok: null, message: "อ่าน <HOSxP> ไม่ได้" })] }), "รอบล่าสุด 31 ธ.ค. 2569 18:00 น.: ไม่ได้ส่ง", "ไม่ทราบจำนวนที่ต้องส่ง", "แจ้งจำนวนให้ สสจ.: ยังไม่ได้แจ้ง", "เหตุ: อ่าน <HOSxP> ไม่ได้");
  has(build({ runs: [autoRun({ status: "pending", running: true })] }), "รอบล่าสุด 31 ธ.ค. 2569 18:00 น.: กำลังส่ง");
  has(build({ runs: [autoRun({ status: "pending" })] }), "รอบล่าสุด 31 ธ.ค. 2569 18:00 น.: หยุดกลางทาง ไม่มีผล");
  has(build({ runs: [autoRun({ auto: false })] }), "(ส่งเอง วันรับบริการ 22 ธ.ค. 2569 ถึง 31 ธ.ค. 2569)");
  assert.match(build({ schedule: { ...s, last_ms: now - 2 * 3_600_000 - 1 } }), STALE);
  assert.doesNotMatch(build({ schedule: { ...s, last_ms: now - 2 * 3_600_000 } }), STALE);
  has(build({ runs: [] }), "ยังไม่มีรอบส่ง");
  assert.match(build({ runs: [], schedule: s }), STALE);
  const off = build({ hosname: "รพ.<b>A&B", schedule: { ...s, enabled: false, off_reason: REFUSED }, runs: [autoRun({ status: "stopped", message: REFUSED })] });
  has(off, `ส่งอัตโนมัติ: ปิด (ระบบปิดเอง: ${REFUSED})`, "รพ.<b>A&B");
  assert.ok(off.includes("<b>รพ.&lt;b&gt;A&amp;B</b>") && !off.includes("เหตุ:"));
  assert.doesNotMatch(off, STALE);
  assert.deepEqual([...new Set(off.match(/<[^>]*>/g))].sort(), ["</b>", "<b>"]);
  const cases = Array.from({ length: 9 }, (_, i) => row(i, { dx_list: `V${i}5` }));
  assert.ok(build({ cases, hosname: "<".repeat(999), runs: [autoRun({ status: "error", message: "&".repeat(500) })], schedule: { ...s, enabled: false, off_reason: "&".repeat(500) } }).length < 4096);
});

test("Telegram เวลาของรอบ", () => {
  const LIVE = { times: ["06:00", "18:00"], every: null };
  const due = (hm) => tg.dueSlot(LIVE, at(`2026-12-31T${hm}`), 0)?.at ?? null;
  assert.deepEqual(["05:59", "06:00", "06:59", "07:00", "17:59", "18:00", "18:59", "19:00"].map(due), [null, at("2026-12-31T06:00"), at("2026-12-31T06:00"), null, null, at("2026-12-31T18:00"), at("2026-12-31T18:00"), null]);
  const s = { start_date: "2026-12-22", end_date: "2026-12-30" }; // ส่งถึง 6 ม.ค.
  const next = (iso, o) => tg.nextSlot({ ...s, ...o }, LIVE, at(iso));
  assert.equal(next("2026-12-31T05:59"), "2026-12-31 06:00");
  assert.equal(next("2026-12-31T06:00"), "2026-12-31 18:00");
  assert.equal(next("2026-12-31T18:00"), "2027-01-01 06:00");
  assert.equal(next("2027-01-06T18:00"), null);
  assert.equal(next("2026-12-20T10:00"), "2026-12-22 06:00");
  assert.equal(next("2027-01-21T18:00", { end_date: null }), null); // วันถัดไปเกิน 31 วัน
});

test("Telegram env: ขาดหรือรูปแบบผิด = ปิดพร้อมเหตุผล ไม่แสดงค่า", async () => {
  const cfg = (token, chat) => telegramConfig({ TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chat });
  assert.match(cfg("", "").error, /TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID/);
  for (const bad of ["abc", "123:short", `${BOT}/x`, `${BOT} x`]) assert.match(cfg(bad, CHAT).error, /TELEGRAM_BOT_TOKEN รูปแบบ/);
  for (const bad of ["12a", "-", "@a b", "t.me/x"]) assert.match(cfg(BOT, bad).error, /TELEGRAM_CHAT_ID รูปแบบ/);
  for (const good of [CHAT, "@bkh_group"]) assert.deepEqual(cfg(` ${BOT} `, good), { token: BOT, chat: good, error: null });
  only();
  process.env.TELEGRAM_BOT_TOKEN = "secret-but-wrong";
  await tgAt("2026-12-31T18:00");
  assert.equal(t.tgSent.length + t.tg.rows.length, 0);
  assert.equal((await telegram.POST()).status, 503);
  assert.equal((await tgPut({ enabled: true })).status, 503);
  assert.equal((await tgPut({ enabled: false })).status, 200); // ปิดได้เสมอ
  const text = await (await tgGet()).text();
  assert.match(JSON.parse(text).target_error, /TELEGRAM_BOT_TOKEN/);
  assert.ok(!text.includes("secret"));
});

test("Telegram อัตโนมัติ: รอบละครั้ง หลังรอบ สสจ. ใน tick เดียวกัน", async () => {
  t.tg.enabled = true;
  t.onTelegram = () => {
    assert.equal(t.sync.length, 1); // รอบ สสจ. จบก่อน
    return Response.json({ ok: true, result: {} });
  };
  await tgAt("2026-12-31T18:00");
  await tgAt("2026-12-31T18:01");
  await tgAt("2026-12-31T18:59");
  assert.equal(t.tgSent.length, 1);
  assert.deepEqual([t.tgSent[0].chat_id, t.tgSent[0].parse_mode], [CHAT, "HTML"]);
  assert.deepEqual([t.tg.rows[0].slot, t.tg.rows[0].status, t.tg.rows[0].tries], [new Date(at("2026-12-31T18:00")).toISOString(), "sent", 1]);
  t.onTelegram = () => Response.json({ ok: true });
  await tgAt("2027-01-01T05:59");
  assert.equal(t.tgSent.length, 1);
  await tgAt("2027-01-01T06:00");
  assert.equal(t.tgSent.length, 2);
  await tgAt("2027-01-01T19:00"); // เลย 60 นาที = ข้าม
  assert.equal(t.tgSent.length, 2);
});

test("Telegram: สองโปรเซสพร้อมกันส่งครั้งเดียว ; แถวที่ค้าง pending ไม่ส่งซ้ำ", async () => {
  only();
  mock.timers.setTime(at("2026-12-31T18:00"));
  await Promise.all([tick(), tick()]);
  assert.equal(t.tgSent.length, 1);
  t.tg.rows[0].status = "pending";
  await tgAt("2026-12-31T18:30");
  assert.equal(t.tgSent.length, 1);
});

test("Telegram: ปิดอยู่ หรือนอกช่วงวันที่ = ไม่ส่ง", async () => {
  t.schedule.enabled = false;
  await tgAt("2026-12-31T18:00");
  only();
  t.schedule.end_date = "2026-12-23";
  await tgAt("2026-12-31T18:00");
  assert.equal(t.tgSent.length + t.tg.rows.length, 0);
  assert.equal((await telegram.POST()).status, 409);
});

test("Telegram ลองใหม่: 5xx และต่อไม่ติด ไม่เกิน 3 ครั้ง ห่าง 5 นาที", async () => {
  only();
  t.onTelegram = (n) => {
    if (n === 1) return new Response("<html><title>502 Bad Gateway</title></html>", { status: 502 });
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  };
  for (const m of ["00", "04", "05", "10", "15", "50"]) await tgAt(`2026-12-31T18:${m}`);
  assert.equal(t.tgSent.length, 3);
  assert.deepEqual([t.tg.rows.length, t.tg.rows[0].status, t.tg.rows[0].tries, t.tg.rows[0].retry], [1, "failed", 3, null]);
  assert.match(t.tg.rows[0].message, /ต่อ Telegram ไม่ได้ \(ECONNREFUSED\)/);
});

test("Telegram 429: รอตาม retry_after ; เกิน 60 นาทีของรอบ = ไม่ลอง", async () => {
  only();
  t.onTelegram = (n) => (n === 1 ? reply(429, { description: "Too Many Requests: retry after 600", parameters: { retry_after: 600 } })() : Response.json({ ok: true }));
  await tgAt("2026-12-31T18:00");
  await tgAt("2026-12-31T18:09");
  assert.equal(t.tgSent.length, 1);
  await tgAt("2026-12-31T18:10");
  assert.deepEqual([t.tgSent.length, t.tg.rows[0].status], [2, "sent"]);
  t.onTelegram = reply(429, { description: "x", parameters: { retry_after: 3600 } });
  await tgAt("2027-01-01T06:00");
  assert.equal(t.tg.rows[1].retry, null);
});

test("Telegram ไม่ลองซ้ำ: 400/401/403 และเมื่อข้อความอาจส่งถึงแล้ว", async () => {
  only();
  const timeout = () => { throw Object.assign(new Error("x"), { name: "TimeoutError" }); };
  const reset = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); };
  const list = [reply(400, { description: "Bad Request: chat not found" }), reply(401, { description: "Unauthorized" }), reply(403, { description: "Forbidden" }), timeout, reset, () => new Response("ok")];
  for (const [i, on] of list.entries()) {
    t.onTelegram = on;
    const day = `2026-12-2${i + 3}`;
    await tgAt(`${day}T18:00`);
    await tgAt(`${day}T18:30`);
    assert.equal(t.tgSent.length, i + 1);
    assert.equal(t.tg.rows[i].status, "failed");
  }
  assert.equal(t.tg.rows[0].message, "HTTP 400 Bad Request: chat not found");
  for (const r of t.tg.rows.slice(3)) assert.match(r.message, /อาจส่งถึงแล้ว/);
});

test("Telegram: token และ chat id ไม่อยู่ในฐาน log หรือคำตอบ", async () => {
  const url = `https://api.telegram.org/bot${BOT}/sendMessage`;
  only();
  const out = [];
  for (const on of [reply(400, { description: `bad ${url} chat ${CHAT}` }), () => new Response(`proxy ${url}`, { status: 502 }), () => { throw new TypeError(`Failed to parse URL from ${url}`); }]) {
    t.onTelegram = on;
    const res = await telegram.POST();
    assert.equal(res.status, 200);
    out.push(await res.text());
  }
  t.schedule.enabled = true;
  await tgAt("2026-12-31T18:00");
  out.push(await (await tgGet("?preview=1")).text(), allDb(), JSON.stringify(t.tg));
  for (const x of [BOT, BOT.split(":")[1], CHAT]) assert.ok(!out.join("\n").includes(x), x);
  assert.equal(JSON.parse(out[0]).status, "failed");
});

test("Telegram: งาน สสจ. กับ Telegram ไม่ขึ้นต่อกัน", async () => {
  // ไม่มี token สสจ.
  process.env.PLK_ACCIDENT_TOKEN = "";
  t.tg.enabled = true;
  await tgAt("2026-12-31T18:00");
  assert.deepEqual([t.tgSent.length, t.sent.length], [1, 0]);
  assert.match(t.tgSent[0].text, /ยังไม่มีรอบส่ง/);
  // งาน สสจ. ล้ม
  process.env.PLK_ACCIDENT_TOKEN = TOKEN;
  const query = t.query;
  t.query = (sql, p) => {
    if (sql.startsWith("INSERT INTO opd_accident_send (")) throw new Error("disk full");
    return query(sql, p);
  };
  mock.timers.setTime(at("2027-01-01T06:00"));
  await assert.rejects(tick(), /disk full/);
  assert.equal(t.tgSent.length, 2);
  // Telegram ล้ม
  t.query = (sql, p) => {
    if (sql.includes("INSERT INTO opd_accident_telegram")) throw new Error("tg down");
    return query(sql, p);
  };
  mock.timers.setTime(at("2027-01-01T18:00"));
  await assert.rejects(tick(), /tg down/);
  assert.equal(t.runs.at(-1).status, "done");
});

test("Telegram: ก่อนรัน migration งานเดิมทำต่อได้", async () => {
  t.tg = null;
  await tgAt("2026-12-31T18:00");
  assert.deepEqual([t.runs[0].status, t.sync.length, t.tgSent.length], ["done", 1, 0]);
  assert.equal((await (await settings.GET()).json()).error, null);
  const body = await (await tgGet()).json();
  assert.deepEqual([body.settings, body.next, body.logs], [null, null, []]);
  assert.match((await (await tgGet("?preview=1")).json()).preview.error, /migration/);
  assert.match(body.error, /202612311000/);
  assert.equal((await tgPut({ enabled: true })).status, 503);
  assert.equal((await telegram.POST()).status, 503);
  assert.equal(t.tgSent.length, 0);
});

test("Telegram: อ่าน HOSxP ไม่ได้ = ไม่ส่ง นับเป็นหนึ่งครั้ง แล้วลองใหม่ ; แค่รายไม่มีรหัส V อ่านไม่ได้ยังส่ง", async () => {
  only();
  const his = t.his;
  t.his = () => { throw new Error("ECONNREFUSED"); };
  await tgAt("2026-12-31T18:00");
  assert.deepEqual([t.tgSent.length, t.tg.rows[0].status, t.tg.rows[0].tries], [0, "failed", 1]);
  assert.match((await (await tgGet("?preview=1")).json()).preview.error, /HOSxP/);
  assert.equal((await (await telegram.POST()).json()).status, "failed");
  t.his = his;
  t.noV = () => { throw new Error("ETIMEDOUT"); };
  await tgAt("2026-12-31T18:05");
  assert.deepEqual([t.tgSent.length, t.tg.rows[0].status, t.tg.rows[0].tries], [1, "sent", 2]);
  assert.match(t.tgSent[0].text, /ยังไม่มีรหัส V: ตรวจไม่สำเร็จ/);
});

test("Telegram API: 401/403, ตั้งค่า, ตัวอย่าง และส่งเอง", async () => {
  t.session = null;
  for (const r of [tgGet(), tgPut({ enabled: true }), telegram.POST()]) assert.equal((await r).status, 401);
  t.session = { user: { name: "ผู้ใช้", role: "user", userId: "5" } };
  assert.equal((await tgPut({ enabled: true })).status, 403);
  assert.equal((await telegram.POST()).status, 403);
  assert.equal((await (await tgGet()).json()).can_edit, false);
  assert.equal(t.tgSent.length + t.tg.rows.length, 0);

  t.session = { user: { name: "ผู้ดูแล", role: "admin", userId: "1" } };
  assert.equal((await tgPut({ enabled: "yes" })).status, 400);
  assert.equal((await tgPut({ enabled: true })).status, 200);
  const page = await (await tgGet("?preview=1")).json();
  assert.deepEqual([page.settings.enabled, page.next, page.target_error, page.can_edit], [true, "2026-12-23 18:00", null, true]);
  assert.match(page.preview.text, /^🚨 อุบัติเหตุทางถนน ช่วงปีใหม่\nรพ\.ทดสอบ\n/);
  assert.equal((await (await tgGet()).json()).preview, null);
  assert.deepEqual(await (await telegram.POST()).json(), { status: "sent", message: null });
  assert.deepEqual([t.tg.rows[0].slot, t.tg.rows[0].by, t.tg.rows[0].user], [null, "ผู้ดูแล", "1"]);
  assert.ok(!t.tgSent[0].text.includes("สมชาย"));
});

/* ---------- Telegram: ตั้งเวลา ---------- */

const daily = (...times) => ({ times, every: null });
const each = (every, first) => ({ times: [first], every });
const setTimes = (o) => Object.assign(t.tg, { times: o.times.join(), every: o.every, enabled: true });

test("Telegram ตั้งเวลา: รายการเวลาต่อวันของทั้งสองแบบ", () => {
  assert.deepEqual(tg.dayTimes(daily("18:00", "06:00")), ["06:00", "18:00"]);
  assert.deepEqual(tg.dayTimes(each(8, "06:30")), ["06:30", "14:30", "22:30"]);
  assert.deepEqual(tg.dayTimes(each(12, "23:05")), ["11:05", "23:05"]);
  assert.deepEqual(tg.dayTimes(each(6, "06:00")), ["00:00", "06:00", "12:00", "18:00"]);
  for (const n of tg.EVERY) {
    const all = tg.dayTimes(each(n, "05:07"));
    assert.equal(new Set(all).size, 24 / n);
    all.forEach((x, i) => assert.equal((Number(all[(i + 1) % all.length].slice(0, 2)) - Number(x.slice(0, 2)) + 24) % 24, n % 24)); // ห่างเท่ากันข้ามเที่ยงคืนด้วย
  }
  const twelve = Array.from({ length: 12 }, (_, i) => `${10 + i}:00`);
  for (const ok of [daily("06:00"), daily(...twelve), each(1, "00:00")]) assert.equal(tg.timingError(ok), null);
  for (const bad of [daily(), daily(...twelve, "23:00"), daily("06:00", "06:00"), daily("6:00"), daily("24:00"), daily("06:60"), daily(600), each(5, "06:00"), each("6", "06:00"), each(0, "06:00"), { times: ["06:00", "07:00"], every: 6 }, { times: "06:00", every: null }, {}]) {
    assert.ok(tg.timingError(bad), JSON.stringify(bad));
  }
});

test("Telegram ตั้งเวลา: ข้ามเที่ยงคืน รอบชิดกัน และรอบก่อนบันทึก", () => {
  const late = daily("10:00", "10:20", "23:30");
  const due = (iso, saved = 0, x = late) => {
    const d = tg.dueSlot(x, at(iso), saved);
    return d && [d.at, d.until].map((ms) => new Date(ms + 7 * 3_600_000).toISOString().slice(5, 16));
  };
  assert.deepEqual(due("2026-12-31T10:19"), ["12-31T10:00", "12-31T10:20"]);
  assert.deepEqual(due("2026-12-31T10:20"), ["12-31T10:20", "12-31T11:20"]);
  assert.equal(due("2026-12-31T11:20"), null);
  assert.deepEqual(due("2027-01-01T00:29"), ["12-31T23:30", "01-01T00:30"]);
  assert.equal(due("2027-01-01T00:30"), null);
  assert.deepEqual(due("2027-01-01T00:05", 0, each(1, "00:10")), ["12-31T23:10", "01-01T00:10"]);
  assert.equal(due("2026-12-31T10:05", at("2026-12-31T10:01")), null);
  assert.deepEqual(due("2026-12-31T10:20", at("2026-12-31T10:01")), ["12-31T10:20", "12-31T11:20"]);
  assert.equal(tg.prevSlot(late, at("2026-12-31T10:00")), at("2026-12-30T23:30"));
  assert.equal(tg.nextSlot({ start_date: "2026-12-22", end_date: null }, late, at("2026-12-31T23:30")), "2027-01-01 10:00");
});

test("Telegram ตั้งเวลา: รอบ 23:30 ส่งหลังเที่ยงคืนของวันสุดท้ายได้ แต่ก่อนวันเริ่มไม่ส่ง", async () => {
  only();
  setTimes(daily("23:30"));
  t.schedule.end_date = "2026-12-24"; // ส่งถึง 31 ธ.ค.
  await tgAt("2027-01-01T00:10");
  await tgAt("2027-01-01T00:20");
  assert.equal(t.tgSent.length, 1);
  assert.match(t.tgSent[0].text, /30 ธ.ค. 2569 23:30 น. ถึง 31 ธ.ค. 2569 23:30 น./);
  await tgAt("2027-01-01T23:30");
  t.schedule.start_date = "2027-01-05";
  t.schedule.end_date = null;
  await tgAt("2027-01-05T00:10");
  assert.equal(t.tgSent.length, 1);
});

test("Telegram ตั้งแต่รอบก่อน: แต่ละรอบต่อกันพอดี รอบที่ล้มหรือเปลี่ยนเวลาไม่ทำให้ช่วงหาย", async () => {
  only();
  const span = () => tg.plainText(t.tgSent.at(-1).text).split("\n")[9].replaceAll(" 2569", "").replaceAll(" 2570", "").replaceAll(" น.", "");
  await tgAt("2026-12-31T06:03"); // ส่งช้า ยังนับถึงเวลาของรอบ
  assert.equal(span(), "30 ธ.ค. 18:00 ถึง 31 ธ.ค. 06:00");
  mock.timers.setTime(at("2026-12-31T09:00"));
  await telegram.POST();
  assert.equal(span(), "31 ธ.ค. 06:00 ถึง 31 ธ.ค. 09:00"); // ส่งเองไม่เลื่อนจุดเริ่มของรอบถัดไป
  t.onTelegram = reply(400, { description: "x" });
  await tgAt("2026-12-31T18:00");
  t.onTelegram = () => Response.json({ ok: true });
  assert.equal((await tgPut(each(1, "00:00"))).status, 400); // ไม่มี enabled
  assert.equal((await tgPut({ enabled: true, ...each(1, "00:00") })).status, 200);
  await tgAt("2026-12-31T19:00");
  assert.equal(span(), "31 ธ.ค. 06:00 ถึง 31 ธ.ค. 19:00");
  await tgAt("2026-12-31T20:00");
  assert.equal(span(), "31 ธ.ค. 19:00 ถึง 31 ธ.ค. 20:00");
});

test("Telegram บันทึกเวลา: รอบที่ผ่านไปแล้วไม่ส่ง รอบเดิมที่รอลองใหม่ไม่ส่งซ้ำ ; 409 และแท็บเก่า 400", async () => {
  only();
  t.onTelegram = reply(500, {});
  await tgAt("2026-12-31T18:00");
  assert.notEqual(t.tg.rows[0].retry, null);
  t.onTelegram = () => Response.json({ ok: true });
  mock.timers.setTime(at("2026-12-31T18:02"));
  const stale = t.tg.updated_at;
  assert.equal((await tgPut({ enabled: true, ...daily("18:20", "17:50") })).status, 200);
  assert.equal(t.tg.times, "17:50,18:20");
  for (const m of ["03", "05", "19"]) await tgAt(`2026-12-31T18:${m}`);
  assert.equal(t.tgSent.length, 1);
  await tgAt("2026-12-31T18:20");
  await tgAt("2026-12-31T18:25");
  assert.equal(t.tgSent.length, 2);
  // ปิดแล้วเปิดหลังเวลาของรอบ = รอรอบถัดไป
  mock.timers.setTime(at("2027-01-01T17:55"));
  await tgPut({ enabled: false });
  await tgPut({ enabled: true, ...daily("17:50") });
  await tgAt("2027-01-01T17:56");
  assert.equal(t.tgSent.length, 2);

  const before = structuredClone(t.tg);
  assert.equal((await tgPut({ enabled: true, updated_at: stale })).status, 409);
  const old = await telegram.PUT(new Request("http://x/", { method: "PUT", body: JSON.stringify({ enabled: false }) }));
  assert.equal(old.status, 400);
  assert.match((await old.json()).error, /โหลดหน้าใหม่/);
  for (const bad of [daily(), daily("06:00", "06:00"), daily("25:00"), each(7, "06:00")]) assert.equal((await tgPut({ enabled: true, ...bad })).status, 400);
  assert.deepEqual(t.tg, before);
});

test("Telegram ก่อนรัน 202612311030: ส่ง 06:00 และ 18:00 ตามเดิม ส่งเองได้ บันทึกได้ 503 ไม่แจ้งเตือน", async () => {
  t.tg.old = true;
  t.tg.enabled = true;
  t.onSend = () => new Response("", { status: 500 });
  await tgAt("2026-12-31T16:00");
  await tgAt("2026-12-31T17:00");
  assert.equal(t.tgSent.length, 0);
  await tgAt("2026-12-31T18:00");
  assert.deepEqual([t.tgSent.length, t.runs.length], [1, 3]);
  assert.equal((await (await telegram.POST()).json()).status, "sent");
  const body = await (await tgGet()).json();
  assert.deepEqual([body.settings.times, body.next, body.error], [["06:00", "18:00"], "2027-01-01 06:00", null]);
  assert.equal((await tgPut({ enabled: false, updated_at: null })).status, 503);
});

/* ---------- Telegram: แจ้งเตือนส่ง สสจ. ไม่สำเร็จ ---------- */

const fail = () => new Response("", { status: 500 });
const alerts = () => t.tgSent.filter((m) => m.text.startsWith("⚠️"));
/** รอบ สสจ. ทุกชั่วโมงของ 30 ธ.ค. ; ใช้ชั่วโมงที่ไม่ใช่เวลาสรุป */
const hour = (h, onSend) => {
  t.onSend = onSend;
  return tgAt(`2026-12-30T${h}:00`);
};

test("แจ้งเตือน: ล้ม 2 รอบติดกันแจ้งครั้งเดียว รอบดีแล้วล้มใหม่แจ้งอีก", async () => {
  t.tg.enabled = true;
  await hour("07", created);
  await hour("08", fail);
  assert.equal(alerts().length, 0);
  await hour("09", fail);
  assert.equal(alerts().length, 1);
  has(alerts()[0].text, "⚠️ ส่งข้อมูลให้ สสจ.พิษณุโลก ไม่สำเร็จ 2 รอบติดกัน", "รอบ 30 ธ.ค. 2569 08:00 น.: สำเร็จ 0 ไม่สำเร็จ 3 ราย (ส่วนใหญ่ HTTP 500)", "รอบ 30 ธ.ค. 2569 09:00 น.: สำเร็จ 0 ไม่สำเร็จ 3 ราย (ส่วนใหญ่ HTTP 500)", "รอบที่สำเร็จล่าสุด: 30 ธ.ค. 2569 07:00 น.", "รอบถัดไป: 30 ธ.ค. 2569 10:00 น.");
  await tgAt("2026-12-30T09:01");
  await hour("10", fail);
  await hour("11", fail);
  assert.equal(alerts().length, 1);
  await hour("12", (b, n) => (n % 3 === 0 ? created() : fail())); // สำเร็จบางราย = ไม่ล้ม
  await hour("13", fail);
  assert.equal(alerts().length, 1);
  await hour("14", fail);
  assert.equal(alerts().length, 2);
  assert.deepEqual(t.tg.rows.map((r) => r.alert_key), ["fail:1", "fail:6"]);
  const { logs } = await (await tgGet()).json();
  assert.deepEqual([logs[0].alert, logs[0].slot], [true, null]);
  for (const x of [BOT, CHAT, "สมชาย", "ใจกล้า", "00012", "6912221", "16501"]) assert.ok(!alerts().some((m) => m.text.includes(x)), x);
});

test("แจ้งเตือน: HOSxP ล่มก็แจ้ง ; แจ้งเตือนกับสรุปใน tick เดียวกันแยกแถว", async () => {
  t.tg.enabled = true;
  const his = t.his;
  t.his = () => { throw new Error("ECONNREFUSED"); };
  await hour("17", created);
  t.onTelegram = () => {
    t.his = his; // สรุปที่ตามหลังอ่าน HOSxP ได้
    return Response.json({ ok: true });
  };
  await hour("18", created);
  assert.deepEqual([t.tgSent.length, alerts().length], [2, 1]);
  assert.match(alerts()[0].text, /อ่านข้อมูลจาก HOSxP ไม่สำเร็จ/);
  assert.deepEqual(t.tg.rows.map((r) => [!!r.slot, !!r.alert_key, r.status]), [[false, true, "sent"], [true, false, "sent"]]);
});

test("แจ้งเตือน: 401 และช่วงเกิน 31 วันแจ้งทันที ; admin ปิดเองไม่แจ้ง", async () => {
  t.tg.enabled = true;
  await hour("08", () => new Response("", { status: 401 }));
  await tgAt("2026-12-30T08:01");
  assert.equal(alerts().length, 1);
  has(alerts()[0].text, "⚠️ ระบบปิดการส่งข้อมูลให้ สสจ.พิษณุโลก อัตโนมัติ", `เหตุ: ${REFUSED}`, "รอบที่สำเร็จล่าสุด: ไม่มี", "รอบถัดไป: ปิดอยู่");

  Object.assign(t.schedule, { enabled: true, off_reason: null, last_ms: null });
  t.runs = [];
  t.tg.rows = [];
  await tgAt("2027-01-22T08:00"); // ไม่มีรอบใหม่ใน opd_accident_send
  assert.equal(t.runs.length, 0);
  assert.equal(alerts().length, 2);
  has(alerts()[1].text, `เหตุ: ${TOO_LONG}`);
});

test("แจ้งเตือน: รอบที่ admin ปิด กำลังส่ง ปิด Telegram หรือพ้นช่วงแล้ว ไม่แจ้ง ; ค้าง pending เกิน 11 นาทีนับว่าล้ม", async () => {
  const run = (o) => ({ auto: true, status: "error", message: "x", rows: [], started: Date.now() - 20 * 60_000, ...o });
  const check = async (runs, n, why) => {
    t.runs = runs;
    t.tg.rows = [];
    t.tgSent = [];
    await tick();
    assert.equal(alerts().length, n, why);
  };
  t.tg.enabled = true;
  mock.timers.setTime(at("2026-12-30T10:20"));
  t.schedule.last_ms = Date.now(); // ไม่มีรอบใหม่แทรก
  await check([run(), run({ status: "stopped", message: ADMIN_OFF })], 0, "admin ปิด");
  await check([run(), run({ status: "pending", started: Date.now() - 60_000 })], 0, "กำลังส่ง");
  await check([run(), run({ status: "pending" })], 1, "ค้าง");
  await check([run(), run({ auto: false, status: "done" }), run({ status: "stopped" })], 1, "ส่งเองไม่คั่น");
  await check([run(), run({ started: Date.now() - 3 * 3_600_000 })], 0, "เก่าเกิน 2 ชั่วโมง");
  t.schedule.enabled = false;
  await check([run(), run()], 0, "admin ปิดแล้ว");
  t.schedule.off_reason = REFUSED;
  t.schedule.end_date = "2026-12-22";
  await check([run()], 0, "พ้นช่วงแล้ว");
  t.schedule.end_date = null;
  t.tg.enabled = false;
  await check([run()], 0, "ปิด Telegram");
});

test("แจ้งเตือน: ลองใหม่ไม่เกิน 3 ครั้ง อาจส่งถึงแล้วไม่ลอง สองโปรเซสส่งครั้งเดียว", async () => {
  t.tg.enabled = true;
  t.schedule.enabled = false;
  t.schedule.off_reason = REFUSED;
  t.onTelegram = reply(502, {});
  for (const m of ["20", "24", "25", "30", "35", "50"]) await tgAt(`2026-12-30T10:${m}`);
  assert.deepEqual([t.tgSent.length, t.tg.rows.length, t.tg.rows[0].retry], [3, 1, null]);
  t.tg.rows = [];
  t.onTelegram = () => { throw Object.assign(new Error("x"), { name: "TimeoutError" }); };
  await tgAt("2026-12-30T11:20");
  await tgAt("2026-12-30T11:30");
  assert.equal(t.tgSent.length, 4);
  t.tg.rows = [];
  t.onTelegram = () => Response.json({ ok: true });
  await Promise.all([tick(), tick()]);
  assert.equal(t.tgSent.length, 5);
});
