export type NoticeKind = "overdue" | "lowstock" | "outofstock" | "syncfailed" | "payment";
export interface Notice { id: string; kind: NoticeKind; title: string; detail: string; /** where tapping goes */ target: "dues" | "items" | "sales" | "customer"; partyId?: string; urgent: boolean }

export interface NoticeInput {
  overdue: { partyId: string; name: string; overdueText: string }[];
  lowStock: { name: string; out: boolean; text: string }[];
  failedInvoices: number; failedPayments: number;
  receivedToday: { name: string; text: string }[];
}

/** The things worth a shopkeeper's attention, most urgent first, derived from what is on the phone (nothing is pushed or sent anywhere).
 *  Long lists are folded into one line each so the inbox stays short. */
export function buildNotices(i: NoticeInput): Notice[] {
  const out: Notice[] = [];
  if (i.failedInvoices + i.failedPayments > 0) {
    const parts = [i.failedInvoices ? `${i.failedInvoices} invoice${i.failedInvoices === 1 ? "" : "s"}` : "", i.failedPayments ? `${i.failedPayments} payment${i.failedPayments === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
    out.push({ id: "sync", kind: "syncfailed", title: "Sync needs attention", detail: `${parts} could not reach the server.`, target: "sales", urgent: true });
  }
  for (const o of i.overdue.slice(0, 5)) out.push({ id: `od${o.partyId}`, kind: "overdue", title: `${o.name} is overdue`, detail: o.overdueText, target: "customer", partyId: o.partyId, urgent: true });
  if (i.overdue.length > 5) out.push({ id: "od-more", kind: "overdue", title: `${i.overdue.length - 5} more customers overdue`, detail: "Open To collect to see them all.", target: "dues", urgent: true });
  const outOf = i.lowStock.filter((x) => x.out), low = i.lowStock.filter((x) => !x.out);
  if (outOf.length) out.push({ id: "out", kind: "outofstock", title: `${outOf.length} item${outOf.length === 1 ? "" : "s"} out of stock`, detail: outOf.slice(0, 3).map((x) => x.name).join(", ") + (outOf.length > 3 ? ` and ${outOf.length - 3} more` : ""), target: "items", urgent: true });
  if (low.length) out.push({ id: "low", kind: "lowstock", title: `${low.length} item${low.length === 1 ? "" : "s"} running low`, detail: low.slice(0, 3).map((x) => `${x.name} (${x.text})`).join(", ") + (low.length > 3 ? ` and ${low.length - 3} more` : ""), target: "items", urgent: false });
  for (const p of i.receivedToday.slice(0, 5)) out.push({ id: `pay${p.name}${p.text}`, kind: "payment", title: `Received from ${p.name}`, detail: p.text, target: "dues", urgent: false });
  return out;
}
export const urgentCount = (n: Notice[]): number => n.filter((x) => x.urgent).length;
