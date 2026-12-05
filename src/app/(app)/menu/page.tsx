import { Suspense } from "react";
import { auth } from "@/auth";
import { casesAllowed } from "@/app/api/fund/ar-cases/session";
import { MenuGrid } from "./menu-grid";

const TITLE = "เมนูทั้งหมด";
export const metadata = { title: TITLE };

const title = <h1 className="text-title text-balance">{TITLE}</h1>;

// role และกลุ่มงาน (casesAllowed อ่านสดจาก users) ใช้แค่ตัดสินว่าจะแสดงหมวดผู้ดูแลระบบและป้าย "เฉพาะการเงิน/ประกัน"
// การกันสิทธิจริงอยู่ที่ proxy.ts, admin layout และหน้า /fund/ar-cases
async function Menu() {
  const session = await auth();
  return <MenuGrid title={title} admin={session?.user.role === "admin"} teamAccess={await casesAllowed(session?.user)} />;
}

export default function Page() {
  return (
    // อ่าน cookie ต้องอยู่ใต้ Suspense (cacheComponents)
    <Suspense
      fallback={
        <>
          {title}
          <p className="mt-6 text-sm text-muted">กำลังโหลด…</p>
        </>
      }
    >
      <Menu />
    </Suspense>
  );
}
