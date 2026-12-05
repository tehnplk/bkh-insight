import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { todayIso } from "@/lib/thai-date";
import { loadLookups } from "@/app/api/fund/_lib/fund";
import { loadFundRules, withAdpIcodes } from "../sql";
import { monthBounds, type RuleCheck } from "../rules";
import { runCheck } from "./run";

/** response ของ GET /api/admin/ar-funds/check?month=YYYY-MM */
export type FundCheckData = { month: string; start: string; end: string; checks: RuleCheck[] };

export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (session.user.role !== "admin") return Response.json({ error: "forbidden" }, { status: 403 });

  const month = request.nextUrl.searchParams.get("month") ?? "";
  const bounds = monthBounds(month, todayIso());
  if (!bounds) return Response.json({ error: "month ต้องเป็น YYYY-MM ตั้งแต่ 2024-10 ถึงเดือนปัจจุบัน" }, { status: 400 });
  const { start, end } = bounds;

  const [rules, lk] = await Promise.all([loadFundRules().then(withAdpIcodes), loadLookups()]);
  const body: FundCheckData = { month, start, end, checks: await runCheck(rules, lk, bounds) };
  return Response.json(body);
}

