import { Suspense } from "react";
import { SettleReport } from "./settle-report";

const TITLE = "รายงานตัดหนี้ตาม REP";
export const metadata = { title: TITLE };

export default function Page() {
  return (
    <div>
      <h1 className="text-title text-balance">{TITLE}</h1>
      <div className="mt-6">
        {/* DataGrid และตัวกรองใช้ useSearchParams ต้องอยู่ใต้ Suspense */}
        <Suspense fallback={<p className="text-sm text-muted">กำลังโหลด…</p>}>
          <SettleReport />
        </Suspense>
      </div>
    </div>
  );
}
