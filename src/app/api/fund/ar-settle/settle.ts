// ตัดลูกหนี้ด้วย STM แบบ manual (/fund/ar-settle) แบบ pure (import แค่ type) ทดสอบด้วย node ได้ตรง (settle.test.mjs) ยอดคิดเป็นสตางค์
// หลัก (ผู้ใช้เลือก 20 พ.ย. 2569): ตัดตามยอดที่ STM จ่าย คงเหลือเก็บไว้รอ STM งวดถัดไป ("รับบางส่วน")
//   ปิดส่วนต่างให้คงเหลือ 0 เฉพาะรายที่ผู้ใช้ติ๊ก (ไม่มีค่าเริ่มต้น ผู้ใช้เลือกข้อ ก. 2 ธ.ค. 2569 ; ติ๊กทีเดียวทุกรายที่ไม่มีคำเตือนได้ bulkClose) ; ตัดเฉพาะบัญชีที่ settles_by_stm
// STM UC ผู้ป่วยใน (การเงิน 1 ธ.ค. 2569): ตัดทีละใบเสร็จของเงินโอน SMT (receiptParts) เฉพาะกองทุนของใบนั้น และแบ่งเงินตามกองทุน (cutPlan) ; เอกสารอื่นตัดทั้งบรรทัด
// STM UC ผู้ป่วยนอก (การเงิน 1 ธ.ค. 2569): เงิน PP (top up) ลงรายได้ 4301020105.223 ไม่ตัดหนี้ใด จึงกันออกจากยอดที่ใช้ตัดของทุกบรรทัด (withPp, payCents)
import type { GridPage } from "@/lib/grid-query";
import type { Entry, PatientType, RefState } from "../ar-sync/ledger";

/** แถวของรายการไฟล์ STM (GET /api/fund/ar-settle) ยอดเป็น string จาก numeric */
export type SettleFileRow = {
  id: string; period_month: string; run_no: number; scheme: string; patient_type: PatientType; doc_no: string; transfer_date: string;
  row_count: number; net_total: string; paid_rows: number; settled_rows: number; settled_amount: string;
  last_receipt_no: string | null; last_receipt_date: string | null;
};
/** แถวของรายการ REP ที่ใช้ตัดได้ (GET /api/fund/ar-settle/rep) หนึ่งแถวต่อเลขที่ REP ; net_total = ค่ารักษารวม (net_nhso ไม่รวม PP ใน net_affiliation) */
export type SettleRepRow = {
  id: string; rep_no: string; scheme: string; rep_type: string; patient_type: PatientType; printed_on: string | null;
  row_count: number; net_total: string; paid_rows: number; settled_rows: number; settled_amount: string;
  last_receipt_no: string | null; last_receipt_date: string | null;
  /** เงินโอน SMT ของ REP (repGate) หรือ done = ตัดครบทุกบรรทัดที่จ่ายแล้วด้วย REP นี้ (มีบรรทัดลงสมุดด้วย REP อื่น = moved) ; transfer_total null = ยังไม่โอน */
  transfer_status: RepGateStatus | "done"; transfer_total: number | null;
};
/**
 * scheme ของ REP ที่ใช้ตัดหนี้รายตัวได้ (ไม่มี STM) -> บัญชีลูกหนี้ที่ตัดได้ ; REP ของ scheme อื่นใช้ดูสถานะเคลมเท่านั้น (ตัดด้วย STM)
 * จำกัดบัญชีตาม scheme ไม่ใช้ settles_by_stm อย่างเดียว กัน REP อปท. ไปตัดหนี้ UC ของ visit เดียวกัน
 */
export const REP_ACCOUNTS: Record<string, string[]> = { LGO: ["1102050102.801", "1102050102.802"] };
// อปท. ไม่มี STM (งานประกันยืนยัน 27 พ.ย. 2569) ; REP ไม่ใช่หลักฐานการได้เงิน จึงตัดได้เฉพาะ REP ที่เงินโอน SMT ของใบนั้นลงรับแล้วและยอดตรง (repGate)
export const REP_SETTLE_ENABLED: boolean = true;
export const REP_DISABLED_MSG = "ตัดลูกหนี้ด้วย REP ยังไม่เปิดใช้";

/** เงินโอน SMT ของ REP (ar_transfer source smt, budgetSource = scheme, ref_doc_no = rep_no, ไม่ยกเลิก) รวมเป็นก้อน ; receipt = ใบเสร็จล่าสุดของแถวที่รับแล้ว ; cancelled_n = แถวของ REP เดียวกันที่ไม่นำมาลงบัญชี (ไม่รวมในช่องอื่น) */
export type RepTransferAgg = {
  n: number; pending_n: number; other_n: number; total: string | number | null;
  receipt_no: string | null; receipt_date: string | null; receipts: number; cancelled_n: number; moved: boolean;
};
export type RepGateStatus = "moved" | "none" | "cancelled" | "pending" | "other_account" | "mismatch" | "ready";
export const REP_GATE_LABEL: Record<RepGateStatus, string> = {
  moved: "มีบรรทัดลงสมุดด้วย REP อื่น",
  none: "ยังไม่โอน", cancelled: "มีรายการไม่ลงบัญชี", pending: "รอออกใบเสร็จ", other_account: "เงินโอนลงบัญชีอื่น", mismatch: "ยอดไม่ตรง", ready: "พร้อมตัด",
};
export type RepGate = {
  status: RepGateStatus; transfer_total: number; rep_total: number; cancelled: number;
  /** ใบเสร็จที่ใช้ตัด (= entry_date) ; หลายใบใช้ใบล่าสุด (receipts > 1) */
  receipt: { receipt_no: string | null; receipt_date: string; receipts: number } | null;
};

/**
 * REP ตัดได้เมื่อ (ก) มีเงินโอน SMT ของ REP และรับแล้วทุกแถว ลงบัญชีลูกหนี้ของ scheme ทุกแถว (other_n = 0 ; งบปีก่อนหรือแก้บัญชีเอง = ตัดซ้ำกับรายได้)
 * (ข) ผลรวมยอดโอนทุกแถว (รวมแถวหักติดลบ) = ค่ารักษา (net_nhso) รวมของ REP ทุกบรรทัด ไม่รวม PP เพราะ PP ไม่อยู่ในเงินโอน SMT ของ อปท. ระดับสตางค์ ; REP อุทธรณ์ที่ย้าย tran_id ไปทำให้ยอด REP เดิมเปลี่ยน = ไม่ตรง
 * (ค) ไม่มีเงินโอนของ REP ที่ไม่นำมาลงบัญชี: ยอดที่เหลืออาจตรง REP พอดีทั้งที่เงินเข้าจริงต่าง และนำกลับมาหลังตัดแล้วสมุดรายวันจะข้ามเงินนั้น (บัญชีลูกหนี้ลงตอนตัดเท่านั้น)
 * (ง) ไม่มีบรรทัดที่ลงสมุดด้วย REP อื่นแล้ว (moved) ตรวจก่อนทุกข้อ: เงินที่รับก่อนย้ายบรรทัดมายอดตรงกันได้ แต่บรรทัดนั้นตัดซ้ำไม่ได้ ปิดส่วนต่างจะลงว่าได้รับต่ำกว่าทั้งที่เงินเข้าแล้ว
 *   REP ที่มีทั้งบรรทัดเดิมและใหม่พักทั้งใบ (การเงินข้อ 16) ; ตัดบางส่วนหรือปิดส่วนต่างหลังตัดด้วย REP เดียวกันไม่นับ
 */
export function repGate(repTotal: string | number, t: RepTransferAgg): RepGate {
  const rep = cents(repTotal), tr = cents(t.total ?? 0);
  const status: RepGateStatus = t.moved ? "moved" : t.cancelled_n ? "cancelled" : !t.n ? "none" : t.pending_n ? "pending" : t.other_n ? "other_account" : tr !== rep ? "mismatch" : "ready";
  return {
    status, transfer_total: tr / 100, rep_total: rep / 100, cancelled: t.cancelled_n,
    receipt: t.receipt_date ? { receipt_no: t.receipt_no, receipt_date: t.receipt_date, receipts: t.receipts } : null,
  };
}

const cancelledReason = (doc: string, n: number) =>
  `เงินโอนของ${doc}มี ${n} รายการที่เลือกไม่นำมาลงบัญชี จึงยังตัดหนี้และปิดส่วนต่างไม่ได้ นำรายการกลับมาที่หน้าเงินโอนที่ได้รับ ถ้า SMT เปลี่ยนเป็นรายการใหม่แล้ว ให้ผู้ดูแลระบบยืนยันรายการที่มาแทน หรือตรวจกับการเงินก่อน`;

/** เหตุที่ตัดไม่ได้ (null = พร้อม) ; fmt = formatBaht ของผู้เรียก (ไฟล์นี้ import ค่าไม่ได้) */
export function repGateReason(g: RepGate, fmt: (n: number) => string): string | null {
  switch (g.status) {
    case "moved":
      return "REP นี้มีบรรทัดที่ลงสมุดไปแล้วด้วย REP อื่น จึงยังตัดหนี้และปิดส่วนต่างไม่ได้ทั้ง REP แม้บางบรรทัดยังไม่เคยตัด การเงินยังไม่กำหนดวิธีลงบัญชี (คำถามข้อ 16) ถ้ายังไม่ได้ลงรับเงิน ให้คงไว้ที่รอออกใบเสร็จ ถ้าลงรับแล้ว ให้ถามหัวหน้าการเงินก่อนแก้";
    case "cancelled": return cancelledReason(" REP นี้", g.cancelled);
    case "none": return "ยังไม่พบเงินโอน SMT ของ REP นี้ ดึงจาก SMT ที่หน้าเงินโอนที่ได้รับ";
    case "pending": return "เงินโอนของ REP นี้รอออกใบเสร็จ ลงรับที่หน้าเงินโอนที่ได้รับก่อน";
    case "other_account": return "เงินโอนของ REP นี้ลงบัญชีอื่นที่ไม่ใช่ลูกหนี้ของสิทธินี้ แก้บัญชีที่หน้าเงินโอนที่ได้รับ";
    case "mismatch": return `ยอดโอน ${fmt(g.transfer_total)} บาท ไม่ตรงยอด REP ไม่รวม PP ${fmt(g.rep_total)} บาท`;
    default: return null;
  }
}
/** หนี้ที่ REP ของ scheme ตัดได้ = บัญชีใน REP_ACCOUNTS เท่านั้น (แทนค่า settles_by_stm ของ DebtRow ที่ planSettle ใช้) */
export const repDebts = (scheme: string, debts: DebtRow[]): DebtRow[] =>
  debts.map((d) => ({ ...d, settles_by_stm: !!d.account_code && (REP_ACCOUNTS[scheme] ?? []).includes(d.account_code) }));
/**
 * STM แบบ csmbs -> หนี้ที่ไฟล์ของ scheme นั้นตัดได้ ; ไฟล์ UC ตัดได้ทุกบัญชี settles_by_stm ยกเว้นบัญชีในตารางนี้และ REP_ACCOUNTS
 * กันไฟล์ของสิทธิหนึ่งไปตัดหนี้อีกสิทธิของ VN/AN เดียวกัน (เช่น STM กทม. ตัด .401 ของกรมบัญชีกลาง)
 *   accounts อย่างเดียว = บัญชีของสิทธินี้ทั้งบัญชี ต้องเปิด settles_by_stm ของบัญชีด้วย (migration)
 *   hipdata = บัญชีที่ใช้ร่วมกับสิทธิอื่น (เช่น .108/.109 เบิกต้นสังกัด): ตัดเฉพาะหนี้ที่แถว set มี hipdata_code นี้ ไม่ดูและห้ามเปิด settles_by_stm ของบัญชี
 *     (หน่วยงานอื่นในบัญชีเดียวกันยังบันทึกรับเงินเอง) ; หนี้ของ hipdata นี้บันทึกรับเงินเองไม่ได้ (stmOnlyHipdata) กันรับซ้ำ
 * scheme อื่นที่ไม่อยู่ในตาราง หรือ accounts ว่าง = ยังไม่กำหนดบัญชี ไม่ตัดหนี้ใด (สถานะ no_scheme) ; เพิ่มหรือแก้กติกาของสิทธิที่นี่ที่เดียว
 */
export const STM_ACCOUNTS: Record<string, { accounts: string[]; hipdata?: string; label?: string }> = {
  OFC: { accounts: ["1102050101.401", "1102050101.402"] },
  BKK: { accounts: ["1102050102.803", "1102050102.804"] },
  BMT: { accounts: ["1102050102.110", "1102050102.111"] },
  // รถไฟ: pttype T1–T6 กลุ่ม AGENCY ตั้งหนี้ OP .108 / IP .109 ร่วมกับเบิกต้นสังกัดอื่น (ผู้ใช้เลือก 3 ธ.ค. 2569)
  SRT: { accounts: ["1102050102.108", "1102050102.109"], hipdata: "SRT", label: "รถไฟ" },
};
const OTHER_SCHEMES = new Set([...Object.values(STM_ACCOUNTS).map((r) => r.accounts), ...Object.values(REP_ACCOUNTS)].flat());
/** กติกาของ scheme ; null = UC (ทุกบัญชี settles_by_stm ยกเว้นของสิทธิอื่น) ; undefined = ยังไม่กำหนด */
const stmRule = (scheme: string) => (scheme === "UCS" ? null : STM_ACCOUNTS[scheme]?.accounts.length ? STM_ACCOUNTS[scheme] : undefined);
/** STM ของ scheme ตัดหนี้นี้ได้ไหม (แทนค่า settles_by_stm ที่ planSettle ใช้) ; ไม่รู้ hipdata_code (undefined) = ไม่ตัดหนี้ของกติกาที่มี hipdata */
export const stmCuts = (scheme: string, d: Pick<DebtRow, "account_code" | "settles_by_stm"> & { hipdata_code?: string | null }) => {
  const rule = stmRule(scheme);
  if (!d.account_code || rule === undefined) return false;
  if (rule === null) return d.settles_by_stm && !OTHER_SCHEMES.has(d.account_code);
  return rule.accounts.includes(d.account_code) && (rule.hipdata ? d.hipdata_code === rule.hipdata : d.settles_by_stm);
};
/** หนี้ที่ STM ของ scheme ตัดได้ ; scheme_unset = สิทธินี้ยังไม่กำหนดบัญชี */
export const stmDebts = (scheme: string, debts: DebtRow[]): DebtRow[] => {
  const unset = stmRule(scheme) === undefined;
  return debts.map((d) => ({ ...d, settles_by_stm: stmCuts(scheme, d), ...(unset && { scheme_unset: true }) }));
};
/** บัญชีที่ไม่ settles_by_stm แต่ STM ตัดหนี้บางสิทธิได้ (กติกาที่มี hipdata) ; เงินโอนที่เพิ่มเองเข้าบัญชีเหล่านี้ไม่ได้ (manualDebtorError) */
export const STM_SHARED_ACCOUNTS: ReadonlySet<string> = new Set(Object.values(STM_ACCOUNTS).flatMap((r) => (r.hipdata ? r.accounts : [])));
/** กองทุน (hipdata_code ของแถว set) ที่หนี้ตัดด้วย STM เท่านั้น -> ชื่อสิทธิ ; บันทึกรับเงินเองไม่ได้ กันรับซ้ำกับ STM */
export const STM_ONLY_HIPDATA: Record<string, string> = Object.fromEntries(
  Object.values(STM_ACCOUNTS).flatMap((r) => (r.hipdata ? [[r.hipdata, r.label ?? r.hipdata]] : [])),
);
/** ข้อความเมื่อบันทึกรับเงินเองกับหนี้ของ STM_ONLY_HIPDATA (null = รับได้) */
export const stmOnlyText = (hipdata: string | null | undefined) =>
  hipdata && STM_ONLY_HIPDATA[hipdata] ? `หนี้สิทธิ${STM_ONLY_HIPDATA[hipdata]}ตัดด้วย STM ที่หน้าตัดลูกหนี้` : null;
export type SettleCounts = { settle: number; diff: number; settle_amount: number; diff_amount: number; shifted: number; skipped: number };
export type SettleBatch = {
  id: string; receipt_date: string; receipt_no: string | null; settled_by: string; settled_at: string; counts: Partial<SettleCounts>;
  /** UC ผู้ป่วยใน: กองทุนที่ชุดนี้ตัด (null = ตัดทั้งบรรทัด) และส่วนปรับลดค่าแรงของไฟล์ที่ชุดนี้รับ */
  settle_keys?: string[] | null; deduction?: string | number;
};
/** ผลของ POST /api/fund/ar-settle */
export type SettleResult = SettleCounts & { batch_id: string };
export type SettleSummary = {
  /** เอกสารที่ใช้ตัด: stm = ไฟล์ STM (file.id = stm_file.id) / rep = เลขที่ REP (file.id = doc_no = rep_no) */
  doc: "stm" | "rep";
  file: Pick<SettleFileRow, "id" | "scheme" | "patient_type" | "doc_no" | "period_month" | "run_no" | "transfer_date" | "net_total"> & { deduction?: string | number };
  /** วันแรกของงวดที่ยังเปิด (null = ยังไม่เคยปิดงวด) วันใบเสร็จก่อนนี้จะถูกเลื่อนเป็นวันนี้ */
  open_from: string | null;
  groups: Record<SettleGroup, { n: number; paid: number; balance: number }>;
  /** รับชำระทุกรายที่จับคู่ได้ ; ปิดส่วนต่างเฉพาะรายที่ผู้ใช้ติ๊ก (ไม่มีค่าเริ่มต้น ผู้ใช้เลือกข้อ ก. 2 ธ.ค. 2569) จึงไม่อยู่ในนี้ */
  plan: { settle_n: number; settle_amount: number };
  /** รายที่ตัวเลือกติ๊กทุกรายจะติ๊ก ทั้งเอกสาร/ใบเสร็จ และจำนวนรายที่ไม่ติ๊กให้ (bulkClose) */
  bulk: BulkSummary;
  /** รายที่มีส่วนต่างแต่ปิดไม่ได้ (LOCKED_NOTE) และคงเหลือรวมหลังตัด */
  locked: { n: number; amount: number };
  /** ลายนิ้วมือของแผนทั้งเอกสาร/ใบเสร็จ (fingerprint.ts) ส่งกลับตอนยืนยัน */
  fingerprint: string;
  batches: SettleBatch[];
  /** ใบเสร็จของเงินโอน SMT งวดเดียวกัน (ar_transfer ที่ลงรับแล้ว ต้น refDocNo = period) ใช้เป็นค่าเริ่มต้น ; null = ไม่พบหรือมีหลายใบ */
  transfer_receipt?: { period: string; receipt_no: string; receipt_date: string } | null;
  /** doc rep: เงื่อนไขเงินโอน SMT ของ REP + ใบเสร็จที่ใช้ตัด (ไม่ให้แก้) */
  rep_gate?: RepGate;
  /** คำขอที่ได้ตัวอย่างนี้ (?load= ส่งกลับตามเดิม) ให้หน้าเทียบว่าเป็นผลของคำขอล่าสุด (isCurrentView) */
  load: string | null;
  /** STM UC ผู้ป่วยใน: ใบเสร็จของไฟล์ (ว่าง = ไฟล์ไม่มียอดส่วนปกติ) และใบที่ตัวอย่างนี้แสดง (undefined เมื่อ receipts ว่าง) */
  receipts?: ReceiptPart[];
  receipt?: ReceiptPart;
  cut?: CutSummary;
  /** STM UC ผู้ป่วยนอก: กระทบยอดจ่ายของไฟล์กับยอดที่ใช้ตัดหนี้ (ppTotals) */
  pp?: PpTotals;
};
export type SettlePreviewPage = GridPage<PreviewRow> & { summary: SettleSummary };

/** บรรทัด STM ของไฟล์ (SQL S2) vn/an จาก stm_row หรือ rep_row ด้วย tran_id ; done = ลง ar_ledger แล้ว ; REP: id = tran_id, paid_total = net_nhso (ไม่รวม PP) */
export type StmLine = {
  id: string; patient_type: PatientType; rep_no: string; tran_id: string | null; hn: string | null;
  vn: string | null; an: string | null; paid_total: string | number; done: boolean;
  /** ส่วนของ paid_total ที่ให้หนี้ CR ก่อน (UC IP: ค่าพาหนะ AE → .217 ; UC OP: HC + HC_DRUG + INST + AE + AE_DRUG → .216 "<debt_id>:CR") ; ไม่มี = แบ่งตามคงเหลือ */
  cr_paid?: string | number | null;
  /** ใช้กับ UC ผู้ป่วยในเท่านั้น: ส่วนของไฟล์, ยอดรายกองทุน, กองทุนที่ตัดแล้ว ("" = แถว settle แบบเดิม ตัดแล้วทั้งบรรทัด) */
  section?: string; fund_amounts?: Record<string, string | number> | null; done_keys?: string[];
  /** ยอดในแถว REP (tran_id + scheme): DMIS = cataract + workload (ค่าภาระงาน) + catinst (เลนส์) */
  has_rep?: boolean; cataract?: string | number | null; workload?: string | number | null; catinst?: string | number | null; inst_rep?: string | number | null;
  /** UC ผู้ป่วยนอก (withPp): เงิน PP ในยอดจ่าย ; ไม่มี = เอกสารที่ไม่กัน PP ; settled = ยอดที่ตัดด้วยบรรทัดนี้ไปแล้ว */
  pp?: string | number; settled?: string | number | null;
};
/** หนี้ของ VN/AN (SQL S3) balance = บาท รวมทุก source ของหนี้ (HOSxP + stm + manual) ; touched = มีแถวจาก source อื่น (ตัดหรือปรับด้วยมือ) ; settled = ตัดหรือปิดส่วนต่างแล้ว ; owed = ยอดที่ควรได้ไม่รวมแถวที่ settled นับ ; manual = ผลรวมเฉพาะแถวปรับด้วยมือที่ลดหนี้ (ไม่หักกับแถวที่เพิ่ม) < 0 = เคยปรับลด */
export type DebtRow = Omit<RefState, "balance" | "cancelled"> & {
  settles_by_stm: boolean; balance: string | number; owed: string | number; manual: string | number;
  /** HOSxP ยกเลิกใบ / ar-sync กลับรายการเพราะ admit (DEBTS_SQL ; ไม่ส่ง = false จึงยังล็อก) ใช้กับ explainedZero */
  cancelled?: boolean; admit_reversed?: boolean;
  /** บัญชีส่วนต่างของ account_code (ar_account) ; ปิดส่วนต่างต้องมีบัญชีของฝั่งที่ลง (closeBlock) ; ไม่ส่ง = ไม่ตรวจ (เทสต์เก่า) */
  diff_under_code?: string | null; diff_over_code?: string | null;
  /** STM ของสิทธินี้ยังไม่กำหนดบัญชีลูกหนี้ (stmDebts) */
  scheme_unset?: boolean;
};
/** หนี้ใน REP งวดนี้ที่ STM ไม่จ่าย (SQL S4) */
export type MissingRow = { tran_id: string; rep_no: string; hn: string | null; vn?: string | null; an?: string | null; ref: string; account_code: string | null; balance: string | number };
export type SettleEntry = Omit<Entry, "source" | "kind" | "hospmain_type"> & {
  source: "stm"; kind: "settle" | "diff"; stm_row_id: string;
  /** กองทุนที่แถว settle นี้ตัด (UC ผู้ป่วยใน) ; ไม่มี = ตัดทั้งบรรทัด */
  settle_key?: string;
};

/** ก ตรงยอด / ข มีส่วนต่าง / พักไว้ / ค ไม่พบหนี้ที่ตัดได้ / มีแต่เงิน PP (UC ผู้ป่วยนอกเท่านั้น) / ง REP งวดนี้ STM ไม่จ่าย / ตัดแล้ว */
export const SETTLE_GROUPS = ["match", "diff", "held", "none", "pp", "missing", "done"] as const;
export type SettleGroup = (typeof SETTLE_GROUPS)[number];
export const GROUP_LABEL: Record<SettleGroup, string> = {
  match: "ตรงยอด", diff: "มีส่วนต่าง", held: "พักไว้", none: "ไม่พบหนี้ที่ตัดได้", pp: "มีแต่เงิน PP", missing: "REP งวดนี้ STM ไม่จ่าย", done: "ตัดแล้ว",
};
/** เหตุที่พัก (ทั้งรายของใบเสร็จหรือเอกสารนั้น ไม่ลงแถวใด) ; hold_closed ใช้กับเอกสารทุกแบบ hold_adjusted ก็เช่นกัน ; hold_dss = บรรทัด D1 ของ STM UC ; ที่เหลือเฉพาะ STM UC ผู้ป่วยใน */
const HOLD_LABEL = {
  hold_closed: "หนี้เป็น 0 ก่อนตัด", hold_adjusted: "มีหนี้ที่ปรับลดด้วยมือ", hold_dss: "เงินโอนทาง DSS",
  hold_transfer: "ยังไม่พบเงินโอน", hold_appeal: "อุทธรณ์/เรียกคืน", hold_account: "หนี้อยู่บัญชีสิทธิอื่น", hold_recall: "มีเงินเรียกคืน", hold_fund: "ยอดรายกองทุนไม่ครบ",
  hold_main: "ไม่พบหนี้หลัก", hold_rep: "ไม่พบ REP", hold_dmis: "โรคเฉพาะไม่ตรง REP", hold_inst: "อุปกรณ์ไม่ตรง REP", hold_no_lens: "ไม่มีหนี้เลนส์",
  hold_lens_over: "ค่าเลนส์เกินหนี้เลนส์", hold_lens_admin: "หนี้เลนส์ต้องให้ผู้ดูแลแก้", hold_inst_lens: "อุปกรณ์ไม่เท่าหนี้เลนส์",
} as const;
export type HoldStatus = keyof typeof HOLD_LABEL;
export const APPEAL_REASON = "ส่วนอุทธรณ์/เรียกคืนยังตัดรายตัวไม่ได้ รอวิธีลงบัญชีจากการเงิน";
/** เหตุที่พักหรือต้องตรวจ และวิธีแก้ (ตาราง modal รายละเอียดและ Excel) ; "ดึงใหม่" ใช้ได้เฉพาะรายที่ยังไม่ตัด : hold_closed (รวมที่ปรับด้วยมือ) และ hold_no_lens, hold_lens_over (ยังไม่ปรับด้วยมือด้วย) */
export const HOLD_REASON: Partial<Record<SettleStatus, string>> & Record<HoldStatus, string> = {
  hold_closed: "หนี้ที่เอกสารนี้ตัดได้เป็น 0 และยังไม่เคยตัด จึงยังตัดหนี้และปิดส่วนต่างไม่ได้ ถ้าตัดตอนนี้แล้วหนี้เดิมกลับมาหรือมีใบใหม่ หนี้จะค้างทั้งที่รับเงินแล้ว ผู้ป่วยใน: ตรวจใน HOSxP ถ้าต้องมีหนี้ ให้ล็อกรายการหรือแก้ข้อมูล แล้วกด \"ดึงใหม่\" ที่หน้าลูกหนี้ตามผังบัญชีก่อนตัด ถ้าไม่ควรมีหนี้หรือเคยปรับด้วยมือ ให้ถามหัวหน้าการเงินก่อน ผู้ป่วยนอก: ตรวจใบที่ยกเลิก ใบใหม่ที่ออกแทน และการ admit แล้วถามการเงิน (คำถามข้อ 20) ห้ามปรับหนี้เพื่อให้ตัดได้",
  hold_adjusted: "มีหนี้ของรายนี้ที่เคยปรับลดด้วยมือ และเงินรอบนี้อาจเป็นของส่วนที่ปรับลด เพราะจะลงหนี้ที่ปรับลดซึ่งคงเหลือเป็น 0 หรือติดลบหรือไม่มียอดที่ควรได้ หรือทำให้หนี้ติดลบ หรือเป็นเงินค่าพาหนะ/อุปกรณ์ที่จะลงหนี้หลักแทนหนี้ย่อยที่ปรับลด จึงยังตัดหนี้และปิดส่วนต่างของรายนี้ไม่ได้ ตรวจทุกหนี้ของ VN/AN นี้ รวมหนี้ที่เอกสารนี้ตัดไม่ได้ ตรวจคำขอปรับปรุงเดิมกับ HOSxP และเอกสารจ่ายเงิน แล้วถามหัวหน้าการเงิน ห้ามปรับหนี้เพียงเพื่อให้ตัดได้",
  mixed: "มีหนี้ที่ติดลบและหนี้ที่ยังค้างอยู่ในรายเดียวกัน แม้คงเหลือรวมอาจเป็น 0 ดูคงเหลือของแต่ละหนี้ แล้วให้การเงินตรวจ ห้ามปรับหนี้เพื่อให้ยอดเป็น 0",
  hold_transfer: "บรรทัดนี้อยู่นอกส่วนปกติของไฟล์และยังไม่พบเงินโอน จึงยังตัดหนี้และปิดส่วนต่างของรายนี้ไม่ได้",
  hold_appeal: APPEAL_REASON,
  hold_dss: "เงินผู้ประกันตนคนพิการ (D1) สปสช. โอนแยกทาง DSS ไม่อยู่ในใบเสร็จของเงิน UC จึงใช้ไฟล์นี้ตัดหนี้ไม่ได้ บันทึกรับเงินตามใบเสร็จของเงิน DSS ที่หน้าลูกหนี้ตามผังบัญชี",
  hold_account: "หนี้ของ AN นี้อยู่บัญชีของสิทธิอื่น เงิน UC ผู้ป่วยในตัดได้เฉพาะ 1102050101.202 (หนี้หลัก) และ .217 (ค่าพาหนะ/เลนส์) ตรวจสิทธิของ AN นี้กับ REP แล้วแจ้งผู้ดูแล",
  hold_recall: "บรรทัดนี้มียอดติดลบ คือเงินที่ สปสช. เรียกคืน ยังตัดรายตัวไม่ได้ รอวิธีลงบัญชีจากการเงิน",
  hold_fund: "ผลรวมรายกองทุนไม่เท่ายอดที่ STM จ่าย ตรวจไฟล์ STM แล้วแจ้งผู้ดูแล",
  hold_main: "ไม่พบหนี้หลักของ AN นี้ในบัญชี 1102050101.202 ที่ตัดด้วย STM ได้ แจ้งผู้ดูแล",
  hold_rep: "AN นี้มีโรคเฉพาะ (DMIS) หรืออวัยวะเทียม/อุปกรณ์ที่ไม่พบ REP จึงแยกค่าเลนส์ไม่ได้ นำเข้า REP ก่อนตัดใบใดๆ ของ AN นี้",
  hold_dmis: "ยอดโรคเฉพาะ (DMIS) ใน STM ไม่เท่ากับต้อกระจก + ค่าภาระงาน + ค่าเลนส์ใน REP นำเข้า REP ล่าสุด ถ้ายังไม่ตรงให้แจ้งผู้ดูแล",
  hold_inst: "ยอดอวัยวะเทียม/อุปกรณ์ใน STM ไม่เท่ากับใน REP นำเข้า REP ล่าสุด ถ้ายังไม่ตรงให้แจ้งผู้ดูแล",
  hold_no_lens: "REP จ่ายค่าเลนส์ แต่ AN นี้ไม่มีหนี้เลนส์ ตรวจรายการเลนส์ใน HOSxP ถ้ามีครบแล้วให้กด \"ดึงใหม่\" ที่หน้าลูกหนี้ตามผังบัญชีก่อนตัด",
  hold_lens_over: "REP จ่ายค่าเลนส์มากกว่าหนี้เลนส์คงเหลือ ตรวจรายการเลนส์ใน HOSxP ถ้าแก้แล้วให้กด \"ดึงใหม่\" ที่หน้าลูกหนี้ตามผังบัญชีก่อนตัด",
  hold_lens_admin: "REP จ่ายค่าเลนส์ แต่หนี้เลนส์ไม่มีหรือไม่พอ และ AN นี้ตัดหรือปรับหนี้ไปแล้ว ระบบจึงแยกหนี้เลนส์ให้ไม่ได้ แจ้งผู้ดูแล",
  hold_inst_lens: "ยอดอวัยวะเทียม/อุปกรณ์ที่จ่ายไม่เท่าหนี้เลนส์คงเหลือ จึงระบุไม่ได้ว่าเป็นค่าเลนส์ ตรวจรายการเลนส์ใน HOSxP กับ REP แล้วแจ้งผู้ดูแล",
};
/** เหตุที่ไม่ติ๊กปิดยอดที่รับเกินให้ (closeWarn) ผู้ใช้ติ๊กเองได้หลังตรวจ ยกเว้น gone/empty/mixed ของ OP (isLocked) และทุกแถวที่คงเหลือรวม 0 */
export const CLOSE_WARN = {
  gone: "ไม่ติ๊กปิดส่วนต่างให้ เพราะมีหนี้ที่ยอดที่ควรได้เป็น 0 หรือติดลบ อาจเพราะใบถูกยกเลิก admit ปลดล็อก หรือปรับด้วยมือ เงินนี้อาจเป็นของหนี้หรือใบที่ยังไม่เข้าสมุด ถ้าปิดก่อน หนี้ใหม่จะค้างทั้งที่รับเงินแล้วและย้อนไม่ได้ ตรวจใบเดิม ใบใหม่ และการ admit แล้วถามการเงินก่อนติ๊ก",
  empty: "ไม่ติ๊กปิดส่วนต่างให้ เพราะมีหนี้ติดลบ และหนี้นั้นหรือหนี้อื่นที่เงินนี้อาจเป็นของมันไม่มียอดที่ควรได้ แม้ยอดที่ควรได้รวมของใบหรือ AN ยังเป็นบวก เงินนี้อาจเป็นของหนี้ที่ยังไม่เข้าสมุด ถ้าปิดก่อน หนี้ใหม่จะค้างทั้งที่รับเงินแล้วและย้อนไม่ได้ ตรวจหนี้หลัก หนี้ย่อย และ HOSxP แล้วถามการเงินก่อนติ๊ก",
  mixed: "ไม่ติ๊กปิดส่วนต่างให้ เพราะมีทั้งหนี้ที่ติดลบและหนี้ที่ยังค้าง ถ้าปิด ระบบจะล้างหนี้ที่ยังค้างเป็นได้รับต่ำกว่าด้วย (ยกเว้นหนี้เลนส์ที่รออุทธรณ์) และย้อนไม่ได้ ตรวจคงเหลือของแต่ละหนี้กับเอกสารจ่ายเงิน แล้วถามการเงินก่อนติ๊ก",
  left: "ไม่ติ๊กปิดส่วนต่างให้ เพราะหนี้ติดลบอยู่ก่อนแล้ว และยืนยันไม่ได้ว่าเป็นเงินที่รับเกินของใบเสร็จก่อนหน้าในไฟล์นี้เท่านั้น เงินนี้อาจเป็นของหนี้หรือใบที่ยังไม่เข้าสมุด ตรวจใบเดิม ใบใหม่ และการ admit แล้วถามการเงินก่อนติ๊ก เพราะปิดแล้วย้อนไม่ได้",
} as const;
export type CloseWarn = keyof typeof CLOSE_WARN;
/**
 * OP ที่ทุกหนี้ของ VN ซึ่งยอดที่ควรได้ ≤ 0 รู้เหตุ: ปรับลดด้วยมือ (manual < 0) หรือ ar-sync กลับรายการเพราะ admit และไม่มีใบใดที่ HOSxP ยกเลิก
 * ใบค้างหลัง admit และใบที่เหลือค่าบริการ 50 บาทปรับเป็น 0 ได้ (การเงิน 3 ธ.ค. 2569 ข้อ 1) เงินจึงไม่ใช่ของใบแทน ; ใบที่ยกเลิกอาจมีใบแทนที่ยังไม่เข้าสมุด จึงไม่นับ
 */
const explainedZero = (item: Item) => !item.all.some((d) => d.cancelled) && item.all.every((d) => d.owed > 0 || d.manual < 0 || !!d.admit_reversed);
/**
 * OP ปิดไม่ได้: gone/empty ที่ไม่ใช่ explainedZero (แยกใบแทนกับรับเกินจริงไม่ได้ ปิดไปแล้วใบแทนจะค้างทั้งที่รับเงินแล้ว) ; explainedZero ปิดได้หลังติ๊กเองพร้อมคำเตือนแบบ IP
 * และ mixed ทุกกรณี (ปิดแล้วล้างหนี้ที่ยังค้างด้วย) ; แถวที่คงเหลือรวม 0 ปิดไม่ได้ทั้ง OP และ IP
 */
const isLocked = (item: Item, warn: CloseWarn | undefined, mixed: boolean) => item.pt === "OP" && !!warn && warn !== "left" && (mixed || warn === "mixed" || !explainedZero(item));
export const LOCK_REASON = {
  gone: "มีใบลูกหนี้หรือ AN ที่ยอดที่ควรได้รวมหนี้ย่อยเป็น 0 หรือติดลบ",
  empty: "มีหนี้ติดลบ และหนี้นั้นหรือหนี้อื่นที่เงินนี้อาจเป็นของมันไม่มียอดที่ควรได้ แม้ยอดที่ควรได้รวมของใบยังเป็นบวก",
  mixed: "มีทั้งหนี้ที่ติดลบและหนี้ที่ยังค้าง",
} as const;
export const CLOSE_LOCKED = "ยังปิดส่วนต่างไม่ได้ เพราะมีใบที่ HOSxP ยกเลิก มีหนี้ที่ยอดที่ควรได้เป็น 0 หรือติดลบโดยไม่ได้มาจากการปรับลดด้วยมือหรือการ admit หรือมีทั้งหนี้ที่ติดลบและหนี้ที่ยังค้าง จึงอาจมีใบแทนที่ยังไม่เข้าสมุดหรือล้างหนี้ที่ยังค้าง เงินที่รับลงสมุดได้ แต่ยอดที่เกินจะแสดงติดลบ แม้เป็นการรับเกินจริง ตรวจใบเดิม ใบแทน และการ admit แล้วแจ้งการเงินพร้อม VN และยอดตามช่องทางที่กำหนด ห้ามปรับหนี้เพื่อให้ยอดเป็น 0";
export const MIXED_LOCKED = "ปิดส่วนต่างไม่ได้ เพราะอาจล้างหนี้ที่ยังค้างและย้อนไม่ได้ เงินที่รับลงสมุดได้ ตรวจคงเหลือของแต่ละหนี้กับเอกสารจ่ายเงินและ HOSxP แล้วแจ้งการเงินพร้อม VN/AN และยอดตามช่องทางที่กำหนด ห้ามปรับหนี้เพื่อให้ยอดเป็น 0";
/** ท้ายตัวอย่าง: รวมรายที่ปิดไม่ได้ทุกเหตุ (เหตุของแต่ละราย = closeWarnText) */
export const LOCKED_NOTE = "ยังปิดส่วนต่างไม่ได้ เงินที่รับลงสมุดได้ แต่ยอดที่ขาดยังค้างเป็นหนี้ และยอดที่เกินจะแสดงติดลบ แม้เป็นการรับเกินจริง จนกว่าการเงินจะกำหนดวิธีแก้หรือบัญชีส่วนต่าง ดูเหตุผลและสิ่งที่ต้องตรวจในช่องปิดส่วนต่างหรือรายละเอียดของแต่ละราย แล้วแจ้งการเงินตามช่องทางที่กำหนด ห้ามปรับหนี้เพื่อให้ยอดเป็น 0";
/** ข้อความของแถวที่มี close_warn (undefined = ไม่มี) */
export const closeWarnText = ({ patient_type, closable, close_warn: w, close_block }: Pick<PreviewRow, "patient_type" | "closable" | "close_warn" | "close_block">) =>
  close_block ?? (w && (closable || w === "left" ? CLOSE_WARN[w] : `${LOCK_REASON[w]} ${patient_type === "OP" && w !== "mixed" ? CLOSE_LOCKED : MIXED_LOCKED}`));
export const STATUS_LABEL = {
  ...HOLD_LABEL,
  match: "ตรงยอด", under: "ได้รับต่ำกว่า", over: "ได้รับสูงกว่า", mixed: "ขาด/เกินคนละหนี้", recall: "ถูกเรียกคืน",
  no_ref: "ไม่พบ VN/AN", no_debt: "ยังไม่ลงสมุด", not_stm: "บัญชีที่ STM นี้ไม่ตัด", no_scheme: "ยังไม่กำหนดบัญชีของสิทธินี้", no_account: "ยังไม่ระบุบัญชี", zero: "จ่าย 0", pp: "เงิน PP ไม่ใช้ตัดหนี้",
  missing: "STM ไม่จ่าย", settled: "ตัดครบ", partial: "รับบางส่วน",
} as const;
export type SettleStatus = keyof typeof STATUS_LABEL;

/** แถว diff ที่จะลงเมื่อปิดส่วนต่าง แยกได้รับสูงกว่า (amount บวก) กับได้รับต่ำกว่า = ล้างหนี้ที่ยังค้าง (amount ลบ) ; n = จำนวนแถว (หนี้) */
export type CloseParts = Record<"over" | "under", { n: number; amount: number }>;

/** หนึ่งแถวต่อหนี้ของ VN/AN (รวมทุกบรรทัด STM ของรายนั้นในไฟล์) ยอดเป็นบาท */
export type PreviewRow = {
  key: string; // "OP:<vn>" | "IP:<an>" ; บรรทัดที่ไม่มี VN/AN = "row:<stm_row id>"
  patient_type: PatientType;
  ref: string | null; // VN หรือ AN
  hn: string | null;
  rep_no: string | null;
  tran_id: string | null;
  lines: number;
  group: SettleGroup;
  status: SettleStatus;
  account_code: string | null;
  /** หนี้คงเหลือตอนนี้ (บัญชีที่ตัดได้ ; ค = ทุกบัญชี) null = ไม่มีหนี้ */
  balance: number | null;
  /** ยอด STM ที่ยังไม่ได้ตัด (ตัดแล้ว = ยอดที่ตัดไปแล้วไม่นับ) null = ง ; UC ผู้ป่วยนอก = หลังกัน PP */
  paid: number | null;
  /** UC ผู้ป่วยนอก: เงิน PP ที่กันไว้ไม่ตัดหนี้ (ไม่มี = เอกสารที่ไม่กัน PP) */
  pp?: number;
  /** คงเหลือหลังตัดรอบนี้ (ก/ข/ตัดแล้ว) */
  remaining: number | null;
  /** เอกสารนี้มีเงินที่ สปสช. เรียกคืนของรายนี้ (isRecall) ทั้งที่ยังไม่ตัดและตัดแล้ว แม้ปนกับเงินรับ */
  recalled?: true;
  /** ติ๊กปิดส่วนต่างได้ */
  closable: boolean;
  /** false เสมอ: ไม่มีรายใดปิดส่วนต่างโดยไม่ได้ติ๊ก (ผู้ใช้เลือกข้อ ก. 2 ธ.ค. 2569) ; คงไว้ให้ลายนิ้วมือของแท็บเก่าที่เคยติ๊กให้ไม่ตรง */
  close_default: false;
  /** ยอดสุทธิของแถว diff ถ้าปิดส่วนต่าง (ลบ = ได้รับต่ำกว่า) */
  close_amount: number;
  /** แถว diff ถ้าปิดส่วนต่าง (เฉพาะแถวที่ปิดได้) */
  close_parts?: CloseParts;
  /** ต้องตรวจก่อนปิด (closable, CLOSE_WARN) หรือยังปิดไม่ได้ (ไม่ closable, LOCK_REASON + CLOSE_LOCKED/MIXED_LOCKED) ; ไม่อยู่ในช่องติ๊กทุกราย */
  close_warn?: CloseWarn;
  /** ปิดไม่ได้เพราะบัญชียังไม่กำหนดบัญชีส่วนต่างของฝั่งที่ต้องลง (closeBlock) ; closable = false */
  close_block?: string;
  /** คงเหลือหลังตัดรอบนี้ของแต่ละหนี้ (UC ผู้ป่วยใน ; เอกสารอื่นเฉพาะเมื่อมีทั้งหนี้ที่ติดลบและหนี้ที่ยังค้าง) ; UC ผู้ป่วยใน: กองทุน/ส่วนที่ยังไม่ตัดหลังรอบนี้ (ต้องว่างจึงปิดส่วนต่างได้) */
  refs?: { ref: string; remaining: number }[];
  waiting?: string[];
  /** UC ผู้ป่วยใน: ใบเสร็จของตัวอย่างที่แถวนี้อยู่ (null = ส่วนที่ยังไม่พบเงินโอน) modal รายละเอียดใช้ใบนี้ */
  smt_batch?: string | null;
};

const cents = (v: string | number) => Math.round(Number(v) * 100);
const baht = (c: number) => (c / 100).toFixed(2);
const sumOf = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
const keyOf = (pt: PatientType, l: { vn?: string | null; an?: string | null }) => {
  const id = pt === "OP" ? l.vn : l.an;
  return id ? `${pt}:${id}` : null;
};
/** key ของแถวตัวอย่างที่บรรทัด STM/REP นี้อยู่ (PreviewRow.key) */
export const lineKey = (l: StmLine) => keyOf(l.patient_type, l) ?? `row:${l.id}`;
/** key ของหนี้ (หนึ่ง VN/AN มีได้หลายหนี้) */
export const debtKey = (d: DebtRow) => keyOf(d.patient_type, d);

type Debt = Omit<DebtRow, "balance" | "owed" | "manual"> & { balance: number; owed: number; manual: number };
type Item = { key: string; pt: PatientType; ref: string | null; lines: StmLine[]; all: Debt[]; debts: Debt[] };

/** เงิน PP fee schedule ของ UC ผู้ป่วยนอก ; ตัดสินจากไฟล์ ไม่ใช่จากการมี key เพราะเอกสารอื่นไม่กัน */
export const withPp = (file: { scheme: string; patient_type: string }, lines: StmLine[]): StmLine[] =>
  file.scheme === "UCS" && file.patient_type === "OP" ? lines.map((l) => ({ ...l, pp: l.fund_amounts?.PP ?? 0 })) : lines;
/** ยอดของบรรทัดที่ใช้ตัดหนี้ (สตางค์) = ยอดจ่าย − PP ; PP ติดลบ (เรียกคืน) หักออกเหมือนกัน */
const payCents = (l: StmLine) => cents(l.paid_total) - cents(l.pp ?? 0);
/** PP ที่กันไว้ (สตางค์) ; บรรทัดที่ตัดรวม PP ไปก่อนมีกติกานี้ไม่นับ */
const ppCents = (l: StmLine) => (l.done && cents(l.settled ?? 0) !== payCents(l) ? 0 : cents(l.pp ?? 0));

/** หนี้ที่ค่าบริการ PP ยังปนอยู่: VN ที่มีแต่เงิน PP ล้างยอดที่เหลือเป็นส่วนต่างได้เฉพาะบัญชีนี้ (การเงิน 1 ธ.ค. 2569: Dr 4301020105.258) */
export const PP_ACCOUNT = "1102050101.216";
export const PP_CLOSE_NOTE = `ปิดเป็นส่วนต่างทั้งยอดคงเหลือของหนี้ ${PP_ACCOUNT} ไม่ใช่รับเงิน PP ตรวจก่อนว่าไม่มีเงินส่วนอื่นของ VN นี้ที่อาจมาในไฟล์อื่น`;
/** VN มีแต่เงิน PP และยังไม่เคยรับชำระด้วยบรรทัดเหล่านี้ ; ไม่ใช้ done เพราะแถว diff ที่ปิดแล้วอ้างบรรทัด PP ทำให้ done เป็นจริง แล้วหนี้บัญชีอื่นของ VN จะปิดตามได้ */
const isPpOnly = (item: Item) => item.lines.every((l) => payCents(l) === 0 && !cents(l.settled ?? 0)) && item.lines.some((l) => cents(l.pp ?? 0));
/** หนี้ที่ลง diff เมื่อปิดส่วนต่าง (ตัดทั้งบรรทัด ; balance หลังตัด) */
const closingDebts = (item: Item) => item.debts.filter((d) => (isPpOnly(item) ? d.account_code === PP_ACCOUNT && d.balance > 0 : d.balance !== 0));

/** เงินผู้ประกันตนคนพิการ (D1): สปสช. โอนแยกทาง SMT แหล่ง DSS ไม่เคยอยู่ในเงินโอน UC ของไฟล์ (ตรวจ 9 ไฟล์ 23 ธ.ค. 2569) จึงตัดหนี้ใดด้วยไฟล์นี้ไม่ได้ */
const isDss = (l: StmLine) => !!l.section?.startsWith("d1_");

/** ยอดจ่ายทั้งไฟล์ที่โอนทาง UC (ไม่รวม D1) = ใช้ตัดหนี้ (รวมที่ตัดแล้วและยังไม่พบหนี้) + PP ที่กันไว้ (บาท) ; undefined = เอกสารที่ไม่กัน PP */
export type PpTotals = { paid: number; debt: number; pp: number };
export function ppTotals(all: StmLine[]): PpTotals | undefined {
  const lines = all.filter((l) => !isDss(l));
  if (!lines.some((l) => l.pp !== undefined)) return undefined;
  const paid = sumOf(lines, (l) => cents(l.paid_total)), pp = sumOf(lines, ppCents);
  return { paid: paid / 100, debt: (paid - pp) / 100, pp: pp / 100 };
}

/** บัญชีหนี้ของ UC ผู้ป่วยในตาม ref */
const cutAccount = (ref: string) => (ref.includes(":") ? "1102050101.217" : "1102050101.202");
/** หนี้ที่เงิน UC ผู้ป่วยในตัดได้: บัญชีตรงตาม ref เท่านั้น ไม่ใช้ settles_by_stm อย่างเดียว กันเงิน UC ไปตัดหนี้สิทธิอื่นของ AN เดียวกัน (เช่น .402/.802) */
export const isCutDebt = (d: Pick<DebtRow, "ref" | "account_code" | "settles_by_stm">) => d.settles_by_stm && d.account_code === cutAccount(d.ref);

/** จัดบรรทัดตามหนี้ (VN/AN) หนี้เรียงตาม ref เพราะ DEBTS_SQL ไม่มี ORDER BY แต่ผลการแบ่งเงินขึ้นกับลำดับ (ตัวอย่างกับ POST ต้องได้แผนเดียวกัน) ; debts = เฉพาะหนี้ที่ตัดได้ (balance สตางค์ ; cut = UC ผู้ป่วยใน) ลำดับตามบรรทัดแรก
 * ไม่รวมบรรทัด D1 (dssRows) ยกเว้นที่ยังไม่ตัดของ UC ผู้ป่วยใน ซึ่งไม่ถูกตัดแต่กันไม่ให้ปิดส่วนต่างของ AN ก่อนเงิน DSS เข้า (waiting) */
function itemsOf(lines: StmLine[], debtRows: DebtRow[], cut?: Cut): Item[] {
  const debtsBy = new Map<string, Debt[]>();
  for (const d of [...debtRows].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))) {
    const k = debtKey(d);
    if (k) debtsBy.set(k, [...(debtsBy.get(k) ?? []), { ...d, balance: cents(d.balance), owed: cents(d.owed), manual: cents(d.manual) }]);
  }
  const items = new Map<string, Item>();
  for (const l of lines.filter((x) => !isDss(x) || (cut && isOpenOther(x))).sort((a, b) => Number(a.id) - Number(b.id))) {
    const k = lineKey(l);
    const item = items.get(k);
    if (item) {
      item.lines.push(l);
      continue;
    }
    const all = debtsBy.get(k) ?? [];
    items.set(k, { key: k, pt: l.patient_type, ref: (l.patient_type === "OP" ? l.vn : l.an) ?? null, lines: [l], all, debts: all.filter((d) => (cut ? isCutDebt(d) : d.settles_by_stm)) });
  }
  return [...items.values()];
}

/**
 * หนี้ถูกปิดเป็น 0 ก่อนตัด (ปลดล็อก ใบถูกยกเลิก admit หรือปรับด้วยมือ): มีหนี้ ทุก ref คงเหลือ 0 ยังไม่ settled และไม่มีบรรทัดใดของรายนี้ตัดแล้ว = พัก ไม่ลงทั้ง settle และ diff
 * ถ้าลงตอนนี้ หนี้ที่กลับมาหรือใบใหม่จะตั้งเต็มยอดโดยไม่หักเงินที่รับ (IP ไม่แยก :CR/:LENS อีก) ; holdFamily กันไม่ได้เพราะเป็นการเพิ่มยอด
 * IP ดูทุกหนี้ของ AN ; OP ดูเฉพาะหนี้ที่ตัดได้ ไม่ให้หนี้ .201 ที่ยังเปิดของ VN เดียวกันบังใบที่ปิดแล้ว
 * ใช้ settled ไม่ใช่ touched: ตัดหรือปิดด้วย diff (เช่น PP) แล้วรับเงินส่วนอื่นต่อได้ แต่ปรับด้วยมืออย่างเดียวยังไม่ได้รับเงิน
 */
const isClosed = (item: Item) => {
  const debts = item.pt === "IP" ? item.all : item.debts;
  return debts.length > 0 && debts.every((d) => d.balance === 0 && !d.settled) && !item.lines.some((l) => l.done || l.done_keys?.length);
};

/**
 * เหตุที่ไม่ติ๊กปิดยอดที่รับเกินให้ (undefined = รับเกินปกติ) ; item.debts = ก่อนตัดรอบนี้, after = หลังตัด, pending = รอบนี้มีเงินที่จะตัด
 * owed ไม่นับ settle/diff ของการตัด จึงเห็นแม้ชุดเดิมปิดไปแล้ว และไม่ใช่หลักฐานว่าใบถูกยกเลิก (ปรับด้วยมือเป็น 0 ก็ใช่)
 * gone: ครอบครัวหนี้ใดที่มี ref ใน item.debts มียอดที่ควรได้รวม ≤ 0 แม้ ref นั้นไม่ติดลบเอง
 *   รวมทุก ref ของครอบครัวจาก item.all เพราะหนี้ย่อยที่เป็น 0 ปกติย้ายยอดกลับหนี้หลัก ซึ่งอาจอยู่บัญชีที่เอกสารนี้ตัดไม่ได้ (.201)
 * empty: มี ref ติดลบ และ ref นั้นหรือ ref ที่เงินเดียวกันอาจเป็นของมันมี owed ของตัวเอง ≤ 0 แม้ครอบครัวยังมียอด เช่น เงิน CR ของใบแทนที่ยังไม่เข้าสมุดล้นไป :CR ของใบเดิมที่ .201 ยังเปิด
 *   - ชนิดเดียวกัน (หนี้หลักด้วยกัน หรือหนี้ย่อยด้วยกัน): เมื่อคงเหลือเท่ากัน เลขที่ ref เป็นตัวเลือก และหลังตัดแล้วย้อนดูไม่ได้
 *   - OP ที่มีหลายใบ: บัญชีเดียวกับ ref ที่ติดลบหรือ ref ชนิดเดียวกับมัน (รับเงินเกินแทนกันได้) เพราะเงิน CR ของใบหนึ่งลงหนี้หลักของอีกใบได้ (ใบเดียว = CR ย้ายกลับหนี้หลักของตัวเอง ; คนละบัญชี เช่น OFC .401 ไม่เกี่ยว)
 *   - UC IP: เอกสารนี้จ่ายกองทุนของหนี้ย่อยนั้น (AE/INST หรือ DMIS ที่ REP ระบุ CATINST) เงินจึงลงหนี้หลักแทน รวมกองทุนที่ตัดในใบก่อน
 * mixed: มีทั้ง ref ที่ติดลบและ ref ที่ยังค้าง ปิดแล้วล้างหนี้ที่ค้างด้วย ; อยู่หลัง gone/empty ซึ่งบอกว่าเงินอาจเป็นของหนี้ใด (สถานะ mixed แสดงคู่กันเสมอ) และก่อน left กับข้อยกเว้นยอดตรงพอดี
 * left: ติดลบอยู่ก่อนแล้ว รวมการกดยืนยันซ้ำ ; ยกเว้นใบเสร็จถัดไปเมื่อคงเหลือรวม = owed รวม − ยอดที่บรรทัดของไฟล์นี้ตัด และไม่มีหนี้ใดของ VN/AN ปรับลดด้วยมือ
 *   ยอดเท่ากันไม่ได้พิสูจน์ว่าไม่มีการตัดอื่น: ไฟล์อื่นที่ตัดแล้วปิดส่วนต่างเท่ากันหักกันเป็น 0 ; ยอดติดลบที่เหลือจึงยังเท่ากับเงินเกินสุทธิของไฟล์นี้
 */
function closeWarn(item: Item, after: Debt[], pending: boolean): CloseWarn | undefined {
  const was = item.debts.some((d) => d.balance < 0);
  if (!was && !after.some((d) => d.balance < 0)) return undefined;
  const family = (d: Debt) => d.ref.split(":")[0];
  const owed = new Map(item.debts.map((d) => [family(d), 0]));
  for (const d of item.all) if (owed.has(family(d))) owed.set(family(d), owed.get(family(d))! + d.owed);
  if ([...owed.values()].some((n) => n <= 0)) return "gone";
  const sub = (d: Debt) => d.ref.includes(":");
  const pays = (d: Debt) => item.lines.some((l) => {
    const keys = payKeys(l);
    return d.ref.endsWith(":CR") ? keys.includes("AE") : d.ref.endsWith(":LENS") && (keys.includes("INST") || (keys.includes("DMIS") && cents(l.catinst ?? 0) > 0));
  });
  const related = (x: Debt, d: Debt) => sub(d) === sub(x) || (item.pt === "OP" ? owed.size > 1 && after.some((p) => sub(p) === sub(x) && p.account_code === d.account_code) : isCutDebt(x) && pays(d));
  if (after.some((x) => x.balance < 0 && after.some((d) => d.owed <= 0 && related(x, d)))) return "empty";
  if (isMixed(after)) return "mixed";
  const mine = sumOf(item.lines, (l) => cents(l.settled ?? 0));
  const sameFile = pending && mine > 0 && !item.all.some((d) => d.manual < 0) && sumBalance(item.debts) === sumOf(item.debts, (d) => d.owed) - mine;
  return was && !sameFile ? "left" : undefined;
}

/** มีทั้งหนี้ที่ติดลบและหนี้ที่ยังค้าง ไม่ว่ายอดรวมเป็นเท่าไร */
const isMixed = (debts: Debt[]) => debts.some((d) => d.balance < 0) && debts.some((d) => d.balance > 0);

type Alloc = { debt: Debt; line: StmLine; amount: number; key?: string };
/** หนี้ที่ปรับลดด้วยมือจนไม่มียอดเหลือหรือไม่มียอดที่ควรได้ (ยอดก่อนตัดรอบนี้) ห้ามลงเงินรับ */
const isBlocked = (d: Debt) => d.manual < 0 && (d.balance <= 0 || d.owed <= 0);
/**
 * เงินรับรอบนี้อาจเป็นของส่วนที่ปรับลดด้วยมือ = พักทั้งรายของเอกสาร/ใบเสร็จนี้ (hold_adjusted) ; allocs = ผลแบ่งบนสำเนา (a.debt = หลังตัด) ; เงินเรียกคืน (ลบ) ไม่ทำให้พัก
 * - ลง ref ที่ isBlocked ; ใช้ manual เพราะช่องอื่นแยกไม่ได้: รับ 400 แล้วปรับลด 600 เหลือ 0 มี balance/owed/settled เท่ากับหนี้ 400 ที่ตัดครบ
 * - ทำให้ ref ใดติดลบ ขณะที่ VN/AN นี้มีหนี้ที่ปรับลด: ส่วนเกินตก ref ใดก็ได้ตามลำดับแบ่ง และหนี้ที่ปรับอาจเป็นหนี้ที่เอกสารนี้ตัดไม่ได้ (เช่น .201) จึงดู item.all
 * - AE/INST ลงหนี้หลักขณะที่ :CR/:LENS ถูกปรับลด แม้หนี้หลักไม่ติดลบ (DMIS มีเหตุพักของตัวเอง ; เอกสารที่ตัดทั้งบรรทัดไม่มี key และไม่มีหนี้ย่อยนี้)
 */
function hitsAdjusted(item: Item, allocs: Alloc[]) {
  const low = item.all.filter((d) => d.manual < 0);
  const cut = (suffix: string) => low.some((d) => d.ref.endsWith(suffix));
  return low.length > 0 && allocs.some(({ debt, amount, key }) => amount > 0 && (
    debt.balance < 0 || low.some((d) => d.ref === debt.ref && isBlocked(d)) ||
    (!debt.ref.includes(":") && ((key === "AE" && cut(":CR")) || (key === "INST" && cut(":LENS"))))
  ));
}

const pendingOf = (item: Item) => item.lines.filter((l) => !l.done && payCents(l) !== 0);
const sumBalance = (ds: Debt[]) => ds.reduce((s, d) => s + d.balance, 0);

/** บรรทัดนี้มีเงินเรียกคืน: ยอดที่ใช้ตัดหนี้ติดลบ หรือกองทุนใดติดลบแม้ยอดรวมเป็นบวก ; ไม่ดู done จึงเห็นหลังตัดด้วย ; PP ที่กันไว้ไม่เกี่ยวกับหนี้ */
const isRecall = (l: StmLine) => payCents(l) < 0 || payKeys(l).some((k) => keyCents(l, k) < 0 && !(k === "PP" && l.pp !== undefined));

/** lead = หนี้ที่ใช้แสดงบัญชี (UC ผู้ป่วยใน) ; ไม่มี = หนี้แรกที่ตัดได้ */
function baseRow(item: Item, paid: number, lead?: Debt) {
  const first = item.lines[0];
  return {
    key: item.key, patient_type: item.pt, ref: item.ref, hn: first.hn, rep_no: first.rep_no, tran_id: first.tran_id, lines: item.lines.length,
    account_code: (lead ?? item.debts[0] ?? item.all[0])?.account_code ?? null, paid: paid / 100, closable: false, close_default: false as const, close_amount: 0,
    ...(first.pp === undefined ? {} : { pp: sumOf(item.lines, ppCents) / 100 }),
    ...(item.lines.some(isRecall) && { recalled: true as const }),
  };
}

/**
 * แบ่งเงินของเอกสารที่ตัดทั้งบรรทัด (amount ลบ = เรียกคืน) ; debts = สำเนาหลังตัด
 * หนี้ CR (ref ":CR" ของ ar-sync: IP ค่าพาหนะ, OP HC_DRUG/INST/AE) รับ cr_paid ก่อน ไม่เกินคงเหลือ ; ที่เหลือแบ่งให้หนี้หลัก (ไม่มีหนี้หลักที่ตัดได้ = หนี้ CR)
 * คงเหลือเท่ากัน: เงินรับเรียง ref ที่ isBlocked ก่อน เรียกคืนเรียงทีหลัง ไม่งั้นผลพักขึ้นกับเลขที่ ref (คงเหลือ 0 ไม่ได้เงินตามลำดับ ส่วนเกินลง ref สุดท้าย)
 */
function linePlan(item: Item): { debts: Debt[]; allocs: Alloc[] } {
  const debts = item.debts.map((d) => ({ ...d }));
  const allocs: Alloc[] = [];
  const blocked = new Set(item.debts.filter(isBlocked).map((d) => d.ref));
  const crDebts = debts.filter((d) => d.ref.endsWith(":CR"));
  const mains = debts.filter((d) => !d.ref.endsWith(":CR"));
  for (const line of pendingOf(item)) {
    let rest = payCents(line);
    const give = (debt: Debt, amount: number) => {
      if (amount === 0) return;
      allocs.push({ debt, line, amount });
      debt.balance -= amount;
      rest -= amount;
    };
    // ไม่มีหนี้หลัก = แบ่งรอบเดียวด้านล่าง (unique (stm_row_id, ref, kind) ห้ามสองแถว settle ของหนี้เดียวในบรรทัดเดียว)
    let crPay = mains.length && rest > 0 ? Math.min(cents(line.cr_paid ?? 0), rest) : 0;
    for (const d of crDebts) {
      const n = Math.max(Math.min(Math.max(d.balance, 0), crPay), 0);
      give(d, n);
      crPay -= n;
    }
    const tie = (d: Debt) => (blocked.has(d.ref) ? Math.sign(rest) : 0);
    const sorted = [...(mains.length ? mains : crDebts)].sort((a, b) => b.balance - a.balance || tie(b) - tie(a) || a.ref.localeCompare(b.ref));
    sorted.forEach((d, i) => give(d, i === sorted.length - 1 ? rest : Math.min(Math.max(d.balance, 0), rest)));
  }
  return { debts, allocs };
}

/** plan = แผนของใบเสร็จที่เลือก (UC ผู้ป่วยใน) ; ไม่มี = ตัดทั้งบรรทัด */
function rowOf(item: Item, plan?: CutPlan): PreviewRow {
  const pending = pendingOf(item);
  const paid = plan ? plan.paid : sumOf(pending, payCents);
  const base = baseRow(item, paid, plan?.lead);
  const none = (status: SettleStatus): PreviewRow => ({
    ...base, group: "none", status, balance: item.all.length ? sumBalance(item.all) / 100 : null, remaining: null,
  });
  if (isPpOnly(item)) {
    const closing = closingDebts(item), locked = closing.length > 0 && isMixed(item.debts);
    return {
      ...none("pp"), group: "pp", account_code: (closing[0] ?? base).account_code, ...closeResult(closing, !locked, locked ? "mixed" : undefined),
    };
  }
  if (!item.ref) return none("no_ref");
  if (!item.all.length) return none("no_debt");
  if (!item.debts.length && plan?.hold !== "hold_account") return none(item.all.every((d) => !d.account_code) ? "no_account" : item.all.some((d) => d.scheme_unset) ? "no_scheme" : "not_stm");
  const balance = sumBalance(item.debts);
  if (plan?.hold) return { ...base, group: "held", status: plan.hold, balance: item.debts.length ? balance / 100 : null, remaining: null };
  if (plan) return plan.pending || plan.done ? { ...base, balance: balance / 100, ...cutResult(plan, item) } : none("zero");
  if (isClosed(item) && pending.length) return { ...base, group: "held", status: "hold_closed", balance: 0, remaining: null };
  const { debts: after, allocs } = linePlan(item);
  if (hitsAdjusted(item, allocs)) return { ...base, group: "held", status: "hold_adjusted", balance: balance / 100, remaining: null };
  const remaining = balance - paid;
  const mixed = isMixed(after);
  const left = (r: number): SettleStatus => (mixed ? "mixed" : r > 0 ? "partial" : r < 0 ? "over" : "settled");
  let group: SettleGroup, status: SettleStatus;
  if (!pending.length) {
    if (!item.lines.some((l) => l.done)) return none("zero");
    [group, status] = ["done", left(remaining)];
  } else if (remaining === 0 && !mixed) [group, status] = ["match", "match"];
  else [group, status] = ["diff", mixed ? "mixed" : paid < 0 ? "recall" : remaining > 0 ? "under" : "over"];
  const closing = after.filter((d) => d.balance !== 0);
  const warn = closing.length ? closeWarn(item, after, pending.length > 0) : undefined;
  return {
    ...base, group, status, balance: balance / 100, remaining: remaining / 100,
    ...closeResult(closing, remaining !== 0 && !isLocked(item, warn, mixed), warn), ...(mixed && { refs: refsOf(after) }),
  };
}
/**
 * ปิดส่วนต่างต้องมีบัญชีส่วนต่างของบัญชีลูกหนี้ฝั่งที่ลง (คงเหลือบวก = ได้รับต่ำกว่า diff_under_code, ติดลบ = ได้รับสูงกว่า diff_over_code)
 * ไม่งั้นสมุดรายวันมีบรรทัด "ยังไม่กำหนด" ; ตรวจทุกปีงบแม้หนี้ปีงบก่อนลงบัญชีทุน (journalLines) เพราะตอนดูตัวอย่างยังไม่รู้วันที่ใบเสร็จ ; undefined = ปิดได้
 */
export function closeBlock(closing: (Pick<DebtRow, "account_code" | "diff_under_code" | "diff_over_code"> & { balance: number })[]): string | undefined {
  const missing = closing.filter((d) => (d.balance > 0 ? d.diff_under_code : d.diff_over_code) === null);
  if (!missing.length) return undefined;
  const under = missing.some((d) => d.balance > 0), over = missing.some((d) => d.balance < 0);
  const names = [...new Set(missing.map((d) => `${d.balance > 0 ? "ได้รับต่ำกว่า" : "ได้รับสูงกว่า"} ของ ${d.account_code ?? "หนี้ที่ไม่ระบุบัญชี"}`))];
  const left = [under && "ยอดที่ขาดยังค้างเป็นหนี้", over && "ยอดที่รับเกินแสดงติดลบ"].filter(Boolean).join(" และ ");
  return `ปิดส่วนต่างไม่ได้ เพราะยังไม่กำหนดบัญชีส่วนต่าง${names.join(", ")} เงินที่รับลงสมุดได้ตามปกติ ${left} จนกว่าผู้ดูแลระบบตั้งบัญชีส่วนต่างที่ บัญชีลูกหนี้ตามสิทธิ หลังการเงินกำหนดรหัสบัญชี`;
}
const refsOf = (debts: Debt[]) => debts.map((d) => ({ ref: d.ref, remaining: d.balance / 100 }));
const side = (ds: Debt[]) => ({ n: ds.length, amount: (0 - sumBalance(ds)) / 100 });
/** ช่องปิดส่วนต่างของแถว ; closing = หนี้ที่ลง diff ถ้าปิด, can = ปิดได้ไหม ; ไม่มีค่าเริ่มต้น */
function closeResult(closing: Debt[], can: boolean, warn: CloseWarn | undefined) {
  const block = can ? closeBlock(closing) : undefined;
  const closable = can && closing.length > 0 && !block;
  return {
    closable, close_default: false as const, close_amount: (0 - sumBalance(closing)) / 100, ...(warn && { close_warn: warn }), ...(block && { close_block: block }),
    ...(closable && { close_parts: { over: side(closing.filter((d) => d.balance < 0)), under: side(closing.filter((d) => d.balance > 0)) } }),
  };
}

// ---------- UC ผู้ป่วยใน: ตัดทีละใบเสร็จ ----------
// หนี้ของ AN (ar-sync): "<an>" หลัก .202, "<an>:CR" ค่าพาหนะส่งต่อ .217, "<an>:LENS" เลนส์ .217

const KEY_LABEL: Record<string, string> = {
  IP: "ค่ารักษา DRG", DMIS: "โรคเฉพาะ (DMIS)", AE: "ฉุกเฉิน/ค่าพาหนะ", HC_DRUG: "ยาค่าใช้จ่ายสูง", INST: "อวัยวะเทียม/อุปกรณ์",
  appeal: "อุทธรณ์", d1_normal: "ผู้พิการ D1", d1_appeal: "ผู้พิการ D1 อุทธรณ์",
};
const KEY_ORDER = Object.keys(KEY_LABEL);
/** ชื่อกองทุนของ STM UC ผู้ป่วยใน หรือส่วนของไฟล์ (PreviewRow.waiting) */
export const keyLabel = (k: string) => KEY_LABEL[k] ?? k;
export const keyLabels = (ks: string[]) => ks.map(keyLabel).join(", ");

const isNormal = (l: StmLine) => l.section === "normal";
/** มีแถว settle แบบเดิม = ตัดแล้วทั้งบรรทัด */
const isLegacy = (l: StmLine) => !!l.done_keys?.includes("");
/** บรรทัดนอกส่วนปกติ (D1, อุทธรณ์) ที่ยังไม่ตัด: ไม่มีเงินโอนที่จับคู่ได้ ตัดไม่ได้ */
const isOpenOther = (l: StmLine) => !isNormal(l) && !isLegacy(l) && cents(l.paid_total) !== 0;
const keyCents = (l: StmLine, k: string) => cents(l.fund_amounts?.[k] ?? 0);
/** กองทุนที่มียอดของบรรทัด (_CALC = ยอดคำนวณ ไม่ใช่ยอดจ่าย) */
const payKeys = (l: StmLine) => Object.keys(l.fund_amounts ?? {}).filter((k) => !k.endsWith("_CALC") && keyCents(l, k) !== 0);
/** กองทุนของบรรทัดที่ยังไม่ตัด */
export const openKeys = (l: StmLine) => (isLegacy(l) ? [] : payKeys(l).filter((k) => !l.done_keys?.includes(k)));
/** ยอดรวมต่อกองทุน (บาท) ของส่วนปกติทั้งไฟล์ และกองทุนที่ตัดครบทุกบรรทัดแล้ว */
export function keyTotals(lines: StmLine[]): { totals: Record<string, number>; done: string[] } {
  const normal = lines.filter(isNormal);
  const open = new Set(normal.flatMap(openKeys));
  const keys = [...new Set(normal.flatMap(payKeys))];
  return { totals: Object.fromEntries(keys.map((k) => [k, sumOf(normal, (l) => keyCents(l, k)) / 100])), done: keys.filter((k) => !open.has(k)) };
}

/** เงินโอน SMT ของงวด รวมต่อชุดโอน/กองทุน/บัญชี/ใบเสร็จ ; fund = 6 หลักท้ายของ mouGrpCode */
export type TransferRow = {
  transfer_date: string; batch_no: string; moph_id: string; fund: string; account_code: string;
  receipt_date: string | null; receipt_no: string | null; amount: string | number;
};
export type ReceiptStatus = Exclude<RepGateStatus, "moved"> | "mixed" | "unmapped" | "done";
export const RECEIPT_LABEL: Record<ReceiptStatus, string> = { ...REP_GATE_LABEL, mixed: "มีหลายใบเสร็จ", unmapped: "จับคู่กองทุนไม่ได้", done: "ตัดแล้ว" };
/** หนึ่งชุดโอน SMT (= หนึ่งใบเสร็จ) ของไฟล์ ยอดเป็นบาท */
export type ReceiptPart = {
  /** "YYYY-MM-DD|batchNo" ; null = กองทุนที่ยังไม่พบเงินโอน */
  smt_batch: string | null;
  keys: string[];
  /** ยอดโอนของงวดนี้ในชุด (null = ยังไม่โอน) */
  amount: number | null;
  /** ยอด STM ของ keys และส่วนปรับลดค่าแรงที่ สปสช. หักจากยอดนี้ (กองทุน IP) */
  stm_amount: number; deduction: number;
  /** null = ยังไม่ออกใบเสร็จครบ หรือมีหลายใบ ; receipt_no null = แถวที่ migration ถือว่ารับแล้ว */
  receipt: { receipt_no: string | null; receipt_date: string } | null;
  status: ReceiptStatus;
  /** เงินโอนของงวดนี้ (ทุกชุด) ที่ไม่นำมาลงบัญชี ; มากกว่า 0 = ตัดหรือปิดส่วนต่างไม่ได้ทุกใบ รวมใบที่ตัดแล้ว */
  cancelled: number;
  /** mismatch: กองทุนแรกที่ยอดไม่ตรง */
  bad?: { key: string; transfer: number; stm: number };
};

// 218201 กำไรสะสม (ตามมติบอร์ด): สปสช. ใช้เงินกำไรสะสมจ่ายค่ารักษา IP ; ยอดต้องตรง IP ของ STM ระดับสตางค์ ไม่ตรง = mismatch ไม่ตัด
const FUND_KEY: Record<string, string> = { "010201": "IP", "218201": "IP", "010401": "AE", "010402": "DMIS", "010403": "INST", "010404": "HC_DRUG" };
/** กองทุน 010406 ใช้ร่วมกันหลายกองทุนของ STM แยกด้วย mophId ; .222 เป็น AE, HC_DRUG หรือทั้งสองรวมกัน ต้องหาจากยอด */
const SHARED_FUND = "010406";
const EITHER_KEYS = ["AE", "HC_DRUG"];
const SHARED_KEYS: Record<string, string[]> = { "4301020105.228": ["DMIS"], "1102050101.216/222": ["INST"], "1102050101.222": EITHER_KEYS };
const transferKeys = (t: Pick<TransferRow, "fund" | "moph_id">) => (t.fund === SHARED_FUND ? (SHARED_KEYS[t.moph_id] ?? []) : FUND_KEY[t.fund] ? [FUND_KEY[t.fund]] : []);

type FundTransfer = Pick<TransferRow, "transfer_date" | "batch_no" | "moph_id" | "fund" | "amount">;
const batchId = (t: Pick<TransferRow, "transfer_date" | "batch_no">) => `${t.transfer_date}|${t.batch_no}`;
/**
 * กองทุนที่แต่ละชุดโอนของงวดจ่าย: fixed = กองทุนที่รู้จากแถว, picks = กองทุนร่วม (EITHER_KEYS) ที่ยอดของชุดตรงพอดี
 * แยกยอดที่ใช้กองทุนร่วมกันไม่ได้แม้ชุดเดียว = แยกไม่ได้ทุกชุด (eitherOk false) เพราะแต่ละกองทุนอยู่ได้ชุดเดียว
 */
function matchFunds<T extends FundTransfer>(totals: Record<string, string | number>, deduction: string | number, rows: T[]) {
  const gross = (k: string) => cents(totals[k] ?? 0);
  const net = (k: string) => gross(k) - (k === "IP" ? cents(deduction) : 0);
  const taken = rows.map(transferKeys).filter((ks) => ks.length === 1).flat();
  const free = EITHER_KEYS.filter((k) => gross(k) !== 0 && !taken.includes(k));
  const sets = free.length > 1 ? [...free.map((k) => [k]), free] : [free];

  const groups = new Map<string, T[]>();
  for (const t of rows) groups.set(batchId(t), [...(groups.get(batchId(t)) ?? []), t]);
  const batches = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([id, ts]) => {
    const fixed = new Map<string, number>();
    for (const t of ts) {
      const ks = transferKeys(t);
      if (ks.length === 1) fixed.set(ks[0], (fixed.get(ks[0]) ?? 0) + cents(t.amount));
    }
    const either = ts.filter((t) => transferKeys(t).length > 1);
    const total = sumOf(either, (t) => cents(t.amount));
    return { id, ts, fixed, either: either.length > 0, picks: either.length ? sets.filter((ks) => ks.length && sumOf(ks, net) === total) : [[]] };
  });
  return { gross, net, free, batches, eitherOk: batches.every((b) => b.picks.length === 1) };
}

/**
 * late = กองทุนที่แถวนี้จ่ายใช้ตัดหนี้แล้ว, unsure = แยกไม่ได้ว่าจ่ายกองทุนใด และมีกองทุนที่เป็นไปได้ตัดไปแล้ว ; keys = กองทุนที่เป็นไปได้ (ว่าง = กองทุนที่ระบบไม่รู้จัก)
 * legacy = งวดที่ตัดทั้งบรรทัดแบบเดิม (settle_key NULL) บอกไม่ได้ว่าเงินนี้มาหลังตัดหนี้ หรือเป็นเงินของรอบที่ตัดไปแล้ว
 */
export type LateFund = { status: "late" | "unsure" | "legacy"; keys: string[] };
/**
 * เงินโอน t ของงวด UC ผู้ป่วยในมาหลังตัดหนี้ไหม (null = กองทุนนี้ยังไม่ตัด) ; lines = ทุกไฟล์ STM ของงวด, rows = เงินโอนทั้งงวดที่ไม่ยกเลิกรวม t (ว่าง = ไม่แยกกองทุนร่วมด้วยยอด)
 * นับจากแถว settle ของส่วนปกติ (done_keys): ตัดบางรายก็ถือว่าใช้เงินกองทุนนั้นแล้ว, "" (แบบเดิม ตัดทั้งบรรทัด) = legacy ทุกกองทุน, ชุดที่ปิดส่วนต่างอย่างเดียวไม่มีแถว settle จึงไม่นับ
 * จับคู่กองทุนด้วย matchFunds ตัวเดียวกับใบเสร็จของหน้าตัดหนี้ (receiptParts) ; แยก AE/HC_DRUG ไม่ได้ = ไม่เดา
 */
export function lateFund(t: FundTransfer, lines: Pick<StmLine, "section" | "fund_amounts" | "done_keys">[], deduction: string | number, rows: FundTransfer[]): LateFund | null {
  const done = new Set((lines as StmLine[]).filter(isNormal).flatMap((l) => l.done_keys ?? []));
  if (!done.size) return null;
  let keys = transferKeys(t);
  if (done.has("")) return { status: "legacy", keys };
  if (!keys.length) return { status: "unsure", keys };
  if (keys.length > 1) {
    const m = matchFunds(keyTotals(lines as StmLine[]).totals, deduction, rows);
    if (m.eitherOk) keys = m.batches.find((b) => b.id === batchId(t))?.picks[0] ?? keys;
  }
  const hit = keys.filter((k) => done.has(k));
  return hit.length ? { status: hit.length === keys.length ? "late" : "unsure", keys } : null;
}

/**
 * ใบเสร็จของไฟล์ UC ผู้ป่วยใน: จับคู่เงินโอน SMT ของงวดเดียวกันกับยอดรวมต่อกองทุนของส่วนปกติ (totals) ระดับสตางค์ ; กองทุนหนึ่งอยู่ได้ชุดเดียว
 * ยอดโอนของ IP = ยอด STM − deduction ; accounts = บัญชีที่ตัดรายตัว (settles_by_stm) แถวที่ลงบัญชีอื่นลงสมุดรายวันเป็นรายได้แล้ว ตัดหนี้อีก = นับเงินสองครั้ง
 * done = กองทุนที่ตัดครบแล้ว ; กองทุนที่ไม่พบเงินโอนรวมเป็นรายการเดียวท้ายสุด (smt_batch null)
 * ไฟล์ที่ไม่มียอดส่วนปกติ (มีแต่อุทธรณ์/D1) ได้รายการว่าง เพราะเงินโอนของงวดเดียวกันเป็นของไฟล์ปกติ
 * cancelled = เงินโอนของงวดนี้ที่ไม่นำมาลงบัญชี กันทุกใบแม้อยู่คนละชุดโอน: กองทุนหนึ่งอยู่ได้ชุดเดียวและ AE/HC_DRUG แยกจากยอดของทุกชุด
 *   เอาแถวหนึ่งออกจึงทำให้ใบของชุดอื่นจาก "จับคู่ไม่ได้" กลายเป็น "พร้อมตัด" ได้ ; นำกลับมาแล้วเป็นรอออกใบเสร็จ ใบที่ไม่เกี่ยวข้องตัดต่อได้
 */
export function receiptParts(
  totals: Record<string, string | number>, deduction: string | number, rows: TransferRow[], accounts: string[], done: string[] = [], cancelled = 0,
): ReceiptPart[] {
  if (!Object.keys(totals).length) return [];
  const { gross, net, free, batches, eitherOk } = matchFunds(totals, deduction, rows);
  const rank = (k: string) => (KEY_ORDER.includes(k) ? KEY_ORDER.indexOf(k) : KEY_ORDER.length);
  const order = (ks: string[]) => [...new Set(ks)].sort((a, b) => rank(a) - rank(b));
  const keysOf = (b: (typeof batches)[number]) => order([...b.fixed.keys(), ...(eitherOk ? b.picks[0] : b.either ? free : [])]);
  const uses = (k: string) => batches.filter((b) => keysOf(b).includes(k)).length;

  const parts = batches.map((b): ReceiptPart => {
    const keys = keysOf(b);
    const pending = b.ts.some((t) => !t.receipt_date);
    const receipts = new Set(b.ts.map((t) => `${t.receipt_no}|${t.receipt_date}`));
    const badKey = [...b.fixed.keys()].find((k) => b.fixed.get(k) !== net(k));
    const status: ReceiptStatus =
      keys.length && keys.every((k) => done.includes(k)) ? "done"
      : cancelled ? "cancelled"
      : pending ? "pending"
      : receipts.size > 1 ? "mixed"
      : b.ts.some((t) => !accounts.includes(t.account_code)) ? "other_account"
      : b.ts.some((t) => !transferKeys(t).length) || (b.either && !eitherOk) || keys.some((k) => uses(k) > 1) ? "unmapped"
      : badKey ? "mismatch" : "ready";
    return {
      smt_batch: b.id, keys, cancelled, amount: sumOf(b.ts, (t) => cents(t.amount)) / 100, stm_amount: sumOf(keys, gross) / 100,
      deduction: keys.includes("IP") ? cents(deduction) / 100 : 0,
      receipt: !pending && receipts.size === 1 ? { receipt_no: b.ts[0].receipt_no, receipt_date: b.ts[0].receipt_date! } : null,
      status, ...(status === "mismatch" && badKey ? { bad: { key: badKey, transfer: b.fixed.get(badKey)! / 100, stm: net(badKey) / 100 } } : {}),
    };
  });
  const waiting = order(Object.keys(totals).filter((k) => gross(k) !== 0 && !uses(k)));
  if (waiting.length)
    parts.push({
      smt_batch: null, keys: waiting, cancelled, amount: null, stm_amount: sumOf(waiting, gross) / 100, deduction: waiting.includes("IP") ? cents(deduction) / 100 : 0,
      receipt: null, status: waiting.every((k) => done.includes(k)) ? "done" : cancelled ? "cancelled" : "none",
    });
  return parts;
}

/** เหตุที่ใช้ใบเสร็จนี้ไม่ได้ (null = ได้) ; ตัดครบแล้วยังใช้ปิดส่วนต่างได้ถ้ามีใบเสร็จและไม่มีเงินโอนที่ไม่นำมาลงบัญชี (ปิดแล้วย้อนไม่ได้) ; fmt = formatBaht ของผู้เรียก */
export function receiptReason(p: ReceiptPart, fmt: (n: number) => string): string | null {
  switch (p.status) {
    case "cancelled": return cancelledReason("งวดนี้", p.cancelled);
    case "none": return "ยังไม่พบเงินโอน SMT ของส่วนนี้ ดึงจาก SMT ที่หน้าเงินโอนที่ได้รับ";
    case "pending": return "เงินโอนชุดนี้รอออกใบเสร็จ ลงรับที่หน้าเงินโอนที่ได้รับก่อน";
    case "mixed": return "เงินโอนชุดนี้มีเลขที่หรือวันที่ใบเสร็จไม่ตรงกัน แก้ที่หน้าเงินโอนที่ได้รับ";
    case "other_account": return "เงินโอนชุดนี้ลงบัญชีที่ไม่ใช่ลูกหนี้ตัดรายตัว ถ้าตัดหนี้จะนับเงินซ้ำ แก้บัญชีที่หน้าเงินโอนที่ได้รับ";
    case "unmapped": return "ระบุไม่ได้ว่าเงินโอนชุดนี้จ่ายส่วนใดของไฟล์ ตรวจกองทุนและยอดที่หน้าเงินโอนที่ได้รับ";
    case "mismatch": return `${keyLabel(p.bad!.key)}: ยอดโอน ${fmt(p.bad!.transfer)} บาท ไม่ตรงยอด STM ${fmt(p.bad!.stm)} บาท`;
    case "done": return p.cancelled ? cancelledReason("งวดนี้", p.cancelled) : p.receipt ? null : "ส่วนนี้ตัดแล้ว แต่ไม่พบใบเสร็จของเงินโอน จึงปิดส่วนต่างไม่ได้";
    case "ready": return null;
  }
}

/** เหตุที่ไฟล์ UC ผู้ป่วยในไม่มีใบเสร็จให้เลือกเลย (null = มี) */
export function noReceiptReason(parts: ReceiptPart[], fmt: (n: number) => string): string | null {
  if (!parts.length) return `ไฟล์นี้ไม่มียอดส่วนปกติ ${APPEAL_REASON}`;
  return parts.some((p) => p.smt_batch) ? null : receiptReason(parts[0], fmt);
}

/** ใบเสร็จของ POST หรือเหตุที่ตัดไม่ได้พร้อม HTTP status ; parts undefined = เอกสารที่ตัดทั้งบรรทัด ซึ่งไม่ใช้ smt_batch */
export function postReceipt(
  parts: ReceiptPart[] | undefined, batch: string | undefined, fmt: (n: number) => string,
): { part?: ReceiptPart; error?: undefined } | { error: string; status: 400 | 404 | 409 } {
  if (!parts) return batch ? { error: "smt_batch ใช้กับ STM UC ผู้ป่วยในเท่านั้น", status: 400 } : {};
  const none = noReceiptReason(parts, fmt);
  if (none) return { error: none, status: 409 };
  if (!batch) return { error: "ระบุ smt_batch ของใบเสร็จที่จะตัด", status: 400 };
  const part = pickReceipt(parts, batch);
  if (!part) return { error: "ไม่พบใบเสร็จนี้ในเงินโอนของไฟล์", status: 404 };
  const reason = receiptReason(part, fmt);
  return reason ? { error: reason, status: 409 } : { part };
}

export type ReceiptRef = { receipt_no: string | null; receipt_date: string };
/**
 * เหตุที่ใบเสร็จที่ผู้ใช้ยืนยันไม่ใช่ใบที่ server จะใช้ (null = ใบเดียวกัน) เช่น มีคนยกเลิกการรับแล้วลงรับใหม่ระหว่างนั้น ; fmtDate = formatThaiDate ของผู้เรียก
 * REP ที่มีหลายใบเสร็จเทียบกับใบล่าสุด ซึ่งเป็นใบที่ตัวอย่างแสดงและใช้ลงวันที่
 */
export function receiptChanged(confirmed: ReceiptRef, current: ReceiptRef, fmtDate: (iso: string) => string): string | null {
  if (confirmed.receipt_no === current.receipt_no && confirmed.receipt_date === current.receipt_date) return null;
  const text = (r: ReceiptRef) => `${r.receipt_no ?? "ไม่มีเลขที่"} วันที่ ${fmtDate(r.receipt_date)}`;
  return `ยังไม่ได้ตัดลูกหนี้ เพราะใบเสร็จเปลี่ยนจาก ${text(confirmed)} เป็น ${text(current)} ตรวจตัวอย่างใหม่แล้วยืนยันอีกครั้ง`;
}

/** ใบเสร็จที่เลือก (batch = smt_batch, "" = ส่วนที่ยังไม่พบเงินโอน) ; null = ใบแรกที่พร้อมตัด ไม่มีใช้ใบแรกที่ยังไม่ตัด แล้วจึงใบแรก */
export const pickReceipt = (parts: ReceiptPart[], batch: string | null): ReceiptPart | undefined =>
  batch !== null ? parts.find((p) => (p.smt_batch ?? "") === batch) : (parts.find((p) => p.status === "ready") ?? parts.find((p) => p.status !== "done") ?? parts[0]);

/** กองทุนของใบเสร็จที่เลือก (batch) + วันที่ใบเสร็จของทุกกองทุนในไฟล์ */
export type Cut = { batch?: string | null; keys: string[]; dates: Record<string, string> };
export const cutOf = (parts: ReceiptPart[], part: ReceiptPart | undefined): Cut => ({
  batch: part?.smt_batch ?? null,
  keys: part?.keys ?? [],
  dates: Object.fromEntries(parts.flatMap((p) => p.keys.map((k) => [k, p.receipt?.receipt_date ?? ""]))),
});
/** วันที่ลงแถว diff = ใบเสร็จล่าสุดของทุกกองทุนของราย ไม่ว่าตัดใบไหนก่อน เพื่อไม่ให้ปิดส่วนต่างก่อนวันที่รับเงินใบหลัง */
export const diffDate = (lines: StmLine[], entryDate: string, cut?: Cut) =>
  [entryDate, ...lines.flatMap(payKeys).map((k) => cut?.dates[k] ?? "")].reduce((a, b) => (a > b ? a : b));

type CutPlan = {
  /** หนี้ที่แสดงบัญชีของแถว: หนี้ที่บัญชีผิดสิทธิ (ถ้ามี) ไม่งั้นหนี้หลัก */
  lead: Debt | undefined;
  /** สำเนาของหนี้ที่ตัดได้ ; balance = คงเหลือหลังตัดรอบนี้ */
  debts: Debt[];
  allocs: (Alloc & { key: string })[];
  /** ยอดของใบนี้ที่ยังไม่ตัด (สตางค์) ; pending/done = มีกองทุนของใบนี้ที่ยังไม่ตัด/ตัดแล้ว ; waiting = กองทุนใบอื่นและส่วนอื่นที่ยังไม่ตัด */
  paid: number; pending: boolean; done: boolean; waiting: string[];
  hold: HoldStatus | null;
};

/**
 * แผนของ AN เดียวตามใบเสร็จที่เลือก: AE ตัดหนี้ ":CR" ไม่เกินคงเหลือ ที่เหลือหนี้หลัก ; DMIS ตัด ":LENS" เท่า CATINST ที่เหลือหนี้หลัก ; กองทุนอื่นหนี้หลัก
 * INST ตัด ":LENS" เมื่อเท่าหนี้เลนส์หลังกัน CATINST ของทุกบรรทัดที่ยังไม่ตัด (ไม่ว่าอยู่ใบไหน ผลจึงไม่ขึ้นกับลำดับใบเสร็จ) ; ไม่มีหนี้เลนส์เหลือ = อุปกรณ์อื่น ตัดหนี้หลัก
 * แยกเงินไม่ได้ = พักทั้งรายของใบนี้ (hold) ; ไม่มี REP, ยอดไม่ตรง REP หรือหนี้เลนส์ไม่พอ CATINST พักทุกใบของ AN แม้ใบนั้นไม่มี DMIS/INST
 *   เพราะตัดใบใดไปแล้ว ar-sync จะไม่แยกหรือปรับหนี้เลนส์ให้อีก ; ยอดเทียบ REP เฉพาะส่วนที่ยังไม่ตัด เพราะ REP อุทธรณ์เขียนทับ tran_id เดิมหลังตัดได้
 */
function cutPlan(item: Item, { keys }: Cut): CutPlan {
  const debts = item.debts.map((d) => ({ ...d }));
  const cr = debts.find((d) => d.ref.endsWith(":CR"));
  const lens = debts.find((d) => d.ref.endsWith(":LENS"));
  const main = debts.find((d) => !d.ref.includes(":"));
  const normal = item.lines.filter(isNormal);
  const open = (k: string) => normal.filter((l) => openKeys(l).includes(k));
  const cut = normal.flatMap((line) => openKeys(line).filter((k) => keys.includes(k)).map((key) => ({ line, key, amount: keyCents(line, key) })));
  const has = (k: string) => cut.some((c) => c.key === k);

  const dmis = open("DMIS");
  const inst = open("INST");
  const catinst = sumOf(dmis, (l) => cents(l.catinst ?? 0));
  const lensLeft = Math.max((lens?.balance ?? 0) - catinst, 0);
  const instLens = lensLeft > 0 ? inst.find((l) => keyCents(l, "INST") === lensLeft) : undefined;
  const noRep = normal.some((l) => !l.has_rep && payKeys(l).some((k) => k === "DMIS" || k === "INST"));
  const lensShort = catinst > Math.max(lens?.balance ?? 0, 0);
  const wrong = item.all.find((d) => d.account_code && d.account_code !== cutAccount(d.ref));
  const touched = item.all.some((d) => d.touched) || item.lines.some((l) => l.done_keys?.length);
  const done = item.lines.some((l) => payKeys(l).some((k) => keys.includes(k) && !openKeys(l).includes(k)));
  const badDmis = (l: StmLine) => {
    const other = cents(l.cataract ?? 0) + cents(l.workload ?? 0), c = cents(l.catinst ?? 0);
    return c < 0 || other < 0 || other + c !== keyCents(l, "DMIS");
  };
  const hold: HoldStatus | null =
    wrong && (cut.length || done) ? "hold_account"
    : !cut.length ? null
    : isClosed(item) ? "hold_closed"
    : cut.some((c) => payKeys(c.line).some((k) => keyCents(c.line, k) < 0)) ? "hold_recall"
    : cut.some((c) => sumOf(payKeys(c.line), (k) => keyCents(c.line, k)) !== cents(c.line.paid_total)) ? "hold_fund"
    : !main ? "hold_main"
    : noRep ? "hold_rep"
    : dmis.some(badDmis) ? "hold_dmis"
    : inst.some((l) => keyCents(l, "INST") !== cents(l.inst_rep ?? 0)) ? "hold_inst"
    : lensShort ? (touched ? "hold_lens_admin" : lens ? "hold_lens_over" : "hold_no_lens")
    : has("INST") && lensLeft > 0 && !instLens ? "hold_inst_lens"
    : null;

  const allocs: CutPlan["allocs"] = [];
  for (const { line, key, amount } of hold ? [] : cut) {
    let rest = amount;
    const give = (debt: Debt | undefined, n: number) => {
      if (!debt || n <= 0) return;
      allocs.push({ debt, key, line, amount: n });
      debt.balance -= n;
      rest -= n;
    };
    if (key === "AE") give(cr, Math.min(rest, cr?.balance ?? 0));
    if (key === "DMIS") give(lens, cents(line.catinst ?? 0));
    if (key === "INST" && line === instLens) give(lens, rest);
    give(main, rest);
  }
  const adjusted = hitsAdjusted(item, allocs);
  return {
    lead: wrong ?? main, debts, allocs: adjusted ? [] : allocs, hold: adjusted ? "hold_adjusted" : hold, paid: sumOf(cut, (c) => c.amount), pending: cut.length > 0, done,
    waiting: [...new Set(item.lines.flatMap((l) => (isNormal(l) ? openKeys(l).filter((k) => !keys.includes(k)) : isOpenOther(l) ? [l.section ?? ""] : [])))],
  };
}
/** ปิดส่วนต่างของหนี้นี้ได้ไหม (balance หลังตัด) ; หนี้เลนส์ที่ยังคงเหลือค้างไว้รออุทธรณ์ */
const closes = (d: Debt) => d.balance !== 0 && !(d.balance > 0 && d.ref.endsWith(":LENS"));

/** สถานะคิดจากคงเหลือของแต่ละหนี้ ไม่ใช่ยอดรวม (หนี้หลักเกินเท่ากับหนี้เลนส์ขาดไม่ใช่ตรงยอด) ; คงเหลือรวม 0 ปิดไม่ได้ */
function cutResult(plan: CutPlan, item: Item): Pick<PreviewRow, "group" | "status" | "remaining" | "closable" | "close_default" | "close_warn" | "close_amount" | "close_parts" | "refs" | "waiting"> {
  const under = plan.debts.some((d) => d.balance > 0), over = plan.debts.some((d) => d.balance < 0);
  const closing = plan.waiting.length ? [] : plan.debts.filter(closes), remaining = sumBalance(plan.debts);
  return {
    group: !plan.pending ? "done" : under || over ? "diff" : "match",
    status: under && over ? "mixed" : over ? "over" : under ? (plan.pending && !plan.waiting.length ? "under" : "partial") : plan.pending ? "match" : "settled",
    remaining: remaining / 100,
    ...closeResult(closing, remaining !== 0, closing.length ? closeWarn(item, plan.debts, plan.pending) : undefined),
    refs: refsOf(plan.debts), waiting: plan.waiting,
  };
}

/** แถวของใบเสร็จที่เลือก (รายที่มีกองทุนของใบ + รายที่จ่าย 0) และบรรทัดนอกส่วนปกติเป็นแถวพักแยก (key "row:<stm_row id>") */
function cutRows(lines: StmLine[], debts: DebtRow[], cut: Cut): PreviewRow[] {
  return itemsOf(lines, debts, cut).flatMap((item) => {
    const mine = item.lines.some((l) => (isNormal(l) || isLegacy(l)) && payKeys(l).some((k) => cut.keys.includes(k)));
    const others = item.lines.filter((l) => isOpenOther(l) && !isDss(l)).map((l): PreviewRow => ({
      ...baseRow({ ...item, lines: [l] }, cents(l.paid_total)), key: `row:${l.id}`,
      group: "held", status: l.section?.endsWith("appeal") ? "hold_appeal" : "hold_transfer", balance: item.debts.length ? sumBalance(item.debts) / 100 : null, remaining: null,
    }));
    return mine || item.lines.every((l) => cents(l.paid_total) === 0) ? [rowOf(item, cutPlan(item, cut)), ...others] : others;
  });
}

/** บรรทัด D1 เป็นแถวพักแยก (key "row:<stm_row id>") ปิดส่วนต่างไม่ได้ ; ที่ตัดไปก่อนมีกติกานี้แสดงในกลุ่มตัดแล้ว */
const dssRows = (lines: StmLine[], debts: DebtRow[]) => lines.filter(isDss).map((l): PreviewRow => {
  const paid = cents(l.paid_total), done = l.done || !!l.done_keys?.length, own = debts.filter((d) => debtKey(d) === lineKey(l));
  return {
    key: `row:${l.id}`, patient_type: l.patient_type, ref: (l.patient_type === "OP" ? l.vn : l.an) ?? null, hn: l.hn, rep_no: l.rep_no, tran_id: l.tran_id, lines: 1,
    group: done ? "done" : paid ? "held" : "none", status: done || paid ? "hold_dss" : "zero", account_code: own[0]?.account_code ?? null,
    balance: own.length ? sumOf(own, (d) => cents(d.balance)) / 100 : null, paid: done ? 0 : paid / 100, remaining: null, closable: false, close_default: false, close_amount: 0,
  };
});

/** แถวตัวอย่างของไฟล์: บรรทัด STM ต่อหนี้ + หนี้ใน REP งวดนี้ที่ STM ไม่จ่าย (หนึ่งแถวต่อ VN/AN) */
export function previewRows(lines: StmLine[], debts: DebtRow[], missing: MissingRow[], pt: PatientType, cut?: Cut): PreviewRow[] {
  const rows = [...(cut ? cutRows(lines, debts, cut) : itemsOf(lines, debts).map((item) => rowOf(item))), ...dssRows(lines, debts)];
  const miss = new Map<string, PreviewRow>();
  for (const m of missing) {
    const k = keyOf(pt, m);
    if (!k) continue;
    const prev = miss.get(k);
    if (prev) {
      prev.balance = Math.round((prev.balance ?? 0) * 100 + cents(m.balance)) / 100;
      prev.remaining = prev.balance;
      continue;
    }
    const b = cents(m.balance) / 100;
    miss.set(k, {
      key: k, patient_type: pt, ref: (pt === "OP" ? m.vn : m.an) ?? null, hn: m.hn, rep_no: m.rep_no, tran_id: m.tran_id, lines: 0,
      group: "missing", status: "missing", account_code: m.account_code, balance: b, paid: null, remaining: b, closable: false, close_default: false, close_amount: 0,
    });
  }
  const all = [...rows, ...miss.values()];
  return cut ? all.map((r) => ({ ...r, smt_batch: cut.batch ?? null })) : all;
}

/** จำนวนและยอดต่อกลุ่ม + รับชำระ (บาท ปัดที่สตางค์) */
export function summarize(rows: PreviewRow[]): Pick<SettleSummary, "groups" | "plan" | "locked"> {
  const c = (v: number | null) => Math.round((v ?? 0) * 100);
  const g = Object.fromEntries(SETTLE_GROUPS.map((k) => [k, { n: 0, paid: 0, balance: 0 }])) as SettleSummary["groups"];
  const p = { settle_n: 0, settle_amount: 0 };
  for (const r of rows) {
    const x = g[r.group];
    x.n++;
    x.paid += c(r.paid);
    x.balance += c(r.balance);
    if (r.group === "match" || r.group === "diff") [p.settle_n, p.settle_amount] = [p.settle_n + 1, p.settle_amount + c(r.paid)];
  }
  for (const x of Object.values(g)) [x.paid, x.balance] = [x.paid / 100, x.balance / 100];
  const wait = rows.filter((r) => (r.close_warn || r.close_block) && !r.closable);
  const locked = { n: wait.length, amount: sumOf(wait, (r) => c(r.remaining)) / 100 };
  return { locked, groups: g, plan: { ...p, settle_amount: p.settle_amount / 100 } };
}

/** ตัวเลือกติ๊กทุกราย: over = ได้รับสูงกว่า, all = ทั้งสูงกว่าและต่ำกว่า (ผู้ใช้สั่ง 22 ธ.ค. 2569: ส่วนใหญ่ไม่มีเงินมาเพิ่ม เอาออกเองเฉพาะรายที่ต้องรอ) */
export type BulkMode = "over" | "all";
/** แถวที่ตัวเลือกนั้นติ๊ก: ปิดได้และไม่มีคำเตือน รวมแถวที่ตัดแล้วแต่ยังค้าง ; ไม่รวมรายที่ถูกเรียกคืน ต้องตรวจก่อนว่าจะอุทธรณ์ไหม (ผู้ใช้เลือก 23 ธ.ค. 2569) ; VN ที่มีแต่เงิน PP ต้องตรวจเงินส่วนอื่นก่อน จึงติ๊กเองทีละราย */
export function inBulk(r: PreviewRow, mode: BulkMode): boolean {
  const left = r.remaining ?? 0;
  return r.closable && !r.close_warn && !r.recalled && r.group !== "pp" && (mode === "all" ? left !== 0 : left < 0);
}
/** เหตุที่แถวซึ่งมีส่วนต่างหรือพักไว้ไม่อยู่ในตัวเลือกติ๊กทุกราย */
export const BULK_SKIP = { recall: "ถูกเรียกคืน", warn: "ต้องตรวจก่อนติ๊ก", locked: "ปิดไม่ได้", waiting: "รอตัดใบเสร็จอื่น", lens: "หนี้เลนส์รออุทธรณ์", held: "พักไว้", pp: "มีแต่เงิน PP" } as const;
export type BulkSkip = keyof typeof BULK_SKIP;
function skipOf(r: PreviewRow): BulkSkip | null {
  if (r.group === "held") return "held";
  if (r.closable) return r.group === "pp" ? "pp" : r.recalled ? "recall" : r.close_warn ? "warn" : null;
  if (r.close_warn || r.close_block) return "locked";
  if (!r.refs?.some((x) => x.remaining !== 0)) return null;
  return r.waiting?.length ? "waiting" : "lens"; // ไม่รอใบอื่นและไม่มีเหตุอื่น = เหลือเฉพาะหนี้เลนส์ (closes)
}
export type BulkClose = { keys: string[]; parts: CloseParts };
export type BulkSummary = Record<BulkMode, BulkClose> & { skip: Record<BulkSkip, number> };
const NO_PARTS: CloseParts = { over: { n: 0, amount: 0 }, under: { n: 0, amount: 0 } };
/** ตัวเลือกติ๊กทุกรายจากทุกแถวของเอกสาร/ใบเสร็จ (ไม่ใช่หน้าที่แสดง) */
export function bulkClose(rows: PreviewRow[]): BulkSummary {
  const pick = (mode: BulkMode): BulkClose => {
    const picked = rows.filter((r) => inBulk(r, mode));
    return { keys: picked.map((r) => r.key), parts: closeTotals(NO_PARTS, picked.map((row) => ({ on: true, row }))) };
  };
  const skip: BulkSummary["skip"] = { recall: 0, warn: 0, locked: 0, waiting: 0, lens: 0, held: 0, pp: 0 };
  for (const r of rows) {
    const why = skipOf(r);
    if (why) skip[why]++;
  }
  return { over: pick("over"), all: pick("all"), skip };
}
/**
 * รายที่จะปิดส่วนต่าง (keys = close ของ POST) และแถว diff ที่จะลง : bulk = ตัวเลือกติ๊กทุกรายที่เลือกอยู่ (null = ติ๊กเองทีละราย),
 * picks = ที่ผู้ใช้ติ๊กหรือเอาออกเองทีละราย ชนะตัวเลือกติ๊กทุกราย และยังอยู่เมื่อเปลี่ยนตัวเลือก
 */
export function closeSelection(bulk: BulkClose | null, picks: Iterable<{ on: boolean; row: Pick<PreviewRow, "key" | "close_parts"> }>): BulkClose {
  const inSet = new Set(bulk?.keys);
  const own = new Map([...picks].map((p) => [p.row.key, p]));
  const keys = new Set([...inSet].filter((k) => own.get(k)?.on !== false));
  for (const p of own.values()) if (p.on) keys.add(p.row.key);
  return { keys: [...keys], parts: closeTotals(bulk?.parts ?? NO_PARTS, [...own.values()].filter((p) => p.on !== inSet.has(p.row.key))) };
}

/** แถว diff ที่จะลงหลังเปลี่ยนช่องติ๊ก (changed = แถวที่ต่างจาก base: on = เพิ่ม, off = เอาออก) ; ใช้แสดงก่อนยืนยันให้ตรงกับที่ POST ลง */
export function closeTotals(base: CloseParts, changed: Iterable<{ on: boolean; row: Pick<PreviewRow, "close_parts"> }>): CloseParts {
  const sum = (k: keyof CloseParts) => {
    let { n } = base[k], c = cents(base[k].amount);
    for (const { on, row } of changed) {
      const p = row.close_parts?.[k];
      if (!p) continue;
      n += on ? p.n : -p.n;
      c += on ? cents(p.amount) : -cents(p.amount);
    }
    return { n, amount: c / 100 };
  };
  return { over: sum("over"), under: sum("under") };
}

/** ปิดส่วนต่างของรายนี้ไหม: เฉพาะที่ส่งมาใน close (ไม่มีค่าเริ่มต้น ; keep ของแท็บเก่าไม่มีผล) */
export const shouldClose = (r: PreviewRow, close: Set<string>) => r.closable && close.has(r.key);

/**
 * แถวที่จะลง ar_ledger: แต่ละบรรทัด STM ที่ยังไม่ตัด แบ่งยอดให้หนี้ที่คงเหลือมากก่อน ส่วนเกินลงหนี้สุดท้าย (คงเหลือเก็บไว้)
 * แล้วรายที่ปิดส่วนต่าง ลง diff ให้ทุกหนี้ที่ยังคงเหลือเป็น 0 อ้างบรรทัดสุดท้ายของรายในไฟล์ (unique (stm_row_id, ref, kind))
 * entryDate = วันออกใบเสร็จ ; ไม่มีแถว amount 0 (constraint ar_ledger amount <> 0)
 * cut (UC ผู้ป่วยใน) = ตัดเฉพาะกองทุนของใบเสร็จที่เลือกตาม cutPlan หนึ่งแถวต่อ (บรรทัด, หนี้, กองทุน)
 */
export function planSettle(lines: StmLine[], debts: DebtRow[], opts: { entryDate: string; close: (r: PreviewRow) => boolean; cut?: Cut }): SettleEntry[] {
  const entries: SettleEntry[] = [];
  for (const item of itemsOf(lines, debts, opts.cut)) {
    if (!item.debts.length) continue;
    const plan = opts.cut && cutPlan(item, opts.cut);
    const r = rowOf(item, plan);
    if (r.group === "held") continue;
    const doClose = r.closable && opts.close(r);
    const closeDate = diffDate(item.lines, opts.entryDate, opts.cut);
    const row = (d: Debt, kind: "settle" | "diff", amount: number, note: string, lineId: string): SettleEntry => ({
      source: "stm", kind, ref: d.ref, vn: d.vn, an: d.an, patient_type: d.patient_type, ref_date: d.ref_date, entry_date: kind === "diff" ? closeDate : opts.entryDate,
      pttype: d.pttype, hipdata_code: d.hipdata_code, hospmain: d.hospmain, hospmain_chwpart: d.hospmain_chwpart, account_code: d.account_code,
      amount: baht(amount), note, stm_row_id: lineId,
    });
    const last = item.lines[item.lines.length - 1].id;
    const closeRow = (d: Debt) => row(d, "diff", -d.balance, isPpOnly(item) ? "ปิดส่วนต่างค่าบริการ PP (ไม่ใช่รับเงิน PP)" : d.balance > 0 ? "ได้รับต่ำกว่าลูกหนี้" : "ได้รับสูงกว่าลูกหนี้", last);
    if (plan) {
      for (const a of plan.allocs) entries.push({ ...row(a.debt, "settle", -a.amount, "รับชำระตาม STM", a.line.id), settle_key: a.key });
      if (doClose) entries.push(...plan.debts.filter(closes).map(closeRow));
      continue;
    }
    const { debts: after, allocs } = linePlan(item);
    for (const a of allocs) entries.push(row(a.debt, "settle", -a.amount, a.amount > 0 ? "รับชำระตาม STM" : "STM เรียกคืน", a.line.id));
    if (doClose) entries.push(...closingDebts({ ...item, debts: after }).map(closeRow));
  }
  return entries;
}

/** UC ผู้ป่วยใน: ผลต่อสมุดรายวันถ้าตัดใบที่แสดงตอนนี้ (บาท) */
export type CutSummary = {
  /** ส่วนปรับลดค่าแรง (4301020105.265) ที่ชุดนี้จะลง ; booked = ชุดก่อนหน้าของไฟล์ลงแล้ว */
  labor: number; labor_booked: boolean;
  /** ยอดของใบนี้ที่ยังตัดไม่ได้ (พักไว้หรือไม่พบหนี้) */
  left: number;
};
/** labor ใช้กติกาเดียวกับ CUT_BATCH_INSERT_SQL: ชุดแรกของไฟล์ที่ตัดกองทุน IP ลงทั้งยอด ชุดถัดไป 0 ; batches = ชุดตัดหนี้เดิมของไฟล์ */
export function cutSummary(lines: StmLine[], debts: DebtRow[], cut: Cut, deduction: string | number, batches: Pick<SettleBatch, "settle_keys">[]): CutSummary {
  const entries = planSettle(lines, debts, { entryDate: "", close: () => false, cut });
  const open = sumOf(lines.filter(isNormal), (l) => sumOf(openKeys(l).filter((k) => cut.keys.includes(k)), (k) => keyCents(l, k)));
  const labor_booked = batches.some((b) => b.settle_keys?.includes("IP"));
  return {
    labor: !labor_booked && entries.some((e) => e.settle_key === "IP") ? cents(deduction) / 100 : 0, labor_booked,
    left: (open + sumOf(entries, (e) => cents(e.amount))) / 100,
  };
}
/** คำเตือนก่อนยืนยันเมื่อตัดใบนี้ได้ไม่ครบ (null = ครบ) ; fmt = formatBaht ของผู้เรียก */
export function leftWarning(c: CutSummary, fmt: (n: number) => string): string | null {
  if (!c.left) return null;
  const left = `ใบเสร็จนี้ยังตัดไม่ได้ ${fmt(c.left)} บาท`;
  return c.labor
    ? `${left} แต่ชุดนี้จะลงปรับลดค่าแรงเต็ม ${fmt(c.labor)} บาท เงินฝากในสมุดรายวันจะยังไม่ตรงเงินโอนจนกว่าจะตัดครบ`
    : `${left} เงินส่วนนี้จะยังไม่เข้าสมุดรายวันจนกว่าจะตัดครบ`;
}

/** ตัวอย่างที่แสดง (shown) เป็นผลของคำขอล่าสุด (asked) ไหม ; load เปลี่ยนทุกครั้งที่เลือกใบหรือโหลดใหม่ จึงกันตัวอย่างเก่าที่ค้างระหว่างโหลด โหลดไม่สำเร็จ หรือกลับมาใบเดิม */
export type SettleView = { batch: string; load: string };
export const isCurrentView = (asked: SettleView, shown: { batch?: string | null; load: string | null }) =>
  asked.load === shown.load && (!asked.batch || asked.batch === shown.batch);
/** ตัวอย่างที่ฟอร์มเห็นล่าสุด ; changed = ข้อมูลเปลี่ยนโดยไม่ได้โหลดใหม่, confirm = สิ่งที่กดยืนยันค้างไว้ */
export type SeenPreview = Pick<SettleSummary, "load" | "fingerprint"> & { changed: boolean; confirm: string | null };
/** ตัวอย่างเปลี่ยน = ล้างการยืนยันทันที ลายนิ้วมือที่กลับมาเป็นค่าเดิมจึงไม่เรียกปุ่มยืนยันกลับมา */
export const seePreview = (seen: SeenPreview, { load, fingerprint }: Pick<SettleSummary, "load" | "fingerprint">): SeenPreview =>
  seen.load === load && seen.fingerprint === fingerprint ? seen : { load, fingerprint, changed: seen.load === load, confirm: null };

/** คำขอตัดหนี้ที่ไม่สำเร็จ: ไม่มีคำตอบ (status undefined) 5xx หรือ 2xx ที่อ่านไม่ได้ = ไม่ทราบผล เพราะ server อาจบันทึกไปแล้ว ; 4xx = ไม่ได้บันทึก ใช้เหตุของ server */
export function postFailure(status: number | undefined, error: string | undefined): { unknown: boolean; error: string } {
  if (status && status >= 400 && status < 500) return { unknown: false, error: error ?? `ตัดลูกหนี้ไม่สำเร็จ (HTTP ${status})` };
  const why = [status ? `HTTP ${status}` : "ไม่ได้รับคำตอบจากเซิร์ฟเวอร์", ...(error ? [error] : [])].join(": ");
  return { unknown: true, error: `ยังไม่ทราบว่าตัดลูกหนี้สำเร็จหรือไม่ (${why}) คำขอนี้อาจบันทึกไปแล้วหรือยังทำงานอยู่ ระบบกำลังโหลดตัวอย่างใหม่และล้างช่องติ๊กกับการยืนยันแล้ว รอสักครู่ โหลดหน้าใหม่ แล้วตรวจ "ประวัติการตัด" ก่อนลองใหม่` };
}
/** กด "ตัดลูกหนี้" และ "ยืนยันตัดลูกหนี้" ได้ไหม ; reason = เหตุที่ใบเสร็จยังใช้ไม่ได้ */
export const canSettle = (f: { current: boolean; saving: boolean; reason: string | null; needReceipt: boolean; settleN: number; closeN: number }) =>
  f.current && !f.saving && !f.reason && !f.needReceipt && f.settleN + f.closeN > 0;

/** แผนต่อหนี้ของรายเดียว (modal รายละเอียด) จาก planSettle ตัวเดียวกับตอนตัด: diff = ส่วนต่างที่ลงเมื่อติ๊กปิดส่วนต่าง ; ยอดเป็นบาท */
export type DebtPlan = { ref: string; before: number; settle: number; after: number; diff: number };
export function debtPlans(lines: StmLine[], debts: DebtRow[], entryDate: string, cut?: Cut): DebtPlan[] {
  const entries = planSettle(lines, debts, { entryDate, close: () => true, cut });
  return debts.map((d) => {
    const sum = (kind: SettleEntry["kind"]) => entries.filter((e) => e.ref === d.ref && e.kind === kind).reduce((s, e) => s + cents(e.amount), 0);
    const before = cents(d.balance), settle = sum("settle");
    return { ref: d.ref, before: before / 100, settle: settle / 100, after: (before + settle) / 100, diff: sum("diff") / 100 };
  });
}

export const MAX_RECEIPT_NO = 50;
/** key ใน close/warned ต่อคำขอ: ติ๊กทุกรายส่งทุก key ของเอกสารเป็นรายการเดียว (100,000 key ราว 2 MB ต่ำกว่า proxyClientMaxBodySize) */
const MAX_KEYS = 100_000;
const KEY_RE = /^(OP:\d{12}|IP:\d{1,12})$/;
/** เลขที่ REP 9 หลัก (บางชนิดยาวกว่า) ตามคอลัมน์ rep_no varchar(12) */
export const REP_NO_RE = /^\d{6,12}$/;
/** ชุดโอน SMT "<วันที่โอน>|<batchNo>" (ReceiptPart.smt_batch) */
export const SMT_BATCH_RE = /^\d{4}-\d{2}-\d{2}\|[^|\s]{1,50}$/;
/** เอกสารหนึ่งอย่าง: stm_file_id หรือ rep_no (อีกตัว null) ; smt_batch = ใบเสร็จที่เลือกของ STM UC ผู้ป่วยใน
 * receipt_*: เอกสารที่กรอกใบเสร็จเอง = ใบที่จะลง ; smt_batch และ rep_no = ใบที่ผู้ใช้ยืนยัน ใช้เทียบกับใบของเงินโอนเท่านั้น (receiptChanged) */
export type SettleBody = {
  stm_file_id: string | null; rep_no: string | null; smt_batch?: string; receipt_date: string; receipt_no: string | null; close: Set<string>;
  /** คำเตือน (close_warn) ที่ผู้ใช้เห็นตอนติ๊ก ต่อ key ; ไม่ตรงกับที่คำนวณใน lock = 409 */
  warned: Map<string, CloseWarn>;
  /** SettleSummary.fingerprint ของตัวอย่างที่ยืนยัน ; null = หน้ารุ่นเก่าไม่ส่ง (route ตอบ 409) */
  fingerprint: string | null;
};

/** "YYYY-MM-DD" ที่มีจริงในปฏิทิน (Date.parse รับ 30 ก.พ.) */
export const isRealDate = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

/** body ของ POST /api/fund/ar-settle { stm_file_id [+ smt_batch] | rep_no, ... } ; smt_batch/rep_no ต้องส่งทั้ง receipt_date และ receipt_no (null = ใบไม่มีเลขที่) ของใบที่ยืนยัน ; เอกสารอื่น receipt_date ตั้งแต่ min (วันเริ่มสมุด) ถึง today ; receipt_no ว่าง = null (route บังคับเมื่อมีรับชำระ) */
export function parseSettleBody(raw: unknown, today: string, min: string): SettleBody | { error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const id = b.stm_file_id == null ? null : String(b.stm_file_id);
  const rep = b.rep_no == null ? null : String(b.rep_no);
  if ((id === null) === (rep === null)) return { error: "ระบุ stm_file_id หรือ rep_no อย่างใดอย่างหนึ่ง" };
  if (id !== null && !/^\d{1,15}$/.test(id)) return { error: "stm_file_id ไม่ถูกต้อง" };
  if (rep !== null && !REP_NO_RE.test(rep)) return { error: "rep_no ไม่ถูกต้อง" };
  const keys = (v: unknown) => (v == null ? [] : Array.isArray(v) && v.length <= MAX_KEYS && v.every((k) => typeof k === "string" && KEY_RE.test(k)) ? (v as string[]) : null);
  const close = keys(b.close);
  if (!close) return { error: "รายการปิดส่วนต่างไม่ถูกต้อง" };
  const warned = Object.entries((b.warned ?? {}) as object);
  if (warned.length > MAX_KEYS || !warned.every(([k, v]) => KEY_RE.test(k) && typeof v === "string" && Object.hasOwn(CLOSE_WARN, v))) return { error: "คำเตือนก่อนปิดส่วนต่างไม่ถูกต้อง" };
  const doc = { stm_file_id: id, rep_no: rep, close: new Set(close), warned: new Map(warned as [string, CloseWarn][]), fingerprint: typeof b.fingerprint === "string" ? b.fingerprint : null };
  const date = b.receipt_date;
  if (b.smt_batch != null || rep !== null) {
    if (b.smt_batch != null && (id === null || typeof b.smt_batch !== "string" || !SMT_BATCH_RE.test(b.smt_batch))) return { error: "smt_batch ไม่ถูกต้อง" };
    const no = b.receipt_no;
    if (!isRealDate(date))
      return { error: "วันที่ใบเสร็จที่ยืนยันไม่ถูกต้อง โหลดหน้าใหม่แล้วตรวจอีกครั้ง" };
    if (no !== null && (typeof no !== "string" || !no.trim() || no.length > MAX_RECEIPT_NO)) return { error: "เลขที่ใบเสร็จที่ยืนยันไม่ถูกต้อง โหลดหน้าใหม่แล้วตรวจอีกครั้ง" };
    return { ...doc, ...(b.smt_batch != null ? { smt_batch: b.smt_batch as string } : {}), receipt_date: date, receipt_no: no };
  }
  if (!isRealDate(date) || date < min || date > today)
    return { error: "วันที่ออกใบเสร็จต้องอยู่ระหว่างวันเริ่มสมุดลูกหนี้ถึงวันนี้" };
  if (b.receipt_no != null && typeof b.receipt_no !== "string") return { error: "เลขที่ใบเสร็จไม่ถูกต้อง" };
  const no = (b.receipt_no ?? "").trim();
  if (no.length > MAX_RECEIPT_NO) return { error: `เลขที่ใบเสร็จยาวได้ไม่เกิน ${MAX_RECEIPT_NO} ตัวอักษร` };
  return { ...doc, receipt_date: date, receipt_no: no || null };
}
