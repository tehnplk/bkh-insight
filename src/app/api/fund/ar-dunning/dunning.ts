// หนังสือทวงถามหนี้ค้างชำระของผู้ป่วย: logic pure (test: dunning.test.mjs) ไม่ import ข้ามไฟล์ เพราะ node --test รัน .ts ตรง

export type PatientType = "OP" | "IP";
type Num = string | number;

/** บัญชีลูกหนี้ค่ารักษาชำระเงินของผู้ป่วย OP/IP (ค้างชำระ source arrears และเรียกเก็บหน่วยงาน 16/44) */
export const DUNNING_ACCOUNTS = ["1102050102.106", "1102050102.107"] as const;

export type Bank = { bank: string; account_no: string; account_name: string };
export type Setting = {
  doc_prefix: string; org_name: string; org_address: string; postcode: string; phone: string; fax: string; issuer_unit: string; banks: Bank[];
  signer_name: string; signer_position: string; slogan1: string; slogan2: string; body_closing: string; line_caption: string; footer_note: string;
  wait_days: number; interval_months: number; max_rounds: number; envelope: Envelope;
};
export const ENVELOPES = { DL: { label: "DL 110 × 220 มม.", w: 220, h: 110 }, C5: { label: "C5 162 × 229 มม.", w: 229, h: 162 } } as const;
export type Envelope = keyof typeof ENVELOPES;
export const IMAGE_KINDS = { logo: "ตราครุฑ/โลโก้", signature: "ลายเซ็นผู้ลงนาม", qr_pay: "QR ชำระเงิน", qr_line: "QR Line" } as const;
export type ImageKind = keyof typeof IMAGE_KINDS;
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_ISSUE_HNS = 200;
/** แบบฟอร์มหนังสือที่เลือกได้ในหน้าพิมพ์ (URL `form`) ; แบบใหม่เพิ่มที่นี่ แล้วแยกส่วนที่ต่างใน print-letters.tsx และ letterIntro */
export const LETTER_FORMS = [
  { id: "1", label: "ทวงถามค้างชำระ 1" },
  { id: "2", label: "ทวงถามค้างชำระ 2" },
] as const;
export type LetterForm = (typeof LETTER_FORMS)[number]["id"];
/** ค่า `form` จาก URL ; ไม่รู้จัก/ไม่มี = แบบ 1 */
export const letterForm = (v: string | null): LetterForm => LETTER_FORMS.find((f) => f.id === v)?.id ?? "1";
export const printUrl = (ids: string[], doc: "letter" | "envelope") => `/fund/ar-dunning/print?doc=${doc}&ids=${ids.join(",")}`;

/** หนี้ .106/.107 ที่คงเหลือ > 0 พร้อม HN จาก HOSxP (null = ไม่พบ VN/AN) */
export type Debt = {
  source: string; ref: string; vn: string | null; an: string | null; patient_type: PatientType; ref_date: string;
  pttype: string | null; balance: Num; hn: string | null; service_date: string | null;
  /** สิทธิของหนี้อยู่กลุ่ม SELF_AGENCY (ar_right_pttype, 16/44) */
  agency: boolean;
};
/** ครั้งล่าสุดที่ส่งของหนี้ */
export type Sent = { patient_type: PatientType; ref: string; round_no: number; issued_on: string };
export type AgencyStatus = "billed" | "refused";
export type Agency = { patient_type: PatientType; ref: string; status: AgencyStatus; status_date: string; note: string; created_by: string };

/**
 * agency = รอผลเรียกเก็บหน่วยงาน (ยังไม่บันทึก "หน่วยงานไม่จ่าย"), wait = ยังไม่ครบวันรอก่อนทวงครั้งแรก,
 * interval = ยังไม่ครบรอบจากครั้งก่อน, due = ออกหนังสือได้, done = ส่งครบจำนวนครั้งแล้ว (หนี้คงไว้ ไม่ตัดสูญ)
 */
export type Stage = "agency" | "wait" | "interval" | "due" | "done";
export const STAGE_LABEL: Record<Stage, string> = {
  due: "ถึงรอบทวง", wait: "รอครบวัน", interval: "รอรอบถัดไป", agency: "รอผลเรียกเก็บหน่วยงาน", done: "ส่งครบแล้ว",
};
export const AGENCY_LABEL: Record<AgencyStatus | "none", string> = { none: "ยังไม่เรียกเก็บ", billed: "เรียกเก็บหน่วยงานแล้ว", refused: "หน่วยงานไม่จ่าย" };

export const cents = (v: Num) => Math.round(Number(v) * 100);
export const keyOf = (d: { patient_type: string; ref: string }) => `${d.patient_type}|${d.ref}`;
/** สิทธิเรียกเก็บหน่วยงาน (16/44) ทุก source รวมค้างชำระ: หน่วยงานจ่ายทั้งหมด ทวงผู้ป่วยเมื่อหน่วยงานไม่จ่ายเท่านั้น */
export const isAgencyDebt = (d: { agency: boolean }) => d.agency;

export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** บวกเดือน ปัดเป็นวันสุดท้ายของเดือนเมื่อวันเกิน (31 ม.ค. + 1 = 28/29 ก.พ.) */
export function addMonths(d: string, n: number) {
  const y = +d.slice(0, 4), m = +d.slice(5, 7) - 1 + n, day = +d.slice(8, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
}

export type DebtState = { stage: Stage; sent: number; next_round: number | null; due_on: string | null };
type Rules = Pick<Setting, "wait_days" | "interval_months" | "max_rounds">;

/** สถานะการทวงของหนี้หนึ่งรายการ ณ today */
export function debtState(d: Debt, sent: Sent | undefined, agency: Agency | undefined, s: Rules, today: string): DebtState {
  const n = sent?.round_no ?? 0;
  if (isAgencyDebt(d) && agency?.status !== "refused") return { stage: "agency", sent: n, next_round: null, due_on: null };
  if (n >= s.max_rounds) return { stage: "done", sent: n, next_round: null, due_on: null };
  const due_on = sent ? addMonths(sent.issued_on, s.interval_months) : addDays(d.ref_date, s.wait_days);
  const stage: Stage = due_on <= today ? "due" : sent ? "interval" : "wait";
  return { stage, sent: n, next_round: n + 1, due_on };
}

export type Item = Omit<Debt, "agency"> & DebtState & { agency_debt: boolean; agency: Agency | null };

/**
 * รายการในหนังสือ: ทุกรายการที่พ้นช่วงรอและไม่ติดด่านหน่วยงาน ; นับครั้งเพิ่มเฉพาะรายการที่ถึงรอบของตัวเอง
 * ส่วนที่ยังไม่ครบรอบหรือส่งครบแล้วแสดงยอดค้างแต่ไม่นับ (counted false, ครั้งที่ = ครั้งล่าสุด) แต่ละรายการจึงไม่ถูกทวงถี่กว่าที่ตั้ง
 */
export function letterItems(items: Item[]) {
  return items
    .filter((i) => i.stage === "due" || i.stage === "interval" || i.stage === "done")
    .map((item) => (item.stage === "due" ? { item, round_no: item.sent + 1, counted: true } : { item, round_no: item.sent, counted: false }));
}
/** ครั้งที่บนหัวหนังสือ = สูงสุดของรายการที่นับในฉบับ */
const letterRound = (xs: ReturnType<typeof letterItems>) => Math.max(...xs.filter((x) => x.counted).map((x) => x.round_no));

/** หนี้ซ้ำ (patient_type, ref) ที่มีแถว set หลาย source ใช้แถวแรก (เรียงตาม ref_date) ไม่งั้นนับยอดและครั้งที่ซ้ำ */
export function uniqueDebts<T extends { patient_type: string; ref: string }>(debts: T[]): T[] {
  const seen = new Set<string>();
  return debts.filter((d) => !seen.has(keyOf(d)) && !!seen.add(keyOf(d)));
}
export type Patient = {
  hn: string; items: Item[]; debts: number; total: number; due_count: number; letter_total: number;
  stage: Stage; round: number | null; last_round: number; last_sent: string | null; next_due: string | null;
  agency_pending: number; agency_refused: number;
};
const STAGE_ORDER: Stage[] = ["due", "interval", "wait", "agency", "done"];

/** รวมหนี้ต่อ HN (หนี้ที่ไม่พบ HN ไม่อยู่ในผล ผู้เรียกนับแยก) ; stage ของคน = สถานะที่ใกล้ออกหนังสือที่สุดของรายการ */
export function groupPatients(debts: Debt[], sent: Map<string, Sent>, agency: Map<string, Agency>, s: Rules, today: string): Patient[] {
  const by = new Map<string, Item[]>();
  for (const d of uniqueDebts(debts)) {
    if (!d.hn) continue;
    const a = agency.get(keyOf(d)) ?? null;
    const { agency: agency_debt, ...rest } = d;
    const item: Item = { ...rest, ...debtState(d, sent.get(keyOf(d)), a ?? undefined, s, today), agency_debt, agency: a };
    by.set(d.hn, [...(by.get(d.hn) ?? []), item]);
  }
  return [...by].map(([hn, items]) => {
    const due = items.filter((i) => i.stage === "due");
    const letter = due.length ? letterItems(items) : [];
    const sentDates = items.flatMap((i) => (sent.get(keyOf(i))?.issued_on ? [sent.get(keyOf(i))!.issued_on] : []));
    const waiting = items.flatMap((i) => (i.stage !== "due" && i.due_on ? [i.due_on] : [])).sort();
    const agencyItems = items.filter((i) => i.agency_debt);
    return {
      hn, items, debts: items.length,
      total: items.reduce((t, i) => t + cents(i.balance), 0) / 100,
      due_count: due.length,
      letter_total: letter.reduce((t, i) => t + cents(i.item.balance), 0) / 100,
      stage: STAGE_ORDER.find((st) => items.some((i) => i.stage === st))!,
      round: letter.length ? letterRound(letter) : null,
      last_round: Math.max(0, ...items.map((i) => i.sent)),
      last_sent: sentDates.sort().at(-1) ?? null,
      next_due: waiting[0] ?? null,
      agency_pending: agencyItems.filter((i) => i.agency?.status !== "refused").length,
      agency_refused: agencyItems.filter((i) => i.agency?.status === "refused").length,
    };
  });
}

export type LetterPlan = { hn: string; round_no: number; total: number; items: ReturnType<typeof letterItems> };
/**
 * หนังสือหนึ่งฉบับต่อ HN (ผู้ใช้สั่ง: รวมทุกวันที่ค้างในฉบับเดียว): ออกเมื่อมีรายการใดถึงรอบ แล้วใส่ทุกรายการตาม letterItems
 * ครั้งที่บนหัวหนังสือ = สูงสุดของรายการที่นับ ; HN ที่ไม่มีรายการถึงรอบไม่ออก
 */
export function planLetters(patients: Patient[], hns: string[]): LetterPlan[] {
  const want = new Set(hns);
  return patients.flatMap((p) => {
    if (!want.has(p.hn) || p.stage !== "due") return [];
    const items = letterItems(p.items);
    return [{ hn: p.hn, round_no: letterRound(items), total: p.letter_total, items }];
  });
}

/* ---------- ข้อความบนหนังสือ ---------- */

const THAI_DIGITS = "๐๑๒๓๔๕๖๗๘๙";
/** เลขอารบิกเป็นเลขไทยทั้งสตริง */
export const thaiDigits = (s: string | number) => String(s).replace(/[0-9]/g, (d) => THAI_DIGITS[+d]);
const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
/** "2026-12-03" เป็น "๓ ธันวาคม ๒๕๖๙" ; ค่าว่าง/ผิดรูปแบบคืน "" */
export function thaiLongDate(iso: string | null | undefined) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? thaiDigits(`${+m[3]} ${MONTHS[+m[2] - 1]} ${+m[1] + 543}`) : "";
}
/** เงินบาท 2 ตำแหน่งเป็นเลขไทย "๑,๒๓๔.๕๐" */
export const thaiBaht = (n: Num) =>
  thaiDigits(Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
/** วันที่บนหนังสือ: เดือนเต็ม + ปี พ.ศ. ไม่มีวัน (งานบริหารเติมวันเองตอนออกเลข) */
export const thaiMonthYear = (iso: string) => thaiLongDate(iso).replace(/^\S+ /, "");

export const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
/** มุมขวาบนของหนังสือ/ผู้ส่งบนซอง: ชื่อโรงพยาบาล แล้วที่อยู่ทีละบรรทัด รหัสไปรษณีย์ต่อท้ายบรรทัดสุดท้าย (เว้นสองช่อง) */
export function orgLines(s: Pick<Setting, "org_name" | "org_address" | "postcode">) {
  const out = [s.org_name.trim(), ...lines(s.org_address)].filter(Boolean);
  if (s.postcode.trim()) out.push(`${out.pop() ?? ""}\u00a0\u00a0${s.postcode.trim()}`.trim());
  return out.map(thaiDigits);
}

type LetterLine = { patient_type: PatientType; ref_date: string; service_date: string | null; balance: Num };
/** วันที่ของรายการ: OP วันรับบริการ, IP วัน admit – วันจำหน่าย */
export const itemDate = (i: LetterLine) =>
  i.patient_type === "IP" ? `${thaiLongDate(i.service_date) || "–"} – ${thaiLongDate(i.ref_date)}` : thaiLongDate(i.service_date ?? i.ref_date);
/**
 * ย่อหน้าแรก: แบบ 1 ค้างรายการเดียวเป็นร้อยแก้ว (วันที่และยอดในประโยค) ; หลายรายการลงท้าย "ตามรายการดังนี้" แล้วตาราง (table = true)
 * IP รายการเดียวใช้วัน admit (ไม่มีใช้วันจำหน่าย) ; แบบ 2 เป็นตารางเสมอแม้รายการเดียว
 */
export function letterIntro(items: LetterLine[], orgName: string, form: LetterForm = "1") {
  const org = orgName.trim() || "โรงพยาบาล";
  if (form === "2") return { text: `ตามที่ท่านได้เข้ารับการรักษาพยาบาลที่${org} และยังมีค่ารักษาพยาบาลค้างชำระ ตามรายการดังนี้`, table: true };
  const head = `ตามที่ท่าน ได้เข้ารับการรักษาที่${org}`;
  if (items.length !== 1) return { text: `${head} และมีค่ารักษาพยาบาลค้างชำระกับทางโรงพยาบาล ตามรายการดังนี้`, table: true };
  const i = items[0];
  return {
    text: `${head} เมื่อวันที่ ${thaiLongDate(i.service_date ?? i.ref_date)} และมีค่ารักษาพยาบาลค้างชำระกับทางโรงพยาบาล เป็นจำนวนเงิน ${thaiBaht(i.balance)} บาท`,
    table: false,
  };
}
/** แทน {หน่วยงาน} {โรงพยาบาล} ในข้อความตั้งค่า แล้วเป็นเลขไทย ; ช่องว่างซ้อนจากค่าว่างยุบเหลือช่องเดียว */
export const fillText = (text: string, s: Pick<Setting, "issuer_unit" | "org_name">) =>
  thaiDigits(text.replaceAll("{หน่วยงาน}", s.issuer_unit.trim()).replaceAll("{โรงพยาบาล}", s.org_name.trim()).replace(/ {2,}/g, " ").trim());
/** บล็อกบัญชีธนาคาร 2 บรรทัดต่อบัญชี ; ไม่มี QR Line ตัดวลีแนบหลักฐานทาง line */
export function bankLines(b: Bank, hasLine: boolean): [string, string] {
  const bank = b.bank.startsWith("ธนาคาร") ? b.bank : `ธนาคาร${b.bank}`;
  return [
    `*** หรือโอนเข้าบัญชี\u00a0\u00a0${bank} ชื่อบัญชี ${b.account_name}`,
    `เลขบัญชี\u00a0\u00a0${thaiDigits(b.account_no)}${hasLine ? " และแนบหลักฐานโอนเงินที่ line ด้านล่าง" : ""} ***`,
  ];
}

type Address = { addrpart: string | null; addr_soi: string | null; moopart: string | null; road: string | null; po_code: string | null; area: string | null };
const clean = (v: string | null | undefined) => (v ?? "").trim();
/**
 * ที่อยู่ผู้รับบนซองจาก HOSxP: บรรทัดบ้านเลขที่/ซอย/หมู่/ถนน, ต. อ. จ. และรหัสไปรษณีย์ 5 หลัก ; ช่องว่างตัดทิ้ง
 * area ว่าง = "" ให้หน้าพิมพ์เว้นเส้นให้เขียนเอง ; รหัสไปรษณีย์ไม่ใช่ตัวเลข 5 หลัก = ""
 */
export function envelopeAddress(a: Address) {
  const street = [clean(a.addrpart), clean(a.addr_soi) && `ซอย${clean(a.addr_soi)}`, clean(a.moopart) && `หมู่ ${clean(a.moopart)}`, clean(a.road) && `ถนน${clean(a.road)}`]
    .filter(Boolean)
    .join(" ");
  const po = clean(a.po_code);
  return { street, area: clean(a.area), postcode: /^\d{5}$/.test(po) ? po : "" };
}

/* ---------- ตรวจ body ---------- */

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const text = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v.trim() : null);
const int = (v: unknown, min: number, max: number) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : null);

const TEXT_FIELDS = {
  doc_prefix: 60, org_name: 200, org_address: 500, postcode: 10, phone: 60, fax: 60, issuer_unit: 200, signer_name: 120, signer_position: 300,
  slogan1: 200, slogan2: 200, body_closing: 2000, line_caption: 200, footer_note: 300,
} as const;

/** ค่าตั้งค่าทั้งก้อนจากหน้าตั้งค่า */
export function parseSetting(b: unknown): Parsed<Setting> {
  if (!b || typeof b !== "object") return { ok: false, error: "ข้อมูลไม่ถูกต้อง" };
  const o = b as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, max] of Object.entries(TEXT_FIELDS)) {
    const v = text(o[k], max);
    if (v == null) return { ok: false, error: `${k} ต้องเป็นข้อความไม่เกิน ${max} ตัวอักษร` };
    out[k] = v;
  }
  if (!Array.isArray(o.banks) || o.banks.length > 5) return { ok: false, error: "บัญชีธนาคารไม่เกิน 5 บัญชี" };
  const banks: Bank[] = [];
  for (const x of o.banks as Record<string, unknown>[]) {
    const bank = text(x?.bank, 120), account_no = text(x?.account_no, 30), account_name = text(x?.account_name, 200);
    if (bank == null || account_no == null || account_name == null) return { ok: false, error: "บัญชีธนาคารไม่ถูกต้อง" };
    if (bank || account_no || account_name) banks.push({ bank, account_no, account_name });
  }
  const wait_days = int(o.wait_days, 0, 365), interval_months = int(o.interval_months, 1, 12), max_rounds = int(o.max_rounds, 1, 12);
  if (wait_days == null) return { ok: false, error: "จำนวนวันรอต้องเป็นจำนวนเต็ม 0–365" };
  if (interval_months == null) return { ok: false, error: "ระยะห่างต้องเป็นจำนวนเต็ม 1–12 เดือน" };
  if (max_rounds == null) return { ok: false, error: "จำนวนครั้งต้องเป็นจำนวนเต็ม 1–12" };
  if (o.envelope !== "DL" && o.envelope !== "C5") return { ok: false, error: "ขนาดซองไม่ถูกต้อง" };
  return { ok: true, value: { ...(out as Omit<Setting, "banks" | "wait_days" | "interval_months" | "max_rounds" | "envelope">), banks, wait_days, interval_months, max_rounds, envelope: o.envelope } };
}

/** ชนิดรูปจาก magic bytes (PNG/JPEG เท่านั้น) */
export function imageMime(b: Uint8Array): "image/png" | "image/jpeg" | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return null;
}

export function parseIssue(b: unknown): Parsed<string[]> {
  const hns = (b as { hns?: unknown })?.hns;
  if (!Array.isArray(hns) || !hns.length || hns.length > MAX_ISSUE_HNS || !hns.every((h) => typeof h === "string" && /^\w{1,20}$/.test(h)))
    return { ok: false, error: `เลือกผู้ป่วย 1–${MAX_ISSUE_HNS} คน` };
  return { ok: true, value: [...new Set(hns as string[])] };
}

export type AgencyInput = { refs: { patient_type: PatientType; ref: string }[]; status: AgencyStatus; status_date: string; note: string };
/** บันทึกสถานะเรียกเก็บหน่วยงานหลายหนี้พร้อมกัน ; หน่วยงานไม่จ่ายต้องมีเหตุผล ; วันที่ไม่เกินวันนี้ */
export function parseAgency(b: unknown, today: string): Parsed<AgencyInput> {
  const o = (b ?? {}) as Record<string, unknown>;
  const refs = o.refs;
  if (!Array.isArray(refs) || !refs.length || refs.length > 200) return { ok: false, error: "เลือกหนี้ 1–200 รายการ" };
  if (!refs.every((r) => (r?.patient_type === "OP" || r?.patient_type === "IP") && typeof r.ref === "string" && r.ref.length <= 40))
    return { ok: false, error: "รายการหนี้ไม่ถูกต้อง" };
  if (o.status !== "billed" && o.status !== "refused") return { ok: false, error: "สถานะไม่ถูกต้อง" };
  const date = typeof o.status_date === "string" ? o.status_date : "";
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  if (!valid || date > today) return { ok: false, error: "วันที่ต้องเป็นวันที่จริงและไม่เกินวันนี้" };
  const note = text(o.note, 500);
  if (note == null) return { ok: false, error: "หมายเหตุไม่เกิน 500 ตัวอักษร" };
  if (o.status === "refused" && !note) return { ok: false, error: "ระบุเหตุผลที่หน่วยงานไม่จ่าย" };
  return { ok: true, value: { refs: refs.map((r) => ({ patient_type: r.patient_type, ref: r.ref })), status: o.status, status_date: date, note } };
}

/* ---------- มุมมองรายเดือน (หนี้ทุกรายการที่เกิดในเดือน รวมที่จ่ายครบแล้ว) ---------- */

/** เดือน YYYY-MM -> ช่วง ref_date [from, to) ; ผิดรูปแบบ = null */
export function monthBounds(month: string | null): { from: string; to: string } | null {
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const y = +month.slice(0, 4), m = +month.slice(5, 7);
  return { from: `${month}-01`, to: m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01` };
}

export type DebtKind = "arrears" | "agency" | "slip";
/** ประเภทเดียวกับรายละเอียดหนี้ของหน้าทวงผู้ป่วย: สิทธิ 16/44 ก่อน แล้วค้างชำระ ที่เหลือคือใบลูกหนี้ */
export const DEBT_KIND_LABEL: Record<DebtKind, string> = { arrears: "ค้างชำระ", agency: "เรียกเก็บหน่วยงาน", slip: "ใบลูกหนี้" };
export const debtKind = (d: { agency: boolean; source: string }): DebtKind => (d.agency ? "agency" : d.source === "arrears" ? "arrears" : "slip");

export type PayStatus = "paid" | "partial" | "unpaid" | "zero" | "negative";
export const PAY_LABEL: Record<PayStatus, string> = { paid: "จ่ายครบ", partial: "จ่ายบางส่วน", unpaid: "ยังไม่จ่าย", zero: "ยอดเป็น 0", negative: "ติดลบ" };
/** สถานะชำระจากคงเหลือและยอดที่รับ (สตางค์) ; คงเหลือ 0 ที่ไม่เคยรับ (ยกเลิก/ปรับลด) = ยอดเป็น 0 ไม่ใช่จ่ายครบ */
export function payStatus(balance: Num, paid: Num): PayStatus {
  const b = cents(balance), p = cents(paid);
  if (b < 0) return "negative";
  if (b > 0) return p > 0 ? "partial" : "unpaid";
  return p > 0 ? "paid" : "zero";
}
