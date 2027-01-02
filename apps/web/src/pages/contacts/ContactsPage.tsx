import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useUnsavedWork } from "../../lib/useUnsavedWork";
import { useTranslation } from "react-i18next";
import { ImportPanel } from "../../components/ImportPanel";
import ui from "../../components/ui.module.css";
import { api, ApiError } from "../../lib/api-client";
import { currencySymbol, formatMoney, isZeroMoney, type Money } from "../../lib/money";
import { useCompanyCurrency } from "../../lib/useOrgContext";
import type { Party, PartyType } from "../../lib/partyTypes";
import layout from "../DashboardPage.module.css";

type TypeFilter = "ALL" | PartyType;

interface AgeingBucket {
  Total: Money;
}

/** The one fact a shop owner scanning this list actually wants — who owes
 * what — without a click into each contact. Reuses the same per-party
 * ageing endpoint BillingPage and ContactDetailPage already call (no new
 * backend surface); react-query dedupes/caches by partyId, so revisiting a
 * contact already seen here is instant. Same warning-tone-for-outstanding
 * convention as the dashboard's own stat cards, not a flat "always green"
 * read — an outstanding balance is a thing to watch, not a trophy. */
function PartyBalanceCell({ partyId }: { partyId: string }) {
  const ageing = useQuery({
    queryKey: ["party-ageing", partyId],
    queryFn: () => api.get<AgeingBucket>(`/accounting/parties/${partyId}/ageing`),
  });
  if (ageing.isPending) return <span className={ui.muted}>…</span>;
  if (ageing.isError || !ageing.data) return <span className={ui.muted}>—</span>;
  const zero = isZeroMoney(ageing.data.Total);
  return (
    <span style={zero ? { color: "var(--color-text-muted)" } : { fontWeight: 600 }}>{formatMoney(ageing.data.Total)}</span>
  );
}

export function ContactsPage() {
  const { t } = useTranslation();
  const currency = useCompanyCurrency();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("ALL");
  const [showForm, setShowForm] = useState(false);
  const [legalName, setLegalName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [partyType, setPartyType] = useState<PartyType>("CUSTOMER");
  const [creditLimit, setCreditLimit] = useState("");

  useUnsavedWork({
    kind: "contact",
    dirty: showForm && [legalName, phone, email, creditLimit].some((v) => v.trim()),
    label: legalName,
    data: { legalName, phone, email, partyType, creditLimit },
    restore: (d) => {
      setLegalName(d.legalName);
      setPhone(d.phone);
      setEmail(d.email);
      setPartyType(d.partyType);
      setCreditLimit(d.creditLimit);
      setShowForm(true);
    },
  });

  const parties = useQuery({
    queryKey: ["parties", query],
    queryFn: () => api.getListField<Party>(`/contacts/parties${query ? `?q=${encodeURIComponent(query)}` : ""}`, "parties"),
  });
  // A "BOTH" party counts as a match for either the Customers or
  // Suppliers filter — it genuinely is both, filtering it out of one
  // would hide it from someone specifically looking for it.
  const filteredParties = (parties.data ?? []).filter((p) => typeFilter === "ALL" || p.PartyType === typeFilter || p.PartyType === "BOTH");

  const createParty = useMutation({
    mutationFn: () =>
      api.post<Party>("/contacts/parties", {
        party_type: partyType,
        legal_name: legalName,
        trade_name: "",
        phone,
        email,
        currency_code: currency,
        credit_limit_amount: creditLimit || null,
        payment_terms_days: null,
        notes: "",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["parties"] });
      setLegalName("");
      setPhone("");
      setEmail("");
      setCreditLimit("");
      setShowForm(false);
    },
  });

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("contacts.title")}</h1>
          <p className={layout.subtitle}>{t("contacts.subtitle")}</p>
        </div>
        <button type="button" className={ui.btnPrimary} onClick={() => setShowForm((v) => !v)}>
          {t("contacts.newContact")}
        </button>
      </div>

      {showForm ? (
        <div className={layout.panel}>
          <div className={ui.formGrid}>
            <div className={ui.field}>
              <label htmlFor="party-type">{t("contacts.type")}</label>
              <select id="party-type" className={ui.select} value={partyType} onChange={(e) => setPartyType(e.target.value as PartyType)}>
                <option value="CUSTOMER">{t("contacts.customer")}</option>
                <option value="SUPPLIER">{t("contacts.supplier")}</option>
                <option value="BOTH">{t("contacts.both")}</option>
              </select>
            </div>
            <div className={ui.field}>
              <label htmlFor="party-name">{t("contacts.name")}</label>
              <input id="party-name" className={ui.input} value={legalName} onChange={(e) => setLegalName(e.target.value)} />
            </div>
            <div className={ui.field}>
              <label htmlFor="party-phone">{t("contacts.phone")}</label>
              <input
                id="party-phone"
                className={ui.input}
                inputMode="numeric"
                maxLength={15}
                placeholder={t("contacts.phonePlaceholder")}
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 15))}
              />
            </div>
            <div className={ui.field}>
              <label htmlFor="party-email">{t("contacts.email")}</label>
              <input id="party-email" type="email" className={ui.input} value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            {partyType !== "SUPPLIER" ? (
              <div className={ui.field}>
                <label htmlFor="party-credit">{t("contacts.creditLimit", { symbol: currencySymbol(currency) })}</label>
                <input id="party-credit" className={ui.input} value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} />
              </div>
            ) : null}
          </div>
          <div className={ui.formActions} style={{ marginTop: 12 }}>
            <button
              type="button"
              className={ui.btnPrimary}
              disabled={!legalName || createParty.isPending}
              onClick={() => createParty.mutate()}
            >
              {t("contacts.save")}
            </button>
          </div>
          {createParty.isError ? (
            <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
              {createParty.error instanceof ApiError ? createParty.error.message : t("contacts.saveFailed")}
            </p>
          ) : null}
        </div>
      ) : null}


      <div className={layout.panel}>
        <div className={ui.toolbar} style={{ marginBottom: 12 }}>
          <input
            className={ui.input}
            placeholder={t("contacts.searchPlaceholder")}
            aria-label={t("contacts.searchLabel")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ maxWidth: 360 }}
          />
          <select
            className={ui.select}
            aria-label={t("contacts.filterType")}
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
          >
            <option value="ALL">{t("contacts.all")}</option>
            <option value="CUSTOMER">{t("contacts.customers")}</option>
            <option value="SUPPLIER">{t("contacts.suppliers")}</option>
          </select>
        </div>
        {parties.isError ? (
          <p className={layout.errorState} role="alert">
            {t("contacts.loadFailed")}
          </p>
        ) : parties.isPending ? (
          <div className={layout.skeleton} style={{ height: 200 }} aria-hidden="true" />
        ) : filteredParties.length === 0 ? (
          <p className={layout.emptyState}>{parties.data.length === 0 ? t("contacts.none") : t("contacts.noMatch")}</p>
        ) : (
          <div className={ui.tableScroll} tabIndex={0}>
            <table className={`${ui.table} ${ui.tableStack}`}>
              <thead>
                <tr>
                  <th scope="col">{t("contacts.name")}</th>
                  <th scope="col">{t("contacts.type")}</th>
                  <th scope="col">{t("contacts.phone")}</th>
                  <th scope="col">{t("contacts.email")}</th>
                  <th scope="col" className={ui.numCol}>{t("contacts.balance")}</th>
                </tr>
              </thead>
              <tbody>
                {filteredParties.map((p) => (
                  <tr key={p.ID}>
                    <td data-primary>
                      <Link to="/contacts/$id" params={{ id: p.ID }} className={ui.linkRow}>
                        {p.LegalName}
                      </Link>
                    </td>
                    <td>
                      <span className={ui.badge} data-tone="neutral">
                        {t(`contacts.${p.PartyType === "BOTH" ? "both" : p.PartyType === "SUPPLIER" ? "supplier" : "customer"}`)}
                      </span>
                    </td>
                    <td data-label={t("contacts.phone")}>{p.Phone || <span className={ui.muted}>—</span>}</td>
                    <td data-label={t("contacts.email")}>{p.Email || <span className={ui.muted}>—</span>}</td>
                    <td className={`num ${ui.numCol}`} data-end>
                      <PartyBalanceCell partyId={p.ID} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <ImportPanel
        title={t("contacts.bulkImport")}
        path="/contacts/parties/import"
        mapColumns
        columns={["party_type (CUSTOMER/SUPPLIER/BOTH)", "legal_name", "phone", "email", "currency_code"]}
        onImported={() => void queryClient.invalidateQueries({ queryKey: ["parties"] })}
      />
    </div>
  );
}
