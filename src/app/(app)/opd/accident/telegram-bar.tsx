"use client";

import { useState } from "react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { btn, focusRing, useJson } from "@/app/(app)/fund/_components/ui";
import type { TelegramLog, TelegramReply, TelegramResponse } from "@/app/api/opd/accident/telegram/message";
import { primary, saveSettings, thaiTime } from "../wait-board/shared";

// สรุปเข้ากลุ่ม Telegram 06:00 และ 18:00 น.: บรรทัดสถานะ (ทุกคนเห็น) กับ modal ตั้งค่าและส่งเอง (admin)

const API = "/api/opd/accident/telegram";
type Notice = { tone: "success" | "warning" | "danger"; text: string };

async function sendNow(): Promise<Notice> {
  const lost: Notice = { tone: "warning", text: "ไม่ได้รับคำตอบจากระบบ ข้อความอาจส่งแล้ว ดูในกลุ่มก่อนส่งซ้ำ" };
  try {
    const res = await fetch(API, { method: "POST" });
    const body = (await res.json().catch(() => null)) as (Partial<TelegramReply> & { error?: string }) | null;
    if (body?.error) return { tone: "danger", text: body.error };
    if (!body?.status) return lost;
    return body.status === "sent" ? { tone: "success", text: "ส่งเข้ากลุ่มแล้ว" } : { tone: "danger", text: `ไม่สำเร็จ: ${body.message}` };
  } catch {
    return lost;
  }
}

function Form({ data, onSaved, onSent }: { data: TelegramResponse; onSaved: () => void; onSent: () => void }) {
  const [enabled, setEnabled] = useState(!!data.enabled);
  const [busy, setBusy] = useState<"save" | "send" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const { data: fresh, error, loading } = useJson<TelegramResponse>(`${API}?preview=1`);
  const preview = fresh?.preview;
  const text = preview && "text" in preview ? preview.text : null;
  const blocked = data.target_error;

  async function save() {
    setBusy("save");
    const r = await saveSettings(API, { enabled });
    setBusy(null);
    if (r.ok) onSaved();
    else setNotice({ tone: "danger", text: r.error });
  }

  async function send() {
    setBusy("send");
    setNotice(null);
    setNotice(await sendNow());
    setBusy(null);
    onSent();
  }

  return (
    <div className="space-y-4 text-sm">
      {notice && <AuthNotice tone={notice.tone}><span className="min-w-0 wrap-anywhere">{notice.text}</span></AuthNotice>}
      {blocked && <AuthNotice tone="warning">ส่งไม่ได้: {blocked}</AuthNotice>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-start gap-2 font-medium">
          <input type="checkbox" checked={enabled} disabled={!!busy || (!!blocked && !enabled)} onChange={(e) => setEnabled(e.target.checked)} className={`mt-px size-4 shrink-0 accent-accent ${focusRing}`} />
          ส่งอัตโนมัติทุกวัน 06:00 และ 18:00 น.
        </label>
        <button type="button" className={primary} disabled={!!busy || enabled === data.enabled} onClick={save}>{busy === "save" ? "กำลังบันทึก…" : "บันทึก"}</button>
      </div>
      <section className="space-y-2">
        <h3 className="font-medium">ข้อความ ณ ตอนนี้</h3>
        {text !== null ? (
          <div role="region" aria-label="ข้อความ ณ ตอนนี้" tabIndex={0} className={`max-h-96 overflow-y-auto rounded-md border border-line bg-surface-sunken p-3 whitespace-pre-wrap wrap-anywhere tabular-nums ${focusRing}`}>
            {text}
          </div>
        ) : loading ? (
          <p role="status" className="text-muted">กำลังโหลด…</p>
        ) : (
          <p role="alert" className="text-danger">{error ?? (preview && "error" in preview ? preview.error : "โหลดข้อความไม่สำเร็จ")}</p>
        )}
      </section>
      <div className="flex justify-end">
        <button type="button" className={`${btn} disabled:cursor-not-allowed disabled:opacity-50`} disabled={!!busy || !!blocked || text === null} onClick={send}>{busy === "send" ? "กำลังส่ง…" : "ส่งตอนนี้"}</button>
      </div>
    </div>
  );
}

function Last({ log: l }: { log: TelegramLog }) {
  return (
    <span className="wrap-anywhere text-muted tabular-nums">
      {` · ล่าสุด ${thaiTime(l.started_at)} `}
      {l.status === "sent" ? <span className="text-success">สำเร็จ</span> : l.status === "pending" ? "ยังไม่มีผล" : <span className="text-danger">ไม่สำเร็จ: {l.message}</span>}
      {l.retry_at && ` · จะลองใหม่ ${thaiTime(l.retry_at)}`}
    </span>
  );
}

export function TelegramBar() {
  const { data, error, retry } = useJson<TelegramResponse>(API);
  const [form, setForm] = useState<TelegramResponse | null>(null); // ค่าตอนเปิด modal ; ไม่หายระหว่างแถบโหลดใหม่
  const problem = error ?? data?.error;

  return (
    <div className="mt-2 border-t border-line pt-2">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p role="status" className="min-w-0">
          <span className="text-muted">Telegram </span>
          {problem ? (
            <span className="text-danger">{problem}</span>
          ) : !data ? (
            <span className="text-muted">กำลังโหลด…</span>
          ) : !data.enabled ? (
            <span className="font-medium">ปิด</span>
          ) : data.next ? (
            <>ครั้งถัดไป <span className="font-medium text-success tabular-nums">{thaiTime(data.next)}</span></>
          ) : (
            <span className="font-medium">ไม่มีรอบถัดไป</span>
          )}
          {data?.logs[0] && <Last log={data.logs[0]} />}
        </p>
        {data?.can_edit && data.enabled !== null && (
          <button type="button" aria-haspopup="dialog" className={btn} onClick={() => setForm(data)}>ตั้งส่ง Telegram</button>
        )}
      </div>
      {data?.enabled && data.target_error && <p className="mt-1 text-warning">จะยังไม่ส่ง: {data.target_error}</p>}

      <DetailModal open={!!form} onClose={() => setForm(null)} title="ส่งสรุปเข้ากลุ่ม Telegram">
        {form && (
          <Form
            data={form}
            onSaved={() => {
              setForm(null);
              retry();
            }}
            onSent={retry}
          />
        )}
      </DetailModal>
    </div>
  );
}
