import ExcelJS from "exceljs";

/**
 * type: "money" = ตัวเลขจริง รูปแบบ #,##0.00 (ใส่หน่วยไว้ที่ header เช่น "มูลค่า (บาท)")
 *       "count" = ตัวเลขจริง รูปแบบ #,##0
 *       "decimal4" = ตัวเลขจริง ทศนิยม 4 ตำแหน่ง #,##0.0000 (เช่น AdjRW, CMI ไม่ใช่เงิน)
 *       ไม่ระบุ = ใส่ค่าตามที่ได้มา (string เป็นข้อความเสมอ เช่น HN เก็บเลข 0 นำหน้าไว้)
 */
export type XlsxColumn<T> = { key: keyof T & string; header: string; width?: number; type?: "money" | "count" | "decimal4" };

const THIN = { style: "thin" } as const;
const NUM_FMT = { money: "#,##0.00", count: "#,##0", decimal4: "#,##0.0000" } as const;

// DB อาจคืน DECIMAL/COUNT เป็น string จึงแปลงเป็น number ก่อนลง cell ค่าว่างหรือแปลงไม่ได้ = cell ว่าง
function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * title = แถวชื่อรายงานเหนือหัวคอลัมน์ (ผสานเต็มความกว้าง ตัวหนา) ; borders = เส้นบางรอบทุกช่องของหัวคอลัมน์และข้อมูล
 * rowStyle(row) = สีพื้น (ARGB เช่น "FFFFFF00") และตัวหนาของแถวนั้น เช่น แถวรวม ; สีในไฟล์ Excel เป็นเนื้อหาไฟล์ ไม่ใช่ token ของ UI
 */
export type XlsxOptions<T> = { title?: string; borders?: boolean; rowStyle?: (row: T) => { fill?: string; bold?: boolean } | undefined };

// ponytail: สร้างทั้งไฟล์ในหน่วยความจำ ถ้า export เกินราว 100k แถวให้เปลี่ยนไปใช้ ExcelJS.stream.xlsx.WorkbookWriter
export async function xlsxResponse<T extends object>(
  filename: string,
  columns: XlsxColumn<T>[],
  rows: T[],
  opts: XlsxOptions<T> = {},
): Promise<Response> {
  const wb = new ExcelJS.Workbook();
  const head = opts.title ? 2 : 1;
  const ws = wb.addWorksheet("data", { views: [{ state: "frozen", ySplit: head }] });
  ws.columns = columns.map((c) => ({
    header: c.header,
    key: c.key,
    width: c.width ?? 16,
    ...(c.type && { style: { numFmt: NUM_FMT[c.type] } }),
  }));
  if (opts.title) {
    ws.insertRow(1, [opts.title]);
    ws.mergeCells(1, 1, 1, columns.length);
    ws.getRow(1).font = { bold: true };
  }
  ws.getRow(head).font = { bold: true };
  // ค่า string ถูกเก็บเป็นข้อความเสมอ (exceljs สร้างสูตรเฉพาะจาก { formula }) จึงไม่เกิด formula injection
  const numeric = columns.filter((c) => c.type).map((c) => c.key);
  ws.addRows(
    numeric.length
      ? rows.map((r) => ({ ...r, ...Object.fromEntries(numeric.map((k) => [k, toNumber(r[k as keyof T])])) }))
      : rows,
  );
  if (opts.borders || opts.rowStyle)
    for (let r = head; r < head + 1 + rows.length; r++) {
      const st = r > head ? opts.rowStyle?.(rows[r - head - 1]) : undefined;
      const row = ws.getRow(r);
      if (st?.bold) row.font = { bold: true };
      for (let c = 1; c <= columns.length; c++) {
        const cell = row.getCell(c);
        if (opts.borders) cell.border = { top: THIN, left: THIN, bottom: THIN, right: THIN };
        if (st?.fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: st.fill } };
      }
    }
  const buf = await wb.xlsx.writeBuffer();
  return new Response(buf as ArrayBuffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^\w.-]/g, "_")}"`,
    },
  });
}
