import { auth, signOut } from "@/auth";
import { loadBackups } from "@/lib/backup";
import { backupAlert } from "@/lib/backup-status";
import { STALE_DAYS } from "@/lib/ar-case-access";
import { formatCount } from "@/lib/number-format";
import { staleCases } from "@/app/api/fund/ar-cases/sql";
import { casesAllowed } from "@/app/api/fund/ar-cases/session";
import { ProfileMenu, type MenuAlerts } from "./profile-menu";

// จุดแจ้งเตือนของ admin อ่านจากไฟล์สถานะสำรองบน server ; ไม่มีโฟลเดอร์สำรอง (เครื่อง dev) = ไม่แจ้ง
async function adminAlerts(): Promise<MenuAlerts> {
  const b = await loadBackups();
  const alert = b.configured ? backupAlert(b.status, b.files, Date.now()) : null;
  return alert ? { "/admin/backup": alert } : {};
}

// ทะเบียนรายที่พัก (admin และกลุ่มงานประกัน/การเงิน): มีรายที่ยังไม่ปิดและไม่ได้ตรวจเกิน STALE_DAYS วัน = จุดแจ้งเตือนพร้อมลิงก์ในเมนูโปรไฟล์
async function caseAlerts(user: Parameters<typeof casesAllowed>[0]): Promise<MenuAlerts> {
  if (!(await casesAllowed(user))) return {};
  const n = await staleCases();
  return n ? { "/fund/ar-cases": { level: "notice", label: "ทะเบียนรายที่พัก", reason: `${formatCount(n)} รายไม่ได้ตรวจเกิน ${STALE_DAYS} วัน` } } : {};
}

// Server component: reads the session cookie, so it must sit inside <Suspense> (cacheComponents).
export async function UserMenu() {
  const session = await auth();
  if (!session?.user?.name) return null;
  const admin = session.user.role === "admin";
  const [adminA, caseA] = await Promise.all([admin ? adminAlerts() : {}, caseAlerts(session.user)]);

  return (
    <ProfileMenu
      name={session.user.name}
      userKey={session.user.userId ?? `super:${session.user.name}`}
      admin={admin}
      alerts={{ ...adminA, ...caseA }}
      signOut={async () => {
        "use server";
        // logged_out=1 stops /login from starting SSO again while the IdP session is still alive.
        await signOut({ redirectTo: "/login?logged_out=1" });
      }}
    />
  );
}
