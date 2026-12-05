import { Suspense } from "react";
import { ArDunning } from "./ar-dunning";

const TITLE = "หนังสือทวงถามค้างชำระ";
export const metadata = { title: TITLE };

export default function Page() {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-title text-balance">{TITLE}</h1>
      {/* แท็บอยู่ใน URL และ DataGrid ใช้ useSearchParams ต้องอยู่ใต้ Suspense */}
      <Suspense fallback={<p className="text-sm text-muted">กำลังโหลด…</p>}>
        <ArDunning />
      </Suspense>
    </div>
  );
}
