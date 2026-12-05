// เงินโอนที่ได้รับ (/fund/ar-transfer) แบบ pure ไม่มี import ค่า จึงรันทดสอบด้วย node ได้ตรง (transfer.test.mjs)
// แถว SMT (budgetSummaryByVendorReport/search) -> ar_transfer ; กองทุนจับคู่บัญชีด้วย fund_key ใน ar_transfer_fund_map

/** field ของแถว SMT ที่ใช้ (หนึ่งแถวต่อรายการโอนในชุด postingDate + batchNo) */
export type SmtTransferRow = {
  budgetSource: string;
  postingDate: string; // พ.ศ. YYYYMMDD
  batchNo: string;
  refDocNo: string | null;
  /** ปี พ.ศ. 2 หลัก + กองทุน/กองทุนย่อย/รายการ 2 หลักต่อชั้น เช่น "69010101" */
  mouGrpCode: string;
  /** บัญชีที่ SMT แนะนำ (บางแถวเป็น " ") */
  mophId: string | null;
  mophDesc: string | null;
  fundDescr: string | null;
  efundDesc: string | null;
  /** ยอดโอนสุทธิ = amount − wait − debt */
  total: number;
  pmntStts: string; // P = โอนแล้ว, W = รอโอน
};

/** ฝั่งของ mapping: ALL = ทั้งกองทุน ; OP/IP = แถว SMT ฝั่งนั้น (ar_transfer_fund_map.side) */
export type FundSide = "ALL" | "OP" | "IP";
export type FundMapEntry = { account_code: string | null; ignore: boolean };
/** แถว ar_transfer เดิมของ smt_key (edited = updated_by ไม่ NULL = เคยแก้ยอด บัญชี หรือวันที่โอน, received = ลงรับแล้ว) */
export type ExistingTransfer = { amount: string | number; account_code: string; edited: boolean; cancelled: boolean; received?: boolean };

export type TransferInsert = {
  smt_key: string; transfer_date: string; ref_doc_no: string | null; fund_key: string; fund_name: string; account_code: string; amount: number;
};
export type NewFund = { fund_key: string; side: FundSide; fund_name: string; smt_account_name: string | null };
export type UnmappedFund = { fund_key: string; fund_name: string; n: number; total: number };
export type ImportCounts = {
  /** เพิ่มใหม่ */ new: number;
  /** ยอด/บัญชีเปลี่ยนตาม SMT หรือ mapping (แถวที่การเงินยังไม่แก้) */ updated: number;
  unchanged: number;
  /** การเงินแก้ ยกเลิก หรือลงรับแล้ว ไม่ทับ */ kept: number;
  /** รายการของกองทุนที่ยังไม่จับคู่บัญชี */ unmapped: number;
  /** รายการของกองทุนที่ตั้งว่าไม่ใช้ */ ignored: number;
  /** รอโอน (pmntStts W) */ pending: number;
};
export type ImportPlan = {
  inserts: TransferInsert[];
  updates: { smt_key: string; account_code: string; amount: number }[];
  newFunds: NewFund[];
  unmapped: UnmappedFund[];
  counts: ImportCounts;
};

export const ACCOUNT_RE = /^\d{10}\.(\d{3}|\d{5})$/;
const cents = (n: number | string) => Math.round(Number(n) * 100);
const trim = (s: string | null | undefined) => s?.trim() ?? "";

/** "25691113" -> "2026-11-13" */
export const smtIso = (be: string) => `${+be.slice(0, 4) - 543}-${be.slice(4, 6)}-${be.slice(6, 8)}`;

/** กองทุนของแถว: ไม่รวมปีใน mouGrpCode ให้คีย์เดิมข้ามปีงบ ; mophId อยู่ในคีย์เพราะ SMT แยกบัญชีในกองทุนย่อยเดียวกัน (P&P BASIC มีทั้ง .217/.223/.243) */
export const fundKey = (r: Pick<SmtTransferRow, "budgetSource" | "mophId" | "mouGrpCode">) =>
  `${trim(r.budgetSource)}|${trim(r.mophId)}|${/^\d{8}$/.test(r.mouGrpCode) ? r.mouGrpCode.slice(2) : trim(r.mouGrpCode)}`;

/** คีย์ธรรมชาติของแถวโอน (ข้อมูลจริงปีงบ 2569–2570 ไม่ซ้ำ) */
export const smtKey = (r: SmtTransferRow) =>
  [trim(r.budgetSource), r.postingDate, trim(r.batchNo), trim(r.refDocNo), trim(r.mouGrpCode), trim(r.mophId)].join("|");

/** ช่องของแถว SMT ที่ใช้หา mapping และบัญชี */
type FundRow = Pick<SmtTransferRow, "budgetSource" | "refDocNo" | "mouGrpCode" | "mophId">;
/** แยกกลับจาก smtKey (refDocNo = ช่องระหว่าง 3 ช่องแรกกับ 2 ช่องท้าย) */
function keyRow(key: string): FundRow {
  const p = key.split("|");
  return { budgetSource: p[0], refDocNo: p.slice(3, -2).join("|"), mouGrpCode: p.at(-2) ?? "", mophId: p.at(-1) ?? "" };
}

/** ปีงบ พ.ศ. ของงบ = 2 หลักแรกของ mouGrpCode ("69010101" -> 2569) ; null = ไม่ใช่ 8 หลัก */
export const budgetYear = (mouGrpCode: string | null | undefined) => (/^\d{8}$/.test(trim(mouGrpCode)) ? 2500 + +trim(mouGrpCode).slice(0, 2) : null);
/** ปีงบของแถวที่นำเข้าแล้ว จาก smt_key (mouGrpCode คือช่องรองสุดท้าย ; ช่องท้ายเป็น mophId ไม่มี "|") */
export const keyBudgetYear = (smtKey: string | null) => (smtKey ? budgetYear(smtKey.split("|").at(-2)) : null);
/** ปีงบ พ.ศ. ของวันโอน "25691009" -> 2570 */
const transferFy = (be: string) => +be.slice(0, 4) + (+be.slice(4, 6) >= 10 ? 1 : 0);
/** แหล่งเงินและปีงบที่ใช้ถาม SMT ของแถว จาก smt_key (transfer_date แก้ได้ จึงใช้แทนไม่ได้) */
export function keyQuery(key: string) {
  const [source, posting] = key.split("|");
  return { source, fy: transferFy(posting) };
}

/** แถว SMT ที่คีย์ยังอยู่ใน SMT สถานะโอนแล้ว = เงินเข้าจริง ไม่นำมาลงบัญชีไม่ได้ (การเงิน 3 ธ.ค. 2569 ข้อ 15) */
export const LIVE_IN_SMT = "ยังไม่ได้ยกเลิก: รายการนี้ยังอยู่ใน SMT แปลว่าเงินเข้าจริง ต้องลงรับ";
export const liveInSmt = (key: string, smt: SmtTransferRow[]) => smt.some((x) => smtKey(x) === key && x.pmntStts === "P");

/**
 * ยอด (บาท) ของรายการเดิมใน SMT ตอนนี้ หรือเหตุที่นำแถวที่ยกเลิกกลับมาไม่ได้ ; ต้องมีคีย์เดิมรายการเดียวและโอนแล้ว
 * คีย์หาย = เงินก้อนเดียวกันอาจอยู่ในแถวใหม่ ลงบัญชีสองแถวได้ ; คีย์เดิมแต่ยอดเปลี่ยน = เงินก้อนเดิม นำกลับด้วยยอดปัจจุบัน ; ยอด 0 = ไม่มีเงิน (การนำเข้าก็ข้าม)
 */
export function restoreAmount(key: string, smt: SmtTransferRow[]): { total: number } | { error: string } {
  const [now, ...more] = smt.filter((x) => smtKey(x) === key);
  if (!now) return { error: "ยังไม่ได้นำรายการกลับมา: ไม่พบรายการเดิมใน SMT แล้ว อาจเปลี่ยนเป็นรายการใหม่ ให้ดึงจาก SMT แล้วตรวจรายการปัจจุบันของชุดโอนนี้" };
  if (more.length) return { error: "ยังไม่ได้นำรายการกลับมา: SMT มีรายการนี้ซ้ำ จึงตรวจยอดไม่ได้ ให้แจ้งทีมพัฒนา" };
  if (now.pmntStts !== "P") return { error: "ยังไม่ได้นำรายการกลับมา: สถานะใน SMT ตอนนี้ยังไม่ใช่โอนแล้ว ลองใหม่เมื่อ SMT โอนแล้ว" };
  if (!cents(now.total)) return { error: "ยังไม่ได้นำรายการกลับมา: ยอดใน SMT ตอนนี้เป็น 0 จึงไม่มีเงินให้ลงรับ" };
  return { total: cents(now.total) / 100 };
}

/**
 * รายการโอนของงบปีงบก่อนวันโอน (เช่น OP REFER/P&P fee schedule งวดปีก่อน) ไม่นับในรายได้เหมาจ่ายของปีที่โอน
 * การเงินให้ลงบัญชีนี้แทนบัญชีของกองทุน (ยกเว้นงวดที่ตัดรายตัว ดู bookAccount) ; จัดสรรพลางก่อนต้นปีงบ (8 ต.ค.) ใช้ mouGrpCode ของปีงบใหม่ จึงไม่ย้าย
 */
export const PRIOR_YEAR_ACCOUNT = { code: "3102010102.201", name: "กำไร/ขาดทุนสะสมจากข้อผิดพลาดเงินกองทุน UC ปีก่อน" };

export const fundName = (r: Pick<SmtTransferRow, "efundDesc" | "fundDescr">) => trim(r.efundDesc) || trim(r.fundDescr);

/** ฝั่งของแถว SMT จากเลขงวด REP/STM ต้น refDocNo ("6909_IP_02", "6909_OP_01_อุทธรณ์") ; null = ไม่ระบุ (DDSA..., OP REFER..., งบจัดสรร) */
export const rowSide = (r: Pick<SmtTransferRow, "refDocNo">): "OP" | "IP" | null => (/^\d{4}_(OP|IP)_/.exec(trim(r.refDocNo))?.[1] as "OP" | "IP" | undefined) ?? null;

/** ส่งจาก route (loadDebtorRule): accounts = บัญชีลูกหนี้ที่ตัดรายตัว (ar_account.settles_by_stm), ledgerStart = LEDGER_START */
export type DebtorRule = { accounts: Set<string>; ledgerStart: string };
/** เดือนบริการและครั้งที่ของงวดเดียวกับ ipMonth (คอลัมน์ period_month/run_no ของ stm_file) ; null = ไม่ใช่งวดเปล่าๆ */
export function ipPeriod(ref: string | null): { month: string; run: number } | null {
  const month = ipMonth(ref);
  return month ? { month: `${month}-01`, run: +trim(ref).slice(-2) } : null;
}
/** เดือนบริการ (YYYY-MM ค.ศ.) ของงวด STM ผู้ป่วยในเปล่าๆ "6908_IP_02" ; null = OP, ไม่มีงวด หรือมีคำต่อท้าย ("_อุทธรณ์", "(ยกเลิก Rerun)") */
function ipMonth(ref: string | null): string | null {
  const m = /^(\d{2})(0[1-9]|1[0-2])_IP_\d{2}$/.exec(trim(ref));
  return m && `${2500 + +m[1] - 543}-${m[2]}`;
}
/** แถวผู้ป่วยในที่ตัดรายตัวที่ /fund/ar-settle ไม่ได้ (ไม่ใช่งวดเปล่าๆ หรืองวดก่อนเริ่มสมุด) ถ้าลงลูกหนี้ไว้ = เงินยังไม่ลงสมุด */
export const unsettledIp = (ref: string | null, ledgerStart: string) => rowSide({ refDocNo: ref }) === "IP" && (ipMonth(ref) ?? "") < ledgerStart.slice(0, 7);
/** ป้ายของหน้าเงินโอน: อุทธรณ์ผู้ป่วยในยอดบวกที่รอออกใบเสร็จ ได้บัญชีตอนลงรับ (isIpAppeal ต้องใช้ smt_key ซึ่งหน้าไม่มี ; แถว P&P ไม่อยู่ในบัญชีลูกหนี้ตัดรายตัว) */
export const appealOnReceipt = (ref: string | null, amount: number) => cents(amount) > 0 && appealMonth(ref) !== null;

/** เงินเรียกคืน UC IP ทุกกองทุนของปีงบเดียวกัน ไม่เปิดหนี้ (การเงิน 1 ธ.ค. 2569 ; เลนส์/AE/INST/DMIS 3 ธ.ค. 2569 ข้อ 12 หักจากค่าภาระงาน) ; ชื่อเดียวกับส่วนต่างในสมุดรายวัน */
export const RECALL_ACCOUNT = { code: "4301020105.231", name: "ส่วนต่างค่ารักษาที่สูงกว่าข้อตกลง" };
/** เงิน UC IP ที่มาหลังตัดหนี้ครบ และเงินอุทธรณ์ยอดบวกที่ไม่มีหนี้ให้ตัด ของปีงบเดียวกัน (การเงิน 3 ธ.ค. 2569 ข้อ 13, 2 ธ.ค. 2569 ข้อ 9.1) = diff_over_code ของ .202 */
export const LATE_ACCOUNT = { code: "4301020105.232", name: "ส่วนต่างค่ารักษาที่ต่ำกว่าข้อตกลง" };
const APPEAL = "_อุทธรณ์";
const appealMonth = (ref: string | null) => (trim(ref).endsWith(APPEAL) ? ipMonth(trim(ref).slice(0, -APPEAL.length)) : null);
/** mophId เป็นลูกหนี้/รายได้ UC (1102050101/4301020105) และไม่ใช่ P&P ; mophId อื่น (เช่น 2103010103.101 เงินจัดสรรล่วงหน้า) ไม่ใช่เงินที่ตัดจากค่ารักษา */
const ucCareFund = (smtKey: string | null) => {
  const parts = smtKey?.split("|") ?? [];
  return parts[0] === "UC" && /^(1102050101|4301020105)\./.test(parts.at(-1) ?? "") && parts.at(-2)?.slice(-6) !== PP_FUND;
};
/**
 * แถวที่ สปสช. เรียกคืนเงิน UC IP: งวดอุทธรณ์ IP ยอดติดลบ ทุกกองทุนของ ucCareFund ดูจากข้อมูล SMT ไม่ใช่ account_code ที่เปลี่ยนตามปีงบ
 * กองทุน P&P (PP_FUND) ไม่นับ: การเงินยังไม่ตอบว่าเงินเรียกคืน P&P ลง .231 (ฐานจริงมี 2 แถว −32,500.00 ของ 4301020105.223) จึงใช้กฎเดิมของ P&P
 */
export function isIpRecall(r: { smt_key: string | null; ref_doc_no: string | null; amount: string | number }): boolean {
  return ucCareFund(r.smt_key) && cents(r.amount) < 0 && appealMonth(r.ref_doc_no) !== null;
}
/** เงินอุทธรณ์ UC IP ยอดบวก (กองทุนเดียวกับ isIpRecall): ตอนลงรับ lateReasons ตรวจหนี้คงเหลือของรายในส่วนอุทธรณ์ของงวดก่อนเสมอ */
export const isIpAppeal = (r: { smt_key: string | null; ref_doc_no: string | null; amount: string | number }) =>
  ucCareFund(r.smt_key) && cents(r.amount) > 0 && appealMonth(r.ref_doc_no) !== null;
/**
 * บัญชีของเงิน UC IP ที่ lateReasons ตัดสินว่าไม่มีหนี้ให้ตัด (null = แถวไม่ใช่แบบนี้): งวดตรงตัวที่กองทุนตัดแล้ว (ข้อ 13) หรืออุทธรณ์ยอดบวก (ข้อ 9.1)
 * ปีงบดูจากเลขงวด เหมือนเงินเรียกคืน: ก่อนปีงบของวันที่ใบเสร็จ = PRIOR_YEAR_ACCOUNT ; ปีเดียวกัน ยอดบวก = LATE_ACCOUNT, ยอดติดลบ = RECALL_ACCOUNT (กฎเงินเรียกคืน)
 */
export function lateAccount(r: { smt_key: string | null; amount: string | number }, receiptDate: string): string | null {
  if (!r.smt_key || !ucCareFund(r.smt_key)) return null;
  const ref = keyRow(r.smt_key).refDocNo;
  const month = ipMonth(ref) ?? (isIpAppeal({ ...r, ref_doc_no: ref }) ? appealMonth(ref) : null);
  if (!month) return null;
  return isoFy(month) < isoFy(receiptDate) ? PRIOR_YEAR_ACCOUNT.code : cents(r.amount) < 0 ? RECALL_ACCOUNT.code : LATE_ACCOUNT.code;
}

/** เงินเหมาจ่ายติดลบที่ลงรับหลังตัดหนี้เหมาจ่ายของเดือนในปีงบเดียวกันแล้ว (pool .214 ที่ชุดตัดใช้ส่วนต่าง .229, การเงิน 3 ธ.ค. 2569 ข้อ 14) ; ดู capLateAccount */
export const CAP_LATE_ACCOUNT = { code: "4301020105.229", name: "ส่วนต่างค่ารักษาที่สูงกว่าเหมาจ่ายรายหัว" };

/** กองทุน P&P (6 หลักท้ายของ mouGrpCode) เงิน PP fee schedule เป็นรายได้ ไม่ใช้ตัดลูกหนี้ ; งวดปีงบ 2569 ที่รับหลัง 1 ต.ค. 2569 ลง PRIOR_YEAR_ACCOUNT (การเงิน 1 ธ.ค. 2569) */
const PP_FUND = "160301", PP_REVENUE = "4301020105.223";

/**
 * บัญชีที่ลงของเงินโอนที่จับคู่บัญชี account ไว้ (ใช้ทั้งตอนนำเข้า ลงรับ และรายละเอียดกองทุน) ; fy = ปีงบของวันโอน/วันที่ใบเสร็จ
 * UC ผู้ป่วยในงวดเปล่าๆ ที่เข้าลูกหนี้ตัดรายตัว (สมุดรายวันข้าม เพราะลงตอนตัดด้วย STM):
 *   งวดตั้งแต่เดือนเริ่มสมุด = คงบัญชีลูกหนี้ แม้งบปีของ SMT เป็นปีก่อน (การเงิน 1 ธ.ค. 2569: ข้ามปีงบดูวันที่ของหนี้ ส่วนต่างลง PRIOR_YEAR_ACCOUNT ตอนตัด ดู journalLines)
 *   งวดก่อนเดือนเริ่มสมุด = PRIOR_YEAR_ACCOUNT เสมอ เพราะไม่มีหนี้ให้ตัด ถ้าคงบัญชีลูกหนี้เงินจะหายจากสมุดรายวัน
 * เงินเรียกคืน UC IP ทุกกองทุน (isIpRecall) รวมงวดก่อนเริ่มสมุด: ปีงบของเดือนงวดเท่ากับ fy = RECALL_ACCOUNT, ก่อนนั้น = PRIOR_YEAR_ACCOUNT ไม่ใช้งบปีของ SMT ; งวดของปีงบหลัง fy (ผิดปกติ) ใช้กฎที่เหลือ
 *   shortcut: ปีงบดูจากเลขงวด แต่ STM หนึ่งงวดมีบริการของเดือนก่อนหน้าปนได้ งวดต้นปีงบจึงอาจมีบริการปีก่อน, แยกตามวันจำหน่ายรายตัวเมื่อ ar-settle ตัดส่วนอุทธรณ์ได้
 * UC ที่เหลือ: งบปีก่อน = PRIOR_YEAR_ACCOUNT ไม่งั้นตามที่จับคู่ (ผู้ป่วยนอกทุกกรณี เพราะเงิน STM OP ส่วนใหญ่ไม่มีหนี้ให้ตัด ; บัญชีอื่น, ไม่มีงวด, มีคำต่อท้ายเช่น _อุทธรณ์)
 *   เงินที่มาหลังตัดหนี้และอุทธรณ์ยอดบวกได้บัญชีจริงตอนลงรับ (lateReasons แล้ว receiptAccount late) ค่าที่นี่เป็นแค่ค่าระหว่างรอออกใบเสร็จ
 *   PP_FUND ที่จับคู่ลูกหนี้ตัดรายตัวไว้ใช้ PP_REVENUE แทน กันสมุดข้ามเงินที่ไม่มีการตัดหนี้ แม้มีคนตั้ง mapping กลับ
 * LGO ลงลูกหนี้ .801/.802 เสมอ เพราะตัดรายตัวด้วย REP
 */
function bookAccount(r: { smt_key: string; amount: string | number }, account: string, fy: number, rule: DebtorRule): string {
  const { budgetSource, refDocNo: ref, mouGrpCode: mou } = keyRow(r.smt_key);
  if (budgetSource !== "UC") return account;
  const recall = isIpRecall({ ...r, ref_doc_no: ref }) ? appealMonth(ref) : null;
  if (recall && isoFy(recall) <= fy) return isoFy(recall) < fy ? PRIOR_YEAR_ACCOUNT.code : RECALL_ACCOUNT.code;
  if (mou.slice(-6) === PP_FUND && rule.accounts.has(account)) account = PP_REVENUE;
  const month = rule.accounts.has(account) ? ipMonth(ref) : null;
  if (month) return month < rule.ledgerStart.slice(0, 7) ? PRIOR_YEAR_ACCOUNT.code : account;
  const by = budgetYear(mou);
  return by !== null && by < fy ? PRIOR_YEAR_ACCOUNT.code : account;
}
const smtAccount = (r: SmtTransferRow, account: string, rule: DebtorRule) =>
  bookAccount({ smt_key: smtKey(r), amount: r.total }, account, transferFy(r.postingDate), rule);

/** คีย์ของ Map mapping ต่อ (fund_key, side) */
export const mapKey = (fundKey: string, side: FundSide) => `${fundKey}#${side}`;

/** mapping ของแถว: ของฝั่ง OP/IP ที่ตั้งแล้ว (มีบัญชีหรือไม่ใช้) ก่อน ไม่งั้นของทั้งกองทุน ; undefined = กองทุนที่ไม่เคยเห็น */
export function findMapping(map: Map<string, FundMapEntry>, fk: string, side: "OP" | "IP" | null): FundMapEntry | undefined {
  const s = side ? map.get(mapKey(fk, side)) : undefined;
  return s && (s.account_code || s.ignore) ? s : map.get(mapKey(fk, "ALL"));
}

// shortcut: ต้อกระจก (DMIS) IP ที่ไม่ใช่งวดเปล่าๆ ใช้ mapping ALL เหมือนก่อนแยกฝั่ง IP เพราะ ar-settle ตัดส่วนอุทธรณ์ไม่ได้, เอาออกเมื่อการเงินตอบวิธีลงอุทธรณ์
const CATARACT_FUNDS = ["UC|4301020105.228|010406", "UC|1102050101.222|010402"];
function rowMapping(map: Map<string, FundMapEntry>, r: FundRow, side: "OP" | "IP" | null): FundMapEntry | undefined {
  const fk = fundKey(r);
  return findMapping(map, fk, side === "IP" && CATARACT_FUNDS.includes(fk) && !ipMonth(r.refDocNo) ? null : side);
}

/**
 * แผนนำเข้า: ข้ามรอโอน ยอด 0 และกองทุนที่ยังไม่จับคู่/ไม่ใช้ (กองทุนที่ไม่เคยเห็นได้แถว mapping ว่างใน newFunds)
 * map คีย์ด้วย mapKey ; กองทุนที่มีทั้งแถว OP และ IP ได้แถว mapping ว่างของ OP/IP เพิ่ม ให้ admin แยกบัญชีได้ (ว่าง = ใช้ตาม ALL)
 * บัญชีที่ลงตาม bookAccount ; แถวเดิมที่การเงินแก้ ยกเลิก หรือลงรับแล้วไม่แตะ (ใบเสร็จออกตามยอดนั้นแล้ว)
 * แถวใหม่/แถวที่อัปเดตเป็นรอออกใบเสร็จ ยังไม่ลงบัญชี งวดที่ปิดจึงไม่กัน (งวดปิดดูที่วันที่ใบเสร็จตอนลงรับ)
 */
export function planImport(
  rows: SmtTransferRow[], map: Map<string, FundMapEntry>, existing: Map<string, ExistingTransfer>, rule: DebtorRule,
  /** ฝั่งของเลขที่ REP (refDocNo ของ LGO ไม่มี _OP_/_IP_) จาก rep_row ; ไม่พบ = ใช้ mapping ALL */
  repSides: Map<string, "OP" | "IP"> = new Map(),
): ImportPlan {
  const counts: ImportCounts = { new: 0, updated: 0, unchanged: 0, kept: 0, unmapped: 0, ignored: 0, pending: 0 };
  const plan: ImportPlan = { inserts: [], updates: [], newFunds: [], unmapped: [], counts };
  const unmapped = new Map<string, UnmappedFund>();
  const sides = new Map<string, { op: boolean; ip: boolean; r: SmtTransferRow }>();
  const sideOf = (r: SmtTransferRow) => rowSide(r) ?? repSides.get(trim(r.refDocNo)) ?? null;
  for (const r of rows) {
    const side = sideOf(r);
    if (side) {
      const s = sides.get(fundKey(r)) ?? { op: false, ip: false, r };
      if (side === "OP") s.op = true;
      else s.ip = true;
      sides.set(fundKey(r), s);
    }
    if (r.pmntStts !== "P") {
      counts.pending++;
      continue;
    }
    if (!cents(r.total)) continue;
    const fk = fundKey(r);
    const m = rowMapping(map, r, side);
    if (!m) {
      plan.newFunds.push({ fund_key: fk, side: "ALL", fund_name: fundName(r), smt_account_name: trim(r.mophDesc) || null });
      map.set(mapKey(fk, "ALL"), { account_code: null, ignore: false }); // กองทุนเดียวกันแถวถัดไปไม่เพิ่มซ้ำ
    }
    const mapped = m?.account_code ?? null;
    if (m?.ignore) {
      counts.ignored++;
      continue;
    }
    if (!mapped) {
      counts.unmapped++;
      const u = unmapped.get(fk) ?? { fund_key: fk, fund_name: fundName(r), n: 0, total: 0 };
      u.n++;
      u.total = (cents(u.total) + cents(r.total)) / 100;
      unmapped.set(fk, u);
      continue;
    }
    const account = smtAccount(r, mapped, rule);
    const key = smtKey(r);
    const date = smtIso(r.postingDate);
    const amount = cents(r.total) / 100;
    const old = existing.get(key);
    if (old?.edited || old?.cancelled || old?.received) counts.kept++;
    else if (old && cents(old.amount) === cents(amount) && old.account_code === account) counts.unchanged++;
    else if (old) {
      plan.updates.push({ smt_key: key, account_code: account, amount });
      counts.updated++;
    } else {
      plan.inserts.push({ smt_key: key, transfer_date: date, ref_doc_no: trim(r.refDocNo) || null, fund_key: fk, fund_name: fundName(r), account_code: account, amount });
      counts.new++;
    }
  }
  for (const [fk, s] of sides) {
    if (!s.op || !s.ip) continue;
    for (const side of ["OP", "IP"] as const) {
      if (!map.has(mapKey(fk, side))) plan.newFunds.push({ fund_key: fk, side, fund_name: fundName(s.r), smt_account_name: trim(s.r.mophDesc) || null });
    }
  }
  plan.unmapped = [...unmapped.values()].sort((a, b) => a.fund_key.localeCompare(b.fund_key));
  return plan;
}

/* ---------- รายละเอียดกองทุน (modal ในตาราง "กองทุนใน SMT") ---------- */

/** field เพิ่มของแถว SMT ที่แสดงในรายละเอียด (ไม่มีข้อมูลบุคคล) */
export type SmtDetailRow = SmtTransferRow & { fundGroupDescr?: string | null; amount?: number; wait?: number; debt?: number; countRecord?: number };
export type FundLine = {
  date: string; ref_doc_no: string | null; batch_no: string; mou_grp_code: string; budget_year: number | null;
  group: string | null; fund: string; account: string | null; account_name: string | null;
  amount: number; wait: number; debt: number; total: number; status: string; paid: boolean; count: number | null;
  /** นำเข้าแล้วลง PRIOR_YEAR_ACCOUNT แทนบัญชีที่จับคู่ (bookAccount) */
  prior_year: boolean;
  side: "OP" | "IP" | null;
};
export type FundYear = { budget_year: number | null; n: number; total: number };
export type FundSideTotal = { side: "OP" | "IP" | null; n: number; total: number };
/** sides: ยอดโอนแล้วแยก OP/IP/ไม่ระบุ (ว่าง = ไม่มีแถว OP/IP เลย) */
export type FundDetail = { lines: FundLine[]; n: number; total: number; pending: number; pending_total: number; years: FundYear[]; sides: FundSideTotal[] };

export const PAYMENT_STATUS: Record<string, string> = { P: "โอนแล้ว", W: "รอโอน" };

/** รายการโอนของกองทุน fund_key เรียงวันโอน ; ยอดรวมไม่นับรอโอน (แยกเป็น pending) และแยกตามงบปี ; map/rule เดียวกับ planImport */
export function fundDetail(rows: SmtDetailRow[], key: string, map: Map<string, FundMapEntry>, rule: DebtorRule): FundDetail {
  const lines = rows
    .filter((r) => fundKey(r) === key)
    .map((r): FundLine => {
      const by = budgetYear(r.mouGrpCode);
      const mapped = rowMapping(map, r, rowSide(r))?.account_code ?? "";
      const account = smtAccount(r, mapped, rule);
      return {
        date: smtIso(r.postingDate), ref_doc_no: trim(r.refDocNo) || null, batch_no: trim(r.batchNo), mou_grp_code: trim(r.mouGrpCode), budget_year: by,
        group: trim(r.fundGroupDescr) || null, fund: fundName(r), account: trim(r.mophId) || null, account_name: trim(r.mophDesc) || null,
        amount: r.amount ?? r.total, wait: r.wait ?? 0, debt: r.debt ?? 0, total: r.total,
        status: PAYMENT_STATUS[r.pmntStts] ?? r.pmntStts, paid: r.pmntStts === "P", count: r.countRecord ?? null,
        prior_year: account !== mapped && account === PRIOR_YEAR_ACCOUNT.code,
        side: rowSide(r),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.batch_no.localeCompare(b.batch_no));
  const years = new Map<number | null, { n: number; c: number }>();
  let c = 0, pc = 0;
  for (const l of lines) {
    if (!l.paid) {
      pc += cents(l.total);
      continue;
    }
    c += cents(l.total);
    const y = years.get(l.budget_year) ?? { n: 0, c: 0 };
    y.n++;
    y.c += cents(l.total);
    years.set(l.budget_year, y);
  }
  const paid = lines.filter((l) => l.paid);
  const sides = lines.some((l) => l.side)
    ? (["OP", "IP", null] as const)
        .map((side) => {
          const ls = paid.filter((l) => l.side === side);
          return { side, n: ls.length, total: ls.reduce((s, l) => s + cents(l.total), 0) / 100 };
        })
        .filter((s) => s.n > 0)
    : [];
  return {
    lines, n: paid.length, total: c / 100, pending: lines.length - paid.length, pending_total: pc / 100,
    years: [...years].sort(([a], [b]) => (a ?? 0) - (b ?? 0)).map(([budget_year, y]) => ({ budget_year, n: y.n, total: y.c / 100 })),
    sides,
  };
}

/** บัญชีที่แสดงก่อน (รายได้เหมาจ่ายที่รอบตัดหนี้สิ้นเดือนใช้) */
export const PRIMARY_ACCOUNTS = ["4301020105.214", "4301020105.217"];

/** months/total = รับแล้วตามเดือนของวันที่ใบเสร็จ ; pending = รอออกใบเสร็จ (ทุกปีงบ) */
export type SummaryRow = { account_code: string; months: Record<string, number>; total: number; pending: number };

/** ยอดรับต่อบัญชีต่อเดือน (YYYY-MM ของ receipt_date ; null = รอออกใบเสร็จ) แถวที่ส่งมาต้องไม่ยกเลิก ; .214/.217 ขึ้นก่อนเสมอแม้ยังไม่มียอด */
export function summarize(rows: { account_code: string; receipt_date: string | null; amount: string | number }[]): SummaryRow[] {
  const acc = new Map<string, Map<string, number>>(PRIMARY_ACCOUNTS.map((c) => [c, new Map()]));
  for (const r of rows) {
    const m = acc.get(r.account_code) ?? new Map<string, number>();
    const month = r.receipt_date?.slice(0, 7) ?? "pending";
    m.set(month, (m.get(month) ?? 0) + cents(r.amount));
    acc.set(r.account_code, m);
  }
  const rank = (c: string) => (PRIMARY_ACCOUNTS.includes(c) ? PRIMARY_ACCOUNTS.indexOf(c) : PRIMARY_ACCOUNTS.length);
  return [...acc]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([account_code, m]) => {
      const months = [...m].filter(([k]) => k !== "pending");
      return {
        account_code,
        months: Object.fromEntries(months.map(([k, c]) => [k, c / 100])),
        total: months.reduce((s, [, c]) => s + c, 0) / 100,
        pending: (m.get("pending") ?? 0) / 100,
      };
    });
}

/* ---------- ตรวจ body ของการเพิ่มเอง/แก้/ยกเลิก ---------- */

export const MAX_NOTE = 500;
export type TransferInput = { transfer_date: string; account_code: string; amount: number; note: string | null };
type Err = { error: string };

function validDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s); // เดือน 13 = Invalid Date ซึ่ง toISOString จะ throw
}

/** วันที่ (from..today) บัญชี ยอด (≠ 0 ไม่เกิน 2 ทศนิยม ติดลบได้ เช่น ถูกหักคืน) และหมายเหตุ */
export function parseTransferInput(b: unknown, from: string, today: string): TransferInput | Err {
  const x = (b ?? {}) as Record<string, unknown>;
  if (!validDate(x.transfer_date) || x.transfer_date < from || x.transfer_date > today) return { error: "วันที่โอนต้องอยู่ระหว่างวันเริ่มสมุดลูกหนี้ถึงวันนี้" };
  const account = typeof x.account_code === "string" ? x.account_code.trim() : "";
  if (!ACCOUNT_RE.test(account)) return { error: "รหัสบัญชีต้องเป็นรูปแบบ 4301020105.214" };
  const amount = Number(x.amount);
  if (typeof x.amount !== "number" || !Number.isFinite(amount) || !cents(amount) || Math.abs(amount) >= 1e12 || Math.abs(amount * 100 - cents(amount)) > 1e-6)
    return { error: "จำนวนเงินต้องไม่เป็น 0 และมีทศนิยมไม่เกิน 2 ตำแหน่ง" };
  if (x.note != null && typeof x.note !== "string") return { error: "หมายเหตุต้องเป็นข้อความ" };
  const note = (x.note as string | null | undefined)?.trim() || null;
  if (note && note.length > MAX_NOTE) return { error: `หมายเหตุยาวได้ไม่เกิน ${MAX_NOTE} ตัวอักษร` };
  return { transfer_date: x.transfer_date, account_code: account, amount, note };
}

/** ค่าที่ฟอร์มแก้โหลดมา เทียบกับแถวที่ล็อกแล้วก่อนเขียน (sameOriginal) ; ใบเสร็จไม่อยู่ในฟอร์ม แต่ลงรับแล้วการแก้มีผลกับบัญชี ผู้แก้จึงต้องเห็นก่อน */
export type EditOriginal = TransferInput & { receipt_no: string | null; receipt_date: string | null };
export type TransferPatch = ({ action: "edit"; original: EditOriginal } & TransferInput) | { action: "cancel"; reason: string } | { action: "restore"; reason: string };

function parseOriginal(v: unknown): EditOriginal | null {
  const { transfer_date, account_code, amount, note, receipt_no, receipt_date } = (v ?? {}) as Record<string, unknown>;
  if (!validDate(transfer_date) || typeof account_code !== "string" || !ACCOUNT_RE.test(account_code)) return null;
  if (typeof amount !== "number" || !Number.isFinite(amount) || (note !== null && typeof note !== "string")) return null;
  if ((receipt_no !== null && typeof receipt_no !== "string") || (receipt_date !== null && !validDate(receipt_date))) return null;
  return { transfer_date, account_code, amount, note, receipt_no, receipt_date };
}
/** แถวยังเท่ากับค่าที่ฟอร์มโหลดมาไหม ; ไม่เท่า = มีคนแก้ ลงรับ ยกเลิกการรับ หรือ SMT อัปเดตแล้ว */
export const sameOriginal = (cur: Omit<EditOriginal, "amount"> & { amount: string | number }, o: EditOriginal) =>
  cur.receipt_no === o.receipt_no && cur.receipt_date === o.receipt_date && cur.transfer_date === o.transfer_date && cur.account_code === o.account_code && cents(cur.amount) === cents(o.amount) && (cur.note ?? "") === (o.note ?? "");

/** { id, action: "edit", ...TransferInput, original } หรือ { id, action: "cancel" | "restore", reason } */
export function parseTransferPatch(b: unknown, from: string, today: string): ({ id: string } & TransferPatch) | Err {
  const x = (b ?? {}) as Record<string, unknown>;
  const id = typeof x.id === "string" || typeof x.id === "number" ? String(x.id) : "";
  if (!/^\d{1,18}$/.test(id)) return { error: "id ไม่ถูกต้อง" };
  if (x.action === "cancel" || x.action === "restore") {
    const reason = typeof x.reason === "string" ? x.reason.trim() : "";
    if (!reason || reason.length > MAX_NOTE) return { error: `กรอกเหตุผลที่${x.action === "cancel" ? "ไม่นำรายการนี้มาลงบัญชี" : "นำรายการนี้กลับมา"} ไม่เกิน ${MAX_NOTE} ตัวอักษร` };
    return { id, action: x.action, reason };
  }
  if (x.action !== "edit") return { error: "action ต้องเป็น edit, cancel หรือ restore" };
  const original = parseOriginal(x.original);
  if (!original) return { error: "ยังไม่ได้บันทึก: หน้านี้ไม่ได้ส่งค่าเดิมของรายการ โหลดหน้าใหม่แล้วลองอีกครั้ง" };
  const input = parseTransferInput(x, from, today);
  return "error" in input ? input : { id, action: "edit", ...input, original };
}

/** pending = รอออกใบเสร็จ (ยังไม่ลงบัญชี ไม่นับใน pool เหมาจ่าย), received = รับแล้ว (ลงบัญชีตามวันที่ใบเสร็จ) */
export const STATUS_LABEL: Record<"pending" | "received" | "cancelled", string> = { pending: "รอออกใบเสร็จ", received: "รับแล้ว", cancelled: "ยกเลิก" };

/* ---------- ลงรับเงินโอน (ใบเสร็จ) ---------- */

/** แถวรอออกใบเสร็จ (ไม่ยกเลิก receipt_date NULL) ; batch = batchNo ใน smt_key, manual = null (ลงรับรายแถว) */
export type PendingLine = {
  id: string; source: "smt" | "manual"; transfer_date: string; batch: string | null; ref_doc_no: string | null; fund_name: string | null;
  account_code: string; amount: string | number;
  /** ใบเสร็จของแถวอื่นในชุดเดียวกันที่ลงรับแล้ว (ชุดรับไม่ครบ เช่น SMT เพิ่มรายการหลังลงรับ) */
  batch_receipt_no: string | null;
};
export type PendingBatch = {
  key: string; transfer_date: string; batch: string | null; n: number; amount: number; batch_receipt_no: string | null;
  lines: (Omit<PendingLine, "amount" | "batch_receipt_no"> & { amount: number })[];
};

/** หนึ่งชุดโอน = (วันที่โอน, batchNo) ของ SMT เงินชุดเดียวกันเข้าธนาคารเป็นก้อนเดียว ; manual แยกรายแถว ; เรียงวันที่โอน */
export function pendingBatches(rows: PendingLine[]): PendingBatch[] {
  const out = new Map<string, PendingBatch & { c: number }>();
  for (const { batch_receipt_no, amount, ...r } of rows) {
    const batch = r.source === "smt" ? r.batch : null;
    const key = batch ? `${r.transfer_date}|${batch}` : `id:${r.id}`;
    const b = out.get(key) ?? { key, transfer_date: r.transfer_date, batch, n: 0, amount: 0, c: 0, lines: [], batch_receipt_no: null };
    b.n++;
    b.c += cents(amount);
    b.lines.push({ ...r, amount: Number(amount) });
    b.batch_receipt_no ??= batch_receipt_no;
    out.set(key, b);
  }
  return [...out.values()]
    .map(({ c, ...b }) => ({ ...b, amount: c / 100 }))
    .sort((a, b) => a.transfer_date.localeCompare(b.transfer_date) || a.key.localeCompare(b.key));
}

/** ปีงบ พ.ศ. ของวันที่หรือเดือน ISO "2026-10-02", "2026-10" -> 2570 */
const isoFy = (d: string) => +d.slice(0, 4) + 543 + (+d.slice(5, 7) >= 10 ? 1 : 0);

/**
 * บัญชีตอนลงรับ: แถว SMT ที่การเงินยังไม่แก้ ตัดสินด้วย bookAccount อีกครั้งตามปีงบของวันที่ใบเสร็จ เพราะลงบัญชีตามวันที่ใบเสร็จ
 * (เช่น โอน 30 ก.ย. ออกใบเสร็จ ต.ค. = เงินงบปีก่อนที่รับในปีงบใหม่) ; ไม่หา mapping ใหม่ การลงรับใช้ receiveAccount
 * late = lateReasons ตัดสินว่าไม่มีหนี้ให้ตัด: ใช้ lateAccount แม้แถวที่แก้แล้ว เพราะบัญชีลูกหนี้ตัดรายตัวทำให้เงินหายจากสมุดรายวัน
 */
export function receiptAccount(
  r: { smt_key: string | null; account_code: string; amount: string | number; edited: boolean }, receiptDate: string, rule: DebtorRule, late = false,
): string {
  const settled = late ? lateAccount(r, receiptDate) : null;
  if (settled) return settled;
  return r.edited || !r.smt_key ? r.account_code : bookAccount({ smt_key: r.smt_key, amount: r.amount }, r.account_code, isoFy(receiptDate), rule);
}

/**
 * บัญชีของการลงรับ: แถว UC ที่ยังไม่แก้เริ่มจากบัญชีที่จับคู่ปัจจุบันเหมือนนำเข้า ไม่ใช่บัญชีที่บันทึกไว้ ซึ่งเก่าได้
 * (รับครั้งก่อนคนละปีงบแล้วยกเลิกการรับ หรือ mapping เปลี่ยนระหว่างที่แถวถูกยกเลิก) ; แก้เอง LGO และเพิ่มเองใช้บัญชีที่บันทึกไว้
 * ไม่มี mapping ที่ใช้ได้: ทุกบัญชีที่เป็นไปได้ให้ผลเดียวกัน = ใช้ผลนั้น, ผลขึ้นกับ mapping = null (ห้ามเดา ต้องจับคู่ก่อน)
 */
export function receiveAccount(
  r: Parameters<typeof receiptAccount>[0], receiptDate: string, rule: DebtorRule, map: Map<string, FundMapEntry>, late = false,
): string | null {
  const book = (account_code: string) => receiptAccount({ ...r, account_code }, receiptDate, rule, late);
  const row = r.edited || !r.smt_key ? null : keyRow(r.smt_key);
  if (row?.budgetSource !== "UC") return book(r.account_code);
  const mapped = rowMapping(map, row, rowSide(row));
  if (mapped?.account_code && !mapped.ignore) return book(mapped.account_code);
  // "" แทนบัญชีที่ไม่ใช่ลูกหนี้ตัดรายตัว (bookAccount ดูแค่ว่าเป็นลูกหนี้ตัดรายตัวหรือไม่)
  const [only, ...rest] = new Set(["", ...rule.accounts].map(book));
  return only && !rest.length ? only : null;
}

/**
 * แถวรอออกใบเสร็จที่จะเข้าบัญชี account เมื่อลงรับในวันใดวันหนึ่งของ dates (วันละปีงบ) ตาม receiveAccount ไม่ใช่บัญชีที่บันทึกไว้
 * unknown = บัญชีขึ้นกับ mapping ที่ยังไม่มี และมีบัญชีที่จับคู่ได้ซึ่งทำให้เป็น account ; ไม่มีบัญชีใดให้ผลนี้ = ไม่เกี่ยวกับ account
 */
export function pendingInto<T extends Parameters<typeof receiptAccount>[0]>(
  rows: T[], account: string, dates: string[], rule: DebtorRule, map: Map<string, FundMapEntry>,
): (T & { unknown: boolean })[] {
  return rows.flatMap((r): (T & { unknown: boolean })[] => {
    const got = dates.map((date) => ({ date, code: receiveAccount(r, date, rule, map) }));
    if (got.some((x) => x.code === account)) return [{ ...r, unknown: false }];
    const maybe = (date: string) => [account, ...rule.accounts].some((account_code) => receiptAccount({ ...r, account_code }, date, rule) === account);
    return got.some((x) => x.code === null && maybe(x.date)) ? [{ ...r, unknown: true }] : [];
  });
}

/** เอกสารตัดหนี้รายตัวที่ใช้เงินโอนแถวนี้ (คอลัมน์ของ ar_settle_batch) ; UC = ชุดโอน, อปท. = เลขที่ REP ของ scheme ; เพิ่มเอง = ไม่มี */
export function settleRef(r: { smt_key: string | null; transfer_date: string; ref_doc_no: string | null }): { smt_batch: string | null; rep_no: string | null; rep_scheme: string | null } {
  const [source, , batch] = r.smt_key?.split("|") ?? [];
  if (!source) return { smt_batch: null, rep_no: null, rep_scheme: null };
  return source === "UC" ? { smt_batch: `${r.transfer_date}|${batch}`, rep_no: null, rep_scheme: null } : { smt_batch: null, rep_no: r.ref_doc_no, rep_scheme: source };
}

/** ชุดโอนของ SMT "YYYY-MM-DD|batchNo" จาก smt_key ซึ่งแก้ไม่ได้ ; ต้องตรงกับ smt_batch ที่ ar-gl/receipt.ts บันทึกในประวัติส่งออก (ไม่มีแหล่งเงิน UC/LGO) */
export const exportBatch = (smtKey: string) => `${smtIso(smtKey.split("|")[1])}|${smtKey.split("|")[2]}`;

/** ช่องของ smt_key ที่ lateFund ใช้ (เหมือน TRANSFERS_SQL ของ ar-settle) */
export function fundOfKey(smtKey: string) {
  const p = smtKey.split("|");
  return { source: p[0], batch_no: p[2], fund: p.at(-2)?.slice(-6) ?? "", moph_id: p.at(-1) ?? "" };
}

/** ใบเสร็จของชุดตัดหนี้ที่ใช้เงินโอนแล้ว ; receipt_no null = แถวที่ migration ถือว่ารับแล้ว */
export type UsedReceipt = { receipt_no: string | null; receipt_date: string };
/** ใบเสร็จที่จะลงรับตรงกับใบที่ใช้ตัดหนี้แล้วไหม (ยังไม่ตัด = ใช้ใบไหนก็ได้ ; ใบที่ไม่มีเลขที่เทียบแค่วันที่) */
export const sameReceipt = (used: UsedReceipt[], r: ReceiptFields) =>
  !used.length || used.some((u) => u.receipt_date === r.receipt_date && (u.receipt_no === null || u.receipt_no === r.receipt_no));

export const MAX_RECEIPT_NO = 30;
export type ReceiptFields = { receipt_no: string; receipt_date: string };

/** เลขที่ใบเสร็จ (ไม่ว่าง ≤ 30 ตัว) และวันที่ใบเสร็จ (from..today) ; ไม่ก่อนวันที่โอน/งวดปิด route ตรวจกับข้อมูลจริง */
export function parseReceiptFields(b: unknown, from: string, today: string): ReceiptFields | Err {
  const x = (b ?? {}) as Record<string, unknown>;
  const no = typeof x.receipt_no === "string" ? x.receipt_no.trim() : "";
  if (!no || no.length > MAX_RECEIPT_NO) return { error: `กรอกเลขที่ใบเสร็จ ไม่เกิน ${MAX_RECEIPT_NO} ตัวอักษร` };
  if (!validDate(x.receipt_date) || x.receipt_date < from || x.receipt_date > today) return { error: "วันที่ใบเสร็จต้องไม่ก่อนวันที่โอนและไม่เกินวันนี้" };
  return { receipt_no: no, receipt_date: x.receipt_date };
}

/** จำนวนและยอดที่ผู้ใช้เห็นก่อนยืนยัน server เทียบกับแถวจริงใน lock */
export type Seen = { n: number; amount: number };
const parseSeen = ({ n, amount }: Record<string, unknown>): Seen | null =>
  typeof n === "number" && Number.isInteger(n) && n >= 1 && typeof amount === "number" && Number.isFinite(amount) ? { n, amount } : null;

/** ใบเสร็จหนึ่งใบของชุดโอน: scheme = ช่องแรกของ smt_key (UC/LGO) เพราะวันที่โอน + batchNo ไม่ได้กันสองแหล่งซ้ำกัน */
export type ReceiptBatch = { scheme: string; transfer_date: string; batch: string; receipt_no: string | null; receipt_date: string } & Seen;

/** แถว SMT ที่รับแล้วและไม่ยกเลิก -> ใบเสร็จของชุดโอนที่แถวอยู่ (rows ต้องมีทุกแถวของวันที่โอนนั้น) */
export function receiptBatches<T extends {
  smt_key: string | null; transfer_date: string; receipt_no: string | null; receipt_date: string | null; cancelled_at: string | null; amount: string | number;
}>(rows: T[]): Map<T, ReceiptBatch> {
  const byKey = new Map<string, ReceiptBatch>(), out = new Map<T, ReceiptBatch>();
  for (const r of rows) {
    const [scheme, , batch] = r.smt_key?.split("|") ?? [];
    if (!batch || !r.receipt_date || r.cancelled_at) continue;
    const key = JSON.stringify([scheme, r.transfer_date, batch, r.receipt_date, r.receipt_no]);
    const b = byKey.get(key) ?? { scheme, transfer_date: r.transfer_date, batch, receipt_no: r.receipt_no, receipt_date: r.receipt_date, n: 0, amount: 0 };
    b.n++;
    b.amount = (cents(b.amount) + cents(r.amount)) / 100;
    byKey.set(key, b);
    out.set(r, b);
  }
  return out;
}

export type ReceiptAction =
  | ({ action: "receive"; target: { transfer_date: string; batch: string } | { id: string }; seen: Seen; ids?: string[] } & ReceiptFields)
  | { action: "unreceive"; id: string; reason: string }
  | { action: "unreceive"; target: ReceiptBatch; reason: string };

/** ReceiptBatch จาก body ; receipt_no ต้องส่งมาเสมอ (null = ใบที่ไม่มีเลขที่) กันลืมส่งแล้วไปยกเลิกใบที่ไม่มีเลขที่ */
function parseReceiptBatch(x: Record<string, unknown>): ReceiptBatch | null {
  const { scheme, transfer_date, receipt_no, receipt_date } = x;
  const seen = parseSeen(x);
  const batch = typeof x.batch === "string" ? x.batch.trim() : "";
  if (typeof scheme !== "string" || !/^[A-Z]{1,10}$/.test(scheme) || !validDate(transfer_date) || !batch || batch.length > 50 || !validDate(receipt_date)) return null;
  if (receipt_no !== null && (typeof receipt_no !== "string" || !receipt_no.trim() || receipt_no.length > MAX_RECEIPT_NO)) return null;
  return seen && { scheme, transfer_date, batch, receipt_no, receipt_date, ...seen };
}

/** แถวสูงสุดต่อชุดโอนที่เลือกรับเฉพาะที่เหลือได้ (ชุดจริงมีไม่กี่สิบแถว) */
const MAX_IDS = 500;
/** { action: "receive", (transfer_date + batch) หรือ id, n, amount, ids?, receipt_no, receipt_date } (ids = รับเฉพาะรายการที่เหลือของชุดที่มีเงินมาหลังตัดหนี้ ต้องตรงกับแถวที่รับได้ทุกแถว) หรือ { action: "unreceive", id หรือ ...ReceiptBatch, reason } (มี id = รายแถวเสมอ) */
export function parseReceiptAction(b: unknown, from: string, today: string): ReceiptAction | Err {
  const x = (b ?? {}) as Record<string, unknown>;
  const id = typeof x.id === "string" || typeof x.id === "number" ? String(x.id) : null;
  if (id !== null && !/^\d{1,18}$/.test(id)) return { error: "id ไม่ถูกต้อง" };
  if (x.action === "unreceive") {
    const reason = typeof x.reason === "string" ? x.reason.trim() : "";
    const target = id ? null : parseReceiptBatch(x);
    if (!id && !target) return { error: "ระบุ id หรือชุดโอนและใบเสร็จที่จะยกเลิกการรับให้ครบ" };
    if (!reason || reason.length > MAX_NOTE) return { error: `กรอกเหตุผลที่ยกเลิกการรับ ไม่เกิน ${MAX_NOTE} ตัวอักษร` };
    return target ? { action: "unreceive", target, reason } : { action: "unreceive", id: id!, reason };
  }
  if (x.action !== "receive") return { error: "action ต้องเป็น receive หรือ unreceive" };
  const fields = parseReceiptFields(x, from, today);
  if ("error" in fields) return fields;
  const seen = parseSeen(x);
  if (!seen) return { error: "ยังไม่ได้ลงรับ: หน้านี้ไม่ได้ส่งจำนวนรายการและยอดที่แสดง โหลดหน้าใหม่แล้วลองอีกครั้ง" };
  const ids = x.ids;
  if (ids !== undefined && (id || !Array.isArray(ids) || !ids.length || ids.length > MAX_IDS || !ids.every((v) => typeof v === "string" && /^[1-9]\d{0,17}$/.test(v)) || new Set(ids).size !== ids.length))
    return { error: "รายการที่เลือกรับไม่ถูกต้อง โหลดหน้าใหม่แล้วลองอีกครั้ง" };
  if (id) return { action: "receive", target: { id }, seen, ...fields };
  const batch = typeof x.batch === "string" ? x.batch.trim() : "";
  if (!validDate(x.transfer_date) || !batch || batch.length > 50) return { error: "ระบุชุดโอน (วันที่โอนและเลขชุด) หรือ id" };
  if (fields.receipt_date < x.transfer_date) return { error: "วันที่ใบเสร็จต้องไม่ก่อนวันที่โอน" };
  return { action: "receive", target: { transfer_date: x.transfer_date, batch }, seen, ...(ids ? { ids: ids as string[] } : {}), ...fields };
}

/* ---------- admin ยืนยันว่าแถวที่ยกเลิกถูกแทน ---------- */

/** แถวของ PAIR_SQL (แถวเดิมหรือแถวที่จะมาแทน) ; used_by = แถวที่ยืนยันว่าแถวนี้มาแทน */
export type ReplaceRow = {
  id: string; smt_key: string | null; ref_doc_no: string | null; fund_key: string | null; amount: string; smt_amount: string | null;
  cancelled_at: string | null; replacement_id: string | null; smt_seen_at: string | null; created_at: string; used_by: string | null;
  /** ใช้เฉพาะของแถวที่มาแทน: เคยพบแถวเดิมตั้งแต่แถวนี้ถูกนำเข้าหรือหลังจากนั้น (เทียบใน PostgreSQL) ; null = เทียบไม่ได้ */
  coexisted: boolean | null;
};
/** ยอดที่ admin เห็นก่อนยืนยัน: ยอดจาก SMT ของแถวเดิม และยอดของแถวที่มาแทน */
export type ReplaceBody = { id: string; replacement_id: string; reason: string; old_amount: number; new_amount: number };

const parseId = (v: unknown) => (typeof v === "string" && /^[1-9]\d{0,17}$/.test(v) ? v : null);
function parseReason(v: unknown): string | null {
  const reason = typeof v === "string" ? v.trim() : "";
  return reason && reason.length <= MAX_NOTE ? reason : null;
}
const REPLACE_REASON = `กรอกเหตุผล ไม่เกิน ${MAX_NOTE} ตัวอักษร`;
export function parseReplace(b: unknown): ReplaceBody | Err {
  const x = (b ?? {}) as Record<string, unknown>;
  const id = parseId(x.id), replacement_id = parseId(x.replacement_id), reason = parseReason(x.reason);
  if (!id || !replacement_id) return { error: "เลือกรายการเดิมและรายการที่มาแทน" };
  if (!reason) return { error: REPLACE_REASON };
  const { old_amount, new_amount } = x;
  if (typeof old_amount !== "number" || !Number.isFinite(old_amount) || typeof new_amount !== "number" || !Number.isFinite(new_amount))
    return { error: "ยังไม่ได้ยืนยัน: หน้านี้ไม่ได้ส่งยอดที่แสดง โหลดหน้าใหม่แล้วลองอีกครั้ง" };
  return { id, replacement_id, reason, old_amount, new_amount };
}
/** { id, replacement_id (แถวที่มาแทนตามที่แสดง), reason } ของการยกเลิกการยืนยัน */
export function parseUndoReplace(b: unknown): Pick<ReplaceBody, "id" | "replacement_id" | "reason"> | Err {
  const x = (b ?? {}) as Record<string, unknown>;
  const id = parseId(x.id), replacement_id = parseId(x.replacement_id), reason = parseReason(x.reason);
  if (!id || !replacement_id) return { error: "ระบุรายการและรายการที่มาแทน" };
  return reason ? { id, replacement_id, reason } : { error: REPLACE_REASON };
}

/**
 * เหตุที่แถวเพิ่มเอง (ไม่มี smt_key) เข้าบัญชี code ไม่ได้ (null = ได้) ; accounts = บัญชี settles_by_stm อ่านใต้ lock เดียวกับที่เขียน
 * สมุดรายวันข้ามเงินโอนในบัญชีเหล่านี้เพราะลงตอนตัดรายตัว แต่แถวเพิ่มเองไม่ผูกกับเงินโอนที่ใช้ตัด เงินจึงไม่เข้าสมุดเลย ; แถวเดิมในบัญชีนี้ยังย้ายออกหรือแก้หมายเหตุได้
 * shared = บัญชีที่ไม่ settles_by_stm แต่ STM ตัดหนี้บางสิทธิในบัญชีนั้นได้ (STM_SHARED_ACCOUNTS ของ ar-settle เช่น .108/.109 ของรถไฟ):
 *   สมุดรายวันลงเงินโอนของบัญชีนี้ด้วย ถ้า STM ตัดหนี้อีก เงินนับซ้ำ จึงให้บันทึกรับเงินรายตัวแทน
 */
export const manualDebtorError = (smtKey: string | null, code: string, accounts: ReadonlySet<string>, shared: ReadonlySet<string> = new Set()): string | null =>
  smtKey ? null
  : accounts.has(code)
    ? `ยังไม่ได้บันทึก: บัญชี ${code} เป็นลูกหนี้ที่ตัดรายตัว ถ้าใช้กับรายการที่เพิ่มเอง เงินจะไม่เข้าสมุดรายวัน ให้พักเงินนี้ไว้โดยไม่ลงรับ แล้วถามหัวหน้าการเงิน ห้ามใช้บัญชีอื่นแทน`
  : shared.has(code)
    ? `ยังไม่ได้บันทึก: บัญชี ${code} มีหนี้ที่ตัดด้วย STM ถ้าเพิ่มเป็นเงินโอน เงินอาจนับซ้ำกับการตัดหนี้ ให้บันทึกรับเงินรายตัวหรือหลายรายที่หน้าลูกหนี้ตามผังบัญชีแทน`
    : null;

/** เหตุจากข้อมูลในฐานที่ยืนยันไม่ได้ (null = ตรวจกับ SMT ต่อได้) ; ตรวจก่อนถาม SMT */
export function replaceRowsError(old: ReplaceRow | undefined, rep: ReplaceRow | undefined, seen: Pick<ReplaceBody, "old_amount" | "new_amount">): string | null {
  if (!old?.cancelled_at || !old.smt_key) return "รายการเดิมต้องเป็นรายการ SMT ที่เลือกไม่นำมาลงบัญชี โหลดหน้าใหม่แล้วตรวจอีกครั้ง";
  if (!rep?.smt_key || rep.id === old.id) return "รายการที่มาแทนต้องเป็นรายการ SMT อื่น";
  if (rep.cancelled_at) return "รายการที่มาแทนถูกเลือกไม่นำมาลงบัญชี เลือกรายการอื่น";
  if (old.replacement_id === rep.id) return "ยืนยันรายการที่มาแทนนี้ไปแล้ว";
  if (rep.used_by) return "รายการนี้ยืนยันว่ามาแทนรายการอื่นแล้ว";
  if (!old.ref_doc_no || rep.ref_doc_no !== old.ref_doc_no || !old.fund_key || rep.fund_key !== old.fund_key || keyQuery(rep.smt_key).source !== keyQuery(old.smt_key).source)
    return "รายการที่มาแทนต้องมีแหล่งเงิน เลขที่เอกสาร และกองทุนเดียวกับรายการเดิม";
  if (rep.coexisted !== false)
    return "รายการนี้ไม่ได้ถูกนำเข้าหลังครั้งสุดท้ายที่ระบบพบรายการเดิม จึงยืนยันไม่ได้ว่ามาแทน อาจเป็นเงินอีกก้อน หรือ SMT อาจแสดงทั้งสองรายการชั่วคราว ให้หัวหน้าการเงินและทีมพัฒนาตรวจก่อน ระหว่างนี้ห้ามตัดหนี้เอกสารนี้ และห้ามแก้หรือเพิ่มรายการเพื่อให้ยืนยันได้";
  if (cents(old.smt_amount ?? old.amount) !== cents(seen.old_amount) || cents(rep.amount) !== cents(seen.new_amount)) return "ยอดเปลี่ยนจากที่แสดง โหลดหน้าใหม่แล้วตรวจอีกครั้ง";
  return null;
}
/**
 * เหตุจาก SMT สดที่ยืนยันไม่ได้ (null = ได้) ; smt = ทุกแถวของแหล่งเงินในปีงบของทั้งสองคีย์ (ผู้เรียกตรวจแล้วว่าดึงครบและไม่ว่าง)
 * คีย์เดิมต้องไม่มีในทุกสถานะ ส่วนแถวที่มาแทนต้องมีรายการเดียว โอนแล้ว และยอดตรงกับที่บันทึกไว้ทั้ง amount และ smt_amount ; ยอดเดิมกับยอดใหม่ต่างกันได้ (admin เห็นแล้ว)
 */
export function replaceSmtError(old: ReplaceRow, rep: ReplaceRow, smt: SmtTransferRow[]): string | null {
  if (smt.some((r) => smtKey(r) === old.smt_key)) return "ยังพบรายการเดิมใน SMT จึงไม่ใช่รายการที่ถูกแทน ให้ใช้การนำรายการกลับมา";
  const live = restoreAmount(rep.smt_key!, smt);
  if ("error" in live) return "รายการที่มาแทนต้องมีใน SMT ตอนนี้เพียงรายการเดียว สถานะโอนแล้ว และยอดไม่เป็น 0 ให้ดึงจาก SMT แล้วตรวจอีกครั้ง";
  if (cents(live.total) !== cents(rep.amount) || cents(live.total) !== cents(rep.smt_amount ?? 0)) return "ยอดของรายการที่มาแทนไม่ตรงกับ SMT ตอนนี้ ให้ดึงจาก SMT หรือตรวจยอดที่แก้ไว้ก่อน";
  return null;
}
export const SOURCE_LABEL: Record<"smt" | "manual", string> = { smt: "SMT", manual: "เพิ่มเอง" };
