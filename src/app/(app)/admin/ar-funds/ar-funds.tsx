"use client";

import { useCallback, useId, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { ReceiptText } from "lucide-react";
import { copyable } from "@/components/copy-button/copy-button";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { MultiSelect } from "@/components/multi-select/multi-select";
import { PatientName } from "@/components/patient-name/patient-name";
import { formatBaht, formatCount } from "@/lib/number-format";
import { THAI_MONTHS_SHORT, formatThaiDate, todayIso } from "@/lib/thai-date";
import { Money, Notice, Skeleton, btn, focusRing, num, useJson } from "@/app/(app)/fund/_components/ui";
import { DataFreshness } from "@/app/(app)/fund/_components/freshness";
import { DebtorItems, Fact, Facts, Section as CaseSection } from "@/app/(app)/fund/uc-debtor/uc-debtor-detail";
import type { ArFundsData } from "@/app/api/admin/ar-funds/route";
import type { FundCheckData } from "@/app/api/admin/ar-funds/check/route";
import type { CasesPage } from "@/app/api/admin/ar-funds/cases/route";
import type { CaseDetailData } from "@/app/api/admin/ar-funds/cases/detail/route";
import type { FundItemsData } from "@/app/api/admin/ar-funds/items/route";
import type { SuggestData } from "@/app/api/admin/ar-funds/suggest/route";
import {
  CASE_STATUS_LABEL, ruleReady,
  type CaseRow, type CaseStatus, type FundRule, type IcdScope, type ItemStat, type MatchMode, type RuleCheck,
} from "@/app/api/admin/ar-funds/rules";

const FIELD = `h-9 min-w-0 rounded-md border border-line bg-surface px-3 ${focusRing}`;
const SELECT_CLASS = `${FIELD} pr-8`;
const TH = "px-3 py-2.5 font-medium";
const TD = "px-3 py-1.5 align-top";
const primary = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:cursor-wait disabled:opacity-60 ${focusRing}`;
const monthLabel = (m: string) => `${THAI_MONTHS_SHORT[+m.slice(5, 7) - 1]} ${+m.slice(0, 4) + 543}`;
const muted = (t: string) => <span className="text-muted">{t}</span>;

/** เดือนตั้งแต่ ต.ค. 2567 (REP เดือนแรกที่นำเข้า) ถึงเดือนปัจจุบัน ใหม่ไปเก่า */
function months(): string[] {
  const out: string[] = [];
  const now = todayIso().slice(0, 7);
  for (let y = 2024, m = 10; `${y}-${String(m).padStart(2, "0")}` <= now; m === 12 ? (y++, (m = 1)) : m++) out.push(`${y}-${String(m).padStart(2, "0")}`);
  return out.reverse();
}

async function send(url: string, init: RequestInit): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...init }).catch(() => null);
  const body = await res?.json().catch(() => null);
  return res?.ok ? { ok: true } : { ok: false, error: body?.error ?? `ไม่สำเร็จ${res ? ` (HTTP ${res.status})` : ""}` };
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        <h2 className="text-title">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** top = แถวหัวกลุ่มเหนือแถวหัวคอลัมน์ (ถ้ามี) */
function Table({ head, top, children }: { head: ReactNode; top?: ReactNode; children: ReactNode }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-sm">
        <thead className="bg-surface text-left text-grid-head text-muted">
          {top && <tr>{top}</tr>}
          <tr>{head}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** แท็บแบบ ARIA (ลูกศรซ้าย/ขวาสลับแท็บ แบบเดียวกับ AdmitBadge) ; มีแท็บเดียว = แสดงเนื้อหาอย่างเดียว */
function Tabs<T extends string>({ label, tabs, tab, setTab, children }: { label: string; tabs: { id: T; label: ReactNode }[]; tab: T; setTab: (t: T) => void; children: ReactNode }) {
  const id = useId();
  if (tabs.length < 2) return <>{children}</>;
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const step = e.key === "ArrowRight" ? 1 : tabs.length - 1;
    const next = tabs[(tabs.findIndex((t) => t.id === tab) + step) % tabs.length].id;
    setTab(next);
    document.getElementById(`${id}-${next}`)?.focus();
  };
  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label={label} onKeyDown={onKey} className="inline-flex flex-wrap self-start rounded-md border border-line p-0.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            id={`${id}-${t.id}`}
            type="button"
            role="tab"
            aria-selected={t.id === tab}
            aria-controls={`${id}-panel`}
            tabIndex={t.id === tab ? 0 : -1}
            onClick={() => setTab(t.id)}
            className={`h-8 rounded px-3 text-sm font-medium tabular-nums ${focusRing} ${t.id === tab ? "bg-accent-soft text-accent-text" : "text-muted hover:bg-hover"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`}>
        {children}
      </div>
    </div>
  );
}

/* ---------- กติกา ---------- */

type Draft = {
  code: string; name: string; match_mode: MatchMode; hipdata_codes: string[]; pttypes: string[]; incomes: string[]; icodes: string; icd10: string;
  icd_scope: IcdScope; required_icodes: string; rep_keys: string[]; account_op: string; account_ip: string;
};
const EMPTY: Draft = {
  code: "", name: "", match_mode: "items", hipdata_codes: ["UCS"], pttypes: [], incomes: [], icodes: "", icd10: "", icd_scope: "any", required_icodes: "",
  rep_keys: [], account_op: "", account_ip: "",
};
const toDraft = (r: FundRule): Draft => ({
  code: r.code, name: r.name, match_mode: r.match_mode, hipdata_codes: r.hipdata_codes, pttypes: r.pttypes, incomes: r.incomes, icodes: r.icodes.join(" "),
  icd10: r.icd10.join(" "), icd_scope: r.icd_scope, required_icodes: r.required_icodes.join(" "), rep_keys: r.rep_keys, account_op: r.account_op ?? "", account_ip: r.account_ip ?? "",
});
const MODE_TEXT: Record<MatchMode, string> = { items: "ตามรายการค่าบริการ/ยา", rights: "ทุก visit ของสิทธิที่เลือก", icd: "ทุก visit ที่มีรหัสโรคที่กำหนด" };
const ICD_HELP = "รหัสขึ้นต้น (E11) หรือช่วง (C00-C96) คั่นด้วยช่องว่าง";
const CODE_HELP = "icode 7 หลัก คั่นด้วยช่องว่างหรือจุลภาค";
/** ตัวเลือกสิทธิแบ่งกลุ่มตามกองทุน (เฉพาะกองทุนที่เลือก) */
const pttypeGroups = (data: ArFundsData, funds: string[]) =>
  funds.map((f) => ({ value: f, label: data.funds.find((x) => x.code === f)?.name ?? f, options: data.pttypes.filter((p) => p.fund === f).map((p) => ({ value: p.code, label: p.name, hint: p.code })) }));
const countCodes = (s: string) => s.split(/[\s,]+/).filter(Boolean).length;
/** รหัสไม่กี่ตัวแสดงตรง เกินนั้นแสดงจำนวน (รายการเต็มอยู่ใน modal) */
const fewCodes = (list: string[]) => (list.length <= 4 ? list.join(" ") : `${formatCount(list.length)} รหัส`);

/** เงื่อนไขของกติกาแบบสั้น สำหรับแถวในตาราง */
function conditionText(r: FundRule): string[] {
  const active = r.activities.filter((a) => a.active).length;
  return [
    r.match_mode === "rights" && "ทุก visit ของสิทธิ",
    r.incomes.length > 0 && `หมวด ${r.incomes.join(", ")}`,
    r.icodes.length > 0 && `${formatCount(r.icodes.length)} รายการ`,
    r.adp_types.length > 0 && `ADP type ${r.adp_types.join(", ")}`,
    r.exclude_icodes.length > 0 && `ไม่นับ ${formatCount(r.exclude_icodes.length)} รายการ`,
    r.icd10.length > 0 && `ICD-10 ${fewCodes(r.icd10)}${r.icd_scope === "pdx" ? " (โรคหลัก)" : ""}`,
    r.required_icodes.length > 0 && `จำเป็น ${formatCount(r.required_icodes.length)} รายการ`,
    r.activities.length > 0 && `กิจกรรม ${formatCount(active)}/${formatCount(r.activities.length)}`,
  ].filter((x): x is string => !!x);
}

function Field({ label, hint, children }: { label: ReactNode; hint?: string; children: (hintId?: string) => ReactNode }) {
  const id = useId();
  // hint อยู่นอก label จึงไม่ถูกอ่านซ้ำเป็นชื่อช่อง (ผูกด้วย aria-describedby)
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-muted">{label}</span>
        {children(hint ? id : undefined)}
      </label>
      {hint && <span id={id} className="text-xs text-muted">{hint}</span>}
    </div>
  );
}

function RuleForm({ data, rule, draft, setDraft, onSaved, onDeleted }: {
  data: ArFundsData; rule?: FundRule; draft: Draft; setDraft: (d: Draft) => void; onSaved: (code: string) => void; onDeleted: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const set = (p: Partial<Draft>) => setDraft({ ...draft, ...p });
  const code = draft.code.trim().toUpperCase();
  const existing = data.rules.some((r) => r.code === code);
  const group = (label: string, options: { code: string; name: string }[]) => [{ value: label, label, options: options.map((o) => ({ value: o.code, label: o.name, hint: o.code })) }];
  const activeActs = rule?.activities.filter((a) => a.active).length ?? 0;

  function save() {
    setResult(undefined);
    startTransition(async () => {
      const r = await send("/api/admin/ar-funds", { method: "POST", body: JSON.stringify(draft) });
      if (!r.ok) return setResult({ ok: false, text: r.error });
      setResult({ ok: true, text: `บันทึก ${code} แล้ว` });
      onSaved(code);
    });
  }
  function remove() {
    if (!rule || !confirm(`ลบกติกา ${rule.code}?`)) return;
    setResult(undefined);
    startTransition(async () => {
      const r = await send(`/api/admin/ar-funds?${new URLSearchParams({ code: rule.code })}`, { method: "DELETE" });
      if (!r.ok) return setResult({ ok: false, text: r.error });
      onDeleted();
    });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="flex flex-col gap-5 text-sm"
    >
      <div className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
        <Field label="รหัส">
          {() => <input required value={draft.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} maxLength={16} pattern="[A-Za-z][A-Za-z0-9_]*" className={`${FIELD} uppercase`} />}
        </Field>
        <Field label="ชื่อกองทุนย่อย">
          {() => <input required value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={200} className={FIELD} />}
        </Field>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <MultiSelect label="กองทุนหลัก" groups={group("กองทุน", data.funds)} value={draft.hipdata_codes} onChange={(v) => set({ hipdata_codes: v, pttypes: draft.pttypes.filter((p) => v.includes(data.pttypes.find((x) => x.code === p)?.fund ?? "")) })} allLabel="เลือก" />
        <MultiSelect label="เฉพาะสิทธิ" groups={pttypeGroups(data, draft.hipdata_codes)} value={draft.pttypes} onChange={(v) => set({ pttypes: v })} allLabel="ทุกสิทธิในกองทุน" />
      </div>

      <fieldset className="flex flex-col gap-3 border-t border-line pt-4">
        <legend className="float-left mb-1 w-full font-medium">เงื่อนไขคัด visit</legend>
        <Field label="วิธีคัด" hint={draft.match_mode === "items" ? "นับเมื่อ visit มีรายการลูกหนี้สิทธิ (paidst 02) ตรงเงื่อนไขใดเงื่อนไขหนึ่ง" : "ยอดตั้งเบิก = รายการลูกหนี้สิทธิทั้ง visit"}>
          {(h) => (
            <select aria-describedby={h} value={draft.match_mode} onChange={(e) => set({ match_mode: e.target.value as MatchMode })} className={`${SELECT_CLASS} self-start`}>
              {(Object.keys(MODE_TEXT) as MatchMode[]).map((m) => <option key={m} value={m}>{MODE_TEXT[m]}</option>)}
            </select>
          )}
        </Field>
        {draft.match_mode === "items" && (
          <>
            {activeActs > 0 && <p className="text-xs text-warning">มีกิจกรรมย่อยที่เปิดใช้ {formatCount(activeActs)} รายการ ใช้แทนเงื่อนไขรายการด้านล่าง</p>}
            <MultiSelect label="หมวดรายรับ" groups={group("หมวดรายรับ", data.incomes)} value={draft.incomes} onChange={(v) => set({ incomes: v })} allLabel="ไม่ใช้" />
            <div className="grid gap-3 md:grid-cols-2">
              <Field label={<>รหัสรายการ <span className="tabular-nums">· {formatCount(countCodes(draft.icodes))} รหัส</span></>} hint={CODE_HELP}>
                {(h) => <textarea aria-describedby={h} value={draft.icodes} onChange={(e) => set({ icodes: e.target.value })} rows={3} className={`${FIELD} h-auto py-2 font-mono tabular-nums`} />}
              </Field>
              <Field label={<>รายการจำเป็น <span className="tabular-nums">· {formatCount(countCodes(draft.required_icodes))} รหัส</span></>} hint="แจ้งเมื่อ visit ที่เข้าเกณฑ์ขาดรายการนี้">
                {(h) => <textarea aria-describedby={h} value={draft.required_icodes} onChange={(e) => set({ required_icodes: e.target.value })} rows={3} className={`${FIELD} h-auto py-2 font-mono tabular-nums`} />}
              </Field>
            </div>
          </>
        )}
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-64 flex-1">
            <Field label={draft.match_mode === "icd" ? "รหัสโรค ICD-10" : "และมีรหัสโรค ICD-10 (ว่าง = ไม่กรอง)"} hint={ICD_HELP}>
              {(h) => <input aria-describedby={h} required={draft.match_mode === "icd"} value={draft.icd10} onChange={(e) => set({ icd10: e.target.value.toUpperCase() })} className={`${FIELD} uppercase`} />}
            </Field>
          </div>
          <Field label="เทียบรหัสโรค">
            {() => (
              <select value={draft.icd_scope} onChange={(e) => set({ icd_scope: e.target.value as IcdScope })} className={SELECT_CLASS}>
                <option value="any">โรคหลักและโรครอง</option>
                <option value="pdx">เฉพาะโรคหลัก (PDX)</option>
              </select>
            )}
          </Field>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-3 border-t border-line pt-4">
        <legend className="float-left mb-1 w-full font-medium">ลงบัญชีและเทียบ REP</legend>
        <div className="grid gap-3 md:grid-cols-2">
          {(["account_op", "account_ip"] as const).map((k) => (
            <Field key={k} label={`บัญชี ${k === "account_op" ? "OP" : "IP"}`}>
              {() => (
                <select value={draft[k]} onChange={(e) => set({ [k]: e.target.value })} className={SELECT_CLASS}>
                  <option value="">ยังไม่กำหนด</option>
                  {data.accounts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
                </select>
              )}
            </Field>
          ))}
        </div>
        <MultiSelect label="เทียบกับคอลัมน์ REP" groups={[
          { value: "rep", label: "คอลัมน์กองทุนใน REP ผู้ป่วยนอก", options: data.repKeys.map((k) => ({ value: k, label: k })) },
          { value: "rep-ip", label: "คอลัมน์กองทุนใน REP ผู้ป่วยใน", options: data.repKeysIp.map((k) => ({ value: k, label: k })) },
        ]} value={draft.rep_keys} onChange={(v) => set({ rep_keys: v })} allLabel="ไม่เทียบ" />
      </fieldset>

      {rule && (rule.adp_types.length > 0 || rule.exclude_icodes.length > 0 || rule.rep_sub_funds.length > 0) && (
        <section className="flex flex-col gap-3 border-t border-line pt-4">
          <h3 className="font-medium">ตั้งค่าผ่าน migration <span className="font-normal text-muted">(แก้ที่หน้านี้ไม่ได้ บันทึกแล้วคงค่าเดิม)</span></h3>
          <Facts>
            <Fact label="ADP type">{rule.adp_types.join(", ")}</Fact>
            <Fact label={`ไม่นับรายการ (${formatCount(rule.exclude_icodes.length)})`}>{rule.exclude_icodes.join(" ")}</Fact>
            <Fact label="REP เฉพาะ sub fund">{rule.rep_sub_funds.join(", ")}</Fact>
          </Facts>
        </section>
      )}

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <button type="submit" disabled={pending} className={primary}>{pending ? "กำลังบันทึก…" : existing ? `บันทึก ${code}` : "เพิ่มกติกา"}</button>
        {result && <span role={result.ok ? "status" : "alert"} className={result.ok ? "text-success" : "text-danger"}>{result.text}</span>}
        {rule && <button type="button" disabled={pending} onClick={remove} className={`${btn} ml-auto text-danger disabled:opacity-50`}>ลบกติกา {rule.code}</button>}
      </div>
    </form>
  );
}

type RuleTab = "form" | "items" | "acts";

/** modal ของกติกา: ตั้งค่า / รายการใน HOSxP / กิจกรรมย่อย (สองแท็บหลังเฉพาะกติกาแบบรายการที่บันทึกแล้ว) */
function RuleDetail({ data, rule, onSaved, onDeleted, reload }: { data: ArFundsData; rule?: FundRule; onSaved: (code: string) => void; onDeleted: () => void; reload: () => void }) {
  // ร่างอยู่ที่นี่ สลับแท็บแล้วค่าที่ยังไม่บันทึกไม่หาย
  const [draft, setDraft] = useState<Draft>(rule ? toDraft(rule) : EMPTY);
  const [tab, setTab] = useState<RuleTab>("form");
  const items = rule?.match_mode === "items";
  const tabs: { id: RuleTab; label: ReactNode }[] = [
    { id: "form", label: "ตั้งค่า" },
    ...(items && ruleReady(rule) ? [{ id: "items" as const, label: "รายการใน HOSxP" }] : []),
    ...(items ? [{ id: "acts" as const, label: `กิจกรรมย่อย ${formatCount(rule.activities.length)}` }] : []),
  ];
  const incomeName = new Map(data.incomes.map((o) => [o.code, o.name]));
  const current = tabs.some((t) => t.id === tab) ? tab : "form";
  return (
    <Tabs label="รายละเอียดกติกา" tabs={tabs} tab={current} setTab={setTab}>
      {current === "form" || !rule ? (
        <RuleForm data={data} rule={rule} draft={draft} setDraft={setDraft} onSaved={onSaved} onDeleted={onDeleted} />
      ) : current === "items" ? (
        <FundItems code={rule.code} incomeName={incomeName} />
      ) : (
        <Activities rule={rule} data={data} onSaved={reload} />
      )}
    </Tabs>
  );
}

function Rules({ data, reload }: { data: ArFundsData; reload: () => void }) {
  // undefined = ปิด, "" = เพิ่มกติกาใหม่
  const [open, setOpen] = useState<string>();
  const accountName = new Map(data.accounts.map((o) => [o.code, o.name]));
  const rule = data.rules.find((r) => r.code === open);
  const account = (side: string, code: string | null) => (
    <span className="block whitespace-nowrap">
      <span className="text-muted">{side}</span> {code ? <span className="tabular-nums" title={accountName.get(code)}>{code}</span> : muted("–")}
    </span>
  );

  return (
    <Section title="กติกา" aside={<button type="button" onClick={() => setOpen("")} className={primary}>เพิ่มกติกา</button>}>
      <Table
        head={
          <>
            <th className={TH}>กองทุนย่อย</th>
            <th className={TH}>เงื่อนไข</th>
            <th className={TH}>บัญชี</th>
            <th className={TH}>เทียบคอลัมน์ REP</th>
            <th className={TH}>แก้ไขล่าสุด</th>
          </>
        }
      >
        {data.rules.map((r) => (
          <tr key={r.code} className="border-t border-line hover:bg-surface-sunken">
            <td className={`${TD} min-w-56`}>
              <button type="button" onClick={() => setOpen(r.code)} aria-label={`รายละเอียดกติกา ${r.code} ${r.name}`} className={`rounded text-left font-medium text-accent-text hover:underline ${focusRing}`}>
                {r.code}
              </button>{" "}
              {r.name}
              <span className="block text-xs text-muted">
                {r.hipdata_codes.join(", ")}{r.pttypes.length > 0 && ` · ${formatCount(r.pttypes.length)} สิทธิ`} · {MODE_TEXT[r.match_mode]}
              </span>
            </td>
            <td className={`${TD} min-w-56`}>
              {ruleReady(r) ? conditionText(r).join(" · ") : <span className="text-warning">ยังไม่มีเงื่อนไข</span>}
            </td>
            <td className={TD}>
              {account("OP", r.account_op)}
              {account("IP", r.account_ip)}
            </td>
            <td className={`${TD} min-w-32`}>
              {r.rep_keys.length ? r.rep_keys.join(", ") : muted("–")}
              {r.rep_sub_funds.length > 0 && <span className="block text-xs text-muted">sub fund {r.rep_sub_funds.join(", ")}</span>}
            </td>
            <td className={`${TD} whitespace-nowrap text-muted tabular-nums`}>{r.updated_by === "migration" ? "ค่าเริ่มต้นของระบบ" : `${formatThaiDate(r.updated_at)} · ${r.updated_by ?? "–"}`}</td>
          </tr>
        ))}
      </Table>
      <DetailModal
        open={open !== undefined}
        onClose={() => setOpen(undefined)}
        size="medium"
        title={rule ? <>{rule.code} <span className="font-normal text-muted">{rule.name}</span></> : "เพิ่มกติกา"}
      >
        <RuleDetail
          data={data}
          rule={rule}
          onSaved={(code) => {
            setOpen(code);
            reload();
          }}
          onDeleted={() => {
            setOpen(undefined);
            reload();
          }}
          reload={reload}
        />
      </DetailModal>
    </Section>
  );
}

type ActDraft = { id: string; name: string; items_mode: "any" | "all"; incomes: string[]; icodes: string; icd10: string; icd_scope: IcdScope; active: boolean };
const ACT_EMPTY: ActDraft = { id: "", name: "", items_mode: "any", incomes: [], icodes: "", icd10: "", icd_scope: "any", active: true };

/** กิจกรรมย่อย (เช่น PP: ฝากครรภ์) visit ผ่านกิจกรรมใดกิจกรรมหนึ่งครบทั้งรายการและรหัสโรคของกิจกรรมนั้น */
function Activities({ rule, data, onSaved }: { rule: FundRule; data: ArFundsData; onSaved: () => void }) {
  const [draft, setDraft] = useState<ActDraft>(ACT_EMPTY);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const set = (p: Partial<ActDraft>) => setDraft({ ...draft, ...p });
  const incomeOptions = [{ value: "income", label: "หมวดรายรับ", options: data.incomes.map((o) => ({ value: o.code, label: o.name, hint: o.code })) }];
  function run(fn: () => Promise<{ ok: true } | { ok: false; error: string }>, okText: string) {
    setResult(undefined);
    startTransition(async () => {
      const r = await fn();
      setResult(r.ok ? { ok: true, text: okText } : { ok: false, text: r.error });
      if (r.ok) {
        setDraft(ACT_EMPTY);
        onSaved();
      }
    });
  }
  const save = () => run(() => send("/api/admin/ar-funds/activities", { method: "POST", body: JSON.stringify({ ...draft, rule_code: rule.code }) }), `บันทึกกิจกรรม ${draft.name} แล้ว`);
  const remove = (id: string, name: string) => confirm(`ลบกิจกรรม ${name}?`) && run(() => send(`/api/admin/ar-funds/activities?${new URLSearchParams({ id })}`, { method: "DELETE" }), `ลบกิจกรรม ${name} แล้ว`);

  return (
    <div className="flex flex-col gap-4 text-sm">
      {rule.activities.length === 0 ? <p className="text-muted">ยังไม่มีกิจกรรมย่อย กติกานี้ใช้เงื่อนไขรายการระดับกติกา</p> : (
        <Table
          head={
            <>
              <th className={TH}>กิจกรรม</th>
              <th className={TH}>รายการ</th>
              <th className={TH}>รหัสโรค</th>
              <th className={TH}><span className="sr-only">จัดการ</span></th>
            </>
          }
        >
          {rule.activities.map((a) => (
            <tr key={a.id} className={`border-t border-line hover:bg-surface-sunken ${a.active ? "" : "text-muted"}`}>
              <td className={TD}>{a.name}{!a.active && <span className="ml-2 text-xs">ปิดใช้</span>}</td>
              <td className={TD}>
                {a.items_mode === "all" ? "ต้องมีครบ: " : "มีอย่างใดอย่างหนึ่ง: "}
                {[...a.incomes.map((i) => `หมวด ${i}`), ...a.icodes].join(", ")}
              </td>
              <td className={TD}>{a.icd10.length ? `${a.icd10.join(", ")}${a.icd_scope === "pdx" ? " (โรคหลัก)" : ""}` : muted("–")}</td>
              <td className={`${TD} text-right whitespace-nowrap`}>
                <button type="button" onClick={() => setDraft({ ...a, icodes: a.icodes.join(" "), icd10: a.icd10.join(" ") })} className={`${btn} h-7 px-2.5`}>แก้ไข</button>{" "}
                <button type="button" disabled={pending} onClick={() => remove(a.id, a.name)} className={`${btn} h-7 px-2.5 text-danger disabled:opacity-50`}>ลบ</button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        className="flex flex-col gap-3 rounded-lg border border-line p-4"
      >
        <h3 className="font-semibold">{draft.id ? `แก้ไขกิจกรรม ${draft.name}` : "เพิ่มกิจกรรม"}</h3>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-muted">ชื่อกิจกรรม</span>
            <input required maxLength={200} value={draft.name} onChange={(e) => set({ name: e.target.value })} className={`${FIELD} min-w-48`} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted">เงื่อนไขรายการ</span>
            <select value={draft.items_mode} onChange={(e) => set({ items_mode: e.target.value as ActDraft["items_mode"] })} className={SELECT_CLASS}>
              <option value="any">มีรายการใดรายการหนึ่ง</option>
              <option value="all">ต้องมีครบทุกรายการ</option>
            </select>
          </label>
          <label className="flex items-center gap-2 pb-2">
            <input type="checkbox" checked={draft.active} onChange={(e) => set({ active: e.target.checked })} className="size-4 accent-accent" />
            เปิดใช้
          </label>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <MultiSelect label="หมวดรายรับ" groups={incomeOptions} value={draft.incomes} onChange={(v) => set({ incomes: v })} allLabel="ไม่ใช้" />
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-muted">รหัสรายการ (icode 7 หลัก)</span>
            <textarea value={draft.icodes} onChange={(e) => set({ icodes: e.target.value })} rows={2} className={`${FIELD} h-auto min-w-56 py-2 font-mono tabular-nums`} />
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-muted">รหัสโรคของกิจกรรม (ว่าง = ไม่กรอง) · {ICD_HELP}</span>
            <input value={draft.icd10} onChange={(e) => set({ icd10: e.target.value.toUpperCase() })} className={`${FIELD} uppercase`} />
          </label>
          <select aria-label="เทียบรหัสโรคของกิจกรรม" value={draft.icd_scope} onChange={(e) => set({ icd_scope: e.target.value as IcdScope })} className={SELECT_CLASS}>
            <option value="any">โรคหลักและโรครอง</option>
            <option value="pdx">เฉพาะโรคหลัก (PDX)</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending} className={primary}>{pending ? "กำลังบันทึก…" : draft.id ? "บันทึกการแก้ไข" : "เพิ่มกิจกรรม"}</button>
          {draft.id && <button type="button" onClick={() => setDraft(ACT_EMPTY)} className={btn}>ยกเลิก</button>}
          {result && <span role={result.ok ? "status" : "alert"} className={result.ok ? "text-success" : "text-danger"}>{result.text}</span>}
        </div>
      </form>
    </div>
  );
}

/** รายการใน HOSxP ที่กติกาครอบคลุม (หมวดรายรับ + icode) รวมรายการที่ยกเลิกแล้ว เพราะ visit เก่ายังอาจมีรายการนั้น */
function FundItems({ code, incomeName }: { code: string; incomeName: Map<string, string> }) {
  const { data, error, retry } = useJson<FundItemsData>(`/api/admin/ar-funds/items?${new URLSearchParams({ code })}`);
  if (error) return <Notice title={`โหลดรายการไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />;
  if (!data) return <Skeleton rows={6} />;
  const active = data.items.filter((i) => i.istatus === "Y").length;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="tabular-nums">
        {formatCount(data.items.length)} รายการ {muted(`(ใช้งาน ${formatCount(active)} · ยกเลิกแล้ว ${formatCount(data.items.length - active)})`)}
      </p>
      <Table
        head={
          <>
            <th className={TH}>รหัส</th>
            <th className={TH}>ชื่อรายการ</th>
            <th className={TH}>หมวดรายรับ</th>
            <th className={TH}>หน่วย</th>
            <th className={`${TH} ${num}`}>ราคา (บาท)</th>
            <th className={TH}>รหัส ADP</th>
          </>
        }
      >
        {data.items.map((i) => (
          <tr key={i.icode} className={`border-t border-line hover:bg-surface-sunken ${i.istatus === "Y" ? "" : "text-muted"}`}>
            <td className={`${TD} tabular-nums`}>{i.icode}</td>
            <td className={TD}>{i.name}{i.istatus !== "Y" && <span className="ml-2 text-xs">ยกเลิก</span>}</td>
            <td className={`${TD} tabular-nums`} title={i.income ? incomeName.get(i.income) : undefined}>{i.income || "–"}</td>
            <td className={TD}>{i.units || "–"}</td>
            <td className={`${TD} ${num}`}><Money value={i.unitprice == null ? null : Number(i.unitprice)} /></td>
            <td className={`${TD} tabular-nums`}>{i.nhso_adp_code || "–"}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

/* ---------- ตรวจเทียบ REP ---------- */

const STATUS_TONE: Record<CaseStatus, string> = { match: "text-success", unpaid: "text-danger", outside: "text-warning" };
const nowrapNum = "whitespace-nowrap tabular-nums";
const caseCol = gridColumnHelper<CaseRow>();
const CASE_COLUMNS = caseCol.columns([
  caseCol.accessor("date", { header: "วันที่รับบริการ", cell: (c) => formatThaiDate(c.getValue() ?? "") || muted("–"), meta: { className: nowrapNum } }),
  caseCol.accessor("vn", { header: "VN", meta: { className: nowrapNum } }),
  caseCol.accessor("hn", { header: "HN", cell: (c) => c.getValue() ?? muted("–"), meta: { className: nowrapNum } }),
  caseCol.accessor("name", { header: "ชื่อ-สกุล", enableSorting: false, cell: (c) => <PatientName name={c.getValue()} />, meta: { className: "whitespace-nowrap" } }),
  caseCol.accessor("fund", {
    header: "กองทุน/สิทธิ",
    cell: (c) => (c.getValue() ? <span className="whitespace-nowrap">{c.getValue()} <span className="text-muted">{c.row.original.pttype_name}</span></span> : muted("–")),
    meta: { filter: true },
  }),
  caseCol.accessor("his", { header: "ยอดเข้าเกณฑ์ (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  caseCol.accessor("rep", { header: "REP จ่าย (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  caseCol.accessor("status", {
    header: "สถานะ",
    cell: (c) => <span className={`whitespace-nowrap ${STATUS_TONE[c.getValue()]}`}>{CASE_STATUS_LABEL[c.getValue()]}</span>,
    meta: { filter: { format: (v) => CASE_STATUS_LABEL[v as CaseStatus] ?? v } },
  }),
  caseCol.accessor("reason", { header: "เหตุผล", enableSorting: false, cell: (c) => c.getValue() ?? muted("–") }),
]);
const caseTitle = (r: CaseRow) => `VN ${r.vn}${r.name ? ` · ${r.name}` : ""}`;

/** รายละเอียดของราย: ผลเทียบ รายการที่เข้าเกณฑ์ของกติกา รายการจำเป็นที่ขาด และรายการค่าใช้จ่ายทั้ง visit */
function CaseDetail({ code, row }: { code: string; row: CaseRow }) {
  const { data, error, retry } = useJson<CaseDetailData>(`/api/admin/ar-funds/cases/detail?${new URLSearchParams({ code, vn: row.vn })}`);
  const f = data?.fund;
  return (
    <div className="text-sm">
      <Facts>
        <Fact label="VN">{copyable(row.vn, "VN")}</Fact>
        <Fact label="HN">{copyable(row.hn, "HN")}</Fact>
        <Fact label="วันที่รับบริการ">{row.date && formatThaiDate(row.date)}</Fact>
        <Fact label="สิทธิ">{row.pttype && `${row.pttype} ${row.pttype_name ?? ""}`}</Fact>
        <Fact label="สถานะ"><span className={STATUS_TONE[row.status]}>{CASE_STATUS_LABEL[row.status]}</span></Fact>
        <Fact label="เหตุผล">{row.reason}</Fact>
        <Fact label="ยอดเข้าเกณฑ์ (บาท)">{row.his != null && formatBaht(row.his)}</Fact>
        <Fact label="REP จ่าย (บาท)">{row.rep != null && formatBaht(row.rep)}</Fact>
        {f && <Fact label="กิจกรรมที่ผ่าน">{f.activities.join(", ")}</Fact>}
        {f && <Fact label="รหัสโรคที่ตรง">{f.icds.join(", ")}</Fact>}
      </Facts>
      <CaseSection title={f ? `รายการที่เข้าเกณฑ์ ${code} (${formatCount(f.items.length)})` : `รายการที่เข้าเกณฑ์ ${code}`}>
        {error ? (
          <Notice title={`โหลดไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
        ) : !data ? (
          <Skeleton rows={3} />
        ) : !f ? (
          <p className="text-muted">visit นี้ไม่มีรายการที่เข้าเกณฑ์ของกติกานี้</p>
        ) : f.items.length === 0 ? (
          <p className="text-muted">ใช้ยอดลูกหนี้สิทธิทั้ง visit ตามเงื่อนไขสิทธิ/รหัสโรค</p>
        ) : (
          <Table
            head={
              <>
                <th className={TH}>รหัส</th>
                <th className={TH}>รายการ</th>
                <th className={`${TH} ${num}`}>มูลค่า (บาท)</th>
              </>
            }
          >
            {f.items.map((it, i) => (
              <tr key={`${it.icode}-${i}`} className="border-t border-line">
                <td className={`${TD} tabular-nums`}>{it.icode}</td>
                <td className={TD}>{it.name || muted("–")}</td>
                <td className={`${TD} ${num}`}><Money value={it.amount} /></td>
              </tr>
            ))}
          </Table>
        )}
        {f && f.missing.length > 0 && (
          <div className="mt-3">
            <h4 className="font-medium text-danger">รายการจำเป็นที่ขาด ({formatCount(f.missing.length)})</h4>
            <ul className="mt-1 flex flex-col gap-0.5">
              {f.missing.map((m) => <li key={m.icode}><span className="tabular-nums">{m.icode}</span> {m.name ?? muted("–")}</li>)}
            </ul>
          </div>
        )}
      </CaseSection>
      <DebtorItems vn={row.vn} an={null} highlight={f?.items.map((it) => it.icode)} />
    </div>
  );
}

/** อัตราได้รับเงินรายรายการ ชื่อรายการจาก /api/admin/ar-funds/items (รายการนอกกติกาหลัก เช่น ของกิจกรรมย่อย แสดงขีด) */
function ItemStats({ code, stats }: { code: string; stats: ItemStat[] }) {
  const { data } = useJson<FundItemsData>(`/api/admin/ar-funds/items?${new URLSearchParams({ code })}`);
  const name = new Map(data?.items.map((i) => [i.icode, i.name]));
  return (
    <Table
      head={
        <>
          <th className={TH}>รหัส</th>
          <th className={TH}>รายการ</th>
          <th className={`${TH} ${num}`}>พบใน (ราย)</th>
          <th className={`${TH} ${num}`}>ได้รับเงิน (ราย)</th>
          <th className={`${TH} ${num}`}>อัตราได้รับ</th>
        </>
      }
    >
      {stats.map((s) => (
        <tr key={s.icode} className="border-t border-line hover:bg-surface-sunken">
          <td className={`${TD} tabular-nums`}>{s.icode}</td>
          <td className={TD}>{name.get(s.icode) ?? muted(data ? "–" : "…")}</td>
          <td className={`${TD} ${num}`}>{formatCount(s.vns)}</td>
          <td className={`${TD} ${num}`}>{formatCount(s.paid)}</td>
          <td className={`${TD} ${num} ${s.paid === 0 ? "text-danger" : ""}`}>{((s.paid / s.vns) * 100).toFixed(0)}%</td>
        </tr>
      ))}
    </Table>
  );
}

/** รายการที่พบบ่อยในเคสที่ REP จ่ายกองทุนนี้ กด "เพิ่ม" = ใส่ icode เข้ากติกา (บันทึกทันที) */
function Suggest({ rule, month, onAdded }: { rule: FundRule; month: string; onAdded: () => void }) {
  const { data, error, retry } = useJson<SuggestData>(`/api/admin/ar-funds/suggest?${new URLSearchParams({ code: rule.code, month })}`);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  function add(icode: string) {
    setResult(undefined);
    startTransition(async () => {
      const r = await send("/api/admin/ar-funds", { method: "POST", body: JSON.stringify({ ...rule, icodes: [...rule.icodes, icode] }) });
      setResult(r.ok ? { ok: true, text: `เพิ่ม ${icode} เข้า ${rule.code} แล้ว` } : { ok: false, text: r.error });
      if (r.ok) onAdded();
    });
  }
  return (
    <div className="flex flex-col gap-2">
      <h4 className="font-medium">
        รายการที่พบบ่อยในเคสที่ REP จ่าย {data && muted(`จาก ${formatCount(data.paid)} ราย (พบตั้งแต่ 20%)${data.unpaid ? ` เทียบกับเคสที่มีรายการตามกติกาแต่ REP ไม่จ่าย ${formatCount(data.unpaid)} ราย` : ""}`)}
      </h4>
      {error ? (
        <Notice title={`โหลดไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
      ) : !data ? (
        <Skeleton rows={4} />
      ) : data.paid < data.minPaid ? (
        muted(`เคสที่ REP จ่ายน้อยกว่า ${data.minPaid} ราย ยังสรุปรายการที่พบบ่อยไม่ได้`)
      ) : data.items.length === 0 ? (
        muted("ไม่มีรายการที่พบบ่อย")
      ) : (
        <Table
          head={
            <>
              <th className={TH}>รหัส</th>
              <th className={TH}>ชื่อรายการ</th>
              <th className={TH}>หมวดรายรับ</th>
              <th className={`${TH} ${num}`}>พบ (ราย)</th>
              <th className={`${TH} ${num}`}>ในเคสได้รับ</th>
              <th className={`${TH} ${num}`}>ในเคสไม่ได้รับ</th>
              <th className={TH}><span className="sr-only">เพิ่มเข้ากติกา</span></th>
            </>
          }
        >
          {data.items.map((i) => (
            <tr key={i.icode} className="border-t border-line hover:bg-surface-sunken">
              <td className={`${TD} tabular-nums`}>{i.icode}</td>
              <td className={TD}>{i.name}</td>
              <td className={`${TD} tabular-nums`}>{i.income ?? "–"}</td>
              <td className={`${TD} ${num}`}>{formatCount(i.vns)}</td>
              <td className={`${TD} ${num}`}>{(i.share * 100).toFixed(0)}%</td>
              <td className={`${TD} ${num}`}>{i.unpaidShare == null ? muted("–") : `${(i.unpaidShare * 100).toFixed(0)}%`}</td>
              <td className={`${TD} text-right whitespace-nowrap`}>
                {rule.icodes.includes(i.icode) || rule.incomes.includes(i.income ?? "") ? muted("อยู่ในกติกาแล้ว") : (
                  <button type="button" disabled={pending} onClick={() => add(i.icode)} aria-label={`เพิ่ม ${i.icode} เข้ากติกา ${rule.code}`} className={`${btn} h-7 px-2.5 disabled:opacity-50`}>เพิ่ม</button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
      {result && <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-success" : "text-danger"}>{result.text}</p>}
      <p className="text-xs text-muted">รายการทั่วไป (เช่น ค่าบริการพยาบาล) พบในเคสส่วนใหญ่อยู่แล้ว ให้เลือกเพิ่มเฉพาะรายการที่เป็นของกองทุนนี้</p>
    </div>
  );
}

type DrillTab = "cases" | "stats" | "suggest";

/** เวอร์ชันของกติกา: เปลี่ยน = ผลเทียบเปลี่ยน (โหลดใหม่ และเป็น key ของ cache ตารางราย) */
const ruleVersion = (r: FundRule) =>
  JSON.stringify([r.code, r.updated_at, r.icodes.length, r.incomes.length, r.activities.map((a) => [a.id, a.active, a.icodes.length, a.incomes.length, a.icd10.length])]);

/** modal "ดูราย": สรุปผลเทียบ + ตารางรายทุกราย (DataGrid localState กดแถวดูรายการค่าใช้จ่าย) + อัตราได้รับรายรายการ + รายการที่พบบ่อย */
function CheckDetail({ check, rule, month, tab, setTab, onChanged }: {
  check: RuleCheck; rule: FundRule; month: string; tab: DrillTab; setTab: (t: DrillTab) => void; onChanged: () => void;
}) {
  const renderDetail = useCallback((r: CaseRow) => <CaseDetail code={rule.code} row={r} />, [rule.code]);
  const version = ruleVersion(rule);
  const tabs: { id: DrillTab; label: string }[] = [
    { id: "cases", label: "ราย" },
    ...(check.itemStats.length ? [{ id: "stats" as const, label: `อัตราได้รับรายรายการ ${formatCount(check.itemStats.length)}` }] : []),
    ...(check.rep.vns > 0 ? [{ id: "suggest" as const, label: "รายการที่พบบ่อย" }] : []),
  ];
  const current = tabs.some((t) => t.id === tab) ? tab : "cases";
  const acts = Object.entries(check.activityVns);
  const pair = (s: { vns: number; amount: number }) => `${formatCount(s.vns)} ราย · ${formatBaht(s.amount)} บาท`;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 text-sm">
      <Facts>
        <Fact label="เข้าเกณฑ์ใน HOSxP">{check.ready ? pair(check.his) : <span className="text-warning">ยังไม่มีเงื่อนไข</span>}</Fact>
        <Fact label="REP จ่าย">{pair(check.rep)}</Fact>
        <Fact label="ตรงกัน">{check.ready && `${formatCount(check.both)} ราย`}</Fact>
        <Fact label="เข้าเกณฑ์แต่ REP ไม่จ่าย">{check.ready && <span className={check.hisOnly.vns ? "text-danger" : ""}>{formatCount(check.hisOnly.vns)} ราย</span>}</Fact>
        <Fact label="REP จ่ายแต่ไม่เข้าเกณฑ์">{check.ready && <span className={check.repOnly.vns ? "text-warning" : ""}>{formatCount(check.repOnly.vns)} ราย</span>}</Fact>
        {check.missingRequired.vns > 0 && <Fact label="ขาดรายการจำเป็น">{`${formatCount(check.missingRequired.vns)} ราย`}</Fact>}
        {acts.length > 0 && <Fact label="ผ่านกิจกรรม">{acts.map(([name, n]) => `${name} ${formatCount(n)} ราย`).join(" · ")}</Fact>}
      </Facts>
      <Tabs label="ผลเทียบ REP" tabs={tabs} tab={current} setTab={setTab}>
        {current === "cases" ? (
          <DataGrid<CaseRow, CasesPage>
            key={`${rule.code}:${month}:${version}`}
            endpoint="/api/admin/ar-funds/cases"
            params={{ code: rule.code, month, v: version }}
            localState={{ pageSize: "50" }}
            columns={CASE_COLUMNS}
            getRowId={(r) => r.vn}
            renderDetail={renderDetail}
            detailMode="modal"
            detailTitle={caseTitle}
            detailSize="medium"
            detailIcon={<ReceiptText aria-hidden className="size-4" />}
            detailInColumn="name"
          />
        ) : current === "stats" ? (
          <ItemStats code={rule.code} stats={check.itemStats} />
        ) : (
          <Suggest rule={rule} month={month} onAdded={onChanged} />
        )}
      </Tabs>
    </div>
  );
}

function Check({ data, onChanged }: { data: ArFundsData; onChanged: () => void }) {
  const list = months();
  const [month, setMonth] = useState(data.repLatest && list.includes(data.repLatest) ? data.repLatest : list[0]);
  const [open, setOpen] = useState<string>();
  const [tab, setTab] = useState<DrillTab>("cases");
  const version = data.rules.map(ruleVersion).join();
  const { data: check, error, loading, retry } = useJson<FundCheckData>(`/api/admin/ar-funds/check?${new URLSearchParams({ month, v: version })}`);
  const names = new Map(data.rules.map((r) => [r.code, r.name]));
  const openCheck = check?.checks.find((c) => c.code === open);
  const openRule = data.rules.find((r) => r.code === open);
  const noRep = data.repLatest != null && month > data.repLatest;
  const group = `${TH} border-l border-line text-center`;
  const first = "border-l border-line";

  return (
    <Section
      title="ตรวจเทียบกับ REP"
      aside={
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">เดือนที่รับบริการ</span>
          <select value={month} onChange={(e) => setMonth(e.target.value)} className={SELECT_CLASS}>
            {list.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select>
        </label>
      }
    >
      <DataFreshness />
      {noRep && <p className="text-sm text-warning">REP ผู้ป่วยนอกที่นำเข้ามีถึง {monthLabel(data.repLatest!)} เดือนนี้ฝั่ง REP จึงยังไม่มีข้อมูล</p>}
      {error ? (
        <Notice title={`ตรวจเทียบไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
      ) : !check || loading ? (
        <Skeleton rows={4} />
      ) : (
        <Table
          top={
            <>
              <th rowSpan={2} className={`${TH} align-bottom`}>กองทุนย่อย</th>
              <th colSpan={2} className={group}>เข้าเกณฑ์ใน HOSxP</th>
              <th colSpan={2} className={group}>REP จ่าย</th>
              <th colSpan={3} className={group}>ผลเทียบ (ราย)</th>
              <th rowSpan={2} className={TH}><span className="sr-only">รายละเอียด</span></th>
            </>
          }
          head={
            <>
              <th className={`${TH} ${num} ${first}`}>ราย</th>
              <th className={`${TH} ${num}`}>ยอด (บาท)</th>
              <th className={`${TH} ${num} ${first}`}>ราย</th>
              <th className={`${TH} ${num}`}>ยอด (บาท)</th>
              <th className={`${TH} ${num} ${first}`}>ตรงกัน</th>
              <th className={`${TH} ${num}`}>REP ไม่จ่าย</th>
              <th className={`${TH} ${num}`}>จ่ายนอกเกณฑ์</th>
            </>
          }
        >
          {check.checks.map((c) => (
            <tr key={c.code} className="border-t border-line hover:bg-surface-sunken">
              <td className={`${TD} min-w-48`}><span className="font-medium">{c.code}</span> <span className="text-muted">{names.get(c.code)}</span></td>
              {c.ready ? (
                <>
                  <td className={`${TD} ${num} ${first}`}>{formatCount(c.his.vns)}</td>
                  <td className={`${TD} ${num}`}><Money value={c.his.amount} /></td>
                </>
              ) : (
                <td colSpan={2} className={`${TD} ${first} text-right text-warning`}>ยังไม่มีเงื่อนไข</td>
              )}
              <td className={`${TD} ${num} ${first}`}>{formatCount(c.rep.vns)}</td>
              <td className={`${TD} ${num}`}><Money value={c.rep.amount} /></td>
              <td className={`${TD} ${num} ${first}`}>{c.ready ? formatCount(c.both) : muted("–")}</td>
              <td className={`${TD} ${num} ${c.ready && c.hisOnly.vns ? "text-danger" : ""}`}>{c.ready ? formatCount(c.hisOnly.vns) : muted("–")}</td>
              <td className={`${TD} ${num} ${c.ready && c.repOnly.vns ? "text-warning" : ""}`}>{c.ready ? formatCount(c.repOnly.vns) : muted("–")}</td>
              <td className={`${TD} text-right`}>
                {(c.ready && c.his.vns + c.rep.vns > 0) || c.rep.vns > 0 ? (
                  <button
                    type="button"
                    aria-label={`ดูราย ${c.code} ${monthLabel(month)}`}
                    onClick={() => {
                      setTab("cases");
                      setOpen(c.code);
                    }}
                    className={`${btn} h-7 px-2.5 whitespace-nowrap`}
                  >
                    ดูราย
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <DetailModal
        open={!!open}
        onClose={() => setOpen(undefined)}
        size="wide"
        title={open ? <>{open} <span className="font-normal text-muted">{names.get(open)} · {monthLabel(month)}</span></> : ""}
      >
        {openCheck && openRule && !loading ? (
          <CheckDetail check={openCheck} rule={openRule} month={month} tab={tab} setTab={setTab} onChanged={onChanged} />
        ) : (
          <Skeleton rows={6} />
        )}
      </DetailModal>
    </Section>
  );
}

export function ArFunds() {
  const { data, error, retry } = useJson<ArFundsData>("/api/admin/ar-funds");
  const [shown, setShown] = useState<ArFundsData>();
  if (data && data !== shown) setShown(data);

  if (error && !shown) return <Notice title={`โหลดข้อมูลไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />;
  if (!shown) return <Skeleton rows={6} />;
  return (
    <>
      <Rules data={shown} reload={retry} />
      <Check data={shown} onChanged={retry} />
    </>
  );
}
