import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePairingCode } from "../src/lib/server";

test("a server QR gives the server base", () => {
  assert.equal(parsePairingCode("http://192.168.1.40:8090"), "http://192.168.1.40:8090");
  assert.equal(parsePairingCode(" https://books.shop.com/sales/new?x=1 "), "https://books.shop.com");
});
test("item barcodes and other text are not pairing codes", () => {
  for (const s of ["8901234567890", "hello", "javascript:alert(1)", "ftp://x.y", "http://", ""]) assert.equal(parsePairingCode(s), null, s);
});
