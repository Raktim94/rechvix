/** CSV for the rows selected on the sales list. Values are escaped per RFC 4180:
 * a field containing a comma, quote, or line break is wrapped in quotes, and
 * embedded quotes are doubled. Customer names are free text, so this matters. */
export function escapeCsvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function buildSelectionCsv(header: string[], rows: string[][]): string {
  return [header, ...rows].map((r) => r.map((c) => escapeCsvField(c)).join(",")).join("\n") + "\n";
}
