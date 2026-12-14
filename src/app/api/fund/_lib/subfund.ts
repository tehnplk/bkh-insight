// คอลัมน์ "กองทุนย่อย" ของ /opd/admissions และ /ipd/admissions: แถวไหนเข้าเกณฑ์กองทุนย่อยใด (กติกาเดียวกับ /admin/ar-funds)
// แล้วเทียบกับ REP ล่าสุดของแถว ; logic pure อยู่ใน admin/ar-funds/rules.ts (classifyVisits, repPay)
import { hisQuery, insightQuery } from "@/lib/db";
import { formatBaht } from "@/lib/number-format";
import { fundOf, inList, type Lookups } from "./fund";
import { CHUNK, ITEMS_SQL, TOTALS_SQL, byChunks, itemNames, loadFundRules, withAdpIcodes, type ItemScope } from "@/app/api/admin/ar-funds/sql";
import {
  REP_PAY_LABEL, classifyVisits, repPay, ruleReady, ruleSide, subfundBadges,
  type Diag, type FundRule, type ItemRow, type SubFund, type SubFundSide, type VisitTotal,
} from "@/app/api/admin/ar-funds/rules";

// fund_amounts และ sub_fund (rep_sub_funds ของกติกา) ของ REP ล่าสุด (tran_id มากสุด ไม่กรอง scheme เหมือน latestRepSql) ใช้ rep_row_seq_no_idx / rep_row_an_idx ~7 ms ต่อ 1,000 key
const REP_FUNDS_SQL: Record<SubFundSide, string> = {
  OP: `SELECT DISTINCT ON (r.seq_no) r.seq_no AS k, r.fund_amounts, r.sub_fund FROM rep_row r
WHERE r.patient_type = 'OP' AND r.seq_no = ANY($1::text[]) ORDER BY r.seq_no, r.tran_id::bigint DESC`,
  IP: `SELECT DISTINCT ON (r.an) r.an AS k, r.fund_amounts, r.sub_fund FROM rep_row r
WHERE r.patient_type = 'IP' AND r.an = ANY($1::text[]) ORDER BY r.an, r.tran_id::bigint DESC`,
};
// วินิจฉัย: OP ovstdiag (index vn / vstdate), IP iptdiag (ix_an) pdx = diagtype 1
const DIAG_SQL = {
  OP: (n: number) => `SELECT vn, icd10, diagtype FROM ovstdiag WHERE ${inList("vn", n)}`,
  OP_RANGE: "SELECT vn, icd10, diagtype FROM ovstdiag WHERE vstdate BETWEEN ? AND ?",
  IP: (n: number) => `SELECT an AS vn, icd10, diagtype FROM iptdiag WHERE ${inList("an", n)}`,
};

const uniq = <T,>(xs: T[]) => [...new Set(xs)];

export type LatestRep = { fund_amounts: Record<string, unknown> | null; sub_fund: string[] | null };
/** REP ล่าสุดต่อ key (OP = VN, IP = AN) ; ไม่มี REP = ไม่มีใน map */
export async function latestRep(side: SubFundSide, keys: string[]): Promise<Map<string, LatestRep>> {
  if (!keys.length) return new Map();
  const rows = await insightQuery<LatestRep & { k: string }>(REP_FUNDS_SQL[side], [keys]);
  return new Map(rows.map((r) => [r.k, r]));
}

/**
 * กองทุนย่อยต่อ key (OP = VN, IP = AN) จากกติกาที่ตั้งเงื่อนไขแล้ว (ruleReady) และใช้กับฝั่งนี้ (ruleSide) ; ไม่เข้าเกณฑ์ = ไม่มีใน map
 * range: ช่วงวันรับบริการของ OP ทุก key ต้องอยู่ในช่วงนี้ เมื่อ key เกิน CHUNK อ่าน opitemrece ตามวันครั้งเดียวแทนหลายชุด
 * anySide = ข้ามการกรองฝั่งของกติกา (ใช้กับ /admin/ar-funds ที่เทียบทุกกติกากับ VN ผู้ป่วยนอก) ค่าเริ่มต้น false
 * IP อ่านตาม AN เสมอ (ห้ามสแกน opitemrece ตามวันของผู้ป่วยใน) ; names = เติมชื่อรายการ (ใช้แสดงผล ตัวกรองไม่ต้องใช้) ; codes = เฉพาะกติกาเหล่านี้
 */
export async function loadSubfunds(
  side: SubFundSide,
  keys: string[],
  lk: Lookups,
  opts: { range?: { start: string; end: string }; names?: boolean; codes?: string[]; anySide?: boolean } = {},
): Promise<Map<string, SubFund[]>> {
  if (!keys.length) return new Map();
  const rules = await withAdpIcodes((await loadFundRules()).filter((r) => ruleReady(r) && (opts.anySide || ruleSide(r, side)) && (!opts.codes || opts.codes.includes(r.code))));
  if (!rules.length) return new Map();
  const ptOf = (rs: FundRule[]) => {
    const funds = new Set(rs.flatMap((r) => r.hipdata_codes));
    return [...lk.pttype].filter(([, p]) => funds.has(p.fund)).map(([c]) => c);
  };
  const acts = (r: FundRule) => r.activities.filter((a) => a.active);
  const itemRules = rules.filter((r) => r.match_mode === "items");
  const totalRules = rules.filter((r) => r.match_mode !== "items");
  const itemPts = ptOf(itemRules);
  const totalPts = ptOf(totalRules);
  const incomes = uniq(itemRules.flatMap((r) => [...r.incomes, ...acts(r).flatMap((a) => a.incomes)]));
  const icodes = uniq(itemRules.flatMap((r) => [...r.icodes, ...r.required_icodes, ...acts(r).flatMap((a) => a.icodes)]));

  const range = side === "OP" && keys.length > CHUNK ? opts.range : undefined;
  const wanted = new Set(keys);
  const col = side === "OP" ? "vn" : "an";
  const run = async <T extends { vn: string }>(sql: (s: ItemScope) => string, tail: string[]) =>
    range
      ? (await hisQuery<T>(sql("range"), [range.start, range.end, ...tail])).filter((r) => wanted.has(r.vn))
      : byChunks<T>(keys, (n) => sql({ col, n }), tail);
  const [rawItems, rawTotals] = await Promise.all([
    itemPts.length && (incomes.length || icodes.length)
      ? run<Omit<ItemRow, "fund">>((s) => ITEMS_SQL(s, itemPts.length, incomes.length, icodes.length), [...itemPts, ...incomes, ...icodes])
      : [],
    totalPts.length ? run<Omit<VisitTotal, "fund">>((s) => TOTALS_SQL(s, totalPts.length), totalPts) : [],
  ]);
  const items: ItemRow[] = rawItems.map((r) => ({ ...r, fund: fundOf(lk, r.pttype) }));
  const totals: VisitTotal[] = rawTotals.map((r) => ({ ...r, fund: fundOf(lk, r.pttype) }));

  // วินิจฉัยเฉพาะเมื่อมีกติกาที่ใช้รหัสโรค และเฉพาะ key ที่มีรายการ/ยอด
  const diags = new Map<string, Diag[]>();
  if (rules.some((r) => r.icd10.length || acts(r).some((a) => a.icd10.length))) {
    const has = uniq([...items.map((i) => i.vn), ...totals.map((t) => t.vn)]);
    type D = { vn: string; icd10: string; diagtype: string | null };
    const rows = !has.length
      ? []
      : range
        ? await hisQuery<D>(DIAG_SQL.OP_RANGE, [range.start, range.end])
        : await byChunks<D>(has, DIAG_SQL[side]);
    const hasSet = new Set(has);
    for (const d of rows)
      if (hasSet.has(d.vn) && d.icd10) diags.set(d.vn, [...(diags.get(d.vn) ?? []), { icd10: d.icd10.toUpperCase(), pdx: d.diagtype?.trim() === "1" }]);
  }

  const funds = classifyVisits(rules, items, diags, totals);
  if (!funds.size) return funds;
  const repOf = await latestRep(side, [...funds.keys()]);
  const ruleOf = new Map(rules.map((r) => [r.code, r]));
  const all = [...funds.values()].flat();
  for (const [k, list] of funds)
    for (const f of list) {
      const rule = ruleOf.get(f.code), rep = repOf.get(k);
      Object.assign(f, repPay(rule?.rep_keys ?? [], rep ? rep.fund_amounts : undefined, rule?.rep_sub_funds, rep?.sub_fund ?? null));
    }

  if (opts.names) {
    const names = new Map((await itemNames(uniq(all.flatMap((f) => [...f.items, ...f.missing].map((i) => i.icode))))).map((n) => [n.code, n.name]));
    for (const f of all) for (const i of [...f.items, ...f.missing]) i.name = names.get(i.icode) ?? null;
  }
  return funds;
}

/** ข้อความในไฟล์ Excel เช่น "INST 2,800.00 (เป็นค่าเลนส์ 2,800.00) (REP จ่าย), PP 50.00 (ยังไม่มี REP)" ; undefined (โหลดไม่ได้) = ว่าง */
export const subfundText = (list: SubFund[] | undefined) =>
  subfundBadges(list ?? [])
    .map(({ fund: f, lens }) => `${f.code} ${formatBaht(f.amount)}${lens ? ` (เป็นค่าเลนส์ ${formatBaht(lens.amount)})` : ""} (${REP_PAY_LABEL[f.rep]})`)
    .join(", ");
