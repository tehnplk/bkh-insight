import { TelegramDashboard } from "./telegram-dashboard";

export const metadata = { title: "ภาพผู้รับบริการเข้า Telegram" };

// admin เท่านั้น (proxy.ts และ ../layout.tsx) ส่วน /api/admin/telegram เช็ค role ซ้ำ
export default function Page() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title text-balance">ภาพผู้รับบริการเข้า Telegram</h1>
      <TelegramDashboard />
    </div>
  );
}
