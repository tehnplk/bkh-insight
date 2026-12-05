import { Suspense } from "react";
import { OpdFund } from "./opd-fund";

export const metadata = { title: "มูลค่า OP ตามกองทุน" };

const title = <h1 className="text-title text-balance">มูลค่า OP ตามกองทุน</h1>;

export default function Page() {
  return (
    <div>
      {/* แถวหัวข้ออยู่ใน OpdFund เพราะตัวเลือกสิทธิมาจาก response เดียวกับตาราง (useSearchParams ต้องอยู่ใต้ Suspense) */}
      <Suspense
        fallback={
          <>
            {title}
            <p className="mt-6 text-sm text-muted">กำลังโหลด…</p>
          </>
        }
      >
        <OpdFund title={title} />
      </Suspense>
    </div>
  );
}
