// Pure currency resolution, shared by every screen that formats money.

/** Last-resort currency when a company has none configured. Used only when
 * no company or organisation currency exists, never for a company that has one. */
export const FALLBACK_CURRENCY = "EUR";

/** The company's currency from an already-loaded org context: its base
 * currency, else the organisation's default, else FALLBACK_CURRENCY. */
export function companyCurrency(org: {
  legalEntity?: { BaseCurrencyCode?: string } | null;
  organisation?: { DefaultCurrencyCode?: string } | null;
}): string {
  return org.legalEntity?.BaseCurrencyCode || org.organisation?.DefaultCurrencyCode || FALLBACK_CURRENCY;
}
