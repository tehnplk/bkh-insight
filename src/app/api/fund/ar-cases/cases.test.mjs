// รัน: node --test src/app/api/fund/ar-cases/cases.test.mjs
// กติกา pure ของทะเบียนรายที่พัก + ข้อความ SQL/migration ที่ต้องสอดคล้องกัน + สิทธิอ่านสดจาก users (ไม่ต่อฐานข้อมูล)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

// cases.ts import ไฟล์อื่นแบบไม่มีนามสกุล จึงเติม .ts ให้ (เหมือน settle.test.mjs) ; session.ts ใช้ auth/db จำลอง
const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.fake.session;"),
  "@/lib/db": stub("export const insightQuery = (...a) => globalThis.fake.query(...a);"),
  "@/lib/ar-case-access": new URL("../../../../lib/ar-case-access.ts", import.meta.url).href,
};
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return { url: STUBS[spec], shortCircuit: true };
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const { canSeeCases, TEAMS } = await import("../../../../lib/ar-case-access.ts");
const { HELD_ADVICE, HOLD_LABEL } = await import("../ar-sync/ledger.ts");
const { CLOSE_LOCKED, HOLD_REASON, LOCK_REASON, STATUS_LABEL } = await import("../ar-settle/settle.ts");
const { REASON_LABELS, heldItems, parseCasePatch, reasonAdvice, reasonLabel, settleItems } = await import("./cases.ts");
const { caseSession, casesAllowed } = await import("./session.ts");
// ไฟล์ในเครื่อง Windows อาจเป็น CRLF
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("canSeeCases: admin หรือกลุ่มงานประกัน/การเงิน ; user ทั่วไป ไม่มี session หรือกลุ่มที่ไม่รู้จัก = ไม่ได้", () => {
  assert.deepEqual(TEAMS, ["insurance", "finance"]);
  const yes = [{ role: "admin" }, { role: "admin", teams: [] }, { role: "user", teams: ["insurance"] }, { role: "user", teams: ["finance"] }, { teams: ["finance", "insurance"] }];
  const no = [null, undefined, {}, { role: "user" }, { role: "user", teams: [] }, { role: "user", teams: ["hr"] }, { role: "Admin" }];
  assert.deepEqual(yes.map(canSeeCases), yes.map(() => true));
  assert.deepEqual(no.map(canSeeCases), no.map(() => false));
});

const AT = "2026-12-03 10:15:00.123456+07";
test("parseCasePatch: ตรวจ id, updated_at, สถานะ, ความยาว ; ตัดช่องว่าง ว่าง = null ; ปิดเรื่องต้องมีผลตรวจ", () => {
  const ok = { id: "12", updated_at: AT, status: "checking", owner_name: "  งานประกัน  ", decision: "" };
  assert.deepEqual(parseCasePatch(ok), { id: "12", updated_at: AT, status: "checking", owner_name: "งานประกัน", decision: null });
  assert.deepEqual(parseCasePatch({ ...ok, updated_at: "2026-12-03 10:15:00+07" }).updated_at, "2026-12-03 10:15:00+07");
  for (const bad of [
    null, {}, { ...ok, id: "0" }, { ...ok, id: 12 }, { ...ok, id: "1;" }, { ...ok, updated_at: undefined }, { ...ok, updated_at: "yesterday" },
    { ...ok, status: "done" }, { ...ok, owner_name: 5 }, { ...ok, owner_name: "x".repeat(101) }, { ...ok, decision: "x".repeat(2001) },
    { ...ok, status: "closed" }, { ...ok, status: "closed", decision: "   " },
  ]) assert.ok("error" in parseCasePatch(bad), JSON.stringify(bad));
  assert.deepEqual(parseCasePatch({ ...ok, status: "closed", decision: " ตรวจแล้ว " }).decision, "ตรวจแล้ว");
  assert.equal(parseCasePatch({ ...ok, owner_name: null }).owner_name, null);
});

test("เหตุและวิธีตรวจใช้ข้อความเดิมของ ar-sync/ar-settle ; รหัสสองแหล่งไม่ชนกัน", () => {
  assert.equal(reasonLabel("sync", "negative"), HOLD_LABEL.negative);
  assert.equal(reasonAdvice("sync", "admit"), HELD_ADVICE);
  assert.equal(reasonLabel("settle", "hold_closed"), STATUS_LABEL.hold_closed);
  assert.deepEqual(reasonAdvice("settle", "hold_adjusted"), [HOLD_REASON.hold_adjusted]);
  assert.deepEqual(reasonAdvice("settle", "mixed"), [HOLD_REASON.mixed]);
  assert.deepEqual(reasonAdvice("settle", "gone"), [`${LOCK_REASON.gone} ${CLOSE_LOCKED}`]);
  assert.deepEqual([reasonLabel("settle", "xyz"), reasonAdvice("settle", "xyz")], ["xyz", []]);
  const settleKeys = Object.keys(REASON_LABELS).filter((k) => !(k in HOLD_LABEL));
  assert.deepEqual(Object.keys(HOLD_LABEL).filter((k) => settleKeys.includes(k)), []);
  for (const k of Object.keys(STATUS_LABEL).filter((k) => k.startsWith("hold_"))) assert.ok(k in REASON_LABELS, k);
});

test("heldItems: ref = หนี้หลัก ไม่มียอด IP มี an", () => {
  assert.deepEqual(heldItems([{ patient_type: "OP", ref: "1001", reason: "admit" }, { patient_type: "IP", ref: "690000001", reason: "zero" }]), [
    { patient_type: "OP", ref: "1001", vn: null, an: null, reason: "admit", doc: null, amount: null },
    { patient_type: "IP", ref: "690000001", vn: null, an: "690000001", reason: "zero", doc: null, amount: null },
  ]);
  // ค้างชำระ (PA-) vn/an ไม่มี prefix
  assert.deepEqual(heldItems([{ patient_type: "OP", ref: "PA-690910000001", reason: "arrears_negative" }, { patient_type: "IP", ref: "PA-690000777", reason: "arrears_negative" }]).map((c) => [c.ref, c.vn, c.an]), [
    ["PA-690910000001", "690910000001", null], ["PA-690000777", null, "690000777"],
  ]);
});

const row = (o) => ({ key: `${o.patient_type}:${o.ref}`, closable: false, close_amount: 0, close_default: false, paid: 0, remaining: 0, lines: 1, ...o });
const debtRow = (patient_type, ref, id) => ({ patient_type, ref, vn: patient_type === "OP" ? id : null, an: patient_type === "IP" ? id : null });
test("settleItems: พักไว้ทุกเหตุ, ขาด/เกินคนละหนี้ทุกราย, ผู้ป่วยนอกที่ปิดไม่ได้ (gone/empty/mixed) ; left และรายปกติไม่เข้า ; ref = หนี้หลักเลขน้อยสุด", () => {
  const VN = "690101000001", VN2 = "690101000002", AN = "690000001";
  const rows = [
    row({ patient_type: "IP", ref: AN, group: "held", status: "hold_inst", paid: 700, remaining: null }),
    row({ patient_type: "OP", ref: VN, group: "diff", status: "mixed", close_warn: "mixed", remaining: 0 }),
    row({ patient_type: "OP", ref: VN2, group: "diff", status: "over", close_warn: "gone", remaining: -50 }),
    row({ patient_type: "IP", ref: "690000002", group: "diff", status: "over", close_warn: "gone", closable: true, remaining: -50 }), // IP ติ๊กเองได้
    row({ patient_type: "OP", ref: "690101000003", group: "diff", status: "over", close_warn: "left", remaining: -20 }),
    row({ patient_type: "OP", ref: "690101000004", group: "match", status: "match" }),
    { ...row({ patient_type: "OP", ref: null, group: "none", status: "no_ref" }), key: "row:9" },
  ];
  const debts = [debtRow("IP", `${AN}:LENS`, AN), debtRow("IP", AN, AN), debtRow("OP", "20:CR", VN), debtRow("OP", "100", VN), debtRow("OP", "20", VN)];
  assert.deepEqual(settleItems(rows, debts, "STM D"), [
    { patient_type: "IP", ref: AN, vn: null, an: AN, reason: "hold_inst", doc: "STM D", amount: 700 },
    { patient_type: "OP", ref: "20", vn: VN, an: null, reason: "mixed", doc: "STM D", amount: 0 },
    { patient_type: "OP", ref: VN2, vn: VN2, an: null, reason: "gone", doc: "STM D", amount: -50 },
  ]);
});

test("SQL และ migration: ON CONFLICT ตรง unique index, เปิดใหม่และ log จาก UPDATE เดียวกัน, ประวัติต่อท้ายอย่างเดียว, teams ตรง TEAMS", () => {
  const mig = read("../../../../../db/migrations/202612031400_ar_case.sql");
  const sql = read("./sql.ts");
  const route = read("./route.ts");
  assert.ok(mig.includes("CREATE UNIQUE INDEX ar_case_key ON ar_case (patient_type, ref, reason, (COALESCE(doc, '')));"));
  assert.ok(sql.includes("ON CONFLICT (patient_type, ref, reason, (COALESCE(doc, ''))) DO NOTHING"));
  assert.ok(mig.includes(`CHECK (teams <@ ARRAY[${TEAMS.map((t) => `'${t}'`).join(", ")}]::text[])`));
  assert.ok(mig.includes("BEFORE UPDATE OR DELETE ON ar_case_log") && mig.includes("BEFORE TRUNCATE ON ar_case_log"));
  // log "ระบบพักซ้ำ" มาจาก RETURNING ของ UPDATE ที่เปิดเรื่องจริง (ตรวจ WHERE กับแถวล่าสุดหลังรอ lock) ไม่ใช่ snapshot ก่อน upsert
  assert.match(sql, /re AS \(\n {2}UPDATE ar_case c SET status = 'open'[\s\S]*?AND c\.status = 'closed'\n {2}RETURNING c\.id\n\)/);
  assert.match(sql, /touch AS \(\n {2}UPDATE ar_case c SET last_seen_at = now\(\)[\s\S]*?AND c\.status <> 'closed'\n {2}RETURNING c\.id\n\)/);
  assert.ok(sql.includes("SELECT id, 'ระบบ', 'found', 'open' FROM ins\nUNION ALL SELECT id, 'ระบบ', 'reopen', 'open' FROM re`"));
  assert.doesNotMatch(sql, /prev|xmax/);
  // PATCH ต้องเทียบค่าเดิมที่ฟอร์มเห็น และไม่มี UPDATE/DELETE ของ ar_case_log ที่ใดในโค้ด
  assert.ok(route.includes("WHERE c.id = $1 AND c.updated_at = $6::timestamptz"));
  for (const src of [sql, route]) assert.doesNotMatch(src, /(UPDATE|DELETE FROM)\s+ar_case_log/);
  // ไม่ส่ง sort = พบใหม่ก่อน (parseGridQuery ให้ dir = asc เป็นค่าเริ่มต้น)
  assert.ok(route.includes('ORDER BY c.${sort ?? "first_seen_at"} ${sort && dir === "asc" ? "ASC" : "DESC"}'));
});

test("casesAllowed/caseSession: role และ teams อ่านสดจาก users ตาม userId (ไม่เชื่อ JWT) ; super user ใช้ token ; อ่านไม่ได้หรือไม่พบ = ไม่ได้", async () => {
  const calls = [];
  const db = { 1: { role: "user", teams: ["insurance"] }, 2: { role: "user", teams: [] }, 3: { role: "admin", teams: [] } };
  globalThis.fake = {
    query: async (sql, params) => {
      calls.push(sql);
      if (params[0] === "9") throw new Error("down");
      return db[params[0]] ? [db[params[0]]] : [];
    },
  };
  assert.equal(await casesAllowed({ name: "su", role: "admin" }), true); // super user ไม่มี userId ไม่อ่านฐาน
  assert.equal(calls.length, 0);
  assert.equal(await casesAllowed({ userId: "1", role: "user", teams: [] }), true); // เพิ่งได้กลุ่ม ยังไม่ login ใหม่
  assert.equal(await casesAllowed({ userId: "2", role: "admin", teams: ["finance"] }), false); // ถูกถอดกลุ่ม/admin แล้ว แม้ JWT ยังมี
  assert.equal(await casesAllowed({ userId: "3", role: "user" }), true);
  for (const id of ["8", "9"]) assert.equal(await casesAllowed({ userId: id, role: "admin", teams: ["finance"] }), false); // ไม่พบ/ไม่อนุมัติ, ฐานล่ม
  assert.equal(await casesAllowed(undefined), false);
  assert.ok(calls.every((q) => q.includes("to_jsonb(u) -> 'teams'") && q.includes("WHERE u.id = $1 AND u.is_approve")));
  globalThis.fake.session = null;
  assert.equal((await caseSession()).error.status, 401);
  globalThis.fake.session = { user: { name: "ก", userId: "2" } };
  assert.equal((await caseSession()).error.status, 403);
  globalThis.fake.session = { user: { name: "ข", userId: "1" } };
  assert.deepEqual(await caseSession(), { name: "ข" });
});

test("ก่อนรัน migration: sign-in และรายชื่อผู้ใช้อ่าน teams ผ่าน to_jsonb (ไม่มีคอลัมน์ = ว่าง) ; page และเมนูใช้ casesAllowed", () => {
  assert.ok(read("../../../../auth.ts").includes("RETURNING id, role, to_jsonb(users) -> 'teams' AS teams, permission, is_approve"));
  assert.ok(read("../../admin/users/route.ts").includes("COALESCE(to_jsonb(users) -> 'teams', '[]'::jsonb) AS teams"));
  assert.ok(read("../../../(app)/fund/ar-cases/page.tsx").includes("casesAllowed(session?.user)"));
  assert.ok(read("../../../../components/app-shell/user-menu.tsx").includes("casesAllowed(user)"));
});
