import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { HELD_ADVICE, HOLD_LABEL, familyKey, type MergedHeld } from "@/app/api/fund/ar-sync/ledger";
import { focusRing } from "./ui";

const TH = "sticky top-0 bg-surface px-3 py-2 font-medium";
const TD = "px-3 py-1.5";
const at = (s: string) => (s ? `${formatThaiDate(s)} ${s.slice(11, 16)} น.` : "");

/** หนี้ที่การดึงยอดหรือคำนวณบัญชีใหม่พักไว้ (จาก mergeHeld) ไม่มีและไม่มีรอบที่ไม่สำเร็จ = ไม่แสดง ; found_at ว่าง = ผลคำนวณบัญชีใหม่ ไม่มีรอบดึงยอด */
export function HeldCases({ held }: { held: MergedHeld }) {
  return (
    <>
      {held.incomplete.length > 0 && (
        <p role="status" className="text-sm text-warning tabular-nums">
          รอบดึงยอด {held.incomplete.map((r) => `${at(r.found_at)} ${r.status === "failed" ? "ไม่สำเร็จ" : "ยังไม่มีผล (กำลังทำอยู่หรือหยุดกลางทาง)"}`).join(" · ")}{" "}
          แม้ไม่มีรายชื่อหนี้ที่พักไว้ของรอบเหล่านี้ ก็อาจมีหนี้ที่ต้องพัก
        </p>
      )}
      <HeldList held={held} />
    </>
  );
}

function HeldList({ held: { cases, cut, daily, incomplete } }: { held: MergedHeld }) {
  if (!cases.length && !cut.length) return null;
  const timed = cases.some((c) => c.found_at);
  return (
    <details className="rounded-lg border border-line px-4 py-3 text-sm">
      <summary className={`cursor-pointer rounded font-medium text-warning ${focusRing}`}>
        หนี้ที่พักไว้ไม่ลงรายการ {(cut.length > 0 || incomplete.length > 0) && "อย่างน้อย "}{formatCount(Math.max(cases.length, ...cut.map((c) => c.total)))} ราย{timed && " (เท่าที่พบในรอบที่ผ่านมา)"}
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        <p className="max-w-[75ch]">
          หนี้เหล่านี้ตัดหรือปรับด้วยมือแล้ว ถ้าลงรายการต่อ หนี้จะถูกปิดหรือคงเหลือติดลบ จึงไม่ลงรายการใดของหนี้นั้น
        </p>
        {timed && (
          <p className="max-w-[75ch] tabular-nums">
            รายชื่อมาจากบางรอบที่ผ่านมา ไม่ใช่ทะเบียนทั้งหมด รายที่อยู่ในรายชื่ออาจแก้แล้ว ส่วนรายที่ไม่อยู่อาจยังไม่ได้แก้ เวลาคือรอบล่าสุดที่พบ
            {daily && ` รอบรายวันที่สำเร็จล่าสุด ${at(daily.found_at)} ${daily.total ? `พบ ${formatCount(daily.total)} ราย` : "ไม่พบ รายชื่อนี้จึงมาจากรอบอื่น"}`}
          </p>
        )}
        <ul className="max-w-[75ch] list-disc space-y-1 pl-5">
          {HELD_ADVICE.map((text) => <li key={text}>{text}</li>)}
        </ul>
        {cut.map((c, i) => (
          <p key={i} className="text-warning tabular-nums">
            {c.found_at && `รอบ ${at(c.found_at)} `}พบ {formatCount(c.total)} ราย
            {c.shown < c.total && ` แสดงรายชื่อได้ ${formatCount(c.shown)} ราย`}
            {c.partial && " รอบนี้ไม่สำเร็จ รายชื่อจึงอาจไม่ครบ"}
          </p>
        ))}
        {cases.length > 0 && (
          <div role="region" aria-label="รายชื่อหนี้ที่พักไว้" tabIndex={0} className={`relative max-h-80 overflow-auto rounded-lg border border-line ${focusRing}`}>
            <table className="w-full border-collapse">
              <thead className="text-left text-grid-head text-muted">
                <tr>
                  <th className={TH}>AN/เลขที่ลูกหนี้</th>
                  <th className={TH}>เหตุที่พัก</th>
                  {timed && <th className={TH}>พบเมื่อ</th>}
                </tr>
              </thead>
              <tbody>
                {cases.map((c) => (
                  <tr key={familyKey(c)} className="border-t border-line">
                    <td className={`${TD} whitespace-nowrap tabular-nums`}>{c.patient_type === "IP" ? "AN" : "OP"} {c.ref}</td>
                    <td className={TD}>{HOLD_LABEL[c.reason]}</td>
                    {timed && <td className={`${TD} whitespace-nowrap tabular-nums`}>{at(c.found_at)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  );
}
