// รัน: node --test src/app/api/fund/ar-settle/flow.test.mjs
// ไหลครบทุกขั้นของ UC ผู้ป่วยในด้วยฟังก์ชันจริง: แถว SMT (planImport/receiptAccount) -> ใบเสร็จ (receiptParts) ; ตั้งหนี้ (planIpd) -> ตัดทีละใบ (planSettle) -> สมุดรายวัน/งบทดลอง
// SQL ไม่ได้ทดสอบ: helper ในส่วน "แทน SQL" จำลองแค่ผลของ DEBTS_SQL, LINES_SQL.done_keys, TRANSFERS_SQL, CUT_BATCH_INSERT_SQL, DEDUCTIONS และ prior_year
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// ไฟล์ .ts import กันแบบไม่มีนามสกุลและใช้ "@/" (ตามที่ Next/TS ต้องการ) จึงแปลงให้
const src = new URL("../../../../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, src).href, ctx);
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const { LEDGER_START, crRef, lensRef, planCancels, planIpd, planOpd, toCents } = await import("../ar-sync/ledger.ts");
const { mapKey, planImport, receiptAccount } = await import("../ar-transfer/transfer.ts");
const { journalLines } = await import("../ar-journal/journal.ts");
const { GL_RECEIPT_START, glReceipts, smtCheck } = await import("../ar-gl/receipt.ts");
const { trialBalance } = await import("../ar-trial-balance/trial-balance.ts");
const { fiscalYearOf } = await import("../uc-dashboard/dashboard.ts");
const { cutOf, keyTotals, pickReceipt, planSettle, previewRows, receiptParts, receiptReason, repDebts, repGate, summarize } = await import("./settle.ts");

const BANK = "1101030102.10105", MAIN = "1102050101.202", CR = "1102050101.217", PRIOR_DIFF = "3102010102.102", LABOR = "4301020105.265";
const KEYS = ["IP", "DMIS", "AE", "HC_DRUG", "INST"];
// บัญชีตาม migration ; ทุกตัว settles_by_stm
const ACCOUNTS = {
  [MAIN]: { revenue_code: "4301020105.202", diff_under_code: "4301020105.231", diff_over_code: "4301020105.232" },
  [CR]: { revenue_code: "4301020105.245", diff_under_code: "4301020105.251", diff_over_code: "4301020105.252" },
  "1102050101.216": { revenue_code: "4301020105.244", diff_under_code: "4301020105.258", diff_over_code: "4301020105.260" },
};
const STM_ACCOUNTS = Object.keys(ACCOUNTS);
const RULE = { accounts: new Set(STM_ACCOUNTS), ledgerStart: LEDGER_START };
const RULES = {
  rights: [{ code: "UCS", name: "UC", main_hcode: "11252", books_ar: true }], pttypes: new Map([["89", "UCS"]]), cup: new Set(),
  rules: [{ right_code: "UCS", patient_type: "IP", loc: "any", account_code: MAIN, cap: null, debt_pct: null }],
};
// mapping หลัง migration 202612011520 (.216/222 และ 010406 ใน .222 เป็นค่าที่ admin ตั้ง สมมติเป็น .217)
const MAP = [
  ["UC|1102050101.202|010201", "ALL", MAIN], ["UC|4301020105.228|010406", "ALL", "4301020105.228"], ["UC|4301020105.228|010406", "IP", MAIN],
  ["UC|1102050101.216/222|010406", "ALL", CR], ["UC|1102050101.222|010406", "ALL", CR],
  ["UC|1102050101.222|010401", "ALL", CR], ["UC|1102050101.222|010402", "ALL", CR], ["UC|1102050101.222|010402", "IP", MAIN], ["UC|1102050101.222|010403", "ALL", CR], ["UC|1102050101.222|010404", "ALL", CR],
].map(([k, side, account_code]) => [mapKey(k, side), { account_code, ignore: false }]);

const c = (v) => Math.round(Number(v) * 100);
const sum = (xs, f = (x) => x) => xs.reduce((s, x) => s + c(f(x)), 0) / 100;
const fmt = (n) => n.toFixed(2);

// ---------- แทน SQL ----------

/** แถวโอน SMT -> นำเข้า -> ลงรับ -> TransferRow (TRANSFERS_SQL) ; โอนถึง 30 ก.ย. 2569 = migration ถือว่ารับแล้ว ไม่มีเลขที่ หลังจากนั้นใบเสร็จสมมติ */
function transfersOf(rows) {
  const { inserts } = planImport(rows, new Map(MAP), new Map(), RULE);
  assert.equal(inserts.length, rows.length);
  return inserts.map((t) => {
    const [, , batch_no, , mou, moph_id] = t.smt_key.split("|");
    const old = t.transfer_date <= "2026-09-30";
    const receipt_date = t.transfer_date;
    const account_code = old ? t.account_code : receiptAccount({ smt_key: t.smt_key, amount: t.amount, account_code: t.account_code, edited: false }, receipt_date, RULE);
    return {
      source: "smt", smt_key: t.smt_key, account_name: null, settles_by_stm: STM_ACCOUNTS.includes(account_code), account_code, // ช่องที่สมุดเงินรับใช้เพิ่ม
      transfer_date: t.transfer_date, batch_no, moph_id, fund: mou.slice(-6), ref_doc_no: t.ref_doc_no, amount: t.amount, receipt_date, receipt_no: old ? null : `40485/${batch_no}`,
    };
  });
}

/** สมุดของไฟล์ STM หนึ่งไฟล์ ; hisRows = ipt ที่เข้าเงื่อนไขตั้งหนี้ (ipdDue), split = ยอดหนี้ย่อย (บาทต่อ ref) */
function openBook({ hisRows, split = {}, lines, transfers = [], deduction = 0 }) {
  const ipCr = new Map(Object.entries(split).map(([ref, baht]) => [ref, toCents(baht)]));
  const set = planIpd(hisRows, new Map(), RULES, { from: LEDGER_START, to: "2026-12-01" }, "2026-12-01", ipCr);
  return { rows: set, lines, transfers, deduction, deductions: [], batches: [] };
}
const balanceOf = (b, ref) => sum(b.rows.filter((r) => r.ref === ref), (r) => r.amount);
const balances = (b) => Object.fromEntries(b.rows.filter((r) => r.kind === "set").map((r) => [r.ref, balanceOf(b, r.ref)]));
/** แทน DEBTS_SQL ; cut = แถวที่ settled นับ (settle/diff ของ source อื่น) owed = ยอดที่เหลือ */
const debtsOf = (b) => b.rows.filter((r) => r.kind === "set").map((s) => {
  const rows = b.rows.filter((x) => x.ref === s.ref), isCut = (x) => x.source !== s.source && ["settle", "diff"].includes(x.kind);
  return {
    ...s, settles_by_stm: STM_ACCOUNTS.includes(s.account_code), balance: fmt(balanceOf(b, s.ref)),
    touched: rows.some((x) => x.source !== s.source), settled: rows.some(isCut), owed: fmt(sum(rows.filter((x) => !isCut(x)), (x) => x.amount)),
    manual: fmt(sum(rows.filter((x) => x.source === "manual" && !isCut(x) && Number(x.amount) < 0), (x) => x.amount)),
  };
});
const linesOf = (b) => b.lines.map((l) => {
  const rows = b.rows.filter((r) => r.kind === "settle" && r.stm_row_id === l.id);
  return { ...l, done_keys: rows.map((r) => r.settle_key ?? ""), settled: rows.length ? fmt(-sum(rows, (r) => r.amount)) : null };
});
function partsOf(b) {
  const { totals, done } = keyTotals(linesOf(b));
  return receiptParts(totals, b.deduction, b.transfers, STM_ACCOUNTS, done);
}
const preview = (b, batch) => {
  const parts = partsOf(b);
  return previewRows(linesOf(b), debtsOf(b), [], "IP", cutOf(parts, pickReceipt(parts, batch)));
};
/** POST /api/fund/ar-settle ของใบเสร็จหนึ่งใบ คืนแถวที่ลง ; ยอดที่ลงต้องเท่าตัวอย่างที่ผู้ใช้เห็นก่อนกด */
function cut(b, batch, close = () => true) {
  const parts = partsOf(b);
  const part = pickReceipt(parts, batch);
  assert.ok(part, `ไม่พบใบ ${batch}`);
  assert.equal(receiptReason(part, fmt), null);
  const shown = preview(b, batch);
  const entries = planSettle(linesOf(b), debtsOf(b), { entryDate: part.receipt.receipt_date, close, cut: cutOf(parts, part) });
  const total = (kind) => sum(entries.filter((e) => e.kind === kind), (e) => e.amount);
  assert.equal(0 - total("settle"), summarize(shown).plan.settle_amount);
  assert.equal(total("diff"), sum(shown.filter((r) => r.closable && close(r)), (r) => r.close_amount));
  const key = (e) => [e.stm_row_id, e.ref, e.kind, e.settle_key ?? ""].join("|"); // unique ar_ledger_stm_once_uq
  const all = [...b.rows.filter((r) => r.stm_row_id), ...entries].map(key);
  assert.equal(new Set(all).size, all.length);
  const labor = !b.deductions.length && entries.some((e) => e.settle_key === "IP") ? b.deduction : 0;
  if (labor) b.deductions.push(labor);
  if (entries.length) {
    const batch_id = String(b.batches.length + 1);
    const [yymm, patient_type, run] = b.transfers[0].ref_doc_no.split("_");
    const period_month = `${2500 + +yymm.slice(0, 2) - 543}-${yymm.slice(2)}-01`;
    b.batches.push({ id: batch_id, ...part.receipt, smt_batch: batch, rep_no: null, rep_scheme: null, deduction: labor, period_month, patient_type, run_no: +run });
    b.rows.push(...entries.map((e) => ({ ...e, batch_id })));
  }
  return entries;
}
/** SMT สดที่ยอดชุดโอนตรงกับเงินโอนในระบบ */
const smtOf = (transfers) => smtCheck([2569, 2570, 2571].map((fy) => ({
  fy, source: "UC", rows: fy === 2570 ? transfers.map((t) => ({ postingDate: t.smt_key.split("|")[1], batchNo: t.smt_key.split("|")[2], total: Number(t.amount), pmntStts: "P" })) : [],
})));
/** ข้อมูลของสมุดเงินรับ GL (แทน query ของ ar-gl/receipt/sql.ts) ยังไม่เคยส่งออก */
const glOf = (b) => ({
  transfers: b.transfers, batches: b.batches, history: [], smt: smtOf(b.transfers),
  ledger: b.rows.flatMap((r) => (r.batch_id ? [{
    ...groupsOf({ rows: [r], transfers: [], deductions: [] })[0], batch_id: r.batch_id, entry_date: r.entry_date,
    lens: r.ref.endsWith(":LENS"), old_debt: r.ref_date < GL_RECEIPT_START,
    old_cash: b.rows.some((o) => o.ref === r.ref && o.kind === "settle" && o.entry_date < GL_RECEIPT_START),
    loose: false, debt_batches: r.kind === "diff" ? [...new Set(b.rows.flatMap((o) => (o.ref === r.ref && o.batch_id ? o.batch_id : [])))] : [],
  }] : [])),
});
/** ข้อมูลเดียวกันเมื่อการเงินยืนยันข้อ 14 (หนี้เลนส์) แล้ว ; ก่อนตอบ หนี้เลนส์ทุกปีไม่ปล่อย */
const after14 = (data) => ({ ...data, ledger: data.ledger.map((g) => ({ ...g, lens: false })) });

/** กลุ่มของสมุดรายวัน: ar_ledger + ar_transfer (ติดลบ = รับ) + ส่วนปรับลดค่าแรง */
const groupsOf = (b) => [
  ...b.rows.map((r) => ({
    account_code: r.account_code, account_name: null, kind: r.kind, source: r.source, n: 1, amount: r.amount, ...ACCOUNTS[r.account_code],
    prior_year: r.kind === "diff" && r.source === "stm" && fiscalYearOf(r.ref_date) < fiscalYearOf(r.entry_date),
  })),
  ...b.transfers.map((t) => ({ account_code: t.account_code, account_name: null, kind: "transfer", n: 1, amount: -t.amount, settles_by_stm: STM_ACCOUNTS.includes(t.account_code) })),
  ...b.deductions.map((amount) => ({ account_code: null, account_name: null, kind: "deduction", source: "stm", n: 1, amount })),
];

// ---------- ตรวจสมุด ----------

/** ยอดสุทธิ (เดบิต − เครดิต) ต่อบัญชีจากงบทดลอง ; เงินฝาก = "cash" */
function net(b) {
  const groups = groupsOf(b);
  const tb = trialBalance(groups.map((g) => ({ ...g, bucket: "month" })));
  assert.equal(tb.totals.dr, tb.totals.cr);
  assert.equal(tb.totals.closing_dr, tb.totals.closing_cr);
  assert.equal(tb.totals.dr, sum(journalLines(groups), (l) => l.amount));
  assert.equal(tb.missing, 0);
  const out = Object.fromEntries(tb.rows.map((r) => [r.code ?? r.type, (c(r.closing_dr ?? 0) - c(r.closing_cr ?? 0)) / 100]));
  // ลูกหนี้ในงบทดลอง = คงเหลือรายตัวของบัญชีเดียวกัน
  for (const a of STM_ACCOUNTS) assert.equal(out[a] ?? 0, sum(b.rows.filter((r) => r.account_code === a), (r) => r.amount), a);
  return out;
}
const diffs = (b) => journalLines(groupsOf(b).filter((g) => g.kind === "diff")).map((l) => [l.dr_code, l.cr_code, l.amount]);
const moved = (b) => sum(b.transfers, (t) => t.amount);

// ---------- ข้อมูล ----------

/** แถว SMT ของใบเสร็จ (วันโอน, batch, กองทุน) ; งบปี = ปีงบของเดือนบริการ (mouGrpCode) จึงเก่ากว่าวันโอนของ 3384Y/0233 */
function smtRows(period, totals, deduction, [date, batch, keys, direct]) {
  const base = {
    budgetSource: "UC", postingDate: `${+date.slice(0, 4) + 543}${date.slice(5, 7)}${date.slice(8)}`, batchNo: batch, refDocNo: period,
    mophDesc: null, fundDescr: null, efundDesc: "x", pmntStts: "P",
  };
  const yy = +period.slice(0, 2) + (+period.slice(2, 4) >= 10 ? 1 : 0);
  const row = (mophId, fund, total) => ({ ...base, mophId, mouGrpCode: `${yy}${fund}`, total });
  const direct_ = { AE: "010401", DMIS: "010402", INST: "010403", HC_DRUG: "010404" };
  if (direct) return keys.map((k) => row("1102050101.222", direct_[k], totals[k]));
  const aehc = keys.filter((k) => k === "AE" || k === "HC_DRUG");
  return keys.flatMap((k) =>
    k === "IP" ? [row(MAIN, "010201", (c(totals.IP) - c(deduction)) / 100)]
    : k === "DMIS" ? [row("4301020105.228", "010406", totals.DMIS)]
    : k === "INST" ? [row("1102050101.216/222", "010406", totals.INST)]
    : k === aehc[0] ? [row("1102050101.222", "010406", sum(aehc, (x) => totals[x]))]
    : []);
}
const stmLine = (id, an, funds, rep = {}, section = "normal") => ({
  id, patient_type: "IP", rep_no: "R1", tran_id: `T${id}`, hn: "1", vn: null, an, paid_total: fmt(sum(Object.values(funds))), done: false,
  section, fund_amounts: { ...funds, IP_CALC: 999, DMIS_CALC: 999 }, has_rep: rep !== null, cataract: null, workload: null, catinst: null, inst_rep: null, ...rep,
});
const his = (an, uc_money, dchdate) => ({ an, dchdate, pttype: "89", hipdata_code: "UCS", uc_money, hospmain: null, hospmain_chwpart: null, hospmain_type: null });
/** ใบเสร็จของไฟล์ทดลอง: [วันโอน, batch, กองทุน, ตรงตัวแบบ 3384Y?] ยอดจากบรรทัดส่วนปกติ */
const transfersFor = (period, lines, receipts, deduction = 0) => {
  const { totals } = keyTotals(lines);
  return transfersOf(receipts.flatMap((r) => smtRows(period, totals, deduction, r)));
};

// 14 ไฟล์ IP ของ UCS (ยอดส่วนปกติ วันโอน และชุดโอนจริง พิสูจน์จากฐานแล้ว) ; T = IP, DMIS, AE, HC_DRUG, INST, deduction, d1_normal
const ALL = ["IP", "DMIS", "AE", "HC_DRUG"], ALL_I = [...ALL, "INST"];
const FILES = [
  ["6810_IP_01", [6121061.38, 837000, 18654.8, 267, 150, 1118527], [["2025-12-23", "0190A", ALL_I]]],
  ["6811_IP_01", [5501866.42, 1067900, 21886.47, 759, 2800, 1118527], [["2025-12-23", "Y152", ["IP", "DMIS", "AE", "INST"]], ["2026-02-16", "0994", ["HC_DRUG"]]]],
  ["6812_IP_02", [2804886.13, 981700, 20707.67, 741], [["2026-01-30", "0869", ["IP", "DMIS", "AE"]], ["2026-02-11", "0945A", ["HC_DRUG"]]]],
  ["6901_IP_02", [2217871.96, 1092900, 15892, 417, 2800], [["2026-02-11", "0936A", ["IP", "DMIS"]], ["2026-02-16", "0991", ["HC_DRUG"]], ["2026-02-16", "Y209", ["AE", "INST"]]]],
  ["6902_IP_02", [2093997.74, 727000, 18592, 498], [["2026-03-12", "1243", ALL]]],
  ["6903_IP_02", [2586398.58, 1175500, 11700, 657, 2800], [["2026-04-10", "1535B", ALL_I]]],
  ["6904_IP_02", [2004776.54, 988600, 13700, 264, 2800], [["2026-05-14", "1840", ALL_I]]],
  ["6905_IP_02", [2280110.86, 845300, 17096, 867], [["2026-06-15", "2143", ALL]]],
  ["6906_IP_02", [2360064.9, 987800, 13784, 915, 450], [["2026-07-16", "2583B", ALL_I]]],
  ["6907_IP_02", [2387505.98, 1160300, 21892, 438, 300, 0, 8360.46], [["2026-08-15", "2827", ["AE", "HC_DRUG", "INST"]], ["2026-08-15", "2827C", ["IP"]], ["2026-09-02", "3031", ["DMIS"]]]],
  ["6908_IP_02", [2094720.39, 1071400, 19284, 465, 2800, 0, 10655.63], [["2026-09-15", "3271", ["IP"]], ["2026-11-20", "3384Y", ["DMIS", "AE", "HC_DRUG", "INST"], true]]],
  ["6909_IP_02", [1226357.75, 506700, 10892, 969, 0, 0, 7679.06], [["2026-09-21", "3438", ["IP"]], ["2026-11-20", "3384Y", ["DMIS", "AE", "HC_DRUG"], true]]],
  ["6909_IP_08", [1170689.99, 631800, 2504, 330], [["2026-11-23", "0233", ALL]]],
  ["6910_IP_04", [2853422.86, 166400, 25877.32, 246], [["2026-11-23", "0238", ALL]]],
].map(([period, [IP, DMIS, AE, HC_DRUG, INST = 0, deduction = 0, d1 = 0], receipts]) => ({ period, totals: { IP, DMIS, AE, HC_DRUG, INST }, deduction, d1, receipts }));

/**
 * ไฟล์จริงแบบย่อ ผลรวมรายกองทุนเท่าไฟล์จริง: 1 ต้อกระจก (เลนส์ 2,800 ได้รับต่ำกว่า), 2 IP+AE+HC มีค่าพาหนะ (ต่ำกว่า), 3 IP+INST (สูงกว่า 100 ; INST 2,800 = เลนส์), 4 d1_normal
 */
function fileBook({ period, totals, deduction, d1, receipts }) {
  const [a, b, x, d] = ["1", "2", "3", "4"].map((n) => `${period.slice(0, 4)}0000${n}`);
  const ip2 = 100000.25, ip3 = (c(totals.IP) - c(ip2)) / 100;
  const lens3 = totals.INST === 2800 ? 2800 : 0;
  const lines = [
    stmLine("1", a, { DMIS: totals.DMIS }, { cataract: totals.DMIS - 2800 - 1000, workload: 1000, catinst: 2800 }),
    stmLine("2", b, { IP: ip2, AE: totals.AE, HC_DRUG: totals.HC_DRUG }),
    stmLine("3", x, { IP: ip3, ...(totals.INST ? { INST: totals.INST } : {}) }, { inst_rep: totals.INST || null }),
    ...(d1 ? [stmLine("4", d, { IP: d1 }, {}, "d1_normal")] : []),
  ];
  const date = `${2500 + +period.slice(0, 2) - 543}-${period.slice(2, 4)}-10`;
  const hisRows = [
    his(a, fmt(totals.DMIS + 8712), date), his(b, "200000.00", date), his(x, fmt((c(ip3) + c(totals.INST) - 10000) / 100), date), ...(d1 ? [his(d, "20000.00", date)] : []),
  ];
  const book = openBook({
    hisRows, split: { [lensRef(a)]: 2800, [crRef(b)]: 500, ...(lens3 ? { [lensRef(x)]: lens3 } : {}) }, lines, deduction,
    transfers: transfersOf(receipts.flatMap((r) => smtRows(period, totals, deduction, r))),
  });
  assert.equal(sum(Object.values(balances(book))), sum(hisRows, (r) => r.uc_money)); // หลัก + CR + LENS = ยอด HOSxP
  return { book, a, b, x, d, lens3, date };
}

// ---------- 1 ----------

test("receiptParts ครบ 14 ไฟล์จริง: แต่ละใบได้กองทุนถูก ยอดเท่าโอน พร้อมตัด ไม่มีเงินโอนลงบัญชีอื่น และ d1_normal ไม่เข้ายอดใบเสร็จ", () => {
  let total = 0;
  for (const f of FILES) {
    const { book } = fileBook(f);
    assert.deepEqual(keyTotals(book.lines).totals, Object.fromEntries(Object.entries(f.totals).filter(([, v]) => v)), f.period);
    // บัญชีมาจาก planImport/receiptAccount จริง: .228, .222 และงบปีก่อนในชุด 3384Y/0233 ต้องเป็นลูกหนี้ ไม่ใช่ 4301020105.228 หรือ 3102010102.201
    assert.deepEqual(book.transfers.filter((t) => !STM_ACCOUNTS.includes(t.account_code)), [], f.period);
    assert.deepEqual(partsOf(book).map((p) => [p.smt_batch, p.keys, p.amount, p.stm_amount, p.deduction, p.status, p.receipt?.receipt_date]), f.receipts.map(([date, batch, keys]) => {
      const gross = sum(keys, (k) => f.totals[k]), ded = keys.includes("IP") ? f.deduction : 0;
      return [`${date}|${batch}`, keys, (c(gross) - c(ded)) / 100, gross, ded, "ready", date];
    }), f.period);
    total += c(moved(book));
  }
  const gross = FILES.reduce((s, f) => s + KEYS.reduce((n, k) => n + c(f.totals[k]), 0) - c(f.deduction), 0);
  assert.equal(total, gross);
  assert.equal(moved(fileBook(FILES[0]).book), 5858606.18); // ใบเสร็จ 40485/60 ของชุด 0190A
});

test("ไหลครบ 14 ไฟล์: ตัดทุกใบทั้งสองลำดับ คงเหลือทุก ref = 0 (d1 ค้าง) เงินฝากสุทธิ = เงินโอน, .265 ครั้งเดียว, ส่วนต่างถูกปีงบ", () => {
  const cash = {};
  for (const f of FILES)
    for (const order of [f.receipts, [...f.receipts].reverse()]) {
      const { book, a, b, x, d, lens3, date } = fileBook(f);
      const label = `${f.period} ${order.map((r) => r[1])}`;
      for (const [day, batch] of order) cut(book, `${day}|${batch}`);
      assert.deepEqual(balances(book), {
        [a]: 0, [lensRef(a)]: 0, [b]: 0, [crRef(b)]: 0, [x]: 0, ...(lens3 ? { [lensRef(x)]: 0 } : {}), ...(f.d1 ? { [d]: 20000 } : {}),
      }, label);
      const n = net(book);
      assert.equal(n.cash, moved(book), label);
      assert.equal(n[LABOR] ?? 0, f.deduction, label);
      for (const code of ["4301020105.228", "3102010102.201"]) assert.equal(n[code], undefined, label);
      // ส่วนต่างลงวันที่ใบล่าสุดของกองทุนที่รายนั้นมี แล้วเทียบปีงบกับวันจำหน่าย
      const last = (keys) => f.receipts.filter((r) => r[2].some((k) => keys.includes(k))).map((r) => r[0]).sort().at(-1);
      const want = [[a, -8712, ["DMIS"]], [b, sum([100000.25, f.totals.AE, f.totals.HC_DRUG]) - 200000, ["IP", "AE", "HC_DRUG"]], [x, 100, f.totals.INST ? ["IP", "INST"] : ["IP"]]];
      for (const [an, amount, keys] of want) {
        const [e, ...more] = book.rows.filter((r) => r.kind === "diff" && r.an === an);
        assert.deepEqual([e.ref, c(e.amount), e.entry_date, more.length], [an, c(amount), last(keys), 0], label);
      }
      const prior = want.map(([, , keys]) => fiscalYearOf(last(keys)) > fiscalYearOf(date));
      assert.deepEqual(new Set(diffs(book).flatMap(([dr, cr]) => [dr, cr]).filter((v) => v !== MAIN)), new Set(prior.flatMap((p, i) => (p ? [PRIOR_DIFF] : [i === 2 ? "4301020105.232" : "4301020105.231"]))), label);
      // กดซ้ำทุกใบ = ไม่มีแถว
      for (const [day, batch] of order) assert.deepEqual(cut(book, `${day}|${batch}`), [], label);
      assert.deepEqual([...new Set(partsOf(book).map((p) => p.status))], ["done"], label);
      cash[f.period] = n.cash;
    }
  assert.equal(sum(Object.values(cash)), sum(FILES, (f) => sum(KEYS, (k) => f.totals[k]) - f.deduction));
});

// ---------- 2, 3 ----------

const CATARACT = { hisRows: [his("690000001", "18512.00", "2026-07-10")], split: { [lensRef("690000001")]: 2800 } };

test("ต้อกระจก 18,512 ได้รับ DMIS 9,800: LENS 0, หลัก 0, ส่วนขาด 8,712 เป็น .231, เงินฝาก 9,800 ครั้งเดียว", () => {
  const lines = [stmLine("1", "690000001", { DMIS: 9800 }, { cataract: 6000, workload: 1000, catinst: 2800 })];
  const b = openBook({ ...CATARACT, lines, transfers: transfersFor("6907_IP_02", lines, [["2026-09-02", "3031", ["DMIS"]]]) });
  assert.deepEqual(balances(b), { 690000001: 15712, "690000001:LENS": 2800 });
  const es = cut(b, "2026-09-02|3031");
  assert.deepEqual(es.map((e) => [e.ref, e.account_code, e.kind, e.amount, e.settle_key ?? null]), [
    ["690000001:LENS", CR, "settle", "-2800.00", "DMIS"], ["690000001", MAIN, "settle", "-7000.00", "DMIS"], ["690000001", MAIN, "diff", "-8712.00", null],
  ]);
  assert.deepEqual(balances(b), { 690000001: 0, "690000001:LENS": 0 });
  assert.deepEqual(net(b), {
    cash: 9800, [MAIN]: 0, [CR]: 0, "4301020105.202": -15712, "4301020105.245": -2800, "4301020105.231": 8712,
  });
});

test("REP ไม่จ่ายเลนส์: LENS 2,800 ค้าง หลักปิดได้ กดซ้ำไม่เปลี่ยน", () => {
  const lines = [stmLine("1", "690000001", { DMIS: 7000 }, { cataract: 6000, workload: 1000 })];
  const b = openBook({ ...CATARACT, lines, transfers: transfersFor("6907_IP_02", lines, [["2026-09-02", "3031", ["DMIS"]]]) });
  for (let i = 0; i < 3; i++) {
    assert.equal(cut(b, "2026-09-02|3031").length, i ? 0 : 2);
    assert.deepEqual(balances(b), { 690000001: 0, "690000001:LENS": 2800 });
  }
  const [r] = preview(b, "2026-09-02|3031");
  assert.deepEqual([r.group, r.status, r.remaining, r.closable], ["done", "partial", 2800, false]);
  const n = net(b);
  assert.deepEqual([n.cash, n[CR], n[MAIN] ?? 0], [7000, 2800, 0]);
});

// ---------- 4 ----------

test("หลายใบเสร็จแบบงวด 6908: AN เดียวมี IP, AE, DMIS, INST คนละใบ ผลเท่ากันทุกลำดับ ปิดส่วนต่างเมื่อครบเท่านั้น กดซ้ำไม่มีแถว", () => {
  const an = "690000008", refs = { [an]: 0, [crRef(an)]: 0, [lensRef(an)]: 0 };
  const receipts = [["2026-09-15", "3271", ["IP"]], ["2026-11-20", "3384Y", ["AE", "HC_DRUG"], true], ["2026-11-21", "3390", ["DMIS", "INST"], true]];
  const permutations = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const signatures = permutations.map((order) => {
    // เลนส์สองข้าง: ข้างแรกจ่ายใน CATINST ข้างที่สองจ่ายเป็น INST
    const lines = [stmLine("1", an, { IP: 5000, AE: 700, HC_DRUG: 50, DMIS: 9800, INST: 2800 }, { cataract: 7000, catinst: 2800, inst_rep: 2800 })];
    const b = openBook({ hisRows: [his(an, "30000.00", "2026-08-10")], split: { [crRef(an)]: 500, [lensRef(an)]: 5600 }, lines, transfers: transfersFor("6908_IP_02", lines, receipts) });
    order.forEach((i, step) => {
      const id = `${receipts[i][0]}|${receipts[i][1]}`;
      const [row] = preview(b, id);
      const last = step === order.length - 1;
      assert.deepEqual([row.closable, row.waiting.length === 0], [last, last], id);
      assert.equal(cut(b, id).some((e) => e.kind === "diff"), last);
      assert.deepEqual(cut(b, id), []);
    });
    assert.deepEqual(balances(b), refs);
    const n = net(b);
    assert.deepEqual([n.cash, moved(b), n[PRIOR_DIFF]], [18350, 18350, 30000 - 18350]);
    return JSON.stringify(b.rows.map((r) => [r.ref, r.kind, r.amount, r.settle_key ?? "", r.entry_date]).sort());
  });
  assert.equal(new Set(signatures).size, 1);
});

// ---------- 5 ----------

test(".265 ไฟล์ 6810 หลาย AN และมีรายที่พักแล้วตัดภายหลัง: ปรับลด 1,118,527 ครั้งเดียว เงินฝากสุทธิ 5,858,606.18", () => {
  const f = FILES[0];
  const { book } = fileBook(f);
  const id = "2025-12-23|0190A";
  const rep = book.lines[0].has_rep;
  book.lines[0].has_rep = false; // ยังไม่นำเข้า REP ของรายต้อกระจก
  cut(book, id);
  const first = net(book);
  assert.deepEqual([first[LABOR], first.cash], [f.deduction, (c(moved(book)) - c(f.totals.DMIS)) / 100]);
  assert.equal(partsOf(book)[0].status, "ready"); // ใบนี้ยังเหลือรายที่พัก
  book.lines[0].has_rep = rep;
  cut(book, id);
  cut(book, id);
  const n = net(book);
  assert.deepEqual([n[LABOR], n.cash, moved(book)], [1118527, 5858606.18, 5858606.18]);
  assert.deepEqual(journalLines(groupsOf(book)).filter((l) => l.kind === "ปรับลดค่าแรง" || l.kind === "รับเงินโอน").map((l) => [l.dr_code, l.cr_type, l.n, l.amount]), [[LABOR, "cash", 1, 1118527]]);
});

// ---------- 6 ----------

test("ข้ามปีงบ: หนี้ ก.ย. 2569 ตัดด้วยใบเสร็จ ต.ค. 2569 ส่วนต่างลง 3102010102.102 ทั้งขาดและเกิน ; หนี้ปีเดียวกันลง .231/.232 ; เงินโอนงบปีเก่าไม่ลง 3102010102.201", () => {
  for (const [date, want] of [["2026-09-30", [PRIOR_DIFF, PRIOR_DIFF]], ["2026-10-01", ["4301020105.231", "4301020105.232"]]]) {
    const lines = [stmLine("1", "690000001", { IP: 900 }), stmLine("2", "690000002", { IP: 1100 })];
    const b = openBook({ hisRows: [his("690000001", "1000.00", date), his("690000002", "1000.00", date)], lines, transfers: transfersFor("6909_IP_08", lines, [["2026-10-20", "0100", ["IP"]]]) });
    assert.deepEqual(b.transfers.map((t) => [t.account_code, t.receipt_no]), [[MAIN, "40485/0100"]]);
    cut(b, "2026-10-20|0100");
    assert.deepEqual(diffs(b).sort(), [[MAIN, want[1], 100], [want[0], MAIN, 100]].sort(), date);
    assert.deepEqual([net(b).cash, net(b)["3102010102.201"]], [2000, undefined]);
  }
});

// ---------- 7 ----------

test("พัก: ไม่มี REP, DMIS ไม่ตรง, CATINST เกิน LENS, d1_normal และไม่พบหนี้ ไม่มีแถวของ AN นั้น เงินส่วนนั้นไม่เข้าสมุด แต่ยังแสดงว่าค้าง ; แก้ต้นเหตุแล้วตัดต่อได้ครบ", () => {
  const rep = { cataract: 7000, catinst: 2800 };
  const lines = [
    stmLine("1", "690000001", { IP: 5000 }),
    stmLine("2", "690000002", { DMIS: 9800 }, null),
    stmLine("3", "690000003", { DMIS: 9800 }, { ...rep, cataract: 6999.99 }),
    stmLine("4", "690000004", { DMIS: 9800 }, rep),
    stmLine("5", "690000005", { IP: 8360.46 }, {}, "d1_normal"),
    stmLine("6", "690000006", { IP: 400 }), // ยังไม่มีหนี้ในสมุด
  ];
  const b = openBook({
    hisRows: ["1", "2", "3", "4", "5"].map((n) => his(`69000000${n}`, "18512.00", "2026-07-10")),
    split: Object.fromEntries([["2", 2800], ["3", 2800], ["4", 2799.99]].map(([n, v]) => [lensRef(`69000000${n}`), v])),
    lines, transfers: transfersFor("6907_IP_02", lines, [["2026-08-15", "2827C", ["IP", "DMIS"]]]),
  });
  const id = "2026-08-15|2827C";
  cut(b, id);
  assert.deepEqual([...new Set(b.rows.filter((r) => r.source === "stm").map((r) => r.an))], ["690000001"]);
  assert.deepEqual([net(b).cash, moved(b)], [5000, 5000 + 3 * 9800 + 400]);
  // ยังค้างให้เห็น: ใบไม่เป็น "ตัดแล้ว" และทุกรายมีแถวพร้อมยอด
  assert.equal(partsOf(b)[0].status, "ready");
  const rows = preview(b, id);
  assert.deepEqual(rows.filter((r) => r.group !== "done").map((r) => [r.key, r.group, r.status, r.paid]), [
    ["IP:690000002", "held", "hold_rep", 9800], ["IP:690000003", "held", "hold_dmis", 9800], ["IP:690000004", "held", "hold_lens_over", 9800],
    ["row:5", "held", "hold_transfer", 8360.46], ["IP:690000006", "none", "no_debt", 400],
  ]);
  assert.equal(summarize(rows).groups.held.paid, 3 * 9800 + 8360.46);
  // แก้ REP/เลนส์ และตั้งหนี้รายสุดท้าย แล้วตัดใบเดิมต่อ
  Object.assign(lines[1], { has_rep: true, ...rep });
  Object.assign(lines[2], rep);
  Object.assign(lines[3], { cataract: 7000.01, catinst: 2799.99 });
  b.rows.push(...openBook({ hisRows: [his("690000006", "1000.00", "2026-07-10")], lines: [] }).rows);
  cut(b, id);
  assert.equal(net(b).cash, moved(b));
  assert.deepEqual(Object.entries(balances(b)).filter(([, v]) => v), [["690000005", 18512]]); // d1 ไม่มีเงินโอน จึงไม่ตัด
  assert.deepEqual([partsOf(b)[0].status, preview(b, id).filter((r) => r.group === "held").map((r) => [r.key, r.paid])], ["done", [["row:5", 8360.46]]]);
});

test("เงินโอนข้ามปีงบในชุด 3384Y งวด 6908 (.222|010403): IP คงลูกหนี้ รอลงสมุดตอนตัด ; OP ลง 3102010102.201 เข้าสมุดทันทีครั้งเดียว", () => {
  const [ip] = smtRows("6908_IP_02", { INST: 2800 }, 0, ["2026-11-20", "3384Y", ["INST"], true]);
  const op = { ...ip, refDocNo: "6908_OP_02", total: 100 };
  const transfers = transfersOf([ip, op]);
  assert.deepEqual(transfers.map((t) => [t.ref_doc_no, t.account_code]), [["6908_IP_02", CR], ["6908_OP_02", "3102010102.201"]]);
  assert.deepEqual(net({ rows: [], transfers, deductions: [] }), { cash: 100, "3102010102.201": -100 });
});

// [กองทุน, mophId, 6 หลักท้ายของ mouGrpCode, ยอด, วันโอน, บัญชีที่ลง, งวด (ไม่ระบุ = 6907_IP_07)] ; บัญชีลูกหนี้ = ยังพักรอการเงิน (ไม่เข้าสมุด)
for (const [key, moph, fund, total, date, account, period = "6907_IP_07"] of [
  ["IP", MAIN, "010201", -20529.31, "2026-09-15", "4301020105.231"],
  ["IP", MAIN, "010201", -20529.31, "2026-10-15", "3102010102.201"],
  ["IP", MAIN, "010201", -100, "2025-11-05", "3102010102.201", "6809_IP_03"],
  ["IP", MAIN, "010201", 20529.31, "2026-09-15", MAIN],
  ["AE", "1102050101.222", "010401", -500, "2026-09-15", CR],
  ["DMIS", "1102050101.222", "010402", -9800, "2026-09-15", CR],
  ["DMIS", "4301020105.228", "010406", 9800, "2026-09-15", "4301020105.228"],
])
  test(`เงินอุทธรณ์/เรียกคืน UC ${period} ${key} ${total} โอน ${date} ลง ${account} ไม่ลงซ้ำตอนตัด`, () => {
    const lines = [stmLine("1", "690000001", { [key]: total }, { cataract: 7000, catinst: 2800 }, "appeal")];
    const [smt] = smtRows(`${period}_อุทธรณ์`, { IP: total }, 0, [date, "3271", ["IP"]]);
    const b = openBook({ ...CATARACT, lines, transfers: transfersOf([{ ...smt, mophId: moph, mouGrpCode: `69${fund}` }]) });
    // TRANSFERS_SQL ใช้งวดตรงตัว แถว "_อุทธรณ์" จึงไม่เป็นใบเสร็จของไฟล์ = ไม่มีใบให้ตัด
    const parts = receiptParts(keyTotals(b.lines).totals, 0, [], STM_ACCOUNTS);
    b.rows.push(...planSettle(b.lines, debtsOf(b), { entryDate: "2026-09-15", close: () => false, cut: cutOf(parts, parts[0]) }));
    assert.deepEqual(b.rows.filter((r) => r.source === "stm"), []);
    assert.deepEqual(b.transfers.map((t) => t.account_code), [account]);
    const posted = !STM_ACCOUNTS.includes(account), n = net(b);
    assert.deepEqual([n.cash ?? 0, posted ? n[account] : 0], posted ? [total, -total] : [0, 0]);
  });

// ---------- สมุดเงินรับ GL ----------

/** ยอดสุทธิ (เดบิต − เครดิต) ต่อบัญชี ไม่รวมบัญชีที่หักกลบเป็น 0 */
function netOf(rows) {
  const out = {};
  for (const [code, baht] of rows) out[code] = (out[code] ?? 0) + c(baht);
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v).map(([k, v]) => [k, v / 100]));
}
const glNet = (vs) => netOf(vs.flatMap((v) => v.lines.map((l) => [l.code, l.dr - l.cr])));
/** สมุดรายวันของเงินโอน การตัดหนี้ และ .265 (ไม่รวมตั้งหนี้ ซึ่งอยู่สมุดขาย) */
const journalNet = (b) =>
  netOf(journalLines(groupsOf({ ...b, rows: b.rows.filter((r) => r.batch_id) })).flatMap((l) => [[l.dr_code ?? BANK, l.amount], [l.cr_code ?? BANK, -l.amount]]));

test("สมุดเงินรับ: ต้อกระจกหนี้ปีงบ 2570 พัก 1 รายไม่ปล่อย ; ตัดครบ (สองชุดใบเดียว) ปล่อย ยอดต่อบัญชีเท่าสมุดรายวัน เงินฝากเท่าเงินโอน", () => {
  const lines = [
    stmLine("1", "690000001", { DMIS: 9800 }, { cataract: 6000, workload: 1000, catinst: 2800 }),
    stmLine("2", "690000002", { DMIS: 9800 }, null),
    stmLine("3", "690000003", { IP: 1100, AE: 500 }),
  ];
  const b = openBook({
    hisRows: [his("690000001", "18512.00", "2026-10-10"), his("690000002", "18512.00", "2026-10-10"), his("690000003", "1500.00", "2026-10-10")],
    split: { "690000001:LENS": 2800, "690000002:LENS": 2800, "690000003:CR": 500 },
    lines, transfers: transfersFor("6910_IP_04", lines, [["2026-11-23", "0238", ["IP", "DMIS", "AE"]]]),
  });
  const id = "2026-11-23|0238";
  cut(b, id);
  const [held, ...none] = glReceipts("2026-11", after14(glOf(b)));
  assert.equal(none.length, 0);
  assert.equal(held.reasons.length, 1);
  assert.match(held.reasons[0], /ยอดยังไม่ตัดหนี้ 9,800\.00 บาท/);

  Object.assign(lines[1], { has_rep: true, cataract: 7000, catinst: 2800 });
  cut(b, id);
  const vs = glReceipts("2026-11", after14(glOf(b)));
  assert.deepEqual(vs.map((v) => [v.no, v.reasons, v.money]), [["40485/0238", [], 21200]]);
  assert.deepEqual(glReceipts("2026-11", glOf(b)).map((v) => v.reasons.map((r) => /: ([\d,.]+) บาท \(รอการเงินตอบข้อ 14\)$/.exec(r)?.[1])), [["5,600.00"]]);
  assert.deepEqual(glNet(vs), journalNet(b));
  assert.deepEqual(glNet(vs), { [BANK]: 21200, [MAIN]: -(15712 * 2 + 1000), [CR]: -(2800 * 2 + 500), "4301020105.231": 8712 * 2, "4301020105.232": -100 });
  assert.equal(glNet(vs)[BANK], moved(b));
});

test("สมุดเงินรับ: AN เดียวสองใบเสร็จข้ามเดือน ตัดลำดับไหนก็ได้ยอดรวมเท่าสมุดรายวัน ส่วนต่างอยู่ไฟล์เดียว และ .265 อยู่ใบที่มี IP", () => {
  const receipts = [["2026-11-23", "0238", ["IP"]], ["2026-12-01", "0300", ["DMIS"]]];
  for (const order of [receipts, [...receipts].reverse()]) {
    const lines = [stmLine("1", "690000001", { IP: 5000, DMIS: 9800 }, { cataract: 7000, catinst: 2800 })];
    const b = openBook({
      hisRows: [his("690000001", "20000.00", "2026-10-10")], split: { "690000001:LENS": 2800 }, lines, deduction: 400, transfers: transfersFor("6910_IP_04", lines, receipts, 400),
    });
    for (const [date, batch] of order) cut(b, `${date}|${batch}`);
    const vs = ["2026-10", "2026-11", "2026-12"].flatMap((m) => glReceipts(m, after14(glOf(b))));
    assert.deepEqual(vs.flatMap((v) => v.reasons), []);
    const inReceipt = order === receipts;
    assert.deepEqual(vs.map((v) => [v.type, v.date, v.money, v.labor, v.diff]), [
      ["receipt", "2026-11-23", 4600, 400, 0],
      ["receipt", "2026-12-01", 9800, 0, inReceipt ? 5200 : 0],
      ...(inReceipt ? [] : [["close", "2026-12-01", 0, 0, 5200]]),
    ]);
    assert.deepEqual(glNet(vs), journalNet(b));
    assert.equal(glNet(vs)[BANK], moved(b));
  }
});

const income = (o) => ({
  source: "smt", smt_key: "UC|25691123|0238||70010101|x", transfer_date: "2026-11-23", ref_doc_no: null, account_code: "4301020105.214", account_name: null,
  settles_by_stm: false, receipt_date: "2026-11-24", receipt_no: "40485/70", amount: "100.00", ...o,
});
const released = (data) => glReceipts("2026-11", { history: [], smt: smtOf(data.transfers), ...data }).filter((v) => !v.reasons.length).map((v) => [v.type, v.date]);

test("สมุดเงินรับ: ใบเสร็จยังไม่ปล่อย ไฟล์ปิดส่วนต่างของรายในใบนั้นต้องไม่ปล่อย", () => {
  const lines = [stmLine("1", "690000001", { IP: 5000, DMIS: 9800 }, { cataract: 7000, catinst: 2800 }), stmLine("2", "690000002", { IP: 200 })];
  const b = openBook({
    hisRows: [his("690000001", "20000.00", "2026-10-10")], split: { "690000001:LENS": 2800 }, lines, // รายที่สองยังไม่มีหนี้
    transfers: transfersFor("6910_IP_04", lines, [["2026-11-23", "0238", ["IP"]], ["2026-11-28", "0300", ["DMIS"]]]),
  });
  cut(b, "2026-11-28|0300");
  cut(b, "2026-11-23|0238");
  assert.deepEqual(released(after14(glOf(b))), [["receipt", "2026-11-28"]]);
});

test("สมุดเงินรับ: ทุกรายมีสามใบเสร็จ ตัดลำดับไหนและหยุดขั้นไหนก็ไม่ปล่อยเงินเกิน ไม่ซ้ำ และไม่ลงส่วนต่างก่อนใบเสร็จผ่านครบ", () => {
  const receipts = [["2026-11-20", "0100", ["IP"]], ["2026-11-24", "0200", ["AE", "HC_DRUG"]], ["2026-11-28", "0300", ["INST"]]];
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const lines = [
      stmLine("1", "690000001", { IP: 5000, AE: 700, HC_DRUG: 50, INST: 300 }, { inst_rep: 300 }), stmLine("2", "690000002", { IP: 900, AE: 10, INST: 100 }, { inst_rep: 100 }),
    ];
    const b = openBook({
      hisRows: [his("690000001", "9000.00", "2026-10-10"), his("690000002", "800.00", "2026-10-11")], split: { "690000001:CR": 500 }, lines, deduction: 400,
      transfers: transfersFor("6910_IP_04", lines, receipts, 400),
    });
    for (const [step, i] of order.entries()) {
      cut(b, `${receipts[i][0]}|${receipts[i][1]}`);
      const label = `${order} ขั้น ${step}`;
      const ok = glReceipts("2026-11", glOf(b)).filter((v) => !v.reasons.length);
      // ใบที่ปล่อย = ใบที่ตัดครบแล้วเท่านั้น ; ใบที่มีส่วนต่างและไฟล์ปิดส่วนต่างปล่อยเมื่อครบทุกใบ
      const cutDates = order.slice(0, step + 1).map((n) => receipts[n][0]).sort();
      assert.deepEqual(ok.filter((v) => v.type === "receipt").map((v) => v.date), cutDates, label);
      assert.deepEqual(ok.some((v) => v.diff), step === 2, label);
      assert.equal(glNet(ok)[BANK], sum(b.transfers.filter((t) => cutDates.includes(t.transfer_date)), (t) => t.amount), label);
    }
    const vs = glReceipts("2026-11", glOf(b));
    assert.deepEqual([vs.flatMap((v) => v.reasons), glNet(vs)], [[], journalNet(b)], `${order}`);
    // มีใบใดใบหนึ่งเทียบ SMT ไม่ได้ = ส่วนต่างทั้งหมดไม่ปล่อย
    for (const [, batch] of receipts) {
      const part = glReceipts("2026-11", { ...glOf(b), smt: smtOf(b.transfers.filter((t) => t.batch_no !== batch)) }).filter((v) => !v.reasons.length);
      assert.ok(part.every((v) => !v.diff && !v.file.includes(batch)), `${order} ${batch}`);
    }
  }
});

test("สมุดเงินรับ: ไฟล์ STM ที่รับเงินบางส่วนก่อน 1 ต.ค. 2569 ไม่ปล่อย ไม่ว่าตัดใบเก่าในระบบแล้วหรือยัง", () => {
  const lines = [stmLine("1", "690000001", { IP: 5000, AE: 700 })];
  const b = openBook({
    hisRows: [his("690000001", "10000.00", "2026-08-10")], split: { "690000001:CR": 500 }, lines,
    transfers: transfersFor("6908_IP_02", lines, [["2026-09-15", "3271", ["IP"]], ["2026-11-20", "3384Y", ["AE"], true]]),
  });
  cut(b, "2026-11-20|3384Y");
  const before = released(glOf(b));
  cut(b, "2026-09-15|3271");
  assert.deepEqual([before, released(glOf(b))], [[], []]);
});

for (const ref_doc_no of ["6910_IP_01_อุทธรณ์", "6910_IP_04"])
  test(`สมุดเงินรับ: เงิน UC ผู้ป่วยในที่ลงรายได้ .228 ไม่ปล่อย: ${ref_doc_no}`, () => {
    const row = income({ ref_doc_no, account_code: "4301020105.228", smt_key: `UC|25691123|0238|${ref_doc_no}|70010406|4301020105.228` });
    assert.deepEqual(released({ transfers: [row], batches: [], ledger: [] }), []);
  });

test("สมุดเงินรับ: เลขที่ใบเสร็จเดียวกันคนละวันที่ ไม่ปล่อยทั้งสองใบ", () => {
  const transfers = [income(), income({ smt_key: "UC|25691123|0240||70010101|x", receipt_date: "2026-11-25" })];
  assert.deepEqual(released({ transfers, batches: [], ledger: [] }), []);
});

// ---------- 8 ----------
// รัน input และค่าที่คาดชุดนี้กับ settle.ts ของ 106bf77 ผ่านทุกค่า (1 ธ.ค. 2569 ยกเว้น assert กลุ่ม held ที่โค้ดเดิมไม่มี) ; ไม่ส่ง cut = ตัดทั้งบรรทัดแบบเดิม

/** สถานะหนี้จากแถวในสมุด (แทน STATES_SQL) */
const statesOf = (b) => new Map(b.rows.filter((r) => r.kind === "set").map((s) => {
  const rows = b.rows.filter((r) => r.ref === s.ref), mine = rows.filter((r) => r.source === s.source), other = rows.filter((r) => r.source !== s.source);
  const total = (xs) => xs.reduce((t, r) => t + c(r.amount), 0);
  return [s.ref, {
    ...s, balance: total(mine.filter((r) => r.kind !== "diff")), diff: total(mine.filter((r) => r.kind === "diff")), total: total(rows),
    cancelled: rows.some((r) => r.kind === "cancel"), settled: other.some((r) => r.kind === "settle" || r.kind === "diff"), touched: other.length > 0,
  }];
}));
/** ดึงยอดซ้ำด้วย planIpd จริง ; hisRows ว่าง = ปลดล็อก (ไม่เข้าเงื่อนไขตั้งหนี้) คืนรายที่พัก */
function resync(b, hisRows, rules, split = {}) {
  const held = new Map();
  const ipCr = new Map(Object.entries(split).map(([ref, baht]) => [ref, toCents(baht)]));
  b.rows.push(...planIpd(hisRows, statesOf(b), rules, { from: LEDGER_START, to: "2026-12-01" }, "2026-12-01", ipCr, held));
  return [...held.values()].map((h) => h.reason);
}

// ปลดล็อกหลังตั้งหนี้ -> sync กลับรายการทุก ref เป็น 0 (ยังไม่ touched) -> เอกสารจ่าย 10,000 -> ล็อกอีกครั้งแล้วดึงใหม่ -> ตัด
// เดิมตัดตอนหนี้เป็น 0 ได้ (ค่าเริ่มต้นติ๊กปิดส่วนต่างด้วย) แล้วหนี้กลับมาเต็ม 18,512 ที่หนี้หลัก ทั้งที่รับเงินแล้ว และการแยกหนี้ย่อยหาย
const LOCK_AN = "690000077", LOCKED = "2026-10-20";
const IPD_DOCS = {
  "STM UC ผู้ป่วยใน ทีละใบเสร็จ": { account: MAIN, split: { [crRef(LOCK_AN)]: 500, [lensRef(LOCK_AN)]: 2800 }, left: { [LOCK_AN]: 5712, [crRef(LOCK_AN)]: 0, [lensRef(LOCK_AN)]: 2800 } },
  "REP อปท.": { account: "1102050102.802", split: {}, left: { [LOCK_AN]: 8512 } },
  "STM ตัดทั้งบรรทัด (OFC)": { account: "1102050101.402", split: {}, left: { [LOCK_AN]: 8512 } },
};
for (const [name, doc] of Object.entries(IPD_DOCS))
  for (const [mode, close] of [["ค่าเริ่มต้นของ checkbox", (r) => r.close_default], ["ไม่ปิดส่วนต่าง", () => false], ["ปิดส่วนต่างทุกราย", () => true]])
    test(`หนี้เป็น 0 ก่อนตัดเพราะปลดล็อก: ${name} (${mode}) ต้องพัก ไม่ลงแถวใด ; ล็อกแล้วดึงใหม่ หนี้และการแยกเดิมกลับมา ตัดได้ตามปกติ`, () => {
      const rules = { ...RULES, rules: [{ ...RULES.rules[0], account_code: doc.account }] };
      const hisRows = [his(LOCK_AN, "18512.00", LOCKED)];
      const lines = [doc.account === MAIN ? stmLine("1", LOCK_AN, { IP: 9500, AE: 500 }) : { ...stmLine("1", LOCK_AN, {}), paid_total: "10000.00" }];
      const b = { rows: [], lines, transfers: doc.account === MAIN ? transfersFor("6910_IP_04", lines, [["2026-11-23", "0238", ["IP", "AE"]]]) : [], deduction: 0, deductions: [], batches: [] };
      assert.deepEqual(resync(b, hisRows, rules, doc.split), []);
      const full = balances(b);
      assert.equal(sum(Object.values(full)), 18512);
      assert.deepEqual(Object.keys(full).sort(), Object.keys(doc.left).sort());

      const parts = doc.account === MAIN ? partsOf(b) : null;
      const current = () => {
        const debts = debtsOf(b).map((d) => ({ ...d, settles_by_stm: true }));
        return [linesOf(b).map((l) => ({ ...l, done: b.rows.some((r) => r.stm_row_id === l.id) })), doc.account.endsWith(".802") ? repDebts("LGO", debts) : debts];
      };
      const cutFor = parts && cutOf(parts, pickReceipt(parts, "2026-11-23|0238"));
      const settle = () => planSettle(...current(), { entryDate: "2026-11-23", close, cut: cutFor });
      const rows = () => previewRows(...current(), [], "IP", cutFor);

      assert.deepEqual(resync(b, [], rules), []);
      assert.ok(Object.values(balances(b)).every((n) => n === 0));
      const entries = settle();
      b.rows.push(...entries); // ตัดซ้ำในงานเดียวกับที่ผู้ใช้กด แล้วดูผลหลังล็อกอีกครั้ง
      const [row] = rows();
      assert.deepEqual(resync(b, hisRows, rules, doc.split), []);
      assert.deepEqual(balances(b), full); // ไม่มีเงินตัดค้างอยู่ และการแยกกลับมาครบ
      assert.deepEqual([entries, row.group, row.status, row.closable], [[], "held", "hold_closed", false]);

      b.rows.push(...settle());
      assert.equal(sum(b.rows.filter((r) => r.kind === "settle"), (r) => r.amount), -10000);
      const closed = b.rows.filter((r) => r.kind === "diff" && r.source === "stm").map((r) => r.ref);
      assert.deepEqual(balances(b), Object.fromEntries(Object.entries(doc.left).map(([ref, n]) => [ref, closed.includes(ref) ? 0 : n])));
      assert.deepEqual(closed, mode === "ปิดส่วนต่างทุกราย" ? [LOCK_AN] : []); // หนี้เลนส์ที่เหลือไม่ปิด
      assert.notEqual(rows()[0].status, "hold_closed");
    });

// ผู้ป่วยนอก: ใบถูกยกเลิก (หรือ visit admit) จนหนี้เป็น 0 แล้วเงินเข้าก่อนใบใหม่ ; ใช้ planOpd/planCancels/planSettle จริง
const OP_VN = "691020000077";
const OPD_DOCS = { "STM UC ผู้ป่วยนอก": "1102050101.216", "REP อปท.": "1102050102.801", "STM OFC ผู้ป่วยนอก": "1102050101.401" };
const MODES = [["ค่าเริ่มต้นของ checkbox", (r) => r.close_default], ["ไม่ปิดส่วนต่าง", () => false], ["ปิดส่วนต่างทุกราย", () => true]];
function opBook(account) {
  const rules = { ...RULES, rules: [{ ...RULES.rules[0], patient_type: "OP", account_code: account }] };
  const slip = (debt_id, amount, o = {}) => ({ debt_id, vn: OP_VN, debt_date: "2026-10-20", vstdate: "2026-10-20", pttype: "89", hipdata_code: "UCS", amount, hospmain: null, hospmain_chwpart: null, hospmain_type: null, an: null, ...o });
  const b = { rows: [], lines: [{ ...stmLine("1", null, {}), patient_type: "OP", vn: OP_VN, paid_total: "500.00" }] };
  const lgo = account.startsWith("1102050102.80");
  const current = () => {
    const debts = debtsOf(b).map((d) => ({ ...d, settles_by_stm: d.account_code === account }));
    return [linesOf(b).map((l) => ({ ...l, done: b.rows.some((r) => r.stm_row_id === l.id) })), lgo ? repDebts("LGO", debts) : debts];
  };
  return {
    b,
    sync: (...slips) => b.rows.push(...planOpd(slips.map((s) => slip(...s)), statesOf(b), rules, "2026-12-01")),
    cancel: (debt_id) => b.rows.push(...planCancels([{ debt_id, cancel_datetime: "2026-11-01 10:00:00" }], statesOf(b)).entries),
    settle: (close) => planSettle(...current(), { entryDate: "2026-11-23", close }),
    row: () => previewRows(...current(), [], "OP")[0],
  };
}
const short = (es) => es.map((e) => [e.ref, e.kind, e.amount]);

for (const [name, account] of Object.entries(OPD_DOCS)) {
  for (const [mode, close] of MODES)
    test(`${name} (${mode}): ยกเลิกใบ 1 แล้วเงินเข้าก่อนใบ 2 = พัก ไม่ลงแถวใด ; ใบ 2 เข้าแล้วตัดใบ 2 พอดี ; กดยืนยันซ้ำไม่มีแถว`, () => {
      const t = opBook(account);
      t.sync([1, "500.00"]);
      t.cancel(1);
      assert.deepEqual(balances(t.b), { 1: 0 });
      const early = t.settle(close);
      const row = t.row();
      t.b.rows.push(...early);
      t.sync([2, "500.00"]);
      assert.deepEqual(balances(t.b), { 1: 0, 2: 500 });
      assert.deepEqual([early, row.group, row.status, row.closable], [[], "held", "hold_closed", false]);
      const es = t.settle(close);
      assert.deepEqual(short(es), [["2", "settle", "-500.00"]]);
      t.b.rows.push(...es);
      assert.deepEqual([balances(t.b), t.settle(close), t.row().status], [{ 1: 0, 2: 0 }, [], "settled"]);
    });

  test(`${name}: ชุดเดิมก่อนแก้ทำให้ใบ 1 เหลือ −500 กดยืนยันซ้ำก่อนใบ 2 เข้า = ไม่ติ๊ก ไม่ปิดเอง ; ใบ 2 เข้าแล้วยอด VN หักกันเป็น 0 แต่ยังไม่ใช่ตัดครบ (ใบ 1 ติดลบ ใบ 2 ค้าง) และปิดไม่ได้`, () => {
    const t = opBook(account);
    t.sync([1, "500.00"]);
    t.cancel(1);
    const [set] = t.b.rows;
    t.b.rows.push({ ...set, source: "stm", kind: "settle", amount: "-500.00", stm_row_id: "1" });
    const row = t.row();
    const again = t.settle((r) => r.close_default);
    t.b.rows.push(...again);
    t.sync([2, "500.00"]);
    assert.deepEqual(balances(t.b), { 1: -500, 2: 500 });
    assert.deepEqual([short(again), row.group, row.status, row.close_default, row.close_warn], [[], "done", "over", false, "gone"]);
    assert.deepEqual([t.row().status, t.row().closable, t.settle(() => true)], ["mixed", false, []]);
  });

  test(`${name}: ชุดเดิมปิดส่วนต่างไปแล้ว (คงเหลือ 0) เอกสารถัดไปจ่ายเพิ่ม = ไม่ติ๊กและเตือน เพราะยอดที่ควรได้ยังเป็น 0`, () => {
    const t = opBook(account);
    t.sync([1, "500.00"]);
    t.cancel(1);
    const [set] = t.b.rows;
    for (const [kind, amount] of [["settle", "-500.00"], ["diff", "500.00"]]) t.b.rows.push({ ...set, source: "stm", kind, amount, stm_row_id: "old" });
    assert.deepEqual([t.row().status, t.row().close_default, t.row().close_warn], ["over", false, "gone"]);
    assert.deepEqual(short(t.settle((r) => r.close_default)), [["1", "settle", "-500.00"]]);
  });

  test(`${name}: ออกใบแทนบางส่วน (P1) ยกเลิกใบ 1 ใบ 3 เปิด 100 รับ 600 = รับเงินได้แต่ปิดไม่ได้ทั้งตอนตัดและยืนยันซ้ำ ; ใบ 2 เข้าแล้วยอด VN เป็น 0`, () => {
    const t = opBook(account);
    t.b.lines[0].paid_total = "600.00";
    t.sync([1, "500.00"]);
    t.cancel(1);
    t.sync([3, "100.00"]);
    const first = t.settle(() => true), row = t.row();
    t.b.rows.push(...first);
    const again = t.settle(() => true), done = t.row();
    t.b.rows.push(...again);
    t.sync([2, "500.00"]);
    assert.deepEqual([balances(t.b), sum(Object.values(balances(t.b)))], [{ 1: -500, 2: 500, 3: 0 }, 0]);
    assert.deepEqual([short(first), short(again)], [[["3", "settle", "-100.00"], ["1", "settle", "-500.00"]], []]);
    for (const x of [row, done]) assert.deepEqual([x.status, x.remaining, x.closable, x.close_default, x.close_warn], ["over", -500, false, false, "gone"]);
  });

  test(`${name}: visit admit (กลับรายการใบ OP) = พัก ; รับเกินของใบที่ยังมียอดปิดได้เมื่อติ๊กเอง ; ใบใหม่ที่ออกแทนแล้วรับเกินต้องให้คนตรวจ`, () => {
    const admit = opBook(account);
    admit.sync([1, "500.00"]);
    admit.sync([1, "500.00", { an: "690000077" }]);
    assert.deepEqual([balances(admit.b), admit.row().status, admit.settle(() => true)], [{ 1: 0 }, "hold_closed", []]);

    const normal = opBook(account);
    normal.sync([1, "400.00"]);
    assert.deepEqual(short(normal.settle((r) => r.close_default)), [["1", "settle", "-500.00"]]); // ไม่มีค่าเริ่มต้นปิด (ข้อ ก.)
    assert.deepEqual(short(normal.settle((r) => r.closable)), [["1", "settle", "-500.00"], ["1", "diff", "100.00"]]);

    const replaced = opBook(account);
    replaced.sync([1, "500.00"]);
    replaced.cancel(1);
    replaced.sync([2, "400.00"]);
    const row = replaced.row();
    assert.deepEqual([row.status, row.close_default, row.close_warn], ["over", false, "gone"]);
    assert.ok(replaced.settle((r) => r.close_default).every((e) => e.kind === "settle"));
  });
}

test("STM UC ผู้ป่วยนอก: ใบ .216 ที่ปิดแล้วยังพัก แม้ VN เดียวกันมีหนี้ .201 ที่ยังเปิด", () => {
  const t = opBook("1102050101.216");
  t.sync([1, "500.00"]);
  t.cancel(1);
  const [set] = t.b.rows;
  t.b.rows.push({ ...set, ref: "3", account_code: "1102050101.201", amount: "700.00" });
  assert.deepEqual([balances(t.b), t.row().status, t.settle(() => true)], [{ 1: 0, 3: 700 }, "hold_closed", []]);
});

for (const [mode, close] of MODES)
  test(`IP ปรับด้วยมือที่ :LENS จนทุกหนี้เป็น 0 (${mode}): ยังไม่เคยรับเงิน = พัก ไม่ลง settle −10,000 และ diff +10,000`, () => {
    const lines = [stmLine("1", LOCK_AN, { IP: 10000 })];
    const b = openBook({ hisRows: [his(LOCK_AN, "18512.00", LOCKED)], split: { [lensRef(LOCK_AN)]: 2800 }, lines, transfers: transfersFor("6910_IP_04", lines, [["2026-11-23", "0238", ["IP"]]]) });
    const [main] = b.rows.filter((r) => r.ref === LOCK_AN), [lens] = b.rows.filter((r) => r.ref === lensRef(LOCK_AN));
    b.rows.push({ ...main, kind: "adjust", amount: "-15712.00" }, { ...lens, kind: "adjust", amount: "-2800.00", source: "manual" });
    assert.ok(Object.values(balances(b)).every((n) => n === 0));
    assert.deepEqual(cut(b, "2026-11-23|0238", close), []);
    assert.deepEqual(preview(b, "2026-11-23|0238").map((r) => [r.group, r.status]), [["held", "hold_closed"]]);
  });

// P4: หนี้หลักถูกปรับเป็น 0 ด้วยมือหลังเลนส์ตัดแล้ว เงิน IP ใบถัดไปต้องไม่ลงหนี้หลักแล้วปิดเป็นรับเกินเอง
for (const [mode, close] of MODES)
  test(`IP ปรับหนี้หลักเป็น 0 ด้วยมือ ขณะที่ :LENS ตัดแล้ว (${mode}): พักเงิน 1,000 ไม่ลงแถวใด ; ปรับเพิ่มกลับแล้วตัดได้`, () => {
    const lines = [stmLine("1", LOCK_AN, { IP: 1000 })];
    const b = openBook({ hisRows: [his(LOCK_AN, "3800.00", LOCKED)], split: { [lensRef(LOCK_AN)]: 2800 }, lines, transfers: transfersFor("6910_IP_04", lines, [["2026-11-23", "0238", ["IP"]]]) });
    const [main] = b.rows.filter((r) => r.ref === LOCK_AN), [lens] = b.rows.filter((r) => r.ref === lensRef(LOCK_AN));
    b.rows.push({ ...lens, source: "stm", kind: "settle", amount: "-2800.00", stm_row_id: "other" }, { ...main, source: "manual", kind: "adjust", amount: "-1000.00" });
    assert.deepEqual(balances(b), { [LOCK_AN]: 0, [lensRef(LOCK_AN)]: 0 });
    assert.deepEqual(cut(b, "2026-11-23|0238", close), []);
    assert.deepEqual(preview(b, "2026-11-23|0238").map((r) => [r.group, r.status]), [["held", "hold_adjusted"]]);
    b.rows.push({ ...main, source: "manual", kind: "adjust", amount: "1000.00" });
    assert.deepEqual(short(cut(b, "2026-11-23|0238", close)), [[LOCK_AN, "settle", "-1000.00"]]);
  });

for (const [down, up, exact] of [["-600.00", "700.00", 1100], ["-1000.00", "1000.00", 1000]])
  for (const [mode, close] of MODES)
    test(`IP ปรับลด ${down} แล้วเพิ่ม ${up} (${mode}): จ่ายพอดีตัดได้ แล้วเงินเพิ่มพัก ; จ่ายเกินครั้งเดียวพัก ; เพิ่มอย่างเดียวเหมือนเดิม`, () => {
      const open = (paid, adjusts) => {
        const lines = paid.map((n, i) => stmLine(String(i + 1), LOCK_AN, { [i ? "HC_DRUG" : "IP"]: n }));
        const b = openBook({ hisRows: [his(LOCK_AN, "1000.00", LOCKED)], lines, transfers: transfersFor("6910_IP_04", lines, [["2026-11-23", "0238", ["IP"]], ["2026-11-24", "0239", ["HC_DRUG"]]].slice(0, paid.length)) });
        const [main] = b.rows.filter((r) => r.ref === LOCK_AN);
        b.rows.push(...adjusts.map((amount) => ({ ...main, source: "manual", kind: "adjust", amount })));
        return b;
      };
      const b = open([exact, 50], [down, up]);
      assert.deepEqual(short(cut(b, "2026-11-23|0238", close)), [[LOCK_AN, "settle", `-${exact}.00`]]);
      assert.deepEqual(balances(b), { [LOCK_AN]: 0 });
      assert.deepEqual(cut(b, "2026-11-24|0239", close), []);
      assert.deepEqual(preview(b, "2026-11-24|0239").map((r) => r.status), ["hold_adjusted"]);
      const over = open([exact + 100], [down, up]);
      assert.deepEqual(cut(over, "2026-11-23|0238", close), []);
      assert.deepEqual(preview(over, "2026-11-23|0238").map((r) => r.status), ["hold_adjusted"]);
      assert.deepEqual(preview(open([1300], ["200.00"]), "2026-11-23|0238").map((r) => [r.status, r.closable, r.close_default]), [["over", true, false]]);
    });

test("OP, OFC และ REP อปท. ทำงานเหมือนเดิม: ตัดทั้งบรรทัด ไม่มี settle_key ไม่มีกลุ่มพัก แม้บรรทัดมีข้อมูลรายกองทุน", () => {
  const debt = (pt, id, ref, balance, account_code, o = {}) => ({
    source: pt === "OP" ? "rcpt_debt" : "ipt", ref, vn: pt === "OP" ? id : null, an: pt === "IP" ? id : null, patient_type: pt, ref_date: "2026-09-10",
    pttype: "1", hipdata_code: "X", hospmain: null, hospmain_chwpart: null, account_code, settles_by_stm: true, balance, owed: balance, manual: "0", settled: false, ...o,
  });
  const line = (pt, id, n, paid, o = {}) => ({ ...stmLine(n, pt === "IP" ? id : null, { DMIS: paid, AE: 1 }, null, "appeal"), patient_type: pt, vn: pt === "OP" ? id : null, paid_total: paid, done_keys: ["DMIS"], ...o });
  const run = (pt, lines, debts) => {
    const es = planSettle(lines, debts, { entryDate: "2026-11-20", close: (r) => r.status !== "under" });
    assert.ok(es.every((e) => !("settle_key" in e) && e.entry_date === "2026-11-20"));
    const rows = previewRows(lines, debts, [], pt);
    assert.equal(summarize(rows).groups.held.n, 0);
    assert.ok(rows.every((r) => !r.refs && !r.waiting));
    return [es.map((e) => [e.ref, e.kind, e.amount, e.stm_row_id]), rows.map((r) => [r.group, r.status, r.paid, r.remaining])];
  };
  // UC OP: แบ่งตามคงเหลือ แล้วปิดส่วนเกิน ; บรรทัดอุทธรณ์ยอดติดลบ = เรียกคืน
  const op = "690901000001";
  assert.deepEqual(run("OP", [line("OP", op, "1", 80)], [debt("OP", op, "11", "30.00", "1102050101.216"), debt("OP", op, "12", "40.00", "1102050101.216")]),
    [[["12", "settle", "-40.00", "1"], ["11", "settle", "-40.00", "1"], ["11", "diff", "10.00", "1"]], [["diff", "over", 80, -10]]]);
  assert.deepEqual(run("OP", [line("OP", op, "1", -50)], [debt("OP", op, "11", "0", "1102050101.216")]),
    [[["11", "settle", "50.00", "1"], ["11", "diff", "-50.00", "1"]], [["diff", "recall", -50, 50]]]);
  // OFC IP
  assert.deepEqual(run("IP", [line("IP", "690000001", "1", 700), line("IP", "690000001", "2", 200, { done: true })], [debt("IP", "690000001", "690000001", "1000.00", "1102050101.402")]),
    [[["690000001", "settle", "-700.00", "1"]], [["diff", "under", 700, 300]]]);
  // REP อปท.: เฉพาะ .801/.802 และเงินโอนต้องตรงระดับสตางค์
  const lgo = repDebts("LGO", [debt("IP", "690000002", "690000002", "500.00", "1102050102.802"), debt("IP", "690000003", "690000003", "500.00", MAIN)]);
  assert.deepEqual(run("IP", [line("IP", "690000002", "900000001", 500), line("IP", "690000003", "900000002", 500)], lgo),
    [[["690000002", "settle", "-500.00", "900000001"]], [["match", "match", 500, 0], ["none", "not_stm", 500, null]]]);
  const agg = { n: 1, pending_n: 0, other_n: 0, total: "1000.00", receipt_no: "1/1", receipt_date: "2026-11-20", receipts: 1, cancelled_n: 0, moved: false };
  assert.deepEqual([repGate("1000.00", agg).status, repGate("1000.01", agg).status], ["ready", "mismatch"]);
});
