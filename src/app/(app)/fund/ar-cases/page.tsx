import { redirect } from "next/navigation";
import { Suspense } from "react";
import { auth } from "@/auth";
import { casesAllowed } from "@/app/api/fund/ar-cases/session";
import { ArCases } from "./ar-cases";

export const metadata = { title: "ทะเบียนรายที่พัก" };

// มีข้อมูลผู้ป่วย: เปิดได้เฉพาะ admin และกลุ่มงานประกัน/การเงิน (casesAllowed อ่านสดจาก users) ; /api/fund/ar-cases ตรวจซ้ำเอง
async function CasesOnly() {
  const session = await auth();
  if (!(await casesAllowed(session?.user))) redirect("/");
  return (
    <>
      <h1 className="text-title text-balance">ทะเบียนรายที่พัก</h1>
      <div className="mt-6">
        <ArCases />
      </div>
    </>
  );
}

export default function Page() {
  return (
    // อ่าน cookie และ DataGrid ใช้ useSearchParams ต้องอยู่ใต้ Suspense
    <Suspense fallback={<p className="text-sm text-muted">กำลังโหลด…</p>}>
      <CasesOnly />
    </Suspense>
  );
}
