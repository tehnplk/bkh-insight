import type { NextRequest } from "next/server";
import { insightQuery } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { locked } from "../ar-sync/sync";
import { closedThrough } from "../ar-trial-balance/trial-balance";
import { fail, sessionUser } from "../fwf-card/data";
import { capBlock, fyStartOf, planTotals, type CapTotals } from "./capitation";
import {
  BATCHES_SQL, BATCH_COUNTS_SQL, BATCH_INSERT_SQL, ENTRY_INSERT_SQL, MONTH_ERROR, isAnywherePool, loadAccounts, loadPending, notMigrated, parseMonth, planAccount, waitingFor,
  type AccountPlan, type CapBatch, type CapWaiting,
} from "./data";

/** ต่อบัญชีลูกหนี้: pool_before = pool ที่ใช้ตัดได้ (รับโอน − ใช้แล้วในปีงบ) ; blocked = เหตุที่ยืนยันบัญชีนี้ไม่ได้ */
export type CapAccountPreview = {
  code: string; name: string; clear_code: string; clear_short_code: string | null;
  pool_received: number; pool_used: number; pool_before: number; pool_after: number; totals: CapTotals; blocked: string | null; can_confirm: boolean;
  /** เงินโอนถึงสิ้นเดือนที่รอออกใบเสร็จ (ยังไม่นับใน pool) และจะเข้า clear_code หรือยังไม่แน่ชัด มี = ยืนยันไม่ได้ */
  waiting: CapWaiting[];
  /** กลุ่ม OP ANYWHERE: totals = ตัดเท่าที่มีเงิน ; short = แผนเมื่อกดลงส่วนต่าง (ตัดเงินที่เหลือแล้วลง diff) ; accounts = บัญชีลูกหนี้ของกลุ่ม */
  anywhere?: { accounts: string[]; short: CapTotals; blocked: string | null };
};
/** response ของ GET ?month= : แผนตัดหนี้ ณ สิ้นเดือน (เดือนนี้ = ถึงวันนี้) และชุดที่ตัดแล้วล่าสุด */
export type CapPreview = {
  month: string; month_end: string; fy_start: string; ended: boolean; closed_through: string | null; accounts: CapAccountPreview[]; batches: CapBatch[];
};
/** batch_ids = ชุดละบัญชีลูกหนี้ (กลุ่ม OP ANYWHERE ได้หลายชุด) */
export type CapResult = { batch_ids: string[]; settle_n: number; diff_n: number; settle_amount: number; diff_amount: number; shifted: number };

class CapError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const blockOf = (p: AccountPlan, waiting: CapWaiting[], ended: boolean, month: string, through: string | null) => {
  const unknown_n = waiting.filter((w) => w.unknown).length;
  return capBlock({ ended, month, through, ...p.account, pending_n: waiting.length - unknown_n, unknown_n, entries: p.plan.entries.length, debts: p.plan.totals.n });
};
/** body.mode ของกลุ่ม OP ANYWHERE: settle = ตัดเท่าที่มีเงิน, short = ตัดเงินที่เหลือแล้วลงส่วนต่างส่วนที่ไม่พอ ; บัญชีเหมาจ่ายลงส่วนต่างเสมอ */
const MODES = ["settle", "short"] as const;

export async function GET(request: NextRequest) {
  if (!(await sessionUser())) return fail("unauthorized", 401);
  const m = parseMonth(request.nextUrl.searchParams.get("month") ?? "", todayIso());
  if (!m) return fail(MONTH_ERROR);
  try {
    const [accounts, batches, through, pending] = await Promise.all([
      loadAccounts(insightQuery), insightQuery<CapBatch>(BATCHES_SQL), closedThrough(insightQuery), loadPending(insightQuery, m.end),
    ]);
    const plans = await Promise.all(accounts.map((a) => planAccount(insightQuery, a, m.month, m.end, false)));
    const body: CapPreview = {
      month: m.month, month_end: m.end, fy_start: fyStartOf(m.month), ended: m.ended, closed_through: through, batches,
      accounts: await Promise.all(plans.map(async (p) => {
        const { accounts, ...account } = p.account;
        const waiting = waitingFor(pending, p.account, m.month);
        const blocked = blockOf(p, waiting, m.ended, m.month, through);
        const short = isAnywherePool(account) ? await planAccount(insightQuery, p.account, m.month, m.end) : null;
        return {
          ...account, pool_received: p.received, pool_used: p.used, pool_before: p.plan.pool_before, pool_after: p.plan.pool_after,
          totals: p.plan.totals, blocked, can_confirm: !blocked, waiting,
          ...(short && { anywhere: { accounts: accounts ?? [], short: short.plan.totals, blocked: blockOf(short, waiting, m.ended, m.month, through) } }),
        };
      })),
    };
    return Response.json(body);
  } catch (e) {
    return notMigrated(e);
  }
}

/**
 * POST { month, account, mode? } ยืนยันตัดหนี้สิ้นเดือนของบัญชีลูกหนี้หนึ่งบัญชี หรือกลุ่ม OP ANYWHERE (account = "ANYWHERE" ต้องส่ง mode):
 * คำนวณแผนใหม่ภายใต้ lock ของ ar_ledger (ไม่เชื่อยอดจาก client) ลงชุดใน ar_capitation_batch ชุดละบัญชีลูกหนี้ของรายการ
 * และแถว source capitation ลงวันสิ้นเดือน (เดือนที่รายได้/ส่วนต่างเกิด เหมือนตัดหนี้สิ้นเดือนของบัตรต่างด้าว)
 */
export async function POST(request: Request) {
  const user = await sessionUser();
  if (!user) return fail("unauthorized", 401);
  const b = ((await request.json().catch(() => null)) ?? {}) as { month?: unknown; account?: unknown; mode?: unknown };
  const m = parseMonth(b.month, todayIso());
  if (!m) return fail(MONTH_ERROR);
  try {
    const result = await locked(async (tx): Promise<CapResult> => {
      const account = (await loadAccounts(tx)).find((a) => a.code === b.account);
      if (!account) throw new CapError("บัญชีนี้ไม่ได้ตัดด้วยเงินเหมาจ่าย", 400);
      const anywhere = isAnywherePool(account);
      if (anywhere && !MODES.includes(b.mode as (typeof MODES)[number])) throw new CapError("mode ต้องเป็น settle หรือ short", 400);
      const p = await planAccount(tx, account, m.month, m.end, b.mode !== "settle");
      const waiting = waitingFor(await loadPending(tx, m.end), account, m.month);
      const blocked = blockOf(p, waiting, m.ended, m.month, await closedThrough(tx));
      if (blocked) throw new CapError(blocked, 409);
      const { plan } = p;
      // ชุดละบัญชีลูกหนี้ (ar_capitation_batch.account_code) ; pool ของชุดเป็นของทั้ง pool
      const byAccount = new Map<string, typeof plan.entries>();
      for (const e of plan.entries) byAccount.set(e.account_code ?? account.code, [...(byAccount.get(e.account_code ?? account.code) ?? []), e]);
      const out: CapResult = { batch_ids: [], settle_n: plan.totals.settle_n, diff_n: plan.totals.diff_n, settle_amount: plan.totals.settle, diff_amount: plan.totals.diff, shifted: 0 };
      for (const [code, entries] of byAccount) {
        const t = planTotals(plan.rows.filter((r) => (r.account_code ?? account.code) === code && (r.settle || r.diff)));
        const counts = { n: t.n, settle_n: t.settle_n, diff_n: t.diff_n, settle_amount: t.settle, diff_amount: t.diff };
        const [{ id }] = await tx<{ id: string }>(BATCH_INSERT_SQL, [
          `${m.month}-01`, code, account.clear_code, account.clear_short_code, plan.pool_before, plan.pool_after, JSON.stringify(counts), user.name, user.userId,
        ]);
        const rows = await tx<{ shifted: boolean }>(ENTRY_INSERT_SQL, [JSON.stringify(entries), id]);
        if (rows.length !== entries.length) throw new CapError("รายการถูกตัดไปแล้ว กดดูตัวอย่างใหม่", 409);
        const shifted = rows.filter((r) => r.shifted).length;
        await tx(BATCH_COUNTS_SQL, [id, JSON.stringify({ ...counts, shifted })]);
        out.batch_ids.push(id);
        out.shifted += shifted;
      }
      return out;
    });
    return Response.json(result);
  } catch (e) {
    if (e instanceof CapError) return fail(e.message, e.status);
    return notMigrated(e);
  }
}
