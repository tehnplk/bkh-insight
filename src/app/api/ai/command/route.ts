import { auth } from "@/auth";
import { todayIso } from "@/lib/thai-date";
import { casesAllowed } from "@/app/api/fund/ar-cases/session";
import { activeTarget, AiError, AiSetupError, complete } from "@/app/api/ai/_lib/provider";
import { cleanText, hasPersonName, maskNumbers, MAX_COMMAND, pagesFor, parseReply, resolveChoices, systemPrompt, userPrompt, type Choice } from "./command";

/** choice เดียว = เปิดหน้านั้น ; หลายรายการ หรือไม่ได้ใช้เลขในคำสั่ง = ให้ผู้ใช้เลือก ; message = ไม่ได้ผลจาก AI เพราะอะไร */
export type CommandResult = Choice | { choices: Choice[] } | { message: string };

const PER_MINUTE = 20;
// shortcut: นับในหน่วยความจำของ process เดียว รันหลาย process เมื่อไรเพดานจะคูณตามจำนวน
const windows = new Map<string, { since: number; n: number }>();
function overLimit(user: string): boolean {
  const now = Date.now();
  for (const [k, w] of windows) if (now - w.since >= 60_000) windows.delete(k);
  const w = windows.get(user) ?? { since: now, n: 0 };
  windows.set(user, w);
  return ++w.n > PER_MINUTE;
}

const fail = (error: string, status: number) => Response.json({ error }, { status });

// แปลงคำสั่งเป็น URL ของหน้าในระบบเท่านั้น ไม่บันทึกหรือเรียก API ใดแทนผู้ใช้ ; ห้าม log ข้อความคำสั่งและคำตอบ
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return fail("unauthorized", 401);
  const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
  if (typeof body?.text !== "string" || body.text.length > MAX_COMMAND) return fail(`คำสั่งต้องเป็นข้อความไม่เกิน ${MAX_COMMAND} ตัวอักษร`, 400);
  const text = cleanText(body.text);
  if (!text) return fail("ยังไม่ได้พิมพ์คำสั่ง", 400);
  if (overLimit(session.user.userId ?? `super:${session.user.name}`)) return fail("สั่งงานถี่เกินไป รอ 1 นาทีแล้วลองใหม่", 429);
  if (hasPersonName(text)) return Response.json({ message: "คำสั่งอาจมีชื่อบุคคล จึงไม่ส่งให้ AI ให้ใช้ HN แทนชื่อ" } satisfies CommandResult);

  try {
    const target = await activeTarget();
    const pages = pagesFor({ admin: session.user.role === "admin", teams: await casesAllowed(session.user) });
    const today = todayIso();
    const masked = maskNumbers(text);
    const raw = parseReply(await complete(target, systemPrompt(pages, today), userPrompt(masked)));
    if (!raw) return fail("อ่านคำตอบของ AI ไม่ได้", 502);
    const choices = resolveChoices(raw, pages, masked, today);
    const result: CommandResult = choices.length === 1 && !choices[0].unused ? choices[0] : choices.length ? { choices } : { message: "AI ไม่พบหน้าที่ตรงกับคำสั่ง" };
    return Response.json(result);
  } catch (e) {
    if (e instanceof AiSetupError) return fail(e.message, 503);
    if (e instanceof AiError) return fail(e.message, 502);
    throw e;
  }
}
