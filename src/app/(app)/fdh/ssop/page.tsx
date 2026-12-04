import { Suspense } from "react";
import { ChiGrid } from "../_components/chi-grid";

const TITLE = "ส่งเบิกประกันสังคมผู้ป่วยนอก (SSOP)";
export const metadata = { title: TITLE };

export default function Page() {
  return (
    <div>
      <h1 className="text-title text-balance">{TITLE}</h1>
      <div className="mt-6">
        {/* DataGrid และ DateRangeFilter ใช้ useSearchParams ต้องอยู่ใต้ Suspense */}
        <Suspense fallback={<p className="text-sm text-muted">กำลังโหลด…</p>}>
          <ChiGrid kind="ssop" />
        </Suspense>
      </div>
    </div>
  );
}
