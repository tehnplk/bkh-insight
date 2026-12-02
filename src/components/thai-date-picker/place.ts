// ตำแหน่งปฏิทินของ ThaiDatePicker และ ThaiDateStepper (สำเนากัน) ; verticalPlace เป็น pure ทดสอบด้วย node ได้ตรง (place.test.mjs)

/** w-72 ของปฏิทิน ; ยังไม่แสดงจึงวัดไม่ได้ */
const WIDTH = 288;
/** ความสูงของเดือนที่ยาวที่สุด (6 สัปดาห์ 363px ปัดขึ้น) ใช้กับทุกเดือน เปลี่ยนเดือนแล้วจึงไม่ต้องย้ายและไม่ล้นจอ ; สูงกว่านี้ (ผู้ใช้ขยายตัวอักษร) เลื่อนในปฏิทินตาม maxHeight */
export const CALENDAR_HEIGHT = 368;
/** ห่างจากปุ่ม และระยะขั้นต่ำจากขอบจอ */
const GAP = 4, EDGE = 8;

export type VerticalPlace = { top?: number; bottom?: number; maxHeight: number };

/**
 * ใต้ปุ่มถ้าพอ ไม่งั้นเหนือปุ่ม ไม่งั้นทับปุ่มโดยชิดล่างจอ (จอเตี้ยกว่าปฏิทิน = เต็มจอแล้วเลื่อนข้างใน)
 * เหนือปุ่มยึดขอบล่าง (bottom) เดือนที่สั้นยาวต่างกันจึงยืดขึ้นบน ไม่ทับปุ่ม
 */
export function verticalPlace(btn: { top: number; bottom: number }, viewport: number, height: number): VerticalPlace {
  const top = Math.max(EDGE, btn.bottom + GAP);
  if (viewport - EDGE - top >= height) return { top, maxHeight: viewport - EDGE - top };
  const bottom = Math.max(EDGE, viewport - btn.top + GAP);
  if (viewport - EDGE - bottom >= height) return { bottom, maxHeight: viewport - EDGE - bottom };
  const clamped = Math.max(EDGE, viewport - EDGE - height);
  return { top: clamped, maxHeight: viewport - EDGE - clamped };
}

export function placeCalendar(pop: HTMLElement, btn: HTMLElement) {
  const r = btn.getBoundingClientRect();
  const { top, bottom, maxHeight } = verticalPlace(r, innerHeight, CALENDAR_HEIGHT);
  pop.style.top = top === undefined ? "auto" : `${top}px`;
  pop.style.bottom = bottom === undefined ? "auto" : `${bottom}px`;
  pop.style.maxHeight = `${maxHeight}px`;
  pop.style.left = `${Math.max(EDGE, Math.min(r.left, innerWidth - WIDTH - EDGE))}px`;
}
