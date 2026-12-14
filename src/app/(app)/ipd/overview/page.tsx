import { Suspense } from "react";
import { IpdOverview, IpdOverviewSkeleton } from "./ipd-overview";

const TITLE = "ภาพรวมผู้ป่วยใน";
export const metadata = { title: TITLE };

const title = <h1 className="text-title text-balance">{TITLE}</h1>;

export default function Page() {
  return (
    // พื้นหน้าเต็มพื้นที่ <main> แบบหน้าแรก (หักล้าง padding ของ AppShell) ให้การ์ด bg-surface ลอยขึ้นมา
    <div className="-mx-8 -my-7 min-h-[calc(100%+3.5rem)] bg-background px-8 py-7 max-md:-mx-4 max-md:-my-5 max-md:min-h-[calc(100%+2.5rem)] max-md:px-4 max-md:py-5 print:m-0 print:min-h-0 print:bg-surface print:p-0">
      {/* แถวหัวข้ออยู่ใน IpdOverview เพราะตัวเลือกกองทุน/หอผู้ป่วยมาจาก response (useSearchParams ต้องอยู่ใต้ Suspense) */}
      <Suspense
        fallback={
          <>
            <div className="flex min-h-9 items-center">{title}</div>
            <div className="mt-5">
              <IpdOverviewSkeleton />
            </div>
          </>
        }
      >
        <IpdOverview title={title} />
      </Suspense>
    </div>
  );
}
