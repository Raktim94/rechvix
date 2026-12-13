import assert from "node:assert/strict";
import { test } from "node:test";
import { upiLink, validUpiId, qrMatrix } from "../src/lib/upi";
import { buildTimeline } from "../src/lib/timeline";
import { buildNotices, urgentCount } from "../src/lib/notices";

test("upi link formats paise and encodes the name", () => {
  assert.equal(upiLink({ upiId: "shop@okbank", name: "A & B", amountMinor: 12505n }), "upi://pay?pa=shop%40okbank&pn=A%20%26%20B&am=125.05&cu=INR");
  assert.equal(upiLink({ upiId: "shop@okbank", name: "" }), "upi://pay?pa=shop%40okbank&pn=Shop&cu=INR");
  assert.ok(upiLink({ upiId: "a@b", name: "x", amountMinor: 500n, note: "INV-1" }).endsWith("tn=INV-1"));
});
test("upi id validation", () => { assert.ok(validUpiId("shop@okbank")); assert.ok(!validUpiId("shop")); assert.ok(!validUpiId("@bank")); assert.ok(!validUpiId("a b@c")); });
test("qr matrix is square and has dark cells", () => { const m = qrMatrix("upi://pay?pa=a@b"); assert.ok(m.length >= 21); assert.ok(m.every((r) => r.length === m.length)); assert.ok(m.flat().some(Boolean)); });

test("timeline merges, sorts newest first, skips cancelled reminders, never counts reversed money", () => {
  const t = buildTimeline(
    [{ id: "s1", number: "INV-1", issuedAt: 100, totalMinor: 1000n, paidMinor: 0n }, { id: "s2", number: "INV-2", issuedAt: 300, totalMinor: 50n, paidMinor: 0n, cancelled: true }],
    [{ id: 1, paidAt: 200, amountMinor: 400n, method: "UPI", saleId: "s1" }, { id: 2, paidAt: 250, amountMinor: 9n, method: "CASH", reversed: true }],
    [{ id: 1, at: 400, status: "marked_sent", channel: "whatsapp" }, { id: 2, at: 500, status: "cancelled", channel: "share" }]);
  assert.deepEqual(t.map((x) => x.id), ["r1", "i" + "s2", "p2", "p1", "is1"]);
  assert.equal(t.find((x) => x.id === "p2")!.amountMinor, undefined);
  assert.equal(t.find((x) => x.id === "is2")!.direction, "none");
  assert.equal(t.find((x) => x.id === "p1")!.detail, "upi · INV-1");
});

test("notices: failed sync first, long lists folded, urgent count", () => {
  const n = buildNotices({
    overdue: Array.from({ length: 7 }, (_, i) => ({ partyId: `p${i}`, name: `C${i}`, overdueText: "₹10 overdue" })),
    lowStock: [{ name: "Rice", out: true, text: "0" }, { name: "Dal", out: false, text: "2 kg" }],
    failedInvoices: 1, failedPayments: 0, receivedToday: [{ name: "Ravi", text: "₹500" }] });
  assert.equal(n[0]!.id, "sync");
  assert.equal(n.filter((x) => x.kind === "overdue").length, 6);
  assert.ok(n.some((x) => x.id === "od-more" && x.title.startsWith("2 more")));
  assert.equal(urgentCount(n), 1 + 6 + 1);
  assert.equal(buildNotices({ overdue: [], lowStock: [], failedInvoices: 0, failedPayments: 0, receivedToday: [] }).length, 0);
});
