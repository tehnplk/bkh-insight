// รัน: node --test src/lib/internal-host.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { isInternalRequest } from "./internal-host.ts";

const req = (h) => new Headers(h);

test("internal hosts, with or without port", () => {
  for (const host of ["localhost", "localhost:3000", "127.0.0.1", "127.0.0.1:3000", "10.10.10.159", "10.10.10.159:443", "LocalHost:3000"]) {
    assert.equal(isInternalRequest(req({ host })), true, host);
  }
  assert.equal(isInternalRequest(req({ host: "10.10.10.159", "x-forwarded-host": "10.10.10.159" })), true);
  assert.equal(isInternalRequest(req({ host: "localhost:3000", "x-forwarded-host": "localhost:3000" })), true);
});

test("public domain or other hosts are external", () => {
  for (const host of ["insight.example.go.th", "10.10.10.1590", "evil.localhost", "localhost.evil.com", "10.10.10.15"]) {
    assert.equal(isInternalRequest(req({ host })), false, host);
  }
});

test("Cloudflare headers make an internal Host external (tunnel connects to localhost)", () => {
  assert.equal(isInternalRequest(req({ host: "localhost:3000", "cf-connecting-ip": "1.2.3.4" })), false);
  assert.equal(isInternalRequest(req({ host: "localhost:3000", "cf-ray": "abc-BKK" })), false);
  assert.equal(isInternalRequest(req({ host: "localhost:3000", "cdn-loop": "cloudflare; loops=1" })), false);
  assert.equal(isInternalRequest(req({ host: "localhost:3000", "cf-connecting-ip": "" })), false);
});

test("x-forwarded-host must be internal too", () => {
  assert.equal(isInternalRequest(req({ host: "localhost:3000", "x-forwarded-host": "insight.example.go.th" })), false);
  assert.equal(isInternalRequest(req({ host: "localhost:3000", "x-forwarded-host": "10.10.10.159, insight.example.go.th" })), false);
  assert.equal(isInternalRequest(req({ host: "localhost:3000", "x-forwarded-host": "" })), false);
});

test("missing Host is external", () => {
  assert.equal(isInternalRequest(req({})), false);
  assert.equal(isInternalRequest(req({ "x-forwarded-host": "localhost" })), false);
});
