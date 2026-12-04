// ไฟล์ส่งเบิก สกส. (CHI) ของประกันสังคม: ข้อมูลราย visit/admission, การแปลงหมวด, กฎตรวจก่อนส่ง และชนิดของตาราง (pure ไม่มี import ค่า)
// ใช้ได้ทั้ง route, หน้า (client) และ chi.test.mjs ; สร้างไฟล์ (cp874 + MD5) อยู่ที่ build.ts
// สเปก: SSOP v0.93 (OPD-SS 20171123 + แก้ไข 14 ก.พ. 2561) และ AIPN v2.1 (220608) ของ สกส.

export type ChiKind = "ssop" | "aipn";
export const KIND_TYPE: Record<ChiKind, "OP" | "IP"> = { ssop: "OP", aipn: "IP" };
/** หน้า /fdh/ssop ตามวันรับบริการ, /fdh/aipn ตามวันจำหน่าย ; ไม่เกิน 31 วันเพราะอ่าน opitemrece ทุกรายในช่วง */
export const MAX_DAYS = 31;
/** รายต่อการส่งออกหนึ่งครั้ง (SSOP ราว 700 visit ต่อเดือน, AIPN ราว 20 AN) */
export const MAX_EXPORT = 2000;

/** รายการค่าใช้จ่ายหนึ่งแถวของ opitemrece (cat = income.drg_chrgitem_id ; 3/4 = ยา) */
export type ChiItem = {
  icode: string;
  svdate: string;
  cat: number | null;
  home: boolean;
  name: string | null;
  qty: number;
  up: number;
  amount: number;
  paidst: string | null;
  tmt: string;
  std: string;
  units: string | null;
  pack: string | null;
  sig_code: string | null;
  sig_text: string | null;
};
export type ChiDx = { code: string; type: string; name: string | null; license: string | null; date: string | null };
export type ChiOp = { code: string; name: string | null; license: string | null; start_dt: string; end_dt: string };

export type SsopCase = {
  vn: string;
  hn: string;
  vstdate: string;
  vsttime: string;
  pttype: string;
  inscl: string | null;
  cid: string | null;
  name: string;
  hmain: string | null;
  income: number;
  license: string | null;
  clinic: string | null;
  end_dt: string | null;
  typein: string;
  typeout: string;
  items: ChiItem[];
  dx: ChiDx[];
};

export type AipnCase = {
  an: string;
  hn: string;
  vn: string | null;
  pttype: string;
  inscl: string | null;
  cid: string | null;
  title: string;
  fname: string;
  lname: string;
  dob: string | null;
  sex: string | null;
  marriage: string | null;
  changwat: string | null;
  amphur: string | null;
  nation: string | null;
  regdate: string;
  regtime: string | null;
  dchdate: string | null;
  dchtime: string | null;
  dischs: string | null;
  discht: string | null;
  bw: number | null;
  ward: string | null;
  dept: string | null;
  income: number;
  leave_days: number;
  auth_code: string | null;
  hmain: string | null;
  via_er: boolean;
  referred: boolean;
  items: ChiItem[];
  dx: ChiDx[];
  ops: ChiOp[];
};

// ---- หมวดค่ารักษา (ประกาศที่เดียว) ----

export const isDrug = (cat: number | null) => cat === 3 || cat === 4;
/**
 * SSOP BillMuad จากหมวดค่ารักษา 1–19 (income.drg_chrgitem_id ชุดเดียวกับ CHA ของ e-Claim): 1–9 ตามเลข, 10 อุปกรณ์ A, 11 หัตถการ B, 12 พยาบาล C,
 * 13 ทันตกรรม D, 14 กายภาพ E, 15 ฝังเข็ม F, 16 ห้องผ่าตัด/คลอด H, 17 ค่าธรรมเนียมบุคลากร I, อื่น G ; ยาทุกรายการเป็น 3 (สเปกไม่มีหมวด 4)
 */
const MUAD = ["", "1", "2", "3", "3", "5", "6", "7", "8", "9", "A", "B", "C", "D", "E", "F", "H", "I"];
export const billMuad = (cat: number | null) => (cat != null && MUAD[cat]) || "G";
/** AIPN BillGrCS 01–17 (ยาแยกใน รพ. 03 / กลับบ้าน 04 แบบ CHA) ; 18/19 และไม่มีหมวด = 88 อื่นๆ */
export function billGrCs(cat: number | null, home: boolean) {
  if (isDrug(cat)) return home ? "04" : "03";
  return cat != null && cat >= 1 && cat <= 17 ? String(cat).padStart(2, "0") : "88";
}
/** PayPlan/UPayPlan ของประกันสังคม: 80 = SSS, 86 = SSI (ทุพพลภาพ) */
export const payPlan = (inscl: string | null) => (inscl === "SSI" ? "86" : "80");

/** รายการที่ผู้ป่วยจ่ายเอง (paidst 01/03) ไม่เบิก */
export const isPaid = (it: ChiItem) => it.paidst === "01" || it.paidst === "03";
const cents = (n: number) => Math.round(n * 100);
const baht = (c: number) => c / 100;
/** Amount = ผลรวมยอดรายการ (ไฟล์ต้องตรงกันเอง) ; Paid = ผู้ป่วยจ่าย ; ClaimAmt = Amount − Paid */
export function totals(items: ChiItem[]) {
  const amount = items.reduce((s, i) => s + cents(i.amount), 0);
  const paid = items.reduce((s, i) => s + (isPaid(i) ? cents(i.amount) : 0), 0);
  return { amount: baht(amount), paid: baht(paid), claim: baht(amount - paid) };
}

// ---- ค่าในไฟล์ ----

/** ข้อความในไฟล์: ไม่มี | ขึ้นบรรทัด หรือ <">'& (ST ของสเปก) ไม่เกิน 254 ตัว */
export const text = (s: string | null | undefined) =>
  String(s ?? "")
    .replace(/[|<>"'&\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 254);
/** CR1: ทศนิยม 2 ตำแหน่ง ไม่มีจุลภาค ติดลบใช้ - */
export const money = (n: number) => (Math.round(n * 100) / 100 || 0).toFixed(2);
/** จำนวน: ไม่เกิน 2 ตำแหน่ง ไม่เติมศูนย์ */
export const qty = (n: number) => String(Math.round(n * 100) / 100 || 0);
/** DR1: ว|ท|พ|ภ|- ตามด้วยเลขอย่างน้อย 4 หลัก ; ตัดช่องว่าง จุด และ - หลังคำนำหน้า ("ว.12345", "ว-12345" → ว12345) ; ไม่ตรง = null */
export function dr1(s: string | null | undefined) {
  const t = String(s ?? "")
    .replace(/[\s.]/g, "")
    .replace(/^([วทพภ])-/, "$1");
  return /^[วทพภ-]\d{4,}$/.test(t) ? t : null;
}
/** คำนำหน้าไทยแบบอื่นที่ DR1 ไม่มี (แพทย์แผนไทย "พท.ป.9999", "พท.ว.99999", "กนอ.9999") */
const OTHER_LICENSE = /^[\u0E01-\u0E2E][\u0E01-\u0E2E.]*[\s-]*\d{4,}$/;
/** เลขใบประกอบที่เขียนลงไฟล์: DR1 ถ้าแปลงได้ ; คำนำหน้าแบบอื่นส่งค่าเดิมแบบโปรแกรม Claim ที่ส่งจริงปี 2569 ; เลขล้วนหรือว่าง = "" */
export function licenseOut(s: string | null | undefined) {
  const t = String(s ?? "").trim();
  return dr1(t) ?? (OTHER_LICENSE.test(t) ? t : "");
}
/** เลขบัตรประชาชน 13 หลักและ check digit ถูก */
export function validPid(s: string | null | undefined) {
  if (!s || !/^\d{13}$/.test(s)) return false;
  const sum = [...s.slice(0, 12)].reduce((n, d, i) => n + Number(d) * (13 - i), 0);
  return (11 - (sum % 11)) % 10 === Number(s[12]);
}
/** รหัสแผนก สปสช. 2 หลัก 01–12 ; อื่น = 99 (Clinic ของ SSOP / Dept ของ AIPN) */
export function clinic(code: string | null | undefined) {
  const c = String(code ?? "").trim().padStart(2, "0");
  return /^(0[1-9]|1[0-2])$/.test(c) ? c : "99";
}
const pdxOf = (dx: ChiDx[]) => dx.find((d) => d.type === "1");
const ageDays = (dob: string | null, at: string) => (dob ? (Date.parse(at) - Date.parse(dob)) / 86_400_000 : null);
export const isNewborn = (c: Pick<AipnCase, "dob" | "regdate">) => {
  const d = ageDays(c.dob, c.regdate);
  return d != null && d >= 0 && d < 28;
};

// ---- กฎตรวจก่อนส่ง (ตายตัว ไม่ใช้ AI) ----

export type Level = "error" | "warn";
/** source = ค่านี้อ่านมาจากไหนใน HOSxP, fix = เจ้าหน้าที่ต้องทำอะไร (แสดงใน modal ผลตรวจและ Excel) */
export const RULES = {
  pid: {
    level: "error",
    text: "เลขบัตรประชาชนไม่ใช่ 13 หลักหรือเลขตรวจสอบผิด",
    source: "เลขบัตรประชาชนในทะเบียนผู้ป่วย (patient.cid)",
    fix: "ตรวจกับบัตรจริงของผู้ป่วย แล้วแก้ในข้อมูลผู้ป่วยใน HOSxP ให้เป็นเลข 13 หลักที่ถูกต้อง",
  },
  hmain: {
    level: "error",
    text: "ไม่มีรหัสสถานพยาบาลหลัก (HMain 5 หลัก)",
    source: "สถานพยาบาลหลักของสิทธิใน visit (visit_pttype.hospmain ถ้าว่างใช้ vn_stat.hospmain) หรือสิทธิใน admission (ipt_pttype.hospmain)",
    fix: "นำรหัสสถานพยาบาลหลักจากผลตรวจสิทธิประกันสังคมไปใส่ในสิทธิของ visit/admission นี้ใน HOSxP",
  },
  svpid: {
    level: "error",
    text: "ไม่มีเลขใบประกอบวิชาชีพของแพทย์ หรือไม่มีคำนำหน้าวิชาชีพ",
    source: "เลขใบประกอบของแพทย์ที่ตรวจ visit นี้ (ovst.doctor) ถ้าไม่มีใช้แพทย์ผู้วินิจฉัย (vn_stat.dx_doctor) จากทะเบียนแพทย์ (doctor.licenseno)",
    fix: "ใส่เลขใบประกอบในทะเบียนแพทย์ให้ขึ้นต้นด้วย ว/ท/พ/ภ แล้วตามด้วยตัวเลข เช่น ว12345 หรือระบุแพทย์ผู้ตรวจที่ visit นี้",
  },
  pdx: {
    level: "error",
    text: "ไม่มีวินิจฉัยโรคหลัก",
    source: "วินิจฉัยโรคหลัก (ประเภท 1) ของ visit/admission (ovstdiag หรือ iptdiag) ผู้ป่วยนอกนับเฉพาะรหัส ICD-10",
    fix: "บันทึกวินิจฉัยโรคหลักของ visit/admission นี้ใน HOSxP",
  },
  pdx_dr: {
    level: "error",
    text: "โรคหลักไม่มีเลขใบประกอบของแพทย์ผู้วินิจฉัย หรือไม่มีคำนำหน้าวิชาชีพ",
    source: "แพทย์ผู้วินิจฉัยโรคหลัก (iptdiag.doctor) และเลขใบประกอบในทะเบียนแพทย์ (doctor.licenseno)",
    fix: "ระบุแพทย์ผู้วินิจฉัยที่โรคหลัก และใส่เลขใบประกอบของแพทย์คนนั้นในทะเบียนแพทย์ให้ขึ้นต้นด้วย ว/ท/พ/ภ แล้วตามด้วยตัวเลข เช่น ว12345",
  },
  dr_other: {
    level: "warn",
    text: "เลขใบประกอบไม่ตรงรูปแบบ ว/ท/พ/ภ ตามด้วยตัวเลข ส่งตามค่าเดิมแบบโปรแกรม Claim",
    source: "เลขใบประกอบของแพทย์ในทะเบียนแพทย์ (doctor.licenseno) ค่าที่พบคือเลขที่จะถูกส่ง",
    fix: "ส่งได้ แต่ สกส. อาจตีกลับถ้าเลขไม่ถูกต้อง ให้ตรวจเลขใบประกอบของแพทย์คนนี้ในทะเบียนแพทย์",
  },
  items: {
    level: "error",
    text: "ไม่มีรายการค่าใช้จ่าย",
    source: "รายการค่าใช้จ่ายของ visit/admission ที่มีจำนวนหรือยอดไม่เป็น 0 (opitemrece)",
    fix: "ตรวจว่าบันทึกค่าใช้จ่ายของ visit/admission นี้แล้ว ถ้าไม่มีค่าใช้จ่ายที่ต้องเบิก ไม่ต้องส่งรายนี้",
  },
  tmt: {
    level: "error",
    text: "ยาไม่มีรหัสยา สกส./TMT",
    source: "รหัสยา สกส. (drugitems.sks_drug_code) ถ้าว่างใช้รหัส TMT (drugitems.tmt_tp_code) ค่าที่พบคือรหัสยา (icode) ที่ขาด แสดงไม่เกิน 5 รายการ",
    fix: "เพิ่มรหัสยา สกส. หรือรหัส TMT ของยาที่พบในทะเบียนยา แล้วโหลดหน้านี้ใหม่",
  },
  claim: {
    level: "error",
    text: "ยอดเบิกติดลบหรือมากกว่ายอดรวม",
    source: "ผลรวมรายการค่าใช้จ่ายหักรายการที่ผู้ป่วยจ่ายเอง (สถานะจ่าย 01/03) ของ opitemrece",
    fix: "ตรวจสถานะการจ่ายของรายการและส่วนลด ว่ารายการที่ผู้ป่วยจ่ายเองหรือยอดติดลบถูกต้องหรือไม่",
  },
  dchdate: {
    level: "error",
    text: "ไม่มีวันเวลาจำหน่าย",
    source: "วันและเวลาจำหน่ายของ admission (ipt.dchdate, ipt.dchtime)",
    fix: "บันทึกวันและเวลาจำหน่ายของ admission นี้ใน HOSxP ให้ครบทั้งสองค่า",
  },
  dischs: {
    level: "error",
    text: "สถานภาพการจำหน่ายแปลงเป็นรหัส สปสช. ไม่ได้",
    source: "สถานภาพการจำหน่ายของ admission (ipt.dchstts) ที่ต้องมีรหัส สปสช. 1–9 ในทะเบียนสถานภาพการจำหน่าย (dchstts.nhso_dchstts)",
    fix: "เลือกสถานภาพการจำหน่ายที่ admission นี้ ถ้าเลือกแล้วให้ผู้ดูแลทะเบียน HOSxP ตั้งรหัส สปสช. ของสถานภาพนั้น",
  },
  discht: {
    level: "error",
    text: "ประเภทการจำหน่ายแปลงเป็นรหัส สปสช. ไม่ได้",
    source: "ประเภทการจำหน่ายของ admission (ipt.dchtype) ที่ต้องมีรหัส สปสช. 1–9 ในทะเบียนประเภทการจำหน่าย (dchtype.nhso_dchtype)",
    fix: "เลือกประเภทการจำหน่ายที่ admission นี้ ถ้าเลือกแล้วให้ผู้ดูแลทะเบียน HOSxP ตั้งรหัส สปสช. ของประเภทนั้น",
  },
  income: {
    level: "warn",
    text: "ยอดรวมรายการต่างจากยอดค่ารักษาของ HOSxP ตั้งแต่ 1 บาท",
    source: "ยอดค่ารักษาที่ HOSxP สรุปไว้ (vn_stat.income หรือ an_stat.income) เทียบกับผลรวมรายการค่าใช้จ่าย ค่าที่พบคือ ยอดสรุปของ HOSxP / ผลรวมรายการ",
    fix: "มักเกิดจากแก้รายการหลังสรุปยอด ให้บันทึกหรือคำนวณยอด visit/admission นี้ใหม่ใน HOSxP หรือหารายการที่ขาดหรือเกิน",
  },
  admwt: {
    level: "warn",
    text: "ทารกอายุไม่ถึง 28 วันไม่มีน้ำหนักแรกรับ",
    source: "น้ำหนักแรกรับของ admission (ipt.bw) ตรวจเฉพาะทารกที่อายุไม่ถึง 28 วันนับถึงวันรับ (วันเกิดจากทะเบียนผู้ป่วย)",
    fix: "บันทึกน้ำหนักแรกรับของทารกใน admission นี้",
  },
} as const satisfies Record<string, { level: Level; text: string; source: string; fix: string }>;
export type RuleCode = keyof typeof RULES;
export type Issue = { code: RuleCode; detail?: string };
export type CheckLevel = Level | "ok";
export const LEVEL_LABEL: Record<CheckLevel, string> = { error: "ไม่ผ่าน", warn: "มีคำเตือน", ok: "ผ่าน" };
export const levelOf = (issues: Issue[]): CheckLevel =>
  issues.some((i) => RULES[i.code].level === "error") ? "error" : issues.length ? "warn" : "ok";

const codes = (items: ChiItem[]) => [...new Set(items.map((i) => i.icode))].slice(0, 5).join(", ");
function common(c: { cid: string | null; hmain: string | null; items: ChiItem[]; dx: ChiDx[]; income: number }): Issue[] {
  const out: Issue[] = [];
  if (!validPid(c.cid)) out.push({ code: "pid" });
  if (!/^\d{5}$/.test(c.hmain ?? "")) out.push({ code: "hmain" });
  if (!pdxOf(c.dx)) out.push({ code: "pdx" });
  if (!c.items.length) out.push({ code: "items" });
  const noTmt = c.items.filter((i) => isDrug(i.cat) && !i.tmt);
  if (noTmt.length) out.push({ code: "tmt", detail: codes(noTmt) });
  const t = totals(c.items);
  if (t.claim < 0 || t.claim > t.amount) out.push({ code: "claim" });
  if (c.items.length && Math.abs(cents(c.income) - cents(t.amount)) >= 100) out.push({ code: "income", detail: `${money(c.income)} / ${money(t.amount)}` });
  return out;
}

/** DR1 ผ่าน = ไม่มี ; คำนำหน้าแบบอื่น = เตือน (ส่งได้) ; เลขล้วนหรือว่าง = error ของ code */
function drIssue(code: "svpid" | "pdx_dr", license: string | null): Issue[] {
  if (dr1(license)) return [];
  if (licenseOut(license)) return [{ code: "dr_other", detail: licenseOut(license) }];
  return [{ code, ...(license && { detail: license }) }];
}

/** กฎที่แต่ละช่องทางตรวจ (ลำดับแสดงในหน้ากติกา) ; ต้องตรงกับ ssopIssues/aipnIssues (chi.test.mjs ตรวจ) */
const COMMON_RULES = ["pid", "hmain", "pdx", "items", "tmt", "claim", "income"] as const satisfies RuleCode[];
export const KIND_RULES: Record<ChiKind, RuleCode[]> = {
  ssop: [...COMMON_RULES, "svpid", "dr_other"],
  aipn: [...COMMON_RULES, "pdx_dr", "dr_other", "dchdate", "dischs", "discht", "admwt"],
};

export function ssopIssues(c: SsopCase): Issue[] {
  return [...common(c), ...drIssue("svpid", c.license)];
}

const NHSO_DISCH = /^0?[1-9]$/;
export function aipnIssues(c: AipnCase): Issue[] {
  const out = common(c);
  const pdx = pdxOf(c.dx);
  if (pdx) out.push(...drIssue("pdx_dr", pdx.license));
  if (!c.dchdate || !c.dchtime) out.push({ code: "dchdate" });
  if (!NHSO_DISCH.test(c.dischs ?? "")) out.push({ code: "dischs" });
  if (!NHSO_DISCH.test(c.discht ?? "")) out.push({ code: "discht" });
  if (isNewborn(c) && !(Number(c.bw) > 0)) out.push({ code: "admwt" });
  return out;
}

// ---- ตาราง (/fdh/ssop, /fdh/aipn) ----

/** ชุดส่งออกล่าสุดที่ไม่ยกเลิกของช่องทางนี้ (claim_batch) */
export type ChiBatch = { id: string; at: string; session_no: number | null; confirmed: boolean };
export type ChiRow = {
  ref: string;
  hn: string;
  name: string;
  /** SSOP วันรับบริการ, AIPN วันจำหน่าย */
  date: string;
  pdx: string | null;
  amount: number;
  paid: number;
  claim: number;
  level: CheckLevel;
  issues: Issue[];
  batch: ChiBatch | null;
};
export type ChiSummary = Record<CheckLevel, number> & { sent: number };
export type ChiPage = { rows: ChiRow[]; total: number; summary: ChiSummary };
export const SORTABLE = ["date", "ref", "hn", "amount", "claim", "level"] as const;
export type SortKey = (typeof SORTABLE)[number];
/** ค่าตัวกรองหัวคอลัมน์ sent */
export const SENT_LABEL: Record<string, string> = { none: "ยังไม่ส่งออก", pending: "ส่งออกแล้ว รอยืนยัน", confirmed: "ยืนยันแล้ว" };
export const sentOf = (b: ChiBatch | null) => (!b ? "none" : b.confirmed ? "confirmed" : "pending");

export function toRow(kind: ChiKind, c: SsopCase | AipnCase, batch: ChiBatch | null): ChiRow {
  const issues = kind === "ssop" ? ssopIssues(c as SsopCase) : aipnIssues(c as AipnCase);
  const t = totals(c.items);
  const ip = kind === "aipn" ? (c as AipnCase) : null;
  const op = kind === "ssop" ? (c as SsopCase) : null;
  return {
    ref: op ? op.vn : ip!.an,
    hn: c.hn,
    name: op ? op.name : `${ip!.title}${ip!.fname} ${ip!.lname}`,
    date: op ? op.vstdate : (ip!.dchdate ?? ""),
    pdx: pdxOf(c.dx)?.code ?? null,
    ...t,
    level: levelOf(issues),
    issues,
    batch,
  };
}

const LEVEL_ORDER: CheckLevel[] = ["error", "warn", "ok"];
export function sortRows(rows: ChiRow[], key: SortKey, dir: "asc" | "desc") {
  const sign = dir === "desc" ? -1 : 1;
  const v = (r: ChiRow) => (key === "level" ? LEVEL_ORDER.indexOf(r.level) : r[key]);
  return rows.sort((a, b) => {
    const x = v(a);
    const y = v(b);
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "th", { numeric: true });
    return sign * c || a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref);
  });
}
/** ค้นหา: VN/AN หรือ HN ขึ้นต้นด้วยคำค้น หรือชื่อมีคำค้น */
export const matches = (r: ChiRow, q: string) => r.ref.startsWith(q) || r.hn.startsWith(q) || r.name.includes(q);
export function summarize(rows: ChiRow[]): ChiSummary {
  const s: ChiSummary = { error: 0, warn: 0, ok: 0, sent: 0 };
  for (const r of rows) {
    s[r.level]++;
    if (r.batch) s.sent++;
  }
  return s;
}

/** body ของ POST ส่งออก: ช่วงวันที่ของหน้า + VN/AN ที่เลือก (ตัวเลข ไม่ซ้ำ) */
export function parseExport(body: unknown): { ok: true; value: { start: string; end: string; refs: string[] } } | { ok: false; error: string } {
  const b = body as { start?: unknown; end?: unknown; refs?: unknown } | null;
  if (!b || typeof b.start !== "string" || typeof b.end !== "string") return { ok: false, error: "ต้องระบุช่วงวันที่" };
  if (!Array.isArray(b.refs) || !b.refs.length || b.refs.length > MAX_EXPORT) return { ok: false, error: `เลือกได้ 1–${MAX_EXPORT} ราย` };
  if (!b.refs.every((r) => typeof r === "string" && /^\d{1,15}$/.test(r)) || new Set(b.refs).size !== b.refs.length)
    return { ok: false, error: "VN/AN ไม่ถูกต้องหรือซ้ำ" };
  return { ok: true, value: { start: b.start, end: b.end, refs: b.refs as string[] } };
}
