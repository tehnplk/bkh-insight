"use client";

import { useState } from "react";
import { btn } from "../_components/ui";
import { GL_BOOKS, GL_START, type GlBook } from "@/app/api/fund/ar-gl/gl";

/** id ของข้อความ "ส่งออกได้ตั้งแต่งวด ต.ค. 2569" ที่ GlReceiptExport แสดงเมื่อเลือกงวดก่อนนั้น */
export const GL_EARLY_ID = "gl-early";

/** ปุ่มส่งออกสมุดขาย OP/IP และสมุดทั่วไป (GET zip ไม่มีประวัติ) วางในแถวปุ่ม (flex-wrap) ของสมุดรายวัน ; error ขึ้นบรรทัดใหม่ท้ายแถว */
export function GlBookExports({ month }: { month: string }) {
  const early = month < GL_START.slice(0, 7);
  const [state, setState] = useState<{ month: string; busy?: GlBook; error?: string }>({ month });
  const error = state.month === month ? state.error : undefined;

  // fetch แทน <a download> เพื่อแสดง error ได้
  async function exportBook(book: GlBook) {
    setState({ month, busy: book });
    const res = await fetch(`/api/fund/ar-gl?${new URLSearchParams({ month, book })}`).catch(() => null);
    if (res?.ok) {
      const url = URL.createObjectURL(await res.blob());
      Object.assign(document.createElement("a"), { href: url, download: `${GL_BOOKS[book].file}-${month}.zip` }).click();
      URL.revokeObjectURL(url);
      setState({ month });
    } else {
      const body = await res?.json().catch(() => null);
      setState({ month, error: `ส่งออก GL (${GL_BOOKS[book].label}) ไม่สำเร็จ: ${body?.error ?? (res ? `HTTP ${res.status}` : "เชื่อมต่อไม่ได้")}` });
    }
  }

  return (
    <>
      {(Object.keys(GL_BOOKS) as GlBook[]).map((book) => (
        <button
          key={book}
          type="button"
          className={`${btn} ${early ? "disabled:cursor-not-allowed" : "disabled:cursor-wait"} disabled:opacity-60`}
          onClick={() => exportBook(book)}
          disabled={early || !!state.busy}
          aria-describedby={early ? GL_EARLY_ID : undefined}
        >
          {state.busy === book ? "กำลังสร้างไฟล์ GL…" : `ส่งออก GL (${GL_BOOKS[book].label})`}
        </button>
      ))}
      {error && <p role="alert" className="order-last basis-full text-sm text-danger">{error}</p>}
    </>
  );
}
