// SQL รายเดือนของ /opd/overview ไม่มี server-only เพราะหน้า import ไปแสดงในปุ่ม "ดู SQL" (ข้อความเดียวกับที่ route รัน)
// has_lab = มีใบสั่งแล็บ (lab_head) ; has_rx = มีบันทึกจ่ายยาของห้องยา (rx_dispenser_detail type 1/4) ER และแผนกที่จ่ายยาเอง (PCU, แผนไทย) ไม่มีบันทึกจึงเป็น 0
// carrier = ส่งยาถึงบ้าน (มีแถว prscrpt_delivery ของ vn, vn UNIQUE) ตามผู้ส่ง: post = บริษัท 1 ไปรษณีย์ไทย / 5 EMS, rider = 88/99 Health Rider, other = บริษัทอื่นใน prscrpt_delivery_company, unknown = 0/NULL/ไม่อยู่ในตาราง (ข้อมูลก่อน ก.ย. 2569 ส่วนใหญ่เป็น 0) ; '' = ไม่ส่งยา
// แต่ละ derived table กรอง ovst ตามช่วงวันเอง (params = [start, end] × 5) ห้ามตัดเหลือคู่เดียว: ตัด JOIN ovst ใน derived แล้ว full scan เกิน 120 วินาที
// ราว 6–8 วินาทีต่อเดือน (~16–19k visit) ; แต่ละขั้นตอนนับเฉพาะค่า 0–480 นาที (ตัดค่าสุดโต่ง)
// นิยาม WAIT_SCREEN, WAIT_DOCTOR, WAIT_DRUG และ rx_finish ใช้ร่วมกับ ../wait-board/sql.ts (ส่งจังหวัด) แก้ต้องแก้ทั้งสองที่ (ส่งยาถึงบ้าน: wait-board ให้ WAIT_DRUG 0 เหมือนกัน แต่ไม่ส่ง TOTAL/DRUG จึงไม่แยก rx_finish ของรายส่งยา)
// ER ไม่บันทึก OPD-SCREEN จึงใช้เวลาเริ่ม OPD-ER (มีตั้งแต่ 9 ธ.ค. 2569 ก่อนนั้นใช้ er_regist.triage_datetime) เป็นทั้งเริ่มและจบคัดกรองของรอคัดกรอง/รอพบแพทย์ (OPD-ER มักจบหลังแพทย์เริ่มตรวจ) ; เวลาคัดกรอง (scr_sec) ไม่ใช้ OPD-ER เพราะครอบช่วงพบแพทย์
// rx_finish (เวลาจบ ตามนิยามของผู้ใช้ 14 ธ.ค. 2569): มียา (ovstost 99 + รายการยา icode 1…) = บันทึกห้องยาครั้งสุดท้ายทุก type ไม่มีบันทึก = NULL วัดไม่ได้ ; ไม่มียา = จบพบแพทย์รอบแรก ; ส่งยาถึงบ้าน (ผู้ใช้ 21 ธ.ค. 2569) = จบพบแพทย์รอบสุดท้าย (doc_endn) และ WAIT_DRUG/DRUG = 0 เพราะผู้ป่วยไม่ได้รอรับยา
// WAIT_DRUG = จบพบแพทย์รอบสุดท้ายที่ไม่เกิน rx_finish→rx_finish (rx_finish ผู้ไม่มียา = จบรอบแรก จึงเป็น 0 นาที นับรวมในค่าเฉลี่ยโดยตั้งใจ ; ไม่มีรอบใดจบก่อน rx_finish = วัดไม่ได้) ; TOTAL = ลงทะเบียนเสร็จ→rx_finish (ไม่มี OPD-NEW-VISIT ใช้ vstdate+vsttime เฉพาะ TOTAL ห้ามใช้กับ WAIT_SCREEN)
// opitemrece เป็น MyISAM: อ่านด้วย EXISTS ตาม ix_vn เฉพาะ ovstost 99 เท่านั้น
// คัดกรอง/พบแพทย์ = ผลรวม service_time_second ทุกแถว (sc, dc) ค่าที่ HOSxP จับเอง ตรงกับหน้าจอ "ตรวจแล้ววันนี้" ; ห้ามกลับไปใช้ end − begin เพราะแถวที่เปิดหน้าค้างไว้ยาวเกินจริง (เห็นชัดตั้งแต่ HOSxP อัปเดต 11 ธ.ค. 2569) ; แถวที่ยังไม่จบ (end ว่าง) ไม่นับ ไม่ใช่ 0
// แผนกใช้ ovst.main_dep ตรงๆ (ไม่ใช้ SVC_OVERRIDE_DEP) เพราะวัดเวลาตามแผนกที่ลงทะเบียน
export const STAGE_EXPR = `CASE st.stage WHEN 'WAIT_SCREEN' THEN x.ws WHEN 'SCREEN' THEN x.sc WHEN 'WAIT_DOCTOR' THEN x.wd WHEN 'DOCTOR' THEN x.dc WHEN 'LAB' THEN x.lab WHEN 'XRAY' THEN x.xr WHEN 'WAIT_DRUG' THEN x.wdr WHEN 'DRUG' THEN x.drug WHEN 'TOTAL' THEN x.tot ELSE 0 END`;
/** หนึ่งแถวต่อ visit เป็นวินาที (ยังไม่ตัดค่าสุดโต่ง) ใช้ร่วมกันโดย MONTH_SQL และ WAIT_TIME_SQL นิยามเวลาจึงแก้ที่เดียว ; y, o = คอลัมน์เพิ่มของชั้นนอก/ชั้นใน */
const visitSql = (y = "", o = "") => `  SELECT y.vstdate,${y} y.main_dep, y.appt, y.has_lab, y.has_rx, y.carrier,
    TIMESTAMPDIFF(SECOND, y.reg_end, y.scr_beg) AS ws,
    y.scr_sec AS sc,
    TIMESTAMPDIFF(SECOND, y.scr_end1, y.doc_beg) AS wd,
    y.doc_sec AS dc,
    TIMESTAMPDIFF(SECOND, y.lab_beg, y.lab_end) AS lab,
    TIMESTAMPDIFF(SECOND, y.xr_beg, y.xr_end) AS xr,
    IF(y.carrier <> '', 0, TIMESTAMPDIFF(SECOND, y.rx1, y.rx4)) AS drug,
    IF(y.carrier <> '', 0, TIMESTAMPDIFF(SECOND, (SELECT MAX(t5.service_end_datetime) FROM ovst_service_time t5 WHERE t5.vn = y.vn AND t5.ovst_service_time_type_code = 'OPD-DOCTOR' AND t5.service_end_datetime <= y.rx_finish), y.rx_finish)) AS wdr,
    TIMESTAMPDIFF(SECOND, y.new_visit, y.rx_finish) AS tot
  FROM (
    SELECT o.vn, o.vstdate, o.main_dep,${o}
      IF(EXISTS (SELECT 1 FROM oapp a WHERE a.visit_vn = o.vn AND a.oapp_status_id <> 4), 1, 0) AS appt,
      IF(l.lab_beg IS NOT NULL, 1, 0) AS has_lab, IF(r.rx1 IS NOT NULL OR r.rx4 IS NOT NULL, 1, 0) AS has_rx,
      CASE WHEN pd.vn IS NULL THEN '' WHEN pd.prscrpt_delivery_company_id IN (1, 5) THEN 'post' WHEN pd.prscrpt_delivery_company_id IN (88, 99) THEN 'rider' WHEN pc.prscrpt_delivery_company_id IS NOT NULL THEN 'other' ELSE 'unknown' END AS carrier,
      s.reg_end, COALESCE(s.scr_beg0, s.er_beg, er.triage_datetime) AS scr_beg, COALESCE(s.scr_end0, s.er_beg, er.triage_datetime) AS scr_end1, s.scr_sec, s.doc_beg, s.doc_sec,
      l.lab_beg, l.lab_end, xr.xr_beg, xr.xr_end, r.rx1, r.rx4,
      COALESCE(s.reg_end, TIMESTAMP(o.vstdate, o.vsttime)) AS new_visit,
      IF(pd.vn IS NOT NULL, s.doc_endn, IF(o.ovstost = '99' AND EXISTS (SELECT 1 FROM opitemrece i FORCE INDEX (ix_vn) WHERE i.vn = o.vn AND i.icode LIKE '1%'), r.rx_last, s.doc_end1)) AS rx_finish
    FROM ovst o
    LEFT JOIN prscrpt_delivery pd ON pd.vn = o.vn
    LEFT JOIN prscrpt_delivery_company pc ON pc.prscrpt_delivery_company_id = pd.prscrpt_delivery_company_id
    LEFT JOIN er_regist er ON er.vn = o.vn
    LEFT JOIN (
      SELECT t.vn,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-NEW-VISIT', t.service_end_datetime, NULL)) AS reg_end,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-SCREEN', t.service_begin_datetime, NULL)) AS scr_beg0,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-SCREEN', t.service_end_datetime, NULL)) AS scr_end0,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-ER', t.service_begin_datetime, NULL)) AS er_beg,
        SUM(IF(t.ovst_service_time_type_code = 'OPD-SCREEN' AND t.service_end_datetime IS NOT NULL, t.service_time_second, NULL)) AS scr_sec,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-DOCTOR', t.service_begin_datetime, NULL)) AS doc_beg,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-DOCTOR', t.service_end_datetime, NULL)) AS doc_end1,
        MAX(IF(t.ovst_service_time_type_code = 'OPD-DOCTOR', t.service_end_datetime, NULL)) AS doc_endn,
        SUM(IF(t.ovst_service_time_type_code = 'OPD-DOCTOR' AND t.service_end_datetime IS NOT NULL, t.service_time_second, NULL)) AS doc_sec
      FROM ovst_service_time t JOIN ovst o1 ON o1.vn = t.vn
      WHERE o1.vstdate BETWEEN ? AND ? AND o1.an IS NULL
      GROUP BY t.vn
    ) s ON s.vn = o.vn
    LEFT JOIN (
      SELECT h.vn, MIN(TIMESTAMP(h.order_date, h.order_time)) AS lab_beg, MAX(TIMESTAMP(h.report_date, h.report_time)) AS lab_end
      FROM lab_head h JOIN ovst o2 ON o2.vn = h.vn
      WHERE o2.vstdate BETWEEN ? AND ? AND o2.an IS NULL
      GROUP BY h.vn
    ) l ON l.vn = o.vn
    LEFT JOIN (
      SELECT z.vn, MIN(TIMESTAMP(z.request_date, z.request_time)) AS xr_beg, MAX(COALESCE(TIMESTAMP(z.report_date, z.report_time), TIMESTAMP(z.accept_date, z.accept_time))) AS xr_end
      FROM xray_report z JOIN ovst o3 ON o3.vn = z.vn
      WHERE o3.vstdate BETWEEN ? AND ? AND o3.an IS NULL
      GROUP BY z.vn
    ) xr ON xr.vn = o.vn
    LEFT JOIN (
      SELECT d.vn,
        MIN(IF(d.rx_dispenser_type_id = 1, d.rx_dispenser_datetime, NULL)) AS rx1,
        MIN(IF(d.rx_dispenser_type_id = 4, d.rx_dispenser_datetime, NULL)) AS rx4,
        MAX(d.rx_dispenser_datetime) AS rx_last
      FROM rx_dispenser_detail d JOIN ovst o4 ON o4.vn = d.vn
      WHERE o4.vstdate BETWEEN ? AND ? AND o4.an IS NULL
      GROUP BY d.vn
    ) r ON r.vn = o.vn
    WHERE o.vstdate BETWEEN ? AND ? AND o.an IS NULL
  ) y
`;
export const MONTH_SQL = `SELECT x.vstdate, x.main_dep, x.appt, x.has_lab, x.has_rx, x.carrier, st.stage,
  COUNT(IF(${STAGE_EXPR} BETWEEN 0 AND 28800, 1, NULL)) AS n,
  COALESCE(SUM(IF(${STAGE_EXPR} BETWEEN 0 AND 28800, ${STAGE_EXPR}, NULL)), 0) AS sum_sec
FROM (
${visitSql()}) x
JOIN (SELECT 'VISITS' AS stage UNION ALL SELECT 'WAIT_SCREEN' UNION ALL SELECT 'SCREEN' UNION ALL SELECT 'WAIT_DOCTOR' UNION ALL SELECT 'DOCTOR' UNION ALL SELECT 'LAB' UNION ALL SELECT 'XRAY' UNION ALL SELECT 'WAIT_DRUG' UNION ALL SELECT 'DRUG' UNION ALL SELECT 'TOTAL') st
GROUP BY x.vstdate, x.main_dep, x.appt, x.has_lab, x.has_rx, x.carrier, st.stage`;

// รายครั้งของ /opd/wait-time (ไม่มี VN) ; NULL = วัดไม่ได้ ห้ามแปลงเป็น 0 ; รวมผลในโค้ด ห้ามครอบ GROUP BY (~21 วินาที แทน 3–4 วินาทีต่อเดือน)
const WAIT_COLS = [["ws", "wait_screen"], ["sc", "screen"], ["wd", "wait_doctor"], ["dc", "doctor"], ["lab", "lab"], ["xr", "xray"], ["wdr", "wait_drug"], ["drug", "drug"], ["tot", "total"]];
export const WAIT_TIME_SQL = `SELECT x.vstdate, x.hr, x.main_dep, x.appt, x.is_er, x.has_lab, x.has_xray, x.has_rx,
  ${WAIT_COLS.map(([col, name]) => `IF(x.${col} BETWEEN 0 AND 28800, x.${col}, NULL) AS ${name}`).join(",\n  ")}
FROM (
${visitSql(" y.hr, y.is_er, y.has_xray,", " HOUR(o.vsttime) AS hr, IF(er.vn IS NOT NULL, 1, 0) AS is_er, IF(xr.vn IS NOT NULL, 1, 0) AS has_xray,")}) x`;

/* ---------- SQL ของแต่ละการ์ด (ปุ่ม "ดู SQL" ในหัวการ์ด) ----------
 * ไม่ได้รันในแอป: หน้าเว็บรวมผลของ MONTH_SQL ในหน่วยความจำ ส่วนนี้สร้าง SQL เดี่ยวที่ได้ตัวเลขเท่าการ์ดนั้น ให้คัดลอกไปรันเอง
 * ครอบ MONTH_SQL เป็น derived table b แล้วใส่วันที่เป็น literal (ผ่าน ISO เท่านั้น) ; รหัสแผนกผ่าน DEP_CODE เท่านั้น */

const STAGE_KEYS = ["WAIT_SCREEN", "SCREEN", "WAIT_DOCTOR", "DOCTOR", "LAB", "XRAY", "WAIT_DRUG", "DRUG", "TOTAL"] as const; // = STAGES ของ overview.ts (test ตรวจ)
type StageKey = (typeof STAGE_KEYS)[number];
/** ผู้ส่งยา [ค่า carrier, คำต่อท้ายคอลัมน์] ตามลำดับ CARRIERS ของ overview.ts (test ตรวจ) */
const CARRIER_COLS = [["post", "_post"], ["rider", "_rider"], ["other", "_other"], ["unknown", "_unknown"], ["", "_none"]] as const;

export const CARD_IDS = ["kpi", "stage", "appt", "trend", "visits", "deps", "compare", "daily", "groups"] as const;
export type CardId = (typeof CARD_IDS)[number];

type Range = { start: string; end: string };
export type CardSqlOpts = {
  fy: number;
  /** ช่วงที่ส่วนหลักอ่าน (data.start..data.through) และวันแรกของ 30 วันล่าสุด */
  start: string;
  through: string;
  last30: string;
  /** เทียบปีงบ: ปีงบละช่วง */
  years: (Range & { fy: number })[];
  /** ปีงบก่อนถึงวันเดียวกัน (null = ไม่มีปีงบก่อน) */
  prev: (Range & { fy: number }) | null;
  /** daily/groups เท่านั้น */
  day?: Range;
  groupBy?: "lab" | "rx" | "carrier";
  /** รหัสแผนกที่เลือกในการ์ด Lab/จ่ายยา ("-" = ไม่ระบุแผนก) ว่าง = ทุกแผนก */
  deps?: string[];
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DEP_CODE = /^\w{1,10}$/;
const lit = (iso: string) => {
  if (!ISO.test(iso)) throw new Error(`วันที่ไม่ถูกต้อง: ${iso}`);
  return `'${iso}'`;
};

/** MONTH_SQL ที่ใส่ start/end แทน ? ทั้ง 10 ตัว (คู่ละ BETWEEN ? AND ?) เยื้องให้อ่านเป็น derived table */
export function baseSql({ start, end }: Range): string {
  const parts = MONTH_SQL.split("?");
  if (parts.length !== 11) throw new Error("MONTH_SQL ต้องมี ? 10 ตัว");
  return parts.reduce((s, p, i) => s + lit(i % 2 ? start : end) + p).replace(/\n/g, "\n  ");
}
const from = (r: Range) => `FROM (\n  ${baseSql(r)}\n) b`;

/** ผลรวมของขั้นตอน ; cond = เงื่อนไขเพิ่ม เช่น " AND b.has_lab = 1" */
const sum = (stage: string, col: "n" | "sum_sec", cond = "") => `SUM(IF(b.stage = '${stage}'${cond}, b.${col}, 0))`;
/** <name>_min เฉลี่ยนาที, _n ครั้งที่วัดได้, _pct % ของครั้งทั้งหมด (ภายใต้ cond เดียวกัน) ที่วัดได้ (เหมือน avgMin/coverage) */
const measure = (s: StageKey, name: string, cond: string, suffix: string) => [
  `ROUND(${sum(s, "sum_sec", cond)} / NULLIF(${sum(s, "n", cond)}, 0) / 60, 1) AS ${name}_min${suffix}`,
  `${sum(s, "n", cond)} AS ${name}_n${suffix}`,
  `ROUND(100 * ${sum(s, "n", cond)} / NULLIF(${sum("VISITS", "n", cond)}, 0)) AS ${name}_pct${suffix}`,
];
/** visits + measure ต่อขั้นตอน ; รอพบแพทย์มี _lab/_nolab ต่อท้าย (= WAIT_SPLIT ของ overview.ts) */
function cols(stages: readonly StageKey[], cond = "", suffix = ""): string[] {
  return [
    `${sum("VISITS", "n", cond)} AS visits${suffix}`,
    ...stages.flatMap((s) => [
      ...measure(s, s.toLowerCase(), cond, suffix),
      ...(s === "WAIT_DOCTOR"
        ? [...measure(s, "wait_doctor_lab", `${cond} AND b.has_lab = 1`, suffix), ...measure(s, "wait_doctor_nolab", `${cond} AND b.has_lab = 0`, suffix)]
        : []),
    ]),
  ];
}
const list = (xs: string[]) => xs.map((x) => `  ${x}`).join(",\n");
/** visits, appt (ครั้งผู้ป่วยนัด), appt_pct แล้วตามด้วยคอลัมน์ขั้นตอน */
function withAppt(stages: readonly StageKey[]): string[] {
  const [visits, ...rest] = cols(stages);
  const appt = sum("VISITS", "n", " AND b.appt = 1");
  return [visits, `${appt} AS appt`, `ROUND(100 * ${appt} / NULLIF(${sum("VISITS", "n")}, 0), 1) AS appt_pct`, ...rest];
}

/** IN ของรหัสแผนก ; มีรหัสที่ไม่ผ่าน DEP_CODE = ไม่กรอง (ไม่ใส่ข้อความแปลกลง SQL) */
export function depFilter(deps: string[] = []): string {
  if (!deps.length) return "";
  const codes = deps.map((c) => (c === "-" ? "" : c));
  if (codes.some((c) => c !== "" && !DEP_CODE.test(c))) return "";
  return `WHERE COALESCE(b.main_dep, '') IN (${codes.map((c) => `'${c}'`).join(", ")})\n`;
}

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined) throw new Error(`ต้องส่ง ${what}`);
  return v;
}

/** SQL เดี่ยว (ไม่มี ;) ที่ได้ตัวเลขเท่าการ์ด */
export function cardSql(card: CardId, o: CardSqlOpts): string {
  const fy = { start: o.start, end: o.through };
  switch (card) {
    case "kpi":
    case "stage": {
      // แถว fy = ทั้งปีงบ, last30 = 30 วันล่าสุด (แถวเดียวกันของ b นับซ้ำได้ทั้งสองช่วง) ; kpi มี prev = ปีงบก่อนช่วงเดียวกัน
      const c = card === "kpi" ? withAppt(["TOTAL", "WAIT_DOCTOR", "WAIT_DRUG"]) : cols(STAGE_KEYS.filter((s) => s !== "TOTAL"));
      const sql = `SELECT p.k, p.period,\n${list(c)}\n${from(fy)}\nJOIN (SELECT 1 AS k, 'fy${o.fy}' AS period UNION ALL SELECT 2, 'last30') p ON p.k = 1 OR b.vstdate >= ${lit(o.last30)}\nGROUP BY p.k, p.period`;
      if (card === "stage" || !o.prev) return `${sql}\nORDER BY k`;
      return `${sql}\nUNION ALL\nSELECT 3, 'fy${o.prev.fy}_same',\n${list(c)}\n${from(o.prev)}\nORDER BY k`;
    }
    case "appt":
      // g.k: 1 = นัด, 0 = ไม่นัด, 2 = รวม (ทุกแถว) ; share_pct = ครั้ง ÷ ครั้งของแถวรวม
      return `SELECT CASE g.k WHEN 1 THEN 'appt' WHEN 0 THEN 'walkin' ELSE 'total' END AS grp,
  ROUND(100 * ${sum("VISITS", "n")} / MAX(${sum("VISITS", "n")}) OVER ()) AS share_pct,
${list(cols(["WAIT_DOCTOR", "WAIT_DRUG", "TOTAL"]))}
${from(fy)}
JOIN (SELECT 1 AS k UNION ALL SELECT 0 UNION ALL SELECT 2) g ON g.k = b.appt OR g.k = 2
GROUP BY g.k
ORDER BY g.k = 2, g.k DESC`;
    case "trend":
    case "visits":
      return `SELECT DATE_FORMAT(b.vstdate, '%Y-%m') AS vst_month,\n${list(card === "trend" ? cols(STAGE_KEYS) : [`${sum("VISITS", "n")} AS visits`])}\n${from(fy)}\nGROUP BY vst_month\nORDER BY vst_month`;
    case "deps":
      // 10 แผนกที่ครั้งมากสุด เสมอกันเรียงรหัส ; ชื่อเต็มของ HOSxP (หน้าตัดรหัสนำหน้าชื่อออก)
      return `SELECT t.*, k.department
FROM (
SELECT COALESCE(b.main_dep, '') AS dep,
${list(cols(["WAIT_DOCTOR", "DOCTOR", "WAIT_DRUG", "TOTAL"]))}
${from(fy)}
GROUP BY dep
ORDER BY visits DESC, dep
LIMIT 10
) t
LEFT JOIN kskdepartment k ON k.depcode = t.dep
ORDER BY t.visits DESC, t.dep`;
    case "compare":
      return o.years
        .map((y) => `SELECT 'fy${y.fy}' AS fy, ${lit(y.start)} AS start_date, ${lit(y.end)} AS end_date,\n${list(cols(STAGE_KEYS))}\n${from(y)}`)
        .join("\nUNION ALL\n");
    case "daily":
      // g.lvl 1 = รายวัน, 2 = รวมทั้งช่วง ; วันที่ไม่มีผู้รับบริการไม่มีแถว
      return `SELECT IF(g.lvl = 1, CAST(b.vstdate AS CHAR), 'total') AS vst_day,
${list(withAppt(STAGE_KEYS))}
${from(need(o.day, "day"))}
JOIN (SELECT 1 AS lvl UNION ALL SELECT 2) g
GROUP BY vst_day
ORDER BY vst_day`;
    case "groups": {
      const by = need(o.groupBy, "groupBy");
      const col = by === "lab" ? "has_lab" : "has_rx";
      // [เงื่อนไข, คำต่อท้าย] ต่อกลุ่ม ; _yes = มี, _no = ไม่มี หรือผู้ส่งยา (_none = ไม่ส่งยา)
      const grps = by === "carrier" ? CARRIER_COLS.map(([c, s]) => [` AND b.carrier = '${c}'`, s]) : [[` AND b.${col} = 1`, "_yes"], [` AND b.${col} = 0`, "_no"]];
      // lvl 1 = รายวัน, 2 = รวมทั้งช่วง, 3 = รายแผนก (เรียงครั้งมากไปน้อย)
      return `SELECT CASE t.lvl WHEN 1 THEN 'day' WHEN 2 THEN 'total' ELSE 'dep' END AS part, k.department, t.*
FROM (
SELECT g.lvl, CASE g.lvl WHEN 1 THEN CAST(b.vstdate AS CHAR) WHEN 2 THEN 'total' ELSE COALESCE(b.main_dep, '') END AS grp_key,
${list(grps.flatMap(([cond, s]) => cols(["TOTAL"], cond, s)))}
${from(need(o.day, "day"))}
JOIN (SELECT 1 AS lvl UNION ALL SELECT 2 UNION ALL SELECT 3) g
${depFilter(o.deps)}GROUP BY g.lvl, grp_key
) t
LEFT JOIN kskdepartment k ON t.lvl = 3 AND k.depcode = t.grp_key
ORDER BY t.lvl, IF(t.lvl = 3, -(${grps.map(([, s]) => `t.visits${s}`).join(" + ")}), 0), t.grp_key`;
    }
  }
}
