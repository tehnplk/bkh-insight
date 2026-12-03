import type { ReactNode } from "react";
import type { ArtKey } from "@/app/api/fund/schemes/schemes";

// ภาพเส้นประจำสิทธิ (viewBox 48 เส้น currentColor) วาดเอง ไม่ใช้ตราหรือโลโก้ของหน่วยงาน
// สีมาจาก --scheme ที่การ์ดตั้งไว้ (สีประจำสิทธิ) ; ชิ้นที่เน้นเติมสีนั้นแบบอ่อน ; ล้อเติมสีพื้นกรอบเพื่อบังเส้นด้านหลัง
const A = "fill-[color-mix(in_oklab,var(--scheme)_45%,var(--surface))]";
const TILE = "fill-[color-mix(in_oklab,var(--scheme)_14%,var(--surface))]";
const ARTS: Record<ArtKey, ReactNode> = {
  // บัตร + กากบาท
  uc: (
    <>
      <rect x="5" y="11" width="38" height="26" rx="3" />
      <path className={A} d="M14.5 17h5v4.5H24v5h-4.5V31h-5v-4.5H10v-5h4.5z" />
      <path d="M28 20h10M28 25h10M28 30h6" />
    </>
  ),
  // อาคารเสา
  ofc: (
    <>
      <path className={A} d="M6 18 24 8l18 10z" />
      <path d="M9 21.5h30M12 24v12M20 24v12M28 24v12M36 24v12M8 38.5h32M6 42.5h36" />
    </>
  ),
  // อาคารเล็ก + บ้าน
  lgo: (
    <>
      <path d="M7 40V15h17v25M11.5 20h3M17 20h3M11.5 26h3M17 26h3M13.5 40v-6h5v6" />
      <path className={A} d="M28 28.5 35.5 22l7.5 6.5V40H28z" />
      <path d="M33 40v-5h5v5M4 40.5h40" />
    </>
  ),
  // เส้นขอบฟ้าเมือง
  bkk: (
    <>
      <path className={A} d="M27 40V9h9v31z" />
      <path d="M6 40V25h7v15M13 40V15h8v25M21 40V21h6v19M36 40V22h6v18M30 15h3M30 20h3M30 25h3M16 20h2M16 25h2M4 40.5h40" />
    </>
  ),
  // รถเมล์
  bmt: (
    <>
      <rect className={A} x="5" y="11" width="38" height="23" rx="4" />
      <path d="M9 16h30v8H9zM19 16v8M29 16v8M5 29h38" />
      <circle className={TILE} cx="14" cy="35.5" r="3.5" />
      <circle className={TILE} cx="34" cy="35.5" r="3.5" />
    </>
  ),
  // หัวรถไฟ
  srt: (
    <>
      <path className={A} d="M7 21h17v12H7z" />
      <path d="M24 33V12h15v21H7M11 21v-6h4v6M28 16h7v6h-7zM4 41.5h40" />
      <circle className={TILE} cx="13" cy="36" r="4" />
      <circle className={TILE} cx="25" cy="36" r="4" />
      <circle className={TILE} cx="34" cy="37" r="3" />
    </>
  ),
  // หมวกนิรภัย
  sss: (
    <>
      <path className={A} d="M9 32a15 15 0 0 1 30 0z" />
      <path d="M21.5 18v14M26.5 18v14" />
      <rect x="5" y="32" width="38" height="5" rx="2.5" />
    </>
  ),
  // บัตร + เครื่องหมายคำถาม
  stp: (
    <>
      <rect x="5" y="11" width="38" height="26" rx="3" />
      <circle className={A} cx="17" cy="24" r="7.5" />
      <path d="M14.5 22a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.6v.6M17 29.5v.01M29 20h9M29 25h9M29 30h6" />
    </>
  ),
  // หนังสือเดินทาง
  nrh: (
    <>
      <rect className={A} x="11" y="5" width="26" height="38" rx="3" />
      <circle cx="24" cy="20" r="7" />
      <path d="M24 13c-3 4-3 10 0 14 3-4 3-10 0-14M17 20h14M18 34h12" />
    </>
  ),
  // รถ + โล่
  ins: (
    <>
      <path d="M4 33v-5l4-8h15l5 8v5zM4 28h24" />
      <circle className={TILE} cx="10.5" cy="33.5" r="3" />
      <circle className={TILE} cx="21.5" cy="33.5" r="3" />
      <path className={A} d="M37 12l7 3v6c0 5-3 8.5-7 10.5-4-2-7-5.5-7-10.5v-6z" />
      <path d="m34 21.5 2 2 4-4" />
    </>
  ),
  // เอกสาร + ตรา
  agency: (
    <>
      <path d="M9 5h18l8 8v29H9zM27 5v8h8M14 19h15M14 24h15M14 29h8" />
      <circle className={A} cx="34" cy="36" r="7" />
      <circle cx="34" cy="36" r="3.5" />
    </>
  ),
  // เอกสาร (สิทธิอื่น)
  other: (
    <>
      <path d="M12 5h17l8 8v30H12zM18 21h13M18 26h13M18 31h8" />
      <path className={A} d="M29 5v8h8z" />
    </>
  ),
};

export function SchemeArt({ art }: { art: ArtKey }) {
  return (
    <div className="grid size-11 shrink-0 place-items-center rounded-md bg-[color-mix(in_oklab,var(--scheme)_14%,var(--surface))] text-[color-mix(in_oklab,var(--scheme)_55%,var(--foreground))]">
      <svg viewBox="0 0 48 48" className="size-8" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {ARTS[art]}
      </svg>
    </div>
  );
}
