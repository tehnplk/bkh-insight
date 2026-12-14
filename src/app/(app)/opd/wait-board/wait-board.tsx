"use client";

import { Fragment, useState, type ReactNode } from "react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { SqlButton } from "@/components/sql-button/sql-button";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { formatCount } from "@/lib/number-format";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { Notice, Panel, Skeleton, btn, num, useJson, useUrlParams } from "@/app/(app)/fund/_components/ui";
import { DAY_SQL } from "@/app/api/opd/wait-board/sql";
import {
  GROUPS, GROUP_LABEL, WAITS, WAIT_LABEL, avgMin, buildBoard, dayBefore, isIsoDate, sendRows, skipFromUrl, summarize, toRecords,
  type Board, type BoardAgg, type Cell, type DepRow, type SendStatus, type Wait, type WaitBoardResponse,
} from "@/app/api/opd/wait-board/wait-board";
import { ScheduleBar } from "./schedule-bar";
import { primary, thaiTime } from "./shared";

const th = "px-3 py-2 text-right font-medium whitespace-nowrap";
const td = `px-3 py-2 align-top ${num}`;
// เส้นแบ่งระหว่างคู่ HOSxP | กระดาน
const pair = "border-l border-line";

const minutes = (n: number | null) => (n === null ? <span className="text-muted">–</span> : formatCount(n));

function TableFrame({ children }: { children: ReactNode }) {
  return <div className="overflow-x-auto rounded-lg border border-line bg-surface">{children}</div>;
}

function WaitCell({ cell, wait, className = "" }: { cell: Cell; wait: Wait; className?: string }) {
  return (
    <td className={`${td} ${className}`}>
      {minutes(avgMin(cell, wait))}
      {cell.patients > 0 && <span className="block text-xs font-normal text-subtle">วัดได้ {formatCount(cell.n[wait])}</span>}
    </td>
  );
}

/* ---------- แผนกที่ส่ง ---------- */

type Dep = { code: string; name: string };
const depsOf = (rows: DepRow[]): Dep[] => [...new Map(rows.map((r) => [r.opd_code, { code: r.opd_code, name: r.opd_name }])).values()];
const depNames = (deps: Dep[]) => deps.map((d) => `${d.code} ${d.name}`).join(", ");

/** ชุดที่จะส่ง = ทุกแผนกของวันหักแผนกที่ไม่ส่ง ; สรุปและกระดานคิดในขอบเขตเดียวกันนี้ */
type Selection = { rows: DepRow[]; deps: Dep[]; skipped: Dep[]; board: Board | null };
function select(data: WaitBoardResponse, skip: string[]): Selection {
  const rows = sendRows(data.rows, skip);
  return {
    rows,
    deps: depsOf(rows),
    skipped: depsOf(data.rows).filter((d) => skip.includes(d.code)),
    board: data.board && buildBoard(data.board, toRecords(rows, data.hospcode, data.date)),
  };
}

/** แก้ `skip` จากค่าล่าสุดใน URL (ไม่ใช่ค่าตอน render) กดติดกันเร็วๆ จึงไม่หาย ; replaceState ไม่ต้องรอ server */
function updateSkip(change: (skip: string[]) => string[]) {
  const sp = new URLSearchParams(window.location.search);
  const next = change(skipFromUrl(sp.get("skip")));
  if (next.length) sp.set("skip", next.join(","));
  else sp.delete("skip");
  const qs = sp.toString();
  window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
}

/* ---------- สรุป 8 กลุ่ม เทียบกระดาน ---------- */

function BoardStatus({ board, error }: { board: Board | null; error: string | null }) {
  if (!board) return <span className="text-danger">โหลดข้อมูลบนกระดานไม่ได้: {error}</span>;
  if (!board.sent_at) return <span className="text-muted">บนกระดานยังไม่มีข้อมูลของแผนกที่เลือก</span>;
  return (
    <span className="text-muted">
      กระดานรับล่าสุด <time dateTime={board.sent_at.replace(" ", "T")}>{thaiTime(board.sent_at)}</time>
      {" · "}
      {board.differs ? <span className="text-warning">ต่างจากชุดนี้ {formatCount(board.differs)} แถว</span> : <span className="text-success">ตรงกับชุดนี้ทุกแถว</span>}
    </span>
  );
}

function SummaryRow({ label, sub, cell, board, strong }: { label: string; sub?: string; cell: Cell; board?: BoardAgg; strong?: boolean }) {
  const has = board && board.patients > 0;
  return (
    <tr className={`border-t border-line ${strong ? "font-semibold" : ""}`}>
      <th scope="row" className={`px-3 py-2 text-left align-top whitespace-nowrap ${strong ? "" : "font-medium"}`}>
        {label}
        {sub && <span className="block text-xs font-normal text-muted">{sub}</span>}
      </th>
      <td className={`${td} ${pair}`}>{formatCount(cell.patients)}</td>
      <td className={`${td} text-muted`}>{board ? formatCount(board.patients) : "–"}</td>
      {WAITS.map((w) => (
        <Fragment key={w}>
          <WaitCell cell={cell} wait={w} className={pair} />
          <td className={`${td} text-muted`}>{minutes(has ? board[w] : null)}</td>
        </Fragment>
      ))}
    </tr>
  );
}

function SummaryTable({ data, sel }: { data: WaitBoardResponse; sel: Selection }) {
  const { board, deps, skipped } = sel;
  const summary = summarize(sel.rows);
  const shown = board?.sent_at ? board : null;
  return (
    <Panel
      title={skipped.length ? `สรุป ${formatCount(deps.length)} จาก ${formatCount(deps.length + skipped.length)} แผนก` : "สรุปทุกแผนก"}
      aside={deps.length > 0 && <p className="text-sm"><BoardStatus board={board} error={data.board_error} /></p>}
    >
      <TableFrame>
        <table className="w-full text-sm">
          <caption className="sr-only">ผู้ป่วยและเวลารอเฉลี่ย (นาที) ต่อกลุ่ม จาก HOSxP เทียบกับกระดานจังหวัด {formatThaiDate(data.date, "long")}</caption>
          <thead className="text-muted">
            <tr>
              <th scope="col" rowSpan={2} className="px-3 py-2 text-left align-bottom font-medium">กลุ่มผู้ป่วย</th>
              <th scope="colgroup" colSpan={2} className={`${pair} px-3 pt-2 text-center font-medium whitespace-nowrap`}>ผู้ป่วย (ราย)</th>
              {WAITS.map((w) => (
                <th key={w} scope="colgroup" colSpan={2} className={`${pair} px-3 pt-2 text-center font-medium whitespace-nowrap`}>{WAIT_LABEL[w]} (นาที)</th>
              ))}
            </tr>
            <tr>
              {["count", ...WAITS].map((k) => (
                <Fragment key={k}>
                  <th scope="col" className={`${th} ${pair}`}>HOSxP</th>
                  <th scope="col" className={th}>กระดาน</th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {GROUPS.map((g) => (
              <SummaryRow key={g} label={g} sub={GROUP_LABEL[g]} cell={summary.groups[g]} board={shown?.groups[g]} />
            ))}
            <SummaryRow label="รวม" cell={summary.total} board={shown?.total} strong />
          </tbody>
        </table>
      </TableFrame>
      <div className="mt-2 space-y-1 text-xs text-muted">
        <p>HOSxP เฉลี่ยจากครั้งที่วัดได้ ส่วนกระดานถ่วงด้วยจำนวนผู้ป่วยทั้งแถว ค่าเฉลี่ยรวมจึงต่างกันได้แม้ข้อมูลตรงกันทุกแถว</p>
        {data.skipped > 0 && <p className="text-warning">ไม่ส่ง {formatCount(data.skipped)} ราย เพราะ visit ไม่มีรหัสแผนก (spclty)</p>}
        {!!board?.extra.length && <p className="text-warning">แผนกบนกระดานที่ไม่อยู่ในชุดนี้ (ส่งแล้วค่าเดิมยังอยู่): {depNames(board.extra)}</p>}
      </div>
    </Panel>
  );
}

/* ---------- แยกแผนก ---------- */

function DepartmentTable({ data, sel }: { data: WaitBoardResponse; sel: Selection }) {
  const all = depsOf(data.rows);
  const on = sel.deps.length;
  const off = new Set(sel.skipped.map((d) => d.code));
  return (
    <Panel
      title="แยกแผนก"
      aside={
        <p role="status" className="text-sm text-muted tabular-nums">
          ส่ง {formatCount(on)} จาก {formatCount(all.length)} แผนก · {formatCount(sel.rows.length)} แถว · ผู้ป่วย {formatCount(summarize(sel.rows).total.patients)} ราย
        </p>
      }
    >
      <TableFrame>
        <table className="w-full text-sm">
          <caption className="sr-only">ผู้ป่วยและเวลารอเฉลี่ย (นาที) ต่อแผนกและกลุ่ม เฉพาะกลุ่มที่มีผู้ป่วย</caption>
          <thead className="text-muted">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label="ส่งทุกแผนก"
                    checked={on === all.length}
                    ref={(el) => {
                      if (el) el.indeterminate = on > 0 && on < all.length;
                    }}
                    // เลือกทั้งหมด = ล้างทั้งรายการ (รวมรหัสที่จำไว้แต่วันนี้ไม่มีผู้ป่วย) กลับเป็นค่าเริ่มต้น
                    onChange={() => updateSkip((skip) => (on === all.length ? [...new Set([...skip, ...all.map((d) => d.code)])] : []))}
                    className="size-4 accent-accent"
                  />
                  แผนก
                </label>
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">กลุ่มผู้ป่วย</th>
              <th scope="col" className={th}>ผู้ป่วย (ราย)</th>
              {WAITS.map((w) => (
                <th key={w} scope="col" className={th}>{WAIT_LABEL[w]} (นาที)</th>
              ))}
            </tr>
          </thead>
          {all.map((d) => {
            const shown = data.rows.filter((r) => r.opd_code === d.code && r.patients > 0);
            const sent = !off.has(d.code);
            return (
              <tbody key={d.code} className={`border-t border-line ${sent ? "" : "bg-surface-sunken text-muted"}`}>
                {shown.map((r, i) => (
                  <tr key={r.group}>
                    {i === 0 && (
                      <th scope="rowgroup" rowSpan={shown.length} className="min-w-40 px-3 py-2 text-left align-top font-medium">
                        <label className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            aria-label={`ส่งแผนก ${d.code} ${d.name}`}
                            checked={sent}
                            onChange={() => updateSkip((skip) => (skip.includes(d.code) ? skip.filter((c) => c !== d.code) : [...skip, d.code]))}
                            className="mt-px size-4 shrink-0 accent-accent"
                          />
                          <span>
                            {d.name}
                            <span className="block text-xs font-normal text-muted tabular-nums">
                              {d.code}
                              {!sent && " · ไม่ส่ง"}
                            </span>
                          </span>
                        </label>
                      </th>
                    )}
                    <th scope="row" className="px-3 py-2 text-left align-top font-normal whitespace-nowrap">
                      {r.group} <span className="text-xs text-muted">{GROUP_LABEL[r.group]}</span>
                    </th>
                    <td className={td}>{formatCount(r.patients)}</td>
                    {WAITS.map((w) => (
                      <WaitCell key={w} cell={r} wait={w} />
                    ))}
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
      </TableFrame>
    </Panel>
  );
}

/* ---------- ประวัติ ---------- */

const STATUS: Record<SendStatus, { label: string; tone: string }> = {
  sent: { label: "ส่งแล้ว", tone: "text-success" },
  rejected: { label: "จังหวัดไม่รับ", tone: "text-danger" },
  unknown: { label: "ไม่ทราบผล ให้ตรวจกระดาน", tone: "text-warning" },
  pending: { label: "ยังไม่มีผล ให้ตรวจกระดาน", tone: "text-warning" },
};

function History({ data }: { data: WaitBoardResponse }) {
  if (!data.history) return null; // เหตุที่อ่านไม่ได้อยู่ใน reason ข้างปุ่มส่งแล้ว
  return (
    <Panel title="ประวัติการส่ง">
      {!data.history.length ? (
        <p className="text-sm text-muted">ระบบนี้ยังไม่เคยส่งข้อมูลของวันที่นี้</p>
      ) : (
        <TableFrame>
          <table className="w-full text-sm">
            <caption className="sr-only">ประวัติการส่งข้อมูลของ {formatThaiDate(data.date, "long")}</caption>
            <thead className="text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">เวลาที่ส่ง</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">ผู้ส่ง</th>
                <th scope="col" className={th}>แถว</th>
                <th scope="col" className={th}>ผู้ป่วย (ราย)</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">ผล</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">คำตอบ</th>
              </tr>
            </thead>
            <tbody>
              {data.history.map((h) => (
                <tr key={h.id} className="border-t border-line align-top">
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums">{thaiTime(h.sent_at)}</td>
                  <td className="px-3 py-2">
                    {h.sent_by}
                    <span className="block text-xs whitespace-nowrap text-muted tabular-nums">{h.run_key ? `รอบ ${thaiTime(h.run_key)}` : "ส่งเอง"}</span>
                  </td>
                  <td className={td}>{formatCount(h.rows_n)}</td>
                  <td className={td}>{formatCount(h.patients_n)}</td>
                  <td className={`px-3 py-2 font-medium whitespace-nowrap ${STATUS[h.status].tone}`}>{STATUS[h.status].label}</td>
                  <td className="max-w-[40ch] px-3 py-2 text-xs text-muted">
                    {h.http_status && <span className="tabular-nums">HTTP {h.http_status} </span>}
                    <span className="line-clamp-3 break-words" title={h.response ?? undefined}>{h.response}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
    </Panel>
  );
}

/* ---------- ยืนยันส่ง ---------- */

function Confirm({ data, sel, today, sending, onSend, onClose }: { data: WaitBoardResponse; sel: Selection; today: boolean; sending: boolean; onSend: () => void; onClose: () => void }) {
  const { board, skipped } = sel;
  const stale = board?.extra.filter((e) => skipped.some((d) => d.code === e.code)) ?? [];
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 [&_dt]:text-muted">
        <dt>วันที่ข้อมูล</dt>
        <dd className="font-medium">{formatThaiDate(data.date, "long")}</dd>
        <dt>หน่วยบริการ</dt>
        <dd className="tabular-nums">{data.hospcode}</dd>
        <dt>จำนวน</dt>
        <dd className="tabular-nums">
          {formatCount(sel.deps.length)} จาก {formatCount(sel.deps.length + skipped.length)} แผนก · {formatCount(sel.rows.length)} แถว · ผู้ป่วย {formatCount(summarize(sel.rows).total.patients)} ราย
        </dd>
        {skipped.length > 0 && (
          <>
            <dt>ไม่ส่ง</dt>
            <dd>{depNames(skipped)}</dd>
          </>
        )}
        <dt>ปลายทาง</dt>
        <dd className="break-all">{data.target}</dd>
      </dl>
      {today && (
        <AuthNotice tone="warning">
          ข้อมูลของวันนี้ยังไม่ครบวัน ระบบจะส่งตัวเลขล่าสุดใน HOSxP ตอนกดยืนยัน ซึ่งอาจต่างจากที่แสดง ต้องส่งวันนี้ซ้ำอีกครั้งหลังจบวัน
        </AuthNotice>
      )}
      <AuthNotice tone="warning">
        {!board
          ? "โหลดข้อมูลบนกระดานไม่ได้ จึงไม่ทราบว่าวันนี้เคยส่งแล้วหรือไม่ ถ้าเคยส่ง ข้อมูลเดิมจะถูกทับ"
          : board.sent_at
            ? `ข้อมูลเดิมของแผนกที่เลือกบนกระดาน (ส่งล่าสุด ${thaiTime(board.sent_at)}) จะถูกทับด้วยชุดนี้`
            : "ข้อมูลจะแสดงบนกระดานสาธารณะของจังหวัดทันที ระบบนี้ลบข้อมูลที่ส่งแล้วไม่ได้ ส่งได้แค่ทับด้วยชุดใหม่"}
      </AuthNotice>
      {skipped.length > 0 && (
        <AuthNotice tone="warning">
          {stale.length ? `แผนกที่ไม่ส่งมีข้อมูลเก่าบนกระดาน: ${depNames(stale)} ค่าเดิมจะยังอยู่` : "ถ้าแผนกที่ไม่ส่งมีข้อมูลเก่าบนกระดาน ค่าเดิมจะยังอยู่"}{" "}
          เพราะระบบนี้ไม่ลบข้อมูลของจังหวัด และยอดผู้ป่วยรวมบนกระดานอาจไม่เท่าผู้ป่วยนอกทั้งวัน
        </AuthNotice>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className={btn} onClick={onClose}>{sending ? "ปิด" : "ยกเลิก"}</button>
        <button type="button" className={primary} disabled={sending} onClick={onSend}>{sending ? "กำลังส่ง…" : "ยืนยันส่งให้จังหวัด"}</button>
      </div>
    </div>
  );
}

/* ---------- หน้า ---------- */

type Result = { tone: "success" | "danger" | "warning"; text: string };

async function send(date: string, fingerprint: string, skip: string[]): Promise<Result> {
  const day = formatThaiDate(date);
  const lost: Result = { tone: "warning", text: `ข้อมูลวันที่ ${day}: ไม่ได้รับคำตอบจากระบบ ไม่ทราบว่าส่งแล้วหรือไม่ ตรวจประวัติการส่งและกระดานก่อนส่งซ้ำ` };
  try {
    const res = await fetch("/api/opd/wait-board", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date, fingerprint, skip }),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body?.status === "sent") return { tone: "success", text: `ส่งข้อมูลวันที่ ${day} แล้ว${body.note}` };
    if (!body?.error) return lost;
    return { tone: body.status === "unknown" ? "warning" : "danger", text: `ข้อมูลวันที่ ${day}: ${body.error}` };
  } catch {
    return lost;
  }
}

// จำเฉพาะแผนกที่ "ไม่ส่ง" แผนกใหม่จึงถูกส่งเองโดยปริยาย
const PERSIST = ["skip"] as const;

export function WaitBoard({ title }: { title: ReactNode }) {
  usePersistedFilter("opd/wait-board", PERSIST);
  const p = useUrlParams(["date", "skip"]);
  const today = todayIso();
  const date = isIsoDate(p.date) && p.date <= today ? p.date : dayBefore(today);
  const { loading, data, error, retry } = useJson<WaitBoardResponse>(`/api/opd/wait-board?date=${date}`);
  const skip = skipFromUrl(p.skip);
  const sel = data && select(data, skip);
  const reason = data?.reason ?? (sel && !sel.rows.length ? "ไม่ได้เลือกแผนกที่จะส่ง" : null);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  async function onSend() {
    if (!data) return;
    setSending(true);
    setResult(null);
    const r = await send(data.date, data.fingerprint, skip);
    setResult(r);
    setSending(false);
    setConfirming(false);
    retry(); // ทุกผล: โหลดกระดาน ประวัติ และตัวเลขใหม่
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {title}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <ThaiDatePicker
            label="วันรับบริการ"
            value={date}
            max={today}
            onChange={(d) => {
              setResult(null);
              p.set({ date: d });
            }}
          />
          <SqlButton
            sql={DAY_SQL}
            note={
              <>
                param <code className="font-mono">?</code> = วันรับบริการ (YYYY-MM-DD ค.ศ.) ; ws = รอคัดกรอง, wd = รอพบแพทย์, wdr = รอรับยา ; _n = ครั้งที่วัดได้ (0–480 นาที), _sum = ผลรวมวินาที ;
                นิยามเวลาเดียวกับหน้าภาพรวมผู้ป่วยนอก ยกเว้นผู้ที่ส่งยาถึงบ้านนับรอรับยา 0 นาทีตามสเปกจังหวัด และห้องฉุกเฉินที่ไม่บันทึกการคัดกรองใช้เวลาเริ่มบริการ ER (ไม่มีใช้เวลา triage) แทนทั้งเริ่มและจบคัดกรอง ; ไม่รวมผู้ป่วยที่ admit
              </>
            }
          />
          <button
            type="button"
            className={primary}
            disabled={!data?.can_send || !!reason || sending}
            aria-describedby={reason ? "wait-board-reason" : undefined}
            onClick={() => setConfirming(true)}
          >
            {sending ? "กำลังส่ง…" : "ส่งให้จังหวัด"}
          </button>
        </div>
      </div>
      {reason && <p id="wait-board-reason" className="mt-1 text-right text-sm text-muted">{reason}</p>}
      <ScheduleBar />

      <div className="mt-6 space-y-8" aria-busy={loading}>
        {result && <AuthNotice tone={result.tone}>{result.text}</AuthNotice>}
        {error ? (
          <div role="alert">
            <Notice title="โหลดข้อมูลไม่สำเร็จ" detail={error} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
          </div>
        ) : !data || !sel ? (
          <Skeleton rows={10} />
        ) : (
          <>
            <SummaryTable data={data} sel={sel} />
            {data.rows.length ? <DepartmentTable data={data} sel={sel} /> : <Notice title={`ไม่มีผู้ป่วยนอกวันที่ ${formatThaiDate(data.date)}`} />}
            <History data={data} />
          </>
        )}
      </div>

      <DetailModal open={confirming && !!data} onClose={() => setConfirming(false)} title="ส่งเวลารอคอย OPD ให้จังหวัด">
        {data && sel && <Confirm data={data} sel={sel} today={data.date === today} sending={sending} onSend={onSend} onClose={() => setConfirming(false)} />}
      </DetailModal>
    </>
  );
}
