import { test } from "node:test";
import assert from "node:assert/strict";
import { companyCurrency, FALLBACK_CURRENCY } from "./companyCurrency.ts";

test("uses the company base currency first", () => {
  assert.equal(companyCurrency({ legalEntity: { BaseCurrencyCode: "EUR" }, organisation: { DefaultCurrencyCode: "USD" } }), "EUR");
});

test("falls back to the organisation default when the company has none", () => {
  assert.equal(companyCurrency({ legalEntity: {}, organisation: { DefaultCurrencyCode: "GBP" } }), "GBP");
});

test("never silently assumes INR for a company with no currency", () => {
  assert.equal(companyCurrency({ legalEntity: null, organisation: null }), FALLBACK_CURRENCY);
  assert.notEqual(FALLBACK_CURRENCY, "INR");
});
