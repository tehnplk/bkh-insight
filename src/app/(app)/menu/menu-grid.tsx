"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "@/components/app-shell/icons";
import { adminSection, filterNav, navItems, TRACK_COLOR, type NavSection, type NavSubLink, type Track } from "@/components/app-shell/nav-items";
import { useRecent } from "@/components/app-shell/recent";
import { MenuArt } from "@/components/menu-art/menu-art";

const SECTIONS = navItems.filter((i): i is NavSection => "children" in i);
const LEGEND: [Track, string][] = [
  ["overview", "ภาพรวม"],
  ["data", "ข้อมูลและบริการ"],
  ["claim", "งานเคลม"],
  ["money", "ลูกหนี้และรับเงิน"],
];

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring";
const cat = (track: Track) => ({ "--cat": TRACK_COLOR[track] }) as CSSProperties;
// พื้นอ่อนและเส้นของภาพ ผสมสีของหมวดกับ token (ไม่มีสีตายตัว)
const SOFT = "bg-[color-mix(in_oklab,var(--cat)_14%,var(--surface))] text-[color-mix(in_oklab,var(--cat)_58%,var(--foreground))]";

const isEditable = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.closest("input, textarea, select") !== null);

export function MenuGrid({ title, admin, teamAccess }: { title: ReactNode; admin: boolean; teamAccess: boolean }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const all = admin ? [...SECTIONS, adminSection] : SECTIONS;
  const sections = filterNav(all, query);
  const recent = useRecent();
  const byHref = new Map(filterNav(all, "").flatMap((s) => s.children.map((l) => [l.href, { s, l }] as const)));
  const recentLinks = recent.flatMap((h) => byHref.get(h) ?? []).slice(0, 6);

  // "/" ค้นหา (เหมือน Ctrl/⌘+K ของ sidebar) ; พิมพ์อยู่ในช่องอื่นหรือมี dialog เปิดอยู่ไม่ดัก
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target) || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {title}
        <label className="flex h-8 w-full items-center gap-2 rounded-md border border-line bg-surface pr-1.5 pl-3 text-sm shadow-xs focus-within:ring-2 focus-within:ring-ring sm:w-80">
          <Icon name="search" className="size-4 shrink-0 text-muted" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            autoComplete="off"
            aria-label="ค้นหาเมนู"
            aria-keyshortcuts="/"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
              const first = sections[0]?.children[0];
              if (e.key === "Enter" && query.trim() && first) router.push(first.href);
            }}
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          <kbd className="shrink-0 rounded border border-line bg-background px-1.5 font-sans text-xs text-muted">/</kbd>
        </label>
      </div>

      <div aria-hidden="true" className="mt-3 flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-muted">
        {LEGEND.map(([track, label]) => (
          <span key={track} style={cat(track)} className="inline-flex items-center gap-1.5">
            <i className="size-2 rounded-xs bg-[var(--cat)]" />
            {label}
          </span>
        ))}
      </div>

      {recentLinks.length > 0 && (
        <nav aria-label="ใช้ล่าสุด" className="mt-4 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-semibold text-muted">ใช้ล่าสุด</span>
          {recentLinks.map(({ s, l }) => (
            <Link
              key={l.href}
              href={l.href}
              style={cat(s.track)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface pr-2.5 pl-1 text-sm font-medium transition-colors hover:bg-hover ${focusRing}`}
            >
              <span className={`grid size-5 place-items-center rounded-full ${SOFT}`}>
                <MenuArt art={l.art} className="size-[15px]" />
              </span>
              {l.label}
            </Link>
          ))}
        </nav>
      )}

      {sections.length === 0 ? (
        <p className="py-7 text-sm text-muted">ไม่พบเมนูที่ตรงกับ “{query.trim()}”</p>
      ) : (
        sections.map((s) => <MenuSection key={s.label} section={s} teamAccess={teamAccess} />)
      )}
    </div>
  );
}

function MenuSection({ section, teamAccess }: { section: NavSection; teamAccess: boolean }) {
  const id = useId();
  return (
    <section aria-labelledby={id} style={cat(section.track)} className="mt-7">
      <div className="mb-2.5 flex items-center gap-2">
        <span className="inline-grid h-[18px] min-w-[18px] place-items-center rounded-[5px] bg-[color-mix(in_oklab,var(--cat)_16%,var(--surface))] px-1 text-xs font-semibold text-[color-mix(in_oklab,var(--cat)_62%,var(--foreground))] tabular-nums">
          {section.step ?? <Icon name={section.icon} className="size-3" />}
        </span>
        <h2 id={id} className="text-title text-balance">
          {section.label}
        </h2>
        <span className="text-xs text-subtle tabular-nums">{section.children.length}</span>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-2">
        {section.children.map((l) => (
          <li key={l.href} className="flex">
            <MenuCard link={l} locked={!!l.teams && !teamAccess} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function MenuCard({ link, locked }: { link: NavSubLink; locked: boolean }) {
  return (
    <Link
      href={link.href}
      className={`flex min-w-0 flex-1 items-start gap-3 rounded-lg border border-line bg-surface p-3 transition-[border-color,background-color,box-shadow] duration-150 ease-out hover:border-[color-mix(in_oklab,var(--cat)_45%,var(--line))] hover:bg-[color-mix(in_oklab,var(--cat)_4%,var(--surface))] hover:shadow-[0_2px_8px_-4px_color-mix(in_oklab,var(--foreground)_25%,transparent)] motion-reduce:transition-none ${focusRing}`}
    >
      <span className={`grid size-11 shrink-0 place-items-center rounded-md ${SOFT} ${locked ? "saturate-[.35]" : ""}`}>
        <MenuArt art={link.art} className="size-8" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-semibold text-balance">{link.label}</span>
        <span className="mt-px line-clamp-2 text-sm text-muted">{link.desc}</span>
        <span className="mt-1.5 flex flex-wrap gap-1">
          {link.tags.map((t) => (
            <span key={t} className="rounded border border-line bg-surface-sunken px-1.5 text-xs font-medium whitespace-nowrap text-muted">
              {t}
            </span>
          ))}
          {locked && (
            <span className="rounded border border-warning-line bg-warning-soft px-1.5 text-xs font-medium whitespace-nowrap text-warning">
              เฉพาะการเงิน/ประกัน
            </span>
          )}
        </span>
      </span>
    </Link>
  );
}
