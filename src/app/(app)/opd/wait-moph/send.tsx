"use client";

import { useId, useState } from "react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { CopyButton, copyable } from "@/components/copy-button/copy-button";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { Notice, Panel, Skeleton, btn, focusRing, num, useJson } from "@/app/(app)/fund/_components/ui";
import { maybeReceived, type MophSend, type MophVisit, type SendReply, type SendScope, type SendStatus, type WaitMophResponse } from "@/app/api/opd/wait-moph/moph";
import { primary, thaiTime } from "../wait-board/shared";

const STATUS: Record<SendStatus, { label: string; tone: string }> = {
  sent: { label: "รับครบ", tone: "text-success" },
  partial: { label: "รับบางส่วน", tone: "text-warning" },
  rejected: { label: "ไม่มีรายที่ยืนยันว่ารับ", tone: "text-danger" },
  unknown: { label: "ไม่ทราบผลทั้งหมด", tone: "text-warning" },
  pending: { label: "ยังไม่มีผล", tone: "text-warning" },
};
const SCOPE: Record<SendScope, string> = { all: "ทั้งวัน", single: "1 visit", rest: "เฉพาะที่เหลือ" };
const scopeText = (h: MophSend) => (h.scope === "single" ? `VN ${h.vn}` : SCOPE[h.scope]);
const statusOf = (h: MophSend) => (h.running ? { label: `กำลังส่ง ${formatCount(h.chunks_done)}/${formatCount(h.chunks_n)} ชุด`, tone: "text-foreground" } : STATUS[h.status]);

export type Result = { tone: "success" | "danger" | "warning"; text: string };

/** ส่งตามที่เห็นในหน้า ; vn เฉพาะ scope single */
export async function sendMoph(data: WaitMophResponse, scope: SendScope, vn?: string): Promise<Result> {
  const day = `ข้อมูลวันที่ ${formatThaiDate(data.date)}${scope === "single" ? ` VN ${vn}` : scope === "rest" ? " เฉพาะที่เหลือ" : ""}`;
  const fingerprint = scope === "single" ? data.visit_fingerprints[data.data.findIndex((v) => v.vn === vn)] : scope === "rest" ? data.send?.rest?.fingerprint : data.fingerprint;
  const lost: Result = { tone: "warning", text: `${day}: ไม่ได้รับคำตอบจากระบบ ไม่ทราบว่าส่งแล้วหรือไม่ ดูความคืบหน้าและผลในประวัติการส่งก่อนส่งซ้ำ` };
  try {
    const res = await fetch("/api/opd/wait-moph", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date: data.date, scope, vn, fingerprint, seen: data.history?.[0]?.id ?? null }),
    });
    const body = (await res.json().catch(() => null)) as (Partial<SendReply> & { error?: string }) | null;
    if (body?.error) return { tone: "danger", text: `${day}: ${body.error}` };
    if (!res.ok || !body?.status) return lost;
    const { status, message, accepted_n = 0, rejected_n = 0, visits_n = 0, logged } = body;
    const why = message ? ` (${message})` : "";
    const note = logged ? "" : " ; บันทึกผลลงประวัติไม่สำเร็จ จดผลนี้ไว้ก่อนออกจากหน้า";
    const count = `ส่วนกลางยืนยันรับ ${formatCount(accepted_n)} จาก ${formatCount(visits_n)} visit`;
    if (status === "sent") return { tone: "success", text: `${day}: ${count}${note}` };
    if (status === "partial") return { tone: "warning", text: `${day}: ${count}${why}${rejected_n ? " ดู VN ที่ไม่รับในประวัติการส่ง" : ""}${note}` };
    if (status === "unknown") return { tone: "warning", text: `${day}: ไม่ทราบผลทั้งหมด ${count}${why} รายที่เหลือส่วนกลางอาจรับแล้ว ${accepted_n || scope === "rest" ? 'ส่งต่อได้ด้วย "ส่งเฉพาะที่เหลือ"' : "ตรวจกับส่วนกลางก่อนส่งซ้ำ"}${note}` };
    return { tone: "danger", text: `${day}: ${count}${why}${note}` };
  } catch {
    return lost;
  }
}

const check = `mt-px size-4 shrink-0 accent-accent ${focusRing}`;

/** ช่องพิมพ์หรือเลือก VN จาก vns ; describedBy = id ของข้อความผลใต้ช่อง */
function VnInput({ value, vns, onChange, describedBy }: { value: string; vns: string[]; onChange: (vn: string) => void; describedBy: string }) {
  const id = useId();
  const bad = !!value.trim() && !vns.includes(value.trim());
  return (
    <>
      <label className="flex flex-wrap items-center gap-2">
        VN
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          list={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={bad}
          aria-describedby={describedBy}
          className={`h-9 w-44 rounded-md border bg-surface px-3 tabular-nums ${bad ? "border-danger-line" : "border-line"} ${focusRing}`}
        />
      </label>
      <datalist id={id}>
        {vns.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
    </>
  );
}

export function SendForm({ data, sending, onSend, onClose }: { data: WaitMophResponse; sending: boolean; onSend: (scope: SendScope, vn?: string) => void; onClose: () => void }) {
  const id = useId();
  const rest = data.send?.rest;
  const [scope, setScope] = useState<SendScope>(rest?.visits ? "rest" : "single");
  const [text, setText] = useState("");
  const [off, setOff] = useState(false);
  const [again, setAgain] = useState(false);
  const vn = text.trim();
  const visit = data.data.find((v) => v.vn === vn);
  const history = data.history ?? [];
  const resend = history.some(maybeReceived);
  const single = scope === "single";
  const n = single ? 1 : scope === "rest" ? (rest?.visits ?? 0) : data.visits;
  const ready = off && (again || !resend) && (!single || !!visit);
  const pick = (s: SendScope) => {
    setScope(s);
    setAgain(false); // ข้อความยืนยันต่างกันตามขอบเขต
  };

  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !sending) onSend(scope, single ? vn : undefined);
      }}
    >
      <fieldset disabled={sending} className="space-y-2">
        <legend className="sr-only">ขอบเขตที่ส่ง</legend>
        {rest?.visits === 0 && <p className="text-success">ทุก visit ของวันนี้ส่วนกลางยืนยันรับแล้วด้วยข้อมูลปัจจุบัน</p>}
        {!!rest?.visits && (
          <label className="flex items-start gap-2">
            <input type="radio" name={`${id}-scope`} checked={scope === "rest"} onChange={() => pick("rest")} className={check} />
            ส่งเฉพาะที่เหลือ {formatCount(rest.visits)} visit (ยังไม่ยืนยันว่ารับ หรือข้อมูลเปลี่ยนหลังส่ง)
          </label>
        )}
        <label className="flex items-start gap-2">
          <input type="radio" name={`${id}-scope`} checked={single} onChange={() => pick("single")} className={check} />
          ทดลองส่ง 1 visit
        </label>
        {single && (
          <div className="ml-6">
            <VnInput value={text} vns={data.data.map((v) => v.vn)} onChange={setText} describedBy={`${id}-visit`} />
            <p id={`${id}-visit`} role="status" className={`mt-1 ${vn && !visit ? "text-danger" : "text-muted"}`}>
              {visit
                ? `clinic_code ${visit.clinic_code ?? "–"} · ${formatCount(visit.opd_visit_timestamp.length)} ขั้นตอน · ${formatCount(visit.diagnosis_opd.length)} รหัสโรค`
                : vn && "ไม่พบ VN นี้ในวันรับบริการที่เลือก"}
            </p>
          </div>
        )}
        <label className="flex items-start gap-2">
          <input type="radio" name={`${id}-scope`} checked={scope === "all"} onChange={() => pick("all")} className={check} />
          ส่งทั้งวัน {formatCount(data.visits)} visit
        </label>
      </fieldset>

      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 [&_dt]:text-muted">
        <dt>วันรับบริการ</dt>
        <dd className="font-medium">{formatThaiDate(data.date, "long")}</dd>
        <dt>จำนวน</dt>
        <dd className="tabular-nums">{formatCount(n)} visit</dd>
        <dt>ปลายทาง</dt>
        <dd className="break-all">{data.send?.target}</dd>
        <dt>ส่งก่อนหน้านี้</dt>
        <dd>
          {!history.length ? (
            "ระบบนี้ยังไม่เคยส่งวันที่นี้"
          ) : (
            <ul className="max-h-40 space-y-1 overflow-y-auto">
              {history.map((h) => (
                <li key={h.id} className="tabular-nums">
                  {thaiTime(h.sent_at)} · {scopeText(h)} · รับ {formatCount(h.accepted_n)}/{formatCount(h.visits_n)} · <span className={statusOf(h).tone}>{statusOf(h).label}</span>
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>

      <AuthNotice tone="warning">ปลายทางเป็นระบบจริงของกระทรวง ไม่มีระบบทดสอบ และระบบนี้ลบหรือเรียกคืนข้อมูลที่ส่งแล้วไม่ได้</AuthNotice>

      <fieldset disabled={sending} className="space-y-2">
        <legend className="sr-only">ยืนยันก่อนส่ง</legend>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={off} onChange={(e) => setOff(e.target.checked)} className={check} />
          <span>
            ปิดการส่งเวลารอคอยของ HIS Connect แล้ว (<code className="font-mono">SEND_SERVICE_TIME=false</code>)
          </span>
        </label>
        {resend && (
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} className={check} />
            {scope === "rest" ? "บาง visit ที่เหลืออาจถึงส่วนกลางแล้ว ยืนยันส่ง" : "วันที่นี้เคยส่งแล้ว ยืนยันส่งซ้ำ"} (VN เดิมจะอัปเดตรายการ visit เดิมที่ส่วนกลาง)
          </label>
        )}
      </fieldset>

      <div className="flex justify-end gap-2">
        <button type="button" className={btn} onClick={onClose}>{sending ? "ปิด" : "ยกเลิก"}</button>
        <button type="submit" className={primary} disabled={!ready || sending}>
          {sending ? "กำลังส่ง…" : `ส่ง ${formatCount(n)} visit เข้าส่วนกลาง`}
        </button>
      </div>
    </form>
  );
}

const payloadUrl = (h: MophSend) => `/api/opd/wait-moph/payload?id=${h.id}`;
const LoadError = ({ error, retry }: { error: string; retry: () => void }) => (
  <div role="alert">
    <Notice title="โหลด JSON ไม่สำเร็จ" detail={error} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
  </div>
);

function VisitJson({ send, vn }: { send: MophSend; vn: string }) {
  const { data, error, retry } = useJson<{ visit: MophVisit }>(`${payloadUrl(send)}&vn=${vn}`);
  if (error) return <LoadError error={error} retry={retry} />;
  if (!data) return <Skeleton rows={12} />;
  const json = JSON.stringify(data.visit, null, 2);
  const reply = send.failed.find((f) => f.vn === vn);
  return (
    <div className="space-y-4">
      {!reply && send.chunks_done < send.chunks_n && <AuthNotice tone="warning">ครั้งนี้ส่วนกลางไม่ได้ตอบรับทุกชุด VN นี้อาจยังไม่ได้ส่ง</AuthNotice>}
      <section>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium tabular-nums">VN {copyable(vn, " VN")}</h3>
          <span className="flex items-center text-muted">JSON<CopyButton value={json} label=" JSON" /></span>
        </div>
        <pre tabIndex={0} role="region" aria-label={`JSON ของ VN ${vn}`} className={`max-h-[50dvh] overflow-auto rounded-lg border border-line bg-surface-sunken p-4 font-mono text-xs ${focusRing}`}>
          {json}
        </pre>
      </section>
      {reply && (
        <section>
          <h3 className="mb-1 font-medium">คำตอบของส่วนกลาง</h3>
          <p className="wrap-anywhere">{[reply.status, reply.message].filter(Boolean).join(" · ") || "–"}</p>
        </section>
      )}
    </div>
  );
}

/** การส่งหลาย visit: เลือก VN ก่อน */
function DayJson({ send, initial }: { send: MophSend; initial: string }) {
  const id = useId();
  const [text, setText] = useState(initial);
  const { data, error, retry } = useJson<{ vns: string[] }>(payloadUrl(send));
  if (error) return <LoadError error={error} retry={retry} />;
  if (!data) return <Skeleton rows={12} />;
  const vn = text.trim();
  const found = data.vns.includes(vn);
  return (
    <div className="space-y-4">
      <div>
        <VnInput value={text} vns={data.vns} onChange={setText} describedBy={id} />
        <p id={id} role="status" className={`mt-1 ${vn && !found ? "text-danger" : "text-muted"}`}>
          {vn && !found ? "ไม่พบ VN นี้ในการส่งครั้งนี้" : `${formatCount(data.vns.length)} visit ในการส่งครั้งนี้`}
        </p>
      </div>
      {found && <VisitJson key={vn} send={send} vn={vn} />}
    </div>
  );
}

const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
const td = "px-3 py-2 align-top";

export function SendHistory({ date, history }: { date: string; history: MophSend[] }) {
  const [view, setView] = useState<{ send: MophSend; vn: string } | null>(null);
  return (
    <Panel title="ประวัติการส่ง">
      {!history.length ? (
        <p className="text-sm text-muted">ระบบนี้ยังไม่เคยส่งข้อมูลของวันที่นี้</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full text-sm">
            <caption className="sr-only">ประวัติการส่งข้อมูลของ {formatThaiDate(date, "long")} เข้าส่วนกลาง</caption>
            <thead className="text-muted">
              <tr>
                <th scope="col" className={th}>เวลาที่ส่ง</th>
                <th scope="col" className={th}>ผู้ส่ง</th>
                <th scope="col" className={th}>ขอบเขต</th>
                <th scope="col" className={`${th} text-right`}>visit</th>
                <th scope="col" className={`${th} text-right`}>ยืนยันรับ</th>
                <th scope="col" className={`${th} text-right`}>ไม่รับ</th>
                <th scope="col" className={`${th} text-right`}>ไม่มีผล</th>
                <th scope="col" className={th}>ผล</th>
                <th scope="col" className={th}>รายละเอียด</th>
                <th scope="col" className={th}>ข้อมูลที่ส่ง</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id} className="border-t border-line">
                  <td className={`${td} whitespace-nowrap tabular-nums`}>{thaiTime(h.sent_at)}</td>
                  <td className={td}>{h.sent_by}</td>
                  <td className={`${td} whitespace-nowrap tabular-nums`}>{scopeText(h)}</td>
                  <td className={`${td} ${num}`}>{formatCount(h.visits_n)}</td>
                  <td className={`${td} ${num}`}>{formatCount(h.accepted_n)}</td>
                  <td className={`${td} ${num}`}>{formatCount(h.rejected_n)}</td>
                  <td className={`${td} ${num}`}>{formatCount(h.visits_n - h.accepted_n - h.rejected_n)}</td>
                  <td className={`${td} font-medium whitespace-nowrap ${statusOf(h).tone}`}>{statusOf(h).label}</td>
                  <td className={`${td} max-w-[48ch] min-w-60 text-xs text-muted`}>
                    {h.message && <p className="wrap-anywhere">{h.message}</p>}
                    {h.failed.length > 0 && (
                      <details>
                        <summary className={`cursor-pointer rounded text-foreground ${focusRing}`}>VN ที่ไม่ยืนยันว่ารับ {formatCount(h.failed.length)} ราย</summary>
                        <ul className="mt-1 max-h-60 space-y-1 overflow-y-auto">
                          {h.failed.map((f) => (
                            <li key={f.vn} className="wrap-anywhere">
                              {h.has_payload ? (
                                <button type="button" aria-label={`ดู JSON ของ VN ${f.vn}`} onClick={() => setView({ send: h, vn: f.vn })} className={`rounded font-medium text-accent-text tabular-nums hover:underline ${focusRing}`}>
                                  {f.vn}
                                </button>
                              ) : (
                                <span className="text-foreground tabular-nums">{f.vn}</span>
                              )}
                              {f.status && ` · ${f.status}`}
                              {f.message && ` · ${f.message}`}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {!h.message && !h.failed.length && "–"}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {h.has_payload ? (
                      <button type="button" className={btn} aria-label={`ดู JSON ที่ส่งเวลา ${thaiTime(h.sent_at)}`} onClick={() => setView({ send: h, vn: h.vn ?? "" })}>ดู JSON</button>
                    ) : (
                      <span className="text-muted">ไม่ได้เก็บไว้</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <DetailModal open={!!view} onClose={() => setView(null)} title={view && `JSON ${SCOPE[view.send.scope]} ส่ง ${thaiTime(view.send.sent_at)}`} size="medium">
        <div className="text-sm">
          {view && (view.send.scope === "single" ? <VisitJson send={view.send} vn={view.vn} /> : <DayJson send={view.send} initial={view.vn} />)}
        </div>
      </DetailModal>
    </Panel>
  );
}
