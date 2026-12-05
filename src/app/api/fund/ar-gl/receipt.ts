// ส่งออกสมุดเงินรับเข้าโปรแกรม GL ผ่านตาราง TB1 (skill gl-hos) แบบ pure ทดสอบด้วย node ได้ตรง (receipt.test.mjs) ใช้ฝั่ง server เท่านั้น
//   หนึ่งไฟล์ต่อใบเสร็จ (receipt_date + receipt_no ของ ar_transfer) สมดุลในตัวเอง เพราะ TB1 นำเข้าต่อท้ายใบสำคัญของวันนั้นได้ทีละไฟล์
//   ใบเสร็จ = เงินโอนทุกแถว + ชุดตัดหนี้รายตัวของใบ (settle, ส่วนปรับลดค่าแรง และ diff ที่ลงวันที่ใบเสร็จ)
//   diff ที่ลงวันอื่น (ใบเสร็จล่าสุดของราย หรือถูกเลื่อนจากงวดปิด) รวมเป็นไฟล์ "ปิดส่วนต่าง" ของวันที่แถวนั้น
//     สองเงื่อนไขนี้ตรงข้ามกันพอดี และเลือกตามวันที่ของแถวเอง diff จึงไม่ตกหล่นและไม่ซ้ำข้ามเดือน
//   กติกา Dr/Cr มาจาก journalLines() เท่านั้น ; ใบที่ไม่ผ่านเงื่อนไขไม่สร้างไฟล์ แต่คืนพร้อมทุกเหตุผลให้แสดงใน summary
//   ข้อมูลเข้าต้องครบทุกเดือนตั้งแต่ GL_RECEIPT_START เพราะ diff ปล่อยได้เมื่อใบเสร็จที่เกี่ยวข้องผ่าน ซึ่งอาจอยู่เดือนอื่น
import { formatBaht } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { CASH_NAME, journalLines, type AccountType, type JournalGroup } from "../ar-journal/journal";
import { LEDGER_START } from "../ar-sync/ledger";
import { ACCOUNT_RE, PRIOR_YEAR_ACCOUNT, exportBatch, isIpRecall, lateAccount, receiptAccount, rowSide, settleRef, smtIso, unsettledIp, type SmtTransferRow } from "../ar-transfer/transfer";
import { stmKey } from "../smt-reconcile/reconcile";
import { fiscalYearOf } from "../uc-dashboard/dashboard";
import { GL_BANK, GL_RECEIPT_START, glCode, type GlLine } from "./gl";
import { changeReason as historyChange, exportState, glHash, thaiTime, type GlExport, type GlExportKind, type GlState } from "./receipt/history";

export { GL_RECEIPT_START };
export const GL_RECEIPT_NOTE = "รับเงินโอนค่าบริการทางการแพทย์ - สปสช.";
export const GL_CLOSE_NOTE = "ปิดส่วนต่างลูกหนี้ค่ารักษาพยาบาล";
export const GL_MANUAL_NOTE = "รับชำระลูกหนี้ค่ารักษาพยาบาล";
/**
 * บัญชีเงินฝากของรับเงินที่บันทึกเอง (POST /api/fund/ar-ledger/receipt: พรบ., หน่วยงาน, STP ฯลฯ ไม่ใช่เงินโอน สปสช.)
 * code "" = การเงินยังไม่กำหนดว่าเงินเข้าบัญชีใด ใบจึงไม่ปล่อย (การเงินตอบ 4 ธ.ค. 2569 ข้อ 2 ให้ลงสมุดเงินรับ แต่ยังไม่ระบุบัญชี) กำหนดแล้วแก้ที่นี่ที่เดียว
 */
export const MANUAL_BANK = { code: "", name: "เงินฝากธนาคารของรับเงินที่บันทึกเอง (รอการเงินกำหนดรหัส)" };
/** budgetSource ที่โอนเข้าบัญชี GL_BANK */
const BANK_SOURCES = ["UC", "LGO"];
/** เงินฝาก, ลูกหนี้, ส่วนทุน, รายได้/ส่วนต่าง ; หมวดอื่น (เช่นหนี้สิน 2xxx) journalLines ไม่มีกติกา */
const GL_CODE = /^(1101|1102|3102|43)/;

export type GlTransfer = {
  source: "smt" | "manual"; smt_key: string | null; transfer_date: string; ref_doc_no: string | null; account_code: string; account_name: string | null;
  settles_by_stm: boolean; receipt_date: string | null; receipt_no: string | null; amount: string | number;
};
/** ชุดตัดหนี้ที่ผูกเงินโอน: UC ผู้ป่วยใน (smt_batch + งวดของ stm_file) หรือ อปท. (rep_no + rep_scheme) */
export type GlBatch = {
  id: string; receipt_date: string; receipt_no: string | null; smt_batch: string | null; rep_no: string | null; rep_scheme: string | null;
  deduction: string | number; period_month: string | null; patient_type: string | null; run_no: number | null;
};
/**
 * แถว settle/diff ของ GlBatch รวมต่อ (ชุด, วันที่, บัญชี, ธง, เครื่องหมาย) ไม่มีข้อมูลรายตัว
 * lens = หนี้เลนส์ (ไม่ใช้กันใบแล้ว: ปีงบ 2570 ปล่อย ปีงบ 2569 กันด้วย old_debt) ; old_debt = หนี้ UC ผู้ป่วยในก่อน GL_RECEIPT_START ; old_cash = หนี้ที่มีรับชำระก่อน GL_RECEIPT_START แล้ว
 * เฉพาะ diff: debt_batches = id ของทุกชุดที่ตัดหรือปิดส่วนต่างหนี้เดียวกัน, loose = หนี้เดียวกันมีการตัดที่ไม่มีชุด
 */
export type GlSettle = JournalGroup & { batch_id: string; entry_date: string; lens: boolean; old_debt: boolean; old_cash: boolean; loose: boolean; debt_batches: string[] };
/** ยอดโอนสดของ SMT (สถานะ P สตางค์) ต่อชุดโอน "YYYY-MM-DD|batchNo" ; years = ปีงบ พ.ศ. ที่ดึงแล้ว -> "" (ครบทุกแหล่ง) หรือเหตุที่ดึงไม่ได้ */
export type SmtCheck = { totals: Map<string, number>; years: Map<number, string> };
export type SmtResult = { fy: number; source: string; rows?: Pick<SmtTransferRow, "postingDate" | "batchNo" | "total" | "pmntStts">[]; error?: string };
/** รับเงินที่บันทึกเอง (source manual kind settle/diff) รวมต่อ (วันที่, เลขที่ใบเสร็จจาก note, บัญชี, ธง, เครื่องหมาย) ; ช่องของ GlSettle ที่ไม่ใช้เป็นค่าว่าง */
export type GlManual = GlSettle & { receipt_no: string | null };
export type GlReceiptData = { transfers: GlTransfer[]; batches: GlBatch[]; ledger: GlSettle[]; manual: GlManual[]; history: GlExport[]; smt: SmtCheck };

export type { GlState };
/** ยอดเป็นบาท ; มีไฟล์เฉพาะ state new/again ; imported อาจมี reasons (ข้อมูลเปลี่ยนหลังนำเข้า) */
export type GlReceipt = {
  /** manual = รับเงินที่บันทึกเอง ใบละเลขที่ใบเสร็จ */
  type: "receipt" | "close" | "manual"; date: string; no: string | null;
  /** [วันที่โอน, batchNo] และเลขงวด/REP ของเงินโอน */
  transfers: string[][]; docs: string[];
  /** ชุดโอนเดิมของ SMT ที่บันทึกในประวัติ (smtBatch) ; null = ไฟล์ปิดส่วนต่าง หรือใบที่ไม่ได้มีชุดเดียว (ไม่ปล่อย) */
  smt_batch: string | null;
  /** diff = ส่วนต่างสุทธิ (บวก = ได้รับต่ำกว่าลูกหนี้) */
  money: number; settled: number; labor: number; diff: number;
  lines: GlLine[]; dr: number; cr: number; file: string; reasons: string[];
  hash: string; prev: GlExport | null; state: GlState;
};

const cents = (v: string | number) => Math.round(Number(v) * 100);
const sumOf = <T>(xs: T[], f: (x: T) => string | number) => xs.reduce((s, x) => s + cents(f(x)), 0);
const baht = (c: number) => `${formatBaht(c / 100)} บาท`;

const keyParts = (t: GlTransfer) => t.smt_key?.split("|") ?? [];
const isUc = (t: GlTransfer) => keyParts(t)[0] === "UC";
/**
 * ชุดโอนเดิมของ SMT "YYYY-MM-DD|batchNo" (เพิ่มเอง = null) ใช้ระบุเงินก้อนเดียวกันในประวัติส่งออก
 * อ่านจาก smt_key เพราะไม่มีทางแก้ได้ (การแก้แถว ลงรับ ยกเลิกรับ และนำเข้าซ้ำไม่เขียนช่องนี้) ส่วน transfer_date และใบเสร็จแก้ได้
 */
const smtBatch = (t: GlTransfer) => (t.smt_key ? exportBatch(t.smt_key) : null);
const sideOf = (t: GlTransfer) => rowSide({ refDocNo: t.ref_doc_no });
/** เลขงวดเปล่าๆ (YYMM) ของเงิน P&P 160301 ; null = กองทุนอื่น ไม่มีงวด หรือมีคำต่อท้าย */
const ppPeriod = (t: GlTransfer) =>
  (isUc(t) && keyParts(t).at(-2)?.endsWith("160301") && /^(\d\d(?:0[1-9]|1[0-2]))_(?:OP|IP)_\d\d$/.exec(t.ref_doc_no ?? "")?.[1]) || null;
/** PPFS ที่การเงินยืนยันให้ลง PRIOR_YEAR_ACCOUNT: งวดปีงบ 2569 ที่ใบเสร็จตั้งแต่ GL_RECEIPT_START (ทุกใบที่ส่งออกได้) */
const isPpfs = (t: GlTransfer) => {
  const p = ppPeriod(t);
  return !!p && p >= "6810" && p <= "6909" && t.account_code === PRIOR_YEAR_ACCOUNT.code;
};
/** เงินเรียกคืน UC IP (ทุกกองทุน ตาม isIpRecall) ที่บัญชีตรงกับที่ receiptAccount คิดจาก smt_key (.231 ปีเดียวกัน, 3102010102.201 ข้ามปี) ; ส่งบัญชีว่างเพื่อไม่ให้ได้ค่าที่บันทึกไว้กลับมา */
const isRecall = (t: GlTransfer) =>
  isIpRecall(t) && t.account_code === receiptAccount({ smt_key: t.smt_key, account_code: "", amount: t.amount, edited: false }, t.receipt_date ?? "", { accounts: new Set(), ledgerStart: LEDGER_START });
/**
 * เงิน UC ผู้ป่วยในที่ลงรับตามกติกาเงินที่ไม่มีหนี้ให้ตัด (lateAccount: งวดตรงตัวหลังตัดหนี้ครบ ข้อ 13, อุทธรณ์ยอดบวก ข้อ 9.1) บัญชีตรงกับที่คิดจาก smt_key
 * ไฟล์ไม่เห็นว่า lateReasons ตัดสินอย่างไร: งวดตรงตัวใน .232/.231 มาจากกติกานี้เท่านั้น ; ใน 3102010102.201 อาจเป็นงวดก่อนเริ่มสมุดที่ bookAccount ลงไว้ ซึ่งการเงินตอบแบบเดียวกัน (ข้ามปีงบ)
 */
const isLate = (t: GlTransfer) => !!t.receipt_date && isUc(t) && sideOf(t) === "IP" && t.account_code === lateAccount(t, t.receipt_date);
const isOther201 = (t: GlTransfer) => t.account_code === PRIOR_YEAR_ACCOUNT.code && !isPpfs(t) && !isRecall(t) && !isLate(t);
/** เงิน UC ผู้ป่วยในที่ยืนยันวิธีลงแล้ว: ลูกหนี้งวดเปล่าๆ ตั้งแต่เริ่มสมุด (ยอดตัดตรวจแยก), P&P (PPFS หรือ .223 ของงวดตั้งแต่ 6910), เงินเรียกคืนทุกกองทุน และเงินที่ไม่มีหนี้ให้ตัด */
const ipConfirmed = (t: GlTransfer) =>
  (t.settles_by_stm && !unsettledIp(t.ref_doc_no, LEDGER_START)) || isPpfs(t) || ((ppPeriod(t) ?? "") >= "6910" && t.account_code === "4301020105.223") || isRecall(t) || isLate(t);

/**
 * รายการที่ไม่ปล่อย (q = เลขข้อคำถามที่ส่งการเงิน 1 ธ.ค. 2569 ที่ยังรอคำตอบ ; null = รอยืนยันกับการเงิน ; manual = การเงินตอบแล้วว่าคีย์ใน GL เอง) แก้ที่ตารางนี้ที่เดียว
 * transfer ตรวจเงินโอนของใบเสร็จ, ledger ตรวจรายการตัดหนี้/ส่วนต่าง (ใช้กับไฟล์ปิดส่วนต่างด้วย)
 */
const HOLD_RULES: { q: string | null; manual?: true; text: string; transfer?: (t: GlTransfer) => boolean; ledger?: (g: GlSettle) => boolean }[] = [
  // ข้อ 3, 8: ผู้ป่วยนอกยังไม่ตัดรายตัวตามใบเสร็จ และบัญชีของงบปีก่อนยังไม่ยืนยัน
  {
    q: "3, 8", text: `เงิน UC ผู้ป่วยนอกที่ลงลูกหนี้หรือ ${PRIOR_YEAR_ACCOUNT.code}`,
    transfer: (t) => isUc(t) && sideOf(t) === "OP" && (t.settles_by_stm || isOther201(t)),
  },
  // ข้อ 11 (หน้าคำถาม 3 ธ.ค. 2569 ; เดิมข้อ 9.1): เงินเรียกคืนทุกกองทุน (isRecall, ข้อ 12) และเงินที่ไม่มีหนี้ให้ตัด (isLate, ข้อ 9.1/13) ตอบแล้ว
  //   ที่เหลือ เช่น เงินผู้ป่วยในที่ลงรายได้ (.228) หรืออุทธรณ์ที่ลงรับเข้าลูกหนี้ไว้ก่อนมีกติกา ยังไม่มีคำตอบ
  { q: "11", text: "เงิน UC ผู้ป่วยในที่ยังไม่ยืนยันวิธีลงบัญชี (เช่น ลงรายได้ .228 หรืออุทธรณ์ที่ลงลูกหนี้ไว้)", transfer: (t) => isUc(t) && sideOf(t) === "IP" && !ipConfirmed(t) },
  // ข้อ 2, 13, 14 (การเงินตอบ 2 ธ.ค. 2569): สมุดของเราคงกติกาเดิมของปีงบ 2569 ไว้ตรวจความถูกต้องเท่านั้น GL ปีงบ 2569 ทำด้วยโปรแกรมอื่นแล้ว
  //   หนี้ UC IP ก่อน 1 ต.ค. 2569 (รวมเลนส์ ซึ่ง GL ปีงบ 2569 ลงใน .202) ทั้งตัดหนี้และปิดส่วนต่าง ; หนี้เลนส์ปีงบ 2570 ขึ้นไป GL ตั้งใน .217 แล้ว จึงปล่อย
  //   อปท. ไม่ใช้ เพราะ GL ปีงบ 2570 ตัดหนี้เก่า ± 3102010102.102 ตรงกับเราทุก REP
  { q: null, manual: true, text: "หนี้ UC ผู้ป่วยในก่อน 1 ต.ค. 2569 (GL ปีงบ 2569 ลงค่าเลนส์ใน .202 ไม่แยก .217)", ledger: (g) => g.old_debt },
  // ข้อ 7: บัญชีของเงินงบปีก่อน ยกเว้นที่ยืนยันแล้ว
  { q: "7", text: `เงินที่ลง ${PRIOR_YEAR_ACCOUNT.code} (ไม่ใช่ PPFS ปีงบ 2569 เงินเรียกคืน หรือเงินที่ไม่มีหนี้ให้ตัดของผู้ป่วยใน)`, transfer: isOther201 },
  // ข้อ 2, 13 (2 ธ.ค. 2569): GL ปิดหนี้ปีงบ 2569 ที่รับเงินบางส่วนตั้งแต่รับครั้งแรก เงินที่มาทีหลังลง 3102010102.102 ถ้าตัดอีกลูกหนี้จะติดลบ (ใช้กับ อปท. ด้วย)
  { q: null, manual: true, text: "หนี้ที่รับเงินบางส่วนก่อน 1 ต.ค. 2569 (GL ปิดหนี้ตั้งแต่รับครั้งแรก เงินที่มาทีหลังลง 3102010102.102)", ledger: (g) => g.old_cash },
];

function holds(transfers: GlTransfer[], ledger: GlSettle[]): string[] {
  return HOLD_RULES.flatMap((r) => {
    const ts = r.transfer ? transfers.filter(r.transfer) : [];
    const gs = r.ledger ? ledger.filter(r.ledger) : [];
    if (!ts.length && !gs.length) return [];
    return `${r.text}: ${baht(sumOf(ts, (t) => t.amount) - sumOf(gs, (g) => g.amount))} (${r.manual ? "การเงินคีย์ใน GL เอง" : r.q ? `รอการเงินตอบข้อ ${r.q}` : "รอยืนยันกับการเงิน"})`;
  });
}

/**
 * บรรทัดของใบ: รวมต่อ (บัญชี, ฝั่ง) ไม่หักกลบ Dr กับ Cr ของบัญชีเดียวกัน ; บัญชีที่ยังไม่กำหนดมี code ว่าง
 * เงินฝาก (cash, สตางค์) หักกลบเหลือบรรทัดเดียว = เงินเข้าจริง ; สุทธิติดลบอยู่ฝั่ง Cr
 * ลำดับ: เงินฝาก → Cr ลูกหนี้ → Cr รายได้/อื่น → Dr ที่เหลือ (ส่วนต่าง, .265, รายการหัก)
 */
export function receiptLines(date: string, groups: JournalGroup[], bank: { code: string; name: string } = { code: GL_BANK, name: CASH_NAME }): { lines: GlLine[]; cash: number } {
  type Acc = { side: "dr" | "cr"; code: string; name: string; c: number };
  const accs = new Map<string, Acc>();
  let cash = 0;
  const add = (side: Acc["side"], type: AccountType, raw: string | null, name: string, c: number) => {
    if (type === "cash") {
      cash += side === "dr" ? c : -c;
      return;
    }
    const code = raw ? glCode(raw, date) : "";
    const key = `${side}|${code || name}`;
    const acc = accs.get(key) ?? { side, code, name, c: 0 };
    acc.c += c;
    accs.set(key, acc);
  };
  for (const l of journalLines(groups)) {
    add("dr", l.dr_type, l.dr_code, l.dr_name, cents(l.amount));
    add("cr", l.cr_type, l.cr_code, l.cr_name, cents(l.amount));
  }
  const rank = (a: Acc) => (a.side === "dr" ? 2 : a.code.startsWith("1102") ? 0 : 1);
  const rows = [...accs.values()].sort((a, b) => rank(a) - rank(b) || a.code.localeCompare(b.code));
  if (cash) rows.unshift({ side: cash > 0 ? "dr" : "cr", ...bank, c: Math.abs(cash) });
  return { cash, lines: rows.map(({ side, code, name, c }) => ({ code, name, dr: side === "dr" ? c / 100 : 0, cr: side === "cr" ? c / 100 : 0 })) };
}

/** kind/key ของใบใน gl_receipt_export ; key null = ไม่มีเลขที่ใบเสร็จ (ส่งออกไม่ได้) */
export const exportKey = (v: Pick<GlReceipt, "type" | "date" | "no">): { kind: GlExportKind; key: string | null } =>
  v.type === "close" ? { kind: "diff", key: v.date } : { kind: v.type, key: v.no };

const batchText = (batch: string | null) => (batch ? linkText(batch) : "ไม่ใช่ชุดโอนเดียว");
/** เงินชุดนี้เคยส่งออกในใบเสร็จเลขที่อื่น (ดูประวัติทุกเดือน) ส่งออกอีก = ลงเงินซ้ำ */
function reusedReason({ smt_batch, key, doc_date, exported_at, exported_by, confirmed_at }: GlExport): string {
  const was = `${batchText(smt_batch)} ส่งออกไปแล้วในใบเสร็จ ${key} วันที่ ${formatThaiDate(doc_date)} (เมื่อ ${thaiTime(exported_at)} โดย ${exported_by})`;
  return confirmed_at
    ? `${was} และนำเข้า GL แล้ว ให้การเงินแก้ใน GL เอง ระบบไม่สร้างไฟล์ใหม่`
    : `${was} ถ้าค้นใน GL แล้วไม่พบใบเดิม ให้ยกเลิกประวัติของใบเดิมแล้วส่งออกใหม่ ถ้านำเข้าแล้วให้ยืนยันนำเข้าและแก้ใน GL เอง`;
}

/** เหตุที่ไม่ปล่อยเพราะต่างจากที่ส่งออกไว้ (null = เหมือนเดิม) */
function changeReason(v: GlReceipt, prev: GlExport): string | null {
  const moved = prev.doc_date === v.date ? "" : `วันที่ ${formatThaiDate(prev.doc_date)} → ${formatThaiDate(v.date)}`;
  // เลขที่ใบเสร็จเดิมที่ใช้กับเงินก้อนอื่น ยอดเท่ากันก็ไม่ใช่ใบเดิม
  const money = prev.smt_batch === v.smt_batch ? "" : `${batchText(prev.smt_batch)} → ${batchText(v.smt_batch)}`;
  return historyChange(prev, v, [moved, money]);
}

/** ส่วนที่ใบเสร็จและไฟล์ปิดส่วนต่างใช้ร่วมกัน ; labor = ส่วนปรับลดค่าแรง (สตางค์), cash = เงินฝากสุทธิที่ลงบัญชีได้ (สตางค์) */
function voucher(
  head: Pick<GlReceipt, "type" | "date" | "no" | "transfers" | "docs" | "smt_batch">, transfers: GlTransfer[], ledger: GlSettle[], labor: number, history: GlExport[],
  bank?: { code: string; name: string },
): { v: GlReceipt; cash: number } {
  const none = { revenue_code: null, diff_under_code: null, diff_over_code: null, n: 1 };
  const { lines, cash } = receiptLines(head.date, [
    // ติดลบ = รับ ตามกติกา kind transfer ของ journalLines ; กลุ่มละแถว เงินรับกับรายการหักจึงไม่หักกลบ
    ...transfers.map((t) => ({ ...none, account_code: t.account_code, account_name: t.account_name, kind: "transfer", settles_by_stm: t.settles_by_stm, amount: -Number(t.amount) })),
    ...ledger,
    { ...none, account_code: null, account_name: null, kind: "deduction", amount: labor / 100 },
  ], bank);
  const dr = sumOf(lines, (l) => l.dr), cr = sumOf(lines, (l) => l.cr);
  const paid = (kind: string) => (0 - sumOf(ledger.filter((g) => g.kind === kind), (g) => g.amount)) / 100;
  const { kind, key } = exportKey(head);
  const v: GlReceipt = {
    ...head, money: sumOf(transfers, (t) => t.amount) / 100, settled: paid("settle"), labor: labor / 100, diff: paid("diff"),
    lines, dr: dr / 100, cr: cr / 100, file: "", reasons: [], hash: glHash(lines), state: "held",
    prev: history.find((h) => h.kind === kind && h.key === key) ?? null,
  };
  const bad = lines.filter((l) => !ACCOUNT_RE.test(l.code) || !GL_CODE.test(l.code));
  if (bad.length) v.reasons.push(`บัญชียังไม่กำหนดหรือไม่ใช่หมวดที่ส่ง GL ได้: ${bad.map((l) => `${l.code || l.name} ${baht(cents(l.dr + l.cr))}`).join(", ")}`);
  if (dr !== cr) v.reasons.push(`Dr รวม ${baht(dr)} ไม่เท่ากับ Cr รวม ${baht(cr)}`);
  if (!lines.length) v.reasons.push("ไม่มียอดที่ลงบัญชีได้");
  v.reasons.push(...holds(transfers, ledger));
  const changed = v.prev && changeReason(v, v.prev);
  if (changed) v.reasons.push(changed);
  return { v, cash };
}

const receiptNo = (r: { receipt_no: string | null }) => r.receipt_no?.trim() ?? "";
/** ใบเสร็จของเงินโอน/ชุดตัดหนี้ "YYYY-MM-DD|เลขที่" ; "" = รอออกใบเสร็จ */
const receiptKey = (r: { receipt_date: string | null; receipt_no: string | null }) => (r.receipt_date ? `${r.receipt_date}|${receiptNo(r)}` : "");
/** ชุดโอนของ SMT "YYYY-MM-DD|batchNo" (รูปแบบเดียวกับ smt_batch) */
const bankLink = (t: GlTransfer) => `${t.transfer_date}|${keyParts(t)[2] ?? "เพิ่มเอง"}`;
const repLink = (r: { rep_no: string | null; rep_scheme: string | null }) => (r.rep_no ? `${r.rep_scheme}|${r.rep_no}` : null);
const batchLink = (b: GlBatch) => b.smt_batch ?? repLink(b) ?? "";
const isBank = (link: string) => /^\d{4}-/.test(link);
/** สิ่งที่ต้องอยู่ใบเสร็จเดียวทั้งก้อน: ชุดโอน (1 ชุดโอน = 1 ใบเสร็จ = 1 บรรทัดเงินฝาก) และเลขที่ REP ของ อปท. */
const linksOf = (t: GlTransfer) => (t.smt_key ? [bankLink(t), repLink(settleRef(t))].filter((k) => k !== null) : []);
const linkText = (link: string) => {
  const [a, b] = link.split("|");
  return isBank(link) ? `ชุดโอน ${formatThaiDate(a)} ${b}` : `REP ${b}`;
};
const periodOf = (b: GlBatch) => stmKey(b as Parameters<typeof stmKey>[0]);
/** เอกสารที่จ่ายเงิน: งวด STM ของ UC หรือเลขที่ REP */
const batchDoc = (b: GlBatch) => repLink(b) ?? `UC|${periodOf(b)}`;
const transferDoc = (t: GlTransfer) => repLink(settleRef(t)) ?? (isUc(t) && t.ref_doc_no ? `UC|${t.ref_doc_no}` : "");

/** ยอดโอนสดต่อชุดโอน รวมทุกแหล่งและทุกแถวสถานะ P (รวมกองทุนที่ไม่ได้นำเข้า) ; ชุดโอนหนึ่งมีเงินได้หลายแหล่ง แหล่งใดดึงไม่ได้จึงตรวจปีงบนั้นไม่ได้ทั้งปี */
export function smtCheck(results: SmtResult[]): SmtCheck {
  const out: SmtCheck = { totals: new Map(), years: new Map() };
  for (const { fy, source, rows = [], error } of results) {
    out.years.set(fy, [out.years.get(fy), error && `${source} ${error}`].filter(Boolean).join(" ; "));
    for (const r of rows) {
      if (r.pmntStts !== "P") continue;
      const link = `${smtIso(r.postingDate)}|${r.batchNo.trim()}`;
      out.totals.set(link, (out.totals.get(link) ?? 0) + cents(r.total));
    }
  }
  return out;
}

function smtReason(link: string, all: GlTransfer[], { totals, years }: SmtCheck): string | null {
  const error = years.get(fiscalYearOf(link)), smt = totals.get(link);
  if (error !== "") return `${linkText(link)} ยังเทียบยอดกับ SMT ไม่ได้ (${error ?? "ยังไม่ได้ดึงข้อมูลปีงบนี้ ให้ส่งออกใหม่"})`;
  if (smt === undefined) return `ไม่พบ${linkText(link)} ใน SMT`;
  const ours = sumOf(all.filter((t) => t.smt_key && bankLink(t) === link), (t) => t.amount);
  return smt === ours ? null : `${linkText(link)} ใน SMT ${baht(smt)} ไม่เท่ากับในระบบ ${baht(ours)} ดึงจาก SMT และจับคู่กองทุนที่หน้าเงินโอนที่ได้รับ`;
}

/** ใบเสร็จเดียว ยังไม่ตรวจใบเสร็จอื่นที่เกี่ยวข้อง ; rows = รายการตัดหนี้ในใบ, links = ชุดโอน/REP ของใบ */
function receiptVoucher(key: string, data: GlReceiptData): { v: GlReceipt; rows: GlSettle[]; links: Set<string> } {
  const { transfers: all, batches, ledger } = data;
  const date = key.slice(0, 10), no = key.slice(11) || null;
  const transfers = all.filter((t) => receiptKey(t) === key);
  const cuts = batches.filter((b) => receiptKey(b) === key);
  const ids = new Set(cuts.map((b) => b.id));
  // settle ที่วันไม่ตรงใบเสร็จรวมไว้ให้เห็นยอด แต่ใบไม่ปล่อยด้วยเหตุผล moved
  const rows = ledger.filter((g) => ids.has(g.batch_id) && (g.kind === "settle" || g.entry_date === date));
  const smtBatches = [...new Set(transfers.flatMap((t) => smtBatch(t) ?? []))];
  const { v, cash } = voucher({
    type: "receipt", date, no, smt_batch: smtBatches.length === 1 ? smtBatches[0] : null,
    transfers: [...new Set(transfers.map(bankLink))].sort().map((k) => k.split("|")),
    docs: [...new Set(transfers.flatMap((t) => t.ref_doc_no ?? []))].sort(),
  }, transfers, rows, sumOf(cuts, (b) => b.deduction), data.history);

  const reasons: string[] = [];
  if (!no) reasons.push("ไม่มีเลขที่ใบเสร็จ");
  const dates = [...new Set([...all, ...batches].filter((r) => no && receiptNo(r) === no).map((r) => r.receipt_date ?? ""))].sort();
  if (dates.length > 1) reasons.push(`เลขที่ใบเสร็จนี้มีหลายวันที่: ${dates.map((d) => formatThaiDate(d)).join(", ")}`);
  if (!transfers.length) reasons.push("ไม่พบเงินโอนของใบเสร็จนี้");
  else if (v.money <= 0) reasons.push(`เงินเข้าสุทธิ ${baht(cents(v.money))} ไม่มากกว่า 0`);
  const foreign = transfers.filter((t) => t.source !== "smt" || !BANK_SOURCES.includes(keyParts(t)[0]));
  if (foreign.length) reasons.push(`เงินที่เพิ่มเองหรือไม่ใช่เงินโอน UC/อปท. จาก SMT ${baht(sumOf(foreign, (t) => t.amount))} ไม่รู้บัญชีเงินฝาก`);

  reasons.push(...data.history.filter((h) => h.smt_batch && smtBatches.includes(h.smt_batch) && h.key !== no).map(reusedReason));
  const edited = [...new Set(transfers.flatMap((t) => (t.smt_key && smtBatch(t) !== bankLink(t) ? `${linkText(smtBatch(t)!)} แก้เป็น ${formatThaiDate(t.transfer_date)}` : [])))];
  if (edited.length) reasons.push(`วันที่โอนไม่ตรงกับ SMT: ${edited.join(", ")} แก้กลับที่หน้าเงินโอนที่ได้รับ`);

  const links = new Set([...transfers.flatMap(linksOf), ...cuts.map(batchLink)]);
  const banks = [...links].filter(isBank);
  if (banks.length > 1) reasons.push(`ใบเสร็จเดียวมีหลายชุดโอน: ${banks.map(linkText).join(", ")}`);
  reasons.push(...banks.flatMap((link) => smtReason(link, all, data.smt) ?? []));
  for (const link of links) {
    const others = all.filter((t) => receiptKey(t) !== key && linksOf(t).includes(link));
    if (others.length) reasons.push(`${linkText(link)} มีเงินอีก ${baht(sumOf(others, (t) => t.amount))} ที่รอออกใบเสร็จหรืออยู่ใบเสร็จอื่น แบ่งยอดต่อใบไม่ได้`);
  }
  const wrong = batches.filter((b) => links.has(batchLink(b)) && receiptKey(b) !== key);
  if (wrong.length) reasons.push(`ชุดตัดหนี้ ${wrong.map((b) => `#${b.id}`).join(", ")} ใช้ใบเสร็จไม่ตรงกับเงินโอน`);
  const moved = [...new Set(rows.filter((g) => g.entry_date !== date).map((g) => g.entry_date))].sort();
  if (moved.length) reasons.push(`รายการตัดหนี้ลงวันที่ ${moved.map((d) => formatThaiDate(d)).join(", ")} ไม่ตรงวันที่ใบเสร็จ (ถูกเลื่อนจากงวดที่ปิด)`);

  // เงินเข้าลูกหนี้ต้องเท่ายอดที่ตัดรายตัว (หลังหักปรับลดค่าแรง) ทีละงวด/REP เพราะถ้าเทียบแค่ยอดรวม ขาดงวดหนึ่งกับเกินอีกงวดจะหักกลบกันหาย
  const gaps = new Map<string, number>();
  const gap = (link: string, period: string | null, c: number) => {
    const name = isBank(link) ? `${period ?? "ไม่มีเลขงวด"} ${linkText(link)}` : linkText(link);
    gaps.set(name, (gaps.get(name) ?? 0) + c);
  };
  for (const t of transfers) if (t.settles_by_stm) gap(repLink(settleRef(t)) ?? bankLink(t), t.ref_doc_no, cents(t.amount));
  for (const b of cuts) gap(batchLink(b), b.smt_batch && periodOf(b), sumOf(rows.filter((g) => g.batch_id === b.id && g.kind === "settle"), (g) => g.amount) + cents(b.deduction));
  const open = [...gaps].filter(([, c]) => c);
  const left = cents(v.money) - cash;
  if (left || open.length)
    reasons.push(`เงินเข้า ${baht(cents(v.money))} ลงเงินฝากได้ ${baht(cash)} ยอดยังไม่ตัดหนี้ ${baht(left)}${open.length ? ` (${open.map(([k, c]) => `${k} ${baht(c)}`).join(", ")})` : ""}`);
  return { v: { ...v, reasons: [...reasons, ...v.reasons] }, rows, links };
}

/** ทุกใบของเดือน และชุดโอนของใบเสร็จทุกใบที่ตรวจ (รวมใบเดือนอื่นที่เกี่ยวข้อง) */
function evaluate(month: string, data: GlReceiptData): { vouchers: GlReceipt[]; banks: Set<string> } {
  const inMonth = (d: string | null) => !!d?.startsWith(month);
  const byId = new Map(data.batches.map((b) => [b.id, b]));
  const cache = new Map<string, ReturnType<typeof receiptVoucher>>();
  const base = (key: string) => {
    const hit = cache.get(key) ?? receiptVoucher(key, data);
    cache.set(key, hit);
    return hit;
  };
  /**
   * เหตุที่ยังลง diff (rows) ไม่ได้: ต้องลงหลังรับเงินครบ ใบเสร็จทุกใบที่เกี่ยวข้อง (keys + ทุกชุดที่ตัดหนี้เดียวกัน) จึงต้องผ่าน ไม่รู้ว่าเกี่ยวกับใบใด = ไม่ปล่อย
   * ใบเสร็จก่อน GL_RECEIPT_START (GL ลงหลักเดิม) และเงินที่รอออกใบเสร็จ (key "") ถือว่าไม่ผ่าน
   */
  const waiting = (rows: GlSettle[], keys: string[], passed: (key: string) => boolean): string[] => {
    const ids = rows.flatMap((g) => [g.batch_id, ...g.debt_batches]);
    const all = new Set([...keys, ...ids.flatMap((id) => byId.get(id) ?? []).map(receiptKey)]);
    const open = [...all].sort().filter((k) => k < GL_RECEIPT_START || !passed(k));
    return [
      ...(rows.some((g) => g.loose) || ids.some((id) => !byId.has(id)) ? ["ส่วนต่างของหนี้ที่มีการตัดแบบไม่ผูกใบเสร็จ ไม่รู้ว่าเกี่ยวกับใบเสร็จใด"] : []),
      ...(open.length ? [`ส่วนต่างต้องรอใบเสร็จที่เกี่ยวข้องผ่านก่อน: ${open.map((k) => (k ? `${k.slice(11) || "ไม่มีเลขที่"} (${formatThaiDate(k)})` : "เงินที่รอออกใบเสร็จ")).join(", ")}`] : []),
    ];
  };
  /** ใบเสร็จรวมเหตุจากใบอื่น: diff ในใบตรวจเฉพาะใบเสร็จของหนี้เดียวกัน ด้วยเหตุของใบนั้นเอง (base) จึงไม่วนกัน */
  const receipt = (key: string): GlReceipt => {
    const { v, rows } = base(key);
    return { ...v, reasons: [...v.reasons, ...waiting(rows.filter((g) => g.kind === "diff"), [], (k) => k === key || !base(k).v.reasons.length)] };
  };

  const keys = new Set([...data.transfers, ...data.batches].filter((r) => inMonth(r.receipt_date)).map(receiptKey));
  const receipts = [...keys].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map(receipt);

  const late = data.ledger.filter((g) => g.kind === "diff" && inMonth(g.entry_date) && g.entry_date !== byId.get(g.batch_id)?.receipt_date);
  const closes = [...new Set(late.map((g) => g.entry_date))].sort().map((date) => {
    const rows = late.filter((g) => g.entry_date === date);
    const { v } = voucher({ type: "close", date, no: null, transfers: [], docs: [], smt_batch: null }, [], rows, 0, data.history);
    // ไฟล์ปิดส่วนต่างต้องผ่านทุกใบเสร็จของเอกสารเดียวกันด้วย (งวด STM/REP) ทั้งที่ตัดแล้วและยังไม่ตัด
    const docs = new Set(rows.flatMap((g) => byId.get(g.batch_id) ?? []).map(batchDoc));
    const related = [...data.batches.filter((b) => docs.has(batchDoc(b))), ...data.transfers.filter((t) => docs.has(transferDoc(t)))].map(receiptKey);
    return { ...v, reasons: [...waiting(rows, related, (k) => !receipt(k).reasons.length), ...v.reasons] };
  });

  // รับเงินที่บันทึกเอง ใบละ (วันที่, เลขที่ใบเสร็จ) ; เงินเข้า = เงินฝากสุทธิ เพราะไม่มีเงินโอน
  const manualKey = (g: GlManual) => `${g.entry_date}|${g.receipt_no ?? ""}`;
  const manuals = [...new Set(data.manual.filter((g) => inMonth(g.entry_date)).map(manualKey))].sort().map((key): GlReceipt => {
    const date = key.slice(0, 10), no = key.slice(11) || null;
    const { v, cash } = voucher({ type: "manual", date, no, transfers: [], docs: [], smt_batch: null }, [], data.manual.filter((g) => manualKey(g) === key), 0, data.history, MANUAL_BANK);
    const dates = no ? [...new Set(data.manual.filter((g) => g.receipt_no === no).map((g) => g.entry_date))].sort() : [];
    return {
      ...v, money: cash / 100,
      reasons: [...(no ? [] : ["ไม่มีเลขที่ใบเสร็จ"]), ...(dates.length > 1 ? [`เลขที่ใบเสร็จนี้มีหลายวันที่: ${dates.map((d) => formatThaiDate(d)).join(", ")}`] : []), ...v.reasons],
    };
  });

  // ตั้งชื่อครบทุกใบรวมใบที่ไม่ปล่อย ชื่อจึงไม่เปลี่ยนเมื่อใบอื่นผ่านภายหลัง ; เทียบแบบไม่แยกตัวพิมพ์เพราะ Windows แตก zip แล้วทับกัน
  const used = new Set<string>();
  const vouchers = [...receipts, ...manuals, ...closes].map((v): GlReceipt => {
    const no = (v.no ?? "").replace(/[^\p{L}\p{M}\p{N}_.]+/gu, "-");
    const name = v.type === "close" ? `gl-close-diff-${v.date}` : `gl-${v.type === "manual" ? "manual-receipt" : "receipt"}-${v.date}-${no}`;
    let file = name;
    for (let i = 2; used.has(file.toLowerCase()); i++) file = `${name}_${i}`;
    used.add(file.toLowerCase());
    return { ...v, file: `${file}.xlsx`, state: exportState(v.prev, !!v.prev && !!changeReason(v, v.prev), v.reasons) };
  });
  return { vouchers, banks: new Set([...cache.values()].flatMap((r) => [...r.links].filter(isBank))) };
}

/** ทุกใบของเดือน YYYY-MM: ใบเสร็จตามวันที่และเลขที่ (รวมใบที่ชุดตัดหนี้อ้างแต่ไม่พบเงินโอน) แล้วไฟล์ปิดส่วนต่างตามวัน */
export const glReceipts = (month: string, data: GlReceiptData): GlReceipt[] => evaluate(month, data).vouchers;

/** ปีงบ พ.ศ. ของวันโอนที่ต้องดึงจาก SMT ก่อนเรียก glReceipts ; ปีที่ไม่ได้ดึง ใบที่เกี่ยวข้องไม่ปล่อย */
export const smtYears = (month: string, data: Omit<GlReceiptData, "smt">): number[] =>
  [...new Set([...evaluate(month, { ...data, smt: smtCheck([]) }).banks].map(fiscalYearOf))].sort();

/** record ของสมุดเงินรับในเดือนที่ไม่มีใบแล้ว (ย้ายวันที่, ยกเลิกการรับ ฯลฯ) ซึ่งอาจนำเข้า GL ไปแล้ว ; ประวัติของสมุดขาย/ทั่วไปอยู่ตารางเดียวกันจึงกรอง kind */
export const missingExports = (month: string, vouchers: GlReceipt[], history: GlExport[]): GlExport[] =>
  history.filter((h) => ["receipt", "diff", "manual"].includes(h.kind) && h.doc_date.startsWith(month) && !vouchers.some((v) => exportKey(v).kind === h.kind && exportKey(v).key === h.key));
