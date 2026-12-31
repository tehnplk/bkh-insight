import type { ReactNode } from "react";

// ภาพเส้นของการ์ดเมนู (viewBox 48 เส้น currentColor) แบบเดียวกับ fund/schemes/scheme-art.tsx
// สีมาจาก --cat ที่ผู้ใช้ตั้งไว้ (สีของสายงาน TRACK_COLOR ใน nav-items) ; A = ชิ้นเน้นเติมสีอ่อน ; T = เติมสีพื้นกรอบเพื่อบังเส้นด้านหลัง
const A = "fill-[color-mix(in_oklab,var(--cat)_45%,var(--surface))]";
const T = "fill-[color-mix(in_oklab,var(--cat)_14%,var(--surface))]";
const ARTS = {
  hospital: (
    <>
      <path d="M8 40V19h32v21M4 40.5h40M20 40v-8h8v8M13 25h4M13 31h4M31 25h4M31 31h4"/>
      <path className={A} d="M17 7h14v12H17z"/>
      <path d="M24 10v6M21 13h6"/>
    </>
  ),
  pie: (
    <>
      <circle cx="22" cy="26" r="15"/>
      <path d="M22 11v15l10.6 10.6"/>
      <path className={A} d="M27 6v15h15A15 15 0 0 0 27 6z"/>
    </>
  ),
  barsCheck: (
    <>
      <path d="M6 41.5h36M10 40V28h6v12M21 40V20h6v20M32 40V24h6v16"/>
      <circle className={A} cx="36" cy="11" r="6.5"/>
      <path d="m33.2 11 2 2 3.8-3.8"/>
    </>
  ),
  schemeTrend: (
    <>
      <path d="M6 8v32.5h36"/>
      <path d="m10 32 8-9 7 5 9-13 6 4"/>
      <circle className={A} cx="35" cy="34" r="6"/>
      <circle cx="35" cy="34" r="2.5"/>
    </>
  ),
  cards: (
    <>
      <rect x="6" y="8" width="16" height="14" rx="2"/>
      <rect className={A} x="26" y="8" width="16" height="14" rx="2"/>
      <rect x="6" y="26" width="16" height="14" rx="2"/>
      <rect x="26" y="26" width="16" height="14" rx="2"/>
      <path d="M10 13h8M10 31h8M30 31h8"/>
    </>
  ),
  tagCheck: (
    <>
      <path d="M6 10v13l19 19 15-15L21 8H8a2 2 0 0 0-2 2z"/>
      <circle cx="14" cy="16" r="2.5"/>
      <circle className={A} cx="36" cy="36" r="7"/>
      <path d="m33 36 2 2 4-4"/>
    </>
  ),
  barcode: (
    <>
      <rect x="5" y="10" width="38" height="28" rx="3"/>
      <path d="M11 16v16M15 16v16M18 16v16M23 16v10M27 16v10M31 16v10M35 16v16"/>
      <rect className={A} x="21" y="29" width="16" height="5" rx="1.5"/>
    </>
  ),
  priceBook: (
    <>
      <path d="M10 6h22a2 2 0 0 1 2 2v32a2 2 0 0 1-2 2H10z"/>
      <path d="M14 6v36M18 14h10M18 19h10"/>
      <path className={A} d="M28 26h10l5 4.5-5 4.5H28z"/>
      <circle cx="32" cy="30.5" r="1"/>
    </>
  ),
  personClip: (
    <>
      <circle cx="17" cy="15" r="6"/>
      <path d="M5 40c0-7 5-12 12-12s12 5 12 12"/>
      <rect className={A} x="29" y="16" width="14" height="18" rx="2"/>
      <path d="M32.5 22h7M32.5 26h7M32.5 30h4"/>
    </>
  ),
  bed: (
    <>
      <path d="M5 13v27M5 32h38v8M43 32v-5a5 5 0 0 0-5-5H21v10"/>
      <circle className={A} cx="13" cy="25" r="4.5"/>
    </>
  ),
  bedTrend: (
    <>
      <path d="M5 24v17M5 35h38v6M43 35v-3a4 4 0 0 0-4-4H22v7"/>
      <circle className={A} cx="13" cy="30" r="3.5"/>
      <path className={A} d="M26 19v-6h4v6zM33 19V9h4v10z"/>
      <path d="M19 19h24M26 19v-6h4v6M33 19V9h4v10"/>
    </>
  ),
  coinsPie: (
    <>
      <path d="M6 22v16c0 2.2 4.9 4 11 4s11-1.8 11-4V22M6 30c0 2.2 4.9 4 11 4s11-1.8 11-4"/>
      <ellipse className={A} cx="17" cy="22" rx="11" ry="4"/>
      <circle cx="35" cy="13" r="8"/>
      <path d="M35 5v8h8"/>
    </>
  ),
  dept: (
    <>
      <path d="M6 40V14l18-7 18 7v26M4 40.5h40"/>
      <rect className={A} x="13" y="19" width="9" height="8" rx="1"/>
      <rect x="26" y="19" width="9" height="8" rx="1"/>
      <path d="M13 31h9v9M26 40v-9h9v9"/>
    </>
  ),
  trend: (
    <>
      <path className={A} d="M10 32l7-8 6 4 8-11 8 6v17H10z" stroke="none"/>
      <path d="M6 8v32.5h36"/>
      <path d="m10 32 7-8 6 4 8-11 8 6"/>
    </>
  ),
  herb: (
    <>
      <path className={A} d="M24 5c-8 4-10 12-6 19 7-2 10-10 6-19z"/>
      <path d="M18 24c2-5 4-9 6-12M8 26h32a16 12 0 0 1-32 0zM15 41h18"/>
    </>
  ),
  drop: (
    <>
      <path className={A} d="M19 6c-6 9-11 14-11 21a11 11 0 0 0 22 0c0-7-5-12-11-21z"/>
      <circle className={T} cx="35" cy="34" r="8"/>
      <path d="m31.5 34 2.5 2.5 4.5-4.5"/>
    </>
  ),
  closePriv: (
    <>
      <rect x="5" y="9" width="31" height="23" rx="3"/>
      <path d="M10 16h13M10 21h9"/>
      <rect className={A} x="27" y="27" width="16" height="14" rx="2"/>
      <path d="M31 27v-3.5a4 4 0 0 1 8 0V27M35 32v4"/>
    </>
  ),
  opList: (
    <>
      <circle cx="13" cy="13" r="5"/>
      <path d="M4 30c0-5 4-9 9-9s9 4 9 9M27 10h15M27 17h15M27 24h15"/>
      <rect className={A} x="20" y="33" width="22" height="8" rx="4"/>
    </>
  ),
  opClock: (
    <>
      <circle cx="12" cy="13" r="5"/>
      <path d="M3 31c0-5 4-9 9-9s9 4 9 9"/>
      <circle className={A} cx="33" cy="29" r="11"/>
      <path d="M33 22v7l5 3"/>
    </>
  ),
  opSend: (
    <>
      <circle cx="17" cy="26" r="13"/>
      <path d="M17 18v8l5 3"/>
      <circle className={A} cx="35" cy="16" r="9"/>
      <path d="M35 21V11M31 15l4-4 4 4"/>
    </>
  ),
  ipList: (
    <>
      <path d="M4 14v17M4 25h19v6M23 25v-3a3 3 0 0 0-3-3h-8v6"/>
      <circle cx="8.5" cy="20.5" r="2.5"/>
      <path d="M28 10h14M28 17h14M28 24h14"/>
      <rect className={A} x="20" y="33" width="22" height="8" rx="4"/>
    </>
  ),
  sort: (
    <>
      <path d="M24 6v10M24 16 10 26M24 16l14 10M24 16v10"/>
      <rect className={A} x="4" y="29" width="12" height="12" rx="2"/>
      <rect x="18" y="29" width="12" height="12" rx="2"/>
      <rect x="32" y="29" width="12" height="12" rx="2"/>
    </>
  ),
  cCheck: (
    <>
      <circle className={A} cx="20" cy="20" r="13"/>
      <path d="M29.5 29.5 42 42M25 15.6a6.5 6.5 0 1 0 0 8.8"/>
    </>
  ),
  stpCheck: (
    <>
      <rect x="5" y="11" width="38" height="26" rx="3"/>
      <circle className={A} cx="16" cy="24" r="7"/>
      <path d="M13.5 22a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.6v.6M16 29.5v.01M27 21l2 2 4-4M27 30l2 2 4-4M35.5 22h3M35.5 31h3"/>
    </>
  ),
  pending: (
    <>
      <path d="M10 5h20l8 8v29H10z"/>
      <path d="M30 5v8h8M18 34h12l-6-7"/>
      <path className={A} d="M18 19h12l-6 7z"/>
    </>
  ),
  files: (
    <>
      <path d="M13 10h10l3 3h18v19M9 14h10l3 3h19v19"/>
      <path className={A} d="M5 18h11l3 3h20v19H5z"/>
      <path d="M22 36v-9M18 31l4-4 4 4"/>
    </>
  ),
  ssop: (
    <>
      <path className={A} d="M5 27a12 12 0 0 1 24 0z"/>
      <rect x="3" y="27" width="28" height="4.5" rx="2.25"/>
      <path d="M15 16v11M19 16v11M33 39h10M38 34l5 5-5 5"/>
    </>
  ),
  aipn: (
    <>
      <path className={A} d="M5 22a10 10 0 0 1 20 0z"/>
      <rect x="3" y="22" width="24" height="4" rx="2"/>
      <path d="M13.5 13v9M16.5 13v9M22 31v11M22 38h22v4M44 38v-2a3 3 0 0 0-3-3H31v5"/>
      <circle cx="26.5" cy="34.5" r="2"/>
    </>
  ),
  archive: (
    <>
      <rect x="5" y="9" width="30" height="8" rx="1.5"/>
      <path d="M7 17v21h22M33 17v6M15 23h10"/>
      <circle className={A} cx="36" cy="34" r="8"/>
      <path d="M36 30v4l3 2"/>
    </>
  ),
  flag: (
    <>
      <circle cx="10" cy="38" r="4"/>
      <path d="M14 38h10a6 6 0 0 0 0-12h-6a6 6 0 0 1 0-12h12M34 23V6"/>
      <path className={A} d="M34 6h9l-3 4 3 4h-9z"/>
    </>
  ),
  repIn: (
    <>
      <path d="M10 5h18l8 8v29H10z"/>
      <path d="M28 5v8h8M16 20h12M16 25h8"/>
      <circle className={A} cx="34" cy="35" r="8"/>
      <path d="M34 31v8M30.5 35.5 34 39l3.5-3.5"/>
    </>
  ),
  stmIn: (
    <>
      <path d="M10 5h18l8 8v29H10z"/>
      <path d="M28 5v8h8M15 19h5M15 24h5M15 29h5M23 19h6M23 24h6"/>
      <circle className={A} cx="34" cy="35" r="8"/>
      <path d="M34 31v8M30.5 35.5 34 39l3.5-3.5"/>
    </>
  ),
  fixQueue: (
    <>
      <path d="M8 5h18l8 8v13M8 5v37h16"/>
      <path d="M26 5v8h8"/>
      <circle className={A} cx="18" cy="21" r="6"/>
      <path d="m15.5 18.5 5 5m0-5-5 5M41 31a5 5 0 0 1-6.6 6.2L29 42.6 26.4 40l5.4-5.4A5 5 0 0 1 38 28l-2.8 2.8 1.9 1.9z"/>
    </>
  ),
  pipeline: (
    <>
      <circle cx="8" cy="24" r="4"/>
      <circle cx="24" cy="24" r="4"/>
      <circle className={A} cx="40" cy="24" r="5"/>
      <path d="M12 24h8M28 24h7M38 24l1.5 1.5 3-3M8 34v4h32v-4M8 14v-4h32v4"/>
    </>
  ),
  wheelchair: (
    <>
      <circle className={A} cx="20" cy="31" r="11"/>
      <circle cx="20" cy="31" r="3"/>
      <circle cx="37" cy="39" r="3"/>
      <path d="M9 10h5l4 13h15l4 13M16 16h14"/>
    </>
  ),
  precheck: (
    <>
      <path d="M8 5h22v37l-3.5-2.5L23 42l-3.5-2.5L16 42l-3.5-2.5L8 42z"/>
      <path d="M13 13h12M13 19h12M13 25h6"/>
      <circle className={A} cx="32" cy="31" r="7"/>
      <path d="m37 36 6 6"/>
    </>
  ),
  precheckSum: (
    <>
      <path d="M8 5h20v37l-3.3-2.5L21.3 42 18 39.5 14.7 42l-3.4-2.5L8 42z"/>
      <path d="M13 12h10M13 17h10M13 23h6"/>
      <path className={A} d="M31 42V30h5v12zM38 42V22h5v20z"/>
    </>
  ),
  ledger: (
    <>
      <path d="M6 8h16a4 4 0 0 1 4 4v30a3 3 0 0 0-3-3H6zM42 8H30a4 4 0 0 0-4 4v30a3 3 0 0 1 3-3h13zM10 15h11M10 21h11M10 27h11"/>
      <path className={A} d="M30 15h8v4h-8zM30 24h8v4h-8z"/>
    </>
  ),
  ucDebt: (
    <>
      <rect x="4" y="9" width="32" height="22" rx="3"/>
      <path d="M12 15h4v3.5h3.5v4H16V26h-4v-3.5H8.5v-4H12z"/>
      <circle className={A} cx="35" cy="33" r="9"/>
      <circle cx="35" cy="33" r="4"/>
    </>
  ),
  collect: (
    <>
      <path className={A} d="M24 43s13-11 13-22a13 13 0 0 0-26 0c0 11 13 22 13 22z"/>
      <path d="M18 27v-8l6-4 6 4v8zM22 27v-4h4v4"/>
    </>
  ),
  report: (
    <>
      <path d="M13 16V6h22v10"/>
      <rect x="5" y="16" width="38" height="16" rx="3"/>
      <path className={A} d="M13 27h22v15H13z"/>
      <path d="M18 32h12M18 37h8M36 22h2"/>
    </>
  ),
  bank: (
    <>
      <path className={A} d="M6 17 24 7l18 10z"/>
      <path d="M9 20.5h30M12 23v11M20 23v11M28 23v11M36 23v11M7 37.5h34M5 41.5h38"/>
    </>
  ),
  stmCase: (
    <>
      <path d="M6 9h22M6 16h22M6 23h13"/>
      <circle cx="12" cy="33" r="4"/>
      <path d="M4 42c1-3 4-4.5 8-4.5s7 1.5 8 4.5"/>
      <circle className={A} cx="35" cy="30" r="8"/>
      <circle cx="35" cy="30" r="3.5"/>
    </>
  ),
  scales: (
    <>
      <path d="M24 6v34M14 42h20M8 12h32M10 14 4 26M10 14l6 12M38 14l-6 12M38 14l6 12"/>
      <path className={A} d="M4 26h12a6 4 0 0 1-12 0z"/>
      <path d="M32 26h12a6 4 0 0 1-12 0z"/>
    </>
  ),
  stmTrend: (
    <>
      <path d="M6 8v32.5h36"/>
      <path d="m10 34 9-9 6 5 13-14M32 16h6v6"/>
      <circle className={A} cx="17" cy="14" r="6"/>
    </>
  ),
  settle: (
    <>
      <path d="M16 5h20l6 6v31H16"/>
      <path d="M36 5v6h6M21 16h15M21 21h15M26 27h10"/>
      <path d="M13 30l18 10M13 44l18-10"/>
      <circle className={A} cx="9" cy="31" r="4.5"/>
      <circle className={A} cx="9" cy="43" r="4.5"/>
    </>
  ),
  capitation: (
    <>
      <rect x="5" y="9" width="30" height="30" rx="3"/>
      <path d="M5 17h30M13 5v8M27 5v8M11 23h4M19 23h4M11 30h4M19 30h4"/>
      <rect className={A} x="25" y="27" width="7" height="7" rx="1"/>
      <path d="M41 18v24M37 38l4 4 4-4"/>
    </>
  ),
  passport: (
    <>
      <rect className={A} x="8" y="5" width="25" height="37" rx="3"/>
      <circle cx="20.5" cy="19" r="6"/>
      <path d="M14.5 19h12M20.5 13c-2.5 3.5-2.5 8.5 0 12 2.5-3.5 2.5-8.5 0-12M15 33h11"/>
      <circle className={T} cx="37" cy="36" r="7"/>
      <path d="m34 36 2 2 4-4"/>
    </>
  ),
  held: (
    <>
      <path d="M4 12h14l4 4h22v24H4z"/>
      <circle className={A} cx="24" cy="28" r="8"/>
      <path d="M21.5 25v6M26.5 25v6"/>
    </>
  ),
  dunning: (
    <>
      <rect x="4" y="12" width="31" height="24" rx="2.5"/>
      <path d="m4 14 15.5 12L35 14"/>
      <path className={A} d="M38 21a5 5 0 0 0-5 5v5l-2 3h14l-2-3v-5a5 5 0 0 0-5-5z"/>
      <path d="M36.5 37a1.8 1.8 0 0 0 3 0"/>
    </>
  ),
  manual: (
    <>
      <path className={A} d="M24 12c-5-3-11-4-18-3v28c7-1 13 0 18 3z"/>
      <path d="M24 12c5-3 11-4 18-3v28c-7-1-13 0-18 3zM24 12v28M29 18h8M29 24h8"/>
    </>
  ),
  users: (
    <>
      <circle cx="18" cy="16" r="6"/>
      <path d="M6 38c0-7 5-12 12-12s12 5 12 12M33 27c5 0 9 4 9 10"/>
      <circle className={A} cx="34" cy="18" r="5"/>
    </>
  ),
  accounts: (
    <>
      <rect className={A} x="18" y="5" width="12" height="9" rx="2"/>
      <path d="M24 14v6M10 20h28M10 20v6M24 20v6M38 20v6"/>
      <rect x="4" y="26" width="12" height="9" rx="2"/>
      <rect x="18" y="26" width="12" height="9" rx="2"/>
      <rect x="32" y="26" width="12" height="9" rx="2"/>
    </>
  ),
  funds: (
    <>
      <circle cx="20" cy="26" r="14"/>
      <path d="M20 12v14h14"/>
      <path className={A} d="M25 7v14h14A14 14 0 0 0 25 7z"/>
    </>
  ),
  periods: (
    <>
      <rect x="5" y="9" width="30" height="28" rx="3"/>
      <path d="M5 17h30M13 5v8M27 5v8M11 23h4M19 23h4M11 30h4"/>
      <rect className={A} x="28" y="30" width="15" height="12" rx="2"/>
      <path d="M31.5 30v-3a4 4 0 0 1 8 0v3"/>
    </>
  ),
  cup: (
    <>
      <circle className={A} cx="24" cy="24" r="6"/>
      <circle cx="9" cy="10" r="4"/>
      <circle cx="39" cy="10" r="4"/>
      <circle cx="9" cy="38" r="4"/>
      <circle cx="39" cy="38" r="4"/>
      <path d="m12 13 7.5 7M36 13l-7.5 7M12 35l7.5-7M36 35l-7.5-7"/>
    </>
  ),
  accessLog: (
    <>
      <path d="M6 8h24M6 15h24M6 22h14"/>
      <path className={A} d="M14 34c4-6 8-8 13-8s9 2 13 8c-4 6-8 8-13 8s-9-2-13-8z"/>
      <circle className={T} cx="27" cy="34" r="4"/>
    </>
  ),
  ai: (
    <>
      <path d="M8 9h26a4 4 0 0 1 4 4v14a4 4 0 0 1-4 4H20l-9 8v-8H8a4 4 0 0 1-4-4V13a4 4 0 0 1 4-4z"/>
      <path d="m12 16 5 4-5 4M21 25h8"/>
      <circle className={A} cx="38" cy="35" r="6"/>
    </>
  ),
  telegram: (
    <>
      <rect x="4" y="8" width="28" height="26" rx="3"/>
      <path d="M10 27v-5M17 27V16M24 27v-8"/>
      <path className={A} d="m21 33 23-11-7 21-6-7z"/>
      <path d="m31 36 13-14"/>
    </>
  ),
  backup: (
    <>
      <ellipse cx="18" cy="10" rx="12" ry="4.5"/>
      <path d="M6 10v24c0 2.5 5.4 4.5 12 4.5M30 10v10M6 22c0 2.5 5.4 4.5 12 4.5"/>
      <path className={A} d="M35 22l8 3v6c0 5-3.5 8.5-8 10.5-4.5-2-8-5.5-8-10.5v-6z"/>
      <path d="m31.5 31.5 2.5 2.5 4.5-4.5"/>
    </>
  ),
} satisfies Record<string, ReactNode>;

export type ArtName = keyof typeof ARTS;

/** ภาพของเมนู ; ผู้เรียกกำหนดขนาด (เช่น size-8) และตั้ง --cat */
export function MenuArt({ art, className }: { art: ArtName; className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ARTS[art]}
    </svg>
  );
}
