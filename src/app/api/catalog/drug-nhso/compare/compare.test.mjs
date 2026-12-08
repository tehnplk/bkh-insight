// รัน: node --test src/app/api/catalog/drug-nhso/compare/compare.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// compare.ts import ไฟล์ข้างเคียงแบบไม่มีนามสกุล (ตามที่ Next/TS ต้องการ) จึงเติม .ts ให้
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const { compareDrug } = await import("./compare.ts");

const TODAY = "2026-12-08";
const his = (o) => ({ icode: "1000001", didname: "PARACETAMOL  500 mg  TAB", istatus: "Y", unit_price: 1, ipd_price: 1, tpu_code: "100001", sks_product_category_id: null, drugaccount: "ก", did: null, ...o });
const use = (o) => ({ icode: "1000001", op_visits: 10, ip_admits: 2, qty: 100, amount: 100, min_price: 1, max_price: 1, first_date: "2026-11-01", last_date: "2026-11-30", ...o });
const cat = (o) => ({ code: "1000001", unit_price: "1.00", date_effective: "2020-01-01", date_approved: "2020-01-05", line_no: 1, product_cat: "1", tmt_id: "100001", generic_name: "PARACETAMOL", trade_name: "TYLENOL", ised: "E", ised_approved: null, ...o });
const problems = (rows, code = "1000001") => rows.filter((r) => r.code === code).map((r) => r.problem).sort();

test("clean dispensed drug has no problems; active catalog drug not dispensed has none", () => {
  assert.deepEqual(compareDrug([his({}), his({ icode: "2" })], [use({})], [cat({}), cat({ code: " 2 " })], TODAY), []);
});

test("not_in_catalog only for dispensed; not_in_hosxp and inactive only when not dispensed", () => {
  const rows = compareDrug(
    [his({}), his({ icode: "3", istatus: "N" }), his({ icode: "4", istatus: "N" }), his({ icode: "5" })],
    [use({}), use({ icode: "4" })],
    [cat({ code: "2" }), cat({ code: "3" }), cat({ code: "4" })],
    TODAY,
  );
  assert.deepEqual(problems(rows), ["not_in_catalog"]);
  assert.deepEqual(problems(rows, "2"), ["not_in_hosxp"]);
  assert.equal(rows.find((r) => r.code === "2").name, "PARACETAMOL");
  assert.deepEqual(problems(rows, "3"), ["inactive"]);
  assert.deepEqual(problems(rows, "4"), []);
  assert.deepEqual(problems(rows, "5"), []);
  assert.equal(rows.find((r) => r.code === "1000001").name, "PARACETAMOL 500 mg TAB");
});

test("before_effective: first dispense earlier than earliest DATEEFFECTIVE; price checked on version at last_date", () => {
  const rows = compareDrug([his({})], [use({ first_date: "2026-11-01", last_date: "2026-11-30", min_price: 2, max_price: 2 })], [cat({ date_effective: "2026-11-15", unit_price: 2 })], TODAY);
  assert.deepEqual(problems(rows), ["before_effective"]);
  assert.match(rows[0].detail, /1 พ\.ย\. 2569.*15 พ\.ย\. 2569/);
  // จ่ายทั้งช่วงก่อนวันที่มีผล: ไม่มีฉบับให้เทียบราคา
  assert.deepEqual(problems(compareDrug([his({})], [use({ min_price: 9, max_price: 9 })], [cat({ date_effective: "2027-01-01" })], TODAY)), ["before_effective"]);
});

test("version selection: latest DATEEFFECTIVE not after last_date, then DATE_APPROVED, then line_no", () => {
  const versions = [
    cat({ unit_price: "1.00", date_effective: "2020-01-01", line_no: 1 }),
    cat({ unit_price: "1.50", date_effective: "2026-11-20", date_approved: "2026-11-21", line_no: 3 }),
    cat({ unit_price: "1.25", date_effective: "2026-11-20", date_approved: "2026-11-25", line_no: 2 }),
    cat({ unit_price: "9.00", date_effective: "2026-12-01", line_no: 4 }),
  ];
  const rows = compareDrug([his({})], [use({ min_price: 1, max_price: 1.25 })], versions, TODAY);
  assert.deepEqual(problems(rows), ["price_mismatch"]);
  assert.equal(rows[0].cat_price, 1.25);
  assert.equal(rows[0].date_effective, "2026-11-20");
  assert.equal(rows[0].detail, "HOSxP 1.00–1.25 / catalog 1.25");
});

test("price compare in satang: float noise equal, one satang differs, null price skipped", () => {
  assert.deepEqual(compareDrug([his({})], [use({ min_price: 0.1 + 0.2, max_price: 0.3 })], [cat({ unit_price: "0.30" })], TODAY), []);
  const rows = compareDrug([his({})], [use({ min_price: 0.31, max_price: 0.31 })], [cat({ unit_price: "0.30" })], TODAY);
  assert.deepEqual(problems(rows), ["price_mismatch"]);
  assert.equal(rows[0].detail, "HOSxP 0.31 / catalog 0.30");
  assert.deepEqual(compareDrug([his({})], [use({ min_price: 5, max_price: 5 })], [cat({ unit_price: null })], TODAY), []);
});

test("bad_product_cat on the effective version", () => {
  const rows = compareDrug([his({})], [use({})], [cat({ product_cat: "1", line_no: 1 }), cat({ product_cat: null, date_effective: "2026-01-01", line_no: 2 })], TODAY);
  assert.deepEqual(problems(rows), ["bad_product_cat"]);
  assert.equal(rows[0].detail, "PRODUCTCAT ว่าง");
  assert.deepEqual(problems(compareDrug([his({})], [use({})], [cat({ product_cat: "7" })], TODAY)), ["bad_product_cat"]);
});

test("1570010-like herbal: catalog TMT and ISED N differ from HOSxP on-list drug", () => {
  const rows = compareDrug(
    [his({ icode: "1570010", didname: "ฟ้าทะลายโจร 500 mg CAP", tpu_code: "1234567", drugaccount: "ก" })],
    [use({ icode: "1570010" })],
    [cat({ code: "1570010", tmt_id: "9415240", ised: "N" })],
    TODAY,
  );
  assert.deepEqual(problems(rows, "1570010"), ["ised_mismatch", "tmt_mismatch"]);
  const r = rows.find((x) => x.problem === "ised_mismatch");
  assert.equal(r.detail, "catalog N แต่ HOSxP อยู่ในบัญชี ก");
  assert.equal(r.tmt_cat, "9415240");
  assert.equal(r.tmt_his, "1234567");
});

test("ISED: approved wins over submitted; E for off-list; '-' is off-list; blank ISED skipped", () => {
  assert.deepEqual(problems(compareDrug([his({})], [use({})], [cat({ ised: "N", ised_approved: "E" })], TODAY)), []);
  const rows = compareDrug([his({ drugaccount: "-" })], [use({})], [cat({ ised: "E" })], TODAY);
  assert.deepEqual(problems(rows), ["ised_mismatch"]);
  assert.equal(rows[0].drugaccount, null);
  assert.deepEqual(problems(compareDrug([his({ drugaccount: null })], [use({})], [cat({ ised: "N" })], TODAY)), []);
  assert.deepEqual(problems(compareDrug([his({ drugaccount: null })], [use({})], [cat({ ised: null })], TODAY)), []);
});

test("no_tmt names the missing side; not checked when not dispensed; keys unique", () => {
  const rows = compareDrug(
    [his({ tpu_code: null }), his({ icode: "2", tpu_code: null })],
    [use({})],
    [cat({ tmt_id: " " }), cat({ code: "2" })],
    TODAY,
  );
  assert.deepEqual(problems(rows), ["no_tmt"]);
  assert.equal(rows[0].detail, "HOSxP ไม่มี TPU, catalog ไม่มี TMTID");
  assert.deepEqual(problems(rows, "2"), []);
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test("no catalog imported: every dispensed drug is not_in_catalog (route skips compare in that case)", () => {
  const rows = compareDrug([his({})], [use({})], [], TODAY);
  assert.deepEqual(problems(rows), ["not_in_catalog"]);
  assert.equal(rows[0].amount, 100);
  assert.equal(rows[0].cat_price, null);
});
