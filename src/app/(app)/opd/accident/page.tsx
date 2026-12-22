import { Suspense } from "react";
import { Skeleton } from "@/app/(app)/fund/_components/ui";
import { SqlButton } from "@/components/sql-button/sql-button";
import { CASES_SQL } from "@/app/api/opd/accident/accident";
import { Accident } from "./accident";

const TITLE = "ผู้บาดเจ็บจราจร 7 วันอันตราย";
export const metadata = { title: TITLE };

const SQL_NOTE = (
  <>
    param <code className="font-mono">?</code> = วันเริ่ม และวันสิ้นสุด (วันรับบริการ YYYY-MM-DD ค.ศ.) ; เลือก visit ที่มีรหัสโรคขึ้นต้น V อย่างน้อย 1 รหัส
  </>
);

export default function Page() {
  return (
    <>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-3">
        <h1 className="text-title text-balance">{TITLE}</h1>
        <SqlButton sql={CASES_SQL} note={SQL_NOTE} />
      </div>
      <Suspense
        fallback={
          <div className="mt-6">
            <Skeleton rows={10} />
          </div>
        }
      >
        <Accident />
      </Suspense>
    </>
  );
}
