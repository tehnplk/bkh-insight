import { Suspense } from "react";
import { PrintLetters } from "./print-letters";

export const metadata = { title: "พิมพ์หนังสือทวงถาม" };

// ไม่มีหัวข้อหน้า: หน้านี้คือกระดาษที่จะพิมพ์ ; ใช้ useSearchParams จึงอยู่ใต้ Suspense
export default function Page() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">กำลังโหลด…</p>}>
      <PrintLetters />
    </Suspense>
  );
}
