"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import type { CommandResult } from "@/app/api/ai/command/route";
import { Icon } from "./icons";
import { searchMenu } from "./nav-items";

const MAX_COMMAND = 300; // ตรงกับ api/ai/command/command.ts (ไม่ import เพราะพารายการหน้าทั้งชุดเข้า bundle)
const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring";
const itemClass = `flex w-full flex-col rounded-md px-3 py-2 text-left hover:bg-hover ${focusRing}`;

// ปุ่ม "สั่งงาน" ใน topbar + dialog (Ctrl/⌘+/) ; ใช้ตำแหน่งปุ่มบนแป้น (code) เพราะแป้นไทยไม่ได้ให้ตัว "/"
export function CommandBox({ mod }: { mod: string }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Slash" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+/ Meta+/"
        className={`flex h-8 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-sm font-medium hover:bg-hover ${focusRing}`}
      >
        <Icon name="command" className="size-4 shrink-0 text-muted" />
        <span className="max-md:sr-only">สั่งงาน</span>
        <kbd className="shrink-0 rounded border border-line bg-background px-1.5 font-sans text-xs text-muted max-md:hidden">{mod} /</kbd>
      </button>
      <DetailModal open={open} onClose={() => setOpen(false)} title="สั่งงาน">
        <CommandForm onDone={() => setOpen(false)} />
      </DetailModal>
    </>
  );
}

function CommandForm({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [choices, setChoices] = useState<{ href: string; label: string }[]>([]);

  // DetailModal วาง focus ที่ปุ่มปิดก่อน ; รอให้ showModal ทำงานแล้วย้ายมาที่ช่องพิมพ์ และยกเลิกคำขอที่ค้างเมื่อปิด
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      request.current?.abort();
    };
  }, []);

  function change(value: string) {
    request.current?.abort();
    setText(value);
    setBusy(false);
    setMessage("");
    setChoices([]);
  }

  async function submit() {
    if (!text.trim() || busy) return;
    const ctrl = new AbortController();
    request.current = ctrl;
    setBusy(true);
    setMessage("");
    setChoices([]);
    let body: Partial<{ href: string; choices: { href: string; label: string }[]; message: string; error: string }> | null = null;
    try {
      const res = await fetch("/api/ai/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
        signal: ctrl.signal,
      });
      body = (await res.json()) as CommandResult | { error: string };
    } catch {
      // ออฟไลน์หรือคำตอบไม่ใช่ JSON: ใช้ข้อความด้านล่าง
    }
    if (ctrl.signal.aborted) return;
    setBusy(false);
    if (body?.href) {
      router.push(body.href);
      onDone();
    } else if (body?.choices) setChoices(body.choices);
    else setMessage(body?.error ?? body?.message ?? "ติดต่อระบบไม่ได้");
  }

  const menu = searchMenu(text);
  const items: { href: string; label: string; desc?: string }[] = choices.length ? choices : menu;
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex items-center gap-2"
      >
        <input
          ref={inputRef}
          type="text"
          enterKeyHint="go"
          autoComplete="off"
          maxLength={MAX_COMMAND}
          value={text}
          onChange={(e) => change(e.target.value)}
          aria-label="คำสั่ง"
          aria-controls={listId}
          className={`h-9 min-w-0 flex-1 rounded-md border border-line bg-surface px-3 text-base ${focusRing}`}
        />
        <button
          type="submit"
          disabled={busy || !text.trim()}
          className={`inline-flex h-9 shrink-0 items-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:opacity-60 ${focusRing}`}
        >
          {busy ? "กำลังหาหน้า…" : "เปิดหน้า"}
        </button>
      </form>

      <p role="status" className={message ? "mt-3 text-sm text-warning" : "sr-only"}>
        {busy ? "กำลังหาหน้า" : choices.length ? `พบ ${choices.length} หน้า เลือกหน้าที่ต้องการ` : message}
      </p>

      <div id={listId}>
        {items.length > 0 && (
          <section className="mt-4">
            <h3 className="px-3 pb-1 text-xs font-semibold text-muted">{choices.length ? "เลือกหน้าที่ต้องการ" : "เมนูที่ใกล้เคียง"}</h3>
            <ul>
              {items.map((x) => (
                <li key={x.href}>
                  <Link href={x.href} onClick={onDone} className={itemClass}>
                    <span className="text-sm font-medium">{x.label}</span>
                    {x.desc && <span className="text-xs text-muted">{x.desc}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}
