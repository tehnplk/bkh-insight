import { createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { hisQuery, insightQuery, type InsightTx } from "@/lib/db";
import { formatThaiMonth, todayIso } from "@/lib/thai-date";
import { MAX_RECEIPT_NO, isRealDate } from "../ar-settle/settle";
import { locked } from "../ar-sync/sync";
import { closedThrough } from "../ar-trial-balance/trial-balance";
import { attachPatients, fail, loadNames, sessionUser } from "../fwf-card/data";
import {
  SSS_ACCOUNTS_SQL, SSS_ADJRW_SQL, SSS_BATCHES_SQL, SSS_BATCH_COUNTS_SQL, SSS_BATCH_INSERT_SQL, SSS_DEBTS_SQL, SSS_ENTRY_INSERT_SQL, SSS_RECEIPT_USED_SQL,
} from "./sql";
import { SSS_ACCOUNTS, parseLetter, planSss, sssEntries, sssFingerprintInput, sssNote, validMonth, type SssDebt } from "./sss";

type Query = InsightTx;
type SssAccount = { code: string; diff_under_code: string | null; diff_over_code: string | null };
/** ชุดที่ตัดแล้ว ; counts = { op_n, ip_n, settle_amount, under, over, shifted } (บาท) */
export type SssBatch = {
  id: string; receipt_no: string; receipt_date: string; transfer_date: string; op_amount: string; ip_amount: string;
  counts: Record<string, number>; created_by: string; created_at: string;
};
/** GET ?month= : หนี้ของเดือนพร้อม HN/ชื่อ/AdjRW ให้หน้าเว็บคำนวณแผนด้วย planSss ; fingerprint ส่งกลับตอนยืนยัน */
export type SssPreview = {
  month: string; ended: boolean; closed_through: string | null; debts: SssDebt[]; accounts: SssAccount[]; batches: SssBatch[]; fingerprint: string;
};
export type SssResult = { batch_id: string; op_n: number; ip_n: number; settle_amount: number; under: number; over: number; shifted: number };

const ACCOUNTS = [SSS_ACCOUNTS.OP, SSS_ACCOUNTS.IP];
const HIS_CHUNK = 500;
const monthRange = (m: string) => {
  const y = +m.slice(0, 4), mo = +m.slice(5, 7);
  return [`${m}-01`, mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, "0")}-01`] as const;
};
const fingerprint = (month: string, debts: SssDebt[], accounts: SssAccount[]) =>
  createHash("sha256").update(sssFingerprintInput(month, debts, accounts)).digest("hex");

class SssError extends Error {
  constructor(message: string, readonly status: number, readonly stale = false) {
    super(message);
  }
}
function notMigrated(e: unknown) {
  const code = (e as { code?: string }).code;
  if (code !== "42P01" && code !== "42703") throw e;
  return fail("ยังไม่ได้รัน migration ตัดหนี้ประกันสังคม (ar_sss_batch)", 503);
}

/** AdjRW และ HN ของ AN จาก HOSxP (อ่านนอก lock) */
async function loadAdjrw(ans: string[]) {
  const list = [...new Set(ans)];
  const out = new Map<string, { hn: string | null; adjrw: number | null }>();
  for (let i = 0; i < list.length; i += HIS_CHUNK) {
    const part = list.slice(i, i + HIS_CHUNK);
    for (const r of await hisQuery<{ an: string; hn: string | null; adjrw: string | number | null }>(SSS_ADJRW_SQL(part.length), part))
      out.set(String(r.an), { hn: r.hn, adjrw: r.adjrw == null ? null : Number(r.adjrw) });
  }
  return out;
}
const loadDebts = (q: Query, month: string) => q<SssDebt>(SSS_DEBTS_SQL, [ACCOUNTS, ...monthRange(month)]);
const withAdjrw = (debts: SssDebt[], adj: Map<string, { adjrw: number | null }>) =>
  debts.map((d) => (d.patient_type === "IP" ? { ...d, adjrw: (d.an && adj.get(d.an)?.adjrw) ?? null } : d));
const ipAns = (debts: SssDebt[]) => debts.flatMap((d) => (d.patient_type === "IP" && d.an ? [d.an] : []));

export async function GET(request: NextRequest) {
  if (!(await sessionUser())) return fail("unauthorized", 401);
  const today = todayIso();
  const month = request.nextUrl.searchParams.get("month");
  if (!validMonth(month, today)) return fail("เดือนบริการต้องอยู่ระหว่าง ต.ค. 2569 ถึงเดือนนี้");
  try {
    const [raw, accounts, batches, through] = await Promise.all([
      loadDebts(insightQuery, month), insightQuery<SssAccount>(SSS_ACCOUNTS_SQL, [ACCOUNTS]), insightQuery<SssBatch>(SSS_BATCHES_SQL, [`${month}-01`]), closedThrough(insightQuery),
    ]);
    const op = raw.filter((d) => d.patient_type === "OP");
    const [adj, ops] = await Promise.all([
      loadAdjrw(ipAns(raw)),
      // HN ของ OP จาก ovst ตาม VN (SQL ของ fwf-card ทีละ 500)
      attachPatients(op.map((d) => ({ ...d, source: "rcpt_debt" as const, pttype: null, hipdata_code: null, hospmain: null, hospmain_chwpart: null }))),
    ]);
    const debts = withAdjrw(raw, adj);
    const hnOf = new Map<string, string | null>([...ops.map((d) => [`OP:${d.ref}`, d.hn] as const), ...debts.flatMap((d) => (d.an ? [[`IP:${d.ref}`, adj.get(d.an)?.hn ?? null] as const] : []))]);
    const names = await loadNames([...hnOf.values()].filter((h): h is string => !!h));
    const body: SssPreview = {
      month, ended: month < today.slice(0, 7), closed_through: through, accounts, batches, fingerprint: fingerprint(month, debts, accounts),
      debts: debts.map((d) => {
        const hn = hnOf.get(`${d.patient_type}:${d.ref}`) ?? null;
        return { ...d, hn, name: hn ? (names.get(hn) ?? null) : null };
      }),
    };
    return Response.json(body);
  } catch (e) {
    return notMigrated(e);
  }
}

/**
 * POST { month, receipt_no, receipt_date, transfer_date, letter, exclude, fingerprint } ยืนยันตัดหนี้ประกันสังคมของเดือนบริการหนึ่งใบเสร็จ
 * เชื่อจาก client แค่ตัวเลขในหนังสือ รายที่เอาออก และใบเสร็จ ; หนี้อ่านใหม่ภายใต้ lock ของ ar_ledger (AdjRW อ่าน HOSxP ก่อนเข้า lock)
 * ลายนิ้วมือไม่ตรงกับที่หน้าเห็น = 409 stale ไม่เขียน ; ลง ar_sss_batch และแถว source manual (settle + diff ปิดเป็น 0) อ้าง sss_batch_id
 */
export async function POST(request: Request) {
  const user = await sessionUser();
  if (!user) return fail("unauthorized", 401);
  const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const today = todayIso();
  const month = b.month;
  if (!validMonth(month, today) || month >= today.slice(0, 7)) return fail("ยืนยันได้เฉพาะเดือนบริการที่จบแล้ว ตั้งแต่ ต.ค. 2569");
  const letter = parseLetter(b.letter);
  if ("error" in letter) return fail(letter.error);
  const no = typeof b.receipt_no === "string" ? b.receipt_no.trim() : "";
  if (!no || no.length > MAX_RECEIPT_NO) return fail(`กรอกเลขที่ใบเสร็จ ไม่เกิน ${MAX_RECEIPT_NO} ตัวอักษร`);
  const date = b.receipt_date, transfer = b.transfer_date;
  if (!isRealDate(date) || date < `${month}-01` || date > today) return fail("วันที่ใบเสร็จต้องไม่ก่อนเดือนบริการและไม่เกินวันนี้");
  if (!isRealDate(transfer) || transfer > today) return fail("วันที่โอนไม่ถูกต้อง");
  if (!Array.isArray(b.exclude) || b.exclude.length > 10000 || !b.exclude.every((k) => typeof k === "string")) return fail("exclude ต้องเป็นรายการข้อความ");
  if (typeof b.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(b.fingerprint)) return fail("ไม่มีลายนิ้วมือของตัวอย่าง โหลดหน้าใหม่");
  const exclude = new Set(b.exclude as string[]);

  try {
    // HOSxP อ่านก่อนถือ lock ; AN ที่เพิ่งมีหลังอ่านไม่มี AdjRW ลายนิ้วมือจึงไม่ตรง (409)
    const adj = await loadAdjrw(ipAns(await loadDebts(insightQuery, month)));
    const result = await locked(async (tx): Promise<SssResult> => {
      const through = await closedThrough(tx);
      if (through && date.slice(0, 7) <= through) throw new SssError(`วันที่ใบเสร็จอยู่ในงวดที่ปิดแล้ว (ถึง ${formatThaiMonth(through)})`, 409);
      const [{ used }] = await tx<{ used: boolean }>(SSS_RECEIPT_USED_SQL, [no]);
      if (used) throw new SssError(`เลขที่ใบเสร็จ ${no} ใช้แล้ว (ตัดหนี้ประกันสังคมหรือรับเงินที่บันทึกเอง)`, 409);
      const accounts = await tx<SssAccount>(SSS_ACCOUNTS_SQL, [ACCOUNTS]);
      const debts = withAdjrw(await loadDebts(tx, month), adj);
      if (fingerprint(month, debts, accounts) !== b.fingerprint)
        throw new SssError("หนี้ของเดือนนี้เปลี่ยนไปหลังโหลดตัวอย่าง (ยอด AdjRW หรือบัญชี) ไม่ได้บันทึก โหลดตัวอย่างใหม่แล้วตรวจอีกครั้ง", 409, true);
      const plan = planSss(debts, letter, exclude);
      if (plan.blocks.length) throw new SssError(plan.blocks.join(" · "), 409);
      const diffCode = new Map(accounts.map((a) => [a.code, a]));
      for (const r of plan.rows.filter((x) => x.included && x.diff)) {
        const a = diffCode.get(r.account_code);
        if (!(r.diff < 0 ? a?.diff_under_code : a?.diff_over_code))
          throw new SssError(`บัญชี ${r.account_code} ยังไม่กำหนดบัญชีส่วนต่าง${r.diff < 0 ? " (ได้รับต่ำกว่า)" : " (ได้รับสูงกว่า)"} ให้ผู้ดูแลตั้งที่บัญชีลูกหนี้ตามสิทธิ`, 409);
      }
      const t = plan.totals;
      const [{ id }] = await tx<{ id: string }>(SSS_BATCH_INSERT_SQL, [
        `${month}-01`, no, date, transfer, letter.op_amount, letter.op_visits, letter.ip_amount, letter.ip_cases, letter.ip_adjrw, letter.ip_rate, user.name, user.userId,
      ]);
      const entries = sssEntries(plan).map((e) => ({ ...e, note: sssNote(e.kind, month, no) }));
      const rows = await tx<{ shifted: boolean }>(SSS_ENTRY_INSERT_SQL, [id, date, JSON.stringify(entries)]);
      if (rows.length !== entries.length) throw new SssError("หนี้บางรายไม่พบในสมุด โหลดตัวอย่างใหม่", 409, true);
      const out: SssResult = {
        batch_id: id, op_n: t.op_n, ip_n: t.ip_n, settle_amount: (t.op_received + t.ip_received) / 100, under: t.under / 100, over: t.over / 100, shifted: rows.filter((r) => r.shifted).length,
      };
      await tx(SSS_BATCH_COUNTS_SQL, [id, JSON.stringify({ ...out, batch_id: undefined })]);
      return out;
    });
    return Response.json(result);
  } catch (e) {
    if (e instanceof SssError) return Response.json({ error: e.message, ...(e.stale && { stale: true }) }, { status: e.status });
    // ใบเสร็จซ้ำที่ยืนยันพร้อมกัน (unique ar_sss_batch_receipt_uq)
    if ((e as { code?: string }).code === "23505") return fail(`เลขที่ใบเสร็จ ${no} ใช้แล้ว`, 409);
    return notMigrated(e);
  }
}
