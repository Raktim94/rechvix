import type { CreditNote, Expense, Sale } from "../db/repo";
import type { Purchase, SupplierPayment } from "../db/purchases";
import type { Range } from "./daybook";
import { parseMinor } from "./decimal";
import { payloadCalc } from "./sale";

/** Profit and cash-flow views drawn only from this phone's records. They are a guide for the owner, not the books: there is no
 *  stock-cost accounting here, so "cost of buying" is simply what was billed by suppliers in the period. */

const inRange = (t: number, r: Range) => t >= r.from && t < r.to;

export interface ProfitReport {
  salesMinor: bigint;        // billed to customers, before GST
  returnsMinor: bigint;      // credit notes issued, before GST
  netSalesMinor: bigint;
  purchasesMinor: bigint;    // supplier bills dated in the period
  expensesMinor: bigint;
  profitMinor: bigint;       // net sales - purchases - expenses (can be negative)
  expensesByCategory: { name: string; amountMinor: bigint }[];
}

export function profitReport(i: { sales: Sale[]; credits: CreditNote[]; purchases: Purchase[]; expenses: Expense[] }, r: Range): ProfitReport {
  let sales = 0n, returns = 0n, purchases = 0n, expenses = 0n;
  for (const s of i.sales) if (!s.cancelled && inRange(s.created_at, r)) sales += payloadCalc(s.payload).taxableMinor;
  for (const c of i.credits) if (c.state === "issued" && inRange(c.created_at, r)) returns += payloadCalc(c.payload).taxableMinor;
  for (const p of i.purchases) if (inRange(p.bill_date, r)) purchases += parseMinor(p.total);
  const byCat = new Map<string, bigint>();
  for (const e of i.expenses) {
    if (!inRange(e.at, r)) continue;
    const a = parseMinor(e.amount);
    expenses += a; byCat.set(e.category_name, (byCat.get(e.category_name) ?? 0n) + a);
  }
  const net = sales - returns;
  return {
    salesMinor: sales, returnsMinor: returns, netSalesMinor: net, purchasesMinor: purchases, expensesMinor: expenses,
    profitMinor: net - purchases - expenses,
    expensesByCategory: [...byCat].map(([name, amountMinor]) => ({ name, amountMinor })).sort((a, z) => (z.amountMinor > a.amountMinor ? 1 : z.amountMinor < a.amountMinor ? -1 : a.name.localeCompare(z.name))),
  };
}

export interface CashFlowReport { inMinor: bigint; suppliersMinor: bigint; expensesMinor: bigint; outMinor: bigint; netMinor: bigint }

/** Money actually moved: received from customers (the day book's payment rows), less what was paid to suppliers and spent. */
export function cashFlowReport(i: { received: { at: number; amountMinor: bigint }[]; supplierPayments: SupplierPayment[]; expenses: Expense[] }, r: Range): CashFlowReport {
  let inn = 0n, sup = 0n, exp = 0n;
  for (const p of i.received) if (inRange(p.at, r)) inn += p.amountMinor;
  for (const p of i.supplierPayments) if (inRange(p.paid_at, r)) sup += parseMinor(p.amount);
  for (const e of i.expenses) if (inRange(e.at, r)) exp += parseMinor(e.amount);
  return { inMinor: inn, suppliersMinor: sup, expensesMinor: exp, outMinor: sup + exp, netMinor: inn - sup - exp };
}
