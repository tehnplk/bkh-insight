"use client";

import { useState, type ReactNode } from "react";
import { Code } from "lucide-react";
import { CopyButton } from "@/components/copy-button/copy-button";
import { DetailModal } from "@/components/detail-modal/detail-modal";

/** เนื้อใน modal ดู SQL: หมายเหตุ + ปุ่มคัดลอก + SQL */
export function SqlBody({ sql, note }: { sql: string; note: ReactNode }) {
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
        <p className="max-w-[75ch] text-muted">{note}</p>
        <CopyButton value={sql} label="SQL" />
      </div>
      <pre className="mt-3 overflow-auto rounded-md bg-surface-sunken p-3 font-mono text-sm leading-relaxed">
        <code>{sql}</code>
      </pre>
    </>
  );
}

/** ปุ่มเปิด modal แสดง SQL ที่หน้านี้อ่านจาก HOSxP */
export function SqlButton({ label = "ดู SQL", sql, note }: { label?: string; sql: string; note: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-sm outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen(true)}
      >
        <Code aria-hidden="true" className="size-4" />
        {label}
      </button>
      <DetailModal open={open} onClose={() => setOpen(false)} title="SQL ที่อ่านจาก HOSxP" size="wide">
        <SqlBody sql={sql} note={note} />
      </DetailModal>
    </>
  );
}
