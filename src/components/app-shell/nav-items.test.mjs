// รัน: node --test src/components/app-shell/nav-items.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { adminSection, filterNav, navItems, pushRecent, RECENT_MAX, searchMenu } from "./nav-items.ts";

const links = [...navItems, adminSection].flatMap((i) => ("children" in i ? i.children : [i]));
const hrefsOf = (items) => items.flatMap((i) => ("children" in i ? i.children.map((c) => c.href) : [i.href]));

test("ทุกหน้ามี href ไม่ซ้ำ และทุกลิงก์ในหมวดมี desc/tags/art", () => {
  const hrefs = links.map((l) => l.href);
  assert.equal(new Set(hrefs).size, hrefs.length);
  for (const l of links.filter((l) => !("icon" in l))) {
    assert.ok(l.desc && l.tags.length && l.art, l.href);
  }
});

test("หมวดขั้นตอนเรียง 1–8", () => {
  assert.deepEqual(navItems.flatMap((i) => ("step" in i && i.step ? [i.step] : [])), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("breadcrumb: /fund/schemes/dashboard อยู่ก่อน /fund/schemes", () => {
  const hrefs = hrefsOf(navItems);
  assert.ok(hrefs.indexOf("/fund/schemes/dashboard") < hrefs.indexOf("/fund/schemes"));
});

test("ค้นหาด้วยคำอธิบาย ป้าย keywords และชื่อหมวด ; หน้าที่ซ่อนไม่ขึ้น", () => {
  assert.ok(hrefsOf(filterNav(navItems, "smt")).includes("/fund/ar-transfer")); // ป้าย + keywords
  assert.ok(hrefsOf(filterNav(navItems, "ทวงหนี้")).includes("/fund/ar-dunning")); // keywords
  assert.ok(hrefsOf(filterNav(navItems, "AdjRW")).includes("/ipd/admissions")); // คำอธิบาย ไม่สนตัวพิมพ์
  assert.ok(hrefsOf(filterNav(navItems, "รับเงิน")).includes("/fund/stm-trend")); // ชื่อหมวด
  assert.ok(!hrefsOf(filterNav(navItems, "")).includes("/quality/pending"));
  assert.ok(!hrefsOf(filterNav(navItems, "ค้างใน HIS")).includes("/quality/pending"));
  assert.deepEqual(filterNav(navItems, "ไม่มีเมนูนี้แน่นอน"), []);
});

test("ช่องสั่งงาน: หาเมนูใกล้เคียงจากทั้งประโยค ไม่รวมหน้าผู้ดูแลระบบและหน้าที่ซ่อน", () => {
  const top = (t) => searchMenu(t).map((l) => l.href);
  assert.equal(top("ตัดลูกหนี้ OFC เลขที่ 11252_OP202512_01")[0], "/fund/ar-settle");
  assert.equal(top("เปิดหน้านำเข้า STM")[0], "/fund/stm-import");
  assert.equal(top("ช่วยเปิดปิดสิทธิให้หน่อย")[0], "/fund/close-privilege"); // ไม่เว้นวรรค: ชื่อเมนูอยู่ในประโยค
  assert.ok(top("หนี้ rep stm").length <= 5);
  assert.deepEqual([top(""), top("  "), top("zzzz"), top("สำรองข้อมูล"), top("รายการค้างใน HIS").includes("/quality/pending")], [[], [], [], [], false]);
});

test("ใช้ล่าสุด: ใหม่ก่อน ไม่ซ้ำ ไม่เกิน 6 และรับเฉพาะ path ในเมนู", () => {
  let list = [];
  for (const h of ["/", "/fund/ar-ledger", "/fdh/files", "/fund/ar-transfer", "/fund/rep-import", "/opd/admissions", "/ipd/admissions"]) list = pushRecent(list, h);
  assert.equal(list.length, RECENT_MAX);
  assert.equal(list[0], "/ipd/admissions");
  assert.ok(!list.includes("/"));
  list = pushRecent(list, "/fdh/files");
  assert.equal(list[0], "/fdh/files");
  assert.equal(new Set(list).size, list.length);
  assert.equal(pushRecent(list, "/menu"), list);
  assert.equal(pushRecent(list, "/fund/ar-ledger/x"), list);
});
