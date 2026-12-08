import { useMutation, useQueryClient } from "@tanstack/react-query";
import i18n from "../i18n";
import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState } from "react";
import styles from "./AppShell.module.css";
import { BuildingIcon, CheckIcon, ChevronDownIcon, PlusIcon } from "./icons";
import modal from "./Modal.module.css";
import ui from "./ui.module.css";
import { api, ApiError } from "../lib/api-client";
import { GST_STATE_CODES } from "../lib/gstStateCodes";
import { countryName, sortByName } from "../lib/names";
import { useCountries } from "../lib/reference";
import { FALLBACK_CURRENCY, useOrgContext } from "../lib/useOrgContext";
import { slugCode } from "../lib/slug";

interface LegalEntityResponse {
  ID: string;
}
interface BranchResponse {
  ID: string;
}

/** Legal entity + a default branch + a default warehouse, in one
 * sequential POST /legal-entities -> POST /branches -> POST /warehouses
 * — the same three calls Settings' own BranchesPanel/WarehousesPanel
 * already make individually, just chained here so "add a second
 * company" is one form instead of three separate screens. No new
 * backend endpoint — every call already existed. */
function NewCompanyModal({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (legalEntityId: string) => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const org = useOrgContext();
  const activeCountry = org.legalEntity?.CountryCode || "IN";
  const countries = useCountries();
  const [legalName, setLegalName] = useState("");
  // A second company starts in the same country as the active one; GST (state, GSTIN) only applies to India.
  const [countryCode, setCountryCode] = useState(activeCountry);
  const [stateCode, setStateCode] = useState("");
  const [gstin, setGstin] = useState("");
  const [branchName, setBranchName] = useState("Head Office");
  const [warehouseName, setWarehouseName] = useState("Main Warehouse");

  useEffect(() => {
    if (!open) return;
    setLegalName("");
    setCountryCode(activeCountry);
    setStateCode("");
    setGstin("");
    setBranchName("Head Office");
    setWarehouseName("Main Warehouse");
  }, [open, activeCountry]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  const isIndia = countryCode === "IN";
  const country = countries.data?.find((c) => c.code === countryCode);
  const create = useMutation({
    mutationFn: async () => {
      const legalEntity = await api.post<LegalEntityResponse>("/legal-entities", {
        legal_name: legalName,
        country_code: countryCode,
        base_currency_code: isIndia ? "INR" : country?.default_currency || org.organisation?.DefaultCurrencyCode || FALLBACK_CURRENCY,
        gst_state_code: isIndia ? stateCode : undefined,
        gstin: isIndia ? gstin || undefined : undefined,
      });
      const branch = await api.post<BranchResponse>("/branches", {
        legal_entity_id: legalEntity.ID,
        code: slugCode(branchName, 16) || "BR1",
        name: branchName,
      });
      await api.post("/warehouses", {
        branch_id: branch.ID,
        code: slugCode(warehouseName, 16) || "WH1",
        name: warehouseName,
      });
      return legalEntity.ID;
    },
    onSuccess: async (legalEntityId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["legal-entities"] }),
        queryClient.invalidateQueries({ queryKey: ["branches"] }),
      ]);
      onCreated(legalEntityId);
      onOpenChange(false);
    },
  });

  if (!open) return null;

  return (
    <div className={modal.overlay} onClick={() => onOpenChange(false)}>
      <div className={modal.dialog} role="dialog" aria-modal="true" aria-label={t("companySwitcher.newCompany")} onClick={(e) => e.stopPropagation()}>
        <div className={modal.header}>
          <h2>{t("companySwitcher.newCompany")}</h2>
          <button type="button" className={modal.closeButton} aria-label={t("companySwitcher.close")} onClick={() => onOpenChange(false)}>
            ×
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (legalName.trim() && (!isIndia || stateCode)) create.mutate();
          }}
        >
          <div className={modal.body}>
            <div className={ui.field}>
              <label htmlFor="new-company-name">{t("companySwitcher.legalName")}</label>
              <input id="new-company-name" className={ui.input} autoFocus value={legalName} onChange={(e) => setLegalName(e.target.value)} required />
            </div>
            <div className={ui.field}>
              <label htmlFor="new-company-country">{t("companySwitcher.country")}</label>
              <select id="new-company-country" className={ui.select} value={countryCode} onChange={(e) => setCountryCode(e.target.value)}>
                {sortByName(countries.data ?? [], (c) => countryName(c.code, c.name)).map((c) => (
                  <option key={c.code} value={c.code}>
                    {countryName(c.code, c.name)}
                  </option>
                ))}
              </select>
            </div>
            {isIndia ? (
              <>
                <div className={ui.field}>
                  <label htmlFor="new-company-state">{t("companySwitcher.businessState")}</label>
                  <select id="new-company-state" className={ui.select} value={stateCode} onChange={(e) => setStateCode(e.target.value)} required>
                    <option value="" disabled>
                      {t("companySwitcher.selectAState")}
                    </option>
                    {GST_STATE_CODES.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <p className={ui.muted} style={{ marginTop: 4 }}>
                    {t("companySwitcher.determinesIntraVsInterState")}
                  </p>
                </div>
                <div className={ui.field}>
                  <label htmlFor="new-company-gstin">{t("companySwitcher.gstinOptional")}</label>
                  <input id="new-company-gstin" className={ui.input} placeholder={t("companySwitcher.leaveBlankIfNotGst")} value={gstin} onChange={(e) => setGstin(e.target.value)} maxLength={15} />
                </div>
              </>
            ) : null}
            <div className={ui.formGrid}>
              <div className={ui.field}>
                <label htmlFor="new-company-branch">{t("companySwitcher.firstBranchName")}</label>
                <input id="new-company-branch" className={ui.input} value={branchName} onChange={(e) => setBranchName(e.target.value)} />
              </div>
              <div className={ui.field}>
                <label htmlFor="new-company-warehouse">{t("companySwitcher.firstWarehouseName")}</label>
                <input id="new-company-warehouse" className={ui.input} value={warehouseName} onChange={(e) => setWarehouseName(e.target.value)} />
              </div>
            </div>
            <p className={ui.muted} style={{ margin: 0 }}>
              {t("companySwitcher.youCanRenameTheseOr")}
            </p>
            {create.isError ? (
              <p role="alert" style={{ color: "var(--color-negative)", margin: 0 }}>
                {create.error instanceof ApiError ? create.error.message : i18n.t("msgs.companySwitcher.couldNotCreateThisCompany")}
              </p>
            ) : null}
          </div>
          <div className={modal.footer}>
            <button type="button" className={ui.btnSecondary} onClick={() => onOpenChange(false)}>
              {t("companySwitcher.cancel")}
            </button>
            <button type="submit" className={ui.btnPrimary} disabled={!legalName.trim() || (isIndia && !stateCode) || create.isPending}>
              {create.isPending ? "Creating…" : i18n.t("msgs.companySwitcher.createCompany")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Topbar company switcher — invisible in effect for the overwhelming
 * majority of installs (exactly one legal entity, so this is just a
 * label), and the only place a second company (its own GSTIN, its own
 * Sales/Purchases/Inventory/GST data — see useOrgContext's own doc
 * comment) gets created or made active. */
export function CompanySwitcher() {
  const { t } = useTranslation();
  const org = useOrgContext();
  const [open, setOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (org.isPending || !org.legalEntity) return null;

  return (
    <>
      <div className={styles.userMenu} ref={ref}>
        <button
          type="button"
          className={styles.companyButton}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={t("companySwitcher.switchCompany")}
          title={org.legalEntity.LegalName}
        >
          <BuildingIcon className={styles.companyButtonIcon} />
          <span className={styles.companyButtonLabel}>{org.legalEntity.LegalName}</span>
          <ChevronDownIcon className={styles.companyButtonChevron} />
        </button>
        {open ? (
          <div className={styles.userDropdown} style={{ minWidth: 260 }} role="menu">
            {(org.legalEntities ?? []).map((le) => (
              <button
                key={le.ID}
                type="button"
                role="menuitem"
                className={styles.companyOption}
                onClick={() => {
                  org.selectCompany(le.ID);
                  setOpen(false);
                }}
              >
                <span>{le.LegalName}</span>
                {le.ID === org.legalEntity?.ID ? <CheckIcon className={styles.companyOptionCheck} /> : null}
              </button>
            ))}
            <div className={styles.companyDropdownDivider} />
            <button
              type="button"
              role="menuitem"
              className={styles.companyOption}
              onClick={() => {
                setModalOpen(true);
                setOpen(false);
              }}
            >
              <PlusIcon /> New company
            </button>
          </div>
        ) : null}
      </div>
      <NewCompanyModal open={modalOpen} onOpenChange={setModalOpen} onCreated={(id) => org.selectCompany(id)} />
    </>
  );
}
