import { Suspense } from "react";
import { Skeleton } from "@/app/(app)/fund/_components/ui";
import { WaitMoph } from "./wait-moph";

const TITLE = "ส่งเวลารอคอยส่วนกลาง";
export const metadata = { title: TITLE };

const title = <h1 className="text-title text-balance">{TITLE}</h1>;

export default function Page() {
  return (
    // แถวหัวข้ออยู่ใน WaitMoph เพราะตัวเลือกวันที่อ่าน URL (useSearchParams ต้องอยู่ใต้ Suspense)
    <Suspense
      fallback={
        <>
          <div className="flex min-h-9 items-center">{title}</div>
          <div className="mt-6">
            <Skeleton rows={10} />
          </div>
        </>
      }
    >
      <WaitMoph title={title} />
    </Suspense>
  );
}
