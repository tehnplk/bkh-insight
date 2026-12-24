// รัน: node --test src/app/api/opd/wait-moph/
// เรียก route จริงกับฐานจำลองและ fetch จำลอง: ปลายทางเป็นระบบจริงเท่านั้น จึงห้ามยิงเน็ต fetch ถูกแทนก่อน import route
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import net from "node:net";
import { beforeEach, mock, test } from "node:test";
import { gunzipSync } from "node:zlib";
import ts from "typescript";

net.Socket.prototype.connect = () => assert.fail("เทสต์ห้ามต่อเน็ต");
const BASE = "http://127.0.0.1:9/api/his";
const KEY = "KEY-abc-123";
const SECRET = "SECRET-xyz-789";
const TOKEN = "TOKEN.jwt.zzz";
globalThis.fetch = async (url, init) => {
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "manual");
  assert.ok(init.signal instanceof AbortSignal);
  if (url === `${BASE}/login/api-key`) {
    t.events.push("LOGIN");
    return t.onLogin(JSON.parse(init.body));
  }
  assert.equal(url, `${BASE}/service-time/save-service-time`);
  t.events.push("SEND");
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(init.headers["Content-Encoding"], "gzip");
  assert.equal(init.headers["Content-Type"], "application/json");
  const { data } = JSON.parse(gunzipSync(init.body));
  t.sent.push(data);
  return t.onSend(data, t.sent.length);
};

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.t.session;"),
  "@/lib/db": stub(`
    export class InsightBusyError extends Error {}
    export const escapeLike = null, insightTransaction = null, insightExecute = null;
    export const hisQuery = async (sql, params) => globalThis.t.his(sql, params);
    export const insightQuery = async (sql, params) => (sql.includes("opd_wait_moph_schedule") || sql.includes("GROUP BY visit_date") ? globalThis.t.query(sql, params) : sql.includes("sha256") ? globalThis.t.confirmed(params) : sql.includes("json_array_elements") ? globalThis.t.stored(sql, params) : globalThis.t.history(params, sql));
    const held = new Set();
    export const insightExclusive = async (key, ms, fn) => {
      if (!(ms > 0)) throw new Error("ms " + ms);
      // t.locked = มีคนส่งเองอยู่
      if (held.has(key) || (globalThis.t.locked && key === "opd_wait_moph_send")) throw new InsightBusyError(key);
      held.add(key);
      try { return await fn({ query: async (sql, params) => globalThis.t.query(sql, params) }); } finally { held.delete(key); }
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
const { GET: PAYLOAD } = await import("./payload/route.ts");
const { chunkVisits, clean, fingerprintOf, parseReply, sendConfig } = await import("./send.ts");
const { confirmedOf } = await import("./job.ts");
const { tick } = await import("./schedule/runner.ts");
const schedule = await import("./schedule/route.ts");
const { maybeReceived } = await import("./moph.ts");
const { VISIT_SQL } = await import("./moph.ts");
const { dayBefore } = await import("../wait-board/wait-board.ts");
const { todayIso } = await import("@/lib/thai-date");

const TODAY = todayIso();
const DAY = dayBefore(TODAY);
const FP = "0".repeat(64);
const vnOf = (i) => String(690412000000 + i);
const visits = (n, o = {}) => Array.from({ length: n }, (_, i) => ({
  hospcode: "11251", vn: vnOf(i), visit_date: DAY, prescription_no: vnOf(i), triage_level: null, service_type: "1", register_type: "1", clinic_code: "001", clinic_type: "G",
  time_appointment: null, time_arrival: null, time_regis: `${DAY} 08:00:00`, time_finished: null, result_code: "N", ...o,
}));
const accept = (data, status = 200) => Response.json({ status: 200, result: { rows: data.map((v, i) => ({ status, message: "ok", rowno: i + 1, vn: v.vn, visit_id: `11251-${v.vn}` })) } });
/** รูปแบบที่ส่วนกลางตอบจริง: ไม่มี status รายแถว */
const real = (data, { status = 200, row } = {}) => ({ status, result: { 0: 19421581, rows: data.map((v, i) => ({ rowno: 17959817 + i, visit_id: `11251-${v.vn}`, hospcode: "11251", vn: v.vn, ...row })) } });
const missingTable = () => { throw Object.assign(new Error("no table"), { code: "42P01" }); };
const ENV = { MOPH_WAIT_API_KEY: KEY, MOPH_WAIT_SECRET_KEY: SECRET, MOPH_WAIT_SEND_ENABLED: "true", MOPH_WAIT_API_URL: BASE };
const errors = [];
console.error = (...a) => errors.push(a.map((x) => (x instanceof Error ? `${x.stack}` : String(x))).join(" "));

let t;
beforeEach(() => {
  Object.assign(process.env, ENV);
  errors.length = 0;
  t = globalThis.t = {
    session: { user: { name: "ผู้ดูแล", role: "admin" } }, // super user: ไม่มี userId
    events: [], sent: [], logs: [], failed: [],
    rows: visits(3),
    his: (sql, [date]) => { assert.match(date, /^\d{4}-\d{2}-\d{2}$/); return sql === VISIT_SQL ? t.rows : []; },
    // เหมือน SQL จริง: มีแค่ช่องที่ SELECT
    history: () => t.logs.toReversed().map(({ payload, ...l }) => ({ ...l, has_payload: payload !== null, running: l.status === "pending" })),
    // ผลเดียวกับ SENT_SQL
    confirmed: (p) => t.logs.filter((l) => l.payload && (!p || l.date === p[0])).map((l) => {
      const list = JSON.parse(l.payload);
      return { status: l.status, accepted_n: l.accepted_n, failed: l.failed.map((f) => f.vn), vns: list.map((v) => v.vn), fps: list.map((v) => fingerprintOf([v])) };
    }),
    stored(sql, [id, vn]) {
      const log = t.logs.find((l) => l.id === id);
      if (!log) return [];
      const list = log.payload && JSON.parse(log.payload);
      return [{ stored: !!list, ...(vn ? { visit: list?.find((v) => v.vn === vn) ?? null } : { vns: list?.map((v) => v.vn) ?? null }) }];
    },
    schedule: null, // null = ยังไม่รัน migration
    // ผลเดียวกับ SENT_DATES_SQL
    sentDates: ([from, to, auto]) => [...new Set(t.logs.map((l) => l.date))].filter((d) => d >= from && d <= to).map((visit_date) => {
      const l = t.logs.findLast((x) => x.date === visit_date && x.scope !== "single");
      return { visit_date, complete: !!l && l.status === "sent" && l.accepted_n === l.visits_n && l.by !== auto };
    }),
    query(sql, p) {
      if (sql.includes("opd_wait_moph_schedule")) {
        if (!t.schedule) missingTable();
        if (sql.startsWith("SELECT")) return [structuredClone(t.schedule)];
        if (sql.includes("last_run = $1")) Object.assign(t.schedule, { last_run: JSON.parse(p[0]), complete_dates: JSON.parse(p[1]) });
        else {
          if (t.schedule.updated_at !== p[4]) return [];
          Object.assign(t.schedule, { enabled: p[0], send_time: p[1], paused_until: p[2], updated_by: p[3], updated_ms: Date.now() });
          if (p[0]) t.schedule.first_enabled_on ??= new Date(Date.now() + 25_200_000).toISOString().slice(0, 10);
        }
        return [{ id: 1 }];
      }
      if (sql.includes("GROUP BY visit_date")) return t.sentDates(p);
      if (sql.includes("sha256")) return t.confirmed(p);
      if (sql.startsWith("SELECT id")) return t.logs.filter((l) => l.date === p[0]).slice(-1).map(({ id }) => ({ id }));
      if (sql.startsWith("INSERT INTO opd_wait_moph_send_row")) {
        const rows = p[1].map((vn, i) => ({ vn, status: p[2][i], message: p[3][i] }));
        t.failed.push(...rows);
        t.logs.find((l) => l.id === p[0]).failed.push(...rows);
        return [];
      }
      if (sql.startsWith("INSERT")) {
        t.events.push("INSERT");
        t.logs.push({ id: String(t.logs.length + 1), date: p[0], scope: p[1], vn: p[2], visits_n: p[3], chunks_n: p[4], by: p[5], user: p[6], payload: p[7], failed: [], status: "pending", chunks_done: 0, accepted_n: 0, rejected_n: 0 });
        return [{ id: t.logs.at(-1).id }];
      }
      const log = t.logs.find((l) => l.id === p[0]);
      if (sql.includes("chunks_done")) Object.assign(log, { chunks_done: p[1], accepted_n: p[2], rejected_n: p[3] });
      else Object.assign(log, { status: p[1], http_status: p[2], message: p[3] });
      return [];
    },
    onLogin: () => Response.json({ token: TOKEN }),
    onSend: (data) => accept(data),
  };
});

/** ทุกคำตอบ, log และแถวที่บันทึกต้องไม่มี key หรือ token */
const noSecrets = (...x) => {
  const all = JSON.stringify([...x, t.logs, t.failed, errors]);
  for (const s of [KEY, SECRET, TOKEN]) assert.ok(!all.includes(s), `พบ ${s}`);
};
const get = async (date = DAY, q = "") => {
  const res = await GET({ nextUrl: new URL(`http://x/api?date=${date}${q}`) });
  const body = await res.json();
  noSecrets(body);
  return { status: res.status, body };
};
const post = async (body) => {
  const res = await POST(new Request("http://x/api", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
  const out = { status: res.status, body: await res.json() };
  noSecrets(out);
  return out;
};
/** ดูหน้าแล้วส่งตามที่เห็น */
const viewAndPost = async (vn, scope = vn ? "single" : "all") => {
  const { body } = await get();
  const fingerprint = vn ? body.visit_fingerprints[body.data.findIndex((v) => v.vn === vn)] : scope === "rest" ? body.send.rest.fingerprint : body.fingerprint;
  return post({ date: DAY, scope, vn, fingerprint, seen: body.history?.[0]?.id ?? null });
};

/* ---------- ตั้งค่า ---------- */

test("sendConfig: ขาดตัวใดหรือไม่ใช่ true ตรงตัว = ปิด บอกแค่ชื่อตัวแปร", () => {
  assert.equal(sendConfig(ENV).error, null);
  assert.deepEqual(sendConfig({ ...ENV, MOPH_WAIT_API_URL: "" }), { base: "https://nrefer.moph.go.th/api/his", host: "nrefer.moph.go.th", apiKey: KEY, secretKey: SECRET, error: null });
  for (const k of ["MOPH_WAIT_API_KEY", "MOPH_WAIT_SECRET_KEY", "MOPH_WAIT_SEND_ENABLED"]) {
    const { error } = sendConfig({ ...ENV, [k]: "" });
    assert.match(error, new RegExp(k));
    assert.ok(!error.includes(KEY) && !error.includes(SECRET));
  }
  for (const v of ["TRUE", "1", " true", "yes", "false"]) assert.match(sendConfig({ ...ENV, MOPH_WAIT_SEND_ENABLED: v }).error, /SEND_ENABLED/, v);
});

test("sendConfig: ปลายทางมีแค่ host จริงแบบ https หรือ mock ในเครื่อง", () => {
  for (const u of ["https://nrefer.moph.go.th/api/his/", "http://localhost:4000/x", "http://127.0.0.1:4000"]) assert.equal(sendConfig({ ...ENV, MOPH_WAIT_API_URL: u }).error, null, u);
  assert.equal(sendConfig({ ...ENV, MOPH_WAIT_API_URL: "https://nrefer.moph.go.th/api/his/" }).base, "https://nrefer.moph.go.th/api/his");
  for (const u of [
    "http://nrefer.moph.go.th/api/his", "https://nrefer.moph.go.th.evil.test/", "https://evil.test/", "https://nrefer.moph.go.th:8443/", "http://127.0.0.1.evil.test/",
    "https://u:p@nrefer.moph.go.th/", "https://nrefer.moph.go.th/?x=1", "https://127.0.0.1/", "file:///etc/passwd", "ไม่ใช่ url",
  ]) assert.match(sendConfig({ ...ENV, MOPH_WAIT_API_URL: u }).error, /MOPH_WAIT_API_URL/, u);
});

/* ---------- แบ่งชุดและอ่านคำตอบ ---------- */

test("chunkVisits: ไม่เกิน 50 และต่ำกว่าเพดานขนาด ครบทุก visit ลำดับเดิม", () => {
  const list = visits(101);
  assert.deepEqual(chunkVisits(list).map((c) => c.length), [50, 50, 1]);
  const max = 2000;
  const small = chunkVisits(list, max);
  assert.ok(small.length > 3);
  for (const c of small) assert.ok(Buffer.byteLength(JSON.stringify({ data: c })) < max);
  assert.deepEqual(small.flat(), list);
  assert.throws(() => chunkVisits(list, 100), /ใหญ่เกิน/);
  assert.deepEqual(chunkVisits([]), []);
});

test("parseReply: นับว่ารับเฉพาะค่าที่รู้แน่ ; ขาด เกิน ซ้ำ หรือไม่มี rows = ไม่ครบ", () => {
  const reply = (rows) => parseReply(JSON.stringify({ status: 200, result: { rows } }), ["1", "2"], "11251");
  for (const ok of [200, "200", true, "Success", "ok", 201]) assert.deepEqual(reply([{ vn: 1, status: ok }, { vn: "2", status: ok }]), { accepted: 2, rejected: 0, failed: [], complete: true }, String(ok));
  for (const bad of [500, "error", false, 1, "duplicate"]) assert.equal(reply([{ vn: "1", status: 200 }, { vn: "2", status: bad }]).rejected, 1, String(bad));
  assert.deepEqual(reply([{ vn: "1", status: 200 }, { vn: "2", status: 400, messag: "cid 1234567890123 ผิด\0" }]).failed, [{ vn: "2", status: "400", message: `cid ${"*".repeat(13)} ผิด` }]);
  const short = reply([{ vn: "1", status: 200 }]);
  assert.deepEqual([short.accepted, short.rejected, short.complete, short.failed.length, short.failed[0].status], [1, 0, false, 1, null]);
  assert.equal(reply([{ vn: "1", status: 200 }, { vn: "2", status: 200 }, { vn: "3", status: 200 }]).complete, false);
  assert.equal(reply([{ vn: "1", status: 500 }, { vn: "1", status: 200 }]).accepted, 0); // ซ้ำ: ไม่ผ่านชนะ
  for (const text of ["", "<html>", "null", "[]", "{}", '{"result":null}', '{"result":{"rows":"x"}}', '{"result":{"rows":[null,1]}}']) {
    assert.deepEqual(parseReply(text, ["1", "2"], "11251"), { accepted: 0, rejected: 0, failed: [], complete: false }, text);
  }
});

test("parseReply: แถวไม่มี status หรือว่าง = ไม่ทราบผล ไม่นับว่าไม่รับ และเก็บแถวดิบ", () => {
  const reply = (row, vns = ["1"]) => parseReply(JSON.stringify({ status: 200, result: { rows: [row] } }), vns, "11251", [KEY]);
  for (const s of [{}, { status: "" }, { status: "  " }, { status: null }]) {
    const row = { vn: "1", statusCode: 200, message: "saved", ...s };
    assert.deepEqual(reply(row), { accepted: 0, rejected: 0, complete: false, failed: [{ vn: "1", status: "ไม่ระบุสถานะ", message: JSON.stringify(row) }] });
  }
  // มี status แต่ไม่มีข้อความ: ยังเป็นไม่รับ และเก็บแถวดิบที่ตัด key และปิดเลข 13 หลักแล้ว
  assert.deepEqual(reply({ vn: "1", status: 500, cid: 1234567890123, k: KEY }), {
    accepted: 0, rejected: 1, complete: true, failed: [{ vn: "1", status: "500", message: `{"vn":"1","status":500,"cid":${"*".repeat(13)},"k":"***"}` }],
  });
  // แถวยาวเกินที่เก็บ: ยังเห็นชื่อช่องครบ
  const long = reply({ vn: "1", detail: "ก".repeat(900), save_status: "x" }).failed[0].message;
  assert.ok(long.startsWith("ช่อง vn, detail, save_status ; {") && long.length === 500);
  // VN ในคำตอบคนละรูปแบบ: เก็บแถวนั้นไว้
  assert.deepEqual(reply({ vn: "0001", status: 200 }).failed, [{ vn: "1", status: null, message: 'คำตอบไม่มีผลของ VN นี้ ; แถวที่ 1: {"vn":"0001","status":200}' }]);
});

test("parseReply: คำตอบจริงไม่มี status รายแถว นับว่ารับเมื่อคำตอบผ่าน มี rowno และ VN กับหน่วยบริการตรง", () => {
  const vns = [vnOf(0), vnOf(1)];
  const reply = (o) => parseReply(JSON.stringify(real(visits(2), o)), vns, "11251");
  const ok = { accepted: 2, rejected: 0, failed: [], complete: true };
  assert.deepEqual(reply(), ok);
  assert.deepEqual(reply({ row: { rowno: "17959817" } }), ok);
  // ไม่ครบเงื่อนไข = ไม่ทราบผล เก็บแถวดิบ
  for (const o of [
    ...[undefined, null, 0, "0", "", -1, 1.5, "abc", "12x", true].map((rowno) => ({ row: { rowno } })),
    { row: { hospcode: "11252" } }, { row: { hospcode: undefined } }, { status: 500 }, { status: "error" }, { status: null },
  ]) {
    const r = reply(o);
    assert.deepEqual([r.accepted, r.rejected, r.complete, r.failed.length, r.failed[0].status], [0, 0, false, 2, "ไม่ระบุสถานะ"], JSON.stringify(o));
    assert.match(r.failed[0].message, /"visit_id"/);
  }
  const wrong = reply({ row: { vn: "999" } });
  assert.deepEqual([wrong.accepted, wrong.rejected, wrong.complete, wrong.failed[0].status], [0, 0, false, null]);
  // มี status รายแถว: ใช้ status ก่อน แม้มี rowno
  const failed = reply({ row: { status: 500, message: "bad" } });
  assert.deepEqual([failed.accepted, failed.rejected, failed.complete, failed.failed[0].message], [0, 2, true, "bad"]);
  // VN ซ้ำ: แถวที่ไม่ผ่านชนะ ไม่ว่าอยู่ก่อนหรือหลัง
  const [good] = real(visits(1)).result.rows;
  for (const rows of [[good, { ...good, rowno: 0 }], [{ ...good, rowno: 0 }, good]]) assert.equal(parseReply(JSON.stringify({ status: 200, result: { rows } }), [vnOf(0)], "11251").accepted, 0);
});

test("clean: ตัด key ปิดเลขบัตรทั้งแบบมีขีด ไม่แตะ VN และตัดความยาว", () => {
  assert.equal(clean(`${KEY} 1-2345-67890-12-3 1234567890123 11251-690412140341\0`, [KEY, ""]), `*** ${"*".repeat(13)} ${"*".repeat(13)} 11251-690412140341`);
  assert.equal(clean("ก".repeat(900)).length, 500);
});

/* ---------- route ---------- */

test("ไม่ login = 401 ; ไม่ใช่ admin ดูได้แต่ส่งไม่ได้ (403)", async () => {
  t.session = null;
  assert.equal((await get()).status, 401);
  assert.equal((await post({ date: DAY, scope: "all", fingerprint: FP })).status, 401);
  t.session = { user: { name: "ก", role: "user", userId: "7" } };
  const g = await get();
  assert.equal(g.status, 200);
  assert.equal(g.body.send, null);
  assert.equal((await post({ date: DAY, scope: "all", fingerprint: g.body.fingerprint })).status, 403);
  assert.deepEqual(t.events, []);
});

test("ส่งทั้งวัน: token ครั้งเดียว ทีละชุด บันทึก pending ก่อน แล้วบันทึกผล", async () => {
  t.rows = visits(101);
  t.onLogin = (b) => {
    assert.deepEqual(b, { api_key: KEY, secret_key: SECRET, apiKey: KEY, secretKey: SECRET, hospcode: "11251" });
    assert.equal(t.logs[0].status, "pending");
    assert.equal(JSON.parse(t.logs[0].payload).length, 101); // เก็บก่อนส่ง
    return Response.json({ token: TOKEN });
  };
  const g = await get();
  assert.deepEqual(g.body.send, { reason: null, target: "127.0.0.1:9", rest: null });
  const r = await viewAndPost();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: "sent", message: null, accepted_n: 101, rejected_n: 0, visits_n: 101, logged: true });
  assert.deepEqual(t.events, ["INSERT", "LOGIN", "SEND", "SEND", "SEND"]);
  assert.deepEqual(t.sent.map((d) => d.length), [50, 50, 1]);
  assert.deepEqual(t.sent.flat(), g.body.data); // ส่งตรงกับที่แสดง
  const [l] = t.logs;
  assert.deepEqual([l.date, l.scope, l.vn, l.visits_n, l.chunks_n, l.chunks_done, l.accepted_n, l.status, l.http_status, l.by, l.user], [DAY, "all", null, 101, 3, 3, 101, "sent", 200, "ผู้ดูแล", null]);
  assert.deepEqual(t.failed, []);
});

test("ทดลองส่ง 1 visit: ส่งเฉพาะ VN นั้น และเทียบเฉพาะ visit นั้น", async () => {
  const { body } = await get();
  const fingerprint = body.visit_fingerprints[1];
  t.rows = [{ ...t.rows[0], clinic_code: "002" }, ...t.rows.slice(1)]; // visit อื่นเปลี่ยน ไม่กระทบ
  const r = await post({ date: DAY, scope: "single", vn: vnOf(1), fingerprint });
  assert.equal(r.body.status, "sent");
  assert.deepEqual(t.sent.map((d) => d.map((v) => v.vn)), [[vnOf(1)]]);
  assert.deepEqual([t.logs[0].scope, t.logs[0].vn, t.logs[0].visits_n], ["single", vnOf(1), 1]);
  // fingerprint ของทั้งวันใช้กับ visit เดียวไม่ได้ และกลับกัน
  assert.equal((await post({ date: DAY, scope: "single", vn: vnOf(1), fingerprint: body.fingerprint, seen: "1" })).status, 409);
  assert.equal((await post({ date: DAY, scope: "all", fingerprint, seen: "1" })).status, 409);
  assert.equal((await post({ date: DAY, scope: "single", vn: "999", fingerprint, seen: "1" })).status, 400);
  assert.equal(t.sent.length, 1);
});

const payload = async (q) => {
  const res = await PAYLOAD({ nextUrl: new URL(`http://x/api?${q}`) });
  const out = { status: res.status, body: await res.json() };
  noSecrets(out);
  return out;
};

test("ข้อมูลที่ส่ง: เก็บตรงกับที่ส่งทุกช่องและลำดับ ดูราย visit ได้ และไม่อยู่ในประวัติของหน้า", async () => {
  await viewAndPost();
  assert.equal(t.logs[0].payload, JSON.stringify(t.sent.flat()));
  const { body } = await get();
  assert.equal(body.history[0].has_payload, true);
  assert.ok(!("payload" in body.history[0]));
  t.session = { user: { name: "ก", role: "user", userId: "7" } }; // เห็นได้เท่ากับตัวอย่างของหน้า
  assert.deepEqual(await payload("id=1"), { status: 200, body: { vns: [0, 1, 2].map(vnOf) } });
  const one = await payload(`id=1&vn=${vnOf(1)}`);
  assert.equal(JSON.stringify(one.body.visit), JSON.stringify(t.sent[0][1]));
  // SQL ของประวัติเลือกแค่ว่ามีหรือไม่ ไม่ดึงตัวข้อมูล
  let sql;
  const history = t.history;
  t.history = (p, s) => { sql = s; return history(p); };
  await get();
  assert.deepEqual(sql.match(/payload[^,]*/g), ["payload IS NOT NULL AS has_payload"]);
});

test("ข้อมูลที่ส่ง: 401, ค่าผิดรูป 400, ไม่พบ 404, ไม่ได้เก็บไว้, ยังไม่รัน migration 503", async () => {
  await viewAndPost();
  const read = t.stored;
  t.stored = () => assert.fail("ต้องไม่อ่านฐาน");
  for (const q of ["", "id=", "id=x", "id=-1", "id=1 OR 1", `id=${"9".repeat(19)}`, "id=1&vn=", "id=1&vn=1'"]) assert.equal((await payload(q)).status, 400, q);
  t.session = null;
  assert.equal((await payload("id=1")).status, 401);
  t.session = { user: { name: "ก", role: "user" } };
  t.stored = read;
  assert.equal((await payload("id=9")).status, 404);
  assert.equal((await payload("id=1&vn=999")).status, 404);
  t.logs[0].payload = null;
  for (const q of ["id=1", `id=1&vn=${vnOf(0)}`]) {
    const r = await payload(q);
    assert.equal(r.status, 404);
    assert.match(r.body.error, /ไม่ได้เก็บข้อมูลที่ส่งของครั้งนี้/);
  }
  t.stored = () => { throw Object.assign(new Error("no column"), { code: "42703" }); };
  assert.equal((await payload("id=1")).status, 503);
});

test("ค่าผิดรูป วันนี้ หรือวันอนาคต = 400 ไม่ส่ง ไม่บันทึก ; วันนี้ดูได้", async () => {
  for (const x of [
    { date: TODAY, fingerprint: FP }, { date: "9999-01-01", fingerprint: FP }, { date: "2026-02-30", fingerprint: FP }, { date: DAY }, { date: DAY, fingerprint: "x" },
    { date: DAY, fingerprint: FP, vn: "" }, { date: DAY, fingerprint: FP, vn: 1 }, { date: DAY, fingerprint: FP, vn: null }, { date: DAY, fingerprint: FP, vn: "1 OR 1" }, { date: DAY, fingerprint: FP, seen: 1 }, "{", "null",
    { date: DAY, fingerprint: FP, scope: "single" }, { date: DAY, fingerprint: FP, scope: undefined }, { date: DAY, fingerprint: FP, scope: "some" }, { date: DAY, fingerprint: FP, scope: "rest", vn: "1" },
  ]) {
    const b = typeof x === "string" ? x : { scope: "vn" in x ? "single" : "all", ...x };
    assert.equal((await post(b)).status, 400, JSON.stringify(b));
  }
  assert.match((await get(TODAY)).body.send.reason, /วันที่ผ่านมา/);
  assert.deepEqual(t.events, []);
});

test("409: HOSxP เปลี่ยน, มีการส่งใหม่กว่าที่เห็น, กดซ้อน", async () => {
  const { body } = await get();
  t.rows = visits(3, { clinic_code: "002" });
  assert.equal((await post({ date: DAY, scope: "all", fingerprint: body.fingerprint })).status, 409);
  t.rows = visits(3);
  const both = await Promise.all([1, 2].map(() => post({ date: DAY, scope: "all", fingerprint: body.fingerprint, seen: null })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const stale = await post({ date: DAY, scope: "all", fingerprint: body.fingerprint, seen: null });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /ประวัติ/);
  assert.equal((await post({ date: DAY, scope: "all", fingerprint: body.fingerprint, seen: "1" })).status, 200); // เห็นการส่งครั้งก่อนแล้ว
  assert.equal(t.sent.length, 2);
});

test("ปิดการส่ง: env ไม่ครบ = 503 บอกชื่อตัวแปร แต่ดูได้", async () => {
  delete process.env.MOPH_WAIT_SEND_ENABLED;
  const g = await get();
  assert.equal(g.body.visits, 3);
  assert.match(g.body.send.reason, /MOPH_WAIT_SEND_ENABLED/);
  assert.equal(g.body.send.target, null);
  const r = await post({ date: DAY, scope: "all", fingerprint: g.body.fingerprint });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /MOPH_WAIT_SEND_ENABLED/);
  assert.deepEqual(t.events, []);
});

test("ยังไม่รัน migration: ดูและดาวน์โหลดได้ ส่งไม่ได้ 503", async () => {
  t.history = missingTable;
  t.query = missingTable;
  const g = await get();
  assert.equal(g.status, 200);
  assert.equal(g.body.history, null);
  assert.match(g.body.send.reason, /migration/);
  assert.deepEqual((await get(DAY, "&download=1")).body, { data: g.body.data });
  const r = await post({ date: DAY, scope: "all", fingerprint: g.body.fingerprint });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /migration/);
  assert.deepEqual(t.events, []);
});

test("login ไม่ผ่านหรือไม่ได้คำตอบ = rejected ยังไม่ได้ส่งข้อมูล ไม่รั่ว key/token", async () => {
  for (const [onLogin, http, msg] of [
    [() => Response.json({ message: `bad key ${KEY} ${SECRET}` }, { status: 401 }), 401, /HTTP 401 bad key \*\*\* \*\*\*/],
    [() => Response.json({ access: TOKEN }), 200, /ไม่มี token/],
    [() => { throw new DOMException("x", "TimeoutError"); }, null, /30 วินาที/],
    [() => { throw new TypeError(`invalid ${KEY}`); }, null, /ยังไม่ได้ส่งข้อมูล/],
  ]) {
    t.logs.length = 0;
    t.onLogin = onLogin;
    const r = await viewAndPost();
    assert.equal(r.body.status, "rejected");
    assert.match(r.body.message, msg);
    assert.match(r.body.message, /ยังไม่ได้ส่งข้อมูล/);
    assert.deepEqual([t.logs[0].status, t.logs[0].http_status], ["rejected", http]);
    assert.equal(maybeReceived(t.logs[0]), false);
  }
  assert.equal(t.sent.length, 0);
});

test("ชุดที่สองไม่ได้คำตอบหรือ 5xx = unknown ไม่ลองซ้ำ ไม่ส่งชุดถัดไป", async () => {
  t.rows = visits(101);
  for (const [fail, http, msg] of [
    [() => { throw new DOMException("x", "TimeoutError"); }, null, /180 วินาที/],
    [() => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); }, null, /ECONNRESET/],
    [() => new Response(`gateway ${TOKEN}`, { status: 504 }), 504, /HTTP 504 gateway \*\*\*/],
  ]) {
    t.logs.length = t.sent.length = 0;
    t.onSend = (data, n) => (n === 2 ? fail() : accept(data));
    const r = await viewAndPost();
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.status, r.body.accepted_n], ["unknown", 50]);
    assert.match(r.body.message, msg);
    assert.match(r.body.message, /ชุดที่ 2 จาก 3.*เหลือ 1 visit/);
    assert.equal(/ไม่สำเร็จ|ล้มเหลว/.test(r.body.message), false);
    assert.equal(t.sent.length, 2);
    assert.deepEqual([t.logs[0].status, t.logs[0].chunks_done, t.logs[0].http_status], ["unknown", 1, http]);
  }
});

test("4xx/3xx: ชุดแรก = rejected, หลังมีชุดที่รับแล้ว = partial ; หยุดทันที", async () => {
  t.rows = visits(51);
  t.onSend = () => new Response("bad", { status: 302 });
  assert.equal((await viewAndPost()).body.status, "rejected");
  assert.equal(t.sent.length, 1);
  t.logs.length = t.sent.length = 0;
  t.onSend = (data, n) => (n === 2 ? Response.json({ messag: "too large" }, { status: 413 }) : accept(data));
  const r = await viewAndPost();
  assert.deepEqual([r.body.status, r.body.accepted_n], ["partial", 50]);
  assert.match(r.body.message, /HTTP 413 .*too large/);
});

test("ผลราย VN: รายที่ไม่รับบันทึกแยก และส่งชุดถัดไปต่อ", async () => {
  t.rows = visits(51);
  t.onSend = (data, n) => Response.json({ result: { rows: data.map((v, i) => ({ vn: v.vn, status: n === 1 && i === 0 ? 422 : 200, message: `m ${TOKEN}` })) } });
  const r = await viewAndPost();
  assert.deepEqual([r.body.status, r.body.accepted_n, r.body.rejected_n, r.body.message], ["partial", 50, 1, null]);
  assert.deepEqual(t.failed, [{ vn: vnOf(0), status: "422", message: "m ***" }]);
  assert.equal(t.sent.length, 2);
});

test("HTTP 200 แต่ไม่ได้ผลราย VN ครบ หรือไม่มีรายใดยืนยัน: ไม่บอกว่าสำเร็จ หยุดส่ง และส่งซ้ำต้องยืนยัน", async () => {
  t.rows = visits(51);
  t.onSend = () => Response.json({ status: 200, message: "saved" });
  const r = await viewAndPost();
  assert.deepEqual([r.body.status, r.body.accepted_n], ["unknown", 0]);
  assert.match(r.body.message, /ตอบกลับแล้วแต่ไม่ได้ระบุสถานะราย VN ครบ คำตอบ: \{"status":200,"message":"saved"\}/);
  assert.equal(t.sent.length, 1);
  t.logs.length = t.sent.length = 0;
  t.onSend = (data) => accept(data, "inserted"); // ค่าที่ยังไม่รู้จัก
  assert.equal((await viewAndPost()).body.status, "rejected");
  assert.equal(t.sent.length, 1);
  assert.equal(maybeReceived(t.logs[0]), true);
});

test("คำตอบจริงของส่วนกลาง: ส่ง 1 visit และหลายชุดจบเป็น sent ไม่มี VN ค้าง", async () => {
  t.rows = visits(101);
  t.onSend = (data) => Response.json(real(data));
  assert.deepEqual((await viewAndPost(vnOf(3))).body, { status: "sent", message: null, accepted_n: 1, rejected_n: 0, visits_n: 1, logged: true });
  t.sent.length = 0;
  assert.deepEqual((await viewAndPost()).body, { status: "sent", message: null, accepted_n: 101, rejected_n: 0, visits_n: 101, logged: true });
  assert.deepEqual(t.sent.map((d) => d.length), [50, 50, 1]);
  assert.deepEqual([t.logs[1].status, t.logs[1].chunks_done, t.failed], ["sent", 3, []]);
});

test("แถวไม่มี status: unknown ไม่ใช่ไม่รับ หยุดชุดถัดไป เก็บแถวดิบและส่วนหัวของคำตอบ", async () => {
  t.rows = visits(51);
  t.onSend = (data) => Response.json({ status: 200, message: `done ${TOKEN} 1234567890123`, result: { total: 200, rows: data.map((v, i) => ({ vn: v.vn, ...(i ? { status: 200 } : { visit_id: `11251-${v.vn}` }) })) } });
  const r = await viewAndPost();
  assert.deepEqual([r.body.status, r.body.accepted_n, r.body.rejected_n], ["unknown", 49, 0]);
  assert.equal(r.body.message, `ชุดที่ 1 จาก 2: ส่วนกลางตอบกลับแล้วแต่ไม่ได้ระบุสถานะราย VN ครบ คำตอบ: {"status":200,"message":"done *** ${"*".repeat(13)}","result.total":200,"result.rows":"50 แถว"} ; หยุดส่ง เหลือ 1 visit ที่ยังไม่ได้ส่ง`);
  assert.equal(t.sent.length, 1);
  assert.deepEqual(t.failed, [{ vn: vnOf(0), status: "ไม่ระบุสถานะ", message: `{"vn":"${vnOf(0)}","visit_id":"11251-${vnOf(0)}"}` }]);
  assert.deepEqual([t.logs[0].status, t.logs[0].rejected_n, maybeReceived(t.logs[0])], ["unknown", 0, true]);
});

test("บันทึกความคืบหน้าไม่ได้ระหว่างส่ง: หยุดส่ง ไม่ทราบผล ; บันทึกผลสุดท้ายไม่ได้: ยังบอกผลจริง", async () => {
  t.rows = visits(51);
  const query = t.query;
  t.query = (sql, p) => { if (sql.includes("SET chunks_done")) throw new Error("lost"); return query(sql, p); };
  const r = await viewAndPost();
  assert.deepEqual([r.body.status, r.body.accepted_n, r.body.logged], ["unknown", 50, false]);
  assert.equal(t.sent.length, 1);
  t.logs.length = t.sent.length = 0;
  t.query = (sql, p) => { if (sql.includes("SET status")) throw new Error("lost"); return query(sql, p); };
  const f = await viewAndPost();
  assert.deepEqual([f.body.status, f.body.logged], ["sent", false]);
  assert.equal(t.logs[0].status, "pending");
});

test("รหัสหน่วยบริการไม่ใช่ 5 หลัก หรือไม่มี visit = ไม่ส่ง", async () => {
  t.rows = visits(1, { hospcode: "" });
  assert.match((await get()).body.send.reason, /5 หลัก/);
  assert.equal((await viewAndPost()).status, 500);
  t.rows = [];
  assert.match((await get()).body.send.reason, /ไม่มีผู้ป่วยนอก/);
  assert.equal((await viewAndPost()).status, 400);
  assert.deepEqual(t.events, []);
});

/* ---------- ส่วนกลางช้า: หยุดก่อนครบเวลา และส่งเฉพาะที่เหลือ ---------- */

/** จำนวนที่เหลือตามที่หน้าเห็น */
const rest = async () => (await get()).body.send.rest;

test("เวลาไม่พออีกหนึ่งชุด: หยุดก่อนโดยรู้ผลครบ แล้วส่งเฉพาะที่เหลือจนครบ", async (ctx) => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  ctx.after(() => mock.timers.reset());
  t.rows = visits(251); // 6 ชุด
  t.onSend = (data) => { mock.timers.tick(150_000); return Response.json(real(data)); };
  const r = await viewAndPost();
  // เริ่มชุดได้เมื่อผ่านไปไม่เกิน 600 − 180 − 10 = 410 วินาที: 0, 150, 300 ; 450 ไม่พอ
  assert.deepEqual([r.status, r.body.status, r.body.accepted_n, r.body.rejected_n, r.body.logged], [200, "partial", 150, 0, true]);
  assert.match(r.body.message, /ส่งแล้ว 3 จาก 6 ชุด .*เหลือ 101 visit.*"ส่งเฉพาะที่เหลือ"/);
  assert.equal(t.sent.length, 3);
  assert.deepEqual([t.logs[0].status, t.logs[0].chunks_done], ["partial", 3]);
  assert.equal((await rest()).visits, 101);

  const r2 = await viewAndPost(undefined, "rest");
  assert.deepEqual([r2.body.status, r2.body.accepted_n, r2.body.visits_n], ["sent", 101, 101]);
  assert.deepEqual([t.logs[1].scope, t.logs[1].vn], ["rest", null]);
  assert.deepEqual(t.sent.flat().map((v) => v.vn), t.rows.map((v) => v.vn)); // ไม่ซ้ำ ไม่ขาด
  assert.equal((await rest()).visits, 0);
  const none = await viewAndPost(undefined, "rest");
  assert.equal(none.status, 409);
  assert.match(none.body.error, /ยืนยันรับแล้วด้วยข้อมูลปัจจุบัน/);
  assert.equal(t.logs.length, 2);
});

test("ใช้เวลาหมดก่อนชุดแรก: ไม่ส่ง ไม่บอกว่ารับ", async (ctx) => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  ctx.after(() => mock.timers.reset());
  t.onLogin = () => { mock.timers.tick(411_000); return Response.json({ token: TOKEN }); };
  const r = await viewAndPost();
  assert.deepEqual([r.body.status, r.body.accepted_n, t.sent.length], ["rejected", 0, 0]);
  assert.match(r.body.message, /ส่งแล้ว 0 จาก 1 ชุด/);
  assert.equal(maybeReceived(t.logs[0]), false);
  assert.equal(await rest(), null);
});

test("ที่เหลือหลังแต่ละผล: ยืนยันเฉพาะ VN ที่รู้ว่ารับ", async () => {
  const lost = () => { throw new DOMException("x", "TimeoutError"); };
  const second = (reply) => (data, n) => (n === 2 ? reply(data) : Response.json(real(data)));
  const after = async (n, onSend) => {
    t.logs.length = t.sent.length = 0;
    t.rows = visits(n);
    t.onSend = onSend;
    const { body } = await viewAndPost();
    const { body: page } = await get();
    const left = page.send.rest && page.data.filter((v) => !confirmedOf(t.confirmed()).has(v.vn)).map((v) => v.vn);
    assert.equal(page.send.rest?.visits, left?.length);
    return [body.status, left];
  };
  const all = visits(150).map((v) => v.vn);
  const tail = all.slice(50); // ชุดที่สองเป็นต้นไป
  assert.deepEqual(await after(150, (d) => Response.json(real(d))), ["sent", []]);
  // ไม่รับบางรายในชุดแรก: ลำดับหลังรายที่ไม่รับต้องไม่เลื่อน
  assert.deepEqual(await after(150, (d, n) => Response.json({ result: { rows: d.map((v, i) => ({ vn: v.vn, status: n === 1 && i < 2 ? 422 : 200 })) } })), ["partial", all.slice(0, 2)]);
  // ผลไม่ครบแต่มีแถว: รายที่มีผลในชุดนั้นยังยืนยัน
  assert.deepEqual(await after(150, second((d) => Response.json({ status: 200, result: { rows: real(d).result.rows.slice(1) } }))), ["unknown", [all[50], ...all.slice(100)]]);
  // ไม่มีแถวผลเลย, ไม่มีคำตอบ, 5xx, 4xx: ทั้งชุดและที่เหลือ
  assert.deepEqual(await after(150, second(() => Response.json({ status: 200, result: { rows: [] } }))), ["unknown", tail]);
  assert.deepEqual(await after(150, second(() => new Response("{}"))), ["unknown", tail]);
  assert.deepEqual(await after(150, second(lost)), ["unknown", tail]);
  assert.deepEqual(await after(150, second(() => new Response("x", { status: 504 }))), ["unknown", tail]);
  assert.deepEqual(await after(150, second(() => new Response("x", { status: 413 }))), ["partial", tail]);
  // ทุกแถวไม่รับ
  assert.deepEqual(await after(150, second((d) => accept(d, 422))), ["partial", tail]);
  // ชุดแรกไม่ได้คำตอบ หรือเข้าสู่ระบบไม่ได้ = ไม่มีที่ยืนยัน
  assert.deepEqual(await after(150, lost), ["unknown", null]);
  t.onLogin = () => new Response("no", { status: 401 });
  assert.deepEqual(await after(150, (d) => accept(d)), ["rejected", null]);
});

test("บันทึกหลุดกลางทาง (ค้าง pending): ทั้งครั้งไม่นับว่ายืนยัน แม้ accepted_n บันทึกแล้ว", async () => {
  t.rows = visits(60);
  const query = t.query;
  t.query = (sql, p) => { if (sql.includes("SET status")) throw new Error("lost"); return query(sql, p); };
  await viewAndPost();
  assert.deepEqual([t.logs[0].status, t.logs[0].accepted_n], ["pending", 60]);
  assert.equal(await rest(), null);
});

test("confirmedOf: ครั้งหลังชนะ ; ไม่รู้ผลลบการยืนยันเดิม ; ไม่ได้ส่งถึงคงของเดิม", () => {
  const log = (status, accepted_n, vns, fp, failed = []) => ({ status, accepted_n, failed, vns, fps: vns.map(() => fp) });
  const of = (...logs) => Object.fromEntries(confirmedOf(logs));
  const first = log("sent", 3, ["1", "2", "3"], "a");
  assert.deepEqual(of(first, log("sent", 1, ["2"], "b")), { 1: "a", 2: "b", 3: "a" }); // ข้อมูลใหม่กว่ายืนยันแล้ว
  assert.deepEqual(of(first, log("rejected", 0, ["2"], "b", ["2"])), { 1: "a", 3: "a" }); // ไม่รับ
  assert.deepEqual(of(first, log("unknown", 1, ["1", "2", "3"], "b")), { 1: "b" }); // 2 และ 3 อาจถึงแล้วด้วยข้อมูล b
  assert.deepEqual(of(first, log("pending", 1, ["1", "2"], "b")), { 3: "a" });
  assert.deepEqual(of(first, log("rejected", 0, ["1", "2", "3"], "b")), { 1: "a", 2: "a", 3: "a" }); // login ไม่ผ่านหรือ 4xx
  assert.deepEqual(of(first, log("partial", 1, ["1", "2", "3"], "b")), { 1: "b", 2: "a", 3: "a" }); // หยุดก่อนครบเวลา
  assert.deepEqual(of(log("unknown", 0, ["1"], "a"), log("sent", 1, ["1"], "a")), { 1: "a" });
});

test("ข้อมูลใน HOSxP เปลี่ยนหลังยืนยัน: อยู่ในที่เหลือ ; ส่งแล้วหายไป", async () => {
  await viewAndPost();
  assert.equal((await rest()).visits, 0);
  t.rows = t.rows.map((v, i) => (i === 1 ? { ...v, clinic_code: "002" } : v));
  assert.equal((await rest()).visits, 1);
  assert.equal((await viewAndPost(undefined, "rest")).body.status, "sent");
  assert.deepEqual(t.sent.at(-1).map((v) => [v.vn, v.clinic_code]), [[vnOf(1), "002"]]);
  assert.equal((await rest()).visits, 0);
});

test("ที่เหลือ: คำนวณใหม่ใน lock ไม่ตรงกับที่เห็น = 409 ; ประวัติใหม่กว่า = 409", async () => {
  await viewAndPost(vnOf(0));
  const { body } = await get();
  const { rest: seen } = body.send;
  assert.equal(seen.visits, 2);
  const b = { date: DAY, scope: "rest", fingerprint: seen.fingerprint, seen: "1" };
  assert.equal((await post({ ...b, fingerprint: body.fingerprint })).status, 409);
  const rows = t.rows;
  t.rows = [{ ...rows[0], clinic_code: "002" }, ...rows.slice(1)]; // รายที่ยืนยันแล้วกลับมาอยู่ในที่เหลือ
  assert.equal((await post(b)).status, 409);
  t.rows = rows;
  assert.match((await post({ ...b, seen: null })).body.error, /ประวัติ/);
  assert.equal(t.sent.length, 1);
  assert.equal((await post(b)).body.accepted_n, 2);
});

test("ส่งก่อนมีคอลัมน์ payload = ไม่นับว่ายืนยัน ; ผู้ใช้ทั่วไปไม่คำนวณที่เหลือ", async () => {
  await viewAndPost();
  t.logs[0].payload = null;
  assert.equal(await rest(), null);
  t.session = { user: { name: "ก", role: "user" } };
  t.confirmed = () => assert.fail("ต้องไม่อ่าน");
  const { body } = await get();
  assert.equal(body.send, null);
  assert.equal(body.history.length, 1);
});

test("ยังไม่รัน migration ของ rest: ดู ประวัติ ทั้งวัน และ 1 visit ใช้ได้ ; rest = 503 ก่อนส่ง", async () => {
  const query = t.query;
  t.query = (sql, p) => {
    if (sql.startsWith("INSERT INTO opd_wait_moph_send (") && p[1] === "rest") throw Object.assign(new Error("check"), { code: "23514" });
    return query(sql, p);
  };
  assert.equal((await viewAndPost(vnOf(0))).status, 200);
  t.events.length = 0;
  const r = await viewAndPost(undefined, "rest");
  assert.equal(r.status, 503);
  assert.match(r.body.error, /202612221500_opd_wait_moph_rest\.sql/);
  assert.deepEqual(t.events, []);
  assert.equal((await viewAndPost()).status, 200);
});

test("history=1: ความคืบหน้าอย่างเดียว ไม่อ่าน HOSxP และไม่คำนวณที่เหลือ", async () => {
  let during;
  const his = t.his;
  t.onSend = async (data) => {
    t.his = t.confirmed = () => assert.fail("ต้องไม่อ่าน");
    during = await get(DAY, "&history=1");
    return accept(data);
  };
  const r = await viewAndPost();
  t.his = his;
  assert.equal(r.body.status, "sent");
  assert.deepEqual(Object.keys(during.body), ["history"]);
  assert.deepEqual([during.body.history[0].running, during.body.history[0].chunks_done, "payload" in during.body.history[0]], [true, 0, false]);
  t.history = missingTable;
  assert.equal((await get(DAY, "&history=1")).status, 503);
  t.session = null;
  assert.equal((await get(DAY, "&history=1")).status, 401);
});

/* ---------- ส่งอัตโนมัติ ---------- */

const D = "2026-12-22";
const th = (s) => Date.parse(`${s.replace(" ", "T")}:00+07:00`);
const UPDATED = "2026-12-20 10:00:00.123456+07";
/** เวลาจำลอง แถวตั้งค่าที่เปิดไว้ และข้อมูล HOSxP แยกตามวัน */
const auto = (days, o = {}, now = `${D} 23:50`) => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: th(now) });
  t.days = days;
  t.read = [];
  t.his = (sql, [date]) => {
    if (sql !== VISIT_SQL) return [];
    t.read.push(date);
    return visits(t.days[date] ?? 0, { visit_date: date });
  };
  t.schedule = { enabled: true, send_time: "23:50", paused_until: null, first_enabled_on: D, updated_by: "ก", updated_at: UPDATED, updated_ms: th("2026-12-20 10:00"), last_run: null, complete_dates: [], ...o };
};
const minutes = (n) => mock.timers.tick(n * 60_000);
const runs = () => t.schedule.last_run;
const left = () => Object.fromEntries(runs().dates.map((d) => [d.date, d.left]));
const gateway = (status) => new Response("<html><head><title>504 Gateway\n Time-out</title></head><body><h1>x</h1></body></html>", { status });
const autoTest = (name, fn) => test(`อัตโนมัติ: ${name}`, async () => {
  try {
    await fn();
    noSecrets(t.schedule);
  } finally {
    mock.timers.reset();
  }
});

autoTest("ส่งข้อมูลของวันนี้ทีละ 50 visit จบแล้วไม่ทำซ้ำ ; วันว่างไม่ยิงและไม่มีประวัติ", async () => {
  auto({ [D]: 120, "2026-12-21": 0 }, { first_enabled_on: "2026-12-21" });
  await tick();
  assert.deepEqual(t.sent.map((d) => d.length), [50, 50, 20]);
  assert.deepEqual(t.logs.map((l) => [l.date, l.scope, l.by, l.user, l.status]), [[D, "rest", "ระบบส่งอัตโนมัติ", null, "sent"]]);
  assert.deepEqual([runs().done, runs().error, runs().attempts, left()], [true, null, 0, { [D]: 0, "2026-12-21": 0 }]);
  assert.deepEqual(t.schedule.complete_dates, ["2026-12-21"]); // วันของรอบเองยังไม่จบวัน จึงยังไม่นับครบ
  minutes(1);
  await tick();
  assert.equal(t.logs.length, 1);
  // คืนถัดไป: เหลือ 0 ของเมื่อวาน = ไม่ยิง แต่จดว่าครบ
  minutes(1439);
  t.days["2026-12-23"] = 1;
  await tick();
  assert.deepEqual(t.logs.map((l) => l.date), [D, "2026-12-23"]);
  assert.deepEqual(t.schedule.complete_dates, [D, "2026-12-21"]);
});

autoTest("ไม่ทำอะไรเมื่อปิด พัก env ไม่ครบ ยังไม่รัน migration หรือยังไม่ถึงเวลา", async () => {
  for (const o of [{ enabled: false }, { paused_until: D }]) {
    auto({ [D]: 1 }, o);
    await tick();
  }
  auto({ [D]: 1 }, {}, `${D} 23:49`);
  await tick();
  auto({ [D]: 1 });
  process.env.MOPH_WAIT_SEND_ENABLED = "false";
  await tick();
  process.env.MOPH_WAIT_SEND_ENABLED = "true";
  t.schedule = null;
  await tick();
  assert.deepEqual([t.events, t.logs, t.read], [[], [], []]);
});

autoTest("ขัดข้อง: รอ 2 นาทีแล้วส่งเฉพาะที่เหลือของวันเดิม ; หน้า HTML เก็บแค่ชื่อ", async () => {
  auto({ [D]: 100 });
  t.onSend = (data, n) => (n === 2 ? gateway(504) : accept(data));
  await tick();
  assert.deepEqual([runs().done, runs().attempts, left()], [false, 1, { [D]: 50 }]);
  assert.match(t.logs[0].message, /HTTP 504 \(หน้า HTML: 504 Gateway Time-out\)/);
  assert.ok(!t.logs[0].message.includes("<"));
  minutes(1);
  await tick();
  assert.equal(t.sent.length, 2);
  minutes(1);
  await tick();
  assert.deepEqual(t.sent[2].map((v) => v.vn), t.sent[1].map((v) => v.vn));
  assert.deepEqual([runs().done, runs().error, left()], [true, null, { [D]: 0 }]);
});

autoTest("ขัดข้องต่อเนื่อง: หยุดที่ 5 ครั้งรวมทุกวัน", async () => {
  auto({ [D]: 1, "2026-12-21": 1 }, { first_enabled_on: "2026-12-21" });
  t.onLogin = () => gateway(502);
  for (let i = 0; i < 20; i++) {
    await tick();
    minutes(1);
  }
  assert.equal(t.events.filter((e) => e === "LOGIN").length, 5);
  assert.deepEqual([runs().done, runs().attempts], [true, 5]);
  assert.match(runs().error, /5 ครั้ง/);
  assert.match(runs().dates[0].error, /HTTP 502 \(หน้า HTML/);
});

autoTest("key ใช้ไม่ได้ (401/403) = หยุดทั้งรอบ ไม่ลองใหม่", async () => {
  for (const status of [401, 403]) {
    auto({ [D]: 1, "2026-12-21": 1 }, { first_enabled_on: "2026-12-21" });
    t.events.length = 0;
    t.onLogin = () => Response.json({ message: "bad key" }, { status });
    await tick();
    minutes(5);
    await tick();
    assert.deepEqual(t.events.filter((e) => e !== "INSERT"), ["LOGIN"]);
    assert.match(runs().error, /MOPH_WAIT_API_KEY/);
  }
});

autoTest("VN ที่ไม่รับ: ไม่ส่งซ้ำในรอบเดียวกัน ไม่กันวันอื่น ; รอบถัดไปลองใหม่", async () => {
  auto({ [D]: 60, "2026-12-21": 2 }, { first_enabled_on: "2026-12-21" });
  const bad = vnOf(0);
  t.onSend = (data, n) => {
    if (n === 2) return gateway(502);
    const rows = data.map((v, i) => ({ status: v.vn === bad ? 400 : 200, message: "x", rowno: i + 1, vn: v.vn }));
    return Response.json({ status: 200, result: { rows } });
  };
  await tick();
  minutes(2);
  await tick();
  assert.deepEqual(t.sent.slice(2).map((d) => d.length), [10, 2]); // ที่เหลือของ D ไม่มี VN ที่ไม่รับ แล้วต่อวันก่อนหน้า
  assert.equal(t.sent[2].some((v) => v.vn === bad), false);
  assert.deepEqual([runs().done, runs().attempts, left()], [true, 1, { [D]: 1, "2026-12-21": 1 }]);
  assert.match(runs().dates[0].error, /ไม่รับ 1 visit/);
  assert.deepEqual(t.schedule.complete_dates, []);
  minutes(1438);
  t.sent.length = 0;
  t.onSend = (data) => accept(data);
  await tick();
  assert.deepEqual(t.sent.map((d) => d.map((v) => v.vn)), [[bad], [bad]]);
  assert.deepEqual(t.schedule.complete_dates, [D, "2026-12-21"]);
});

autoTest("ไม่รับทั้งชุด: ไม่วนส่งวันเดิม ไปวันถัดไป", async () => {
  auto({ [D]: 100, "2026-12-21": 1 }, { first_enabled_on: "2026-12-21" });
  t.onSend = (data, n) => accept(data, n === 1 ? 400 : 200);
  await tick();
  assert.deepEqual(t.sent.map((d) => d.length), [50, 1]);
  assert.deepEqual([runs().done, left()], [true, { [D]: 100, "2026-12-21": 0 }]);
});

autoTest("หมดช่วงเวลา: ข้ามเที่ยงคืนยังเป็นรอบเดิม ไม่เริ่มชุดที่ไม่ทันก่อน 00:13", async () => {
  auto({ [D]: 1000 });
  const at = [];
  t.onSend = (data) => {
    at.push(Date.now());
    minutes(2);
    return accept(data);
  };
  await tick();
  assert.ok(at.at(-1) > th("2026-12-23 00:00"));
  assert.ok(at.at(-1) + 190_000 <= th("2026-12-23 00:13"));
  assert.deepEqual([runs().date, runs().done, runs().attempts], [D, true, 0]);
  assert.match(runs().error, /หมดช่วงเวลา/);
  assert.equal(left()[D], 1000 - at.length * 50);
  await tick();
  assert.equal(t.sent.length, at.length);
});

autoTest("restart ระหว่างรอบ: ทำต่อเฉพาะที่เหลือ ไม่นับครั้งใหม่ ; พ้นช่วงแล้วไม่ทำ", async () => {
  auto({ [D]: 100 });
  const query = t.query;
  t.onSend = (data, n) => {
    if (n === 2) t.query = () => { throw new Error("killed"); }; // โปรเซสตาย: เขียนอะไรต่อไม่ได้
    return accept(data);
  };
  await assert.rejects(tick());
  t.query = query;
  assert.equal(runs().done, false);
  t.onSend = (data) => accept(data);
  t.logs[0].status = "unknown"; // ชุดแรกบันทึกแล้ว ชุดสองไม่รู้ผล
  minutes(1);
  await tick();
  assert.deepEqual(t.sent.slice(2).map((d) => d.length), [50]);
  assert.deepEqual([runs().done, left()], [true, { [D]: 0 }]);
  auto({ [D]: 1 }, { last_run: { ...runs(), done: false } }, "2026-12-23 00:13");
  t.events.length = 0;
  await tick();
  assert.deepEqual(t.events, []);
});

autoTest("มีคนส่งเองอยู่ = รอนาทีถัดไป ไม่นับครั้ง ; สองโปรเซสพร้อมกันส่งครั้งเดียว", async () => {
  auto({ [D]: 1 });
  t.locked = true;
  await tick();
  assert.deepEqual([t.events, runs().attempts, runs().done], [[], 0, false]);
  t.locked = false;
  minutes(1);
  await Promise.all([tick(), tick()]);
  assert.equal(t.sent.length, 1);
  assert.equal(runs().done, true);
});

autoTest("ปิดหรือพักระหว่างส่ง: จบชุดที่กำลังส่งแล้วหยุด ไม่ไปวันอื่น ; เปิดใหม่ในช่วงเวลาเดิมทำต่อ", async () => {
  for (const o of [{ enabled: false }, { paused_until: D }]) {
    auto({ [D]: 100, "2026-12-21": 1 }, { first_enabled_on: "2026-12-21" });
    t.logs.length = t.sent.length = 0;
    t.onSend = (data, n) => {
      if (n === 1) Object.assign(t.schedule, o);
      return accept(data);
    };
    await tick();
    assert.deepEqual(t.sent.map((d) => d.length), [50]);
    assert.deepEqual([t.logs[0].status, t.logs[0].accepted_n, runs().done, runs().attempts], ["partial", 50, false, 0]);
    assert.match(t.logs[0].message, /ปิดหรือพัก.*เหลือ 50 visit/);
    minutes(1);
    await tick();
    assert.equal(t.sent.length, 1);
    Object.assign(t.schedule, { enabled: true, paused_until: null });
    await tick();
    assert.deepEqual([t.sent.map((d) => d.length), runs().done], [[50, 50, 1], true]);
  }
});

autoTest("หลังพักหรือขัดข้องหลายวัน: ตามเก็บถึง 14 วัน เก่าก่อน ; วันที่ครบแล้วไม่อ่าน HOSxP ; ไม่ก่อนวันที่เปิดครั้งแรก เว้นแต่เคยส่ง", async () => {
  const all = Object.fromEntries(Array.from({ length: 22 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, "0")}`, 1]));
  auto(all, { first_enabled_on: "2026-12-13", complete_dates: ["2026-12-01", "2026-12-14", "2026-12-15", "2026-12-16"] });
  const log = (date, o) => t.logs.push({ id: String(t.logs.length + 1), date, scope: "single", by: "ก", visits_n: 1, accepted_n: 1, rejected_n: 0, status: "sent", payload: null, failed: [], ...o });
  log("2026-12-07"); // เกิน 14 วัน
  log("2026-12-09");
  log("2026-12-10", { scope: "all" }); // คนส่งครบแล้ว
  await tick();
  const order = [D, "2026-12-21", "2026-12-20", "2026-12-19", "2026-12-09", "2026-12-13", "2026-12-17", "2026-12-18"];
  assert.deepEqual(t.read, order);
  assert.deepEqual(t.logs.slice(3).map((l) => l.date), order);
  assert.equal(runs().done, true);
  // คืนถัดไปเหลือแค่วันล่าสุด
  t.read.length = 0;
  minutes(1440);
  await tick();
  assert.deepEqual(t.read, ["2026-12-23", D, "2026-12-21", "2026-12-20"]);
});

autoTest("บันทึกผลไม่ได้หลังส่ง = ไม่ถือว่าครบ ลองใหม่จากประวัติ", async () => {
  auto({ [D]: 1 });
  const query = t.query;
  t.query = (sql, p) => {
    if (sql.includes("finished_at")) throw new Error("lost");
    return query(sql, p);
  };
  await tick();
  t.query = query;
  assert.deepEqual([runs().done, runs().attempts, left()], [false, 1, { [D]: null }]);
});

const put = async (body) => {
  const res = await schedule.PUT(new Request("http://x/api", { method: "PUT", body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};

autoTest("PUT ตั้งค่า: 401/403/400/409/503 ไม่เขียน ; เปิดครั้งแรกจดวันไว้ ปิดแล้วเปิดใหม่ไม่เปลี่ยน", async () => {
  auto({}, { enabled: false, first_enabled_on: null });
  const BODY = { enabled: true, send_time: "15:00", paused_until: "2026-12-25", his_connect_off: true, updated_at: UPDATED };
  const before = structuredClone(t.schedule);
  t.session = null;
  assert.equal((await put(BODY)).status, 401);
  t.session = { user: { name: "ก", role: "user", userId: "7" } };
  assert.equal((await put(BODY)).status, 403);
  t.session = { user: { name: "ข", role: "admin", userId: "8" } };
  for (const b of [null, { ...BODY, send_time: "05:00" }, { ...BODY, paused_until: "2026-12-21" }, { ...BODY, his_connect_off: false }, { ...BODY, updated_at: undefined }, { ...BODY, updated_at: "x" }]) {
    assert.equal((await put(b)).status, 400, JSON.stringify(b));
  }
  assert.equal((await put({ ...BODY, updated_at: "2026-12-20 09:00:00+07" })).status, 409);
  assert.deepEqual(t.schedule, before);
  assert.equal((await put(BODY)).status, 200);
  assert.deepEqual([t.schedule.enabled, t.schedule.send_time, t.schedule.paused_until, t.schedule.first_enabled_on, t.schedule.updated_by], [true, "15:00", "2026-12-25", D, "ข"]);
  minutes(1440);
  assert.equal((await put({ ...BODY, enabled: false, paused_until: null })).status, 200);
  assert.equal((await put(BODY)).status, 200);
  assert.equal(t.schedule.first_enabled_on, D);
  t.schedule = null;
  const r = await put(BODY);
  assert.equal(r.status, 503);
  assert.match(r.body.error, /202612221800/);
});

autoTest("GET ตั้งค่า: ทุกคนที่ login เห็นสถานะ ; ยังไม่รัน migration บอกชื่อไฟล์ ส่วนอื่นใช้ได้ ; อ่านประวัติไม่ได้ไม่บอกว่าครบ", async () => {
  const read = async () => { const res = await schedule.GET(); return { status: res.status, body: await res.json() }; };
  auto({}, { paused_until: "2026-12-24", first_enabled_on: "2026-12-20" }, `${D} 10:00`);
  t.session = null;
  assert.equal((await read()).status, 401);
  t.session = { user: { name: "ก", role: "user", userId: "7" } };
  delete process.env.MOPH_WAIT_API_KEY;
  let g = await read();
  noSecrets(g);
  assert.deepEqual([g.body.next, g.body.schedule.paused_until, g.body.can_edit, g.body.incomplete], ["2026-12-25 23:50", "2026-12-24", false, ["2026-12-20", "2026-12-21"]]);
  assert.match(g.body.target_error, /MOPH_WAIT_API_KEY/);
  t.sentDates = missingTable;
  assert.equal((await read()).body.incomplete, null);
  t.schedule = null;
  g = await read();
  assert.deepEqual([g.status, g.body.schedule, g.body.next, g.body.last], [200, null, null, null]);
  assert.match(g.body.error, /202612221800_opd_wait_moph_schedule\.sql/);
  t.his = () => t.rows;
  assert.equal((await get(dayBefore(D))).status, 200);
});
