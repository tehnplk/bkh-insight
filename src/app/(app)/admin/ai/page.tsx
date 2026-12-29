import { AiSettings } from "./ai-settings";

export const metadata = { title: "ตั้งค่า AI" };

// admin เท่านั้น (proxy.ts และ ../layout.tsx) ส่วน /api/admin/ai เช็ค role ซ้ำ
export default function Page() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title text-balance">ตั้งค่า AI</h1>
      <AiSettings />
    </div>
  );
}
