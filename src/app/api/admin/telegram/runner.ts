import "server-only";
import { everyMinute } from "@/app/api/opd/_lib/timer";
import { tick } from "./job";

// ภาพสรุปผู้รับบริการเข้า Telegram เริ่มจาก src/instrumentation.ts ; timer ของตัวเอง งานอื่นล้มหรือช้าไม่กระทบ
export const startRunner = () => everyMinute("__telegramDashboardTimer", "admin/telegram schedule", tick);
