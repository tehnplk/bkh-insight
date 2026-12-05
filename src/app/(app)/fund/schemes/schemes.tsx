"use client";

import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { formatBaht, formatCompactBaht, formatCount } from "@/lib/number-format";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { FY_BACK, fiscalYearOf, parseFiscalYear } from "@/app/api/fund/uc-dashboard/dashboard";
import { cardLinks, claimErrorsHref, hasData, passRate, schemeColor, total, type SchemeCard, type SchemesResponse, type Split } from "@/app/api/fund/schemes/schemes";
import { Notice, Skeleton, btn, focusRing, formatPct, useJson, useUrlParams } from "../_components/ui";
import { periodLabel } from "../stm-import/labels";
import { SchemeArt } from "./scheme-art";

const PARAMS = ["fy"] as const;
const SELECT_CLASS = `h-9 rounded-md border border-line bg-surface pr-8 pl-3 ${focusRing}`;
const linkBtn = `inline-flex h-7 items-center rounded-md border border-line px-2 text-sm hover:bg-hover ${focusRing}`;

// สี chart บางช่องต่ำกว่า 3:1 บนพื้นขาว ตัวอักษรจึงผสมกับ --foreground (สว่างมืดตามธีม) ให้ผ่าน 4.5:1 ทั้งสองธีม
const INK = "text-[color-mix(in_oklab,var(--scheme)_55%,var(--foreground))]";
type Tone = "scheme" | "warning" | "danger";
const TONE: Record<Tone, string> = {
  scheme: `bg-[color-mix(in_oklab,var(--scheme)_10%,var(--surface))] ${INK}`,
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
};

const Dash = () => <span className="font-normal text-muted">–</span>;
/** KPI ย่อ ค่าเต็มตอน hover */
const Baht = ({ value }: { value: number }) => <span title={`${formatBaht(value)} บาท`}>{formatCompactBaht(value)}</span>;
const SplitLines = ({ s }: { s: Split }) => (
  <>
    <span className="block">OP <Baht value={s.op} /></span>
    <span className="block">IP <Baht value={s.ip} /></span>
  </>
);

export function Schemes({ title }: { title: ReactNode }) {
  usePersistedFilter("fund/schemes", PARAMS);
  const p = useUrlParams(PARAMS);
  const currentFy = fiscalYearOf(todayIso());
  const fy = parseFiscalYear(p.fy, currentFy) ?? currentFy;
  const fyOptions = Array.from({ length: FY_BACK + 1 }, (_, i) => currentFy - i);
  const { loading, data, error, retry } = useJson<SchemesResponse>(`/api/fund/schemes?fy=${fy}`);

  let body: ReactNode;
  if (error) {
    body = <Notice title="โหลดข้อมูลไม่สำเร็จ" detail={error} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />;
  } else if (!data) {
    body = <Skeleton rows={8} />;
  } else if (!data.cards.some(hasData)) {
    body = <Notice title={`ยังไม่มีข้อมูลเคลมหรือลูกหนี้ในปีงบ ${fy}`} />;
  } else {
    body = (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 min-[1700px]:grid-cols-4">
        {data.cards.map((c) => (
          <Card key={c.key} c={c} fy={data.fy} />
        ))}
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {title}
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">ปีงบ</span>
          <select value={fy} onChange={(e) => p.set({ fy: +e.target.value === currentFy ? null : e.target.value })} className={SELECT_CLASS}>
            {fyOptions.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="mt-6" aria-busy={loading}>
        {body}
      </div>
    </>
  );
}

function Badge({ c }: { c: SchemeCard }) {
  const base = "rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap";
  if (!c.has.rep) return <span className={`${base} bg-surface-sunken text-muted`}>ลูกหนี้อย่างเดียว</span>;
  const rate = passRate(c);
  if (rate === null) return <span className={`${base} border border-warning-line bg-warning-soft text-warning`}>รอนำเข้าข้อมูล</span>;
  return <span className={`${base} bg-surface-sunken tabular-nums`} title="รายที่ REP ล่าสุดไม่ติด C/Deny ÷ รายที่มี REP">ผ่าน {formatPct(rate * 100)}</span>;
}

/** tone = ตัวเลขที่ต้องเห็นก่อน: scheme = ลูกหนี้คงเหลือ, warning = รอออกใบเสร็จ, danger = ติด C/Deny ; ทุกช่องมี padding เท่ากันให้ตรงแนว */
function Metric({ label, children, sub, tone }: { label: string; children: ReactNode; sub?: ReactNode; tone?: Tone }) {
  return (
    <div className={`min-w-0 rounded-md px-2 py-1.5 ${tone ? TONE[tone] : ""}`}>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-base font-semibold tabular-nums">{children}</dd>
      {sub && <dd className="text-xs text-muted tabular-nums">{sub}</dd>}
    </div>
  );
}

function Card({ c, fy }: { c: SchemeCard; fy: number }) {
  const { rep, stm, smt, debt } = c;
  const docs = c.has.rep
    ? `REP ${formatCount(rep?.n ?? 0)} ราย · ${c.has.stm ? `STM ${formatCount(stm?.files ?? 0)} ฉบับ` : "ไม่มี STM"}`
    : "ไม่มี REP/STM ในระบบ";
  const fresh = [c.repThrough && `REP ถึง ${formatThaiDate(c.repThrough)}`, stm?.last && `STM ${periodLabel(stm.last)}`].filter(Boolean).join(" · ");
  const links = cardLinks(c, fy);

  return (
    <article
      className="flex flex-col gap-4 rounded-lg border border-[color-mix(in_oklab,var(--scheme)_35%,var(--line))] bg-surface p-4"
      style={{ "--scheme": schemeColor(c.key) } as CSSProperties}
    >
      <header className="flex items-start gap-3">
        <SchemeArt art={c.art} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
            <h2 className="text-title">{c.label}</h2>
            <Badge c={c} />
          </div>
          <p className="mt-0.5 text-sm text-muted tabular-nums">{docs}</p>
        </div>
      </header>

      <dl className="-mx-2 grid grid-cols-2 gap-x-2 gap-y-1">
        {c.has.rep && (
          <Metric label="ชดเชยตาม REP" sub={c.split && rep ? <SplitLines s={rep.comp} /> : undefined}>
            {rep ? <Baht value={total(rep.comp)} /> : <Dash />}
          </Metric>
        )}
        {c.has.stm ? (
          <Metric label="โอนสุทธิ STM" sub={c.split && stm ? <SplitLines s={stm.net} /> : undefined}>
            {stm ? <Baht value={total(stm.net)} /> : <Dash />}
          </Metric>
        ) : (
          c.has.smt && <Metric label="เงินโอน SMT">{smt ? <Baht value={smt.amount} /> : <Dash />}</Metric>
        )}
        {c.has.debt && (
          <Metric label="ลูกหนี้คงเหลือ" sub={debt ? `ค้าง ${formatCount(debt.openN)} ราย` : undefined} tone={debt ? "scheme" : undefined}>
            {debt ? <Baht value={debt.balance} /> : <Dash />}
          </Metric>
        )}
        {c.has.smt && (
          <Metric label="รอออกใบเสร็จ" sub={smt?.pendingN ? `${formatCount(smt.pendingN)} รายการ` : undefined} tone={smt?.pendingN ? "warning" : undefined}>
            {smt?.pendingN ? <Baht value={smt.pending} /> : <Dash />}
          </Metric>
        )}
        {c.has.rep && (
          <Metric label="ติด C/Deny" tone={rep && rep.failed > 0 ? "danger" : undefined}>
            {!rep ? (
              <Dash />
            ) : rep.failed > 0 ? (
              <Link href={claimErrorsHref(fy)} className={`text-danger underline-offset-2 hover:underline ${focusRing}`} title={`ยอดเรียกเก็บ ${formatBaht(rep.failedClaim)} บาท`}>
                {formatCount(rep.failed)} ราย
              </Link>
            ) : (
              <span className="text-success">0 ราย</span>
            )}
          </Metric>
        )}
      </dl>

      {c.note && <p className="text-xs text-muted">{c.note}</p>}

      <footer className="mt-auto flex flex-col gap-2 border-t border-line pt-3">
        {fresh && <p className="text-xs text-muted">{fresh}</p>}
        {links.length > 0 && (
          <nav aria-label={`หน้าที่เกี่ยวกับ${c.label}`} className="flex flex-wrap gap-1.5">
            {links.map((l) => (
              <Link key={l.href} href={l.href} className={linkBtn}>{l.label}</Link>
            ))}
          </nav>
        )}
      </footer>
    </article>
  );
}
