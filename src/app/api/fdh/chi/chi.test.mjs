// รัน: node --test src/app/api/fdh/chi/chi.test.mjs
// ไฟล์ส่งเบิก สกส. (SSOP/AIPN): หมวด, กฎตรวจ, โครงไฟล์ตามสเปก, encoding windows-874, MD5 และชื่อไฟล์ (ไม่ต่อฐานข้อมูล)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";

const src = new URL("../../../../", import.meta.url);
// ไฟล์ .ts import กันแบบไม่มีนามสกุลและใช้ "@/" (ตามที่ Next/TS ต้องการ) จึงแปลงให้
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.session;"),
  "@/lib/db": stub("export const hisQuery = (...a) => globalThis.his(...a); export const insightQuery = (...a) => globalThis.insight(...a); export const insightTransaction = (fn) => globalThis.tx(fn);"),
  "../../../../../package.json": stub('export default { version: "0.1.0" };'),
};
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return STUBS[spec];
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, src).href, ctx);
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const chi = await import("./chi.ts");
const { buildAipn, buildSsop, thaiClock } = await import("./build.ts");

const H = { hcode: "10999", hname: "โรงพยาบาลทดสอบ" };
const NOW = new Date("2026-12-03T03:04:05Z"); // 10:04:05 เวลาไทย
const cp874 = new TextDecoder("windows-874");
const md5 = (b) => createHash("md5").update(b).digest("hex").toUpperCase();
const item = (o = {}) => ({
  icode: "1000001", svdate: "2026-11-02", cat: 3, home: true, name: "PARACETAMOL 500 mg", qty: 10, up: 1.5, amount: 15, paidst: "02",
  tmt: "100001", std: "", units: "TAB", pack: "100xTAB", sig_code: "0101", sig_text: "ครั้งละ 1 เม็ด", ...o,
});
const PID = "1100100100101"; // check digit ถูก
const ssop = (o = {}) => ({
  vn: "691102083012", hn: "0012345", vstdate: "2026-11-02", vsttime: "08:30:12", pttype: "34", inscl: "SSS", cid: PID, name: "นายทดสอบ ระบบ",
  hmain: "10999", income: 215, license: "ว.12345", clinic: "1", end_dt: "2026-11-02T10:00:00", typein: "1", typeout: "1",
  items: [item(), item({ icode: "3000001", cat: 7, home: false, name: "CBC", qty: 1, up: 200, amount: 200, tmt: "", std: "30101" })],
  dx: [{ code: "J069", type: "1", name: "Acute URI", license: "ว12345", date: "2026-11-02" }],
  ...o,
});
const aipn = (o = {}) => ({
  an: "690008294", hn: "0012345", vn: "691101080000", pttype: "34", inscl: "SSS", cid: PID, title: "นาย", fname: "ทดสอบ", lname: "ระบบ",
  dob: "1980-01-15", sex: "1", marriage: "2", changwat: "65", amphur: "1", nation: "99",
  regdate: "2026-11-01", regtime: "08:00:00", dchdate: "2026-11-05", dchtime: "12:00:00", dischs: "2", discht: "01", bw: 0, ward: "W01", dept: "1",
  income: 1215, leave_days: 0, auth_code: null, hmain: "10999", via_er: true, referred: false,
  items: [item({ amount: 15 }), item({ icode: "1001", cat: 1, home: false, name: "ค่าห้อง", qty: 4, up: 300, amount: 1200, tmt: "", std: "21101" })],
  dx: [{ code: "J189", type: "1", name: "Pneumonia", license: "ว12345", date: null }],
  ops: [{ code: "9671", name: "Ventilation", license: "ว12345", start_dt: "2026-11-01T09:00:00", end_dt: "2026-11-02T09:00:00" }],
  ...o,
});

/** แยกไฟล์เป็นบรรทัด (ตรวจว่าทุกบรรทัดจบ CRLF) และตรวจ Checksum ของ SSOP */
function ssopFile(bytes) {
  const s = cp874.decode(bytes);
  assert.ok(s.endsWith("\r\n"));
  assert.equal(s.replace(/\r\n/g, "").includes("\n"), false, "ไม่มี LF เดี่ยว");
  const lines = s.slice(0, -2).split("\r\n");
  const end = lines.pop();
  const m = /^<\?EndNote Checksum="([0-9A-F]{32})"\?>$/.exec(end);
  assert.ok(m, end);
  const body = bytes.subarray(0, bytes.length - Buffer.byteLength(`${end}\r\n`));
  assert.equal(m[1], md5(body), "MD5 จาก <?xml ถึง EOL หลัง </ClaimRec>");
  assert.equal(lines[0], '<?xml version="1.0" encoding="windows-874"?>');
  assert.equal(lines.at(-1), "</ClaimRec>");
  return lines;
}
const section = (lines, tag) => lines.slice(lines.indexOf(`<${tag}>`) + 1, lines.indexOf(`</${tag}>`));

test("หมวดค่ารักษา → BillMuad (SSOP) และ BillGrCS (AIPN)", () => {
  assert.deepEqual([1, 2, 3, 4, 7, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, null].map(chi.billMuad), ["1", "2", "3", "3", "7", "A", "B", "C", "D", "E", "F", "H", "I", "G", "G", "G"]);
  assert.equal(chi.billGrCs(3, false), "03");
  assert.equal(chi.billGrCs(3, true), "04");
  assert.equal(chi.billGrCs(4, false), "03");
  assert.equal(chi.billGrCs(7, false), "07");
  assert.equal(chi.billGrCs(18, false), "88");
  assert.equal(chi.billGrCs(null, false), "88");
  assert.equal(chi.payPlan("SSS"), "80");
  assert.equal(chi.payPlan("SSI"), "86");
});

test("ค่าในไฟล์: DR1, เลขบัตร, แผนก, ข้อความ, เงิน", () => {
  assert.equal(chi.dr1("ว.12345"), "ว12345");
  assert.equal(chi.dr1(" ว-1234 "), "ว1234");
  assert.equal(chi.dr1("ว12345"), "ว12345");
  assert.equal(chi.dr1("ว.12 345"), "ว12345");
  assert.equal(chi.dr1("ท5678"), "ท5678");
  assert.equal(chi.dr1("-12345"), "-12345");
  assert.equal(chi.dr1("ว123"), null);
  assert.equal(chi.dr1(null), null);
  // คำนำหน้าหลายตัวอักษร: ไม่ใช่ DR1 แต่ส่งค่าเดิมแบบโปรแกรม Claim
  for (const v of ["พท.ป.9999", "พท.ว.99999", "พท.ภ.99999", "กนอ.9999", "พ.ท.1234"]) {
    assert.equal(chi.dr1(v), null, v);
    assert.equal(chi.licenseOut(v), v, v);
  }
  // เลขล้วนและว่าง: ไม่ส่ง
  for (const v of ["12345", "1234567890123", "", null]) assert.equal(chi.licenseOut(v), "", String(v));
  assert.equal(chi.licenseOut(" ว.12345 "), "ว12345");
  assert.equal(chi.validPid(PID), true);
  assert.equal(chi.validPid("1100100100102"), false);
  assert.equal(chi.validPid("110010010010"), false);
  assert.equal(chi.clinic("1"), "01");
  assert.equal(chi.clinic("12"), "12");
  assert.equal(chi.clinic("13"), "99");
  assert.equal(chi.clinic(null), "99");
  assert.equal(chi.text(' a|b <x> "q" & \r\n z '), "a b x q z");
  assert.equal(chi.money(-0.001), "0.00");
  assert.equal(chi.money(-12.5), "-12.50");
  assert.equal(chi.qty(10), "10");
  assert.equal(chi.qty(0.255), "0.26");
});

test("totals: Amount = ผลรวมรายการ, Paid = paidst 01/03, ClaimAmt = Amount − Paid", () => {
  const t = chi.totals([item({ amount: 0.1 }), item({ amount: 0.2, paidst: "03" }), item({ amount: 100, paidst: "01" })]);
  assert.deepEqual(t, { amount: 100.3, paid: 100.2, claim: 0.1 });
});

test("กฎตรวจ SSOP", () => {
  assert.deepEqual(chi.ssopIssues(ssop()), []);
  const bad = ssop({ cid: "123", hmain: null, license: "12345", dx: [{ code: "J069", type: "2", name: null, license: null, date: null }], income: 100 });
  bad.items[0].tmt = "";
  const issues = chi.ssopIssues(bad);
  assert.deepEqual(issues.map((i) => i.code).sort(), ["hmain", "income", "pdx", "pid", "svpid", "tmt"]);
  assert.equal(issues.find((i) => i.code === "tmt").detail, "1000001");
  assert.equal(chi.levelOf(issues), "error");
  assert.equal(chi.levelOf([{ code: "income" }]), "warn");
  assert.deepEqual(chi.ssopIssues(ssop({ items: [], income: 0 })).map((i) => i.code), ["items"]);
  // เลขใบประกอบ: คำนำหน้าแบบอื่น = เตือน (ส่งออกได้) ; เลขล้วน/ว่าง = error
  const thai = chi.ssopIssues(ssop({ license: "พท.ป.9999" }));
  assert.deepEqual(thai, [{ code: "dr_other", detail: "พท.ป.9999" }]);
  assert.equal(chi.levelOf(thai), "warn");
  assert.deepEqual(chi.ssopIssues(ssop({ license: "12345" })).map((i) => i.code), ["svpid"]);
  assert.deepEqual(chi.ssopIssues(ssop({ license: null })).map((i) => i.code), ["svpid"]);
  // ยอด HOSxP ต่างจากผลรวมรายการไม่ถึง 1 บาท = ไม่เตือน
  assert.deepEqual(chi.ssopIssues(ssop({ income: 215.99 })), []);
  assert.deepEqual(chi.ssopIssues(ssop({ income: 214.01 })), []);
  assert.deepEqual(chi.ssopIssues(ssop({ income: 216 })).map((i) => i.code), ["income"]);
});

test("กฎตรวจ AIPN", () => {
  assert.deepEqual(chi.aipnIssues(aipn()), []);
  const codes = chi.aipnIssues(aipn({ dchtime: null, dischs: "", discht: "x", dx: [{ code: "J189", type: "1", name: null, license: "", date: null }] })).map((i) => i.code);
  assert.deepEqual(codes.sort(), ["dchdate", "dischs", "discht", "pdx_dr"]);
  assert.deepEqual(chi.aipnIssues(aipn({ dx: [{ code: "J189", type: "1", name: null, license: "กนอ.9999", date: null }] })), [{ code: "dr_other", detail: "กนอ.9999" }]);
  // AN ที่ไม่มีวินิจฉัยเลย = ติด pdx (error)
  const noDx = chi.aipnIssues(aipn({ dx: [] }));
  assert.deepEqual(noDx.map((i) => i.code), ["pdx"]);
  assert.equal(chi.levelOf(noDx), "error");
  // ทารกอายุไม่ถึง 28 วันไม่มีน้ำหนัก = เตือน
  assert.deepEqual(chi.aipnIssues(aipn({ dob: "2026-10-20" })).map((i) => i.code), ["admwt"]);
  assert.deepEqual(chi.aipnIssues(aipn({ dob: "2026-10-20", bw: 3200 })), []);
});

test("ทุกกฎมีข้อความ ตรวจจาก และวิธีแก้ ; KIND_RULES ครอบทุกรหัสที่ ssopIssues/aipnIssues ออกได้", () => {
  for (const [code, r] of Object.entries(chi.RULES)) {
    for (const k of ["text", "source", "fix"]) assert.ok(r[k].trim(), `${code}.${k}`);
  }
  assert.deepEqual([...new Set([...chi.KIND_RULES.ssop, ...chi.KIND_RULES.aipn])].sort(), Object.keys(chi.RULES).sort());
  const badSsop = ssop({ cid: "1", hmain: null, license: "12345", dx: [], items: [], income: 1 });
  const badAipn = aipn({ cid: "1", hmain: null, dchtime: null, dischs: "", discht: "", dob: "2026-10-20", income: 1, dx: [{ code: "J189", type: "1", name: null, license: "", date: null }] });
  for (const [kind, c] of [["ssop", badSsop], ["aipn", badAipn]]) {
    const out = (kind === "ssop" ? chi.ssopIssues : chi.aipnIssues)(c).map((i) => i.code);
    assert.ok(out.length > 4);
    for (const code of out) assert.ok(chi.KIND_RULES[kind].includes(code), `${kind} ${code}`);
  }
});

test("thaiClock เป็นเวลาไทยไม่ขึ้นกับเขตเวลาของ server", () => {
  assert.deepEqual(thaiClock(NOW), { iso: "2026-12-03T10:04:05", ymd: "20261203", hms: "100405" });
  assert.deepEqual(thaiClock(new Date("2026-12-03T18:00:00Z")).ymd, "20261204");
});

test("SSOP: ชื่อ zip/ไฟล์, โครง XML, จำนวนช่องต่อตาราง, Checksum และ windows-874", () => {
  const { zipName, files } = buildSsop([ssop(), ssop({ vn: "691102083013", items: [item({ icode: "3000001", cat: 7, home: false, tmt: "", std: "30101", amount: 200, up: 200, qty: 1 })], income: 200 })], H, 7, NOW);
  assert.equal(zipName, "10999_SSOPBIL_0007_01_20261203-100405.zip");
  assert.deepEqual(files.map((f) => f.name), ["BILLTRAN20261203.TXT", "BILLDISP20261203.TXT", "OPServices20261203.TXT"]);
  const [bt, bd, os] = files.map((f) => ssopFile(f.data));
  for (const lines of [bt, bd, os]) {
    assert.equal(lines[1], '<ClaimRec System="OP" PayPlan="SS" Version="0.93">');
    assert.deepEqual(lines.slice(2, 9), ["<Header>", "<HCODE>10999</HCODE>", "<HNAME>โรงพยาบาลทดสอบ</HNAME>", "<DATETIME>2026-12-03T10:04:05</DATETIME>", "<SESSNO>0007</SESSNO>", lines[7], "</Header>"]);
  }
  // ภาษาไทยเป็นไบต์ TIS-620 ไม่ใช่ UTF-8
  assert.ok(files[0].data.includes(0xe2)); // "โ"
  assert.equal(Buffer.from(files[0].data).includes(Buffer.from("โรง", "utf8")), false);

  const trans = section(bt, "BILLTRAN");
  assert.equal(bt[7], "<RECCOUNT>2</RECCOUNT>");
  assert.ok(trans.every((l) => l.split("|").length === 19));
  assert.deepEqual(trans[0].split("|"), ["", "", "2026-11-02T08:30:12", "10999", "691102083012", "", "0012345", "", "215.00", "0.00", "", "A", PID, "นายทดสอบ ระบบ", "10999", "80", "215.00", "", "0.00"]);
  const items = section(bt, "BillItems");
  assert.equal(items.length, 3);
  assert.ok(items.every((l) => l.split("|").length === 13));
  assert.deepEqual(items[0].split("|"), ["691102083012", "2026-11-02", "3", "1000001", "100001", "PARACETAMOL 500 mg", "10", "1.50", "15.00", "1.50", "15.00", "691102083012", "OP1"]);
  assert.deepEqual(items[1].split("|").slice(2, 5), ["7", "3000001", "30101"]);
  // Amount ของ BILLTRAN = ผลรวม ChargeAmt ของ BillItems
  const sum = items.filter((l) => l.startsWith("691102083012|")).reduce((s, l) => s + Number(l.split("|")[8]), 0);
  assert.equal(sum.toFixed(2), trans[0].split("|")[8]);

  // Dispensing เฉพาะ visit ที่มียา
  assert.equal(bd[7], "<RECCOUNT>1</RECCOUNT>");
  const disp = section(bd, "Dispensing");
  assert.equal(disp.length, 1);
  assert.equal(disp[0].split("|").length, 18);
  assert.deepEqual(disp[0].split("|").slice(7, 17), ["ว12345", "1", "15.00", "15.00", "0.00", "0.00", "HP", "SS", "1", "691102083012"]);
  const di = section(bd, "DispensedItems");
  assert.deepEqual(di.map((l) => l.split("|").length), [19]);
  assert.equal(di[0].split("|")[3], "100001");

  const svc = section(os, "OPServices");
  assert.ok(svc.every((l) => l.split("|").length === 22));
  assert.deepEqual(svc[0].split("|").slice(0, 15), ["691102083012", "691102083012", "EC", "10999", "0012345", PID, "3", "01", "1", "1", "", "ว12345", "01", "2026-11-02T08:30:12", "2026-11-02T10:00:00"]);
  const dx = section(os, "OPDx");
  assert.deepEqual(dx[0].split("|"), ["EC", "691102083012", "1", "IT", "J069", "Acute URI"]);
});

test("SSOP: ยาที่ผู้ป่วยจ่ายเองไม่เบิก (ClaimUP/ClaimAmount 0) และค่าที่ไม่อยู่ในสเปกใช้ 9", () => {
  const c = ssop({ items: [item({ paidst: "01" })], income: 15, typein: "7", typeout: "8", end_dt: null });
  const [bt, bd, os] = buildSsop([{ ...c, license: "พท.ป.9999" }], H, 1, NOW).files.map((f) => ssopFile(f.data));
  assert.equal(section(bd, "Dispensing")[0].split("|")[7], "พท.ป.9999");
  assert.equal(section(os, "OPServices")[0].split("|")[11], "พท.ป.9999");
  assert.deepEqual(section(bt, "BILLTRAN")[0].split("|").slice(8, 10).concat(section(bt, "BILLTRAN")[0].split("|")[16]), ["15.00", "15.00", "0.00"]);
  assert.deepEqual(section(bt, "BillItems")[0].split("|").slice(9, 11), ["0.00", "0.00"]);
  const svc = section(os, "OPServices")[0].split("|");
  assert.deepEqual([svc[8], svc[9], svc[14]], ["9", "9", "2026-11-02T08:30:12"]);
});

test("AIPN: ชื่อ zip/ไฟล์, HMAC ไม่รวมบรรทัด <?xml, IPADT 22 ช่อง, BillItems 20 ช่อง", () => {
  const { zipName, files } = buildAipn([aipn(), aipn({ an: "12345" })], H, 10001, NOW, "0.1.0");
  assert.equal(zipName, "10999AIPN10001.ZIP");
  assert.deepEqual(files.map((f) => f.name), ["10999-AIPN-690008294-20261203100405.xml", "10999-AIPN-0012345-20261203100405.xml"]);
  const bytes = files[0].data;
  const s = cp874.decode(bytes);
  const lines = s.slice(0, -2).split("\r\n");
  assert.equal(lines[0], '<?xml version="1.0" encoding="windows-874"?>');
  assert.equal(lines[1], "<CIPN>");
  const end = lines.at(-1);
  const m = /^<\?EndNote HMAC="([0-9A-F]{32})"\?>$/.exec(end);
  assert.ok(m, end);
  const head = Buffer.byteLength(`${lines[0]}\r\n`);
  assert.equal(m[1], md5(bytes.subarray(head, bytes.length - Buffer.byteLength(`${end}\r\n`))));
  assert.equal(lines.at(-2), "</CIPN>");
  assert.ok(lines.includes('<DocSysID version="2.1">AIPN</DocSysID>'));
  assert.ok(lines.includes("<authorName>H:BKH Insight 0.1.0 โรงพยาบาลทดสอบ</authorName>"));
  assert.ok(lines.includes("<effectiveTime>2026-12-03T10:04:05</effectiveTime>"));
  assert.ok(lines.includes("<UPayPlan>80</UPayPlan>"));
  assert.ok(lines.includes("<CareAs>M</CareAs>"));
  const adt = /^<IPADT>(.*)<\/IPADT>$/.exec(lines.find((l) => l.startsWith("<IPADT>")))[1].split("|");
  assert.equal(adt.length, 22);
  assert.deepEqual(adt.slice(0, 3), ["690008294", "0012345", "1"]);
  assert.deepEqual(adt.slice(9, 22), ["65", "01", "099", "E", "E", "2026-11-01T08:00:00", "2026-11-05T12:00:00", "0", "2", "1", "", "W01", "01"]);
  assert.ok(lines.includes('<IPDx Reccount="1">'));
  assert.equal(lines[lines.indexOf('<IPDx Reccount="1">') + 1], "1|1|ICD-10|J189|Pneumonia|ว12345|2026-11-05");
  assert.equal(lines[lines.indexOf('<IPOp Reccount="1">') + 1], "1|ICD9CM|9671|Ventilation|ว12345|2026-11-01T09:00:00|2026-11-02T09:00:00|10999:Undefine");
  const bi = lines.indexOf('<BillItems Reccount="2">');
  assert.ok(bi > 0);
  const rows = lines.slice(bi + 1, bi + 3).map((l) => l.split("|"));
  assert.deepEqual(rows.map((r) => r.length), [20, 20]);
  assert.deepEqual(rows[0].slice(0, 3).concat(rows[0].slice(12, 17)), ["1", "2026-11-02", "04", "04", "", "TMT", "100001", "D"]);
  assert.deepEqual(rows[1].slice(12, 17), ["01", "21101", "", "", "D"]);
  assert.ok(lines.includes("<DRGCharge>1215.00</DRGCharge>"));
});

test("AIPN: ทารก AdmType N พร้อมน้ำหนัก 3 ตำแหน่ง, รับส่งต่อ AdmSource R, HMain อื่น CareAs A", () => {
  const s = cp874.decode(buildAipn([aipn({ dob: "2026-10-25", bw: 3250, referred: true, via_er: false, hmain: "11111" })], H, 10000, NOW, "0.1.0").files[0].data);
  const adt = /<IPADT>(.*)<\/IPADT>/.exec(s)[1].split("|");
  assert.deepEqual([adt[12], adt[13], adt[19]], ["N", "R", "3.250"]);
  // ผู้ใหญ่: ipt.bw เป็นกรัม (72000) แต่ AdmWt ใส่เฉพาะทารก
  const adult = cp874.decode(buildAipn([aipn({ bw: 72000 })], H, 10000, NOW, "0.1.0").files[0].data);
  assert.equal(/<IPADT>(.*)<\/IPADT>/.exec(adult)[1].split("|")[19], "");
  assert.ok(s.includes("<CareAs>A</CareAs>"));
  // แพทย์แผนไทยส่งเลขเดิมในช่อง DR ของ IPDx
  const thai = cp874.decode(buildAipn([aipn({ dx: [{ code: "J189", type: "1", name: null, license: "พท.ป.9999", date: null }] })], H, 10000, NOW, "0.1.0").files[0].data);
  assert.ok(thai.includes("1|1|ICD-10|J189|N/A|พท.ป.9999|2026-11-05"));
});

test("parseExport", () => {
  assert.deepEqual(chi.parseExport({ start: "2026-11-01", end: "2026-11-30", refs: ["691102083012"] }), { ok: true, value: { start: "2026-11-01", end: "2026-11-30", refs: ["691102083012"] } });
  assert.equal(chi.parseExport({ start: "2026-11-01", end: "2026-11-30", refs: [] }).ok, false);
  assert.equal(chi.parseExport({ start: "2026-11-01", end: "2026-11-30", refs: ["1", "1"] }).ok, false);
  assert.equal(chi.parseExport({ start: "2026-11-01", end: "2026-11-30", refs: ["1; DROP"] }).ok, false);
  assert.equal(chi.parseExport(null).ok, false);
});

test("toRow/sortRows/summarize", () => {
  const rows = [chi.toRow("ssop", ssop(), null), chi.toRow("ssop", ssop({ vn: "1", cid: null }), { id: "3", at: "2026-11-03 10:00", session_no: 2, confirmed: false })];
  assert.equal(rows[0].level, "ok");
  assert.equal(rows[1].level, "error");
  assert.deepEqual(chi.summarize(rows), { error: 1, warn: 0, ok: 1, sent: 1 });
  assert.equal(chi.sentOf(rows[0].batch), "none");
  assert.equal(chi.sentOf(rows[1].batch), "pending");
  assert.deepEqual(chi.sortRows([...rows], "level", "asc").map((r) => r.ref), ["1", "691102083012"]);
  const ip = chi.toRow("aipn", aipn(), null);
  assert.deepEqual([ip.ref, ip.name, ip.date, ip.pdx, ip.amount], ["690008294", "นายทดสอบ ระบบ", "2026-11-05", "J189", 1215]);
});

// ---- route จริง (POST ส่งออก) กับ HOSxP/insight จำลอง ----
const { chiHandlers } = await import("./handlers.ts");
const JSZip = (await import("jszip")).default;

function fakeHis(visits) {
  const calls = [];
  globalThis.his = async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.includes("FROM pttype WHERE hipdata_code")) return [{ pttype: "34", hipdata_code: "SSS" }];
    if (sql.includes("FROM opdconfig")) return [{ hospitalcode: "10999", hospitalname: "โรงพยาบาลทดสอบ" }];
    if (sql.includes("FROM ovst v")) return visits.map((v) => ({ ...v, items: undefined, dx: undefined }));
    if (sql.includes("FROM opitemrece")) return visits.filter((v) => params.includes(v.vn)).flatMap((v) => v.items.map((i) => ({ ...i, ref: v.vn, home: i.home ? 1 : 0 })));
    if (sql.includes("FROM ovstdiag")) return visits.filter((v) => params.includes(v.vn)).flatMap((v) => v.dx.map((d) => ({ ...d, ref: v.vn })));
    throw new Error(`unexpected his SQL: ${sql.slice(0, 60)}`);
  };
  return calls;
}
function fakeInsight() {
  const writes = [];
  globalThis.insight = async () => [];
  globalThis.tx = async (fn) =>
    fn(async (sql, params) => {
      if (sql.includes("nextval('chi_ssop_session')")) return [{ n: "7" }];
      writes.push({ sql, params });
      return [{ id: "55" }];
    });
  return writes;
}
const post = (body) => chiHandlers("ssop").POST(new Request("http://x/api/fdh/ssop", { method: "POST", body: JSON.stringify(body) }));

test("POST /api/fdh/ssop: ส่งออก zip 3 ไฟล์ บันทึกชุดพร้อม session และอ่าน opitemrece ตาม VN เป็นสตริง", async () => {
  globalThis.session = { user: { name: "ผู้ทดสอบ", userId: 9 } };
  const calls = fakeHis([ssop(), ssop({ vn: "691102083013", cid: "1" })]);
  const writes = fakeInsight();
  const res = await post({ start: "2026-11-02", end: "2026-11-02", refs: ["691102083012"] });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Disposition"), /filename="10999_SSOPBIL_0007_01_\d{8}-\d{6}\.zip"/);
  assert.equal(res.headers.get("X-Batch-Id"), "55");
  const zip = await JSZip.loadAsync(await res.arrayBuffer());
  assert.deepEqual(Object.keys(zip.files).map((f) => f.replace(/\d{8}/, "D")).sort(), ["BILLDISP" + "D.TXT", "BILLTRAN" + "D.TXT", "OPServices" + "D.TXT"].sort());
  const opi = calls.find((c) => c.sql.includes("FROM opitemrece"));
  assert.match(opi.sql, /FORCE INDEX \(ix_vn\)/);
  assert.ok(opi.params.every((p) => typeof p === "string"));
  const [w] = writes;
  assert.match(w.sql, /INSERT INTO claim_batch /);
  assert.deepEqual(w.params.slice(0, 5), ["ssop", "OP", "ผู้ทดสอบ", 9, 1]);
  assert.equal(w.params[7], 7);
  assert.match(w.params[8], /^10999_SSOPBIL_0007_01_/);
  assert.deepEqual(w.params[9], ["691102083012"]);
  assert.deepEqual(w.params[15], [215]);
});

test("POST /api/fdh/ssop: รายที่ติดกฎ error = 409, ไม่อยู่ในช่วง = 400, ไม่ login = 401 และไม่บันทึกอะไร", async () => {
  globalThis.session = { user: { name: "ผู้ทดสอบ", userId: 9 } };
  fakeHis([ssop(), ssop({ vn: "691102083013", cid: "1" })]);
  const writes = fakeInsight();
  assert.equal((await post({ start: "2026-11-02", end: "2026-11-02", refs: ["691102083013"] })).status, 409);
  assert.equal((await post({ start: "2026-11-02", end: "2026-11-02", refs: ["999"] })).status, 400);
  assert.equal((await post({ start: "2026-11-02", end: "2026-12-30", refs: ["691102083012"] })).status, 400);
  globalThis.session = null;
  assert.equal((await post({ start: "2026-11-02", end: "2026-11-02", refs: ["691102083012"] })).status, 401);
  assert.equal(writes.length, 0);
});
