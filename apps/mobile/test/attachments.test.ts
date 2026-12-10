import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_ATTACHMENT_BYTES, attachmentProblem, formatSize } from "../src/lib/attachmentRules";

const ok = { name: "challan.jpg", type: "image/jpeg", size: 200_000 };

test("a photo or PDF under 8 MB can be attached", () => {
  assert.equal(attachmentProblem(ok), null);
  assert.equal(attachmentProblem({ ...ok, type: "application/pdf" }), null);
  assert.equal(attachmentProblem({ ...ok, size: MAX_ATTACHMENT_BYTES }), null);
});

test("empty, oversized, nameless and non-image files are refused with a reason", () => {
  assert.match(attachmentProblem({ ...ok, size: 0 })!, /empty/);
  assert.match(attachmentProblem({ ...ok, size: MAX_ATTACHMENT_BYTES + 1 })!, /8 MB/);
  assert.match(attachmentProblem({ ...ok, name: "  " })!, /no name/);
  assert.match(attachmentProblem({ ...ok, type: "application/x-msdownload", name: "setup.exe" })!, /photo/);
  assert.match(attachmentProblem({ ...ok, type: "image/svg+xml" })!, /photo/);
});

test("sizes read plainly", () => {
  assert.equal(formatSize(900), "900 B");
  assert.equal(formatSize(2048), "2 KB");
  assert.equal(formatSize(3 * 1024 * 1024), "3.0 MB");
});
