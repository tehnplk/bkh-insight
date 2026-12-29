// รัน: node --test src/app/api/admin/ai/route.test.mjs
// ตั้งค่า AI: สิทธิ, key เข้ารหัสและไม่กลับไปที่ client, Base URL ต้องห้าม และทดสอบ/ดึงโมเดล กับฐานและ fetch จำลอง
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
  "@/lib/db": stub(`export const insightQuery = async (...a) => globalThis.db(...a);
export const insightExecute = async (...a) => ({ rowCount: (await globalThis.db(...a)).length });
export const insightTransaction = async (fn) => fn(async (...a) => globalThis.db(...a));`),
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
const { PRESETS, parseBaseUrl } = await import("../../ai/_lib/presets.ts");
const { decryptKey, encryptKey } = await import("../../ai/_lib/provider.ts");
const route = await import("./route.ts");
const check = await import("./check/route.ts");

const KEY = "sk-secret-key-1234567890";
const NEW_KEY = "sk-another-key-0987654321";
const DEEPSEEK = { preset: "deepseek", name: "DeepSeek", base_url: PRESETS.deepseek.base_url, model: "deepseek-flash" };

/** ตาราง ai_provider/ai_setting ในหน่วยความจำ รู้จักเฉพาะ SQL ของ route นี้ (SQL อื่น = throw) */
let rows, setting;
globalThis.fakeDb = async (sql, p = []) => {
  const byId = rows.filter((r) => r.id === p[0]);
  if (sql.startsWith("SELECT enabled")) return [{ ...setting }];
  if (sql.startsWith("SELECT id, preset")) return rows.map((r) => ({ ...r }));
  if (sql.startsWith("SELECT preset") || sql.startsWith("SELECT 1 FROM ai_provider")) return byId;
  if (sql.startsWith("INSERT INTO ai_provider")) {
    const [preset, name, base_url, model, key_cipher, key_last4, updated_by] = p;
    rows.push({ id: rows.length + 1, preset, name, base_url, model, key_cipher, key_last4, updated_by, updated_at: "2026-12-29 15:00:00" });
    return [{ id: rows.length }];
  }
  if (sql.includes("WHERE provider_id IS NULL")) return setting.provider_id === null ? [(setting.provider_id = p[0])] : [];
  if (sql.startsWith("UPDATE ai_setting SET enabled")) return [(setting.enabled = p[0])];
  if (sql.startsWith("UPDATE ai_setting SET provider_id")) return byId.map((r) => (setting.provider_id = r.id));
  if (sql.includes("key_cipher = $6")) return byId.map((r) => Object.assign(r, { preset: p[1], name: p[2], base_url: p[3], model: p[4], key_cipher: p[5], key_last4: p[6] }));
  if (sql.includes("AND base_url = $4")) return byId.filter((r) => r.base_url === p[3]).map((r) => Object.assign(r, { preset: p[1], name: p[2], model: p[4] }));
  if (sql.startsWith("DELETE FROM ai_provider")) {
    rows = rows.filter((r) => r.id !== p[0]);
    if (setting.provider_id === p[0]) setting.provider_id = null;
    return byId;
  }
  throw new Error(`SQL ที่ไม่รู้จัก: ${sql}`);
};
let sent, reply;
beforeEach(() => {
  rows = [];
  setting = { enabled: false, provider_id: null };
  sent = [];
  globalThis.db = globalThis.fakeDb;
  globalThis.session = { user: { name: "ผู้ดูแล", role: "admin" } };
  globalThis.fetch = async (url, init) => {
    sent.push({ url, init });
    return reply();
  };
});
const call = async (fn, body) => {
  const res = await fn(new Request("http://x/api/admin/ai", { method: "POST", body: JSON.stringify(body ?? null) }));
  const raw = await res.text();
  for (const k of [KEY, NEW_KEY, "key_cipher", ...rows.map((r) => r.key_cipher)]) assert.ok(!raw.includes(k), "key ต้องไม่อยู่ใน response");
  return { status: res.status, ...JSON.parse(raw) };
};
const add = (o = {}) => call(route.POST, { ...DEEPSEEK, key: KEY, ...o });

test("เข้ารหัสไปกลับ ; แก้ ciphertext, base_url หรือ AUTH_SECRET แล้วถอดไม่ได้ ; IV ไม่ซ้ำ", () => {
  const url = DEEPSEEK.base_url;
  const c = encryptKey(KEY, url);
  assert.equal(decryptKey(c, url), KEY);
  assert.notEqual(encryptKey(KEY, url), c);
  for (const i of [0, 15, 30]) {
    const b = Buffer.from(c, "base64");
    b[i] ^= 1;
    assert.equal(decryptKey(b.toString("base64"), url), null, `byte ${i}`);
  }
  assert.equal(decryptKey(c, "https://evil.example"), null);
  assert.equal(decryptKey("", url), null);
  process.env.AUTH_SECRET = "changed";
  assert.equal(decryptKey(c, url), null);
  process.env.AUTH_SECRET = "test-secret";
});

test("Base URL: เฉพาะ https โดเมนภายนอก", () => {
  for (const [k, p] of Object.entries(PRESETS)) if (k !== "custom") assert.equal(parseBaseUrl(p.base_url), p.base_url);
  assert.equal(parseBaseUrl(" https://API.example.com./v1// "), "https://api.example.com/v1");
  for (const u of [
    "http://api.example.com", "https://user:pass@api.example.com", "https://user@api.example.com", "https://localhost", "https://localhost./v1", "https://a.localhost",
    "https://127.0.0.1", "https://10.10.10.159/v1", "https://0x7f.1", "https://2130706433", "https://017700000001", "https://192.168.1.1.", "https://[::1]", "https://[::ffff:10.0.0.1]",
    "https://169.254.169.254", "https://intranet", "https://db.local", "https://x.internal", "https://api.example.com?x=1", "https://api.example.com#x", "https://api.example.com\\@x",
    "file:///etc/passwd", "ftp://api.example.com", "", null, 5, `https://${"a".repeat(200)}.com`,
  ]) assert.equal(parseBaseUrl(u), null, String(u));
});

test("field เฉพาะค่ายไม่ไปถึงค่ายอื่น", () => {
  const keys = (k) => Object.keys(PRESETS[k].extra(PRESETS[k].model)).sort();
  assert.deepEqual(keys("deepseek"), ["max_tokens", "response_format", "thinking"]);
  assert.deepEqual(keys("openai"), ["max_completion_tokens", "reasoning_effort", "response_format"]);
  assert.deepEqual(keys("gemini"), ["max_tokens", "reasoning_effort"]);
  assert.deepEqual(keys("anthropic"), ["max_tokens"]);
  assert.deepEqual(keys("custom"), []);
});

test("ไม่ login 401 ; ไม่ใช่ admin 403 ทุก method", async () => {
  for (const [session, status] of [[null, 401], [{ user: { name: "u", role: "user" } }, 403]]) {
    globalThis.session = session;
    globalThis.db = () => assert.fail("ต้องไม่แตะฐาน");
    for (const fn of [route.GET, route.POST, route.PATCH, route.DELETE, check.POST]) assert.equal((await call(fn, { id: 1 })).status, status);
  }
});

test("ยังไม่รัน migration = 503", async () => {
  globalThis.db = async () => { throw Object.assign(new Error("relation"), { code: "42P01" }); };
  for (const [fn, body] of [[route.GET], [route.POST, { ...DEEPSEEK, key: KEY }], [route.PATCH, { enabled: true }], [route.PATCH, { active: 1 }], [route.PATCH, { id: 1, ...DEEPSEEK }], [route.DELETE, { id: 1 }], [check.POST, { id: 1, action: "test" }]]) {
    const r = await call(fn, body);
    assert.equal(r.status, 503);
    assert.match(r.error, /202612291500/);
  }
});

test("เพิ่มค่าย: key เข้ารหัสในฐาน คืนแค่ 4 ตัวท้าย ค่ายแรกถูกเลือกใช้ และฟีเจอร์ยังปิด", async () => {
  assert.equal((await add()).status, 200);
  await add({ name: "สำรอง", preset: "openai", base_url: PRESETS.openai.base_url, model: "gpt-6-luna" });
  assert.ok(!JSON.stringify(rows).includes(KEY));
  assert.equal(decryptKey(rows[0].key_cipher, rows[0].base_url), KEY);
  const d = await call(route.GET);
  assert.deepEqual([d.enabled, d.provider_id, d.providers.map((p) => [p.name, p.key_last4, p.key_ok])], [false, 1, [["DeepSeek", "7890", true], ["สำรอง", "7890", true]]]);
  process.env.AUTH_SECRET = "changed";
  assert.equal((await call(route.GET)).providers[0].key_ok, false);
  assert.match((await call(check.POST, { id: 1, action: "test" })).error, /key ใหม่/);
  process.env.AUTH_SECRET = "test-secret";
  assert.equal(sent.length, 0);
});

test("ข้อมูลผิด = 400", async () => {
  for (const o of [{ key: "" }, { key: "short" }, { key: "มีภาษาไทยอยู่ในคีย์นี้" }, { key: `${KEY}\n${KEY}` }, { preset: "x" }, { preset: "__proto__" }, { name: "" }, { model: "" }, { model: "a b" }, { base_url: "https://10.0.0.1" }]) {
    assert.equal((await add(o)).status, 400, JSON.stringify(o));
  }
  assert.equal(rows.length, 0);
  for (const b of [{}, null, { id: "1" }, { id: 1.5 }]) {
    assert.equal((await call(route.PATCH, b)).status, 400);
    assert.equal((await call(route.DELETE, b)).status, 400);
  }
});

test("เปลี่ยน Base URL ไม่ใส่ key = 400 และไม่แก้อะไร ; ใส่ key ใหม่ได้ ; แก้อย่างอื่นใช้ key เดิม", async () => {
  await add();
  const before = structuredClone(rows[0]);
  const moved = await call(route.PATCH, { id: 1, ...DEEPSEEK, base_url: "https://other.example.com" });
  assert.deepEqual([moved.status, rows[0]], [400, before]);
  assert.match(moved.error, /key ใหม่/);
  assert.equal((await call(route.PATCH, { id: 1, ...DEEPSEEK, model: "deepseek-v4-pro" })).status, 200);
  assert.deepEqual([rows[0].model, rows[0].key_cipher], ["deepseek-v4-pro", before.key_cipher]);
  assert.equal((await call(route.PATCH, { id: 1, ...DEEPSEEK, preset: "custom", base_url: "https://other.example.com", key: NEW_KEY })).status, 200);
  assert.equal(decryptKey(rows[0].key_cipher, "https://other.example.com"), NEW_KEY);
  assert.equal((await call(route.PATCH, { id: 9, ...DEEPSEEK })).status, 404);
});

test("เปิด/ปิด เลือกค่าย และลบ", async () => {
  await add();
  await add();
  await call(route.PATCH, { enabled: true });
  assert.equal((await call(route.PATCH, { active: 2 })).status, 200);
  assert.deepEqual(setting, { enabled: true, provider_id: 2 });
  assert.equal((await call(route.PATCH, { active: 9 })).status, 404);
  assert.equal((await call(route.DELETE, { id: 2 })).status, 200);
  assert.equal(setting.provider_id, null);
  assert.equal((await call(route.DELETE, { id: 2 })).status, 404);
});

test("ทดสอบการเชื่อมต่อและดึงโมเดล: URL/key จากฐานเท่านั้น", async () => {
  await add();
  reply = () => Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  const ok = await call(check.POST, { id: 1, action: "test", base_url: "https://evil.example" });
  assert.deepEqual([ok.status, ok.error, typeof ok.ms], [200, undefined, "number"]);
  assert.equal(sent[0].url, "https://api.deepseek.com/chat/completions");
  assert.equal(sent[0].init.headers.Authorization, `Bearer ${KEY}`);
  reply = () => new Response(KEY, { status: 401 });
  assert.match((await call(check.POST, { id: 1, action: "test" })).error, /API key/);
  reply = () => Response.json({ data: [{ id: "b" }, { id: "a" }, null, { id: 5 }] });
  assert.deepEqual((await call(check.POST, { id: 1, action: "models" })).models, ["a", "b"]);
  assert.deepEqual([sent.at(-1).url, sent.at(-1).init.method], ["https://api.deepseek.com/models", "GET"]);
  reply = () => new Response("", { status: 404 });
  assert.ok((await call(check.POST, { id: 1, action: "models" })).error);
  assert.equal((await call(check.POST, { id: 1, action: "x" })).status, 400);
  assert.equal((await call(check.POST, { id: 9, action: "test" })).status, 404);
});
