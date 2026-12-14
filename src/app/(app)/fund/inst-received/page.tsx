import { Suspense } from "react";
import { InstReceived } from "./inst-received";

const TITLE = "ค่าอุปกรณ์ที่ได้รับ";
export const metadata = { title: TITLE };

const title = <h1 className="text-title text-balance">{TITLE}</h1>;

export default function Page() {
  return (
    <div>
      {/* แถวหัวข้ออยู่ใน InstReceived เพราะตัวกรองใช้ useSearchParams ต้องอยู่ใต้ Suspense */}
      <Suspense
        fallback={
          <>
            {title}
            <p className="mt-6 text-sm text-muted">กำลังโหลด…</p>
          </>
        }
      >
        <InstReceived title={title} />
      </Suspense>
    </div>
  );
}
