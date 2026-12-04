import { Suspense } from "react";
import { ArSss } from "./ar-sss";

const TITLE = "ตัดหนี้ประกันสังคม";
export const metadata = { title: TITLE };

export default function Page() {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-title text-balance">{TITLE}</h1>
      {/* เดือนอยู่ใน URL (useSearchParams) */}
      <Suspense fallback={<p className="text-sm text-muted">กำลังโหลด…</p>}>
        <ArSss />
      </Suspense>
    </div>
  );
}
