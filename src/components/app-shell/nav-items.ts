import type { ArtName } from "../menu-art/menu-art";
import type { IconName } from "./icons";

/*
 * Menu data for the sidebar, the /menu card page, Ctrl/⌘+K search and the breadcrumb.
 * Sections are work steps of the revenue cycle (not URL modules): put a new page in the step it serves.
 *   { label, href: "/{module}/{task}", desc: "หนึ่งบรรทัดว่าหน้านี้ทำอะไร", tags: ["REP", "OP"], art: "repIn" }
 * desc/tags/art show on the /menu card ; keywords = other words users search with (not shown) ; teams = page opens for
 * admin and the insurance/finance teams only (the card shows a badge to everyone else). Art names come from menu-art.tsx,
 * section icons from icons.tsx (add an SVG there if none fits).
 * Admin pages (/admin/*) live in adminSection: the profile menu and /menu show them to admins only.
 */

/** สายงาน: สีของหมวด (ผูกกับหมวด ไม่ใช่ลำดับ) */
export type Track = "overview" | "data" | "claim" | "money" | "manual" | "admin";
export const TRACK_COLOR: Record<Track, string> = {
  overview: "var(--chart-7)",
  data: "var(--chart-1)",
  claim: "var(--chart-2)",
  money: "var(--chart-3)",
  manual: "var(--chart-4)",
  admin: "var(--chart-other)",
};

/** hidden: ซ่อนจากเมนู (และการค้นหาเมนู) ชั่วคราว หน้ายังเปิดด้วย URL ได้และ breadcrumb ยังใช้ชื่อนี้ */
export type NavSubLink = {
  label: string;
  href: string;
  desc: string;
  tags: string[];
  art: ArtName;
  keywords?: string;
  teams?: boolean;
  hidden?: boolean;
};
export type NavLink = { label: string; href: string; icon: IconName; hidden?: boolean };
export type NavSection = { label: string; icon: IconName; track: Track; step?: number; children: NavSubLink[]; hidden?: boolean };
export type NavItem = NavLink | NavSection;

export const MENU_HREF = "/menu";

export const navItems: NavItem[] = [
  { label: "เมนูทั้งหมด", href: MENU_HREF, icon: "components" },
  {
    label: "ภาพรวม",
    icon: "overview",
    track: "overview",
    children: [
      { label: "ภาพรวมโรงพยาบาล", href: "/", art: "hospital", desc: "ผู้ป่วยวันนี้ การครองเตียง และมูลค่าบริการ", tags: ["HOSxP"] },
      { label: "ภาพรวมผู้ป่วยใน", href: "/ipd/overview", art: "bedTrend", desc: "Sum AdjRW และ CMI รายเดือนและรายหอ เทียบปีงบก่อน", tags: ["IP", "HOSxP"], keywords: "adjrw cmi drg วันนอน" },
      { label: "ภาพรวมผู้ป่วยนอก", href: "/opd/overview", art: "opClock", desc: "เวลารับบริการรายขั้นตอน รายเดือนและรายแผนก เทียบปีงบก่อน", tags: ["OP", "HOSxP"], keywords: "opd ผู้ป่วยนอก เวลารอ รอพบแพทย์ คัดกรอง รับยา service time" },
      { label: "ระยะเวลารอคอย OPD", href: "/opd/wait-time", art: "opClock", desc: "เวลารวมเทียบเป้าหมาย 120 นาที ตามเดือน ชั่วโมง วัน และแผนก", tags: ["OP", "HOSxP"], keywords: "opd wait time เวลารอ ระยะเวลารับบริการ 120 นาที สรุปหน้าเดียว คัดกรอง พบแพทย์ รับยา" },
      { label: "ส่งเวลารอคอย OPD", href: "/opd/wait-board", art: "opSend", desc: "เวลารอคอยรายวัน 8 กลุ่ม เทียบและส่งให้ Digital Board จังหวัด", tags: ["OP", "HOSxP"], keywords: "opd wait digital board สสจ จังหวัด เวลารอ รอคัดกรอง รอพบแพทย์ รอยา" },
      { label: "ส่งเวลารอคอยส่วนกลาง", href: "/opd/wait-moph", art: "opSend", desc: "เวลารอคอยราย visit ตามสเปก API ส่วนกลาง (MOPH) ดู JSON ก่อนส่ง", tags: ["OP", "HOSxP"], keywords: "opd wait moph nrefer service time ส่วนกลาง กระทรวง json visit" },
      { label: "ส่งผู้บาดเจ็บ 7 วันอันตราย", href: "/opd/accident", art: "opSend", desc: "ผู้บาดเจ็บจราจร (รหัส V) รายคน ส่งให้ สสจ.พิษณุโลก", tags: ["OP", "HOSxP"], keywords: "opd accident อุบัติเหตุ จราจร 7 วันอันตราย ปีใหม่ สงกรานต์ สสจ จังหวัด" },
      { label: "ภาพรวมกองทุน", href: "/fund/dashboard", art: "pie", desc: "มูลค่าบริการแยกกองทุน เทียบช่วงก่อนหน้า", tags: ["HOSxP"] },
      { label: "ภาพรวมการเคลม", href: "/fund/claim-overview", art: "barsCheck", desc: "อัตราปิดสิทธิ มูลค่า และยอดค้าง เทียบช่วงก่อน", tags: ["HOSxP", "REP"] },
      // อยู่ก่อน "สรุปรายสิทธิ" เพราะ breadcrumb เลือกลิงก์แรกที่ path ขึ้นต้นตรงกัน (/fund/schemes/dashboard ขึ้นต้นด้วย /fund/schemes)
      { label: "แนวโน้มรายสิทธิ", href: "/fund/schemes/dashboard", art: "schemeTrend", desc: "กราฟผลเคลม ลูกหนี้ และเงินโอนของสิทธิที่เลือก", tags: ["REP+STM", "SMT"] },
      { label: "สรุปรายสิทธิ", href: "/fund/schemes", art: "cards", desc: "การ์ดสิทธิละใบ: ชดเชย ลูกหนี้คงเหลือ ติด C", tags: ["REP+STM", "SMT"] },
    ],
  },
  {
    label: "เตรียมข้อมูลมาตรฐาน",
    icon: "data",
    track: "data",
    step: 1,
    children: [
      { label: "ความพร้อมรหัสเบิก", href: "/catalog/claim-codes", art: "tagCheck", desc: "รายการใน HOSxP ที่ยังไม่มีรหัสเบิก INST/PP", tags: ["HOSxP"] },
      { label: "รหัสมาตรฐาน", href: "/catalog/standard-codes", art: "barcode", desc: "จับคู่รหัสมาตรฐานและ Lab catalog FDH กับ HOSxP", tags: ["FDH", "HOSxP"] },
      { label: "Service catalog", href: "/catalog/service-catalog", art: "priceBook", desc: "รายการ UC และอัตรากรมบัญชีกลาง เทียบราคา HOSxP", tags: ["UC", "OFC"] },
    ],
  },
  {
    label: "บริการและมูลค่า",
    icon: "pulse",
    track: "data",
    step: 2,
    children: [
      { label: "ผู้รับบริการผู้ป่วยนอก", href: "/visit/opd-visit", art: "personClip", desc: "รายชื่อ visit ผู้ป่วยนอกตามช่วงวันที่", tags: ["OP", "HOSxP"] },
      { label: "ผู้ป่วยในรายวัน", href: "/visit/ipd-visit", art: "bed", desc: "ผู้ป่วยในแต่ละ ward การวินิจฉัย และวันนอน", tags: ["IP", "HOSxP"] },
      { label: "มูลค่า OP ตามกองทุน", href: "/fund/opd-fund", art: "coinsPie", desc: "มูลค่าบริการผู้ป่วยนอกแยกสิทธิ เปิดดูราย visit", tags: ["OP"] },
      { label: "มูลค่า OP ตามแผนก", href: "/fund/opd-department", art: "dept", desc: "มูลค่าบริการผู้ป่วยนอกแยกแผนกและสิทธิ", tags: ["OP"] },
      { label: "แนวโน้มค่าใช้จ่ายตามแผนก", href: "/fund/dept-trend", art: "trend", desc: "กราฟรายเดือนทั้งปีงบ ต่อแผนกของกองทุนที่เลือก", tags: ["OP"] },
      { label: "การใช้ยาสมุนไพร", href: "/drug/herbal-usage", art: "herb", desc: "ยอดสั่งใช้ยาสมุนไพรรายเดือน และสัดส่วนในมูลค่ายา", tags: ["OP", "IP"] },
      { label: "เข้าเกณฑ์ DM Type-2", href: "/visit/dm-remission", art: "drop", desc: "รายชื่อผู้ป่วยเบาหวานชนิดที่ 2 ที่เข้าเกณฑ์", tags: ["OP"], keywords: "เบาหวาน" },
    ],
  },
  {
    label: "ตรวจก่อนส่งเคลม",
    icon: "check",
    track: "claim",
    step: 3,
    children: [
      { label: "ปิดสิทธิ", href: "/fund/close-privilege", art: "closePriv", desc: "ปิดสิทธิ visit วันนี้ผ่าน สปสช. ทีละราย", tags: ["สปสช.", "OP"], keywords: "endpoint authen" },
      { label: "OP แยกรายสิทธิ", href: "/opd/admissions", art: "opList", desc: "ตรวจ visit รายสิทธิ: ปิดสิทธิ ตรวจสิทธิ REP สถานะเคลม", tags: ["OP", "REP"], keywords: "opd ผู้ป่วยนอก srm ตรวจสิทธิ" },
      { label: "IP แยกรายสิทธิ", href: "/ipd/admissions", art: "ipList", desc: "ตรวจรายจำหน่าย: AdjRW REP สถานะเคลม", tags: ["IP", "REP"], keywords: "ipd ผู้ป่วยใน drg adjrw" },
      { label: "แยกประเภทการเรียกเก็บ", href: "/fund/claim-type", art: "sort", desc: "visit แยกตามช่องทางส่ง และจำนวนที่ยังไม่ส่ง", tags: ["OP"] },
      { label: "ตรวจสอบ C ก่อนส่ง", href: "/fdh/c-check", art: "cCheck", desc: "หารายที่จะติด C ใน 16 แฟ้มก่อนส่ง", tags: ["FDH"] },
      { label: "ตรวจรายการเบิก STP", href: "/fund/stp-check", art: "stpCheck", desc: "เทียบรายการเบิก STP กับรายการที่กองทุนรับ", tags: ["STP", "OP"] },
      // ซ่อนไว้: เจ้าของหน้าเคยเอาออกจากเมนูเพราะเป็นหน้าทดสอบ (commit 5588e41) เปิดเมื่อเจ้าของยืนยัน
      { label: "รายการค้างใน HIS", href: "/quality/pending", art: "pending", desc: "รายการที่ยังค้างบันทึกใน HOSxP แยกหมวด", tags: ["HOSxP"], hidden: true },
    ],
  },
  {
    label: "ส่งเคลม",
    icon: "send",
    track: "claim",
    step: 4,
    children: [
      { label: "16 แฟ้มมาตรฐาน", href: "/fdh/files", art: "files", desc: "ส่งออก 16 แฟ้ม FDH และ e-Claim ทั้งเดือน", tags: ["FDH", "e-Claim"], keywords: "16 แฟ้ม fdh e-claim ส่งออก" },
      { label: "ส่งเบิกประกันสังคม OP (SSOP)", href: "/fdh/ssop", art: "ssop", desc: "ส่งออกไฟล์ SSOP ผู้ป่วยนอกประกันสังคม", tags: ["ประกันสังคม", "OP"] },
      { label: "ส่งเบิกประกันสังคม IP (AIPN)", href: "/fdh/aipn", art: "aipn", desc: "ส่งออกไฟล์ AIPN ผู้ป่วยในประกันสังคม", tags: ["ประกันสังคม", "IP"] },
      { label: "ประวัติส่งออกเคลม", href: "/fdh/claim-batch", art: "archive", desc: "ชุดที่ส่งออกแล้ว และยืนยันว่าอัปโหลดขึ้นระบบแล้ว", tags: ["FDH", "e-Claim"] },
      { label: "ติดตามเคลม STP", href: "/fund/stp-claim", art: "flag", desc: "บันทึกสถานะการกดส่งเคลม STP ใน FDH", tags: ["STP"] },
    ],
  },
  {
    label: "ผลการเคลม",
    icon: "result",
    track: "claim",
    step: 5,
    children: [
      { label: "นำเข้า REP", href: "/fund/rep-import", art: "repIn", desc: "นำเข้าไฟล์ REP จาก e-Claim หรือดึงอัตโนมัติ", tags: ["REP", "e-Claim"] },
      { label: "คิวแก้ C/Deny", href: "/fund/claim-errors", art: "fixQueue", desc: "รายที่ติด C/Deny เรียงตามยอด พร้อมวิธีแก้", tags: ["REP"], keywords: "rep ติด c deny" },
      { label: "เส้นทางเคลม", href: "/fund/claim-pipeline", art: "pipeline", desc: "ติดตามแต่ละรายตั้งแต่ปิดสิทธิถึงได้รับเงิน", tags: ["REP+STM"] },
      { label: "ค่าอุปกรณ์ที่ได้รับ", href: "/fund/inst-received", art: "wheelchair", desc: "ยอดเบิกและยอดที่ได้รับต่ออุปกรณ์ ของผู้สูงอายุและคนพิการ", tags: ["UC", "OP", "REP+STM"], keywords: "inst instrument อวัยวะเทียม ไม้เท้า รถเข็น รถนั่งคนพิการ walker disability c357 ท.74 77" },
    ],
  },
  {
    label: "ตั้งลูกหนี้",
    icon: "debt",
    track: "money",
    step: 6,
    children: [
      { label: "ตรวจค่ารักษาก่อนตั้งหนี้", href: "/fund/ar-precheck", art: "precheck", desc: "หาจุดที่ต้องแก้ใน HOSxP ก่อนลงสมุดลูกหนี้", tags: ["HOSxP"] },
      { label: "สรุปค่ารักษาก่อนตั้งหนี้", href: "/fund/ar-precheck-summary", art: "precheckSum", desc: "สรุปผลตรวจก่อนตั้งหนี้ตามสิทธิและสถานะ", tags: ["HOSxP"] },
      { label: "ลูกหนี้ตามผังบัญชี", href: "/fund/ar-ledger", art: "ledger", desc: "สมุดลูกหนี้ สมุดรายวัน งบทดลอง และส่งออก GL", tags: ["สมุดลูกหนี้", "GL"], keywords: "gl งบทดลอง สมุดรายวัน" },
      { label: "ลูกหนี้สิทธิ UC", href: "/fund/uc-debtor", art: "ucDebt", desc: "ลูกหนี้ UC รายตัวเทียบผล REP", tags: ["UC", "REP"] },
      { label: "สถานที่เรียกเก็บ", href: "/fund/ar-collect", art: "collect", desc: "หนี้รวมตามกลุ่มเรียกเก็บและหน่วยบริการหลัก", tags: ["สมุดลูกหนี้"] },
      { label: "รายงานลูกหนี้", href: "/fund/ar-report", art: "report", desc: "รายงานลูกหนี้รายเดือนสำหรับพิมพ์", tags: ["สมุดลูกหนี้"] },
    ],
  },
  {
    label: "รับเงิน",
    icon: "money",
    track: "money",
    step: 7,
    children: [
      { label: "เงินโอนที่ได้รับ", href: "/fund/ar-transfer", art: "bank", desc: "ดึงเงินโอน SMT แล้วลงรับด้วยเลขที่ใบเสร็จ", tags: ["SMT"], keywords: "smt ใบเสร็จ เงินเข้า" },
      { label: "นำเข้า STM", href: "/fund/stm-import", art: "stmIn", desc: "นำเข้า Statement จาก e-Claim และรายงาน Hsub", tags: ["STM", "e-Claim"] },
      { label: "STM รายตัว", href: "/fund/stm-cases", art: "stmCase", desc: "ยอดที่ STM จ่ายรายตัว", tags: ["STM"] },
      { label: "เทียบยอดโอน SMT กับ STM", href: "/fund/smt-reconcile", art: "scales", desc: "ยอดโอนจริงเทียบ Statement ทีละงวด", tags: ["SMT+STM"] },
      { label: "แนวโน้ม STM", href: "/fund/stm-trend", art: "stmTrend", desc: "ยอดชดเชยรายเดือน อัตราได้รับ และบาทต่อ AdjRW", tags: ["STM"] },
    ],
  },
  {
    label: "ตัดหนี้และติดตาม",
    icon: "cut",
    track: "money",
    step: 8,
    children: [
      { label: "ตัดลูกหนี้", href: "/fund/ar-settle", art: "settle", desc: "ตัดหนี้รายตัวด้วย STM หรือ REP อปท.", tags: ["STM", "REP"], keywords: "stm rep อปท ปิดส่วนต่าง" },
      { label: "รายงานตัดหนี้ตาม REP", href: "/fund/settle-report", art: "report", desc: "ตั้งหนี้ ตัดได้ และส่วนต่างต่อ REP หรือต่อประเภทที่จ่าย", tags: ["STM", "REP"], keywords: "stm ae inst ins อุปกรณ์ ส่วนต่าง ผลตัดลูกหนี้ statement" },
      { label: "ตัดหนี้ประกันสังคม", href: "/fund/ar-sss", art: "settle", desc: "ตัดหนี้ประกันสังคมรายเดือนตามหนังสือจัดสรรของคู่สัญญาหลัก", tags: ["ประกันสังคม"], keywords: "sss ปกส รพ.พุทธ adjrw หนังสือจัดสรร" },
      { label: "ตัดหนี้เหมาจ่าย", href: "/fund/ar-capitation", art: "capitation", desc: "ตัดหนี้เหมาจ่ายสิ้นเดือนด้วยเงินโอนที่ลงรับ", tags: ["UC"] },
      { label: "บัตรประกันสุขภาพต่างด้าว", href: "/fund/fwf-card", art: "passport", desc: "ทะเบียนบัตร เงินรับล่วงหน้า และตัดหนี้สิ้นเดือน", tags: ["ต่างด้าว"] },
      { label: "ทะเบียนรายที่พัก", href: "/fund/ar-cases", art: "held", desc: "หนี้ที่ระบบพักไว้ ผู้รับผิดชอบ และผลตรวจ", tags: ["สมุดลูกหนี้"], teams: true },
      { label: "หนังสือทวงถามค้างชำระ", href: "/fund/ar-dunning", art: "dunning", desc: "ออกและพิมพ์หนังสือทวงถามค้างชำระรายเดือน", tags: ["พิมพ์"], keywords: "ทวงหนี้ จดหมาย" },
    ],
  },
  {
    label: "คู่มือ",
    icon: "book",
    track: "manual",
    children: [
      { label: "งานลูกหนี้ (การเงิน)", href: "/manual/ar-finance", art: "manual", desc: "ขั้นตอนตั้งหนี้ รับเงิน และตัดลูกหนี้", tags: ["คู่มือ"] },
    ],
  },
];

// Admin pages: shown in the profile menu and on /menu to role "admin" only (not in the sidebar or its search), and used by
// the topbar breadcrumb. Access itself is enforced by proxy.ts and the admin layout, not by hiding the link.
export const adminSection: NavSection = {
  label: "ผู้ดูแลระบบ",
  icon: "shield",
  track: "admin",
  children: [
    { label: "ผู้ใช้งาน", href: "/admin/users", art: "users", desc: "อนุมัติผู้ใช้ ตั้ง role และกลุ่มงาน", tags: ["admin"] },
    { label: "บัญชีลูกหนี้ตามสิทธิ", href: "/admin/ar-accounts", art: "accounts", desc: "กติกาจับคู่สิทธิกับบัญชีลูกหนี้", tags: ["admin"] },
    { label: "กองทุนย่อยลูกหนี้", href: "/admin/ar-funds", art: "funds", desc: "กติกาแยกกองทุนย่อย เทียบคอลัมน์ใน REP", tags: ["admin", "REP"] },
    { label: "ปิดงวดลูกหนี้", href: "/admin/ar-periods", art: "periods", desc: "ปิดงวดรายเดือนและเก็บงบทดลอง", tags: ["admin"] },
    { label: "หน่วยบริการใน CUP", href: "/admin/cup", art: "cup", desc: "เพิ่มหรือนำหน่วยบริการออกจาก CUP", tags: ["admin"] },
    { label: "บันทึกการเข้าถึง", href: "/admin/access-log", art: "accessLog", desc: "ใครเรียกดูข้อมูลใดเมื่อไร", tags: ["admin", "PDPA"] },
    { label: "ตั้งค่า AI", href: "/admin/ai", art: "ai", desc: "ค่าย AI และ API key ของช่องสั่งงาน", tags: ["admin", "AI"], keywords: "deepseek openai gemini anthropic claude โมเดล" },
    { label: "ภาพผู้รับบริการเข้า Telegram", href: "/admin/telegram", art: "telegram", desc: "เวลาส่งภาพยอดผู้รับบริการรายวันเข้ากลุ่ม", tags: ["admin", "HOSxP"], keywords: "dashboard แดชบอร์ด ระดับคัดแยก er อุบัติเหตุ opd ipd รูป" },
    { label: "สำรองข้อมูล", href: "/admin/backup", art: "backup", desc: "สำรองฐานข้อมูลและผลทดสอบกู้คืน", tags: ["admin"] },
  ],
};

/* ---------- search and "ใช้ล่าสุด" (pure: nav-items.test.mjs) ---------- */

const haystack = (s: NavSection, l: NavSubLink) => [l.label, l.desc, l.tags.join(" "), l.keywords ?? "", s.label].join(" ").toLowerCase();

/** ตัดรายการที่ซ่อน แล้วกรองด้วยคำค้น (ชื่อ คำอธิบาย ป้าย keywords และชื่อหมวด) ; หมวดที่ไม่เหลือลิงก์หายไป */
export function filterNav<T extends NavItem>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return items.flatMap((item) => {
    if (item.hidden) return [];
    if (!("children" in item)) return !q || item.label.toLowerCase().includes(q) ? [item] : [];
    const children = item.children.filter((c) => !c.hidden && (!q || haystack(item, c).includes(q)));
    return children.length ? [{ ...item, children }] : [];
  });
}

/** เมนูที่ใกล้เคียงกับประโยค (ช่องสั่งงาน): ให้คะแนนทีละคำ คำที่อยู่ในชื่อเมนูนับสองเท่า ; ไม่รวมหน้าผู้ดูแลระบบ เหมือน sidebar */
export function searchMenu(text: string, limit = 5): NavSubLink[] {
  const t = text.trim().toLowerCase();
  const words = [...new Set(t.split(/\s+/).filter((w) => w.length > 1))];
  return filterNav(navItems, "")
    .flatMap((s) =>
      "children" in s
        ? s.children.map((link) => {
            const label = link.label.toLowerCase();
            const hits = words.reduce((n, w) => n + (label.includes(w) ? w.length * 2 : haystack(s, link).includes(w) ? w.length : 0), 0);
            return { link, score: hits + (t.includes(label) ? label.length * 2 : 0) };
          })
        : [],
    )
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.link);
}

export const RECENT_MAX = 6;
/** href ที่บันทึกเป็น "ใช้ล่าสุด" ได้: ทุกหน้าในหมวด (รวมหน้าผู้ดูแลระบบ หน้าเมนูกรองตาม role เอง) */
export const RECENT_HREFS = new Set([...navItems, adminSection].flatMap((i) => ("children" in i ? i.children.map((c) => c.href) : [])));
/** ใส่ href ไว้หน้าสุด ไม่ซ้ำ ไม่เกิน RECENT_MAX ; path ที่ไม่ใช่หน้าในเมนูคืนรายการเดิม */
export const pushRecent = (list: string[], href: string): string[] =>
  RECENT_HREFS.has(href) ? [href, ...list.filter((h) => h !== href)].slice(0, RECENT_MAX) : list;
