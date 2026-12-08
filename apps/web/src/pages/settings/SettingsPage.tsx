import { setRetailMode, useRetailMode } from "../../lib/retailMode";
import i18n from "../../i18n";
import { ShopAdmin } from "../../components/ShopAdmin";
import { LabelsFieldsSettings } from "../../components/LabelsFieldsSettings";
import { OnlinePaymentsSettings } from "../../components/OnlinePayPanels";
import { PriceRulePanel } from "../../components/PriceRulePanel";
import { DocumentStatusSettings } from "../../components/DocumentStatuses";
import { RemindersPanel } from "../../components/RemindersPanel";
import { ConnectPhonePanel } from "../../components/ConnectPhonePanel";
import { SyncPanel } from "../../components/SyncPanel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { Trans, useTranslation } from "react-i18next";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { LanguageSelect } from "../../components/LanguageSelect";
import { invoiceCurrencyKey, readInvoiceCurrency, saveInvoiceCurrency } from "../../lib/invoicePreferences";
import { useCurrencies } from "../../lib/reference";
import { LANGUAGES } from "../../i18n";
import modal from "../../components/Modal.module.css";
import { PasswordInput } from "../../components/PasswordInput";
import ui from "../../components/ui.module.css";
import { useAuth } from "../../auth/AuthProvider";
import { api, ApiError } from "../../lib/api-client";
import { GST_STATE_CODES } from "../../lib/gstStateCodes";
import { useTaxReference } from "../../lib/reference";
import { companyCurrency, useOrgContext, type Branch, type LegalEntity, type Warehouse } from "../../lib/useOrgContext";
import layout from "../DashboardPage.module.css";

/** Mirrors app.TeamMember (internal/modules/identity/app/service.go) as
 * serialized by httpapi's teamMemberDTO — no password hash ever crosses
 * this boundary. unrestricted/legal_entity_ids mirror that struct's own
 * doc comment: unrestricted true means every company, in which case
 * legal_entity_ids is omitted (never sent as a misleadingly empty
 * array). */
interface TeamMember {
  id: string;
  email: string;
  full_name: string;
  status: "ACTIVE" | "DISABLED";
  mfa_enabled: boolean;
  last_login_at?: string;
  created_at: string;
  unrestricted: boolean;
  legal_entity_ids?: string[];
}

const addMemberSchema = z
  .object({
    fullName: z.string().min(1, i18n.t("msgs.settingsPage.nameIsRequired")),
    email: z.string().min(1, i18n.t("msgs.settingsPage.emailIsRequired")).email(i18n.t("msgs.settingsPage.enterAValidEmailAddress")),
    password: z.string().min(12, i18n.t("msgs.settingsPage.useAtLeast12Characters")),
    confirmPassword: z.string().min(1, i18n.t("msgs.settingsPage.confirmThePassword")),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: i18n.t("msgs.settingsPage.passwordsDoNotMatch"),
    path: ["confirmPassword"],
  });
type AddMemberValues = z.infer<typeof addMemberSchema>;

/** Settings > Team — the only way, beyond the one-time /setup bootstrap,
 * to give someone else at this business their own login
 * (internal/modules/identity's POST /users, Stage 12). Every member
 * added here is a full Owner-equivalent peer, not a restricted role —
 * see app.Service.CreateTeamMember's doc comment for why v1 has no
 * lesser role to assign yet. */
/** One checkbox per company, "checked" meaning "this member can access
 * it" — shared by the add-member form and EditCompanyAccessModal below
 * so the two never drift into different interactions for the same
 * concept. uncheckedIds is the set of company ids the caller has
 * explicitly excluded; empty (the default) means every current AND
 * future company — sent to the backend as no restriction at all
 * (CreateTeamMemberParams.LegalEntityIDs/SetTeamMemberCompanyAccess's
 * own "empty means unrestricted" contract), not as an explicit list of
 * today's companies that a newly-added company wouldn't be in. */
function CompanyAccessCheckboxes({
  legalEntities,
  uncheckedIds,
  onToggle,
}: {
  legalEntities: LegalEntity[];
  uncheckedIds: Set<string>;
  onToggle: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={ui.field}>
      <span style={{ display: "block", marginBottom: 6 }}>{t("settings.companyAccess")}</span>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {legalEntities.map((le) => (
          <label key={le.ID} style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 400 }}>
            <input type="checkbox" checked={!uncheckedIds.has(le.ID)} onChange={() => onToggle(le.ID)} />
            {le.LegalName}
          </label>
        ))}
      </div>
      <p className={ui.muted} style={{ marginTop: 4 }}>
        {uncheckedIds.size === 0
          ? i18n.t("msgs.settingsPage.everyCompanyCheckedThisMember")
          : i18n.t("msgs.settingsPage.restrictedToTheCheckedCompanies")}
      </p>
    </div>
  );
}

/** Edit-time counterpart to the add-member form's own company-access
 * checkboxes — same CompanyAccessCheckboxes, same
 * PUT /users/{id}/company-access this member's initial grant already
 * used under the hood (identity.Service.SetTeamMemberCompanyAccess
 * shares its write path with CreateTeamMember, see that method's own
 * doc comment for why). */
function EditCompanyAccessModal({
  member,
  legalEntities,
  onOpenChange,
}: {
  member: TeamMember | null;
  legalEntities: LegalEntity[];
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [uncheckedIds, setUncheckedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!member) return;
    setUncheckedIds(member.unrestricted ? new Set() : new Set(legalEntities.map((le) => le.ID).filter((id) => !member.legal_entity_ids?.includes(id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member?.id]);

  const save = useMutation({
    mutationFn: () =>
      api.put(`/users/${member?.id}/company-access`, {
        legal_entity_ids: uncheckedIds.size === 0 ? [] : legalEntities.map((le) => le.ID).filter((id) => !uncheckedIds.has(id)),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["team-members"] });
      onOpenChange(false);
    },
  });

  if (!member) return null;

  function toggle(id: string) {
    setUncheckedIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className={modal.overlay} onClick={() => onOpenChange(false)}>
      <div className={modal.dialog} role="dialog" aria-modal="true" aria-label={`Company access for ${member.full_name}`} onClick={(e) => e.stopPropagation()}>
        <div className={modal.header}>
          <h2>Company access — {member.full_name}</h2>
          <button type="button" className={modal.closeButton} aria-label={t("settings.close")} onClick={() => onOpenChange(false)}>
            ×
          </button>
        </div>
        <div className={modal.body}>
          <CompanyAccessCheckboxes legalEntities={legalEntities} uncheckedIds={uncheckedIds} onToggle={toggle} />
          {save.isError ? (
            <p role="alert" style={{ color: "var(--color-negative)", margin: 0 }}>
              {save.error instanceof ApiError ? save.error.message : i18n.t("msgs.settingsPage.couldNotSaveCompanyAccess")}
            </p>
          ) : null}
        </div>
        <div className={modal.footer}>
          <button type="button" className={ui.btnSecondary} onClick={() => onOpenChange(false)}>
            {t("settings.cancel")}
          </button>
          <button type="button" className={ui.btnPrimary} disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

function TeamPanel() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const org = useOrgContext();
  const legalEntities = org.legalEntities ?? [];
  const legalEntityNameById = new Map(legalEntities.map((le) => [le.ID, le.LegalName]));
  const [showAddForm, setShowAddForm] = useState(false);
  const [uncheckedIds, setUncheckedIds] = useState<Set<string>>(new Set());
  const [editingMember, setEditingMember] = useState<TeamMember | null>(null);

  const members = useQuery({
    queryKey: ["team-members"],
    queryFn: () => api.getListField<TeamMember>("/users", "users"),
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<AddMemberValues>({ resolver: zodResolver(addMemberSchema) });

  const [serverError, setServerError] = useState<string | null>(null);

  function toggleCompany(id: string) {
    setUncheckedIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const onSubmit = async (values: AddMemberValues) => {
    setServerError(null);
    try {
      await api.post("/users", {
        full_name: values.fullName,
        email: values.email,
        password: values.password,
        legal_entity_ids: uncheckedIds.size === 0 ? undefined : legalEntities.map((le) => le.ID).filter((id) => !uncheckedIds.has(id)),
      });
      await queryClient.invalidateQueries({ queryKey: ["team-members"] });
      reset();
      setUncheckedIds(new Set());
      setShowAddForm(false);
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : i18n.t("msgs.settingsPage.couldNotAddThisTeam"));
    }
  };

  return (
    <div className={layout.panel}>
      <div className={ui.toolbar}>
        <h2 style={{ margin: 0 }}>{t("settings.team")}</h2>
        <div className={ui.toolbarSpacer} />
        {!showAddForm ? (
          <button type="button" className={ui.btnPrimary} onClick={() => setShowAddForm(true)}>
            {t("tail.addTeamMember")}
          </button>
        ) : null}
      </div>

      {showAddForm ? (
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        <form onSubmit={handleSubmit(onSubmit)} noValidate style={{ marginTop: 12, marginBottom: 20 }}>
          {serverError ? (
            <div className={ui.muted} role="alert" style={{ color: "var(--color-negative)", marginBottom: 8 }}>
              {serverError}
            </div>
          ) : null}
          <div className={ui.formGrid}>
            <div className={ui.field}>
              <label htmlFor="member-name">{t("settings.fullName")}</label>
              <input id="member-name" className={ui.input} autoComplete="name" {...register("fullName")} />
              {errors.fullName ? <p className={ui.muted}>{errors.fullName.message}</p> : null}
            </div>
            <div className={ui.field}>
              <label htmlFor="member-email">{t("settings.email")}</label>
              <input id="member-email" type="email" className={ui.input} autoComplete="username" {...register("email")} />
              {errors.email ? <p className={ui.muted}>{errors.email.message}</p> : null}
            </div>
            <div className={ui.field}>
              <label htmlFor="member-password">{t("settings.password")}</label>
              <input id="member-password" type="password" className={ui.input} autoComplete="new-password" {...register("password")} />
              {errors.password ? <p className={ui.muted}>{errors.password.message}</p> : null}
            </div>
            <div className={ui.field}>
              <label htmlFor="member-confirm">{t("settings.confirmPassword")}</label>
              <input id="member-confirm" type="password" className={ui.input} autoComplete="new-password" {...register("confirmPassword")} />
              {errors.confirmPassword ? <p className={ui.muted}>{errors.confirmPassword.message}</p> : null}
            </div>
            {/* Only worth showing once there's an actual choice to make —
                a single-company install (the overwhelming majority) never
                sees this. */}
            {legalEntities.length > 1 ? (
              <CompanyAccessCheckboxes legalEntities={legalEntities} uncheckedIds={uncheckedIds} onToggle={toggleCompany} />
            ) : null}
          </div>
          <div className={ui.formActions} style={{ marginTop: 12 }}>
            <button
              type="button"
              className={ui.btnSecondary}
              onClick={() => {
                setShowAddForm(false);
                setServerError(null);
                reset();
                setUncheckedIds(new Set());
              }}
            >
              {t("settings.cancel")}
            </button>
            <button type="submit" className={ui.btnPrimary} disabled={isSubmitting}>
              {isSubmitting ? "Adding…" : i18n.t("msgs.settingsPage.addTeamMember")}
            </button>
          </div>
        </form>
      ) : null}

      {members.isPending ? (
        <div className={layout.skeleton} style={{ height: 120 }} aria-hidden="true" />
      ) : members.isError ? (
        <p className={layout.errorState} role="alert">
          {members.error instanceof ApiError ? members.error.message : "Couldn't load your team."}
        </p>
      ) : (
        <div className={ui.tableScroll} tabIndex={0}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{t("settings.name")}</th>
                <th>{t("settings.email")}</th>
                <th>{t("settings.status")}</th>
                <th>2FA</th>
                {legalEntities.length > 1 ? <th>{t("settings.companies")}</th> : null}
                <th>{t("settings.lastLogin")}</th>
                {legalEntities.length > 1 ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {members.data?.map((m) => (
                <tr key={m.id}>
                  <td>{m.full_name}</td>
                  <td>{m.email}</td>
                  <td>
                    <span className={ui.badge} data-tone={m.status === "ACTIVE" ? "positive" : "neutral"}>
                      {m.status === "ACTIVE" ? "Active" : "Disabled"}
                    </span>
                  </td>
                  <td>
                    <span className={ui.badge} data-tone={m.mfa_enabled ? "positive" : "neutral"}>
                      {m.mfa_enabled ? "Enabled" : "Off"}
                    </span>
                  </td>
                  {legalEntities.length > 1 ? (
                    <td>
                      {m.unrestricted
                        ? i18n.t("msgs.settingsPage.allCompanies")
                        : (m.legal_entity_ids ?? []).map((id) => legalEntityNameById.get(id) ?? "—").join(", ") || "None"}
                    </td>
                  ) : null}
                  <td>{m.last_login_at ? new Date(m.last_login_at).toLocaleString() : "Never"}</td>
                  {legalEntities.length > 1 ? (
                    <td>
                      <button type="button" className={ui.btnGhost} onClick={() => setEditingMember(m)}>
                        {t("settings.editCompanies")}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <EditCompanyAccessModal member={editingMember} legalEntities={legalEntities} onOpenChange={(open) => !open && setEditingMember(null)} />
    </div>
  );
}

/** Recovery path for a legal entity that was bootstrapped before it had a
 * state set (docs/adr/0007) — without one, that entity can never finalize
 * a single invoice. Also lets a business add/correct its GSTIN later. */
function GSTDetailsForm({ legalEntityId, currentGSTIN, currentStateCode }: { legalEntityId: string; currentGSTIN: string; currentStateCode: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [gstin, setGstin] = useState(currentGSTIN);
  const [stateCode, setStateCode] = useState(currentStateCode);

  const save = useMutation({
    mutationFn: () => api.put(`/legal-entities/${legalEntityId}/gst`, { gstin, gst_state_code: stateCode }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["legal-entities"] });
    },
  });

  const dirty = gstin !== currentGSTIN || stateCode !== currentStateCode;

  return (
    <div className={ui.formGrid} style={{ marginTop: 12 }}>
      <div className={ui.field}>
        <label htmlFor="settings-gst-state">{t("settings.businessState")}</label>
        <select id="settings-gst-state" className={ui.select} value={stateCode} onChange={(e) => setStateCode(e.target.value)}>
          <option value="" disabled>
            {t("settings.selectAState")}
          </option>
          {GST_STATE_CODES.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name}
            </option>
          ))}
        </select>
        {!currentStateCode ? (
          <p className={ui.muted} style={{ marginTop: 4 }}>
            {t("settings.noStateSetYetYou")}
          </p>
        ) : null}
      </div>
      <div className={ui.field}>
        <label htmlFor="settings-gstin">{t("settings.gstinOptional")}</label>
        <input id="settings-gstin" className={ui.input} placeholder={t("settings.leaveBlankIfNotGst")} value={gstin} onChange={(e) => setGstin(e.target.value)} />
      </div>
      <button type="button" className={ui.btnPrimary} style={{ gridColumn: "1 / -1", justifySelf: "start" }} disabled={!dirty || !stateCode || save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? "Saving…" : i18n.t("msgs.settingsPage.saveGstDetails")}
      </button>
      {save.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)" }}>
          {save.error instanceof ApiError ? save.error.message : i18n.t("msgs.settingsPage.couldNotSaveGstDetails")}
        </p>
      ) : null}
      {save.isSuccess ? <p style={{ color: "var(--color-positive)" }}>{t("settings.saved")}</p> : null}
    </div>
  );
}

/** Tax details for a company outside India: the tax ID printed on invoices and,
 * for the US, the states where sales tax is collected. Indian companies use
 * GSTDetailsForm instead. */
function InternationalTaxForm({ legalEntity }: { legalEntity: LegalEntity }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const ref = useTaxReference(legalEntity.CountryCode);
  const [taxId, setTaxId] = useState(legalEntity.TaxID ?? "");
  const [regions, setRegions] = useState<string[]>(legalEntity.USCollectionRegions ?? []);
  const isUS = legalEntity.CountryCode === "US";

  const save = useMutation({
    mutationFn: async () => {
      let saved = await api.put<LegalEntity>(`/legal-entities/${legalEntity.ID}/tax-id`, { tax_id: taxId });
      if (isUS) saved = await api.put<LegalEntity>(`/legal-entities/${legalEntity.ID}/us-collection-regions`, { regions });
      return saved;
    },
    onSuccess: (saved) => {
      // Show what the server actually stored (it trims and upper-cases the ID).
      setTaxId(saved.TaxID ?? "");
      setRegions(saved.USCollectionRegions ?? []);
      void queryClient.invalidateQueries({ queryKey: ["legal-entities"] });
    },
  });
  const dirty = taxId !== (legalEntity.TaxID ?? "") || (isUS && regions.join() !== (legalEntity.USCollectionRegions ?? []).join());
  const states = Object.entries(ref.data?.state_base_rates ?? {}).sort(([a], [b]) => a.localeCompare(b));

  return (
    <div className={ui.formGrid} style={{ marginTop: 12 }}>
      <div className={ui.field}>
        <label htmlFor="settings-tax-id">{t("tax.sellerTaxId")}</label>
        <input id="settings-tax-id" className={ui.input} value={taxId} maxLength={40} onChange={(e) => setTaxId(e.target.value)} />
        <p className={ui.muted} style={{ marginTop: 4 }}>
          {t("tax.sellerTaxIdHelp")}
        </p>
      </div>
      {isUS ? (
        <fieldset className={ui.field} style={{ border: 0, padding: 0, margin: 0 }}>
          <legend>{t("tax.collectionRegions")}</legend>
          <p className={ui.muted}>{t("tax.collectionRegionsHelp")}</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px", maxHeight: 220, overflowY: "auto" }}>
            {states.map(([code, rate]) => (
              <label key={code} style={{ display: "flex", gap: 6, alignItems: "center", minHeight: 32 }}>
                <input
                  type="checkbox"
                  checked={regions.includes(code)}
                  onChange={(e) => setRegions((cur) => (e.target.checked ? [...cur, code].sort() : cur.filter((r) => r !== code)))}
                />
                {t("tax.rateLabel", { code, rate })}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {ref.data ? <p className={ui.muted}>{t("tax.sectionHelp", { version: ref.data.rate_pack_version })}</p> : null}
      <button type="button" className={ui.btnPrimary} disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? "…" : t("tax.saveTaxDetails")}
      </button>
      {save.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)" }}>
          {save.error instanceof ApiError ? save.error.message : t("tax.saveFailed")}
        </p>
      ) : null}
      {save.isSuccess && !dirty ? <p style={{ color: "var(--color-positive)" }}>{t("tax.saved")}</p> : null}
    </div>
  );
}

const MAX_LOGO_BYTES = 2_000_000;

interface InvoiceBrandingFields {
  phone: string;
  email: string;
  website: string;
  address: string;
  pincode: string;
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  upiId: string;
  authorizedSignatoryName: string;
  defaultTermsAndConditions: string;
}

function invoiceBrandingFieldsFrom(le: LegalEntity): InvoiceBrandingFields {
  return {
    phone: le.Phone,
    email: le.Email,
    website: le.Website,
    address: le.Address,
    pincode: le.Pincode,
    bankName: le.BankName,
    bankAccountNumber: le.BankAccountNumber,
    bankIfsc: le.BankIFSC,
    upiId: le.UPIID,
    authorizedSignatoryName: le.AuthorizedSignatoryName,
    defaultTermsAndConditions: le.DefaultTermsAndConditions,
  };
}

/** Everything a printed invoice/quotation/receipt can show beyond GSTIN —
 * logo, contact details, bank account, UPI ID, signatory, and a default
 * terms-and-conditions text. The print templates
 * (internal/modules/sales/printing) have supported rendering all of this
 * since Stage 5b; this is the first screen that lets anyone actually set
 * it (migrations/0034). */
function InvoiceBrandingForm({ legalEntity }: { legalEntity: LegalEntity }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // India prints GSTIN/IFSC/UPI/PIN; elsewhere the bank block is an IBAN and BIC/SWIFT.
  const brandingIsIndia = !legalEntity.CountryCode || legalEntity.CountryCode === "IN";
  const [fields, setFields] = useState<InvoiceBrandingFields>(() => invoiceBrandingFieldsFrom(legalEntity));
  const [logoFile, setLogoFile] = useState<{ base64: string; previewUrl: string } | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);

  const currentLogoUrl = legalEntity.LogoPNG ? `data:image/png;base64,${legalEntity.LogoPNG}` : null;
  const previewUrl = logoFile ? logoFile.previewUrl : removeLogo ? null : currentLogoUrl;

  const save = useMutation({
    mutationFn: () =>
      api.put(`/legal-entities/${legalEntity.ID}/invoice-branding`, {
        phone: fields.phone,
        email: fields.email,
        website: fields.website,
        address: fields.address,
        pincode: fields.pincode,
        bank_name: fields.bankName,
        bank_account_number: fields.bankAccountNumber,
        bank_ifsc: fields.bankIfsc,
        upi_id: fields.upiId,
        authorized_signatory_name: fields.authorizedSignatoryName,
        default_terms_and_conditions: fields.defaultTermsAndConditions,
        ...(logoFile ? { logo_png_base64: logoFile.base64 } : {}),
        ...(removeLogo && !logoFile ? { remove_logo: true } : {}),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["legal-entities"] });
      setLogoFile(null);
      setRemoveLogo(false);
    },
  });

  const setField = (key: keyof InvoiceBrandingFields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setFields((f) => ({ ...f, [key]: e.target.value }));

  const onLogoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setLogoError(null);
    const file = e.target.files?.[0];
    e.target.value = ""; // clear so re-selecting the same file still fires onChange
    if (!file) return;
    if (file.size > MAX_LOGO_BYTES) {
      setLogoError(i18n.t("msgs.settingsPage.logoImageIsTooLarge"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      setLogoFile({ base64: dataUrl.slice(dataUrl.indexOf(",") + 1), previewUrl: dataUrl });
      setRemoveLogo(false);
    };
    reader.onerror = () => setLogoError(i18n.t("msgs.settingsPage.couldNotReadThisFile"));
    reader.readAsDataURL(file);
  };

  const dirty = JSON.stringify(fields) !== JSON.stringify(invoiceBrandingFieldsFrom(legalEntity)) || !!logoFile || removeLogo;

  return (
    <div className={layout.panel}>
      <h2>{t("settings.invoiceBranding")}</h2>
      <p className={layout.subtitle} style={{ marginBottom: 16 }}>
        {t("settings.shownOnEveryPrintedInvoice")}
      </p>

      <div style={{ display: "flex", gap: 16, alignItems: "center", marginBottom: 20 }}>
        <div
          style={{
            width: 72,
            height: 72,
            borderRadius: 8,
            border: "1px dashed var(--color-border-strong)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            flexShrink: 0,
            background: "var(--color-surface-alt)",
          }}
        >
          {previewUrl ? (
            <img src={previewUrl} alt={t("settings.businessLogo")} style={{ maxWidth: "100%", maxHeight: "100%" }} />
          ) : (
            <span className={ui.muted} style={{ fontSize: 11 }}>
              {t("settings.noLogo")}
            </span>
          )}
        </div>
        <div>
          <label className={ui.btnSecondary} style={{ cursor: "pointer" }}>
            {previewUrl ? i18n.t("msgs.settingsPage.changeLogo") : i18n.t("msgs.settingsPage.uploadLogo")}
            <input type="file" accept="image/png,image/jpeg,image/gif" onChange={onLogoChange} style={{ display: "none" }} />
          </label>
          {previewUrl ? (
            <button
              type="button"
              className={ui.btnSecondary}
              style={{ marginLeft: 8 }}
              onClick={() => {
                setLogoFile(null);
                setRemoveLogo(true);
              }}
            >
              {t("settings.remove")}
            </button>
          ) : null}
          <p className={ui.muted} style={{ marginTop: 6 }}>
            {t("tail.logoHelp")}
          </p>
          {logoError ? (
            <p role="alert" style={{ color: "var(--color-negative)", marginTop: 4 }}>
              {logoError}
            </p>
          ) : null}
        </div>
      </div>

      <div className={ui.formGrid}>
        <div className={ui.field}>
          <label htmlFor="ib-phone">{t("settings.phone")}</label>
          <input id="ib-phone" className={ui.input} value={fields.phone} onChange={setField("phone")} />
        </div>
        <div className={ui.field}>
          <label htmlFor="ib-email">{t("settings.email")}</label>
          <input id="ib-email" type="email" className={ui.input} value={fields.email} onChange={setField("email")} />
        </div>
        <div className={ui.field}>
          <label htmlFor="ib-website">{t("settings.website")}</label>
          <input id="ib-website" className={ui.input} value={fields.website} onChange={setField("website")} />
        </div>
        <div className={ui.field} style={{ gridColumn: "1 / -1" }}>
          <label htmlFor="ib-address">{t("settings.businessAddress")}</label>
          <textarea
            id="ib-address"
            className={ui.input}
            rows={2}
            value={fields.address}
            onChange={setField("address")}
            placeholder={t("settings.shownUnderYourBusinessName")}
          />
        </div>
        {brandingIsIndia ? (
        <div className={ui.field}>
          <label htmlFor="ib-pincode">{t("settings.pinCode")}</label>
          <input
            id="ib-pincode"
            className={ui.input}
            inputMode="numeric"
            maxLength={6}
            value={fields.pincode}
            onChange={setField("pincode")}
            placeholder={t("settings.6DigitPinCode")}
          />
          <p className={ui.muted} style={{ marginTop: 4 }}>
            {t("settings.pinRequired")}
          </p>
        </div>
        ) : null}
        <div className={ui.field}>
          <label htmlFor="ib-bank-name">{t("settings.bankName")}</label>
          <input id="ib-bank-name" className={ui.input} value={fields.bankName} onChange={setField("bankName")} />
        </div>
        <div className={ui.field}>
          <label htmlFor="ib-bank-account">{brandingIsIndia ? i18n.t("msgs.settingsPage.accountNumber") : "IBAN"}</label>
          <input id="ib-bank-account" className={ui.input} value={fields.bankAccountNumber} onChange={setField("bankAccountNumber")} />
        </div>
        <div className={ui.field}>
          <label htmlFor="ib-bank-ifsc">{brandingIsIndia ? "IFSC" : "BIC / SWIFT"}</label>
          <input id="ib-bank-ifsc" className={ui.input} value={fields.bankIfsc} onChange={setField("bankIfsc")} />
        </div>
        {brandingIsIndia ? (
          <div className={ui.field}>
            <label htmlFor="ib-upi">{t("settings.upiId")}</label>
            <input id="ib-upi" className={ui.input} placeholder={t("settings.yourshopBank")} value={fields.upiId} onChange={setField("upiId")} />
          </div>
        ) : null}
        <div className={ui.field}>
          <label htmlFor="ib-signatory">{t("settings.authorizedSignatoryName")}</label>
          <input id="ib-signatory" className={ui.input} value={fields.authorizedSignatoryName} onChange={setField("authorizedSignatoryName")} />
        </div>
        <div className={ui.field} style={{ gridColumn: "1 / -1" }}>
          <label htmlFor="ib-terms">{t("settings.defaultTerms")}</label>
          <textarea
            id="ib-terms"
            className={ui.input}
            rows={2}
            value={fields.defaultTermsAndConditions}
            onChange={setField("defaultTermsAndConditions")}
            placeholder={t("settings.printedOnEveryInvoiceUnless")}
          />
        </div>
      </div>

      <div className={ui.formActions} style={{ marginTop: 16 }}>
        <button type="button" className={ui.btnPrimary} disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? "Saving…" : i18n.t("msgs.settingsPage.saveInvoiceBranding")}
        </button>
      </div>
      {save.isError ? (
        <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
          {save.error instanceof ApiError ? save.error.message : i18n.t("msgs.settingsPage.couldNotSaveInvoiceBranding")}
        </p>
      ) : null}
      {save.isSuccess && !dirty ? <p style={{ color: "var(--color-positive)", marginTop: 8 }}>{t("settings.saved")}</p> : null}
    </div>
  );
}

/** POST /auth/change-password existed with zero frontend callers — the
 * only way to change a password was to log out and go through
 * forgot-password, which is a strange thing to make someone do who is
 * already logged in and knows their current password. Clears the
 * session cookie server-side on success (identity/httpapi's own
 * doc comment), so this also clears local session state and returns to
 * Sign-in with the new password ready to use, rather than leaving a
 * stale "logged in" UI up against a session the server just revoked.
 */
function ChangePasswordPanel() {
  const { t } = useTranslation();
  const { logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const change = useMutation({
    mutationFn: () => api.post("/auth/change-password", { current_password: currentPassword, new_password: newPassword, confirm_password: confirmPassword }),
    // logout() itself now navigates to /login (see AuthProvider) — this
    // used to also call navigate() here because logout() didn't yet.
    onSuccess: () => logout(),
  });

  const mismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;

  return (
    <div className={layout.panel}>
      <h2>{t("settings.changePassword")}</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (currentPassword && newPassword && !mismatch) change.mutate();
        }}
      >
        <div className={ui.formGrid}>
          <div className={ui.field}>
            <label htmlFor="current-password">{t("settings.currentPassword")}</label>
            <PasswordInput id="current-password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
          </div>
          <div className={ui.field}>
            <label htmlFor="new-password">{t("settings.newPassword")}</label>
            <PasswordInput id="new-password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          </div>
          <div className={ui.field}>
            <label htmlFor="confirm-new-password">{t("settings.confirmNewPassword")}</label>
            <PasswordInput id="confirm-new-password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
            {mismatch ? (
              <p style={{ color: "var(--color-negative)", fontSize: "var(--text-xs)", margin: "4px 0 0" }}>{t("settings.passwordsDonTMatch")}</p>
            ) : null}
          </div>
        </div>
        <div className={ui.formActions} style={{ marginTop: 16 }}>
          <button type="submit" className={ui.btnPrimary} disabled={!currentPassword || !newPassword || mismatch || change.isPending}>
            {change.isPending ? "Changing…" : i18n.t("msgs.settingsPage.changePassword")}
          </button>
        </div>
        {change.isError ? (
          <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
            {change.error instanceof ApiError ? change.error.message : i18n.t("msgs.settingsPage.couldNotChangeYourPassword")}
          </p>
        ) : null}
      </form>
    </div>
  );
}

interface BankAccount {
  ID: string;
  Name: string;
  Kind: "BANK" | "CASH";
  AccountNumber: string;
  BankName: string;
  IFSCCode: string;
  IBAN?: string;
  BIC?: string;
  IsActive: boolean;
}

/** POST/GET /accounting/bank-accounts had zero frontend callers — every
 * receipt or payment recorded anywhere in the app (RecordReceipt/
 * RecordPayment's own BankAccountID plumbing) silently posted to the
 * Cash ledger account no matter what "method" (UPI, card, bank
 * transfer...) was picked in that form, since nothing ever supplied a
 * real bank_account_id for it to resolve instead. This panel is what
 * makes a real bank account existablE at all; PaymentPanel now lets one
 * be picked once this exists. */
function BankAccountsPanel({ legalEntityId }: { legalEntityId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const org = useOrgContext();
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"BANK" | "CASH">("BANK");
  const [accountNumber, setAccountNumber] = useState("");
  const [bankName, setBankName] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [iban, setIban] = useState("");
  const [bic, setBic] = useState("");
  // IFSC is an Indian identifier. Everywhere else the account is an IBAN plus BIC.
  // A blank country counts as India, as in the company branding form.
  const usesIfsc = !org.legalEntity?.CountryCode || org.legalEntity.CountryCode === "IN";

  const accounts = useQuery({
    queryKey: ["bank-accounts"],
    queryFn: () => api.get<BankAccount[]>("/accounting/bank-accounts"),
  });

  const create = useMutation({
    mutationFn: () =>
      api.post("/accounting/bank-accounts", {
        legal_entity_id: legalEntityId,
        name,
        kind,
        account_number: accountNumber,
        bank_name: bankName,
        ifsc_code: usesIfsc ? ifsc : "",
        iban: usesIfsc ? "" : iban,
        bic: usesIfsc ? "" : bic,
        currency_code: companyCurrency(org),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["bank-accounts"] });
      setName("");
      setAccountNumber("");
      setBankName("");
      setIfsc("");
      setIban("");
      setBic("");
      setShowForm(false);
    },
  });

  return (
    <div className={layout.panel}>
      <div className={ui.toolbar}>
        <h2 style={{ margin: 0 }}>{t("settings.bankAccounts")}</h2>
        <div className={ui.toolbarSpacer} />
        {!showForm ? (
          <button type="button" className={ui.btnPrimary} onClick={() => setShowForm(true)}>
            {t("tail.newBankAccount")}
          </button>
        ) : null}
      </div>
      <p className={layout.subtitle} style={{ marginBottom: 16 }}>
        {t("settings.letsAReceiptOrPayment")}
      </p>

      {showForm ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
          style={{ marginBottom: 20 }}
        >
          <div className={ui.formGrid}>
            <div className={ui.field}>
              <label htmlFor="bank-name">{t("settings.label")}</label>
              <input id="bank-name" className={ui.input} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("settings.eGHdfcCurrentAccount")} required />
            </div>
            <div className={ui.field}>
              <label htmlFor="bank-kind">{t("settings.type")}</label>
              <select id="bank-kind" className={ui.select} value={kind} onChange={(e) => setKind(e.target.value as "BANK" | "CASH")}>
                <option value="BANK">{t("settings.bank")}</option>
                <option value="CASH">{t("settings.cashDrawer")}</option>
              </select>
            </div>
            {kind === "BANK" ? (
              <>
                <div className={ui.field}>
                  <label htmlFor="bank-institution">{t("settings.bankName")}</label>
                  <input id="bank-institution" className={ui.input} value={bankName} onChange={(e) => setBankName(e.target.value)} />
                </div>
                <div className={ui.field}>
                  <label htmlFor="bank-account-number">{t("settings.accountNumber")}</label>
                  <input id="bank-account-number" className={ui.input} value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} />
                </div>
                {usesIfsc ? (
                  <div className={ui.field}>
                    <label htmlFor="bank-ifsc">{t("settings.ifsc")}</label>
                    <input id="bank-ifsc" className={ui.input} value={ifsc} onChange={(e) => setIfsc(e.target.value)} />
                  </div>
                ) : (
                  <>
                    <div className={ui.field}>
                      <label htmlFor="bank-iban">IBAN</label>
                      <input id="bank-iban" className={ui.input} value={iban} onChange={(e) => setIban(e.target.value)} autoComplete="off" spellCheck={false} />
                    </div>
                    <div className={ui.field}>
                      <label htmlFor="bank-bic">BIC / SWIFT</label>
                      <input id="bank-bic" className={ui.input} value={bic} onChange={(e) => setBic(e.target.value)} autoComplete="off" spellCheck={false} />
                    </div>
                  </>
                )}
              </>
            ) : null}
          </div>
          <div className={ui.formActions} style={{ marginTop: 12 }}>
            <button type="button" className={ui.btnSecondary} onClick={() => setShowForm(false)}>
              {t("settings.cancel")}
            </button>
            <button type="submit" className={ui.btnPrimary} disabled={!name.trim() || create.isPending}>
              {create.isPending ? "Adding…" : "Add"}
            </button>
          </div>
          {create.isError ? (
            <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
              {create.error instanceof ApiError ? create.error.message : i18n.t("msgs.settingsPage.couldNotAddThisBank")}
            </p>
          ) : null}
        </form>
      ) : null}

      {accounts.isPending ? (
        <div className={layout.skeleton} style={{ height: 80 }} aria-hidden="true" />
      ) : (accounts.data ?? []).length === 0 ? (
        <p className={layout.emptyState}>{t("settings.noBankAccountsYetReceipts")}</p>
      ) : (
        <div className={ui.tableScroll} tabIndex={0}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th scope="col">{t("settings.label")}</th>
                <th scope="col">{t("settings.type")}</th>
                <th scope="col">{t("settings.bank")}</th>
                <th scope="col">{t("settings.accountNo")}</th>
              </tr>
            </thead>
            <tbody>
              {(accounts.data ?? []).map((a) => (
                <tr key={a.ID}>
                  <td>{a.Name}</td>
                  <td>
                    <span className={ui.badge} data-tone={a.Kind === "CASH" ? "neutral" : "positive"}>
                      {a.Kind === "CASH" ? "Cash" : "Bank"}
                    </span>
                  </td>
                  <td>{a.BankName || "—"}</td>
                  <td>{a.AccountNumber || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** A single branch's warehouse list plus its own "+ New warehouse" form
 * — nested inside BranchesPanel below, one per branch. Query key
 * ["warehouses", branchId] deliberately matches useOrgContext's own key
 * for the same endpoint, so adding a warehouse here also refreshes
 * whatever screen is using "the" default warehouse via that hook. */
function WarehousesForBranch({ branchId }: { branchId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");

  const warehouses = useQuery({
    queryKey: ["warehouses", branchId],
    queryFn: () => api.getListField<Warehouse>(`/branches/${branchId}/warehouses`, "warehouses"),
  });

  const create = useMutation({
    mutationFn: () => api.post("/warehouses", { branch_id: branchId, code, name }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["warehouses", branchId] });
      setCode("");
      setName("");
      setShowForm(false);
    },
  });

  return (
    <div style={{ marginTop: 8, paddingLeft: 16, borderLeft: "2px solid var(--color-border)" }}>
      {warehouses.isPending ? (
        <div className={layout.skeleton} style={{ height: 40 }} aria-hidden="true" />
      ) : (warehouses.data ?? []).length === 0 ? (
        <p className={ui.muted} style={{ margin: "4px 0" }}>
          {t("settings.noWarehousesInThisBranch")}
        </p>
      ) : (
        <ul style={{ listStyle: "none", margin: "4px 0", padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          {(warehouses.data ?? []).map((w) => (
            <li key={w.ID} className={ui.muted}>
              {w.Name} <span className={ui.muted}>({w.Code})</span>
            </li>
          ))}
        </ul>
      )}
      {showForm ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim() && name.trim()) create.mutate();
          }}
          style={{ display: "flex", gap: 8, alignItems: "flex-end", marginTop: 8, flexWrap: "wrap" }}
        >
          <div className={ui.field}>
            <label htmlFor={`wh-code-${branchId}`}>{t("settings.code")}</label>
            <input id={`wh-code-${branchId}`} className={ui.input} style={{ width: 100 }} value={code} onChange={(e) => setCode(e.target.value)} required />
          </div>
          <div className={ui.field}>
            <label htmlFor={`wh-name-${branchId}`}>{t("settings.name")}</label>
            <input id={`wh-name-${branchId}`} className={ui.input} value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <button type="submit" className={ui.btnPrimary} disabled={!code.trim() || !name.trim() || create.isPending}>
            {create.isPending ? "Adding…" : "Add"}
          </button>
          <button type="button" className={ui.btnSecondary} onClick={() => setShowForm(false)}>
            {t("settings.cancel")}
          </button>
          {create.isError ? (
            <p role="alert" style={{ color: "var(--color-negative)", width: "100%", margin: 0 }}>
              {create.error instanceof ApiError ? create.error.message : i18n.t("msgs.settingsPage.couldNotAddThisWarehouse")}
            </p>
          ) : null}
        </form>
      ) : (
        <button type="button" className={ui.btnGhost} style={{ marginTop: 4 }} onClick={() => setShowForm(true)}>
          {t("tail.newWarehouse")}
        </button>
      )}
    </div>
  );
}

/** Branches & Warehouses — internal/modules/organisation's Create/List
 * Branch/Warehouse endpoints existed with zero frontend callers.
 * useOrgContext.ts's own doc comment already explains why almost every
 * screen just resolves "the" first branch/warehouse rather than making
 * every document-creation screen pick one — that stays true here; this
 * panel only lets a genuinely multi-branch business SEE and ADD its
 * branches/warehouses, not choose which one a given sale posts against
 * (a separate, larger scope). Scoped to one legal entity (org.legalEntity)
 * — same assumption BankAccountsPanel above already makes. */
function BranchesPanel({ legalEntityId }: { legalEntityId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [timezone, setTimezone] = useState("Asia/Kolkata");

  const branches = useQuery({
    queryKey: ["branches"],
    queryFn: () => api.getListField<Branch>("/branches", "branches"),
  });

  const create = useMutation({
    mutationFn: () => api.post("/branches", { legal_entity_id: legalEntityId, code, name, timezone }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["branches"] });
      setCode("");
      setName("");
      setShowForm(false);
    },
  });

  return (
    <div className={layout.panel}>
      <div className={ui.toolbar}>
        <h2 style={{ margin: 0 }}>{t("settings.branchesWarehouses")}</h2>
        <div className={ui.toolbarSpacer} />
        {!showForm ? (
          <button type="button" className={ui.btnPrimary} onClick={() => setShowForm(true)}>
            {t("tail.newBranch")}
          </button>
        ) : null}
      </div>
      <p className={layout.subtitle} style={{ marginBottom: 16 }}>
        {t("settings.mostBusinessesOnlyNeedOne")}
      </p>

      {showForm ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim() && name.trim()) create.mutate();
          }}
          style={{ marginBottom: 20 }}
        >
          <div className={ui.formGrid}>
            <div className={ui.field}>
              <label htmlFor="branch-code">{t("settings.code")}</label>
              <input id="branch-code" className={ui.input} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("settings.eGBlr")} required />
            </div>
            <div className={ui.field}>
              <label htmlFor="branch-name">{t("settings.name")}</label>
              <input id="branch-name" className={ui.input} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("settings.eGBengaluruStore")} required />
            </div>
            <div className={ui.field}>
              <label htmlFor="branch-timezone">{t("settings.timezone")}</label>
              <input id="branch-timezone" className={ui.input} value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder={t("settings.eGAsiaKolkata")} />
            </div>
          </div>
          <div className={ui.formActions} style={{ marginTop: 12 }}>
            <button type="button" className={ui.btnSecondary} onClick={() => setShowForm(false)}>
              {t("settings.cancel")}
            </button>
            <button type="submit" className={ui.btnPrimary} disabled={!code.trim() || !name.trim() || create.isPending}>
              {create.isPending ? "Adding…" : "Add"}
            </button>
          </div>
          {create.isError ? (
            <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
              {create.error instanceof ApiError ? create.error.message : i18n.t("msgs.settingsPage.couldNotAddThisBranch")}
            </p>
          ) : null}
        </form>
      ) : null}

      {branches.isPending ? (
        <div className={layout.skeleton} style={{ height: 80 }} aria-hidden="true" />
      ) : (branches.data ?? []).length === 0 ? (
        <p className={layout.emptyState}>{t("settings.noBranchesYet")}</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {(branches.data ?? []).map((b) => (
            <div key={b.ID}>
              <strong>{b.Name}</strong> <span className={ui.muted}>({b.Code})</span>
              <WarehousesForBranch branchId={b.ID} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function InvoiceLanguageForm({ legalEntity }: { legalEntity: LegalEntity }) {
  const { t } = useTranslation();
  const { session } = useAuth();
  const currencies = useCurrencies();
  const preferenceKey = invoiceCurrencyKey(session?.organisationId ?? "", session?.userId ?? "", legalEntity.ID);
  const [currency, setCurrency] = useState(() => readInvoiceCurrency(preferenceKey, legalEntity.BaseCurrencyCode));
  const [currencyStatus, setCurrencyStatus] = useState("");
  const queryClient = useQueryClient();
  const [language, setLanguage] = useState(legalEntity.InvoiceLanguage || "");
  const save = useMutation({
    mutationFn: () => api.put(`/legal-entities/${legalEntity.ID}/invoice-language`, { language }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["legal-entities"] }),
  });
  return <section className={layout.panel} aria-labelledby="invoice-preferences">
    <h2 id="invoice-preferences">{t("settings.languageAndCurrency")}</h2>
    <LanguageSelect />
    <RetailModeToggle />
    <div className={ui.field} style={{ marginTop: 16 }}>
      <label htmlFor="preferred-invoice-currency">{t("settings.newInvoiceCurrencyThisBrowser")}</label>
      <select id="preferred-invoice-currency" className={ui.select} value={currency} disabled={currencies.isPending || currencies.isError} onChange={e => {
        setCurrency(e.target.value);
        setCurrencyStatus(saveInvoiceCurrency(preferenceKey, e.target.value) ? i18n.t("msgs.settingsPage.currencyPreferenceSaved") : i18n.t("msgs.settingsPage.browserStorageIsUnavailableThis"));
      }}>
        <option value={legalEntity.BaseCurrencyCode}>{t("settings.bookCurrency", { code: legalEntity.BaseCurrencyCode })}</option>
        {(currencies.data ?? []).filter(c => c.code !== legalEntity.BaseCurrencyCode).map(c => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
      </select>
      {currencies.isError ? <p role="alert">{t("settings.couldNotLoadCurrencies")} <button type="button" onClick={() => void currencies.refetch()}>{t("settings.retry")}</button></p> : null}
      {currencyStatus ? <p role="status">{currencyStatus}</p> : null}
    </div>
    <form onSubmit={(event) => { event.preventDefault(); save.mutate(); }} style={{ marginTop: 16 }}>
      <div className={ui.field}>
        <label htmlFor="invoice-language-default">{t("settings.defaultInvoiceLanguage")}</label>
        <select id="invoice-language-default" className={ui.select} value={language} onChange={(e) => { setLanguage(e.target.value); save.reset(); }}>
          <option value="">{t("settings.companyCountryDefault")}</option>
          {LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}
        </select>
      </div>
      <p className={ui.muted}>Book currency: {legalEntity.BaseCurrencyCode}. Choose another invoice currency and its exchange rate when starting a sale. Changing print language does not change tax treatment.</p>
      <button className={ui.btnPrimary} type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save invoice language"}</button>
      {save.isSuccess ? <p role="status">{t("settings.saved")}</p> : null}
      {save.isError ? <p role="alert">{save.error instanceof Error ? save.error.message : i18n.t("msgs.settingsPage.couldNotSaveInvoiceLanguage")}</p> : null}
    </form>
  </section>;
}

export function SettingsPage() {
  const { t } = useTranslation();
  const org = useOrgContext();

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("settings.settings")}</h1>
          <p className={layout.subtitle}>{t("settings.yourBusinessLegalEntityBranch")}</p>
        </div>
      </div>

      <div className={layout.panel}>
        {org.isPending ? (
          <div className={layout.skeleton} style={{ height: 160 }} aria-hidden="true" />
        ) : org.isError ? (
          <p className={layout.errorState} role="alert">
            {t("settings.couldnTLoadYourBusiness")}
          </p>
        ) : (
          <>
            <dl style={{ display: "grid", gridTemplateColumns: "180px 1fr", rowGap: 12 }}>
              <dt className={layout.subtitle}>{t("settings.business")}</dt>
              <dd>{org.organisation?.Name}</dd>
              <dt className={layout.subtitle}>{t("settings.legalEntity")}</dt>
              <dd>{org.legalEntity?.LegalName}</dd>
              <dt className={layout.subtitle}>{t("settings.branch")}</dt>
              <dd>{org.branch?.Name}</dd>
              <dt className={layout.subtitle}>{t("settings.warehouse")}</dt>
              <dd>{org.warehouse?.Name}</dd>
              <dt className={layout.subtitle}>{t("settings.currency")}</dt>
              <dd>{org.organisation?.DefaultCurrencyCode}</dd>
            </dl>
            {org.legalEntity && org.legalEntity.CountryCode !== "IN" ? (
              // Keyed only by the company, not by its saved values: remounting on save would
                // reset the form and wipe the "Saved." confirmation.
                <InternationalTaxForm key={org.legalEntity.ID} legalEntity={org.legalEntity} />
            ) : null}
            {org.legalEntity && org.legalEntity.CountryCode === "IN" ? (
              <GSTDetailsForm
                // Keyed by the values themselves so the form's local
                // draft state remounts fresh after a successful save
                // (queryClient.invalidateQueries refetches org.legalEntity)
                // instead of needing an effect to resync it — avoids the
                // cascading-render pattern an effect-based sync creates.
                key={`${org.legalEntity.ID}-${org.legalEntity.GSTIN}-${org.legalEntity.GSTStateCode}`}
                legalEntityId={org.legalEntity.ID}
                currentGSTIN={org.legalEntity.GSTIN}
                currentStateCode={org.legalEntity.GSTStateCode}
              />
            ) : null}
          </>
        )}
      </div>

      {org.legalEntity ? <InvoiceLanguageForm key={org.legalEntity.ID} legalEntity={org.legalEntity} /> : null}

      {org.legalEntity ? (
        // Same remount-on-save-success key technique as GSTDetailsForm
        // above — UpdatedAt changes on every successful save, so a fresh
        // save invalidates the local draft state instead of needing an
        // effect to resync ~10 fields plus the logo preview.
        <InvoiceBrandingForm key={`${org.legalEntity.ID}-${org.legalEntity.UpdatedAt}`} legalEntity={org.legalEntity} />
      ) : null}

      {org.legalEntity && org.legalEntity.CountryCode === "IN" ? (
        <div className={layout.panel}>
          <h2>{t("settings.gstEwayBill")}</h2>
          <p className={layout.emptyState} style={{ textAlign: "left", padding: 0 }}>
            <Trans i18nKey="tail.settingsGstPointer" components={{ link: <Link to="/gst" /> }} />
          </p>
        </div>
      ) : null}

      {org.legalEntity ? <BranchesPanel legalEntityId={org.legalEntity.ID} /> : null}

      {org.legalEntity ? <BankAccountsPanel legalEntityId={org.legalEntity.ID} /> : null}

      <ShopAdmin />

      {org.organisation ? <OnlinePaymentsSettings organisationId={org.organisation.ID} /> : null}

      <PriceRulePanel />

      <DocumentStatusSettings />

      <LabelsFieldsSettings />

      <RemindersPanel />
      <ConnectPhonePanel />
      <SyncPanel />

      <ChangePasswordPanel />

      <TeamPanel />
    </div>
  );
}

/** Per-device switch that hides CRM, Service, Accounting, SEPA and
 * Integrations from the menu for counter-billing shops. Nothing is
 * deleted or disabled; the pages stay reachable and the switch is
 * reversible. */
function RetailModeToggle() {
  const { t } = useTranslation();
  const retail = useRetailMode();
  return (
    <div className={ui.field} style={{ marginTop: 16 }}>
      <label htmlFor="retail-mode" style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input id="retail-mode" type="checkbox" checked={retail} onChange={(e) => setRetailMode(e.target.checked)} />
        {t("settings.retailModeBrowser")}
      </label>
      <p className={ui.muted}>{t("settings.hidesCrmServiceAccountingSepa")}</p>
    </div>
  );
}
