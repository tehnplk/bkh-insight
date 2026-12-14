// รัน: node --test src/lib/sso-redirect.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { parseRedirectUris, pickRedirectUri } from "./sso-redirect.ts";

const INTERNAL = "https://10.10.10.159/auth/callback";
const EXTERNAL = "https://bkh-insight.bkhospital.go.th/auth/callback";
const list = parseRedirectUris(` ${INTERNAL} , ${EXTERNAL},`);

test("parse: comma list, spaces and empty entries dropped", () => {
  assert.deepEqual(list, [INTERNAL, EXTERNAL]);
  assert.deepEqual(parseRedirectUris(INTERNAL), [INTERNAL]);
  assert.deepEqual(parseRedirectUris(undefined), []);
  assert.deepEqual(parseRedirectUris(" , "), []);
  assert.throws(() => parseRedirectUris("10.10.10.159/auth/callback"));
  assert.throws(() => parseRedirectUris(`${INTERNAL},javascript:alert(1)`));
});

test("pick: the entry of the request host", () => {
  assert.equal(pickRedirectUri(list, "10.10.10.159"), INTERNAL);
  assert.equal(pickRedirectUri(list, "bkh-insight.bkhospital.go.th"), EXTERNAL);
  assert.equal(pickRedirectUri(list, "BKH-Insight.bkhospital.go.th"), EXTERNAL);
});

test("pick: port ignored", () => {
  assert.equal(pickRedirectUri(list, "10.10.10.159:443"), INTERNAL);
  assert.equal(pickRedirectUri(list, "bkh-insight.bkhospital.go.th:8443"), EXTERNAL);
  const dev = ["http://localhost:3000/auth/callback"];
  assert.equal(pickRedirectUri(dev, "localhost:3000"), dev[0]);
});

test("pick: unknown or missing host -> first entry, never the request's host", () => {
  for (const host of ["127.0.0.1:3000", "evil.example.com", "10.10.10.159.evil.com", "", null, undefined]) {
    assert.equal(pickRedirectUri(list, host), INTERNAL);
  }
});

test("pick: empty list -> undefined", () => {
  assert.equal(pickRedirectUri([], "10.10.10.159"), undefined);
});
