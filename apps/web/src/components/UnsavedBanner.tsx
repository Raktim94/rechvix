import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { discardUnsaved, interruptedWork, onUnsavedChange, requestRestore } from "../lib/useUnsavedWork";
import type { UnsavedEntry, UnsavedKind } from "../lib/unsavedStore";
import styles from "./UnsavedBanner.module.css";
import ui from "./ui.module.css";

const ROUTES = { sale: "/sales/new", purchase: "/purchases", product: "/catalogue", contact: "/contacts", expense: "/expenses" } as const satisfies Record<UnsavedKind, string>;

function ago(savedAt: number, language: string): string {
  const minutes = Math.round((savedAt - Date.now()) / 60_000);
  const format = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  if (minutes > -60) return format.format(Math.min(minutes, -1), "minute");
  if (minutes > -60 * 24) return format.format(Math.round(minutes / 60), "hour");
  return format.format(Math.round(minutes / 60 / 24), "day");
}

/** Tells a returning user what was left unfinished and offers it back. */
export function UnsavedBanner() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [entries, setEntries] = useState<UnsavedEntry[]>([]);
  const [confirming, setConfirming] = useState("");

  useEffect(() => {
    let live = true;
    const refresh = () => void interruptedWork().then((found) => live && setEntries(found));
    const stop = onUnsavedChange(refresh);
    refresh();
    return () => {
      live = false;
      stop();
    };
  }, []);

  if (entries.length === 0) return null;

  async function resume(entry: UnsavedEntry) {
    await navigate({ to: ROUTES[entry.kind] });
    requestRestore(entry);
    window.scrollTo({ top: 0 });
  }

  return (
    <section className={styles.banner} aria-label={t("unsaved.title")}>
      {entries.map((entry) => (
        <div key={entry.id} className={styles.row}>
          <p className={styles.text}>
            <strong>{t(`unsaved.${entry.kind}`, { when: ago(entry.savedAt, i18n.language) })}</strong>
            {entry.label ? <span className={ui.muted}> {entry.label}</span> : null}
          </p>
          <button type="button" className={ui.btnPrimary} onClick={() => void resume(entry)}>
            {t("unsaved.resume")}
          </button>
          <button
            type="button"
            className={ui.btnGhost}
            onClick={() => {
              if (confirming === entry.id) discardUnsaved(entry.id);
              else setConfirming(entry.id);
            }}
          >
            {confirming === entry.id ? t("unsaved.confirmDiscard") : t("unsaved.discard")}
          </button>
        </div>
      ))}
    </section>
  );
}
