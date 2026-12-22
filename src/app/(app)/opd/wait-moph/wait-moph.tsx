"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { Notice, Panel, Skeleton, btn, num, useJson, useUrlParams } from "@/app/(app)/fund/_components/ui";
import { dayBefore, isIsoDate } from "@/app/api/opd/wait-board/wait-board";
import { SqlButton } from "@/components/sql-button/sql-button";
import { DIAG_SQL, MAX_BYTES, STAGE_SQL, VISIT_SQL, type MophSend, type SendScope, type WaitMophResponse } from "@/app/api/opd/wait-moph/moph";
import { primary } from "../wait-board/shared";
import { ScheduleBar } from "./schedule-bar";
import { SendForm, SendHistory, sendMoph, type Result } from "./send";

const STAGES = ["SCR", "PE", "LAB", "XRAY", "DRUG", "CASH"];
const ALL_SQL = `-- 1. visit (ข้อมูลระดับ visit)\n${VISIT_SQL};\n\n-- 2. ขั้นตอน (opd_visit_timestamp)\n${STAGE_SQL};\n\n-- 3. รหัสโรค (diagnosis_opd)\n${DIAG_SQL};`;
const SQL_NOTE = (
  <>
    ทั้ง 3 query ใช้ param <code className="font-mono">?</code> = วันรับบริการ (YYYY-MM-DD ค.ศ.) ; ที่มาของแต่ละขั้นตอน: SCR = OPD-SCREEN (ER ที่ไม่บันทึกคัดกรองใช้เวลาเริ่ม OPD-ER หรือเวลา triage เป็นจุดเดียว) ;
    PE = OPD-DOCTOR, reference_type ตามประเภทผู้ให้บริการ DR/DENT/NURSE/LIC ; LAB = lab_head สั่งตรวจ → รายงานผล ; XRAY = xray_report ขอตรวจ → รายงาน (ไม่มีใช้เวลารับ) ;
    DRUG = rx_dispenser_detail ประเภท 1 → 4 (ส่งยาถึงบ้านไม่มีขั้นตอนนี้) ; CASH = OPD-FINANCE ; เวลาใน ovst_service_time, การจ่ายยา และ ER นับเฉพาะช่วงวันเดียวกัน
    (ตั้งแต่วันรับบริการ ถึงสิ้นวัน หรือ 6 ชั่วโมงหลังเวลามา แล้วแต่อันไหนช้ากว่า)
  </>
);
const PREVIEW_ROWS = 20;
const POLL_MS = 10_000;
const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
const td = "px-3 py-2 whitespace-nowrap tabular-nums";

const hhmm = (s: string | null) => (s ? s.slice(11, 16) : <span className="text-muted">–</span>);
const kb = (bytes: number) => formatCount(Math.ceil(bytes / 1024));

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd className="mt-0.5 font-semibold tabular-nums">{children}</dd>
    </div>
  );
}

function Summary({ data }: { data: WaitMophResponse }) {
  const over = data.bytes > MAX_BYTES;
  return (
    <dl className="flex flex-wrap gap-x-10 gap-y-3 rounded-lg border border-line bg-surface px-4 py-3 text-sm">
      <Stat label="หน่วยบริการ">{data.hospcode ?? "–"}</Stat>
      <Stat label="visit">{formatCount(data.visits)}</Stat>
      {STAGES.map((s) => (
        <Stat key={s} label={`${s} (แถว)`}>{formatCount(data.stages[s] ?? 0)}</Stat>
      ))}
      <Stat label="รหัสโรค (แถว)">{formatCount(data.diagnoses)}</Stat>
      <Stat label="ขนาด JSON (KB)">
        <span className={over ? "text-danger" : undefined}>{kb(data.bytes)}</span>
        <span className="font-normal text-muted"> / {kb(MAX_BYTES)} ต่อคำขอ</span>
      </Stat>
    </dl>
  );
}

function VisitTable({ data }: { data: WaitMophResponse }) {
  const rows = data.data.slice(0, PREVIEW_ROWS);
  return (
    <Panel title={`${formatCount(rows.length)} visit แรก จาก ${formatCount(data.visits)}`}>
      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <caption className="sr-only">visit แรกของวันที่ {formatThaiDate(data.date, "long")} ตามที่จะส่งเข้าส่วนกลาง</caption>
          <thead className="text-muted">
            <tr>
              <th scope="col" className={th}>VN</th>
              <th scope="col" className={th}>clinic_code</th>
              <th scope="col" className={th}>clinic_type</th>
              <th scope="col" className={th}>triage_level</th>
              <th scope="col" className={th}>service_type</th>
              <th scope="col" className={th}>ลงทะเบียน → เสร็จ</th>
              <th scope="col" className={`${th} text-right`}>ขั้นตอน</th>
              <th scope="col" className={`${th} text-right`}>รหัสโรค</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.vn} className="border-t border-line">
                <th scope="row" className={`${td} text-left font-medium`}>{v.vn}</th>
                <td className={td}>{v.clinic_code ?? "–"}</td>
                <td className={td}>{v.clinic_type}</td>
                <td className={td}>{v.triage_level}</td>
                <td className={td}>{v.service_type}</td>
                <td className={td}>{hhmm(v.time_regis)} → {hhmm(v.time_finished)}</td>
                <td className={`${td} ${num}`} title={v.opd_visit_timestamp.map((s) => s.stage_code).join(", ")}>{formatCount(v.opd_visit_timestamp.length)}</td>
                <td className={`${td} ${num}`}>{formatCount(v.diagnosis_opd.length)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function WaitMoph({ title }: { title: ReactNode }) {
  const p = useUrlParams(["date"]);
  const today = todayIso();
  const date = isIsoDate(p.date) && p.date <= today ? p.date : dayBefore(today);
  const { loading, data, error, retry } = useJson<WaitMophResponse>(`/api/opd/wait-moph?date=${date}`);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const reason = data?.send?.reason;
  // ประวัติที่ใหม่กว่า data ระหว่างส่ง ; ใช้กับ data ก้อนที่ดึงตามเท่านั้น โหลดใหม่ = ใช้ของ data
  const [live, setLive] = useState<{ of: WaitMophResponse; history: MophSend[] } | null>(null);
  const history = data && live?.of === data ? live.history : data?.history;
  // รวมการส่งที่ request ของหน้านี้หลุดไปแล้ว หรือที่ผู้ดูแลคนอื่นส่ง
  const running = sending || !!history?.some((h) => h.running);

  useEffect(() => {
    if (!data || !running) return;
    const ctrl = new AbortController();
    const timer = setInterval(async () => {
      const res = await fetch(`/api/opd/wait-moph?date=${data.date}&history=1`, { signal: ctrl.signal }).catch(() => null);
      const body = res?.ok ? ((await res.json().catch(() => null)) as { history: MophSend[] } | null) : null;
      if (ctrl.signal.aborted || !body) return;
      if (!sending && !body.history.some((h) => h.running)) retry(); // ส่งจบแล้ว: โหลดที่เหลือใหม่
      else setLive({ of: data, history: body.history });
    }, POLL_MS);
    return () => {
      ctrl.abort();
      clearInterval(timer);
    };
  }, [data, running, sending, retry]);

  async function onSend(scope: SendScope, vn?: string) {
    if (!data) return;
    setSending(true);
    setResult(null);
    setResult(await sendMoph(data, scope, vn));
    setSending(false);
    setOpen(false);
    retry(); // ทุกผล: โหลดข้อมูลและประวัติใหม่
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {title}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <ThaiDatePicker label="วันรับบริการ" value={date} max={today} onChange={(d) => { setResult(null); p.set({ date: d }); }} />
          <SqlButton sql={ALL_SQL} note={SQL_NOTE} />
          <a href={`/api/opd/wait-moph?date=${date}&download=1`} download className={`${btn} gap-1.5`}>
            <Download className="size-4" aria-hidden="true" />
            ดาวน์โหลด JSON
          </a>
          {data?.send && (
            <button type="button" className={primary} disabled={!!reason || running} aria-describedby={reason ? "wait-moph-reason" : undefined} onClick={() => setOpen(true)}>
              {running ? "กำลังส่ง…" : "ส่งเข้าส่วนกลาง"}
            </button>
          )}
        </div>
      </div>
      {reason && <p id="wait-moph-reason" className="mt-1 text-right text-sm text-muted">{reason}</p>}
      <ScheduleBar />

      <div className="mt-6 space-y-8" aria-busy={loading}>
        {result && <AuthNotice tone={result.tone}><span className="min-w-0 wrap-anywhere">{result.text}</span></AuthNotice>}
        {error ? (
          <div role="alert">
            <Notice title="โหลดข้อมูลไม่สำเร็จ" detail={error} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
          </div>
        ) : !data ? (
          <Skeleton rows={10} />
        ) : !data.visits ? (
          <Notice title={`ไม่มีผู้ป่วยนอกวันที่ ${formatThaiDate(data.date)}`} />
        ) : (
          <>
            <Summary data={data} />
            {history && <SendHistory date={data.date} history={history} />}
            <VisitTable data={data} />
            <Panel title={`JSON ของ ${formatCount(Math.min(3, data.visits))} visit แรก`}>
              <pre className="max-h-[32rem] overflow-auto rounded-lg border border-line bg-surface-sunken p-4 font-mono text-xs">
                {JSON.stringify({ data: data.data.slice(0, 3) }, null, 2)}
              </pre>
            </Panel>
          </>
        )}
      </div>

      <DetailModal open={open && !!data} onClose={() => setOpen(false)} title="ส่งเวลารอคอยเข้าส่วนกลาง">
        {open && data && <SendForm data={data} sending={sending} onSend={onSend} onClose={() => setOpen(false)} />}
      </DetailModal>
    </>
  );
}
