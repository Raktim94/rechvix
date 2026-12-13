import type { LedgerInvoice } from "./ledger";

export type TimelineKind = "invoice" | "payment" | "reminder";
export interface TimelineEntry { id: string; at: number; kind: TimelineKind; title: string; detail: string; amountMinor?: bigint; /** invoice id to open */ saleId?: string; /** money coming in or invoices going out, for the sign */ direction: "out" | "in" | "none" }
export interface TimelinePayment { id: number | string; paidAt: number; amountMinor: bigint; method: string; saleId?: string | null; reversed?: boolean }
export interface TimelineReminder { id: number | string; at: number; status: string; channel: string }

/** One running thread per customer, newest first: what was billed, what was received, and when they were reminded. Reversed payments and
 *  cancelled invoices stay in the thread (marked) so it matches what happened, but they are never counted as money. */
export function buildTimeline(invoices: LedgerInvoice[], payments: TimelinePayment[], reminders: TimelineReminder[]): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (const i of invoices) out.push({ id: `i${i.id}`, at: i.issuedAt, kind: "invoice", title: `Invoice ${i.number}${i.cancelled ? " (cancelled)" : ""}`, detail: i.cancelled ? "Cancelled" : "Billed", amountMinor: i.cancelled ? undefined : i.totalMinor, saleId: i.id, direction: i.cancelled ? "none" : "out" });
  for (const p of payments) {
    const inv = p.saleId ? invoices.find((i) => i.id === p.saleId) : undefined;
    out.push({ id: `p${p.id}`, at: p.paidAt, kind: "payment", title: p.reversed ? "Payment reversed" : "Payment received", detail: `${p.method.replace("_", " ").toLowerCase()}${inv ? ` · ${inv.number}` : " · advance"}`, amountMinor: p.reversed ? undefined : p.amountMinor, saleId: inv?.id, direction: p.reversed ? "none" : "in" });
  }
  for (const r of reminders) {
    if (r.status === "cancelled") continue;
    out.push({ id: `r${r.id}`, at: r.at, kind: "reminder", title: r.status === "marked_sent" ? "Reminder sent" : "Reminder opened", detail: r.channel === "whatsapp" ? "WhatsApp" : r.channel === "pdf" ? "PDF via share sheet" : r.channel === "manual" ? "Sent outside the app" : "Share sheet", direction: "none" });
  }
  return out.sort((a, z) => z.at - a.at || z.id.localeCompare(a.id));
}
