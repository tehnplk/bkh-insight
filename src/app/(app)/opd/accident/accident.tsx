"use client";

import { useCallback, useEffect, useState } from "react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { copyable } from "@/components/copy-button/copy-button";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DateRangeFilter, useDateRange } from "@/components/date-range-filter/date-range-filter";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { PatientName } from "@/components/patient-name/patient-name";
import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { Panel, btn, focusRing, num } from "@/app/(app)/fund/_components/ui";
import { failText, HOST, RESULT_LABEL, type CasePage, type CaseRow, type MissingV, type RunLog, type ScheduleResponse, type SendReply } from "@/app/api/opd/accident/accident";
import { primary, thaiTime } from "../wait-board/shared";
import { SCHEDULE_API, ScheduleBar } from "./schedule-bar";

const API = "/api/opd/accident";
const POLL_MS = 10_000;
const TONE = { sent: "text-success", failed: "text-danger", skipped: "text-warning" };
const dash = <span className="text-muted">–</span>;
const nowrap = "whitespace-nowrap tabular-nums";

function ResultCell({ row }: { row: CaseRow }) {
  const { last } = row;
  return (
    <div className="max-w-[48ch] min-w-40">
      {last ? (
        <p>
          <span className={`font-medium ${TONE[last.result]}`}>{RESULT_LABEL[last.result]}</span>
          <span className="text-muted tabular-nums">{last.result === "failed" && ` ${failText(last)}`} · {thaiTime(last.sent_at)}</span>
        </p>
      ) : (
        <p className="text-muted">{RESULT_LABEL.none}</p>
      )}
      {last?.message && <p className="wrap-anywhere text-muted">{last.message}</p>}
      {row.missing.length > 0 && last?.result !== "skipped" && <p className="text-warning">จะข้าม: ไม่มี{row.missing.join(", ")}</p>}
      {row.overwritten_by && <p className="text-warning tabular-nums">ถูก VN {row.overwritten_by} เขียนทับ</p>}
    </div>
  );
}

const col = gridColumnHelper<CaseRow>();
const COLUMNS = col.columns([
  col.accessor("visit_date", { header: "วันเวลา", cell: ({ row: { original: r } }) => `${formatThaiDate(r.visit_date)} ${r.visit_time?.slice(0, 5) ?? ""}`, meta: { className: nowrap } }),
  col.accessor("vn", { header: "VN", meta: { className: nowrap } }),
  col.accessor("hn", { header: "HN", meta: { className: nowrap } }),
  col.accessor("patient_name", {
    header: "ชื่อ-สกุล",
    cell: ({ row: { original: r } }) => <PatientName name={r.patient_name} sexAge={[r.sex, r.age !== null && `${r.age}ปี`].filter(Boolean).join(" ")} />,
    meta: { className: "whitespace-nowrap" },
  }),
  col.accessor("triage", { header: "Triage", cell: (c) => c.getValue() || dash, meta: { className: "whitespace-nowrap", filter: true } }),
  col.accessor("status", { header: "สถานะ", cell: (c) => c.getValue() || dash, meta: { className: "whitespace-nowrap", filter: true } }),
  col.accessor("pdx", { header: "PDx", cell: (c) => c.getValue() || dash, meta: { className: "min-w-48" } }),
  col.accessor("alcohol", { header: "แอลกอฮอล์", enableSorting: false, cell: (c) => c.getValue(), meta: { className: num } }),
  col.display({ id: "result", header: "ผลส่งล่าสุด", cell: (c) => <ResultCell row={c.row.original} />, meta: { filter: { format: (v) => RESULT_LABEL[v as keyof typeof RESULT_LABEL] ?? v } } }),
]);

type Summary = CasePage["summary"];
type Result = { tone: "success" | "warning" | "danger"; text: string };

async function send({ start, end }: Summary): Promise<Result> {
  const lost: Result = { tone: "warning", text: "ไม่ได้รับคำตอบจากระบบ รอบนี้อาจยังทำงานอยู่ ดูผลในประวัติรอบส่ง" };
  try {
    const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start, end }) });
    const body = (await res.json().catch(() => null)) as (Partial<SendReply> & { error?: string }) | null;
    if (body?.error) return { tone: "danger", text: body.error };
    if (!res.ok || !body?.status) return lost;
    const { status, message, total_n, sent_n = 0, failed_n = 0, skipped_n = 0 } = body;
    const text = [total_n != null && `ส่งสำเร็จ ${formatCount(sent_n)} จาก ${formatCount(total_n)} ราย`, failed_n && `ไม่สำเร็จ ${formatCount(failed_n)}`, skipped_n && `ข้าม ${formatCount(skipped_n)}`, message].filter(Boolean).join(" · ");
    return { tone: status !== "done" ? "danger" : failed_n || skipped_n || message ? "warning" : "success", text };
  } catch {
    return lost;
  }
}

function SendForm({ summary: s, sending, onSend, onClose }: { summary: Summary; sending: boolean; onSend: () => void; onClose: () => void }) {
  const n = s.total - s.missing;
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 tabular-nums [&_dt]:text-muted">
        <dt>วันรับบริการ</dt>
        <dd>{formatThaiDate(s.start)} ถึง {formatThaiDate(s.end)}</dd>
        <dt>ส่ง</dt>
        <dd className="font-medium">{formatCount(n)} ราย</dd>
        {s.missing > 0 && (
          <>
            <dt>ข้าม</dt>
            <dd>{formatCount(s.missing)} ราย ขาดช่องบังคับ</dd>
          </>
        )}
        {s.overwritten > 0 && (
          <>
            <dt>ถูกเขียนทับ</dt>
            <dd>{formatCount(s.overwritten)} ราย คนเดียวกันมีหลาย visit ในวันเดียว สสจ. เก็บเฉพาะ visit สุดท้าย</dd>
          </>
        )}
        <dt>ปลายทาง</dt>
        <dd>{HOST}</dd>
      </dl>
      <AuthNotice tone="warning">ปลายทางเป็นระบบจริงของ สสจ.พิษณุโลก ข้อมูลที่ส่งมีชื่อ เลขบัตรประชาชน ที่อยู่ และอาการ ระบบนี้ถอนข้อมูลที่ส่งแล้วไม่ได้ และจะแจ้งจำนวนของช่วงวันที่นี้เท่านั้น</AuthNotice>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={btn} onClick={onClose}>{sending ? "ปิดหน้าต่าง" : "ยกเลิก"}</button>
        <button type="button" className={primary} disabled={sending} onClick={onSend}>{sending ? "กำลังส่ง…" : `ส่ง ${formatCount(n)} ราย`}</button>
      </div>
    </div>
  );
}

const STATUS: Record<RunLog["status"], { label: string; tone: string }> = {
  done: { label: "ครบทุกราย", tone: "text-success" },
  stopped: { label: "หยุดก่อนครบ", tone: "text-danger" },
  error: { label: "ไม่ได้ส่ง", tone: "text-danger" },
  pending: { label: "หยุดกลางทาง ไม่มีผล", tone: "text-warning" },
};
const statusOf = (r: RunLog) =>
  r.running ? { label: "กำลังส่ง", tone: "text-foreground" } : r.status === "done" && r.failed_n + r.skipped_n > 0 ? { label: "จบรอบ มีรายที่ไม่สำเร็จหรือข้าม", tone: "text-warning" } : STATUS[r.status];
const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
const td = "px-3 py-2 align-top";

function Runs({ runs }: { runs: RunLog[] }) {
  if (!runs.length) return <p className="text-sm text-muted">ยังไม่มีรอบส่ง</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full text-sm">
        <caption className="sr-only">รอบส่งล่าสุด</caption>
        <thead className="text-muted">
          <tr>
            <th scope="col" className={th}>เวลาเริ่ม</th>
            <th scope="col" className={th}>ผู้ส่ง</th>
            <th scope="col" className={th}>วันรับบริการ</th>
            <th scope="col" className={`${th} text-right`}>ผู้บาดเจ็บ</th>
            <th scope="col" className={`${th} text-right`}>สำเร็จ</th>
            <th scope="col" className={`${th} text-right`}>ไม่สำเร็จ</th>
            <th scope="col" className={`${th} text-right`}>ข้าม</th>
            <th scope="col" className={th}>แจ้งจำนวน</th>
            <th scope="col" className={th}>ผล</th>
            <th scope="col" className={th}>รายละเอียด</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id} className="border-t border-line">
              <td className={`${td} ${nowrap}`}>{thaiTime(r.started_at)}</td>
              <td className={td}>{r.sent_by}</td>
              <td className={`${td} ${nowrap}`}>{formatThaiDate(r.start_date)} ถึง {formatThaiDate(r.end_date)}</td>
              <td className={`${td} ${num}`}>{r.total_n === null ? dash : formatCount(r.total_n)}</td>
              <td className={`${td} ${num}`}>{formatCount(r.sent_n)}</td>
              <td className={`${td} ${num}`}>{formatCount(r.failed_n)}</td>
              <td className={`${td} ${num}`}>{formatCount(r.skipped_n)}</td>
              <td className={`${td} whitespace-nowrap`}>{r.sync_ok === null ? dash : r.sync_ok ? "แล้ว" : <span className="text-danger">ไม่สำเร็จ</span>}</td>
              <td className={`${td} font-medium whitespace-nowrap ${statusOf(r).tone}`}>{statusOf(r).label}</td>
              <td className={`${td} max-w-[48ch] min-w-60 text-xs text-muted`}>
                {r.message && <p className="wrap-anywhere">{r.message}</p>}
                {r.problems.length > 0 && (
                  <details>
                    <summary className={`cursor-pointer rounded text-foreground ${focusRing}`}>
                      VN ที่ไม่สำเร็จหรือข้าม{r.failed_n + r.skipped_n > r.problems.length ? ` ${r.problems.length} รายแรก` : ""}
                    </summary>
                    <ul className="mt-1 max-h-60 space-y-1 overflow-y-auto">
                      {r.problems.map((p) => (
                        <li key={p.vn} className="wrap-anywhere tabular-nums">
                          {p.vn} ({formatThaiDate(p.visit_date)}) {[p.result === "failed" ? failText(p) : RESULT_LABEL.skipped, p.message].filter(Boolean).join(" · ")}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {!r.message && !r.problems.length && dash}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MissingVTable({ rows }: { rows: MissingV[] }) {
  return (
    <div className="space-y-4 text-sm">
      <AuthNotice tone="warning">ER ลงว่าเป็นอุบัติเหตุการขนส่ง แต่ไม่มีรหัส V รายเหล่านี้จะไม่ถูกส่งให้ สสจ. จนกว่าจะลงรหัส V ใน HOSxP และรายการนี้ไม่รวมรายที่ ER ไม่ได้ลงประเภทอุบัติเหตุนี้</AuthNotice>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full">
          <caption className="sr-only">ER ลงอุบัติเหตุการขนส่ง แต่ไม่มีรหัส V</caption>
          <thead className="text-muted">
            <tr>
              {["วันเวลา", "VN", "HN", "ชื่อ-สกุล", "อาการสำคัญ", "รหัสโรคที่ลงแล้ว", "สถานะ"].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.vn} className="border-t border-line">
                <td className={`${td} ${nowrap}`}>{formatThaiDate(r.visit_date)} {r.visit_time?.slice(0, 5)}</td>
                <td className={`${td} ${nowrap}`}>{copyable(r.vn, "VN")}</td>
                <td className={`${td} ${nowrap}`}>{copyable(r.hn, "HN")}</td>
                <td className={`${td} whitespace-nowrap`}>{r.patient_name || dash}</td>
                <td className={`${td} min-w-48 wrap-anywhere`}>{r.cc?.trim() || dash}</td>
                <td className={`${td} min-w-32`}>{r.dx_list || dash}</td>
                <td className={`${td} whitespace-nowrap`}>{r.status || dash}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const renderFooter = () => (
  <ul className="list-disc space-y-1 pl-4 text-xs text-muted">
    <li>แอลกอฮอล์ 1 = ดื่ม ส่วน 0 รวมไม่ดื่ม ไม่ทราบ และไม่ได้บันทึก</li>
    <li>visit ที่รหัส V ถูกลบหลังส่งจะหายจากตารางนี้ แต่ข้อมูลที่ส่งแล้วยังอยู่ที่ สสจ.</li>
  </ul>
);

export function Accident() {
  const range = useDateRange();
  // ไม่ใช้ useJson: ค่าเดิมต้องแสดงอยู่ระหว่างโหลดซ้ำทุก 10 วินาที
  const [schedule, setSchedule] = useState<{ data?: ScheduleResponse; error?: string }>({});
  const [confirm, setConfirm] = useState<Summary | null>(null);
  const [noV, setNoV] = useState<MissingV[] | null>(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [version, setVersion] = useState(0); // เพิ่ม = ตารางโหลดใหม่
  const running = sending || !!schedule.data?.runs.some((r) => r.running);

  const loadSchedule = useCallback(async () => {
    const res = await fetch(SCHEDULE_API).catch(() => null);
    const body = await res?.json().catch(() => null);
    if (res?.ok && body) setSchedule({ data: body });
    else setSchedule((s) => ({ ...s, error: body?.error ?? "โหลดการตั้งส่งอัตโนมัติไม่สำเร็จ" }));
    return res?.ok ? (body as ScheduleResponse) : null;
  }, []);

  useEffect(() => {
    const first = setTimeout(loadSchedule);
    return () => clearTimeout(first);
  }, [loadSchedule]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      const data = await loadSchedule();
      if (data && !data.runs.some((r) => r.running)) setVersion((v) => v + 1); // จบรอบแล้ว
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, loadSchedule]);

  async function onSend(summary: Summary) {
    setSending(true);
    setResult(null);
    setResult(await send(summary));
    setSending(false);
    setConfirm(null);
    setVersion((v) => v + 1);
    loadSchedule();
  }

  const renderSummary = ({ summary: s }: CasePage) => {
    const reason = s.send?.reason;
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="text-muted tabular-nums">
          ผู้บาดเจ็บ <span className="font-semibold text-foreground">{formatCount(s.total)}</span> ราย
          {s.missing > 0 && <span className="text-warning"> · ขาดช่องบังคับ {formatCount(s.missing)} ราย จะไม่ส่ง</span>}
          {s.overwritten > 0 && <span className="text-warning"> · {formatCount(s.overwritten)} รายจะถูก visit หลังของคนเดียวกันในวันเดียวกันเขียนทับที่ สสจ.</span>}
        </p>
        {s.missing_v === null && <p className="text-danger">ตรวจรายที่ยังไม่มีรหัส V ไม่สำเร็จ</p>}
        {!!s.missing_v?.length && (
          <button
            type="button"
            aria-haspopup="dialog"
            className={`inline-flex h-9 items-center rounded-md border border-warning-line bg-warning-soft px-3 text-sm font-medium text-warning tabular-nums hover:underline ${focusRing}`}
            onClick={() => setNoV(s.missing_v)}
          >
            ยังไม่มีรหัส V ({formatCount(s.missing_v.length)})
          </button>
        )}
        {s.send && (
          <button type="button" className={primary} disabled={!!reason || running} aria-describedby={reason ? "accident-reason" : undefined} onClick={() => setConfirm(s)}>
            {running ? "กำลังส่ง…" : "ส่งให้ สสจ."}
          </button>
        )}
        {(reason ?? s.history_error) && <p id="accident-reason" className={reason ? "text-muted" : "text-danger"}>{reason ?? s.history_error}</p>}
      </div>
    );
  };

  return (
    <>
      <ScheduleBar data={schedule.data} error={schedule.error} retry={loadSchedule} />
      <div className="mt-6 space-y-8">
        {result && <AuthNotice tone={result.tone}><span className="min-w-0 wrap-anywhere">{result.text}</span></AuthNotice>}
        <DataGrid<CaseRow, CasePage>
          key={version}
          endpoint={API}
          columns={COLUMNS}
          getRowId={(r) => r.vn}
          params={range}
          toolbar={<DateRangeFilter labels={{ start: "วันรับบริการ ตั้งแต่" }} />}
          renderSummary={renderSummary}
          renderFooter={renderFooter}
          exportPlacement="summary"
        />
        {schedule.data && !schedule.data.error && (
          <Panel title="ประวัติรอบส่ง">
            <Runs runs={schedule.data.runs} />
          </Panel>
        )}
      </div>

      <DetailModal open={!!confirm} onClose={() => setConfirm(null)} title="ส่งผู้บาดเจ็บให้ สสจ.พิษณุโลก">
        {confirm && <SendForm summary={confirm} sending={sending} onSend={() => onSend(confirm)} onClose={() => setConfirm(null)} />}
      </DetailModal>
      <DetailModal open={!!noV} onClose={() => setNoV(null)} title="ER ลงอุบัติเหตุการขนส่ง แต่ไม่มีรหัส V" size="medium">
        {noV && <MissingVTable rows={noV} />}
      </DetailModal>
    </>
  );
}
