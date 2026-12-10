import assert from "node:assert/strict";
import { test } from "node:test";
import { cashFlowReport, profitReport } from "../src/lib/profit";

const R = { from: 1000, to: 2000 };
const line = (price: string) => ({ variantId: "v", name: "X", unitId: "u", qty: "1", price, discount: "0", gstRate: "18" });
const sale = (at: number, price: string, cancelled = 0) => ({ local_id: `s${at}`, state: "synced", payload: { customerId: "c", customerName: "C", paymentMethod: "CASH", lines: [line(price)] }, total: null, created_at: at, cancelled }) as never;

test("profit is net sales (before GST) less supplier bills and expenses, for the period only", () => {
  const r = profitReport({
    sales: [sale(1500, "1000"), sale(1600, "500", 1), sale(500, "9999")],
    credits: [],
    purchases: [{ bill_date: 1200, total: "300.00" }, { bill_date: 5000, total: "999.99" }] as never,
    expenses: [{ at: 1300, amount: "100.00", category_name: "Rent" }, { at: 1400, amount: "50.00", category_name: "Fuel" }, { at: 1500, amount: "25.00", category_name: "Rent" }] as never,
  }, R);
  assert.equal(r.salesMinor, 100000n, "1000.00 before GST; the cancelled and out-of-period sales do not count");
  assert.equal(r.purchasesMinor, 30000n);
  assert.equal(r.expensesMinor, 17500n);
  assert.equal(r.profitMinor, 100000n - 30000n - 17500n);
  assert.deepEqual(r.expensesByCategory.map((x) => [x.name, x.amountMinor]), [["Rent", 12500n], ["Fuel", 5000n]]);
});

test("a loss shows as a negative profit", () => {
  const r = profitReport({ sales: [], credits: [], purchases: [{ bill_date: 1100, total: "50.00" }] as never, expenses: [] }, R);
  assert.equal(r.profitMinor, -5000n);
});

test("cash flow is money received less supplier payments and expenses in the period", () => {
  const c = cashFlowReport({
    received: [{ at: 1100, amountMinor: 70000n }, { at: 3000, amountMinor: 1n }],
    supplierPayments: [{ paid_at: 1200, amount: "200.00" }, { paid_at: 10, amount: "9.00" }] as never,
    expenses: [{ at: 1300, amount: "50.00" }] as never,
  }, R);
  assert.deepEqual([c.inMinor, c.suppliersMinor, c.expensesMinor, c.outMinor, c.netMinor], [70000n, 20000n, 5000n, 25000n, 45000n]);
});
