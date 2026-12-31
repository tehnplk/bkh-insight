// รัน: node --test src/app/api/admin/telegram/
// เรียก route จริงกับฐานจำลองและ fetch จำลอง (ห้ามยิง Telegram จริง) ; ภาพสร้างด้วย sharp และฟอนต์ใน repo จริง
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import ts from "typescript";

process.chdir(fileURLToPath(new URL("../../../../../", import.meta.url))); // เหมือน next start
net.Socket.prototype.connect = () => assert.fail("เทสต์ห้ามต่อเน็ต");
const BOT = "123456:AAbbCCddEEffGGhhIIjjKKll-_0123456789";
const CHAT = "-1001234567890";
globalThis.fetch = async (url, init) => {
  const method = url.match(/^https:\/\/api\.telegram\.org\/bot(.+)\/(\w+)$/);
  assert.equal(method?.[1], BOT);
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "manual");
  const form = await new Response(init.body, { headers: init.headers }).formData();
  t.sent.push({ method: method[2], form, bytes: Buffer.from(init.body).toString("latin1") });
  return t.onTelegram(t.sent.length);
};

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.t.session;"),
  "@/lib/db": stub(`
    export class InsightBusyError extends Error {}
    export const escapeLike = null, insightTransaction = null, insightExecute = null, insightExclusive = null;
    export const hisQuery = async (sql, params) => globalThis.t.his(sql, params);
    export const insightQuery = async (sql, params) => globalThis.t.query(sql, params);`),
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
const route = await import("./route.ts");
const { DAY_SQL, tick, WARD_SQL } = await import("./job.ts");
const { captionOf, dateOf, HEIGHT, nextRound, roundsError, svgOf, toCounts, WIDTH } = await import("./picture.ts");
const { accidentSvg, provinceOf } = await import("./accident-picture.ts");
const { renderPng } = await import("./render.ts");
const { CASES_SQL, MISSING_V_SQL } = await import("../../opd/accident/accident.ts");
const { buildMessage, plainText } = await import("../../opd/accident/telegram/message.ts");

const at = (iso) => Date.parse(`${iso}:00+07:00`);
const ROUNDS = [{ time: "06:00", day: "yesterday" }, { time: "18:00", day: "today" }];
/** SUM ของ MySQL มาเป็นข้อความ */
const DAY = { total: 495, er: "126", t1: "3", t2: "11", t3: "43", t4: "38", t5: "27", er_nolevel: "4", admitted: "20", refer: 23, acc: "21", road: "10" };
const COUNTS = toCounts({ ...DAY, ip_ward: "88", ip_home: "6" });
const kase = (i, o = {}) => ({ vn: `69122210000${i}`, hn: "000123", cid: "1650100123456", patient_name: "นายสมชาย ใจกล้า", visit_date: "2026-12-30", visit_time: "12:00:00", status: "กลับบ้าน", dx_list: "S010 | V299", alcohol: 0, ...o });
const RUN = { id: "9", auto: true, start_date: "2026-12-22", end_date: "2026-12-31", status: "done", total_n: 3, sent_n: 3, failed_n: 0, skipped_n: 0, sync_ok: true, message: null, running: false, started_at: "2026-12-31 18:00:03+07", problems: [] };
const SCHEDULE = { enabled: true, start_date: "2026-12-22", end_date: null, off_reason: null, updated_by: null, updated_at: "2026-12-22 09:00:00+07", last_at: null, last_ms: at("2026-12-31T18:00") };
const down = () => {
  throw new Error("HOSxP ล่ม");
};
const missing = () => {
  throw Object.assign(new Error("no table"), { code: "42P01" });
};
const logged = [];
console.error = (...a) => logged.push(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(" "));

let t;
const setNow = (iso) => mock.timers.setTime(at(iso));
beforeEach(() => {
  process.env.TELEGRAM_BOT_TOKEN = BOT;
  process.env.TELEGRAM_CHAT_ID = CHAT;
  logged.length = 0;
  mock.timers.enable({ apis: ["Date"], now: at("2026-12-31T18:00") });
  t = globalThis.t = {
    session: { user: { name: "ผู้ดูแล", role: "admin" } },
    set: { enabled: true, rounds: ROUNDS, accident: false, updated_at: "2026-12-30 09:00:00.123456+07", updated_ms: 0 },
    rows: [], sent: [], days: [], schedule: SCHEDULE, runs: [RUN], cases: [kase(1), kase(2, { status: "เสียชีวิต", dx_list: "V435", alcohol: 1 }), kase(3, { visit_date: "2026-12-24", status: null })],
    onTelegram: () => Response.json({ ok: true, result: {} }),
    onDay: () => [DAY], onCases: () => t.cases, onMissing: () => [{}, {}],
    his(sql, params) {
      if (sql === DAY_SQL) {
        t.days.push(params);
        return t.onDay();
      }
      if (sql === WARD_SQL) return [{ ip_ward: "88", ip_home: "6" }];
      if (sql === CASES_SQL) return t.onCases();
      if (sql === MISSING_V_SQL) return t.onMissing();
      assert.match(sql, /FROM opdconfig/);
      return [{ hosname: "รพ.<ทดสอบ>&" }];
    },
    query(sql, p) {
      if (sql.startsWith("SELECT enabled, rounds")) return t.set ? [structuredClone(t.set)] : missing();
      if (sql.startsWith("SELECT id, slot")) return t.set ? [] : missing();
      if (sql.startsWith("SELECT s.enabled")) return t.schedule ? [structuredClone(t.schedule)] : [];
      if (sql.startsWith("SELECT s.id")) return structuredClone(t.runs);
      if (sql.startsWith("WITH saved")) {
        if (!t.set) missing();
        t.saved = p;
        return p[4] === t.set.updated_at ? [{ id: 1 }] : [];
      }
      if (sql.startsWith("INSERT INTO telegram_dashboard_log AS t (slot")) {
        const old = t.rows.find((r) => r.slot === p[0]);
        if (!old) t.rows.push({ id: String(t.rows.length + 1), slot: p[0], status: "pending", tries: 1, retry: null });
        else if (old.status === "failed" && old.retry !== null && old.retry <= Date.now() && old.tries < p[1]) Object.assign(old, { status: "pending", tries: old.tries + 1, retry: null });
        else return [];
        return [structuredClone(old ?? t.rows.at(-1))];
      }
      if (sql.startsWith("INSERT INTO telegram_dashboard_log (sent_by")) {
        t.rows.push({ id: String(t.rows.length + 1), slot: null, status: "pending", tries: 1, by: p[0], user: p[1] });
        return [structuredClone(t.rows.at(-1))];
      }
      assert.ok(sql.startsWith("UPDATE telegram_dashboard_log"), sql);
      Object.assign(t.rows[p[0] - 1], { status: p[1], http: p[2], message: p[3], retry: p[4] === null ? null : Date.now() + p[4] * 1000 });
      return [];
    },
  };
});
afterEach(() => {
  mock.timers.reset();
  const seen = JSON.stringify([logged, t.rows]);
  assert.ok(!seen.includes(BOT) && !seen.includes(BOT.split(":")[1]) && !seen.includes(CHAT), "token หรือ chat id รั่ว");
});

const get = (q = "") => {
  const url = `http://x/api/admin/telegram${q}`;
  return route.GET(Object.assign(new Request(url), { nextUrl: new URL(url) }));
};
const put = (body) => route.PUT(new Request("http://x", { method: "PUT", body: JSON.stringify(body) }));
const post = (body) => route.POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }));
const sizeOf = async (png) => {
  const { format, width, height } = await sharp(png).metadata();
  return [format, width, height];
};
const board = (o = {}) => ({ counts: COUNTS, hosname: "รพ.ทดสอบ", date: "2026-12-31", now: at("2026-12-31T18:00"), ...o });
const report = (o = {}) => ({ hosname: "รพ.ทดสอบ", range: { start: "2026-12-22", end: "2026-12-31" }, now: at("2026-12-31T18:01"), since: { from: at("2026-12-30T18:01"), to: at("2026-12-31T18:01") }, cases: t.cases, missingV: 2, schedule: t.schedule, runs: t.runs, ...o });
/** FormData เปลี่ยน \n เป็น \r\n ตามมาตรฐาน multipart */
const captionAt = (i) => t.sent.at(i).form.get("caption").replaceAll("\r\n", "\n");
/** ข้อความในภาพ ตามลำดับ */
const texts = (svg) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);

test("ยอด: SUM เป็นข้อความได้ ; ค่าว่าง ติดลบ หรือไม่ใช่ตัวเลข = throw", () => {
  assert.equal(COUNTS.er, 126);
  for (const bad of [undefined, null, "x", -1, "1.5"]) assert.throws(() => toCounts({ ...DAY, ip_ward: 1, ip_home: 1, er: bad }), /er/);
});

test("ภาพ: วันนี้กับเมื่อวาน เลขครบ คั่นหลักพัน ศูนย์แสดง 0 และ escape ชื่อโรงพยาบาล", () => {
  const today = texts(svgOf(board()));
  for (const s of ["ผู้รับบริการวันนี้", "รพ.ทดสอบ · 31 ธ.ค. 2569 18:00 น.", "495", "ณ 18:00 น.", "Home ward อีก 6", "ใบส่งต่อ", "รวม OPD และผู้ป่วยใน", "ยังไม่ลงระดับ 4 ราย"]) assert.ok(today.includes(s), s);
  const i = today.indexOf("อุบัติเหตุที่ ER");
  assert.deepEqual(today.slice(i + 1, i + 7), ["ทั้งหมด", "21", "จราจร", "10", "อื่นๆ", "11"]);
  const y = texts(svgOf(board({ date: "2026-12-30", now: at("2026-12-31T06:00") })));
  for (const s of ["สรุปผู้รับบริการเมื่อวาน", "รพ.ทดสอบ · 30 ธ.ค. 2569 ทั้งวัน", "ณ 31 ธ.ค. 06:00 น."]) assert.ok(y.includes(s), s);
  const all = (n) => Object.fromEntries(Object.keys(COUNTS).map((k) => [k, n]));
  assert.ok(texts(svgOf(board({ counts: all(99999) }))).includes("99,999"));
  assert.equal(texts(svgOf(board({ counts: all(0) }))).filter((s) => s === "0").length, 13);
  assert.ok(svgOf(board({ hosname: "<b>\u0007A&B" })).includes("&lt;b&gt; A&amp;B"));
});

test("ข้อความใต้ภาพ: เลขเดียวกับภาพ ไม่ถึง 1,024 ตัวอักษร", () => {
  const text = captionOf(board());
  for (const s of ["ผู้ป่วยนอก 495", "ผู้ป่วยใน ณ 18:00 น. 88 (Home ward อีก 6)", "ใบส่งต่อ 23 (รวม OPD และผู้ป่วยใน)", "อุบัติเหตุที่ ER 21", "จราจร 10", "อื่นๆ 11", "1 Resuscitation 3", "ยังไม่ลงระดับ 4 ราย"]) assert.ok(text.split("\n").includes(s), s);
  const big = Object.fromEntries(Object.keys(COUNTS).map((k) => [k, 9_999_999]));
  assert.ok(captionOf(board({ hosname: "ก".repeat(500), counts: big, date: "2026-12-30" })).length < 900);
});

test("วันของรอบ: ใช้เวลาของรอบ ไม่ใช่เวลาที่ส่ง รวมข้ามปี", () => {
  assert.deepEqual([dateOf("today", at("2026-12-31T23:59")), dateOf("today", at("2027-01-01T00:00")), dateOf("yesterday", at("2027-01-01T00:00")), dateOf("yesterday", at("2026-12-31T06:00"))], ["2026-12-31", "2027-01-01", "2026-12-31", "2026-12-30"]);
});

test("รอบ: ตรวจค่า และรอบถัดไป", () => {
  assert.equal(roundsError(ROUNDS), null);
  for (const bad of [null, [], [{ time: "6:00", day: "today" }], [{ time: "06:00", day: "x" }], [null], [ROUNDS[0], { time: "06:00", day: "today" }], Array.from({ length: 13 }, (_, i) => ({ time: `${10 + i}:00`, day: "today" }))]) assert.ok(roundsError(bad), JSON.stringify(bad));
  assert.deepEqual(nextRound(ROUNDS, at("2026-12-31T06:00")), { at: "2026-12-31 18:00", day: "today" });
  assert.deepEqual(nextRound(ROUNDS, at("2026-12-31T18:00")), { at: "2027-01-01 06:00", day: "yesterday" });
});

test("ฟอนต์: ภาพ PNG ขนาดถูกต้อง ; ฟอนต์หายหรือเสีย = error ไม่ใช่ภาพกล่อง", async () => {
  assert.deepEqual(await sizeOf(await renderPng(svgOf(board()))), ["png", WIDTH, HEIGHT]);
  const dir = mkdtempSync(path.join(tmpdir(), "bkh-font-"));
  try {
    await assert.rejects(renderPng(svgOf(board()), dir), /Sarabun-Regular\.ttf/);
    cpSync("scripts/telegram-dashboard/fonts.conf", path.join(dir, "fonts.conf"));
    for (const f of ["Regular", "Bold"]) writeFileSync(path.join(dir, `Sarabun-${f}.ttf`), "x");
    await assert.rejects(renderPng(svgOf(board()), dir), /โหลดฟอนต์ Sarabun ไม่ได้/); // เครื่องมีฟอนต์ไทยก็ต้องไม่ถูกใช้
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("รอบอัตโนมัติ: 18:00 ส่งยอดวันนี้ภาพเดียว ครั้งเดียว ; ไม่มีข้อมูลรายคน", async () => {
  await tick();
  await tick();
  assert.equal(t.sent.length, 1);
  const { method, form } = t.sent[0];
  assert.equal(method, "sendPhoto");
  assert.deepEqual([...form.keys()].sort(), ["caption", "chat_id", "photo"]);
  assert.equal(form.get("chat_id"), CHAT);
  assert.match(captionAt(0), /^ผู้รับบริการวันนี้\nรพ\.<ทดสอบ>& · 31 ธ\.ค\. 2569 18:00 น\./);
  assert.deepEqual(await sizeOf(Buffer.from(await form.get("photo").arrayBuffer())), ["png", WIDTH, HEIGHT]);
  assert.deepEqual(t.days, [["2026-12-31", "2026-12-31"]]);
  assert.equal(t.rows[0].status, "sent");
});

test("รอบอัตโนมัติ: 06:00 ส่งเมื่อวาน ; รอบ 23:50 ที่ส่งหลังเที่ยงคืนยังเป็นวันของรอบ ; เกิน 1 ชั่วโมงหรือก่อนบันทึกไม่ส่ง", async () => {
  setNow("2026-12-31T06:01");
  await tick();
  t.set.rounds = [{ time: "23:50", day: "today" }];
  setNow("2027-01-01T00:05");
  await tick();
  assert.deepEqual(t.days.map((d) => d[0]), ["2026-12-30", "2026-12-31"]);
  assert.match(captionAt(1), /^สรุปผู้รับบริการเมื่อวาน\n.* 31 ธ\.ค\. 2569 ทั้งวัน/);
  setNow("2027-01-01T00:50");
  await tick();
  t.set.updated_ms = at("2027-01-01T23:51");
  setNow("2027-01-01T23:52");
  await tick();
  t.set = { ...t.set, updated_ms: 0, enabled: false };
  await tick();
  assert.equal(t.sent.length, 2);
});

test("สองโปรเซสในนาทีเดียวกันส่งครั้งเดียว", async () => {
  await Promise.all([tick(), tick()]);
  assert.equal(t.sent.length, 1);
});

test("อ่าน HOSxP ไม่ได้: ไม่ส่งภาพ ลองใหม่ทุก 5 นาที ไม่เกิน 3 ครั้ง", async () => {
  t.onDay = down;
  for (const m of ["00", "04", "05", "10", "15", "20"]) {
    setNow(`2026-12-31T18:${m}`);
    await tick();
  }
  assert.equal(t.sent.length, 0);
  assert.deepEqual([t.days.length, t.rows.length, t.rows[0].tries, t.rows[0].retry], [3, 1, 3, null]);
  assert.match(t.rows[0].message, /อ่านข้อมูลจาก HOSxP ไม่สำเร็จ ยังไม่ได้ส่ง/);
});

test("Telegram: 429 และ 500 ลองใหม่ ; 400 และไม่ได้คำตอบไม่ลอง ; ไม่เก็บ token", async () => {
  const cases = [
    [() => Response.json({ ok: false, description: "Too Many", parameters: { retry_after: 30 } }, { status: 429 }), 30],
    [() => new Response("bad", { status: 500 }), 300],
    [() => Response.json({ ok: false, description: `chat ${CHAT} not found bot${BOT}` }, { status: 400 }), null],
    [() => { throw new Error(`timeout https://api.telegram.org/bot${BOT}/sendPhoto`); }, null],
    [() => Response.json({ ok: false }), null],
  ];
  for (const [reply, retry] of cases) {
    t.rows = [];
    t.onTelegram = reply;
    await tick();
    assert.equal(t.rows[0].status, "failed");
    assert.equal(t.rows[0].retry, retry === null ? null : Date.now() + retry * 1000);
  }
});

test("อัลบั้ม: ในช่วงและติ๊กแนบ = sendMediaGroup สองภาพ ข้อความอยู่ภาพแรก ; นอกช่วง = ภาพเดียว", async () => {
  t.set.accident = true;
  t.onTelegram = () => Response.json({ ok: true, result: [{ message_id: 1 }, { message_id: 2 }] });
  await tick();
  const { method, form, bytes } = t.sent[0];
  assert.equal(method, "sendMediaGroup");
  assert.deepEqual([...form.keys()].sort(), ["accident", "chat_id", "media", "photo"]);
  const [a, b] = JSON.parse(form.get("media"));
  assert.deepEqual([a.type, a.media, b], ["photo", "attach://photo", { type: "photo", media: "attach://accident" }]);
  assert.match(a.caption, /^ผู้รับบริการวันนี้/);
  for (const k of ["photo", "accident"]) assert.equal((await sizeOf(Buffer.from(await form.get(k).arrayBuffer())))[0], "png");
  for (const s of ["1650100123456", "000123", "69122210000"]) assert.ok(!bytes.includes(s));
  assert.equal(t.rows[0].status, "sent");
  // คำตอบไม่ชัด = ห้ามส่งอัลบั้มซ้ำ
  t.rows = [];
  t.onTelegram = () => { throw new Error("timeout"); };
  await tick();
  assert.deepEqual([t.rows[0].status, t.rows[0].retry], ["failed", null]);

  t.rows = [];
  t.onTelegram = () => Response.json({ ok: true, result: {} });
  t.schedule = { ...SCHEDULE, end_date: "2026-12-23" }; // ส่งถึง 30 ธ.ค.
  await tick();
  assert.equal(t.sent.at(-1).method, "sendPhoto");
  assert.doesNotMatch(captionAt(-1), /ไม่สำเร็จ/);
});

test("อ่านข้อมูลอุบัติเหตุไม่ได้: ลองใหม่ทั้งรอบ ครั้งสุดท้ายส่งภาพแรกพร้อมบอกว่าขาด", async () => {
  const fails = [() => (t.onCases = down), () => (t.schedule = null)];
  for (const fail of fails) {
    t.set.accident = true;
    t.rows = [];
    t.sent = [];
    fail();
    setNow("2026-12-31T18:00");
    await tick();
    assert.deepEqual([t.sent.length, t.rows[0].status, t.rows[0].message], [0, "failed", "สร้างภาพอุบัติเหตุช่วงปีใหม่ไม่สำเร็จ ยังไม่ได้ส่ง"]);
    setNow("2026-12-31T18:05");
    await tick();
    assert.equal(t.sent.length, 0);
    setNow("2026-12-31T18:10");
    await tick();
    assert.equal(t.sent.length, 1);
    assert.equal(t.sent[0].method, "sendPhoto");
    assert.match(captionAt(0), /\n\nสร้างภาพอุบัติเหตุช่วงปีใหม่ไม่สำเร็จ$/);
    assert.equal(t.rows[0].status, "sent");
  }
  // เหลือเวลาไม่พอลองอีก = ครั้งสุดท้าย แม้เป็นครั้งแรก
  t.rows = [];
  t.sent = [];
  setNow("2026-12-31T18:57");
  await tick();
  assert.equal(t.sent.length, 1);
});

test("ภาพอุบัติเหตุ: เลขเดียวกับข้อความ ; ยานพาหนะไม่เกิน 5 แถว ; รหัส V ตรวจไม่ได้ไม่ใช่ 0", () => {
  const dx = ["V01", "V10", "V20", "V20", "V30", "V40", "V50", "V60"];
  const input = report({ cases: dx.map((d, i) => kase(i, { dx_list: d, status: i ? "ส่งต่อ" : "เสียชีวิต", visit_date: i < 5 ? "2026-12-30" : "2026-12-24", visit_time: "19:00:00" })), hosname: "<x>&" });
  const svg = accidentSvg(input);
  const s = texts(svg);
  const message = plainText(buildMessage(input));
  const after = (label, n = 1) => s.slice(s.indexOf(label) + 1, s.indexOf(label) + 1 + n);
  assert.deepEqual([after("สะสม", 2), after("บาดเจ็บ"), after("เสียชีวิต")], [["8", "24 ชม. ล่าสุด 5 ราย"], ["7"], ["1"]]);
  assert.match(message, /สะสม 8 ราย\nบาดเจ็บ 7 · เสียชีวิต 1\n/);
  assert.deepEqual(after("ส่งต่อ", 2), ["7", "87.5%"]);
  assert.match(message, /ส่งต่อ 7 \(87\.5%\)/);
  assert.deepEqual(after("ประเภทยานพาหนะ", 10), ["จักรยานยนต์", "2", "คนเดินเท้า", "1", "จักรยาน", "1", "สามล้อเครื่อง", "1", "ประเภทอื่น", "3"]);
  assert.deepEqual(["25", "26", "27", "28", "29", "30", "31"].map((d) => s[s.indexOf(`${d} ธ.ค.`) - 1]), ["0", "0", "0", "0", "0", "5", "0"]);
  assert.ok(s.includes("&lt;x&gt;&amp; · ข้อมูล ณ 31 ธ.ค. 2569 18:01 น.") && s.includes("วันรับบริการ 22 ธ.ค. 2569 ถึง 31 ธ.ค. 2569"));
  assert.match(s.at(-1), /รหัส V: 2 ราย$/);
  assert.match(texts(accidentSvg(report({ missingV: null }))).at(-1), /ตรวจไม่สำเร็จ$/);
  assert.ok(texts(accidentSvg(report({ cases: [] }))).includes("ไม่มีราย"));
});

test("สถานะส่ง สสจ. ในภาพ: เขียวเฉพาะรอบอัตโนมัติที่ส่งครบและแจ้งยอดแล้ว", () => {
  const GREEN = "#15803d";
  const of = (run, schedule) => provinceOf(report({ runs: run ? [{ ...RUN, ...run }] : [], schedule: { ...SCHEDULE, ...schedule } }));
  assert.deepEqual(of({}), { state: "ส่งครบ", color: GREEN, notes: ["รอบ 31 ธ.ค. 18:00 น.", "สำเร็จ 3 จาก 3 ราย"] });
  const others = {
    "จบรอบ มีรายที่ไม่สำเร็จหรือข้าม": [{ sent_n: 2, skipped_n: 1 }],
    "ส่งครบ แต่แจ้งยอดไม่สำเร็จ": [{ sync_ok: false }],
    "ส่งครบ แต่ยังไม่ได้แจ้งยอด": [{ sync_ok: null }],
    "หยุดก่อนครบ": [{ status: "stopped" }],
    "ไม่ได้ส่ง": [{ status: "error", total_n: null }],
    "หยุดกลางทาง ไม่มีผล": [{ status: "pending" }],
    "กำลังส่ง": [{ status: "pending", running: true }],
    "ยังไม่มีรอบส่ง": [null],
    "ไม่มีรอบส่งเกิน 2 ชั่วโมง": [{}, { last_ms: at("2026-12-31T16:00") }],
    "ระบบปิดส่งอัตโนมัติ": [{}, { enabled: false, off_reason: "x" }],
    "ปิดส่งอัตโนมัติอยู่": [{}, { enabled: false }],
  };
  for (const [state, args] of Object.entries(others)) {
    const p = of(...args);
    assert.equal(p.state, state);
    assert.notEqual(p.color, GREEN, state);
  }
  assert.equal(of({ auto: false }).color, undefined); // ส่งเองอาจเป็นช่วงสั้นกว่า
  assert.ok(of({ status: "error", total_n: null }).notes.includes("ไม่ทราบจำนวนที่ต้องส่ง"));
});

test("สิทธิ์: 401 และ 403 ทุก method ไม่อ่านฐาน", async () => {
  t.his = t.query = () => assert.fail("ห้ามอ่านฐาน");
  for (const [session, status] of [[null, 401], [{ user: { name: "x", role: "user" } }, 403]]) {
    t.session = session;
    for (const r of [await get(), await get("?preview=today"), await get("?preview=accident"), await put({}), await post({ day: "today" })]) assert.equal(r.status, status);
  }
  assert.equal(t.sent.length, 0);
});

test("GET: การตั้งค่า รอบถัดไป ; ภาพตัวอย่างไม่เก็บ cache ; 400, 404 และ 503", async () => {
  t.set.accident = true;
  const d = await (await get()).json();
  assert.deepEqual([d.settings, d.next, d.error, d.target_error], [{ enabled: true, rounds: ROUNDS, accident: true, updated_at: t.set.updated_at }, { at: "2027-01-01 06:00", day: "yesterday" }, null, null]);
  for (const kind of ["today", "yesterday", "accident"]) {
    const r = await get(`?preview=${kind}`);
    assert.deepEqual([r.status, r.headers.get("content-type"), r.headers.get("cache-control")], [200, "image/png", "no-store"]);
    assert.equal((await sizeOf(Buffer.from(await r.arrayBuffer())))[0], "png");
  }
  assert.deepEqual(t.days.map((x) => x[0]), ["2026-12-31", "2026-12-30"]);
  assert.equal((await get("?preview=x")).status, 400);
  t.schedule = { ...SCHEDULE, start_date: "2027-01-05" };
  assert.equal((await get("?preview=accident")).status, 404);
  t.schedule = SCHEDULE;
  t.onDay = t.onCases = down;
  for (const kind of ["today", "accident"]) {
    const r = await get(`?preview=${kind}`);
    assert.equal(r.status, 503);
    assert.doesNotMatch((await r.json()).error, /ล่ม/);
  }
  assert.equal(t.sent.length, 0);
});

test("PUT: บันทึกเรียงเวลา ; 400, 409 และ 503", async () => {
  const body = { enabled: true, rounds: [ROUNDS[1], { ...ROUNDS[0], x: 1 }], accident: false, updated_at: t.set.updated_at };
  assert.equal((await put(body)).status, 200);
  assert.deepEqual(t.saved, [true, JSON.stringify(ROUNDS), false, "ผู้ดูแล", t.set.updated_at]);
  for (const bad of [{ enabled: 1 }, { rounds: [] }, { accident: undefined }, { updated_at: "x" }]) assert.equal((await put({ ...body, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await put({ ...body, updated_at: "2026-12-30 09:00:00+07" })).status, 409);
  delete process.env.TELEGRAM_BOT_TOKEN;
  assert.equal((await put(body)).status, 503);
  assert.equal((await put({ ...body, enabled: false })).status, 200);
});

test("POST: ส่งเองตามวันที่เลือก ไม่ลองใหม่ ; ภาพอุบัติเหตุไม่สำเร็จ = ไม่ส่ง ; 400 และ 503", async () => {
  t.session.user.userId = "7";
  t.set.enabled = false;
  assert.deepEqual(await (await post({ day: "yesterday" })).json(), { status: "sent", message: null });
  assert.deepEqual([t.days[0][0], t.rows[0].by, t.rows[0].user], ["2026-12-30", "ผู้ดูแล", "7"]);
  t.set.accident = true;
  t.onCases = down;
  assert.deepEqual(await (await post({ day: "today" })).json(), { status: "failed", message: "สร้างภาพอุบัติเหตุช่วงปีใหม่ไม่สำเร็จ ยังไม่ได้ส่ง" });
  assert.equal(t.rows[1].retry, null);
  assert.equal((await post({ day: "x" })).status, 400);
  delete process.env.TELEGRAM_CHAT_ID;
  assert.equal((await post({ day: "today" })).status, 503);
  assert.equal(t.sent.length, 1);
});

test("ก่อนรัน migration: tick เงียบ หน้าบอกเหตุ บันทึกและส่งตอบ 503", async () => {
  const stamp = t.set.updated_at;
  t.set = null;
  await tick();
  assert.match((await (await get()).json()).error, /202612311200_telegram_dashboard/);
  assert.equal((await put({ enabled: false, rounds: ROUNDS, accident: true, updated_at: stamp })).status, 503);
  assert.equal((await post({ day: "today" })).status, 503);
  assert.deepEqual([t.sent.length, logged], [0, []]);
});
