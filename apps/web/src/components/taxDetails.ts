import type { TaxDetails } from "./TaxDetailsFields";

export const EMPTY_TAX_DETAILS: TaxDetails = { customerCountry: "", supplyRegion: "", taxExempt: false, surcharge: false, registrationId: "", pricesIncludeTax: false };

export function taxDetailsReady(supplierCountry: string, d: TaxDetails): boolean {
  const destination = d.customerCountry || supplierCountry;
  return !(supplierCountry === "US" && destination === "US" && !d.supplyRegion);
}
