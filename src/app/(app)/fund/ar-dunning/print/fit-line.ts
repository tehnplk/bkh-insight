/** ย่อ font-size ของบรรทัดที่ white-space: nowrap ให้พอดีความกว้างของกล่อง (ไม่ขยายเกินขนาดเดิม) */
export function fitLine(el: HTMLElement) {
  el.style.fontSize = "";
  const room = el.clientWidth, need = el.scrollWidth;
  // 0.98: scrollWidth ปัดเป็นจำนวนเต็ม กันล้นขอบกระดาษเศษพิกเซล
  if (room > 0 && need > room) el.style.fontSize = `${(parseFloat(getComputedStyle(el).fontSize) * room * 0.98) / need}px`;
}
