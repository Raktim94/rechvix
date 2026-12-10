import assert from "node:assert/strict";
import { test } from "node:test";
import { allocateBillDiscount, roundDownDiscountMinor } from "../src/lib/billDiscount";
import { calcInvoice, type PricingMode } from "../src/lib/tax";

const line = (price: string, rate: string, qty = "1") => ({ qty, price, discount: "0", gstRate: rate });
const totalAfter = (lines: ReturnType<typeof line>[], mode: PricingMode, inter: boolean, minor: bigint | null) => {
  const spec = minor === null ? null : { kind: "amount" as const, text: (Number(minor) / 100).toFixed(2) };
  const a = allocateBillDiscount(lines, mode, spec);
  assert.ok(a.ok);
  return calcInvoice(lines.map((l, i) => ({ ...l, discount: a.discounts[i]! })), mode, inter).totalMinor;
};

for (const mode of ["INCLUSIVE", "EXCLUSIVE"] as PricingMode[]) {
  for (const inter of [false, true]) {
    test(`${mode}${inter ? " (IGST)" : ""}: rounding down gives a whole-rupee total, never raises the bill, and removes under a rupee`, () => {
      const lines = [line("199.99", "18", "3"), line("45.5", "5", "2"), line("12.34", "12")];
      const before = totalAfter(lines, mode, inter, null);
      const d = roundDownDiscountMinor(lines, mode, inter, null);
      // With GST added on top some whole totals are unreachable (GST rounds per item); then it must say so rather than take off a rupee or more.
      if (d === null) { assert.equal(mode, "EXCLUSIVE", "a price that includes GST can always be rounded down"); return; }
      assert.ok(d > 0n, "a discount was found");
      const after = totalAfter(lines, mode, inter, d);
      assert.equal(after % 100n, 0n, `total ${after} is a whole rupee`);
      assert.ok(after < before && before - after < 100n, `took ${before - after} paise off`);
    });
  }
}

test("a bill that is already a whole rupee needs nothing", () => {
  assert.equal(roundDownDiscountMinor([line("100", "0")], "INCLUSIVE", false, null), null);
});

test("it builds on a discount already typed, and never makes the total negative", () => {
  const lines = [line("250.75", "18", "2")];
  const d = roundDownDiscountMinor(lines, "INCLUSIVE", false, { kind: "amount", text: "10" });
  assert.ok(d !== null && d >= 1000n);
  assert.equal(totalAfter(lines, "INCLUSIVE", false, d) % 100n, 0n);
  assert.equal(roundDownDiscountMinor([line("0.40", "0")], "INCLUSIVE", false, null), null, "a 40 paise bill can't round down to a whole rupee");
});

test("with GST on top, whenever a round-down is offered it is exact (some bills simply cannot be hit)", () => {
  let offered = 0, tried = 0;
  for (let p = 1001; p < 1061; p++) {
    const lines = [line((p / 100).toFixed(2), "18")];
    tried++;
    const d = roundDownDiscountMinor(lines, "EXCLUSIVE", false, null);
    if (d === null) continue;
    offered++;
    const before = totalAfter(lines, "EXCLUSIVE", false, null), after = totalAfter(lines, "EXCLUSIVE", false, d);
    assert.equal(after % 100n, 0n);
    assert.ok(after < before && before - after < 100n);
  }
  assert.ok(offered > 0, `offered for ${offered} of ${tried}`);
});
