import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import i18n from "../../i18n";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TagsPanel } from "../../components/TagsPanel";
import ui from "../../components/ui.module.css";
import { api, ApiError } from "../../lib/api-client";
import { GST_STATE_CODES } from "../../lib/gstStateCodes";
import { currencySymbol, formatMoney, type Money } from "../../lib/money";
import { countryName, sortByName } from "../../lib/names";
import { useCountries } from "../../lib/reference";
import { useCompanyCurrency, useOrgContext } from "../../lib/useOrgContext";
import type { Party } from "../../lib/partyTypes";
import layout from "../DashboardPage.module.css";

/** Mirrors internal/modules/contacts/domain.Address (no json tags). */
interface Address {
  ID: string;
  AddressType: "BILLING" | "SHIPPING" | "WAREHOUSE" | "REGISTERED_OFFICE";
  Line1: string;
  Line2: string;
  City: string;
  State: string;
  PostalCode: string;
  CountryCode: string;
  IsDefault: boolean;
}
/** Mirrors internal/modules/contacts/domain.TaxRegistration. */
interface TaxRegistration {
  ID: string;
  CountryCode: string;
  RegistrationNumber: string;
  StateCode: string;
  IsPrimary: boolean;
}
/** Mirrors internal/modules/accounting/domain.LedgerEntry — GetPartyLedger
 * returns a raw array, not a {key: [...]}-wrapped object, so this uses a
 * plain api.get, not getListField. */
interface LedgerEntry {
  JournalID: string;
  JournalDate: string;
  Description: string;
  Debit: Money;
  Credit: Money;
  RunningBalance: Money;
}
/** Mirrors internal/modules/accounting/domain.AgeingBucket. */
interface AgeingBucket {
  Current: Money;
  Days1To30: Money;
  Days31To60: Money;
  Days61To90: Money;
  Days90Plus: Money;
  Total: Money;
}

const ADDRESS_TYPE_LABELS: Record<Address["AddressType"], string> = {
  BILLING: "Billing",
  SHIPPING: "Shipping",
  WAREHOUSE: "Warehouse",
  REGISTERED_OFFICE: "Registered office",
};

function TaxRegistrationsPanel({ partyId }: { partyId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // India: GSTIN + GST state. Elsewhere: a tax ID (VAT number, NIF, EIN) and the country it was issued in.
  const companyCountry = useOrgContext().legalEntity?.CountryCode ?? "IN";
  const isIndia = companyCountry === "IN";
  const countries = useCountries();
  const [country, setCountry] = useState(companyCountry);
  const [stateCode, setStateCode] = useState("");
  const [number, setNumber] = useState("");

  const regs = useQuery({
    queryKey: ["party-tax-registrations", partyId],
    queryFn: () => api.getListField<TaxRegistration>(`/contacts/parties/${partyId}/tax-registrations`, "tax_registrations"),
  });

  const add = useMutation({
    mutationFn: () =>
      api.post(`/contacts/parties/${partyId}/tax-registrations`, {
        country_code: isIndia ? "IN" : country,
        registration_number: number.trim().toUpperCase(),
        state_code: isIndia ? stateCode : "",
        is_primary: (regs.data?.length ?? 0) === 0,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["party-tax-registrations", partyId] });
      setStateCode("");
      setNumber("");
    },
  });

  return (
    <div className={layout.panel}>
      <h2>{isIndia ? "GST / tax registration" : i18n.t("msgs.contactDetailPage.taxRegistration")}</h2>
      {regs.data?.length ? (
        <div className={ui.tableScroll} tabIndex={0} style={{ marginTop: 8, marginBottom: 16 }}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th scope="col">{isIndia ? "GSTIN" : i18n.t("msgs.contactDetailPage.taxId")}</th>
                <th scope="col">{isIndia ? "State" : "Country"}</th>
                <th scope="col"><span className="srOnly">{t("contactDetail.actions")}</span></th>
              </tr>
            </thead>
            <tbody>
              {regs.data.map((r) => (
                <tr key={r.ID}>
                  <td>{r.RegistrationNumber}</td>
                  <td>{isIndia ? r.StateCode : countryName(r.CountryCode, r.CountryCode)}</td>
                  <td>{r.IsPrimary ? <span className={ui.badge} data-tone="positive">primary</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={layout.emptyState} style={{ marginBottom: 16 }}>
          {isIndia
            ? i18n.t("msgs.contactDetailPage.noGstinOnFileAdd")
            : i18n.t("msgs.contactDetailPage.noTaxIdOnFile")}
        </p>
      )}
      <div className={ui.formGrid}>
        {isIndia ? (
          <div className={ui.field}>
            <label htmlFor="party-tax-state">{t("contactDetail.state")}</label>
            <select id="party-tax-state" className={ui.select} value={stateCode} onChange={(e) => setStateCode(e.target.value)}>
              <option value="" disabled>
                {t("contactDetail.selectAState")}
              </option>
              {GST_STATE_CODES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className={ui.field}>
            <label htmlFor="party-tax-country">{t("contactDetail.country")}</label>
            <select id="party-tax-country" className={ui.select} value={country} onChange={(e) => setCountry(e.target.value)}>
              {sortByName<{ code: string; name: string }>(countries.data ?? [{ code: country, name: country }], (c) => countryName(c.code, c.name)).map((c) => (
                <option key={c.code} value={c.code}>
                  {countryName(c.code, c.name)}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className={ui.field}>
          <label htmlFor="party-tax-number">{isIndia ? "GSTIN" : i18n.t("msgs.contactDetailPage.taxId")}</label>
          <input id="party-tax-number" className={ui.input} value={number} onChange={(e) => setNumber(e.target.value)} />
        </div>
        <button type="button" className={ui.btnPrimary} disabled={(isIndia && !stateCode) || !number || add.isPending} onClick={() => add.mutate()}>
          {add.isPending ? "Adding…" : isIndia ? i18n.t("msgs.contactDetailPage.addGstin") : i18n.t("msgs.contactDetailPage.addTaxId")}
        </button>
      </div>
      {add.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
          {add.error instanceof ApiError ? add.error.message : i18n.t("msgs.contactDetailPage.couldNotAddThisRegistration")}
        </p>
      ) : null}
    </div>
  );
}

interface Loc { address_id: string; latitude: string; longitude: string }

/** A map point for an address: shows a map link when saved, and can save the current device location or clear it. */
function AddressLocationControl({ partyId, addressId }: { partyId: string; addressId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const locs = useQuery({ queryKey: ["address-locations", partyId], queryFn: () => api.getListField<Loc>(`/service/address-locations?party_id=${partyId}`, "locations") });
  const [msg, setMsg] = useState("");
  const save = useMutation({
    mutationFn: (v: { latitude: string; longitude: string }) => api.put(`/service/address-locations/${addressId}`, v),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["address-locations", partyId] }),
  });
  const loc = locs.data?.find((l) => l.address_id === addressId);
  const here = () => {
    setMsg("");
    if (!navigator.geolocation) { setMsg(i18n.t("msgs.contactDetailPage.thisBrowserCannotShareA")); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => save.mutate({ latitude: p.coords.latitude.toFixed(6), longitude: p.coords.longitude.toFixed(6) }),
      () => setMsg(i18n.t("msgs.contactDetailPage.locationWasNotShared")),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };
  return (
    <span>
      {loc ? <a href={`https://www.openstreetmap.org/?mlat=${loc.latitude}&mlon=${loc.longitude}#map=17/${loc.latitude}/${loc.longitude}`} target="_blank" rel="noreferrer">{t("contactDetail.map")}<span className="srOnly"> {t("contactDetail.opensInANewTab")}</span></a> : null}{" "}
      <button type="button" className={ui.btnGhost} onClick={here} disabled={save.isPending}>{loc ? "Update location" : "Pin my location"}</button>
      {loc ? <button type="button" className={ui.btnGhost} onClick={() => save.mutate({ latitude: "", longitude: "" })}>{t("contactDetail.removePin")}</button> : null}
      {msg ? <span role="alert"> {msg}</span> : null}
    </span>
  );
}

function AddressesPanel({ partyId }: { partyId: string }) {
  const { t } = useTranslation();
  const isIndia = (useOrgContext().legalEntity?.CountryCode ?? "IN") === "IN";
  const queryClient = useQueryClient();
  const [type, setType] = useState<Address["AddressType"]>("BILLING");
  const [line1, setLine1] = useState("");
  const [line2, setLine2] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [postalCode, setPostalCode] = useState("");

  const addresses = useQuery({
    queryKey: ["party-addresses", partyId],
    queryFn: () => api.getListField<Address>(`/contacts/parties/${partyId}/addresses`, "addresses"),
  });

  const add = useMutation({
    mutationFn: () =>
      api.post(`/contacts/parties/${partyId}/addresses`, {
        address_type: type,
        line1,
        line2,
        city,
        state,
        postal_code: postalCode,
        country_code: "IN",
        is_default: (addresses.data?.length ?? 0) === 0,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["party-addresses", partyId] });
      setLine1("");
      setLine2("");
      setCity("");
      setState("");
      setPostalCode("");
    },
  });

  return (
    <div className={layout.panel}>
      <h2>{t("contactDetail.addresses")}</h2>
      {addresses.data?.length ? (
        <div className={ui.tableScroll} tabIndex={0} style={{ marginTop: 8, marginBottom: 16 }}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th scope="col">{t("contactDetail.type")}</th>
                <th scope="col">{t("contactDetail.address")}</th>
                <th scope="col"><span className="srOnly">{t("contactDetail.actions")}</span></th>
              </tr>
            </thead>
            <tbody>
              {addresses.data.map((a) => (
                <tr key={a.ID}>
                  <td>{ADDRESS_TYPE_LABELS[a.AddressType]}</td>
                  <td>{[a.Line1, a.Line2, a.City, a.State, a.PostalCode].filter(Boolean).join(", ")}</td>
                  <td>
                    {a.IsDefault ? <span className={ui.badge} data-tone="positive">default</span> : null}{" "}
                    <AddressLocationControl partyId={partyId} addressId={a.ID} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={layout.emptyState} style={{ marginBottom: 16 }}>
          {t("contactDetail.noAddressesSavedYet")}
        </p>
      )}
      <div className={ui.formGrid}>
        <div className={ui.field}>
          <label htmlFor="addr-type">{t("contactDetail.type")}</label>
          <select id="addr-type" className={ui.select} value={type} onChange={(e) => setType(e.target.value as Address["AddressType"])}>
            {(Object.keys(ADDRESS_TYPE_LABELS) as Address["AddressType"][]).map((t) => (
              <option key={t} value={t}>
                {ADDRESS_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
        <div className={ui.field}>
          <label htmlFor="addr-line1">{t("contactDetail.addressLine1")}</label>
          <input id="addr-line1" className={ui.input} value={line1} onChange={(e) => setLine1(e.target.value)} />
        </div>
        <div className={ui.field}>
          <label htmlFor="addr-line2">{t("contactDetail.addressLine2")}</label>
          <input id="addr-line2" className={ui.input} value={line2} onChange={(e) => setLine2(e.target.value)} />
        </div>
        <div className={ui.field}>
          <label htmlFor="addr-city">{t("contactDetail.city")}</label>
          <input id="addr-city" className={ui.input} value={city} onChange={(e) => setCity(e.target.value)} />
        </div>
        <div className={ui.field}>
          <label htmlFor="addr-state">{isIndia ? "State" : i18n.t("msgs.contactDetailPage.stateRegion")}</label>
          <input id="addr-state" className={ui.input} value={state} onChange={(e) => setState(e.target.value)} />
        </div>
        <div className={ui.field}>
          <label htmlFor="addr-postal">{isIndia ? "PIN code" : i18n.t("msgs.contactDetailPage.postalCode")}</label>
          <input id="addr-postal" className={ui.input} value={postalCode} onChange={(e) => setPostalCode(e.target.value)} />
        </div>
      </div>
      <div className={ui.formActions} style={{ marginTop: 12 }}>
        <button type="button" className={ui.btnPrimary} disabled={!line1 || !city || add.isPending} onClick={() => add.mutate()}>
          {add.isPending ? "Adding…" : i18n.t("msgs.contactDetailPage.addAddress")}
        </button>
      </div>
      {add.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
          {add.error instanceof ApiError ? add.error.message : i18n.t("msgs.contactDetailPage.couldNotAddThisAddress")}
        </p>
      ) : null}
    </div>
  );
}

/** Records a receipt (money IN, from a customer) or a payment (money OUT,
 * to a supplier) against this party — internal/modules/accounting's
 * POST /accounting/receipts / POST /accounting/payments, fully built and
 * tested server-side (Stage 6) but never reachable from any screen until
 * now. A BOTH-type party can go either direction; CUSTOMER/SUPPLIER only
 * offer the one direction that makes sense for them. */
function RecordPaymentPanel({ party }: { party: Party }) {
  const { t } = useTranslation();
  const currency = useCompanyCurrency();
  const queryClient = useQueryClient();
  const canReceive = party.PartyType === "CUSTOMER" || party.PartyType === "BOTH";
  const canPay = party.PartyType === "SUPPLIER" || party.PartyType === "BOTH";
  const [direction, setDirection] = useState<"RECEIVE" | "PAY">(canReceive ? "RECEIVE" : "PAY");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("CASH");
  const [reference, setReference] = useState("");
  // Without a real bank_account_id, RecordReceipt/RecordPayment both
  // default to the Cash ledger account regardless of Method — same gap
  // components/PaymentPanel.tsx was fixed for; this party-level form
  // (no specific invoice/bill to attach to, so PaymentPanel itself
  // doesn't fit here) needed the identical fix.
  const [bankAccountId, setBankAccountId] = useState("");

  const bankAccounts = useQuery({
    queryKey: ["bank-accounts"],
    queryFn: () => api.get<{ ID: string; Name: string; Kind: string; IsActive: boolean }[]>("/accounting/bank-accounts"),
  });
  const activeBankAccounts = (bankAccounts.data ?? []).filter((a) => a.IsActive && a.Kind === "BANK");

  const record = useMutation({
    mutationFn: () => {
      const path = direction === "RECEIVE" ? "/accounting/receipts" : "/accounting/payments";
      return api.post(path, {
        party_id: party.ID,
        amount,
        method,
        reference_number: reference,
        bank_account_id: bankAccountId || undefined,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["party-ledger", party.ID] });
      void queryClient.invalidateQueries({ queryKey: ["party-ageing", party.ID] });
      setAmount("");
      setReference("");
      setBankAccountId("");
    },
  });

  if (!canReceive && !canPay) return null;

  return (
    <div className={layout.panel}>
      <h2>{t("contactDetail.recordAPayment")}</h2>
      <div className={ui.formGrid}>
        {canReceive && canPay ? (
          <div className={ui.field}>
            <label htmlFor="pay-direction">{t("contactDetail.direction")}</label>
            <select id="pay-direction" className={ui.select} value={direction} onChange={(e) => setDirection(e.target.value as "RECEIVE" | "PAY")}>
              <option value="RECEIVE">{t("contactDetail.receivedFromThem")}</option>
              <option value="PAY">{t("contactDetail.paidToThem")}</option>
            </select>
          </div>
        ) : null}
        <div className={ui.field}>
          <label htmlFor="pay-amount">Amount ({currencySymbol(currency)})</label>
          <input id="pay-amount" className={ui.input} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
        </div>
        <div className={ui.field}>
          <label htmlFor="pay-method">{t("contactDetail.method")}</label>
          <select id="pay-method" className={ui.select} value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="CASH">{t("contactDetail.cash")}</option>
            <option value="UPI">{t("contactDetail.upi")}</option>
            <option value="CARD">{t("contactDetail.card")}</option>
            <option value="BANK_TRANSFER">{t("contactDetail.bankTransfer")}</option>
            <option value="CHEQUE">{t("contactDetail.cheque")}</option>
            <option value="OTHER">{t("contactDetail.other")}</option>
          </select>
        </div>
        <div className={ui.field}>
          <label htmlFor="pay-reference">{t("contactDetail.referenceOptional")}</label>
          <input id="pay-reference" className={ui.input} value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t("contactDetail.utrChequeNoNote")} />
        </div>
        {activeBankAccounts.length > 0 ? (
          <div className={ui.field}>
            <label htmlFor="pay-bank-account">{direction === "RECEIVE" ? "Deposited to" : "Paid from"}</label>
            <select id="pay-bank-account" className={ui.select} value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)}>
              <option value="">{t("contactDetail.cash")}</option>
              {activeBankAccounts.map((a) => (
                <option key={a.ID} value={a.ID}>
                  {a.Name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      <div className={ui.formActions} style={{ marginTop: 12 }}>
        <button type="button" className={ui.btnPrimary} disabled={!amount || record.isPending} onClick={() => record.mutate()}>
          {record.isPending ? "Recording…" : direction === "RECEIVE" ? "Record receipt" : "Record payment"}
        </button>
      </div>
      {record.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
          {record.error instanceof ApiError ? record.error.message : i18n.t("msgs.contactDetailPage.couldNotRecordThis")}
        </p>
      ) : null}
      {record.isSuccess ? <p style={{ color: "var(--color-positive)", marginTop: 8 }}>{t("contactDetail.recorded")}</p> : null}
    </div>
  );
}

function LedgerPanel({ partyId }: { partyId: string }) {
  const { t } = useTranslation();
  const ledger = useQuery({
    queryKey: ["party-ledger", partyId],
    queryFn: () => api.get<LedgerEntry[] | null>(`/accounting/parties/${partyId}/ledger`),
  });
  const ageing = useQuery({
    queryKey: ["party-ageing", partyId],
    queryFn: () => api.get<AgeingBucket>(`/accounting/parties/${partyId}/ageing`),
  });
  const entries = ledger.data ?? [];

  return (
    <div className={layout.panel}>
      <h2>{t("contactDetail.ledger")}</h2>
      {ageing.data ? (
        <div className={ui.formGrid} style={{ marginBottom: 16 }}>
          <div>
            <span className={ui.muted}>{t("contactDetail.current")}</span>
            <div className="num">{formatMoney(ageing.data.Current)}</div>
          </div>
          <div>
            <span className={ui.muted}>{t("contactDetail.130Days")}</span>
            <div className="num">{formatMoney(ageing.data.Days1To30)}</div>
          </div>
          <div>
            <span className={ui.muted}>{t("contactDetail.3160Days")}</span>
            <div className="num">{formatMoney(ageing.data.Days31To60)}</div>
          </div>
          <div>
            <span className={ui.muted}>{t("contactDetail.6190Days")}</span>
            <div className="num">{formatMoney(ageing.data.Days61To90)}</div>
          </div>
          <div>
            <span className={ui.muted}>{t("contactDetail.90Days")}</span>
            <div className="num">{formatMoney(ageing.data.Days90Plus)}</div>
          </div>
          <div>
            <strong className={ui.muted}>{t("contactDetail.totalOutstanding")}</strong>
            <div className="num">
              <strong>{formatMoney(ageing.data.Total)}</strong>
            </div>
          </div>
        </div>
      ) : null}

      {ledger.isPending ? (
        <div className={layout.skeleton} style={{ height: 160 }} aria-hidden="true" />
      ) : ledger.isError ? (
        <p className={layout.errorState} role="alert">
          {t("contactDetail.couldnTLoadThisLedger")}
        </p>
      ) : entries.length === 0 ? (
        <p className={layout.emptyState}>{t("contactDetail.noTransactionsYet")}</p>
      ) : (
        <div className={ui.tableScroll} tabIndex={0}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th scope="col">{t("contactDetail.date")}</th>
                <th scope="col">{t("contactDetail.description")}</th>
                <th scope="col">{t("contactDetail.debit")}</th>
                <th scope="col">{t("contactDetail.credit")}</th>
                <th scope="col">{t("contactDetail.balance")}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e, i) => (
                <tr key={`${e.JournalID}-${i}`}>
                  <td>{new Date(e.JournalDate).toLocaleDateString()}</td>
                  <td>{e.Description}</td>
                  <td className="num">{formatMoney(e.Debit)}</td>
                  <td className="num">{formatMoney(e.Credit)}</td>
                  <td className="num">{formatMoney(e.RunningBalance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ContactDetailPage({ id }: { id: string }) {
  const { t } = useTranslation();
  const party = useQuery({
    queryKey: ["party", id],
    queryFn: () => api.get<Party>(`/contacts/parties/${id}`),
  });

  if (party.isPending) {
    return (
      <div className={layout.page}>
        <div className={layout.skeleton} style={{ height: 240 }} aria-hidden="true" />
      </div>
    );
  }
  if (party.isError || !party.data) {
    return (
      <div className={layout.page}>
        <p className={layout.errorState} role="alert">
          {t("contactDetail.couldnTLoadThisContact")}
        </p>
      </div>
    );
  }
  const p = party.data;

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{p.LegalName}</h1>
          <p className={layout.subtitle}>
            <span className={ui.badge} data-tone="neutral">
              {p.PartyType === "BOTH" ? "Customer & supplier" : p.PartyType === "CUSTOMER" ? "Customer" : "Supplier"}
            </span>
            {p.Phone ? ` · ${p.Phone}` : ""}
            {p.Email ? ` · ${p.Email}` : ""}
          </p>
        </div>
        <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
          {p.PartyType !== "SUPPLIER" ? (
            <Link to="/sales/new" search={{ customer: p.ID }} className={ui.btnPrimary}>
              {t("shell.createInvoice")}
            </Link>
          ) : null}
          <Link to="/contacts" className={ui.btnSecondary}>
            {t("contactDetail.backToContacts")}
          </Link>
        </div>
      </div>

      <TagsPanel kind="PARTY" id={p.ID} />
      <LedgerPanel partyId={p.ID} />
      <RecordPaymentPanel party={p} />
      <TaxRegistrationsPanel partyId={p.ID} />
      <AddressesPanel partyId={p.ID} />
    </div>
  );
}
