// รัน: node --test src/app/api/opd/wait-time/route.test.mjs
// เรียก route จริงกับฐานจำลอง (ไม่ต่อเน็ตและไม่ต่อฐาน) แล้วอ่านไฟล์ Excel กลับ
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import net from "node:net";
import { beforeEach, mock, test } from "node:test";
import ExcelJS from "exceljs";
import ts from "typescript";

net.Socket.prototype.connect = () => assert.fail("เทสต์ห้ามต่อเน็ต");
mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-24T10:00:00+07:00") });
const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "next/cache": stub("export const cacheLife = () => {}, cacheTag = () => {}, revalidateTag = (tag) => globalThis.t.cleared.push(tag);"),
  "@/auth": stub("export const auth = async () => globalThis.t.session;"),
  "@/lib/db": stub(`
    export const escapeLike = null, insightTransaction = null, insightExecute = null, insightExclusive = null;
    export const hisQuery = async (sql, params) => globalThis.t.his(sql, params);
    export const insightQuery = async (sql, params) => globalThis.t.insight(sql, params);`),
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

const visit = (vstdate, o) => ({ vstdate, hr: 8, main_dep: "010", appt: 0, is_er: 0, has_lab: 0, has_xray: 0, has_rx: 1, wait_screen: 600, screen: "60", wait_doctor: 1200, doctor: "300", lab: null, xray: null, wait_drug: 900, drug: 300, total: 3600, ...o });
const t = (globalThis.t = {});
beforeEach(() => {
  Object.assign(t, { session: { user: { name: "x" } }, cleared: [], months: [], running: 0, peak: 0 });
  t.his = async (sql, params) => {
    if (sql.includes("hospitalname")) return [{ hospitalname: "รพ.ทดสอบ" }];
    if (!sql.includes("wait_screen")) return [{ code: "010", name: "อายุรกรรม" }, { code: "020", name: "ศัลยกรรม" }];
    assert.equal(params.length, 10);
    t.months.push(params.slice(0, 2).join(" "));
    t.peak = Math.max(t.peak, ++t.running);
    await new Promise((r) => setImmediate(r));
    t.running--;
    return [visit(params[0]), visit(params[0], { main_dep: "020", appt: 1, total: 10800 }), visit(params[1], { total: null, wait_drug: null })];
  };
  t.insight = async (sql, params) => {
    t.sentParams = params;
    return [{ visit_date: "2026-10-01" }, { visit_date: "2026-10-02" }];
  };
});
const { GET, POST } = await import("./route.ts");
const url = (qs) => ({ nextUrl: new URL(`http://x/api/opd/wait-time?${qs}`) });
const FY = "start=2026-10-01&end=2026-12-24";
const TODAY = "start=2026-12-24&end=2026-12-24";
const get = (qs) => GET(url(qs));
const sheet = async (res) => {
  assert.equal(res.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
  const ws = wb.worksheets[0];
  const head = ws.getRow(2).values.slice(1);
  const rows = [];
  ws.eachRow((r, i) => i > 2 && rows.push(Object.fromEntries(head.map((h, c) => [h, r.getCell(c + 1).value]))));
  return { title: ws.getCell(1, 1).value, rows };
};

test("no session = 401 for GET and POST, and no query", async () => {
  t.session = null;
  t.his = t.insight = () => assert.fail("ห้ามอ่านฐาน");
  assert.equal((await get(TODAY)).status, 401);
  assert.equal((await POST(url(TODAY))).status, 401);
});

test("every bad parameter = 400 before any query", async () => {
  t.his = t.insight = () => assert.fail("ห้ามอ่านฐาน");
  const spans = ["", "start=2026-12-24", "start=2026-02-30&end=2026-03-01", "start=2026-12-24&end=2026-12-23", "start=2026-12-24&end=2026-12-25", "start=2024-09-30&end=2024-10-05", "start=2025-12-23&end=2026-12-24"];
  for (const qs of spans) {
    assert.equal((await get(qs)).status, 400, qs);
    assert.equal((await POST(url(qs))).status, 400, qs);
  }
  for (const qs of ["deps=1'%20OR%201", "appt=2", "appt=", "compare=2", "format=csv", "view=x"]) assert.equal((await get(`${TODAY}&${qs}`)).status, 400, qs);
});

test("today reads only today: no trend, marked as not complete", async () => {
  const body = await (await get(TODAY)).json();
  assert.deepEqual(t.months, ["2026-12-24 2026-12-24"]);
  assert.deepEqual([body.start, body.end, body.unit, body.points, body.open_day], ["2026-12-24", "2026-12-24", null, [], true]);
  assert.deepEqual([body.total.visits, body.total.n.TOTAL], [3, 2]);
  assert.deepEqual([t.sentParams, body.sent], [["2026-12-24", "2026-12-24"], { days: 0, of: 1 }]);
  assert.equal((await (await get("start=2026-12-23&end=2026-12-23")).json()).open_day, false);
});

test("366 days is the longest range", async () => {
  const body = await (await get("start=2025-12-24&end=2026-12-24")).json();
  assert.equal(body.unit, "month");
  assert.equal(body.points.length, 13);
  assert.deepEqual([t.months[0], t.months[1], t.months.at(-1)], ["2025-12-24 2025-12-31", "2026-01-01 2026-01-31", "2026-12-01 2026-12-24"]);
  assert.deepEqual([body.points[0].key, body.points[0].start, body.points.at(-1).end], ["2025-12", "2025-12-24", "2026-12-24"]);
});

test("a range over months: two reads at a time, filters apply, sent days counted against days with visits", async () => {
  const body = await (await get(FY)).json();
  assert.deepEqual(t.months, ["2026-10-01 2026-10-31", "2026-11-01 2026-11-30", "2026-12-01 2026-12-24"]);
  assert.equal(t.peak, 2);
  assert.deepEqual([body.total.visits, body.total.n.TOTAL, body.total.complete], [9, 6, 6]);
  assert.deepEqual([body.unit, body.points.map((p) => p.agg.visits)], ["month", [3, 3, 3]]);
  // มี visit 6 วัน ส่งครบ 2 วัน แต่ 2 ต.ค. ไม่มี visit
  assert.deepEqual(body.sent, { days: 1, of: 6 });
  const filtered = await (await get(`${FY}&deps=020&appt=1`)).json();
  assert.equal(filtered.total.visits, 3);
  // แผนกที่กรองอยู่ต้องยังเลือกออกได้ แม้ช่วงนี้ไม่มีผู้รับบริการ
  assert.deepEqual((await (await get(`${FY}&deps=030`)).json()).dep_options.map((d) => d.code).sort(), ["010", "020", "030"]);
});

test("insight unreadable = sent is null, the rest still works", async () => {
  mock.method(console, "error", () => {}, { times: 1 });
  t.insight = async () => { throw new Error("relation does not exist"); };
  const body = await (await get(FY)).json();
  assert.equal(body.sent, null);
  assert.equal(body.total.visits, 9);
});

test("compare: the same days of the previous two years, not before the first selectable day", async () => {
  const ends = async (qs) => (await (await get(`${qs}&compare=1`)).json()).years.map((y) => [y.start, y.end, y.time]);
  assert.deepEqual(await ends(FY), [["2024-10-01", "2024-12-24", "none"], ["2025-10-01", "2025-12-24", "ok"], ["2026-10-01", "2026-12-24", "ok"]]);
  assert.ok(t.months.includes("2025-12-01 2025-12-24") && !t.months.includes("2025-12-01 2025-12-31"));
  assert.deepEqual((await ends("start=2026-08-15&end=2026-10-03")).map((y) => y[0]), ["2025-08-15", "2026-08-15"]);
  assert.deepEqual((await ends("start=2024-12-01&end=2024-12-01")).map((y) => y[0]), ["2024-12-01"]);
});

test("Excel of both views opens and matches the data", async () => {
  const main = await sheet(await get(`${FY}&format=xlsx&deps=010`));
  assert.match(main.title, /ระยะเวลารอคอย OPD · รพ\.ทดสอบ · วันรับบริการ 1 ต\.ค\. 2569–24 ธ\.ค\. 2569 · แผนก อายุรกรรม · ข้อมูลยังไม่ครบวัน/);
  assert.equal(main.rows[0]["ครั้ง"], 6);
  assert.equal(main.rows[0]["ภายใน 120 นาที (ครั้ง)"], 3);
  assert.equal(main.rows.filter((r) => r["ส่วน"] === "รายเดือน").length, 3);
  const day = await sheet(await get("start=2026-12-22&end=2026-12-23&format=xlsx"));
  assert.deepEqual(day.rows.filter((r) => r["ส่วน"] === "รายวัน").map((r) => [r["รายการ"], r["ครั้ง"]]), [["22 ธ.ค. 2569", 2], ["23 ธ.ค. 2569", 1]]);
  const one = await sheet(await get(`${FY}&format=xlsx&view=onepage`));
  assert.match(one.title, /^สรุประยะเวลารอคอย OPD/);
  assert.equal(one.rows[0]["ต่างจากปีก่อน (นาที ติดลบ = เร็วขึ้น)"], 0);
  assert.equal(one.rows.filter((r) => r["ส่วน"] === "ช่วงวันเดียวกันแต่ละปี").length, 3);
  assert.ok(one.rows.some((r) => r["ส่วน"] === "ประเด็นสำคัญ"));
});

test("refresh clears every month the range touches, but not data read less than 30 seconds ago", async (ctx) => {
  assert.equal((await POST(url(FY))).status, 200);
  assert.deepEqual(t.cleared, []);
  // สองเดือนแรกอ่านเสร็จก่อน แล้วเวลาเดินไป 31 วินาทีตอนอ่านเดือนที่สาม
  const his = t.his;
  t.his = (sql, params) => {
    if (params?.[0] === "2026-10-01") mock.timers.tick(31_000);
    return his(sql, params);
  };
  ctx.after(() => mock.timers.setTime(Date.parse("2026-12-24T10:00:00+07:00")));
  await POST(url("start=2026-08-15&end=2026-10-03"));
  assert.deepEqual(t.cleared, ["opd-wait-time:2026-08", "opd-wait-time:2026-09"]);
});
