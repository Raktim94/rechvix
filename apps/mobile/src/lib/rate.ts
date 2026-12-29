import { kvGet, kvSet } from "../db/repo";
import type { Db } from "../db/types";

/** Invoices saved before Google's own rating card is requested: enough that the owner has seen the app work. */
export const ASK_AFTER_INVOICES = 5;

export interface ReviewPrompt { hasAction(): Promise<boolean>; requestReview(): Promise<void> }

/** Asks once per phone. Google decides whether the card is really shown, and it must never get in the way of billing. */
export async function maybeAskForReview(db: Db, store: ReviewPrompt): Promise<boolean> {
  try {
    if (await kvGet(db, "review_asked")) return false;
    const n = (await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM sales"))?.n ?? 0;
    if (n < ASK_AFTER_INVOICES || !(await store.hasAction())) return false;
    await kvSet(db, "review_asked", "1");
    await store.requestReview();
    return true;
  } catch { return false; }
}
