import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSelectionCsv, escapeCsvField } from "./selectionCsv.ts";

test("plain values are not quoted", () => {
  assert.equal(escapeCsvField("INV-2026-0001"), "INV-2026-0001");
});

test("commas, quotes and line breaks are quoted and quotes doubled", () => {
  assert.equal(escapeCsvField('Acme, "Best" Ltd'), '"Acme, ""Best"" Ltd"');
  assert.equal(escapeCsvField("line1\nline2"), '"line1\nline2"');
});

test("builds a header and one line per row", () => {
  const csv = buildSelectionCsv(["number", "customer"], [["F-1", "Doe, Jane"], ["F-2", ""]]);
  assert.equal(csv, 'number,customer\nF-1,"Doe, Jane"\nF-2,\n');
});
