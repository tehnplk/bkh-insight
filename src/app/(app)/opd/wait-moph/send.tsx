"use client";

import { useId, useState } from "react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { Panel, btn, focusRing, num } from "@/app/(app)/fund/_components/ui";
import { maybeReceived, type MophSend, type SendReply, type SendStatus, type WaitMophResponse } from "@/app/api/opd/wait-moph/moph";
import { primary, thaiTime } from "../wait-board/shared";

const STATUS: Record<SendStatus, { label: string; tone: string }> = {
  sent: { label: "รับครบ", tone: "text-success" },
  partial: { label: "รับบางส่วน", tone: "text-warning" },
  rejected: { label: "ไม่มีรายที่ยืนยันว่ารับ", tone: "text-danger" },
  unknown: { label: "ไม่ทราบผลทั้งหมด", tone: "text-warning" },
  pending: { label: "ยังไม่มีผล", tone: "text-warning" },
};
const scopeText = (h: MophSend) => (h.scope === "single" ? `VN ${h.vn}` : "ทั้งวัน");

export type Result = { tone: "success" | "danger" | "warning"; text: string };

/** ส่งตามที่เห็นในหน้า ; vn ไม่มี = ทั้งวัน */
export async function sendMoph(data: WaitMophResponse, vn?: string): Promise<Result> {
  const day = `ข้อมูลวันที่ ${formatThaiDate(data.date)}${vn ? ` VN ${vn}` : ""}`;
  const fingerprint = vn ? data.visit_fingerprints[data.data.findIndex((v) => v.vn === vn)] : data.fingerprint;
  const lost: Result = { tone: "warning", text: `${day}: ไม่ได้รับคำตอบจากระบบ ไม่ทราบว่าส่งแล้วหรือไม่ ตรวจประวัติการส่งก่อนส่งซ้ำ` };
  try {
    const res = await fetch("/api/opd/wait-moph", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date: data.date, vn, fingerprint, seen: data.history?.[0]?.id ?? null }),
    });
    const body = (await res.json().catch(() => null)) as (Partial<SendReply> & { error?: string }) | null;
    if (body?.error) return { tone: "danger", text: `${day}: ${body.error}` };
    if (!res.ok || !body?.status) return lost;
    const { status, message, accepted_n = 0, visits_n = 0, logged } = body;
    const why = message ? ` (${message})` : "";
    const note = logged ? "" : " ; บันทึกผลลงประวัติไม่สำเร็จ จดผลนี้ไว้ก่อนออกจากหน้า";
    const count = `ส่วนกลางยืนยันรับ ${formatCount(accepted_n)} จาก ${formatCount(visits_n)} visit`;
    if (status === "sent") return { tone: "success", text: `${day}: ${count}${note}` };
    if (status === "partial") return { tone: "warning", text: `${day}: ${count}${why} ดู VN ที่ไม่รับในประวัติการส่ง${note}` };
    if (status === "unknown") return { tone: "warning", text: `${day}: ไม่ทราบผลทั้งหมด ${count}${why} รายที่เหลือส่วนกลางอาจรับแล้ว ตรวจกับส่วนกลางก่อนส่งซ้ำ${note}` };
    return { tone: "danger", text: `${day}: ${count}${why}${note}` };
  } catch {
    return lost;
  }
}

const check = `mt-px size-4 shrink-0 accent-accent ${focusRing}`;

export function SendForm({ data, sending, onSend, onClose }: { data: WaitMophResponse; sending: boolean; onSend: (vn?: string) => void; onClose: () => void }) {
  const id = useId();
  const [single, setSingle] = useState(true);
  const [text, setText] = useState("");
  const [off, setOff] = useState(false);
  const [again, setAgain] = useState(false);
  const vn = text.trim();
  const visit = data.data.find((v) => v.vn === vn);
  const history = data.history ?? [];
  const resend = history.some(maybeReceived);
  const n = single ? 1 : data.visits;
  const ready = off && (again || !resend) && (!single || !!visit);

  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !sending) onSend(single ? vn : undefined);
      }}
    >
      <fieldset disabled={sending} className="space-y-2">
        <legend className="sr-only">ขอบเขตที่ส่ง</legend>
        <label className="flex items-start gap-2">
          <input type="radio" name={`${id}-scope`} checked={single} onChange={() => setSingle(true)} className={check} />
          ทดลองส่ง 1 visit
        </label>
        {single && (
          <div className="ml-6">
            <label className="flex flex-wrap items-center gap-2">
              VN
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                list={`${id}-vns`}
                value={text}
                onChange={(e) => setText(e.target.value)}
                aria-invalid={!!vn && !visit}
                aria-describedby={`${id}-visit`}
                className={`h-9 w-44 rounded-md border bg-surface px-3 tabular-nums ${vn && !visit ? "border-danger-line" : "border-line"} ${focusRing}`}
              />
            </label>
            <datalist id={`${id}-vns`}>
              {data.data.map((v) => (
                <option key={v.vn} value={v.vn} />
              ))}
            </datalist>
            <p id={`${id}-visit`} role="status" className={`mt-1 ${vn && !visit ? "text-danger" : "text-muted"}`}>
              {visit
                ? `clinic_code ${visit.clinic_code ?? "–"} · ${formatCount(visit.opd_visit_timestamp.length)} ขั้นตอน · ${formatCount(visit.diagnosis_opd.length)} รหัสโรค`
                : vn && "ไม่พบ VN นี้ในวันรับบริการที่เลือก"}
            </p>
          </div>
        )}
        <label className="flex items-start gap-2">
          <input type="radio" name={`${id}-scope`} checked={!single} onChange={() => setSingle(false)} className={check} />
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
                  {thaiTime(h.sent_at)} · {scopeText(h)} · รับ {formatCount(h.accepted_n)}/{formatCount(h.visits_n)} · <span className={STATUS[h.status].tone}>{STATUS[h.status].label}</span>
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
            วันที่นี้เคยส่งแล้ว ยืนยันส่งซ้ำ แม้ยังไม่ทราบว่าส่วนกลางจะทับข้อมูลเดิมหรือเก็บซ้ำ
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

const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
const td = "px-3 py-2 align-top";

export function SendHistory({ date, history }: { date: string; history: MophSend[] }) {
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
                  <td className={`${td} font-medium whitespace-nowrap ${STATUS[h.status].tone}`}>{STATUS[h.status].label}</td>
                  <td className={`${td} max-w-[48ch] min-w-60 text-xs text-muted`}>
                    {h.message && <p className="wrap-anywhere">{h.message}</p>}
                    {h.failed.length > 0 && (
                      <details>
                        <summary className={`cursor-pointer rounded text-foreground ${focusRing}`}>VN ที่ไม่ยืนยันว่ารับ {formatCount(h.failed.length)} ราย</summary>
                        <ul className="mt-1 max-h-60 space-y-1 overflow-y-auto">
                          {h.failed.map((f) => (
                            <li key={f.vn} className="wrap-anywhere">
                              <span className="text-foreground tabular-nums">{f.vn}</span>
                              {f.status && ` · ${f.status}`}
                              {f.message && ` · ${f.message}`}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {!h.message && !h.failed.length && "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
