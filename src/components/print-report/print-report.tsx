"use client";

import { useCallback, useEffect, useRef } from "react";
import { Chart } from "chart.js";

// พิมพ์หน้า dashboard ที่มีการ์ดและกราฟ chart.js ลง A4 แนวตั้ง: <style>{printCss(id)}</style> + <div id={id}> ครอบเนื้อหา + ปุ่มที่เรียก usePrint()

/**
 * ตอนพิมพ์: ซ่อน sidebar/topbar ของ AppShell (แบบ /fund/ar-report) ให้เหลือ <main> ; สีพิมพ์ตามจอ ; การ์ด/แถวไม่ขาดกลางหน้า
 * ปุ่ม ตัวเลือกมุมมอง และปุ่มตารางข้อมูลของกราฟไม่พิมพ์ ; กราฟแท่งซ้อนปลดความกว้างขั้นต่ำ (เลื่อนแนวนอนบนจอ) ให้พอดีกระดาษ
 */
export const printCss = (id: string) => `@media print {
  @page { size: A4 portrait; margin: 12mm; }
  html { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  html, body { height: auto !important; background: var(--surface) !important; }
  :has(> #main) > :not(#main), :has(> aside + div > #main) > aside { display: none !important; }
  :has(> #main), :has(> aside + div > #main) { display: block !important; height: auto !important; overflow: visible !important; margin: 0 !important; border: 0 !important; border-radius: 0 !important; }
  #main { overflow: visible !important; padding: 0 !important; }
  #${id} section, #${id} dl > div, #${id} tr { break-inside: avoid; }
  #${id} button, #${id} [role="radiogroup"], #${id} a[download] { display: none !important; }
  #${id} .overflow-x-auto { overflow: visible !important; }
  #${id} .overflow-x-auto > [style*="min-width"] { min-width: 0 !important; }
  #${id} canvas { max-width: 100% !important; height: auto !important; }
}`;

/** ความกว้างกราฟตอนพิมพ์: A4 ขอบ 12 มม. เหลือ 186 มม. (96 px/นิ้ว) ลบ padding การ์ด p-5 สองข้าง ; ทุกการ์ดเต็มความกว้างเพราะกระดาษแคบกว่า breakpoint md */
const PRINT_CHART_W = Math.floor((186 / 25.4) * 96) - 40;

/**
 * คืนฟังก์ชันของปุ่มพิมพ์ และดูแลธีม/ขนาดกราฟตอนพิมพ์ด้วย Ctrl+P
 * กระดาษเป็นธีมสว่างเสมอ (ปุ่มพิมพ์สลับก่อนเปิดหน้าพิมพ์ ให้กราฟวาดใหม่ด้วยสีสว่างทัน ; Ctrl+P สลับตอน beforeprint ซึ่ง HTML ทันแต่กราฟอาจยังเป็นสีธีมมืด)
 * canvas ไม่ resize เองตอนพิมพ์ จึงตั้งขนาดกราฟเป็นความกว้างกระดาษใน beforeprint แล้วคืนขนาดอัตโนมัติใน afterprint (แนวทาง chart.js)
 */
export function usePrint() {
  const wasDark = useRef(false);
  const toLight = useCallback(() => {
    const html = document.documentElement;
    if (html.dataset.theme !== "dark") return;
    wasDark.current = true;
    html.dataset.theme = "light";
  }, []);
  useEffect(() => {
    const before = () => {
      toLight();
      for (const c of Object.values(Chart.instances)) {
        c.stop();
        c.resize(PRINT_CHART_W, c.height);
        c.update("none");
      }
    };
    const after = () => {
      for (const c of Object.values(Chart.instances)) c.resize();
      if (wasDark.current) document.documentElement.dataset.theme = "dark";
      wasDark.current = false;
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, [toLight]);
  return async () => {
    toLight();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.print();
  };
}
