import type JSZip from "jszip";
import { xlsxResponse } from "@/lib/xlsx";
import type { GlLine } from "./gl";

export const xlsxBuffer = async <T extends object>(...args: Parameters<typeof xlsxResponse<T>>) => (await xlsxResponse<T>(...args)).arrayBuffer();

/** Excel หนึ่งใบ หัวคอลัมน์ตรงตาราง TB1 ของโปรแกรม GL */
export async function addVoucher(zip: JSZip, file: string, lines: GlLine[]) {
  // Dr1/Cr1 ฝั่งที่ไม่มียอดต้องเป็น 0 ไม่ใช่ช่องว่าง เพราะ qryForAddData1 จะใส่ NULL
  const rows = lines.map((l) => ({ AccCode1: l.code, AccName1: l.name, Dr1: l.dr, Cr1: l.cr }));
  zip.file(file, await xlsxBuffer<(typeof rows)[number]>(file, [
    { key: "AccCode1", header: "AccCode1", width: 20 },
    { key: "AccName1", header: "AccName1", width: 40 },
    { key: "Dr1", header: "Dr1", width: 16, type: "money" },
    { key: "Cr1", header: "Cr1", width: 16, type: "money" },
  ], rows));
}

export async function zipResponse(zip: JSZip, filename: string) {
  const data = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return new Response(data as BodyInit, {
    headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${filename}"` },
  });
}

const BUILD_TIMEOUT_MS = 30_000;
export class BuildTimeout extends Error {}
/** exceljs ค้างแทนการแจ้ง error ได้เมื่อ zip ภายในล้ม: หมดเวลา = throw ให้ ROLLBACK คืน lock และ connection ; ผลที่มาทีหลังถูกทิ้ง ; งานข้างในห้ามใช้ tx */
export function buildInTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BuildTimeout()), BUILD_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}
