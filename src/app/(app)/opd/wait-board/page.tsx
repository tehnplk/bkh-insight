import { Suspense } from "react";
import { Skeleton } from "@/app/(app)/fund/_components/ui";
import { WaitBoard } from "./wait-board";

const TITLE = "ส่งเวลารอคอย OPD";
export const metadata = { title: TITLE };

const title = <h1 className="text-title text-balance">{TITLE}</h1>;

export default function Page() {
  return (
    // แถวหัวข้ออยู่ใน WaitBoard เพราะตัวเลือกวันที่อ่าน URL (useSearchParams ต้องอยู่ใต้ Suspense)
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
      <WaitBoard title={title} />
    </Suspense>
  );
}
