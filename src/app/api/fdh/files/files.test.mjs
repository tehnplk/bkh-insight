// รัน: node --test src/app/api/fdh/files/files.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { FDH_TYPES, FILE_ORDER } from "../c-check/files.ts";
import { ecHealthMedSql, exportSql, fileColumns, pageSql } from "./sql.ts";
import { toTxt } from "./txt.ts";

const H = "WITH p AS (SELECT CAST(? AS DATE) AS s, CAST(? AS DATE) AS e)";
const PAGE = " LIMIT ? OFFSET ?";

test("every file has one page SQL: date params first, LIMIT/OFFSET last", () => {
  for (const t of FDH_TYPES) {
    for (const f of FILE_ORDER[t]) {
      const sql = pageSql(t, f);
      assert.ok(sql, `${t}/${f}`);
      assert.ok(sql.startsWith(H), `${t}/${f}`);
      assert.ok(sql.endsWith(PAGE), `${t}/${f}`);
      assert.ok(!sql.includes(";"), `${t}/${f}`);
      assert.ok(!sql.includes("${"), `${t}/${f} template literal ไม่ถูกแทน`);
      // mysql2 แทน ? ตามลำดับ: ก่อน LIMIT ต้องมีแค่ start/end
      assert.equal(sql.slice(0, -PAGE.length).split("?").length - 1, 2, `${t}/${f}`);
      assert.equal(exportSql(t, f), sql.slice(0, -PAGE.length));
      const cols = fileColumns(t, f);
      assert.ok(cols.length > 0 && new Set(cols).size === cols.length, `${t}/${f} columns`);
    }
  }
  assert.equal(pageSql("op", "IPD"), undefined, "IPD เป็นแฟ้มของ IP เท่านั้น");
  assert.deepEqual(fileColumns("ip", "IRF"), ["AN", "REFER", "REFERTYPE"]);
  assert.equal(fileColumns("op", "ADP").length, 27);
  assert.ok(fileColumns("op", "ADP").includes("DCIP/E_screen"));
  assert.equal(fileColumns("op", "INS")[0], "HN");
  // MySQL ต้องได้ '\r' '\n' (backslash จริง) ไม่ใช่ CR/LF ใน SQL
  assert.ok(pageSql("op", "OPD").includes(String.raw`'\r', ' '), '\n', ' '`));
  assert.ok(pageSql("ip", "IPD").includes("ROUND(COALESCE(i.bw, 0) / 1000, 2) AS `ADM_W`"));
});

test("ADP.TMLTCODE: filled in code from icode helper column (not a file column)", async () => {
  const { pickTmlt, applyLabTmlt } = await import("./sql.ts");
  for (const t of FDH_TYPES) {
    assert.ok(exportSql(t, "ADP").includes("'' AS `TMLTCODE`, ") && exportSql(t, "ADP").includes("op.icode AS icode\n"), t);
    assert.ok(!fileColumns(t, "ADP").includes("icode"), t);
  }
  assert.equal(fileColumns("op", "ADP")[16], "TMLTCODE");

  assert.equal(pickTmlt(["A"], ["B"]), "A", "catalog ก่อน");
  assert.equal(pickTmlt(["A", "B"], ["B"]), "B", "catalog หลายค่า: lab_items ยืนยัน");
  assert.equal(pickTmlt(["A", "B"], ["C"]), "", "catalog หลายค่า: lab_items ไม่อยู่ในตัวเลือก");
  assert.equal(pickTmlt(["A", "B"], undefined), "");
  assert.equal(pickTmlt(undefined, ["C"]), "C", "ไม่อยู่ใน catalog → lab_items");
  assert.equal(pickTmlt(undefined, ["C", "D"]), "", "lab_items ขัดกัน → ว่าง");
  assert.equal(pickTmlt(undefined, undefined), "");

  const rows = [
    { CODE: "x", TMLTCODE: "", icode: "3000408" },
    { CODE: "y", TMLTCODE: "", icode: "3003344" },
    { CODE: "z", TMLTCODE: "", icode: "3009999" },
    { CODE: "w", TMLTCODE: "", icode: null },
  ];
  applyLabTmlt(
    rows,
    [{ lab_code: "3000408", tmlt_code: "320151" }],
    [{ icode: "3000408", tmlt_code: "999999" }, { icode: "3003344", tmlt_code: "350001" }, { icode: "3009999", tmlt_code: "1" }, { icode: "3009999", tmlt_code: "2" }],
  );
  assert.deepEqual(rows.map((r) => r.TMLTCODE), ["320151", "350001", "", ""]);
  assert.ok(rows.every((r) => !("icode" in r)), "ลบคอลัมน์ช่วย icode");

  // C914 ใช้ตัดสินเดียวกับ applyLabTmlt: icode ที่ได้ TMLT ไม่ว่าง
  const { resolvedLabIcodes } = await import("./sql.ts");
  const ok = resolvedLabIcodes(
    [{ lab_code: "3000408", tmlt_code: "320151" }, { lab_code: "3000500", tmlt_code: "A" }, { lab_code: "3000500", tmlt_code: "B" }],
    [{ icode: "3003344", tmlt_code: "350001" }, { icode: "3009999", tmlt_code: "1" }, { icode: "3009999", tmlt_code: "2" }],
  );
  assert.deepEqual(ok.sort(), ["3000408", "3003344"], "catalog หลายค่าไม่ยืนยัน และ lab_items ขัดกัน ไม่นับ");
  assert.deepEqual(resolvedLabIcodes([], []), []);
});

test("OPD SQL (FDH) has no health_med scan; e-Claim Thai medicine rows by VN: placeholders = n, DROPID cut to 6", () => {
  assert.doesNotMatch(exportSql("op", "OPD"), /health_med_service_operation/);
  const s = ecHealthMedSql(3);
  assert.equal(s.match(/\?/g).length, 3);
  assert.match(s, /hs\.vn IN \(\?, \?, \?\)/);
  assert.match(s, /LEFT\(COALESCE\(.*hp\.cid, ''\), 6\) AS DROPID/);
});

test("FDH values: ITEMSRC, HTYPE, right details from ap, IOP end date, IP SEQ = admit visit, DRU without SP_ITEM; e-Claim ec_* stay out of the files", () => {
  for (const t of FDH_TYPES) {
    const adp = exportSql(t, "ADP"), dru = exportSql(t, "DRU"), ins = exportSql(t, "INS");
    assert.ok(adp.includes("NOT REGEXP '^XX' THEN '2' ELSE '1' END AS `ITEMSRC`") && fileColumns(t, "ADP").includes("SP_ITEM"), t);
    assert.ok(adp.includes("COALESCE(ia.vn, op.vn, '') AS `SEQ`") && dru.includes("COALESCE(i.vn, op.vn, '') AS `SEQ`"), t);
    assert.ok(dru.includes("COALESCE(du.code, '') AS `SIGCODE`"), t);
    assert.equal(fileColumns(t, "DRU").length, 23);
    assert.ok(!fileColumns(t, "DRU").includes("SP_ITEM"), t);
    assert.ok(ins.includes("CASE WHEN t.hipdata_code IN ('SSS', 'SSI') THEN '1' ELSE '' END AS `HTYPE`") && ins.includes("'1' AS ec_htype"), t);
    for (const c of ["DATE_FORMAT(ap.expire_date, '%Y-%m-%d') AS `DATEEXP`", "ap.nhso_govcode, '') AS `GOVCODE`", "ap.nhso_govname, '') AS `GOVNAME`"]) assert.ok(ins.includes(c), `${t} ${c}`);
    // pp ไม่มีคอลัมน์ในแฟ้มแล้ว แต่ join/ORDER BY ต้องอยู่ (จำนวนและลำดับแถวเท่าเดิม)
    assert.ok(ins.includes("LEFT JOIN patient_pttype pp ON") && ins.endsWith("pp.patient_pttype_id"), t);
    for (const f of FILE_ORDER[t]) assert.ok(!fileColumns(t, f).some((c) => c.startsWith("ec_")), `${t}/${f}`);
  }
  const [opCha, ipCha] = FDH_TYPES.map((t) => exportSql(t, "CHA"));
  assert.ok(opCha.includes("COALESCE(op.vn, '') AS `SEQ`") && opCha.includes("GROUP BY op.hn, op.an, op.vn,") && !opCha.includes("a.vn"));
  assert.ok(ipCha.includes("COALESCE(a.vn, '') AS `SEQ`") && ipCha.includes("GROUP BY op.hn, op.an, a.vn,") && !ipCha.includes("op.vn"));
  assert.ok(exportSql("op", "CHT").includes("vs.vn AS `SEQ`") && exportSql("ip", "CHT").includes("a.vn AS `SEQ`"));
  const iop = exportSql("ip", "IOP");
  assert.ok(iop.includes("CASE WHEN io.enddate >= '1990-01-01' THEN io.enddate ELSE io.opdate END, '%Y-%m-%d') AS `DATEOUT`"));
  assert.ok(iop.includes("CASE WHEN io.enddate >= '1990-01-01' THEN COALESCE(io.endtime, io.optime) ELSE io.optime END, '%H%i') AS `TIMEOUT`"));
});

test("toTxt: header, | separator, CRLF, null empty, cleans | CR LF and quotes", () => {
  assert.equal(toTxt(["HN", "SEQ"], []), "HN|SEQ\r\n");
  assert.equal(
    toTxt(["HN", "AMOUNT", "AN", "DETAIL"], [
      { HN: "0001", AMOUNT: 12.5, AN: null, DETAIL: 'a|b\r\nc "x"' },
      { HN: "0002", AMOUNT: "0.00", AN: undefined, DETAIL: "" },
    ]),
    'HN|AMOUNT|AN|DETAIL\r\n0001|12.5||a b  c x\r\n0002|0.00||\r\n',
  );
  // คอลัมน์ตามลำดับที่ส่ง ไม่ใช่ลำดับ key ของแถว
  assert.equal(toTxt(["B", "A"], [{ A: 1, B: 2 }]), "B|A\r\n2|1\r\n");
});

test("toTxt: dates YYYY-MM-DD → YYYYMMDD (FDH rejects dashes), time HHmm and other text untouched", () => {
  assert.equal(
    toTxt(["HN", "DOB", "DATEOPD", "TIMEOPD", "DETAIL", "SEQ"], [
      { HN: "0001", DOB: "1994-03-16", DATEOPD: "2026-11-19", TIMEOPD: "0905", DETAIL: "ไข้ 2026-11-19 มา 2 วัน", SEQ: "691119090500" },
    ]),
    "HN|DOB|DATEOPD|TIMEOPD|DETAIL|SEQ\r\n0001|19940316|20261119|0905|ไข้ 2026-11-19 มา 2 วัน|691119090500\r\n",
  );
});

test("ipAnExportSql: every IP file filters admissions by AN once, no date range left, placeholders = 2 + n", async () => {
  const { ipAnExportSql } = await import("./sql.ts");
  const { FILE_ORDER } = await import("../c-check/files.ts");
  for (const f of FILE_ORDER.ip) {
    const s = ipAnExportSql(f, 3);
    assert.equal((s.match(/\b(a|i)\.an IN \(\?, \?, \?\)/g) ?? []).length, 1, f);
    assert.equal(/\b(a|i)\.dchdate BETWEEN p\.s AND p\.e/.test(s), false, f);
    assert.equal((s.match(/\?/g) ?? []).length, 5, f);
    assert.equal(/LIMIT \? OFFSET \?/.test(s), false, f);
  }
});

test("INS.PERMITNO per fund and OPD.UUC fixed '1'", () => {
  const op = exportSql("op", "INS"), ip = exportSql("ip", "INS");
  assert.ok(op.includes("LEFT JOIN ovst_seq sq ON sq.vn = v.vn"));
  assert.ok(op.includes("SUBSTRING_INDEX(sq.edc_approve_list_text, ',', -1)"), "OFC OP = Approve Code");
  assert.ok(op.includes("n.vn = v.vn") && ip.includes("n.vn = a.vn"), "UCS = Authen จาก nhso_confirm_privilege ของ visit/visit ที่ admit");
  assert.ok(ip.includes("NULLIF(ap.claim_code, '')") && !ip.includes("sq."), "OFC/LGO IP = claim_code");
  for (const s of [op, ip]) {
    assert.ok(s.includes("WHEN t.hipdata_code = 'STP' THEN COALESCE(NULLIF(ap.auth_code, ''), '')"), "STP = Authen Code");
    assert.ok(s.includes("ELSE COALESCE(v.pttypeno, '') END AS `PERMITNO`"));
  }
  assert.ok(exportSql("op", "OPD").includes("'1' AS `UUC`") && !exportSql("op", "OPD").includes("ovstost IN ('03', '04') THEN '3'"));
});

test("e-Claim 2564: drug split by chrgitem 3/4, DID = icode, IRF by AN, IP LABFU empty, DRUGREMARK one line", async () => {
  const { opDruCheckSql } = await import("./sql.ts");
  for (const t of FDH_TYPES) {
    const dru = exportSql(t, "DRU");
    assert.ok(dru.includes("inc.drg_chrgitem_id IN (3, 4)") && !dru.includes("op.income IN (3, 4)"), `${t} DRU`);
    assert.ok(dru.includes("op.icode AS `DID`") && dru.includes("COALESCE(d.did, '') AS `DIDSTD`"), `${t} DID`);
    for (const f of ["ADP", "PHDB"]) assert.ok(exportSql(t, f).includes("COALESCE(inc.drg_chrgitem_id, 0) NOT IN (3, 4)"), `${t} ${f}`);
  }
  assert.ok(exportSql("ip", "IRF").includes("ro.vn = a.an"));
  assert.ok(exportSql("ip", "LABFU").includes("\nWHERE 1 = 0\n"));
  // DRUGREMARK อยู่ใน SELECT บรรทัดเดียว: opDruCheckSql ตัด SELECT list ทิ้งได้ครบ
  const opDru = exportSql("op", "DRU");
  assert.equal(opDru.split("\n").filter((l) => l.includes("ovst_presc_ned")).length, 1);
  assert.ok(opDru.split("\n").find((l) => l.includes("ovst_presc_ned")).includes("AS `DRUGREMARK`"));
  assert.ok(!opDruCheckSql().includes("ovst_presc_ned") && !opDruCheckSql().includes("DRUGREMARK"));
  assert.ok(exportSql("ip", "DRU").includes("'' AS `DRUGREMARK`"));
});
