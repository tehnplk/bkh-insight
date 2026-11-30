"use client";

import { MultiSelect } from "@/components/multi-select/multi-select";
import { DX_GROUPS, DX_POSITIONS } from "@/lib/dx-groups";
import { focusRing, useUrlParams } from "@/app/(app)/fund/_components/ui";

const PARAMS = ["dx", "dxpos"] as const;
const OPTIONS = [{ value: "dx", label: "กลุ่มโรค", options: DX_GROUPS.map((g) => ({ value: g.key, label: g.label })) }];

/** ตัวกรองกลุ่มโรค + ตำแหน่งรหัส (แสดงเมื่อเลือกกลุ่มแล้ว) อ่าน/เขียน URL dx, dxpos เอง หน้าส่งสองค่านี้ให้ API และ usePersistedFilter
 *  คืน fragment ให้อยู่แถวเดียวกับตัวกรองอื่นใน toolbar ของ DataGrid ; ใช้ useSearchParams จึงต้องอยู่ใต้ <Suspense> */
export function DxFilter() {
  const { dx, dxpos, set } = useUrlParams(PARAMS);
  return (
    <>
      <MultiSelect
        label="กรองตามกลุ่มโรค"
        hideLabel
        allLabel="ทุกกลุ่มโรค"
        groups={OPTIONS}
        value={dx ? dx.split(",") : []}
        // ไม่เลือกกลุ่มโรค = ตำแหน่งรหัสไม่มีความหมาย ล้างไปด้วย
        onChange={(v) => set(v.length ? { dx: v.join(",") } : { dx: null, dxpos: null })}
      />
      {dx && (
        <label className="flex items-center gap-2 text-sm" title="ตำแหน่งรหัสโรค">
          <span className="sr-only">ตำแหน่งรหัสโรค</span>
          <select
            value={dxpos || "all"}
            onChange={(e) => set({ dxpos: e.target.value === "all" ? null : e.target.value })}
            className={`h-9 rounded-md border border-line bg-surface pr-8 pl-3 text-sm font-medium ${focusRing}`}
          >
            {DX_POSITIONS.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
