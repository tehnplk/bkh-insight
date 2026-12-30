// รัน: node --test src/app/api/ai/command/command.test.mjs
// ช่องสั่งงาน: ซ่อนเลข/ชื่อก่อนส่ง, allowlist ของหน้าและ param และ route จริงกับ fetch/ฐานจำลอง (ไม่เรียกค่าย AI จริง)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import ts from "typescript";

process.env.AUTH_SECRET = "test-secret";
const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.session;"),
  "@/lib/db": stub("export const insightQuery = async (...a) => globalThis.insight(...a);"),
  "@/app/api/fund/ar-cases/session": stub("export const casesAllowed = async () => globalThis.teams ?? false;"),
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
const { cleanText, hasPersonName, maskNumbers, pagesFor, parseReply, resolveChoices, SPECS, systemPrompt, userPrompt } = await import("./command.ts");
const { encryptKey } = await import("../_lib/provider.ts");
const { POST } = await import("./route.ts");

const TODAY = "2026-12-29";
const mask = (s) => maskNumbers(cleanText(s));
const PAGES = pagesFor({ admin: false, teams: false });

/* ---------- ซ่อนเลข ---------- */

test("เลขตั้งแต่ 5 หลักถูกแทน ค่าจริงอยู่ใน values", () => {
  for (const [text, out, values] of [
    ["ตัดลูกหนี้ OFC เลขที่ 11252_OP202512_01", "ตัดลูกหนี้ OFC เลขที่ [N1]", ["11252_OP202512_01"]],
    ["เลขที่11252_OP202512_01ครับ", "เลขที่[N1]ครับ", ["11252_OP202512_01"]],
    ["HN12345", "HN [N1]", ["12345"]],
    ["VN: 690412140341 AN.690008294", "VN [N1] AN [N2]", ["690412140341", "690008294"]],
    ["งวด 6910_OP_01", "งวด [N1]", ["6910_OP_01"]],
    ["ใบเสร็จ 41163/096", "ใบเสร็จ [N1]", ["41163/096"]],
    ["บัตร 1-2345-67890-12-3", "บัตร [N1]", ["1-2345-67890-12-3"]],
    ["บัตร 1 2345 67890 12 3", "บัตร [N1]", ["12345678901" + "23"]],
    ["บัตร 1 2569 0012 34 5", "บัตร [N1]", ["12569001234" + "5"]],
    ["hn 0163 408", "hn [N1]", ["0163408"]],
    ["hn 12345 กับ 6910_OP_01", "hn [N1] กับ [N2]", ["12345", "6910_OP_01"]],
    ["12345 6910_OP_01", "[N1] [N2]", ["12345", "6910_OP_01"]],
    ["hn ๐๐๑๒๓๔๕", "hn [N1]", ["0012345"]],
    ["hn １２３４５", "hn [N1]", ["12345"]],
    ["hn 12\u200b345", "hn [N1]", ["12345"]],
    ["บัญชี 1102050101.202", "บัญชี [N1]", ["1102050101.202"]],
    ["hn 1234.5", "hn [N1]", ["1234.5"]],
    ["hn 12~345", "hn [N1]", ["12~345"]],
  ]) {
    assert.deepEqual(mask(text), { text: out, values }, text);
  }
});

test("เดือน ปี วันที่ และรหัสสั้นยังอยู่ครบ", () => {
  for (const s of [
    "เดือน 12/2569", "12 2569", "1 12 2569", "ปีงบ 2570", "1 ธ.ค. 2569", "1/12/2569", "1/12/69", "2026-12-01", "1-15/12/2569", "01/12/2569-15/12/2569",
    "1/12/2569 - 15/12/2569", "1 ต.ค. 2568 ถึง 30 ก.ย. 2569", "ติด C514 เดือน 11-2569", "16 แฟ้ม 31 วัน",
  ]) assert.deepEqual(mask(s), { text: s, values: [] }, s);
  assert.equal(mask("HN 12345 เดือน 12/2569").text, "HN [N1] เดือน 12/2569");
});

test("วงเล็บเหลี่ยมที่ผู้ใช้พิมพ์ปลอมเป็นตัวแทนไม่ได้ ; userPrompt มีจำนวนหลักแต่ไม่มีค่าจริง", () => {
  const m = mask("[N1] hn 1234567");
  assert.equal(m.text, "N1  hn [N1]");
  assert.equal(userPrompt(m), "N1  hn [N1]\n[N1] = เลข 7 หลัก");
});

/* ---------- ชื่อบุคคล ---------- */

test("คำนำหน้าชื่อบุคคล = ไม่ส่ง (รวมคำปกติที่ขึ้นต้นเหมือนกัน)", () => {
  for (const s of [
    "หาหนี้ของนายสมชาย ใจดี", "นางสาวสมหญิง", "นาง มาลี", "น.ส.มาลี", "น. ส. มาลี", "ด.ช.เก่ง", "ด.ญ. ดี", "นส.มาลี", "ดช.เก่ง", "เด็กชายเก่ง", "เด็กหญิงดี",
    "พระสมชาย", "ม.ล.มาลี", "ม.ร.ว.มาลี", "ว่าที่ ร.ต.สมชาย", "ส.ต.ท.สมชาย", "พ.ต.อ.สมชาย", "คุณมาลี", "ผู้ป่วยชื่อมาลี", "Mr. Smith", "mrs smith", "นพ.สมชาย", "นายทะเบียน",
    "นา\u200bยสมชาย",
  ]) assert.ok(hasPersonName(cleanText(s)), s);
});

test("คำสั่งทั่วไปไม่ถูกมองว่าเป็นชื่อ", () => {
  for (const s of [
    "ตัดลูกหนี้ OFC เลขที่ 11252_OP202512_01", "ผู้ป่วยนอกเดือน ม.ค. ก.พ. มี.ค. เม.ย. พ.ค. มิ.ย. ก.ค. ส.ค. ก.ย. ต.ค. พ.ย. ธ.ค. 2569", "คุณภาพข้อมูล", "รายชื่อติด C",
    "พ.ศ. 2569", "เรียกเก็บ พ.ร.บ.", "รพ.สต. ในเครือข่าย", "เปิดหน้านำเข้า STM", "หนังสือทวงถาม", "ลูกหนี้ อปท.", "เพราะ REP ไม่ผ่าน", "สป.สธ.",
  ]) assert.ok(!hasPersonName(cleanText(s)), s);
});

/* ---------- allowlist ---------- */

test("ทุกหน้าใน SPECS อยู่ในเมนู ; หน้า admin/กลุ่มงานตามสิทธิ ; หน้าที่ซ่อนไม่มี", () => {
  const hrefs = (a) => pagesFor(a).map((p) => p.href);
  for (const h of Object.keys(SPECS)) assert.ok(hrefs({ admin: false, teams: false }).includes(h), h);
  assert.ok(!hrefs({ admin: false, teams: false }).some((h) => h.startsWith("/admin") || h === "/fund/ar-cases" || h === "/quality/pending"));
  assert.ok(hrefs({ admin: false, teams: true }).includes("/fund/ar-cases"));
  assert.ok(hrefs({ admin: true, teams: false }).includes("/admin/ai"));
  assert.doesNotMatch(systemPrompt(PAGES, TODAY), /\/admin/);
  assert.match(systemPrompt(PAGES, TODAY), /json/);
});

test("prompt มีช่วงเวลาที่คำนวณแล้ว: วันธรรมดา, 1 ม.ค. ข้ามปี, 31 มี.ค., วันอาทิตย์", () => {
  for (const [today, yesterday, monday, first, prev] of [
    ["2026-12-29", "2026-12-28", "2026-12-28", "2026-12-01", ["2026-11-01", "2026-11-30"]],
    ["2027-01-01", "2026-12-31", "2026-12-28", "2027-01-01", ["2026-12-01", "2026-12-31"]],
    ["2027-03-31", "2027-03-30", "2027-03-29", "2027-03-01", ["2027-02-01", "2027-02-28"]],
    ["2027-01-03", "2027-01-02", "2026-12-28", "2027-01-01", ["2026-12-01", "2026-12-31"]],
    ["2026-10-15", "2026-10-14", "2026-10-12", "2026-10-01", ["2026-09-01", "2026-09-30"]],
  ]) {
    const prompt = systemPrompt(PAGES, today);
    for (const [k, start, end] of [
      ["วันนี้", today, today],
      ["เมื่อวาน", yesterday, yesterday],
      ["สัปดาห์นี้", monday, today],
      ["เดือนนี้", first, today],
      ["เดือนที่แล้ว", ...prev],
    ]) assert.ok(prompt.includes(`\n  ${k}: start=${start} end=${end} fy=`), `${today} ${k}`);
    assert.match(prompt, /ต้องใส่ทั้ง start และ end เสมอ/);
  }
});

test("prompt บอกปีงบของแต่ละช่วง ; เดือนที่แล้ว = ก.ย. เมื่ออยู่ใน ต.ค. เป็นปีงบก่อน", () => {
  const fyOf = (today, k) => systemPrompt(PAGES, today).match(new RegExp(`\n  ${k}: .* fy=(\\d+)\n`))[1];
  assert.deepEqual([fyOf(TODAY, "เดือนนี้"), fyOf(TODAY, "เดือนที่แล้ว")], ["2570", "2570"]);
  assert.deepEqual([fyOf("2026-10-15", "เดือนนี้"), fyOf("2026-10-15", "เดือนที่แล้ว")], ["2570", "2569"]);
  assert.equal(fyOf("2026-10-01", "เมื่อวาน"), "2569");
  assert.match(systemPrompt(PAGES, TODAY), /ไม่บอกช่วงเวลาหรือปีงบ = ไม่ต้องใส่ start, end และ fy/);
});

const go = (text, page, params) => resolveChoices([{ page, params }], PAGES, mask(text), TODAY)[0]?.href;
const at = (href) => {
  const u = new URL(href, "http://x");
  return [u.pathname, Object.fromEntries(u.searchParams)];
};

test("ตัดลูกหนี้: เลข STM เปิดแท็บ STM, อปท. ไปแท็บ REP, งวดแปลงเป็นเลขเอกสาร", () => {
  const doc = "11252_OP202512_01";
  assert.deepEqual(at(go(`ตัดลูกหนี้ OFC เลขที่ ${doc}`, "/fund/ar-settle", { q: "[N1]", scheme: "OFC" })), ["/fund/ar-settle", { q: doc, open: doc }]);
  assert.deepEqual(at(go("ตัดลูกหนี้ อปท. REP 691200123", "/fund/ar-settle", { q: "[N1]", scheme: "LGO" })), ["/fund/ar-settle", { q: "691200123", doc: "rep", open: "691200123" }]);
  assert.deepEqual(at(go(`ตัด ${doc}`, "/fund/ar-settle", { q: "[N1]", doc: "rep" }))[1], { q: doc, open: doc });
  assert.equal(at(go("ตัดหนี้ UC งวด 6910_OP_02", "/fund/ar-settle", { q: "[N1]", scheme: "UCS" }))[1].q, "OPUCS256910_02");
  assert.equal(at(go("ตัดหนี้ OFC งวด 6910_IP_02", "/fund/ar-settle", { q: "[N1]", scheme: "OFC" }))[1].q, "IP202610_02");
  assert.deepEqual(at(go("ตัดหนี้ OFC ผู้ป่วยใน", "/fund/ar-settle", { scheme: "ofc", patient_type: "IP" }))[1], { cf: '{"scheme":["OFC"],"patient_type":["IP"]}' });
});

test("href และ param ปลอมถูกทิ้ง ; URL สร้างโดย server", () => {
  for (const page of ["https://evil.example/", "//evil.example", "/admin/users", "/api/fund/ar-settle", "/fund/ar-settle?x=1", "javascript:alert(1)", "__proto__", null, 5, {}]) {
    assert.deepEqual(resolveChoices([{ page, params: {} }], PAGES, mask("x"), TODAY), [], String(page));
  }
  assert.deepEqual(resolveChoices([null, 1, "x", []], PAGES, mask("x"), TODAY), []);
  assert.equal(go("x", "/fund/ar-settle", { evil: "1", open: "1", cf: "{}", scheme: "HACK", constructor: "x", q: { a: 1 } }), "/fund/ar-settle");
  assert.equal(go("x", "/fund/ar-settle", "not an object"), "/fund/ar-settle");
  assert.equal(go("หา a&b=c", "/fund/rep-import", { q: "a&b=c" }), "/fund/rep-import?q=a%26b%3Dc");
  assert.equal(go("เปิด REP", "/fund/rep-import", { q: "691200999" }), "/fund/rep-import"); // เลขที่โมเดลแต่งเอง
  assert.equal(go("hn 12345", "/fund/rep-import", { q: "[N2]" }), "/fund/rep-import"); // ตัวแทนที่ไม่มี
  assert.equal(go("เปิดรายงาน", "/fund/ar-report", { month: "2026-11" }), "/fund/ar-report"); // หน้าที่ไม่มี param
});

test("วันที่ เดือน ปีงบ: พ.ศ. เป็น ค.ศ., อนาคต/ไม่มีจริงถูกทิ้ง, ช่วงถูกตัดตามหน้า", () => {
  assert.equal(go("x", "/fund/ar-ledger", { month: "2569-11" }), "/fund/ar-ledger?month=2026-11");
  for (const month of ["2027-01", "2025-09", "2026-13", "พ.ย."]) assert.equal(go("x", "/fund/ar-ledger", { month }), "/fund/ar-ledger");
  assert.equal(go("x", "/fund/ar-transfer", { fy: 2570 }), "/fund/ar-transfer?fy=2570");
  assert.equal(go("x", "/fund/ar-transfer", { fy: "2026" }), "/fund/ar-transfer?fy=2569");
  assert.equal(go("x", "/fund/ar-transfer", { fy: "2580" }), "/fund/ar-transfer");
  assert.equal(go("x", "/fund/uc-debtor", { start: "2026-02-30" }), "/fund/uc-debtor");
  assert.deepEqual(at(go("x", "/fund/uc-debtor", { start: "2026-10-01", end: "2026-12-29" }))[1], { start: "2026-10-01", end: "2026-10-31" });
  assert.deepEqual(at(go("x", "/ipd/admissions", { start: "2026-12-01", end: "2026-12-31" }))[1], { start: "2026-12-01", end: TODAY });
  assert.equal(at(go("x", "/fund/ar-dunning", { month: "2026-11" }))[1].tab, "month");
  assert.deepEqual(at(go("x", "/fund/settle-report", { month: "2026-09", scheme: "UCS", view: "fund" }))[1], { view: "fund", month: "2026-09", scheme: "UCS", fy: "2569" });
  assert.deepEqual(at(go("x", "/fund/stm-import", { month: "2026-10", scheme: "UCS" }))[1], { cf: '{"period_month":["2026-10-01"],"scheme":["UCS"]}' });
});

test("ค้นผู้ป่วยโดยไม่บอกวันที่: VN ใช้วันในเลข, HN ใช้ช่วงยาวสุดถึงวันนี้", () => {
  assert.deepEqual(at(go("vn 691201071018", "/opd/admissions", { q: "[N1]" }))[1], { q: "691201071018", start: "2026-12-01", end: "2026-12-01" });
  assert.deepEqual(at(go("hn 0163408", "/opd/admissions", { q: "HN [N1]" }))[1], { q: "0163408", start: "2026-11-29", end: TODAY });
  assert.deepEqual(at(go("an 690008294", "/ipd/admissions", { q: "[N1]" }))[1], { q: "690008294", start: "2026-10-01", end: TODAY });
  assert.deepEqual(JSON.parse(at(go("ยังไม่ส่งเคลม", "/opd/admissions", { claim: "unsent" }))[1].cf), { claim: ["unsent", "wait_close"] });
});

test("ผู้รับบริการ: start/end เป็น from/to ของหน้า, HN ค้นได้, VN ค้นที่หน้านี้ไม่ได้", () => {
  const opd = "/visit/opd-visit";
  assert.deepEqual(at(go("ดู HN 0000001 ผู้ป่วยนอกวันนี้", opd, { q: "[N1]", start: TODAY, end: TODAY })), [opd, { q: "0000001", from: TODAY, to: TODAY }]);
  assert.deepEqual(at(go("hn 0000001", opd, { q: "[N1]" }))[1], { q: "0000001", from: "2026-11-29", to: TODAY });
  assert.deepEqual(at(go("x", opd, { start: "2026-10-01", end: TODAY, group: "ofc", closed: "no", pttype: "89" }))[1], { from: "2026-10-01", to: "2026-10-31", group: "OFC", closed: "no", pttype: "89" });
  assert.equal(go("vn 691201071018", opd, { q: "[N1]" }), opd);
  assert.deepEqual(at(go("an 690008294", "/visit/ipd-visit", { q: "[N1]", start: TODAY }))[1], { q: "690008294", from: TODAY, to: TODAY });
});

test("คำสั่งมีเลข: ตัดตัวเลือกที่ไม่ใช้เลข ; ไม่มีรายการใดใช้ = คงไว้และบอกในป้าย", () => {
  const m = mask("ดู HN 0000001");
  const [stm, rep] = [{ page: "/fund/stm-import" }, { page: "/fund/ar-report" }];
  const hit = { page: "/visit/opd-visit", params: { q: "[N1]" } };
  assert.deepEqual(resolveChoices([stm, rep, { page: "/fund/stm-trend" }, hit], PAGES, m, TODAY).map((c) => [c.href.split("?")[0], c.unused]), [["/visit/opd-visit", undefined]]);
  const none = resolveChoices([stm, rep], PAGES, m, TODAY);
  assert.deepEqual(none.map((c) => c.unused), [true, true]);
  assert.match(none[0].label, /ยังไม่ได้ค้นเลขที่สั่ง$/);
  assert.equal(resolveChoices([{ page: "/fund/ar-ledger", params: { account: "[N1]" } }], PAGES, mask("บัญชี 1102050101.202"), TODAY)[0].unused, undefined);
  assert.equal(resolveChoices([{ page: "/fund/ar-settle", params: { q: "[N1]", scheme: "UCS" } }], PAGES, mask("งวด 6910_OP_02"), TODAY)[0].unused, undefined); // fix แปลงเลขแล้วยังนับว่าใช้
});

test("ตัวเลือกไม่เกิน 3 ไม่ซ้ำ และป้ายบอกตัวกรอง", () => {
  const raw = [{ page: "/fund/uc-debtor", params: { type: "opd" } }, { page: "/fund/uc-debtor", params: { type: "opd" } }, { page: "/fund/uc-debtor", params: { type: "ipd" } }, { page: "/fund/stm-import" }, { page: "/fund/rep-import" }];
  assert.deepEqual(resolveChoices(raw, PAGES, mask("x"), TODAY).map((c) => c.label), ["ลูกหนี้สิทธิ UC · ผู้ป่วยนอก", "ลูกหนี้สิทธิ UC · ผู้ป่วยใน", "นำเข้า STM"]);
});

test("แกะ JSON: มี code fence ได้ ; อย่างอื่น = null", () => {
  assert.deepEqual(parseReply('```json\n{"choices":[]}\n```'), []);
  for (const s of ["", "ไม่พบ", "{}", "null", '{"choices":{}}', '{"choices":[']) assert.equal(parseReply(s), null, s);
});

/* ---------- route ---------- */

const KEY = "sk-secret-key-1234567890";
const BASE = "https://api.deepseek.com";
const DOC = "11252_OP202512_01";
let sent, logs, user;
const answer = (choices) => () => Response.json({ choices: [{ finish_reason: "stop", message: { content: typeof choices === "string" ? choices : JSON.stringify({ choices }) } }] });
let reply;
beforeEach(() => {
  sent = [];
  logs = [];
  user = `u${Math.random()}`;
  globalThis.session = { user: { name: "ทดสอบ", userId: user, role: "user" } };
  globalThis.teams = false;
  globalThis.insight = async () => [{ enabled: true, preset: "deepseek", base_url: BASE, model: "deepseek-flash", key_cipher: encryptKey(KEY, BASE) }];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, init, body: init.body });
    return reply(init);
  };
  for (const k of ["log", "error", "warn", "info"]) console[k] = (...a) => logs.push(a);
});
const post = async (text) => {
  const res = await POST(new Request("http://x/api/ai/command", { method: "POST", body: JSON.stringify({ text }) }));
  const raw = await res.text();
  assert.ok(!raw.includes(KEY));
  assert.deepEqual(logs, []);
  return { status: res.status, ...JSON.parse(raw) };
};

test("ตัดลูกหนี้ OFC เลขที่ X: ส่งออกแค่ตัวแทน แล้วเติมค่าจริงใน URL", async () => {
  reply = answer([{ page: "/fund/ar-settle", params: { q: "[N1]", scheme: "OFC" } }]);
  const r = await post(`ตัดลูกหนี้ OFC เลขที่ ${DOC}`);
  assert.deepEqual([r.status, r.href], [200, `/fund/ar-settle?q=${DOC}&open=${DOC}`]);
  assert.equal(sent.length, 1);
  const { url, init, body } = sent[0];
  assert.equal(url, `${BASE}/chat/completions`);
  assert.equal(init.redirect, "error");
  assert.ok(!body.includes(DOC) && !body.includes("202512") && body.includes("[N1]"));
  const b = JSON.parse(body);
  assert.deepEqual([b.model, b.thinking, b.response_format], ["deepseek-flash", { type: "disabled" }, { type: "json_object" }]);
  assert.ok(!body.includes("ทดสอบ") && !body.includes(user)); // ไม่ส่งข้อมูลผู้ใช้
});

test("มีชื่อบุคคล = ไม่เรียก fetch เลย", async () => {
  reply = answer([]);
  const r = await post("หาหนี้ของนายสมชาย ใจดี");
  assert.match(r.message, /HN/);
  assert.equal(sent.length, 0);
});

test("user ธรรมดาไม่ได้หน้า admin แม้โมเดลตอบมา ; admin ได้", async () => {
  reply = answer([{ page: "/admin/users", params: {} }]);
  assert.match((await post("จัดการผู้ใช้")).message, /ไม่พบ/);
  assert.ok(!sent[0].body.includes("/admin/"));
  globalThis.session.user.role = "admin";
  assert.equal((await post("จัดการผู้ใช้")).href, "/admin/users");
});

test("กำกวม = choices", async () => {
  reply = answer([{ page: "/fund/stm-import" }, { page: "/fund/stm-trend" }]);
  assert.equal((await post("stm")).choices.length, 2);
});

test("มีเลขแต่หน้าที่ได้ไม่ใช้เลข = choices 1 รายการ ไม่เปิดเอง ; ใช้เลข = เปิด", async () => {
  reply = answer([{ page: "/visit/opd-visit" }]);
  const r = await post("ดู HN 0000001 ผู้ป่วยนอกวันนี้");
  assert.equal(r.href, undefined);
  assert.deepEqual(r.choices.map((c) => c.href), ["/visit/opd-visit"]);
  reply = answer([{ page: "/visit/opd-visit", params: { q: "[N1]" } }]);
  assert.match((await post("ดู HN 0000001")).href, /q=0000001/);
});

test("คำตอบว่างลองใหม่หนึ่งครั้ง ; ว่างสองครั้ง/ไม่ใช่ JSON/รหัส error/ใหญ่เกิน/ต่อไม่ได้ = 502 พร้อมเหตุ", async () => {
  let n = 0;
  reply = () => (n++ ? answer([{ page: "/fund/stm-import" }]) : answer(" "))();
  assert.equal((await post("นำเข้า STM")).href, "/fund/stm-import");
  const status = (s) => () => new Response(`{"error":"bad key ${KEY}"}`, { status: s });
  for (const [r, re] of [
    [answer(""), /ตอบกลับว่าง/], [answer("ขอโทษครับ"), /อ่านคำตอบ/], [() => new Response("<html>"), /อ่านคำตอบ/], [() => Response.json(null), /ตอบกลับว่าง/],
    [status(401), /API key/], [status(402), /เครดิต/], [status(429), /จำกัด/], [status(503), /ชั่วคราว/], [status(400), /ชื่อโมเดล/],
    [() => new Response("x".repeat(300 * 1024)), /ใหญ่เกินไป/],
    [() => { throw new TypeError(`fetch failed ${KEY}`); }, /ติดต่อค่าย AI ไม่ได้/],
  ]) {
    reply = r;
    const out = await post("นำเข้า STM");
    assert.equal(out.status, 502);
    assert.match(out.error, re);
  }
});

test("ค่ายไม่ตอบ = หมดเวลา", async (t) => {
  const real = AbortSignal.timeout;
  t.after(() => (AbortSignal.timeout = real));
  AbortSignal.timeout = (ms) => {
    assert.equal(ms, 15_000);
    return real.call(AbortSignal, 20);
  };
  const alive = setTimeout(() => {}, 5000); // timer ของ AbortSignal ไม่กัน process จบ
  reply = (init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  assert.match((await post("นำเข้า STM")).error, /15 วินาที/);
  clearTimeout(alive);
});

test("ยังไม่ migrate / ยังไม่ตั้ง / ปิดอยู่ / ถอด key ไม่ได้ = 503 ไม่เรียก fetch", async () => {
  const row = { enabled: true, preset: "deepseek", base_url: BASE, model: "m", key_cipher: encryptKey(KEY, BASE) };
  for (const [db, re] of [
    [async () => { throw Object.assign(new Error("relation"), { code: "42P01" }); }, /ยังไม่ได้ตั้งค่า/],
    [async () => { throw new Error("db down"); }, /ไม่สำเร็จ/],
    [async () => [{ enabled: true, key_cipher: null }], /ยังไม่ได้ตั้งค่า/],
    [async () => [{ ...row, enabled: false }], /ปิด/],
    [async () => [{ ...row, base_url: "https://evil.example" }], /key ใหม่/],
  ]) {
    globalThis.insight = db;
    const r = await post("นำเข้า STM");
    assert.equal(r.status, 503);
    assert.match(r.error, re);
  }
  assert.equal(sent.length, 0);
});

test("ไม่ login 401 ; ว่าง/ยาวเกิน/ไม่ใช่ข้อความ 400 ; เกิน 20 ครั้งต่อนาที 429 ต่อผู้ใช้", async () => {
  reply = answer([{ page: "/fund/stm-import" }]);
  for (const t of ["", "  ", "ก".repeat(301), 5, null]) assert.equal((await post(t)).status, 400);
  for (let i = 0; i < 20; i++) assert.equal((await post("stm")).status, 200);
  assert.equal((await post("stm")).status, 429);
  assert.equal(sent.length, 20);
  globalThis.session.user.userId = "other";
  assert.equal((await post("stm")).status, 200);
  globalThis.session = null;
  assert.equal((await post("stm")).status, 401);
});
