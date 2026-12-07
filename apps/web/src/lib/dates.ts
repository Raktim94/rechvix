import { formatLocale } from "../i18n";

/** A date (ISO string or Date) in the user's language and the company's regional conventions. */
export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(formatLocale(), { day: "2-digit", month: "short", year: "numeric" }).format(d);
}
