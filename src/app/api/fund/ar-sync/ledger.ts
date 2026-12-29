// ตั้งลูกหนี้ตามผังบัญชีลง ar_ledger แบบ pure (ไม่มี import) จึงรันทดสอบด้วย node ได้ตรง (ledger.test.mjs)
// ยอดเก็บเป็นสตางค์ (จำนวนเต็ม) ระหว่างคำนวณ ไม่ให้ทศนิยม float เพี้ยนตอนเทียบส่วนต่าง

/** วันแรกที่ตั้งลูกหนี้ (1 ต.ค. 2568) */
export const LEDGER_START = "2025-10-01";
/** วันจำหน่ายแรกที่หนี้ผู้ป่วยในต้องรอ finance_lock ; ก่อนหน้านี้ (ปีงบ 2569) ตั้งตามวันจำหน่ายทุกสิทธิ (ผู้ใช้และหน่วยงาน 1 ธ.ค. 2569) */
export const IPD_LOCK_FROM = "2026-10-01";
/** เข้าเงื่อนไขตั้งหนี้ผู้ป่วยใน (ตรงกับ IPD_SQL) ; dchdate = วันจำหน่ายใน HOSxP */
export const ipdDue = (dchdate: string, financeLock: string | null) => financeLock === "Y" || dchdate < IPD_LOCK_FROM;
/** รหัสหน่วยบริการของโรงพยาบาล และจังหวัดที่ตั้ง (แยกบัญชีตามที่ตั้งหน่วยบริการประจำ) */
export const HOSPITAL_HCODE = "11252";
export const HOSPITAL_CHWPART = "65";
/** hospcode.hospital_type_id ของหน่วยบริการสังกัด สธ. (5 รพศ., 7 รพช.) ที่เหลือ เช่น 11 จิตเวช, 12 มหาวิทยาลัย/ค่ายทหาร = นอกสังกัด */
const MOPH_TYPES = new Set(["5", "7"]);
/** ชุดละไม่เกิน 31 วัน (เท่ากับช่วงสูงสุดของ query his) */
export const MAX_BATCH_DAYS = 31;
export const DAILY_OPD_DAYS = 14;
export const DAILY_IPD_DAYS = 120;
/** รายวันอ่านซ้ำ (ตาม VN) visit ที่ REP จ่ายกองทุน CR_SPLIT.rep และรับบริการก่อนช่วง OPD ไม่เกินกี่วัน: REP มาถึง 2–22 วันหลังรับบริการ เลยช่วง 14 วัน */
export const DAILY_REP_DAYS = 45;

export type PatientType = "OP" | "IP";
export type Source = "rcpt_debt" | "ipt";
/** diff ของ source HOSxP = ส่วนต่างตามเพดาน/สัดส่วนของกติกาบัญชี (ค่ารักษาเต็มลงรายได้ ส่วนเกินลูกหนี้ลง diff_under_code) */
export type Kind = "set" | "adjust" | "cancel" | "reverse" | "diff";

/** ที่ตั้งหน่วยบริการประจำเทียบกับหน่วยบริการหลักของกลุ่มสิทธิ ; any = กติกาที่ใช้เมื่อไม่มีกติกาของที่ตั้งนั้น */
export const LOCS = ["any", "main", "province_moph", "province_other", "outside", "unknown"] as const;
export type Loc = (typeof LOCS)[number];
export const LOC_LABEL: Record<Loc, string> = {
  any: "ทุกที่", main: "หน่วยบริการหลัก/ใน CUP", province_moph: "ในจังหวัด สังกัด สธ.", province_other: "ในจังหวัด นอกสังกัด สธ.",
  outside: "ต่างจังหวัด", unknown: "ไม่พบหน่วยบริการประจำ",
};
/** กลุ่มสิทธิ (ar_right) main_hcode = หน่วยบริการหลัก (null = ไม่แยกตามที่ตั้ง) books_ar = false คือไม่ตั้งลูกหนี้ */
export type Right = { code: string; name: string; main_hcode: string | null; books_ar: boolean };
/** บัญชีของกลุ่มสิทธิ × OP/IP × ที่ตั้ง (ar_account_rule) cap = เพดานลูกหนี้ (บาท), debt_pct = ลูกหนี้เป็น % ของค่ารักษา */
export type AccountRule = {
  right_code: string; patient_type: PatientType; loc: Loc; account_code: string; cap: string | number | null; debt_pct: string | number | null;
};
export type AccountRules = { rights: Right[]; pttypes: Map<string, string>; rules: AccountRule[]; cup: Set<string> };
export type Resolved = { account_code: string | null; rule: AccountRule | null; books: boolean };

/** ข้อมูลสิทธิของแถวที่ใช้หาบัญชี (เก็บลงทุกแถวของ ledger เพื่อคำนวณบัญชีใหม่ได้) */
export type Coverage = {
  patient_type: PatientType;
  pttype: string | null;
  hipdata_code: string | null;
  hospmain: string | null;
  hospmain_chwpart: string | null;
  /** hospcode.hospital_type_id ของหน่วยบริการประจำ */
  hospmain_type: string | null;
};

/** แถวที่จะ INSERT ลง ar_ledger (amount เป็นบาท string 2 ตำแหน่ง) */
export type Entry = Coverage & {
  source: Source;
  kind: Kind;
  ref: string;
  vn: string | null;
  an: string | null;
  ref_date: string | null;
  entry_date: string;
  account_code: string | null;
  amount: string;
  note: string | null;
};

/**
 * หนี้ใน ledger + ข้อมูลจากแถว set (ทุกแถวถัดไปคัดลอกจากแถวนี้) ยอดเป็นสตางค์ของ source เดียวกัน:
 * balance = ค่ารักษาเต็ม (ไม่นับ diff), diff = ส่วนต่างตามเพดาน/สัดส่วน, settled = มีแถวตัดหนี้จาก source อื่น (STM/fwf/รับเงิน)
 */
export type RefState = Omit<Entry, "kind" | "entry_date" | "amount" | "note"> & {
  balance: number; diff: number; cancelled: boolean; settled: boolean;
  /** มีแถวจาก source อื่น (ตัดหนี้ทุกแบบ หรือปรับปรุงด้วยมือ manual adjust) ดู holdFamily */
  touched?: boolean;
  /** คงเหลือทางบัญชีทุก source รวม diff (สตางค์) */
  total: number;
  /** มีรับชำระจากใบเสร็จของหน่วยงาน (planAgencyPaid: source arrears ที่ ref เป็นเลขที่ลูกหนี้) รวมที่ใบเสร็จถูกยกเลิกแล้ว */
  agency_paid?: boolean;
};

/** ผลจาก query A (rcpt_debt) */
export type HisDebt = {
  debt_id: string | number;
  vn: string;
  debt_date: string;
  /** ovst.vstdate (null เมื่อไม่มีแถว ovst ซึ่งพบน้อย ใช้ debt_date แทน) */
  vstdate: string | null;
  pttype: string | null;
  hipdata_code: string | null;
  amount: string | number | null;
  hospmain: string | null;
  hospmain_chwpart: string | null;
  hospmain_type: string | number | null;
  /** ovst.an: visit ที่ admit แล้ว ไม่ตั้งหนี้ OPD (ADMIT_NOTE) */
  an?: string | null;
  /** จาก ledgerSlips: HOSxP ไม่คืนใบนี้แล้ว ยอดรวมของหนี้ต้องไม่เปลี่ยน */
  gone?: true;
};
/** ผลจาก query B (rcpt_debt_cancel) */
export type HisCancel = { debt_id: string | number; cancel_datetime: string };
/** ผลจาก query C (ipt ที่เข้าเงื่อนไขตั้งหนี้ ipdDue) pttype = an_stat.pttype */
export type HisIpd = {
  an: string; dchdate: string; pttype: string | null; hipdata_code: string | null; uc_money: string | number | null;
  hospmain: string | null; hospmain_chwpart: string | null; hospmain_type: string | number | null;
};

/**
 * UC OP ใน CUP (.201) แบบโปรแกรม Claim: ยอด CR ของ visit (กองทุนย่อยที่ account_op = .216: HC_DRUG/INST จาก HOSxP + rep จาก REP) แยกเป็นหนี้ ref "<debt_id>:CR" บัญชี .216
 * source/vn/ref_date เดียวกับหนี้หลัก แล้วลด .201 เท่ากัน ยอดรวมต่อ visit จึงเท่ายอด HOSxP ; CR ตัดด้วย STM ส่วน .201 ตัดด้วยเหมาจ่าย
 * rep = กติกาที่ยอดมาจาก REP ล่าสุด ไม่ใช่รายการใน HOSxP (repOnlyCents): AE/AE_DRUG แยกตอนตั้งหนี้ไม่ได้ จึงย้ายหลังนำเข้า REP (การเงิน 4 ธ.ค. 2569 ข้อ 4 แบบ ก.)
 */
export const CR_SPLIT = {
  from: "1102050101.201", to: "1102050101.216", rep: ["AE", "AE_DRUG"], parts: [{ suffix: ":CR", note: "แยก HC_DRUG/INST/AE ไปบัญชี CR" }],
};
/**
 * UC IP (.202): หนึ่งกองทุนย่อย (code ของ ar_fund_rule) = หนึ่งหนี้ ref "<an><suffix>" บัญชี .217 ; ยอดเกินหนี้ = ให้ตามลำดับใน parts
 * - ค่าพาหนะส่งต่อ (CARREF = รายการรหัสเบิก S18xx): ผู้ใช้เลือก 27 พ.ย. 2569 ตามที่ สปสช. จ่ายจริง (STM AE)
 * - เลนส์แก้วตาเทียม (LENS = 3002187, 3002188): คำตอบการเงิน 1 ธ.ค. 2569 ; แยก ref จาก CR เพราะเงิน AE ต้องไม่ตัดเลนส์ และเลนส์ที่ REP ไม่จ่ายค้างไว้รออุทธรณ์
 * INST มี account_ip .217 แต่ไม่แยก (อุปกรณ์อื่นและรถพยาบาลระดับสูงคงอยู่ .202) ; icode ห้ามซ้ำข้ามกติกา ; กติกาที่ยังไม่มีในฐาน = ไม่มียอดส่วนนั้น
 */
export const IP_CR_SPLIT = {
  from: "1102050101.202", to: "1102050101.217",
  parts: [
    { suffix: ":CR", code: "CARREF", note: "แยกค่าพาหนะส่งต่อไปบัญชี CR" },
    { suffix: ":LENS", code: "LENS", note: "แยกค่าเลนส์ไปบัญชี CR" },
  ],
};
export const crRef = (ref: string) => `${ref}:CR`;
export const lensRef = (an: string) => `${an}:LENS`;
/** หนี้ย่อยที่แยกจากหนี้หลัก (เลขที่ลูกหนี้ OP และ AN เป็นตัวเลขล้วน) */
export const isSubRef = (ref: string) => ref.includes(":");
const splitOf = (pt: PatientType) => (pt === "OP" ? CR_SPLIT : IP_CR_SPLIT);
/** ref ของหนี้ย่อยทุกตัวของหนี้หลัก ตามลำดับใน parts */
export const subRefs = (pt: PatientType, ref: string) => splitOf(pt).parts.map((p) => ref + p.suffix);
const sumOf = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * แบ่งยอด CR (สตางค์ต่อ vn) ให้หนี้ของ vn เรียงตาม debt_id ไม่เกินยอดของแต่ละหนี้ (cap) -> สตางค์ต่อ ref ; หนี้ที่ไม่ได้ = ไม่มีใน map
 * planOpd และ planRecompute ใช้ลำดับเดียวกัน หนี้หลายใบของ vn เดียวจึงไม่สลับยอดกันไปมา
 * touched (allowedSplit ไม่ลด CR เดิม): keep = CR เดิม กันเต็มยอดก่อนแบ่ง หนี้อื่นของ vn จึงไม่ได้ยอดเดียวกันซ้ำ (cap 0 = กันอย่างเดียว)
 *   ไม่มี CR เดิม (last) = ได้เฉพาะที่หนี้อื่นรับไม่หมด ไว้บอกว่ามีส่วนที่แยกไม่ได้ ; ยอดที่คืนต่อหนี้ไม่เกิน cap เสมอ
 */
export function allocateCr(debts: { ref: string; vn: string | null; cap: number; keep?: number; last?: boolean }[], cr: Map<string, number>): Map<string, number> {
  const left = new Map(cr);
  const out = new Map<string, number>();
  const sorted = [...debts].sort((a, b) => Number(a.ref) - Number(b.ref) || a.ref.localeCompare(b.ref));
  for (const { ref, vn, cap, keep } of sorted) {
    if (!keep) continue;
    const n = left.get(vn ?? "") ?? 0;
    out.set(ref, Math.max(Math.min(n, keep, cap), 0));
    left.set(vn ?? "", n - keep);
  }
  for (const d of [...sorted.filter((x) => !x.last), ...sorted.filter((x) => x.last)]) {
    const vn = d.vn ?? "";
    const had = out.get(d.ref) ?? 0;
    const n = Math.min(left.get(vn) ?? 0, d.cap - had);
    if (n <= 0) continue;
    left.set(vn, (left.get(vn) ?? 0) - n);
    out.set(d.ref, had + n);
  }
  return out;
}

export const toCents = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100);
export const fromCents = (c: number) => (c / 100).toFixed(2);
const blank = (v: string | number | null | undefined) => (v == null || String(v).trim() === "" ? null : String(v).trim());
const day = (v: string) => String(v).slice(0, 10);
/** ref อยู่คนละ VN กับ vn (ว่างหรือต่างแค่ช่องว่าง = ไม่ใช่) */
export const otherVn = (s: { vn: string | null } | undefined, vn: string) => !!blank(s?.vn) && blank(s?.vn) !== blank(vn);

/** ที่ตั้งหน่วยบริการประจำ: ตรง main_hcode (หรืออยู่ใน CUP เมื่อหน่วยหลักคือโรงพยาบาล) = main ; ไม่มี hospmain/ไม่พบใน hospcode = unknown */
export function locationOf(c: Coverage, main: string | null, cup: Set<string>): Loc {
  if (!main) return "any";
  if (!c.hospmain) return "unknown";
  if (c.hospmain === main || (main === HOSPITAL_HCODE && cup.has(c.hospmain))) return "main";
  if (!c.hospmain_chwpart) return "unknown";
  if (c.hospmain_chwpart !== HOSPITAL_CHWPART) return "outside";
  return MOPH_TYPES.has(String(c.hospmain_type)) ? "province_moph" : "province_other";
}

/** บัญชีของหนี้: pttype -> กลุ่มสิทธิ -> กติกาของ (OP/IP, ที่ตั้ง) แล้ว (OP/IP, any) ; ไม่มีกลุ่มสิทธิหรือกติกา = null (ไม่ระบุบัญชี ห้ามเดา) */
export function resolve(c: Coverage, r: AccountRules): Resolved {
  const code = c.pttype ? r.pttypes.get(c.pttype) : undefined;
  const right = code ? r.rights.find((x) => x.code === code) : undefined;
  if (!right) return { account_code: null, rule: null, books: true };
  if (!right.books_ar) return { account_code: null, rule: null, books: false };
  const loc = locationOf(c, right.main_hcode, r.cup);
  const of = (l: Loc) => r.rules.find((x) => x.right_code === right.code && x.patient_type === c.patient_type && x.loc === l);
  const rule = of(loc) ?? of("any") ?? null;
  return { account_code: rule?.account_code ?? null, rule, books: true };
}

/** ส่วนต่าง (สตางค์ ≤ 0) ที่ทำให้ลูกหนี้เหลือตามเพดานหรือสัดส่วนของกติกา จากค่ารักษาเต็ม full */
export function capDiff(full: number, rule: AccountRule | null): number {
  if (rule?.cap != null) return Math.min(full, toCents(rule.cap)) - full;
  if (rule?.debt_pct != null) return Math.round((full * Number(rule.debt_pct)) / 100) - full;
  return 0;
}
const capNote = (rule: AccountRule | null) =>
  rule?.cap != null ? `ลูกหนี้ไม่เกิน ${Number(rule.cap)} บาท`
  : rule?.debt_pct != null ? `ลูกหนี้ ${Number(rule.debt_pct)}% ของค่ารักษา`
  : "ยกเลิกส่วนต่างตามเพดาน/สัดส่วน";
const NO_AR = "สิทธินี้ไม่ตั้งลูกหนี้";
/**
 * visit ที่ admit แล้ว (ovst.an) ไม่ตั้งหนี้ OPD ทุกบัญชี รวมรายที่ยังค้างรายการฝั่ง OPD เพราะโปรแกรม Claim/GL ตั้งหนี้ที่ผู้ป่วยในตอนจำหน่าย
 * หนี้ที่ตั้งไปแล้วกลับรายการลงวันตั้งหนี้ ยกเว้นที่มีแถวจาก source อื่น (touched: ตัดแล้ว/ปรับปรุงด้วยมือ) ไม่แตะ
 */
export const ADMIT_NOTE = "admit แล้ว ตั้งหนี้ที่ผู้ป่วยใน";

/** เหตุที่พักการเปลี่ยนแปลงของหนี้ (บอกเฉพาะสิ่งที่พบ ไม่เดาว่า HOSxP เปลี่ยนเพราะอะไร) */
export const HOLD_LABEL = {
  not_due: "ไม่เข้าเงื่อนไขตั้งหนี้แล้ว",
  zero: "ยอดใน HOSxP เป็น 0 หรือติดลบ",
  no_ar: "สิทธินี้ไม่ตั้งลูกหนี้แล้ว",
  negative: "ยอดที่ลดจะทำให้คงเหลือติดลบ",
  admit: "visit นี้ admit แล้ว",
  arrears_negative: "ค้างชำระ: ยอดที่ผู้ป่วยต้องจ่ายใน HOSxP ลดลงต่ำกว่าเงินที่รับแล้ว",
  agency_receipt: "ใบเสร็จของหน่วยงานไม่ตรงกับหนี้ หรือถูกยกเลิก",
};
export type HoldReason = keyof typeof HOLD_LABEL;
/** รายที่พัก: ref = หนี้หลัก (เลขที่ลูกหนี้ OP หรือ AN) ; เก็บลง ar_sync_log จึงห้ามเพิ่ม HN ชื่อ เลขบัตร หรือยอดเงิน */
export type Held = { patient_type: PatientType; ref: string; reason: HoldReason };
/** key = familyKey */
export type HeldMap = Map<string, Held>;
/** key ของครอบครัวหนี้ (หนี้หลัก + หนี้ย่อยทุกตัว) */
export const familyKey = (s: { patient_type: PatientType; ref: string }) => `${s.patient_type}:${s.ref.split(":")[0]}`;

/** รายที่พักใน ar_sync_log.counts.held: total นับครบแม้ items ถูกตัดที่ MAX_HELD ; partial = รอบล้มกลางทาง มีเฉพาะรายของชุดที่บันทึกแล้ว */
export type HeldLog = { total: number; items: Held[]; partial?: true };
export const MAX_HELD = 200;
export const heldLog = (held: HeldMap, failed = false): HeldLog | undefined =>
  held.size ? { total: held.size, items: [...held.values()].slice(0, MAX_HELD), ...(failed && { partial: true }) } : undefined;

/** หนี้ที่ตัดแล้ว: ปุ่มดึงใหม่รายรายตอบ 409 */
export const SETTLED_SYNC = `หนี้ที่ตัดแล้วใช้ "ดึงใหม่" ไม่ได้ ให้กด "ดึงยอดล่าสุด" (ใบลูกหนี้ผู้ป่วยนอกที่ออกใน ${DAILY_OPD_DAYS} วัน หรือผู้ป่วยในที่จำหน่ายใน ${DAILY_IPD_DAYS} วัน) ถ้าเก่ากว่านั้น ให้ผู้ดูแลระบบดึงยอดย้อนหลังของเดือนนั้น (เดือนที่ยังไม่ปิดงวด)`;
/** ก่อนขอปรับปรุง: ใบที่ค้างหลัง admit หรือเหลือค่าบริการ 50 บาท ปรับเป็น 0 ได้ (การเงิน 3 ธ.ค. 2569 ข้อ 1) ; ปรับแล้ว HOSxP ยกเลิกใบทีหลัง planCancels จะลดหนี้ซ้ำ */
export const ADJUST_ADVICE = "ใบลูกหนี้ผู้ป่วยนอกที่ค้างหลัง admit หรือใบที่เหลือแค่ค่าบริการผู้ป่วยนอก 50 บาทหลังออกใบใหม่แทน ขอปรับลดให้คงเหลือ 0 ได้ (การเงินตอบ 3 ธ.ค. 2569) ตรวจใน HOSxP ก่อนว่าใบนั้นยังไม่ถูกยกเลิก ถ้ายกเลิกแล้วไม่ต้องขอ เพราะดึงยอดแล้วระบบลดให้เอง ขอซ้ำหนี้จะลดสองครั้ง กรณีอื่นที่ไม่ควรมีหนี้จริง ให้ขอปรับปรุงเฉพาะยอดที่ยังคงเหลือ และถามการเงินเรื่องเงินที่รับแล้ว";
const FIX_HIS = "ตรวจข้อมูลใน HOSxP ก่อน ถ้าผิดให้แก้แล้วดึงยอดอีกครั้ง";
/** วิธีแก้รายที่พัก ทีละข้อ */
/** ค้างชำระที่พัก (arrears_negative) ไม่ใช่หนี้ที่ตัดหรือปรับด้วยมือ */
export const ARREARS_HELD_ADVICE = "ค้างชำระของผู้ป่วยที่พักไว้: ยอดที่ผู้ป่วยต้องจ่ายใน HOSxP ลดลงต่ำกว่าเงินที่รับแล้ว ให้การเงินตรวจใบเสร็จและการคืนเงิน";
/** เรียกเก็บหน่วยงาน (AGENCY_RIGHT) ที่พัก: ใบลูกหนี้ถูกยกเลิกแล้วแต่ลงรับชำระหรือลดหนี้เองไม่ได้ */
export const AGENCY_HELD_ADVICE = "เรียกเก็บหน่วยงานที่พักไว้: ใบลูกหนี้ใน HOSxP ถูกยกเลิกแล้ว แต่ใบเสร็จยอดไม่เท่าหนี้ ใบเดียวตรงกับหลายหนี้ หรือใบเสร็จถูกยกเลิกภายหลัง หนี้ยังคงเดิมในสมุด ให้การเงินเทียบใบเสร็จกับใบลูกหนี้ก่อนแก้";
export const HELD_ADVICE = [`${FIX_HIS} หนี้ที่ปรับด้วยมือแต่ยังไม่ตัดใช้ "ดึงใหม่" ได้`, SETTLED_SYNC, ADJUST_ADVICE, ARREARS_HELD_ADVICE, AGENCY_HELD_ADVICE];
/** ป้ายของรายที่พัก: ค้างชำระแสดง VN/AN จริง */
export const heldRefLabel = (h: { patient_type: PatientType; ref: string }) =>
  isArrearsRef(h.ref) ? `${h.patient_type === "IP" ? "AN" : "VN"} ${h.ref.slice(3)} (ค้างชำระ)` : `${h.patient_type === "IP" ? "AN" : "OP"} ${h.ref}`;
/** ตัวนับค้างชำระของรอบดึงยอด (ต่อท้ายสรุปผล) ; ไม่มีค่า = "" */
export function arrearsSummary(c: Record<string, number>, n: (v: number) => string): string {
  const parts = ([["set", "ตั้ง"], ["adjust", "ปรับ"], ["receipt", "รับชำระ"], ["receipt_void", "กลับรายการ"], ["missing", "HOSxP ไม่ส่งมา (คงยอดเดิม)"]] as const).filter(([k]) => c[`arrears_${k}`]);
  return parts.length ? ` · ค้างชำระ ${parts.map(([k, t]) => `${t} ${n(c[`arrears_${k}`])}`).join(" ")}` : "";
}
/** แถวจาก HOSxP ที่ checkCase ใช้เทียบ: amount = ยอดเป็นสตางค์, admit = visit admit แล้ว (OP) */
export type CaseRow = { ref: string; amount: number; admit: boolean; coverage: Coverage };
/**
 * ผลตรวจรายราย: matched = ใบ/AN ที่ยอดที่ลงจาก HOSxP เท่า HOSxP, by_rule = ที่กติกาไม่ให้มีหนี้และสมุดเป็น 0 จริง
 * manual = มีรายการปรับด้วยมือ (แม้รวมเป็น 0), no_account = มีหนี้ที่ยังไม่มีบัญชี (แม้ยอดเป็น 0 เพราะแถวเหล่านั้นกันการปิดงวด)
 */
export type CaseCheck = { matched: number; by_rule: number; manual: boolean; no_account: boolean; changed: boolean };
/**
 * ตรวจสมุดหลังลงครบ (ไม่ใช่จากแผน) ใต้ lock เดียวกัน ไม่ลงรายการเพิ่ม ; states = ทุก ref ของหนี้ของ VN/AN นี้ และของใบ/ใบยกเลิกที่ HOSxP ส่งมา
 * ใบที่ HOSxP ส่ง: ยอดของ source HOSxP รวมทุก ref (ไม่นับ diff) ต้องเท่า HOSxP ; admit หรือสิทธิที่ไม่ตั้งลูกหนี้ = ต้องเป็น 0 และ total ของทุก ref เป็น 0
 * ไม่เทียบเฉพาะที่มีคำเตือนของตัวเองแล้ว (ย้าย VN, พัก, ยกเลิกแล้วยังมียอด, ข้ามทั้ง VN เพราะสมุดเปลี่ยน) ; เพิ่มตัวนับลง counts
 */
export function checkCase(
  c: { patient_type: PatientType; id: string; rows: CaseRow[]; cancelled: Set<string>; known: Set<string>; held: HeldMap; changed: boolean },
  states: RefState[], rules: AccountRules, counts: Record<string, number>,
): CaseCheck {
  const op = c.patient_type === "OP";
  const families = new Map<string, RefState[]>();
  for (const s of states) families.set(s.ref.split(":")[0], [...(families.get(s.ref.split(":")[0]) ?? []), s]);
  const of = (ref: string) => families.get(ref) ?? [];
  const found = new Set(c.rows.map((r) => r.ref));
  // หน่วยงานจ่ายครบแล้ว (agency_paid คงเหลือ 0) HOSxP ยกเลิกใบ จึงไม่มียอดให้เทียบ
  const open = [...families.keys()].filter((ref) => of(ref).some((s) => (s.balance && !s.agency_paid) || s.total));
  const moved = new Set([...open, ...found].filter((ref) => of(ref).some((s) => otherVn(s, c.id))));
  const missing = open.filter((ref) => !found.has(ref) && !c.cancelled.has(ref) && !moved.has(ref));
  const left = new Set(open.filter((ref) => c.cancelled.has(ref) && !moved.has(ref)));
  const late = op && missing.some((ref) => !c.known.has(ref)); // ตั้งหลังเราอ่านสมุด HOSxP ที่อ่านมาอาจเก่ากว่า
  const isHeld = (ref: string) => c.held.has(familyKey({ patient_type: c.patient_type, ref }));
  const out: CaseCheck = {
    matched: 0, by_rule: 0, changed: c.changed || late,
    manual: states.some((s) => s.touched && !otherVn(s, c.id)), no_account: states.some((s) => s.account_code === null && !otherVn(s, c.id)),
  };
  let differs = 0;
  for (const ref of c.changed ? [] : found) {
    if (moved.has(ref) || left.has(ref) || isHeld(ref)) continue;
    const { amount, admit, coverage } = c.rows.find((r) => r.ref === ref)!;
    const family = of(ref);
    const none = admit || !resolve(family.find((s) => s.ref === ref) ?? coverage, rules).books;
    if (sumOf(family.map((s) => s.balance)) !== (none ? 0 : amount) || (none && family.some((s) => s.total))) differs++;
    else out[none ? "by_rule" : "matched"]++;
  }
  // IP ที่พักบอกเหตุแล้ว ไม่นับซ้ำ
  const gone = out.changed ? [] : missing.filter((ref) => op || !isHeld(ref));
  const add = (key: string, n: number) => { if (n) counts[`${op ? "opd" : "ipd"}_${key}`] = n; };
  add("differs", differs);
  add("moved", moved.size);
  add("missing", gone.length);
  add("missing_zero", gone.filter((ref) => of(ref).every((s) => !s.total)).length); // นับรวมใน missing แล้ว
  if (!counts.opd_cancel_touched) add("cancel_left", left.size);
  return out;
}

/** ใบที่มีหนี้ (หลักหรือหนี้ย่อย) ในสมุดอยู่คนละ VN กับ HOSxP ; n = จำนวนที่จัดรูปแบบแล้ว ใช้ทั้งรายราย หน้าสมุด และผลดึงย้อนหลัง */
export const movedText = (n: string) =>
  `ใบลูกหนี้ ${n} ใบมีหนี้ในสมุดอยู่คนละ VN กับ HOSxP ระบบไม่ย้าย VN ให้ ห้ามตัดหนี้หรือขอปรับปรุงลูกหนี้ของทั้งสอง VN จนกว่าการเงินและทีมพัฒนาจะตรวจ`;
/** ใบ OPD ที่ HOSxP ไม่ส่งแล้ว (หน้าสมุดและผลดึงย้อนหลัง): B1 ทำให้การแยกของใบอื่นใน VN อาจผิด จึงห้ามตัดทุกใบของ VN */
export const MISSING_RULE = "ห้ามตัดหนี้ทุกใบของ VN นั้นและห้ามขอปรับปรุงจนกว่าการเงินจะตรวจ";
const IP_MISSING_RULE = "ห้ามตัดหนี้และห้ามขอปรับปรุงลูกหนี้ของ AN นี้จนกว่าการเงินจะตรวจวันจำหน่าย การล็อก และทุกรายการของ AN ในสมุด เงินที่รับแล้วยังลงไว้ตามเดิม";

/** รายที่พักของรอบนี้เข้าทะเบียนรายที่พัก (/fund/ar-cases) ไม่สำเร็จ (counts.case_register_failed) ; รอบดึงยอดยังสำเร็จตามเดิม */
export const CASE_REGISTER_FAILED = "รายที่พักของรอบนี้เข้าทะเบียนรายที่พักไม่สำเร็จ แจ้งผู้ดูแลระบบให้ตรวจ ระหว่างนั้นตามรายที่พักจากรายชื่อในหน้าลูกหนี้ตามผังบัญชี";

/** ข้อความผลดึงใหม่รายราย: บอกได้แค่ว่ายอดที่ลงจาก HOSxP ตรง ไม่ใช่ทั้งสมุด และบอกเฉพาะเมื่อ checkCase เทียบแล้วและไม่มีคำเตือนใดเลย */
/** ค้างชำระของ VN/AN หลังดึงใหม่ (บาท) entries = แถวที่ลงรอบนี้, booked = ยอดตั้ง (set + adjust), balance = คงเหลือหลังรับชำระ */
export type ArrearsCase = { entries: number; booked: number; balance: number };
/**
 * debts/booked/balance = หนี้สิทธิของ source HOSxP (CASE_SQL) ; arrears = ค้างชำระ (null = ไม่มี) แสดงแยก ไม่อ้างว่าตรงกับ HOSxP
 * VN/AN ที่มีแต่ค้างชำระ ไม่แสดงผลเทียบหนี้สิทธิ ("ไม่ต้องลงรายการตามกติกา", "ลงสมุดแล้ว 0.00") ; money (ปุ่มดึงใหม่) = ต่อท้ายยอดที่ลงสมุดของหนี้สิทธิด้วย
 */
export function caseOutcome(
  r: CaseCheck & { entries: number; held: HoldReason[]; counts: Record<string, number>; debts?: number; booked?: number; balance?: number; arrears?: ArrearsCase | null },
  money?: (baht: number) => string,
): { warn: boolean; text: string } {
  const fmt = money ?? ((n: number) => n.toFixed(2));
  const pa = r.arrears ?? null;
  const held = r.held.filter((h) => h !== "arrears_negative" && h !== "agency_receipt");
  const entries = r.entries - (pa?.entries ?? 0);
  const gone = (key: "opd" | "ipd") => {
    const zero = r.counts[`${key}_missing_zero`] ?? 0;
    return { zero, rest: (r.counts[`${key}_missing`] ?? 0) - zero };
  };
  const opd = gone("opd"), ipd = gone("ipd");
  const notes = [
    ...(r.counts.opd_cancel_touched ? ["ใบลูกหนี้ที่ยกเลิกใน HOSxP ลดหนี้ที่ปรับด้วยมือแล้ว ตรวจว่าคงเหลือติดลบหรือไม่ก่อนตัดหนี้"] : []),
    ...(r.counts.opd_split_kept || r.counts.ipd_split_kept ? ["การแยกหนี้ย่อยไม่ตรงกับ HOSxP แต่คงไว้ เพราะหนี้ตัดหรือปรับด้วยมือแล้ว ตรวจหนี้หลักและหนี้ย่อยก่อนตัดหนี้"] : []),
    ...(held.length ? [`พักรายการไว้ (${held.map((h) => HOLD_LABEL[h]).join(", ")}) เพราะหนี้ตัดหรือปรับด้วยมือแล้ว ${FIX_HIS} ${ADJUST_ADVICE}`] : []),
    ...(r.held.includes("agency_receipt") ? [`พักรายการไว้ (${HOLD_LABEL.agency_receipt}) ${AGENCY_HELD_ADVICE}`] : []),
    ...(r.held.includes("arrears_negative") ? [`พักการปรับไว้ (${HOLD_LABEL.arrears_negative}) ให้การเงินตรวจใบเสร็จและการคืนเงิน`] : []),
    ...(r.counts.opd_differs ? [`ยอดในสมุดของใบลูกหนี้ ${r.counts.opd_differs} ใบไม่เป็นไปตาม HOSxP และกติกา ระบบไม่ได้แก้ให้ ห้ามตัดหนี้หรือขอปรับปรุงลูกหนี้จนกว่าการเงินจะตรวจใบใน HOSxP และทุกรายการของใบนั้นในสมุด`] : []),
    ...(r.counts.ipd_differs ? ["ยอดในสมุดของ AN นี้ไม่เป็นไปตาม HOSxP และกติกา ระบบไม่ได้แก้ให้ ห้ามตัดหนี้หรือขอปรับปรุงลูกหนี้จนกว่าการเงินจะตรวจ AN ใน HOSxP และทุกรายการของ AN ในสมุด"] : []),
    ...(r.counts.opd_moved ? [movedText(String(r.counts.opd_moved))] : []),
    ...(opd.rest ? [`สมุดมีใบลูกหนี้ที่ HOSxP ไม่ส่งมาแล้ว ${opd.rest} ใบ ยอดรวมของใบนั้นคงเดิม ห้ามตัดหนี้ทุกใบของ VN นี้และห้ามขอปรับปรุงลูกหนี้จนกว่าการเงินจะตรวจใบใน HOSxP และตรวจว่าย้ายไป VN อื่นหรือไม่`] : []),
    ...(opd.zero ? [`สมุดมีใบลูกหนี้ที่ HOSxP ไม่ส่งมาแล้ว ${opd.zero} ใบ คงเหลือเป็น 0 แล้ว แต่ใบนี้ยังไม่ผ่านการกระทบยอด ห้ามตัดหนี้ทุกใบของ VN นี้จนกว่าการเงินจะตรวจใบนี้และใบอื่นของ VN เดียวกัน`] : []),
    ...(r.counts.opd_cancel_left ? [`สมุดยังมียอดของใบลูกหนี้ที่ยกเลิกใน HOSxP แล้ว ${r.counts.opd_cancel_left} ใบ ห้ามตัดหนี้หรือขอปรับปรุงลูกหนี้จนกว่าการเงินจะตรวจ`] : []),
    ...(ipd.rest ? [`สมุดยังมียอดของ AN นี้ แต่ HOSxP ไม่ส่ง AN นี้มา (ไม่พบหรือไม่เข้าเงื่อนไขตั้งหนี้) ยอดในสมุดคงเดิม ${IP_MISSING_RULE}`] : []),
    ...(ipd.zero ? [`HOSxP ไม่ส่ง AN นี้มา (ไม่พบหรือไม่เข้าเงื่อนไขตั้งหนี้) คงเหลือเป็น 0 แล้ว แต่ AN นี้ยังไม่ผ่านการกระทบยอด ${IP_MISSING_RULE}`] : []),
    ...(r.no_account ? ["หนี้ของรายนี้ยังไม่มีบัญชี จึงยังปิดงวดไม่ได้ แจ้งผู้ดูแลระบบให้ตรวจกติกาที่หน้า บัญชีลูกหนี้ตามสิทธิ"] : []),
    ...(r.counts.case_register_failed ? [CASE_REGISTER_FAILED] : []),
    ...(r.changed ? ["ข้อมูลเปลี่ยนระหว่างอ่าน จึงยังไม่ได้ลงรายการที่เปลี่ยน กดดึงใหม่อีกครั้ง"] : []),
  ];
  const rule = "ไม่ต้องลงรายการตามกติกา";
  const main = !pa || (r.debts ?? 0) > 0 || r.matched + r.by_rule > 0 || entries > 0;
  const done = !main ? []
    : entries ? [`ลงสมุดเพิ่ม ${entries} รายการ`]
    : notes.length ? []
    : !r.matched ? [rule]
    : ["ยอดที่ลงจาก HOSxP ตรงกับ HOSxP แล้ว ไม่มีรายการใหม่", ...(r.by_rule ? [`อีก ${r.by_rule} ใบ${rule}`] : [])];
  const info = r.manual ? ["มีรายการปรับด้วยมือ ซึ่งไม่ได้เทียบกับ HOSxP ให้ตรวจจากยอดคงเหลือ"] : [];
  const booked = main && money && r.booked !== undefined
    ? [`ลงสมุดแล้ว ${fmt(r.booked)} บาท${r.manual || r.balance !== r.booked ? ` · คงเหลือ ${fmt(r.balance ?? 0)} บาท` : ""}`] : [];
  const arrears = pa ? [`ค้างชำระของผู้ป่วย ${pa.entries ? `ลงสมุดเพิ่ม ${pa.entries} รายการ` : "ไม่มีรายการใหม่"} ยอดตั้ง ${fmt(pa.booked)} บาท คงเหลือ ${fmt(pa.balance)} บาท`] : [];
  return { warn: notes.length > 0, text: [...done, ...notes, ...info, ...booked, ...arrears].join(" · ") };
}

/** รายที่พักพร้อมเวลาเริ่มของรอบล่าสุดที่พบ */
export type HeldCase = Held & { found_at: string };
export type MergedHeld = {
  cases: HeldCase[];
  cut: { found_at: string; total: number; shown: number; partial: boolean }[];
  /** รอบรายวันที่สำเร็จล่าสุดและจำนวนที่พัก (0 = รอบนั้นไม่พบ) */
  daily: { found_at: string; total: number } | null;
  /** รอบที่ไม่สำเร็จหรือยังไม่มีผล (รายวันที่ใหม่กว่า daily และ backfill ถ้าเป็นรอบล่าสุด) จึงอาจมีรายที่พักที่ไม่อยู่ใน cases แม้รอบนั้นไม่มีรายชื่อ */
  incomplete: { found_at: string; status: "failed" | "unfinished" }[];
};
/** แถวของ HELD_RUNS_SQL ; รายวันมีแค่รอบที่สำเร็จล่าสุดกับรอบที่ใหม่กว่า (ไม่สำเร็จ/ยังไม่มีผล) ; ผลที่ไม่ได้มาจาก SQL ไม่มี mode/status */
export type HeldRun = { found_at: string; held: unknown; mode?: string; status?: "ok" | "failed" | "unfinished" };
/**
 * รวมรายที่พักของหลายรอบ (เรียงรอบใหม่ไปเก่า) รายเดียวกันเหลือครั้งล่าสุด ; ข้ามค่าที่ผิดรูปแบบ ; cut = รอบที่รายชื่อไม่ครบ (เกิน MAX_HELD หรือรอบไม่สำเร็จ)
 * latest = รอบล่าสุดที่ไม่ใช่รายราย ใช้บอกว่า backfill ล่าสุดไม่สำเร็จ
 */
export function mergeHeld(runs: HeldRun[], latest?: { mode: string; started_at: string; finished_at: string | null; error: string | null } | null): MergedHeld {
  const cases = new Map<string, HeldCase>();
  const cut: MergedHeld["cut"] = [];
  let daily: MergedHeld["daily"] = null;
  const incomplete: MergedHeld["incomplete"] = [];
  if (latest?.mode === "backfill" && (latest.error || !latest.finished_at)) incomplete.push({ found_at: latest.started_at, status: latest.finished_at ? "failed" : "unfinished" });
  for (const { found_at, held, mode, status } of runs) {
    const { total, items, partial } = (held ?? {}) as Partial<HeldLog>;
    if (mode === "daily" && status === "ok") daily ??= { found_at, total: Number.isSafeInteger(total) ? total! : 0 };
    else if (mode === "daily" && (status === "failed" || status === "unfinished")) incomplete.push({ found_at, status });
    if (!Array.isArray(items)) continue;
    const ok = items.slice(0, MAX_HELD).filter((x) =>
      typeof x?.ref === "string" && typeof x.reason === "string" && Object.hasOwn(HOLD_LABEL, x.reason) &&
      ((x.patient_type === "OP" && /^\d{1,12}$/.test(x.ref)) || (x.patient_type === "IP" && /^\d{9,12}$/.test(x.ref))));
    for (const { patient_type, ref, reason } of ok) {
      const key = familyKey({ patient_type, ref });
      if (!cases.has(key)) cases.set(key, { patient_type, ref, reason, found_at });
    }
    const all = Number.isSafeInteger(total) ? Math.max(total!, ok.length) : ok.length;
    if (all > ok.length || partial) cut.push({ found_at, total: all, shown: ok.length, partial: !!partial });
  }
  return { cases: [...cases.values()], cut, daily, incomplete };
}

const isTouched = (family: (RefState | undefined)[]) => family.some((x) => x?.touched || x?.settled);
const isSettled = (family: (RefState | undefined)[]) => family.some((x) => x?.settled);
/** ครอบครัว (familyKey) ที่ตัดแล้วแม้ ref เดียว: recompute ห้ามแก้บัญชี ข้อมูลสิทธิ ส่วนต่าง และหนี้ย่อยของทุก ref (ผู้ใช้เลือก ; วิธีแก้รอการเงินข้อ 21) */
export const settledFamilies = (states: RefState[]) => new Set(states.filter((s) => s.settled).map(familyKey));

/**
 * หนี้ที่ ref ใดของครอบครัวมีแถวจาก source อื่นแล้ว (ตัดหนี้ทุกแบบ หรือปรับด้วยมือ) ห้ามปิดหรือลดจนคงเหลือติดลบ เพราะเงินที่รับและการแยกหนี้ย่อยจะเสีย
 * พักทั้งครอบครัว = ไม่ลงแถวใดของรอบนี้เลย (คืน []) และบันทึกลง held: reason = กำลังจะปิดหนี้ ; null = พักเมื่อแถวที่จะลง (รวม diff) ลดยอดของทั้งครอบครัว
 * หรือของ ref ใด แล้วคงเหลือทุก source หลังลงจะติดลบ (ref ที่ติดลบอยู่แล้วแต่ไม่ถูกลดไม่นับ) ; ไม่มีแถวที่จะลง = ไม่นับว่าพัก
 */
function holdFamily(family: (RefState | undefined)[], entries: Entry[], reason: HoldReason | null, held: HeldMap): Entry[] {
  const refs = family.filter((x) => x !== undefined);
  if (!entries.length || !isTouched(refs)) return entries;
  const net = (es: Entry[]) => sumOf(es.map((e) => toCents(e.amount)));
  const below = (n: number, total: number) => n < 0 && total + n < 0;
  const negative = below(net(entries), sumOf(refs.map((x) => x.total))) || refs.some((x) => below(net(entries.filter((e) => e.ref === x.ref)), x.total));
  const why = reason ?? (negative ? "negative" : null);
  if (!why) return entries;
  const { patient_type, ref } = refs[0];
  held.set(familyKey(refs[0]), { patient_type, ref: ref.split(":")[0], reason: why });
  return [];
}
/**
 * สิทธิรับ CR ของหนี้ OPD ให้ allocateCr (ok = รับได้ตามกติกา, cap = ยอดหนี้) ใช้ทั้ง planOpd และ planRecompute
 * ตัดแล้ว = ดูบัญชีที่บันทึกไว้แทน ok ไม่ขึ้นกับกติกา/สิทธิใหม่หรือการพัก ไม่งั้น sync กับ recompute แบ่ง CR ให้หนี้อื่นของ vn ไม่เท่ากันและปรับสลับไปมา
 */
function crClaim(ref: string, vn: string | null, s: RefState | undefined, cs: RefState | undefined, ok: boolean, cap: number) {
  const touched = isTouched([s, cs]);
  const keep = touched ? Math.max(cs?.balance ?? 0, 0) : 0;
  const can = isSettled([s, cs]) ? !s?.cancelled && s?.account_code === CR_SPLIT.from : ok;
  return can || keep ? [{ ref, vn, cap: can ? cap : 0, keep, last: touched && !keep }] : [];
}
/**
 * ยอดหนี้ย่อยที่ลงได้ (ใช้ทั้ง sync และ recompute): have = ยอดเดิม, split = ยอดตาม HOSxP, change = ยอดรวมทั้งครอบครัวใน HOSxP ที่เปลี่ยน (recompute = 0)
 * ที่เหลือลงหนี้หลัก ยอดรวมจึงเท่า HOSxP เสมอ ; ครอบครัวที่ touched หนี้หลักเปลี่ยนไม่เกิน change:
 * - ตัดแล้ว (ref ใดก็ตาม) = คงเดิมทุกตัว
 * - ปรับด้วยมืออย่างเดียว: ยอดเดิม 0 หรือยังไม่เคยแยก = ไม่แยก ; ตัวที่มียอดเพิ่มได้ไม่เกิน change ; มีตัวใดจะลด หรือเพิ่มรวมเกิน change = คงเดิมทุกตัว
 * shortcut: แบบหลังดูยอดที่เปลี่ยนในรอบนั้น การแยกหลัก/หนี้ย่อยจึงขึ้นกับลำดับรอบได้ เฉพาะ vn ที่มีครอบครัว touched (ตัดหรือปรับด้วยมือ) และมีใบถูกยกเลิก
 *   ทุกลำดับยังต้อง: ยอดต่อใบและ vn (ทุก source) เท่ากัน, นิ่ง (รายวัน/recompute/รายรายไม่ลงเพิ่ม), CR ไม่เกิน HOSxP เว้นแต่ CR ที่คงไว้ของครอบครัว touched
 *   และ CR ที่ขาดจากส่วนที่แยกได้ถูกพักหรือนับ (split_kept/settled_skipped) ; เทสต์สุ่มตรวจด้วย settled + orderReason
 *   เช่น B6 400/200 (แยกครบ ไม่นับ) กับ 500/100 (ขาด ถูกนับ) ; แก้เมื่อการเงินกำหนดว่าย้ายยอดของหนี้ที่ปรับด้วยมือได้หรือไม่
 */
function allowedSplit(family: (RefState | undefined)[], have: number[], split: number[], change: number): number[] {
  if (!isTouched(family)) return split;
  const next = split.map((n, i) => (have[i] ? n : 0));
  const stay = isSettled(family) || next.some((n, i) => n < have[i]) || sumOf(next) - sumOf(have) > Math.max(change, 0);
  return stay ? have : next;
}

type RefInfo = Omit<RefState, "balance" | "diff" | "cancelled" | "settled" | "total">;
const follow = (s: RefInfo, kind: Kind, entry_date: string, cents: number, note: string | null): Entry => ({
  source: s.source, ref: s.ref, vn: s.vn, an: s.an, ref_date: s.ref_date, patient_type: s.patient_type, pttype: s.pttype,
  hipdata_code: s.hipdata_code, hospmain: s.hospmain, hospmain_chwpart: s.hospmain_chwpart, hospmain_type: s.hospmain_type,
  account_code: s.account_code, kind, entry_date, amount: fromCents(cents), note,
});
const changed = (from: number, to: number) => `ยอดใน HOSxP เปลี่ยน ${fromCents(from)} → ${fromCents(to)}`;
/** แยกหนี้ย่อยครั้งแรก: ลดหนี้หลัก และแถว set ของหนี้ย่อยที่คัดลอกข้อมูลจากหนี้หลัก (วันเดียวกัน) */
const subSet = (s: RefInfo, i: number, date: string, cents: number): Entry => {
  const { to, parts } = splitOf(s.patient_type);
  return follow({ ...s, ref: s.ref + parts[i].suffix, account_code: to }, "set", date, cents, parts[i].note);
};
/** วันตั้งหนี้ OPD = วันรับบริการ ไม่ก่อน LEDGER_START */
const setDateOf = (svc: string) => (svc < LEDGER_START ? LEDGER_START : svc);

/** ตั้งหนี้ใหม่ + ส่วนต่างตามเพดาน/สัดส่วนวันเดียวกัน ; สิทธิที่ไม่ตั้งลูกหนี้ = ไม่มีแถว */
function setEntries(e: Omit<RefInfo, "account_code"> & { entry_date: string }, cents: number, rules: AccountRules): Entry[] {
  const res = resolve(e, rules);
  if (!res.books) return [];
  const s = { ...e, account_code: res.account_code };
  const d = capDiff(cents, res.rule);
  const set = follow(s, "set", e.entry_date, cents, null);
  return d ? [set, follow(s, "diff", e.entry_date, d, capNote(res.rule))] : [set];
}

/** หนี้ที่ตั้งแล้ว ยอด HOSxP = target: ปรับปรุงค่ารักษาเต็มให้เท่า target แล้วปรับ diff ตามกติกา ; หนี้ที่ตัดแล้ว (settled) ไม่แตะ diff */
function followEntries(s: RefState, target: number, rules: AccountRules, today: string, note: string): Entry[] {
  const res = resolve(s, rules);
  const full = res.books ? target : 0;
  const out: Entry[] = [];
  if (full !== s.balance) out.push(follow(s, "adjust", today, full - s.balance, res.books ? note : NO_AR));
  const want = s.settled ? s.diff : capDiff(full, res.rule);
  if (want !== s.diff) out.push(follow(s, "diff", today, want - s.diff, capNote(want ? res.rule : null)));
  return out;
}

/** รอบนี้จะปิดหนี้เพราะอะไร (null = ยังตั้งตามยอด target) */
const closing = (s: RefState, target: number, rules: AccountRules): HoldReason | null =>
  !resolve(s, rules).books ? "no_ar" : target <= 0 ? "zero" : null;

/** ยกเลิก/กลับรายการทั้งหนี้: ค่ารักษาเต็ม และ diff ตามเพดาน/สัดส่วน */
function closeEntries(s: RefState, kind: "cancel" | "reverse", date: string, note: string): Entry[] {
  const out: Entry[] = [];
  if (s.balance !== 0) out.push(follow(s, kind, date, -s.balance, note));
  if (s.diff !== 0) out.push(follow(s, "diff", date, -s.diff, capNote(null)));
  return out;
}

/**
 * ยอดของหนี้ย่อย IP ตาม HOSxP (สตางค์ ตามลำดับ parts) รวมไม่เกินยอดหนี้ total ; amounts = ยอดต่อ ref ย่อย (ครอบครัวที่ touched กรองต่อด้วย allowedSplit)
 */
function ipShares(an: string, total: number, amounts: Map<string, number>): number[] {
  let left = Math.max(total, 0);
  return subRefs("IP", an).map((ref) => {
    const n = Math.min(Math.max(amounts.get(ref) ?? 0, 0), left);
    left -= n;
    return n;
  });
}

/** ตั้งหนี้ใหม่ยอด target โดยแยก split (ตามลำดับ parts) ไปหนี้ย่อย ; ar_ledger ห้ามยอด 0: แยกเต็มยอดหนี้ = ตั้งเต็มแล้วปรับลดวันเดียวกัน (หนี้หลักต้องมีแถว set ไว้ให้ sync ถัดไปหาเจอ) */
function setWithSplits(info: Omit<RefInfo, "account_code"> & { entry_date: string }, target: number, split: number[], rules: AccountRules): Entry[] {
  const main = target - sumOf(split);
  const out = setEntries(info, main || target, rules);
  const { from, parts } = splitOf(info.patient_type);
  const s0 = { ...info, account_code: from };
  split.forEach((n, i) => {
    if (!n) return;
    if (!main) out.push(follow(s0, "adjust", info.entry_date, -n, parts[i].note));
    out.push(subSet(s0, i, info.entry_date, n));
  });
  return out;
}

/**
 * หนี้ที่ตั้งแล้ว (s หลัก, subs หนี้ย่อยตามลำดับ parts) ยอด HOSxP = target: ให้หนี้ย่อย = split แล้วปรับหนี้หลักให้รวมเท่า target
 * หนี้ย่อยที่ยังไม่เคยแยก = แยกลงวันตั้งหนี้ (setDate) ; ครอบครัวที่ touched ลงหนี้ย่อยได้เท่า allowedSplit ไม่เท่า split = kept()
 *   ยกเว้นสิทธิที่ไม่ตั้งลูกหนี้: คิดแผนปิดครบทุก ref ให้ holdFamily พักและรายงาน แม้หนี้หลักเป็น 0 อยู่แล้ว
 * note(ยอดเดิมรวม, หมายเหตุของหนี้ย่อยที่ปรับ) = หมายเหตุของแถวปรับหนี้หลัก
 */
function followWithSplits(
  s: RefState, subs: (RefState | undefined)[], target: number, split: number[], rules: AccountRules, today: string, setDate: string,
  note: (total: number, moved: string) => string, kept: () => void,
): Entry[] {
  const out: Entry[] = [];
  const moved: string[] = [];
  const have = subs.map((x) => x?.balance ?? 0);
  const want = resolve(s, rules).books ? allowedSplit([s, ...subs], have, split, target - s.balance - sumOf(have)) : split;
  if (want.some((n, i) => n !== split[i])) kept();
  let main = { ...s, settled: isSettled([s, ...subs]) }; // ตัดแค่หนี้ย่อยก็ไม่แตะ diff ของหนี้หลัก
  splitOf(s.patient_type).parts.forEach((p, i) => {
    const sub = subs[i];
    if (want[i] === have[i]) return;
    if (sub) {
      out.push(follow(sub, "adjust", today, want[i] - have[i], p.note));
      moved.push(p.note);
    } else {
      out.push(follow(s, "adjust", setDate, -want[i], p.note), subSet(s, i, setDate, want[i]));
      main = { ...main, balance: main.balance - want[i] };
    }
  });
  out.push(...followEntries(main, target - sumOf(want), rules, today, note(s.balance + sumOf(have), moved.join(" ; "))));
  return out;
}

/** ข้อมูลสิทธิของหนี้จาก HOSxP */
const coverageOf = (patient_type: PatientType, d: HisDebt | HisIpd): Coverage => ({
  patient_type, pttype: blank(d.pttype), hipdata_code: blank(d.hipdata_code), hospmain: blank(d.hospmain),
  hospmain_chwpart: blank(d.hospmain_chwpart), hospmain_type: blank(d.hospmain_type),
});
export const opdCoverage = (d: HisDebt) => coverageOf("OP", d);
export const ipdCoverage = (r: HisIpd) => coverageOf("IP", r);

/**
 * หนี้หลักใน states ที่ไม่มีใน debts (HOSxP ไม่คืนใบแล้ว) เป็นใบยอดเท่าสมุด: planOpd จึงแบ่ง CR ของ vn เท่ากับ recompute ที่เห็นทุกหนี้ในสมุด
 * ใช้เมื่อ debts มีทุกใบของ vn จาก HOSxP แล้วเท่านั้น ; ใบที่ย้ายไป VN อื่นต้องไม่อยู่ใน debts จึงยังกันส่วนแบ่งใน VN เดิม
 */
export function ledgerSlips(states: Map<string, RefState>, debts: HisDebt[]): HisDebt[] {
  const found = new Set(debts.map((d) => String(d.debt_id)));
  return [...states.values()].filter((s) => !isSubRef(s.ref) && !found.has(s.ref)).map((s) => ({
    debt_id: s.ref, vn: s.vn ?? "", debt_date: s.ref_date ?? "", vstdate: s.ref_date, pttype: s.pttype, hipdata_code: s.hipdata_code,
    amount: fromCents(s.balance + (states.get(crRef(s.ref))?.balance ?? 0)),
    hospmain: s.hospmain, hospmain_chwpart: s.hospmain_chwpart, hospmain_type: s.hospmain_type, gone: true,
  }));
}

/**
 * OPD (rcpt_debt) หนึ่ง debt_id = หนึ่ง ref: ยังไม่มี = ตั้งลงวันรับบริการ (vstdate, ไม่มีใช้ debt_date) ทั้ง ref_date และ entry_date
 * แต่ entry_date ไม่ก่อน LEDGER_START (สมุดไม่มียอดยกมาก่อนวันนั้น ref_date คงวันรับบริการจริง) ; แถวถัดไปคัดลอก ref_date จากแถว set
 * มีแล้วยอดต่าง = ปรับปรุงส่วนต่างลงวันที่ sync (today) ยกเลิกแล้วไม่ปรับอีก ยอด 0 ที่ยังไม่เคยตั้งไม่ต้องตั้ง
 * ค่ารักษาเต็มลงแถว set/adjust ส่วนที่เกินเพดาน/สัดส่วนของกติกาลงแถว diff (source เดียวกัน)
 * cr = ยอด HC + INST (สตางค์) ต่อ vn ทั้ง visit: หนี้ที่ลง .201 แยกส่วนนี้เป็น ref "<debt_id>:CR" (states ต้องโหลดทั้งสอง ref) ยอด HOSxP = หลัก + CR
 *   vn ที่มี CR (ใน HOSxP หรือในสมุด) ต้องส่งทุกใบของ vn รวม ledgerSlips ไม่งั้นใบที่เห็นได้ CR เต็มซ้ำกับใบที่ไม่เห็น
 *   ห้ามส่งใบที่อยู่คนละ vn กับสมุด (otherVn): recompute แบ่ง CR ตาม vn ในสมุด สองทางจะปรับสลับกันไปมา
 *   แยกครั้งแรกของหนี้ที่ตั้งแล้วลงวันตั้งหนี้ (เดือนจึงแยกเหมือน Claim) ; ไม่ใช่ .201 แล้ว = CR กลับเป็น 0 ; หนี้ที่ touched ใช้ allowedSplit
 *   counts.opd_split_kept = หนี้ที่การแยกต่างจาก HOSxP เพราะ allowedSplit (ยังลงยอดรวมตามปกติ ไม่ใช่รายที่พัก)
 * d.an (admit แล้ว) = ไม่ตั้ง ที่ตั้งแล้วกลับรายการทั้งหนี้หลักและ CR ตาม ADMIT_NOTE ; counts.opd_admit_skipped = หนี้ (debt_id) ที่พักเพราะ touched
 * held = ครอบครัวที่พัก (holdFamily) ; มีหนี้ที่พักจะแบ่ง CR ใหม่โดยหนี้ที่พักใช้ cap = ยอดในสมุด เหมือน recompute (การพักไม่ขึ้นกับการแบ่ง CR จึงคำนวณใหม่รอบเดียวพอ)
 * cancelling = debt_id ที่ planCancels จะยกเลิกในรอบเดียวกัน: ไม่รับส่วนแบ่ง CR หนี้อื่นของ vn จึงได้ CR ในรอบนี้เลย
 */
export function planOpd(
  debts: HisDebt[], states: Map<string, RefState>, rules: AccountRules, today: string, cr: Map<string, number> = new Map(),
  counts?: Record<string, number>, held: HeldMap = new Map(), cancelling: Set<string> = new Set(),
): Entry[] {
  const out: Entry[] = [];
  const seen = new Set<string>();
  const uniq = debts.filter((d) => !seen.has(String(d.debt_id)) && !!seen.add(String(d.debt_id)));
  for (const d of uniq.filter((x) => x.an)) {
    const ref = String(d.debt_id);
    const family = [states.get(ref), states.get(crRef(ref))];
    const entries = family.flatMap((x) => (x && !x.cancelled ? closeEntries(x, "reverse", setDateOf(x.ref_date ?? today), ADMIT_NOTE) : []));
    const keep = holdFamily(family, entries, "admit", held);
    if (counts && keep.length < entries.length) counts.opd_admit_skipped = (counts.opd_admit_skipped ?? 0) + 1;
    out.push(...keep);
  }
  const rows = uniq.filter((d) => !d.an);
  const kept = new Set<string>();
  const plan = (frozen: Set<string>, holds: HeldMap) => {
    kept.clear();
    const share = allocateCr(
      rows.flatMap((d) => {
        const ref = String(d.debt_id);
        if (cancelling.has(ref)) return [];
        const s = states.get(ref), cs = states.get(crRef(ref));
        const ok = !s?.cancelled && resolve(s ?? opdCoverage(d), rules).account_code === CR_SPLIT.from;
        // ที่พักยอดในสมุดไม่เปลี่ยน cap จึงใช้ยอดในสมุดเหมือน recompute ไม่งั้นสองทางแบ่ง CR ให้หนี้อื่นไม่เท่ากันและปรับสลับไปมา
        return crClaim(ref, d.vn, s, cs, ok, s && frozen.has(ref) ? s.balance + (cs?.balance ?? 0) : toCents(d.amount));
      }),
      cr,
    );
    return rows.flatMap((d): Entry[] => {
      const ref = String(d.debt_id);
      if (frozen.has(ref)) return [];
      const target = toCents(d.amount);
      const split = cancelling.has(ref) ? Math.min(states.get(crRef(ref))?.balance ?? 0, target) : share.get(ref) ?? 0;
      const s = states.get(ref);
      if (d.gone && s && !resolve(s, rules).books) return [];
      if (!s) {
        if (target === 0) return [];
        const svc = day(d.vstdate ?? d.debt_date);
        // .201 ไม่มีเพดาน diff การแยก CR จึงไม่เปลี่ยน diff
        return setWithSplits({ ...opdCoverage(d), source: "rcpt_debt", ref, vn: d.vn, an: null, ref_date: svc, entry_date: setDateOf(svc) }, target, [split], rules);
      }
      if (s.cancelled) return [];
      const subs = [states.get(crRef(ref))];
      return holdFamily([s, ...subs], followWithSplits(s, subs, target, [split], rules, today, setDateOf(s.ref_date ?? today),
        (total, moved) => (total !== target ? changed(total, target) : moved), () => kept.add(ref)), closing(s, target, rules), holds);
    });
  };
  const holds: HeldMap = new Map();
  const first = plan(new Set(), holds);
  out.push(...(holds.size ? plan(new Set([...holds.values()].map((h) => h.ref)), holds) : first));
  if (counts && kept.size) counts.opd_split_kept = (counts.opd_split_kept ?? 0) + kept.size;
  for (const [k, h] of holds) held.set(k, h);
  return out;
}

/** (ตัดแล้วก็ยังลด ไม่พักแบบ holdFamily จนกว่าการเงินตอบข้อ 20) ยกเลิกหนี้ (และหนี้ CR ของ debt_id): ลดเท่ายอดที่ ledger ตั้งไว้ (และ diff) ลงวันที่ cancel_datetime (ref_date ตามแถว set) ไม่เคยตั้ง (ก่อน 1 ต.ค. 2568) = ข้าม debt_id ซ้ำนับครั้งแรก */
export function planCancels(cancels: HisCancel[], states: Map<string, RefState>): { entries: Entry[]; skipped: number; touched: number } {
  const entries: Entry[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let touched = 0; // ครอบครัวที่ตัดหรือปรับด้วยมือแล้วและใบยกเลิกลดยอดของ ref ใด (แค่นับเพื่อเตือน ไม่เปลี่ยนรายการ)
  for (const c of cancels) {
    const ref = String(c.debt_id);
    if (seen.has(ref)) continue;
    seen.add(ref);
    const s = states.get(ref);
    if (!s || s.cancelled) {
      if (!s) skipped++;
      continue;
    }
    const family = [s, states.get(crRef(ref))];
    if (isTouched(family) && family.some((x) => x && !x.cancelled && x.balance + x.diff > 0)) touched++;
    for (const x of family) {
      if (!x || x.cancelled) continue;
      x.cancelled = true; // กันชุดเดียวกันยกเลิกซ้ำ
      entries.push(...closeEntries(x, "cancel", day(c.cancel_datetime), "ยกเลิกหนี้ใน HOSxP"));
    }
  }
  return { entries, skipped, touched };
}

/**
 * rows = IPD ที่เข้าเงื่อนไขตั้งหนี้ (ipdDue: ปีงบ 2569 ตามวันจำหน่าย ตั้งแต่ IPD_LOCK_FROM ต้อง finance_lock = 'Y') ในช่วง from..to ของ dchdate
 * - ยังไม่มี: ตั้งเมื่อ uc_money > 0 ลงวันจำหน่าย (dchdate) ทุกโหมด ให้หนี้อยู่ในเดือนที่เกิด ไม่ใช่เดือนที่ปิดสิทธิ
 * - มีแล้วยอดต่าง (รวมตั้งหนี้อีกครั้งหลังกลับรายการ): ปรับปรุงส่วนต่างลงวันที่ sync
 * - เคยตั้งแต่ไม่อยู่ใน rows แล้ว (เช่น ปีงบ 2570 ที่ finance_lock กลับเป็น N ; ปีงบ 2569 ไม่ดู lock) และ ref_date อยู่ในช่วงที่ดึง: กลับรายการเต็มยอดคงเหลือ (และ diff) ทั้งหนี้หลักและหนี้ย่อย
 * ipCr = ยอด (สตางค์) ต่อ ref ย่อย ("<an>:CR" ค่าพาหนะส่งต่อ, "<an>:LENS" เลนส์): หนี้ที่ลง .202 แยกส่วนนี้ (รวมไม่เกินยอด ให้ค่าพาหนะก่อน) ไปบัญชี .217
 *   (states ต้องโหลดทุก ref) ยอด HOSxP = หลัก + หนี้ย่อยทุกตัว ; หนี้ย่อยแต่ละตัวแยกครั้งแรกลงวันจำหน่าย หลังจากนั้นปรับลงวันที่ sync
 *   ไม่ใช่ .202 แล้ว = หนี้ย่อยกลับเป็น 0 ; ref ใดของ AN มีแถวจาก source อื่นแล้ว (touched) ใช้ allowedSplit (counts.ipd_split_kept เหมือน planOpd)
 * held = AN ที่ touched และรอบนี้จะกลับรายการ ปิดหนี้ หรือลดจนคงเหลือติดลบ: ไม่ลงแถวใดของ AN นั้น (holdFamily)
 */
export function planIpd(
  rows: HisIpd[], states: Map<string, RefState>, rules: AccountRules,
  window: { from: string; to: string }, today: string, ipCr: Map<string, number> = new Map(), held: HeldMap = new Map(), counts?: Record<string, number>,
): Entry[] {
  const out: Entry[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.an)) continue;
    seen.add(r.an);
    const target = toCents(r.uc_money);
    const s = states.get(r.an);
    const subs = subRefs("IP", r.an).map((ref) => states.get(ref));
    const shares = (c: Coverage) => (resolve(c, rules).account_code === IP_CR_SPLIT.from ? ipShares(r.an, target, ipCr) : subs.map(() => 0));
    if (!s) {
      if (target <= 0) continue;
      const info = {
        ...ipdCoverage(r), source: "ipt" as const, ref: r.an, vn: null, an: r.an, ref_date: day(r.dchdate), entry_date: day(r.dchdate),
      };
      out.push(...setWithSplits(info, target, shares(info), rules));
    } else {
      let kept = false;
      out.push(...holdFamily([s, ...subs], followWithSplits(s, subs, target, shares(s), rules, today, s.ref_date ?? today,
        (total, moved) => (total === 0 ? (day(r.dchdate) < IPD_LOCK_FROM ? "ตั้งหนี้อีกครั้ง" : "ปิดสิทธิอีกครั้ง") : total !== target ? changed(total, target) : moved),
        () => { kept = true; }), closing(s, target, rules), held));
      if (counts && kept && !held.has(familyKey(s))) counts.ipd_split_kept = (counts.ipd_split_kept ?? 0) + 1;
    }
  }
  for (const [an, s] of states) {
    if (isSubRef(an) || seen.has(an) || !s.ref_date || s.ref_date < window.from || s.ref_date > window.to) continue;
    const note = s.ref_date < IPD_LOCK_FROM ? "ไม่เข้าเงื่อนไขตั้งหนี้แล้ว (วันจำหน่ายหรือข้อมูลใน HOSxP เปลี่ยน)" : "ยกเลิกปิดสิทธิ (finance_lock ไม่ใช่ Y)";
    const family = [s, ...subRefs("IP", an).map((ref) => states.get(ref))];
    out.push(...holdFamily(family, family.flatMap((x) => (x ? closeEntries(x, "reverse", today, note) : [])), "not_due", held));
  }
  return out;
}

/** หนี้ใน ledger สำหรับคำนวณบัญชีใหม่: RefState + วันลงบัญชีของแถว set */
export type RecomputeState = RefState & { set_date: string };
/** ผลคำนวณบัญชีใหม่ต่อหนี้: บัญชีใหม่ + แถวที่ต้องลงเพิ่ม (diff ที่ขาด, แยก CR หรือกลับรายการสิทธิที่ไม่ตั้งลูกหนี้) ลงวันเดียวกับแถว set */
export type Recomputed = {
  state: RecomputeState; to: string | null; entries: Entry[]; noRule: boolean;
  /** ตัดหรือปรับด้วยมือแล้ว จึงไม่ลงสิ่งที่ต่างจากกติกา (ครอบครัวละครั้ง ที่หนี้หลัก) */
  settledSkip: boolean;
  /** ครอบครัวที่ตัดแล้วและมี ref ไม่มีบัญชี (ไม่เติมให้ รอการเงิน) ที่หนี้หลัก */
  noAccount: boolean;
};

/**
 * คำนวณบัญชีของหนี้ที่มีอยู่ตามกติกาปัจจุบัน (ใช้กับทุกแถวของหนี้ รวม stm/manual/fwf) กดซ้ำได้: ครั้งถัดไปไม่มีอะไรเปลี่ยน
 * ไม่มีกติกา = คงบัญชีเดิม (noRule)
 * ครอบครัวที่ตัดแล้ว (settledFamilies รวมที่พักเพราะ admit): ไม่ย้ายบัญชีและไม่ลงแถวใดของทุก ref ; บัญชี ส่วนต่าง หรือการแยกที่ต่างจากกติกานับใน settledSkip
 *   (ข้อมูลสิทธิที่ต่างนับใน sync.ts) ไม่มีบัญชี = noAccount ; states ใส่ข้อมูลสิทธิใหม่ได้เพราะใช้ดูแค่ว่าต่างหรือต้องรายงานว่าพัก
 * cr = ยอด HC + INST ต่อ vn (เหมือน planOpd): หนี้ .201 แยกเป็นหนี้ CR / ปรับ CR ให้เท่ายอดนี้ ; หนี้ย่อยคงบัญชี (.216/.217) ตามหนี้หลัก
 * ipCr = ยอดต่อ ref ย่อย (เหมือน planIpd): หนี้ .202 แยกเป็นหนี้ย่อย .217
 * admitted = vn ที่ admit แล้ว: กลับรายการหนี้ OPD (และ CR) ลงวันตั้งหนี้ตาม ADMIT_NOTE
 * ครอบครัวที่ touched (ref ใดก็ตาม): คงการแยกเดิมตาม allowedSplit (change = 0 ; ต่างจาก HOSxP นับใน settledSkip) ; จะกลับรายการหรือลดจนคงเหลือติดลบ = พักทั้งครอบครัวลง held (holdFamily)
 *   ที่พักไม่ย้ายบัญชี ยกเว้น admit ที่ยังไม่ตัด (ปรับด้วยมืออย่างเดียว) ซึ่งยังย้ายบัญชีตามกติกา
 */
export function planRecompute(
  states: RecomputeState[], rules: AccountRules, cr: Map<string, number> = new Map(), admitted: Set<string> = new Set(), ipCr: Map<string, number> = new Map(),
  held: HeldMap = new Map(),
): Recomputed[] {
  const byRef = new Map(states.map((s) => [s.ref, s]));
  const subEntries = new Map<string, Entry[]>();
  const resOf = new Map(states.filter((s) => !isSubRef(s.ref)).map((s) => [s.ref, resolve(s, rules)]));
  const isAdmit = (s: RecomputeState) => s.patient_type === "OP" && admitted.has(s.vn ?? "");
  const share = allocateCr(
    states.flatMap((s) => {
      if (s.patient_type !== "OP" || isSubRef(s.ref) || isAdmit(s)) return [];
      const cs = byRef.get(crRef(s.ref));
      const ok = !s.cancelled && resOf.get(s.ref)?.account_code === CR_SPLIT.from;
      return crClaim(s.ref, s.vn, s, cs, ok, s.balance + (cs?.balance ?? 0));
    }),
    cr,
  );
  const plan = states.filter((s) => !isSubRef(s.ref)).map((s): Recomputed => {
    const res = resOf.get(s.ref)!;
    const { from, parts } = splitOf(s.patient_type);
    const refs = subRefs(s.patient_type, s.ref);
    const subs = refs.map((ref) => byRef.get(ref));
    const all = [s, ...subs];
    const frozen = isSettled(all);
    const noAccount = frozen && all.some((x) => x?.account_code === null);
    const noRule = !frozen && res.books && !res.account_code;
    const ruled = res.account_code ?? s.account_code;
    let to = frozen ? s.account_code : ruled;
    const t = { ...s, account_code: to };
    let entries: Entry[] = [];
    let subOut: Entry[][] = refs.map(() => []);
    let settledSkip = ruled !== to || (frozen && res.books && !res.account_code); // รวมกติกาที่ถูกลบ
    const reason = isAdmit(s) ? "admit" : !res.books ? "no_ar" : null;
    if (reason) {
      [t, ...subs].forEach((x, i) => {
        if (x && !(reason === "admit" && x.cancelled)) (i ? subOut[i - 1] : entries).push(...closeEntries(x, "reverse", s.set_date, reason === "admit" ? ADMIT_NOTE : NO_AR));
      });
    } else {
      const op = s.patient_type === "OP";
      const splits = !s.cancelled && (frozen ? s.account_code : res.account_code) === from;
      const have = subs.map((x) => x?.balance ?? 0);
      const shares = !splits ? subs.map(() => 0) : op ? [share.get(s.ref) ?? 0] : ipShares(s.ref, s.balance + sumOf(have), ipCr);
      const free = s.cancelled ? have : shares;
      const c = allowedSplit(all, have, free, 0);
      if (c.some((n, i) => n !== free[i])) settledSkip = true;
      parts.forEach((p, i) => {
        const sub = subs[i];
        const move = c[i] - have[i];
        if (!move) return;
        entries.push(follow(t, "adjust", s.set_date, -move, p.note));
        subOut[i].push(sub ? follow(sub, "adjust", s.set_date, move, p.note) : subSet(t, i, s.set_date, move));
      });
      const want = capDiff(s.balance + sumOf(have) - sumOf(c), res.rule);
      if (want !== s.diff) {
        if (frozen) settledSkip = true;
        else entries.push(follow(t, "diff", s.set_date, want - s.diff, capNote(want ? res.rule : null)));
      }
    }
    const planned = [...entries, ...subOut.flat()];
    if (holdFamily(all, planned, reason, held).length < planned.length) {
      entries = [];
      subOut = refs.map(() => []);
      settledSkip = false;
      if (reason !== "admit") to = s.account_code;
    }
    subs.forEach((x, i) => {
      if (x) subEntries.set(x.ref, subOut[i]);
      else entries.push(...subOut[i]);
    });
    return { state: s, to, entries, noRule, settledSkip, noAccount };
  });
  // หนี้ย่อยคงบัญชี (.216/.217) ; แถวที่ต้องลงคำนวณในรอบของหนี้หลักข้างบน
  const subs = states.filter((s) => isSubRef(s.ref)).map((s): Recomputed => ({ state: s, to: s.account_code, entries: subEntries.get(s.ref) ?? [], noRule: false, settledSkip: false, noAccount: false }));
  return [...plan, ...subs];
}

const DAY_MS = 86_400_000;
const utc = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => iso(utc(d) + n * DAY_MS);
const maxDate = (a: string, b: string) => (a > b ? a : b);

/** แบ่ง from..to (รวมทั้งสองวัน) เป็นชุดละไม่เกิน MAX_BATCH_DAYS วัน from > to = ไม่มีชุด */
export function chunkRange(from: string, to: string, days = MAX_BATCH_DAYS): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (let s = from; s <= to; s = addDays(s, days)) {
    const e = addDays(s, days - 1);
    out.push({ from: s, to: e < to ? e : to });
  }
  return out;
}

/** ช่วงของโหมดรายวัน ไม่ย้อนก่อน LEDGER_START ยกเลิกหนี้ = ตั้งแต่ sync รายวันที่สำเร็จล่าสุด −1 วัน (ไม่เคย = LEDGER_START) */
export function dailyWindows(today: string, lastDaily: string | null) {
  return {
    opd: { from: maxDate(addDays(today, 1 - DAILY_OPD_DAYS), LEDGER_START), to: today },
    cancel: { from: lastDaily ? maxDate(addDays(lastDaily, -1), LEDGER_START) : LEDGER_START, to: today },
    ipd: { from: maxDate(addDays(today, 1 - DAILY_IPD_DAYS), LEDGER_START), to: today },
    /** วันรับบริการ from ถึงก่อน before (ไม่รวม) ของ REP ที่อ่านซ้ำตาม VN */
    rep: { from: maxDate(addDays(today, 1 - DAILY_REP_DAYS), LEDGER_START), before: maxDate(addDays(today, 1 - DAILY_OPD_DAYS), LEDGER_START) },
  };
}

/** ผลที่หน้าคำนวณบัญชีใหม่แสดงหลังคำขอ (body null = ไม่สำเร็จทุกแบบ): ผลดูก่อนปรับเหลือเฉพาะจากการดูผลที่สำเร็จครั้งล่าสุด จึงยืนยันด้วยผลเก่าไม่ได้ */
export const recomputeView = <T extends { held: HeldLog | null }>(apply: boolean, body: T | null): { preview: T | undefined; held: HeldLog | null } =>
  ({ preview: apply || !body ? undefined : body, held: body?.held ?? null });

/** คำขอที่อาจบันทึกไปแล้ว: ไม่ได้คำตอบ (status null), 5xx หรืออ่านคำตอบไม่ได้ ; อื่นๆ เช่น 409 = ยังไม่ได้เริ่ม */
export const mayHaveSaved = (status: number | null, body: unknown) => status === null || status >= 500 || !body;
/** ข้อความเมื่อดูผลหรือยืนยันคำนวณบัญชีใหม่ไม่สำเร็จ ; unsure = mayHaveSaved (ไม่แสดง error ของ server เพราะอาจบอกว่าไม่ถูกบันทึก) */
export const recomputeError = (apply: boolean, error: string, unsure: boolean) =>
  !apply ? `${error} · การดูผลไม่บันทึกข้อมูล กด "ดูผลก่อนปรับ" ใหม่`
  : unsure ? 'ไม่ทราบผลการปรับสมุด ระบบอาจบันทึกไปแล้ว ตรวจสมุดลูกหนี้ก่อน แล้วกด "ดูผลก่อนปรับ" ใหม่'
  : `${error} · ต้องกด "ดูผลก่อนปรับ" ใหม่ก่อนยืนยัน`;
/** ข้อความเมื่อดึงใหม่รายรายไม่สำเร็จ ; unsure แบบเดียวกับ recomputeError */
export const caseError = (error: string, unsure: boolean) =>
  unsure ? "ไม่ทราบผลการดึงใหม่ ระบบอาจบันทึกไปแล้ว โหลดหน้าใหม่แล้วตรวจสมุดลูกหนี้ก่อนลองอีกครั้ง" : error;
/**
 * รอบดึงยอดที่ไม่สำเร็จหรือไม่ทราบผล: ลง OPD แล้วแต่ใบยกเลิกอาจยังไม่ลง CR จึงซ้ำได้จนกว่ารอบที่อ่านใบยกเลิกชุดเดียวกันสำเร็จ ; ผู้ป่วยในอาจลงแล้วแม้ผู้ป่วยนอกล้ม
 * (ไม่รวมสองขั้นเป็น transaction เดียว เพราะใบยกเลิกใบเดียวที่ลงไม่ได้จะทำให้ OPD ที่ลงได้อยู่ล้มทั้งช่วงทุกคืน)
 */
export const failedRunRule = (mode: string) =>
  `ยอดอาจลงไม่ครบ ห้ามตัดหนี้และตัดเหมาจ่ายจนกว่าจะ${mode === "backfill" ? "ดึงย้อนหลังเดือนเดียวกันใหม่สำเร็จ" : "ดึงยอดรอบใหม่ที่ครอบวันเดียวกันสำเร็จ"}`;

/** เดือนที่จะดึงย้อนหลัง ; resume = กดต่อจากเดือนที่หยุดไว้ (from) คงผลเดือนที่เสร็จแล้ว (done) ไว้ ไม่ดึงซ้ำ */
export function backfillStart<T extends { month: string; status: string }>(prev: T[], months: string[], from: string, to: string) {
  const resume = prev.some((s) => s.status === "error" && s.month === from);
  return { resume, done: resume ? prev.filter((s) => s.status === "done") : [], list: months.filter((m) => m >= from && m <= to) };
}

/** เดือน YYYY-MM ตั้งแต่ ต.ค. 2568 ถึงเดือนของ today -> ช่วงวันที่ของเดือน (วันสุดท้ายไม่เกินวันนี้) ผิด = null */
export function monthRange(month: string, today: string): { from: string; to: string } | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < LEDGER_START.slice(0, 7) || month > today.slice(0, 7)) return null;
  const last = addDays(`${nextMonth(month)}-01`, -1);
  return { from: `${month}-01`, to: last < today ? last : today };
}

export const nextMonth = (month: string) => {
  const y = +month.slice(0, 4), m = +month.slice(5, 7);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/** รายที่ดึงใหม่: OPD = VN (ทุก debt_id ของ visit), IPD = AN */
export type SyncCase = { vn: string } | { an: string };

/** body ของ POST /api/fund/ar-sync/case : { vn } (12 หลัก) หรือ { an } (9–12 หลัก) อย่างใดอย่างหนึ่ง */
export function parseCase(body: unknown): SyncCase | { error: string } {
  const b = (body ?? {}) as { vn?: unknown; an?: unknown };
  if ((b.vn == null) === (b.an == null)) return { error: "ต้องระบุ vn หรือ an อย่างใดอย่างหนึ่ง" };
  if (b.vn != null) return typeof b.vn === "string" && /^\d{12}$/.test(b.vn) ? { vn: b.vn } : { error: "VN ต้องเป็นตัวเลข 12 หลัก" };
  return typeof b.an === "string" && /^\d{9,12}$/.test(b.an) ? { an: b.an } : { error: "AN ต้องเป็นตัวเลข 9–12 หลัก" };
}

/** ประเภทแถวทั้งหมดใน ar_ledger: Kind ของ ar-sync + settle/diff ของการตัดหนี้ด้วย STM */
export type LedgerKind = Kind | "settle";
export const KIND_LABEL: Record<LedgerKind, string> = { set: "ตั้งหนี้", adjust: "ปรับปรุง", cancel: "ยกเลิก", reverse: "กลับรายการ", settle: "รับชำระ", diff: "ส่วนต่าง" };

/** เดือนที่เลือกได้ ตั้งแต่ ต.ค. 2568 ถึงเดือนของ today (ใหม่ไปเก่า) */
export function ledgerMonths(today: string): string[] {
  const out: string[] = [];
  for (let m = LEDGER_START.slice(0, 7); m <= today.slice(0, 7); m = nextMonth(m)) out.unshift(m);
  return out;
}

/**
 * ลูกหนี้ค้างชำระของผู้ป่วย (แบบโปรแกรม Claim): source "arrears" ref = "PA-<vn>" (OP) / "PA-<an>" (IP) ไม่มี ":" จึงไม่ปนครอบครัวหนี้ (isSubRef/familyKey)
 * และไม่ชน ref ตัวเลขล้วนของ rcpt_debt/ipt ; บัญชีตายตัว (ไม่ผ่านกติกาบัญชี และ recompute ไม่แตะ) รายได้คู่ = revenue_code ของบัญชี
 * ยอดตั้ง = paid_money (ผลรวมรายการที่ผู้ป่วยต้องจ่ายใน opitemrece ดู PA_OP_SQL/PA_IP_SQL) − ใบเสร็จที่ไม่ยกเลิกถึงวันของหนี้ (OP vstdate / IP dchdate) ตั้งเมื่อ > 0 ทุกสิทธิยกเว้น ARREARS_SKIP_PTTYPE ไม่ตั้ง visit ที่ admit
 * IP ใช้ ipdDue เหมือนหนี้ IP เดิม ; ยอดใน HOSxP เปลี่ยน = ปรับตาม (ลดเป็น 0 ได้) ลงวันที่ sync
 * ใบเสร็จที่ออกหลังวันของหนี้ = kind settle ติดลบ ลงวันที่ใบเสร็จ (Dr เงินฝาก) หนึ่งแถวต่อ rcpno ; ใบที่ยกเลิกภายหลัง = settle บวกเท่ายอดที่ลงไว้
 */
export const ARREARS_ACCOUNT: Record<PatientType, string> = { OP: "1102050102.106", IP: "1102050102.107" };
/** ร่วมจ่าย 30 บาท ไม่ตั้งค้างชำระ (เหมือน Claim) */
export const ARREARS_SKIP_PTTYPE = "89";
export const arrearsRef = (id: string) => `PA-${id}`;
/** ref ของหนี้ค้างชำระ ไม่รวมรับชำระของหน่วยงานที่อยู่ source เดียวกันแต่ ref เป็นเลขที่ลูกหนี้ (ไม่มีฟอร์มบันทึกรับเงิน/ขอปรับปรุง เพราะรับชำระมาจากใบเสร็จ HOSxP) */
export const isArrearsRef = (ref: string) => ref.startsWith("PA-");
/** ผลจาก query A/A2 (OP) หรือ B/B2 (IP) ของ sync.ts ; id = vn (OP) หรือ an (IP) */
export type HisArrears = {
  patient_type: PatientType; id: string; ref_date: string | null; pttype: string | null;
  paid_money: string | number | null; rcpt_before: string | number | null;
  /** A2: visit admit แล้ว (MySQL คืน 0/1) */
  admitted?: string | number | boolean | null;
  /** B/B2: ipt.finance_lock */
  finance_lock?: string | null;
};
/** ผลจาก query C/C2: ref = rcpt_print.vn (VN หรือ AN), side = OP/IP */
export type HisReceipt = { ref: string; rcpno: string; bill_date: string; total_amount: string | number; side: PatientType };
/** กลุ่มสิทธิเรียกเก็บหน่วยงาน (สิทธิ 16/44) ลูกหนี้ .106/.107 */
export const AGENCY_RIGHT = "SELF_AGENCY";
/** ผลจาก AGENCY_PAY_SQL: ใบลูกหนี้ที่ยกเลิกคู่กับใบเสร็จ OK ของ vn/สิทธิเดียวกันที่ออกหลังยกเลิกในวันเดียวกัน (แถวซ้ำได้ เพราะ rcpt_debt_cancel มี debt_id ซ้ำ) */
export type HisAgencyPay = { debt_id: string | number; pttype: string | null; rcpno: string; bill_date: string; total_amount: string | number };
/** แถว ar_ledger ที่ planAgencyPaid ใช้ (AGENCY_ROWS_SQL): settle ของ source arrears ของหนี้หรือใบเสร็จนั้น และ cancel ของหนี้ */
export type AgencyRow = { kind: string; ref: string; amount: string | number; rcpno: string | null; entry_date: string };
/** ผลจาก query D */
export type HisAbort = { rcpno: string; abort_date: string | null };
/** แถว ar_ledger source arrears ของ ref ; entry_date = วันเดิมก่อนถูกเลื่อนจากงวดปิด (รับชำระ = วันที่ใบเสร็จ) */
export type ArrearsRow = {
  kind: string; ref: string; vn: string | null; an: string | null; patient_type: PatientType; ref_date: string | null; pttype: string | null;
  account_code: string | null; amount: string | number; rcpno: string | null; entry_date?: string | null;
};
export type ArrearsEntry = Omit<Entry, "source" | "kind"> & { source: "arrears"; kind: "set" | "adjust" | "settle"; rcpno: string | null };

/** ยอดค้างชำระตาม HOSxP (สตางค์) ; ไม่เข้าเงื่อนไข = 0 ; counted = รับชำระในสมุดที่ rcpt_before นับซ้ำ (บวกกลับ) */
export function arrearsOwed(r: HisArrears, counted = 0): number {
  const d = r.ref_date ? day(r.ref_date) : null;
  if (!d || d < LEDGER_START || blank(r.pttype) === ARREARS_SKIP_PTTYPE) return 0;
  if (r.patient_type === "OP" ? Number(r.admitted ?? 0) === 1 || r.admitted === true : !ipdDue(d, r.finance_lock ?? null)) return 0;
  return Math.max(toCents(r.paid_money) - toCents(r.rcpt_before) + counted, 0);
}

/**
 * หน่วยงานจ่ายหนี้เรียกเก็บ (AGENCY_RIGHT): HOSxP ยกเลิกใบลูกหนี้แล้วออกใบเสร็จ จึงลงรับชำระวันที่ใบเสร็จ ไม่ใช่ยกเลิกหนี้ (การเงิน 24 ธ.ค. 2569)
 * ลงเป็น source arrears kind settle ref = เลขที่ลูกหนี้ (ไม่ใช่ PA-) + rcpno ; ใบเสร็จที่ยกเลิกภายหลัง planArrears กลับรายการแบบเดียวกับค้างชำระ
 * เรียกใต้ lock ก่อน planCancels ; handled = หนี้ที่ห้ามส่งให้ planCancels ; ไม่พบใบเสร็จ = ไม่อยู่ใน handled จึงยกเลิกตามเดิม
 * - ตรง = มีใบเดียวที่ยอดเท่าคงเหลือ และใบนั้นไม่ตรงกับหนี้อื่น ; ไม่ตรง = พัก (agency_receipt) ไม่ลงอะไร
 * - ลงยกเลิกไปก่อนพบใบเสร็จ (รอบที่อ่านระหว่างยกเลิกกับออกใบเสร็จ) = reopen กลับรายการวันเดียวกับแถวยกเลิก แล้วลงรับชำระ
 * - ใบเสร็จที่ลงกับค้างชำระ PA- แล้วไม่ใช้ซ้ำ
 */
export function planAgencyPaid(cancels: HisCancel[], pays: HisAgencyPay[], states: Map<string, RefState>, rows: AgencyRow[], held: HeldMap = new Map()) {
  const entries: ArrearsEntry[] = [];
  const reopen: Entry[] = [];
  const handled = new Set<string>();
  const hold = (s: RefState) => held.set(familyKey(s), { patient_type: s.patient_type, ref: s.ref, reason: "agency_receipt" });
  const posted = new Map(rows.flatMap((r) => (r.rcpno ? [[r.rcpno, r.ref] as const] : [])));
  const found: { s: RefState; owed: number; cancel?: AgencyRow; equal: HisAgencyPay[] }[] = [];
  for (const ref of new Set(cancels.map((c) => String(c.debt_id)))) {
    const s = states.get(ref);
    if (!s) continue;
    if (s.agency_paid) handled.add(ref); // เคยลงรับชำระแล้ว ไม่ลงยกเลิกทับ แม้ใบเสร็จถูกยกเลิก
    if (s.agency_paid && !s.total) continue;
    const mine = new Map(pays.filter((p) => String(p.debt_id) === ref && blank(p.pttype) === blank(s.pttype) && posted.get(p.rcpno) !== ref && !isArrearsRef(posted.get(p.rcpno) ?? ""))
      .map((p) => [p.rcpno, p]));
    const cancel = s.cancelled && !s.total ? rows.find((r) => r.kind === "cancel" && r.ref === ref) : undefined;
    const owed = s.total - (cancel ? toCents(cancel.amount) : 0);
    if (!mine.size || !owed) {
      if (s.agency_paid) hold(s);
      else if (mine.size && s.settled) handled.add(ref); // บันทึกรับเงินเองครบแล้ว
      continue;
    }
    handled.add(ref);
    found.push({ s, owed, cancel, equal: [...mine.values()].filter((p) => toCents(p.total_amount) === owed) });
  }
  const claims = new Map<string, number>();
  for (const f of found) for (const p of f.equal) claims.set(p.rcpno, (claims.get(p.rcpno) ?? 0) + 1);
  for (const { s, owed, cancel, equal } of found) {
    const [p] = equal;
    if (equal.length !== 1 || claims.get(p.rcpno)! > 1 || posted.has(p.rcpno) || states.get(crRef(s.ref))?.total) {
      hold(s);
      continue;
    }
    if (cancel) reopen.push(follow(s, "reverse", day(cancel.entry_date), owed, "พบใบเสร็จของหน่วยงาน ลงเป็นรับชำระแทนยกเลิก"));
    entries.push({ ...follow(s, "adjust", day(p.bill_date), -owed, "หน่วยงานชำระหนี้"), source: "arrears", kind: "settle", rcpno: p.rcpno });
  }
  return { entries, reopen, handled };
}

type ArrearsState = { set: ArrearsRow; booked: number; total: number; posted: Map<string, { cents: number; date: string }>; voided: Set<string> };
function arrearsStates(rows: ArrearsRow[]) {
  const out = new Map<string, ArrearsState>();
  // รับชำระของหน่วยงาน (ref = เลขที่ลูกหนี้) ไม่มีแถว set ใน source นี้ ใช้แถวรับชำระเป็นต้นแบบของการกลับรายการ
  for (const r of rows) if (r.kind === "set" || !isArrearsRef(r.ref)) out.set(r.ref, { set: r, booked: 0, total: 0, posted: new Map(), voided: new Set() });
  for (const r of rows) {
    const s = out.get(r.ref);
    if (!s) continue;
    const c = toCents(r.amount);
    s.total += c;
    if (r.kind !== "settle") s.booked += c;
    else if (r.rcpno && c < 0) s.posted.set(r.rcpno, { cents: -c, date: day(r.entry_date ?? "") });
    else if (r.rcpno) s.voided.add(r.rcpno);
  }
  return out;
}

/**
 * แผนลงค้างชำระของชุดหนึ่ง (ใต้ lock) ; rows = แถวในสมุดของทุก ref ที่เกี่ยว (his, receipts, aborts และหนี้ในช่วง window)
 * - his: ตั้ง/ปรับตามยอด ; หนี้ในสมุดที่ ref_date อยู่ใน window แต่ไม่มีใน his = ไม่เข้าเงื่อนไขแล้ว ปรับเป็น 0 (sync อ่านซ้ำตาม vn/an ก่อนแล้ว)
 * - receipts: ลงรับชำระเฉพาะ ref ที่มีหนี้ในสมุดหรือตั้งในรอบนี้ และออกหลังวันของหนี้ ; ref ที่ไม่มีหนี้ข้าม (ตั้งภายหลังจะอ่านใบของ ref นั้นใหม่)
 * - aborts: กลับรายการใบที่ลงไว้ ; whole = ref ที่ receipts มีทุกใบ OK ของ ref (ดึงรายราย) ใบที่ลงไว้แต่ไม่อยู่ใน receipts = ถูกยกเลิก ลงวันนี้
 * ลดหนี้ที่รับชำระแล้วจนคงเหลือ (รวมรับชำระในรอบนี้) ติดลบ = ไม่ลงการปรับนั้น พักไว้ใน held (reason negative) ; รับชำระและกลับรายการลงเสมอเพราะเป็นเงินจริง
 * ใบเสร็จของหน่วยงาน (planAgencyPaid) ที่ถูกยกเลิก: กลับรายการใน ref เดียวกัน หนี้กลับมาค้าง และพักให้คนตรวจ (agency_receipt)
 * agency = VN ที่ยังมีหนี้เรียกเก็บหน่วยงานในสมุด (AGENCY_VN_SQL): จ่ายแล้ว HOSxP ย้ายยอดไป paid_money จึงข้ามทั้ง VN ไม่ตั้งและรับชำระซ้ำ
 *   shortcut: VN ที่มีทั้งหนี้หน่วยงานและค้างชำระของผู้ป่วยเอง ส่วนของผู้ป่วยไม่ถูกตั้ง ปรับ หรือรับชำระ ; แก้เมื่อพบจริง
 * วันของหนี้ใน HOSxP เลื่อนช้ากว่าวันที่ตั้งไว้: ใบเสร็จที่ลงรับชำระแล้วแต่ตอนนี้ออกถึงวันของหนี้ (อยู่ใน rcpt_before) บวกกลับเข้ายอดตั้ง เงินจึงไม่ถูกหักสองครั้ง
 * shortcut: วันของหนี้ที่เลื่อนเร็วขึ้น ใบเสร็จระหว่างวันใหม่กับวันเดิมไม่ลงรับชำระ (ยอดค้างสูงเกิน) เพราะรับชำระเทียบวันในสมุด ; แก้เมื่อพบจริง
 */
export function planArrears(
  p: { his: HisArrears[]; rows: ArrearsRow[]; receipts?: HisReceipt[]; aborts?: HisAbort[]; window?: { patient_type: PatientType; from: string; to: string }; whole?: Set<string>; agency?: Set<string> },
  today: string, held: HeldMap = new Map(),
): ArrearsEntry[] {
  const states = arrearsStates(p.rows);
  const debts: ArrearsEntry[] = [];
  const delta = new Map<string, ArrearsEntry>();
  const born = new Map<string, ArrearsRow>();
  const entry = (s: Omit<ArrearsRow, "kind" | "amount" | "rcpno">, kind: ArrearsEntry["kind"], entry_date: string, cents: number, note: string | null, rcpno: string | null = null): ArrearsEntry => ({
    source: "arrears", kind, ref: s.ref, vn: s.vn, an: s.an, patient_type: s.patient_type, ref_date: s.ref_date, entry_date: day(entry_date),
    pttype: s.pttype, hipdata_code: null, hospmain: null, hospmain_chwpart: null, hospmain_type: null, account_code: s.account_code,
    amount: fromCents(cents), note, rcpno,
  });
  const seen = new Set<string>();
  for (const r of p.his) {
    const ref = arrearsRef(r.id);
    if (seen.has(ref)) continue;
    seen.add(ref);
    if (p.agency?.has(r.id)) continue;
    const s = states.get(ref);
    const counted = s && r.ref_date ? sumOf([...s.posted].filter(([n, x]) => !s.voided.has(n) && x.date <= day(r.ref_date!)).map(([, x]) => x.cents)) : 0;
    const target = arrearsOwed(r, counted);
    if (!s) {
      if (target <= 0) continue;
      const info = { ref, vn: r.patient_type === "OP" ? r.id : null, an: r.patient_type === "IP" ? r.id : null, patient_type: r.patient_type, ref_date: day(r.ref_date!), pttype: blank(r.pttype), account_code: ARREARS_ACCOUNT[r.patient_type] };
      born.set(ref, { ...info, kind: "set", amount: 0, rcpno: null });
      debts.push(entry(info, "set", info.ref_date, target, "ค้างชำระ"));
    } else if (target !== s.booked) delta.set(ref, entry(s.set, "adjust", today, target - s.booked, target ? changed(s.booked, target) : "ไม่มียอดค้างชำระใน HOSxP แล้ว"));
  }
  if (p.window)
    for (const [ref, s] of states)
      if (!seen.has(ref) && s.booked && s.set.patient_type === p.window.patient_type && s.set.ref_date && s.set.ref_date >= p.window.from && s.set.ref_date <= p.window.to)
        delta.set(ref, entry(s.set, "adjust", today, -s.booked, "ไม่เข้าเงื่อนไขค้างชำระแล้ว"));

  const money: ArrearsEntry[] = [];
  const done = new Set<string>();
  const ok = new Map<string, Set<string>>();
  for (const r of p.receipts ?? []) {
    const ref = arrearsRef(r.ref);
    ok.set(ref, (ok.get(ref) ?? new Set()).add(r.rcpno));
    if (p.agency?.has(r.ref)) continue;
    const base = states.get(ref)?.set ?? born.get(ref);
    const s = states.get(ref);
    const cents = toCents(r.total_amount);
    // shortcut: ใบยอด ≤ 0 (ถ้ามี) ข้าม เพราะ unique ของใบเสร็จแยกรับ/กลับรายการด้วยเครื่องหมาย ; ทำเมื่อพบใบคืนเงินจริง
    if (!base || base.patient_type !== r.side || done.has(r.rcpno) || cents <= 0 || day(r.bill_date) <= (base.ref_date ?? "")) continue;
    if (s?.posted.has(r.rcpno) || s?.voided.has(r.rcpno)) continue;
    done.add(r.rcpno);
    money.push(entry(base, "settle", r.bill_date, -cents, "รับชำระค้างชำระ", r.rcpno));
  }
  const voided = new Set<string>();
  const unpost = (s: ArrearsState, rcpno: string, date: string) => {
    if (voided.has(rcpno) || s.voided.has(rcpno) || !s.posted.has(rcpno)) return;
    voided.add(rcpno);
    money.push(entry(s.set, "settle", date, s.posted.get(rcpno)!.cents, "ยกเลิกใบเสร็จ", rcpno));
    if (!isArrearsRef(s.set.ref)) held.set(familyKey(s.set), { patient_type: s.set.patient_type, ref: s.set.ref, reason: "agency_receipt" });
  };
  for (const a of p.aborts ?? []) for (const s of states.values()) if (s.posted.has(a.rcpno)) unpost(s, a.rcpno, a.abort_date ?? today);
  for (const ref of p.whole ?? []) {
    const s = states.get(ref);
    if (s) for (const rcpno of s.posted.keys()) if (!ok.get(ref)?.has(rcpno)) unpost(s, rcpno, today);
  }

  for (const [ref, d] of delta) {
    const s = states.get(ref)!;
    const total = s.total + sumOf(money.filter((m) => m.ref === ref).map((m) => toCents(m.amount))) + toCents(d.amount);
    if (toCents(d.amount) < 0 && (s.posted.size || money.some((m) => m.ref === ref)) && total < 0) {
      held.set(familyKey(s.set), { patient_type: s.set.patient_type, ref, reason: "arrears_negative" });
      continue;
    }
    debts.push(d);
  }
  return [...debts, ...money];
}
