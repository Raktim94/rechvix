import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import ui from "../../components/ui.module.css";
import layout from "../DashboardPage.module.css";
import { ContactActions } from "./ContactActions";
import { who, type Activity, type Opp, type Stage } from "./crm";
import styles from "./CrmExtras.module.css";
import { ScoreChip } from "./ScoreChip";
import { buildQueue } from "./buildQueue";

/** Who to speak to next, in the order a good telecaller would: late follow-ups, today's, deals past their close date, then hot leads nobody has scheduled. */

const GROUPS: { title: string; ranks: number[] }[] = [
  { title: "Overdue", ranks: [0] },
  { title: "Today", ranks: [1] },
  { title: "Needs attention", ranks: [2, 3, 4] },
];

export function MyDay({ opps, tasks, stages, onOpen }: { opps: Opp[]; tasks: Activity[]; stages: Stage[]; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const queue = useMemo(() => buildQueue(opps, tasks, stages), [opps, tasks, stages]);
  const next = queue.find((q) => q.opp.contact_phone) ?? queue[0];
  return (
    <section className={layout.panel} aria-labelledby="myday-heading">
      <div className={styles.dayHead}>
        <div>
          <h2 id="myday-heading">{t("myDay.myDay")}</h2>
          <p className={ui.muted} style={{ margin: 0 }}>
            {queue.length === 0 ? "You are all caught up." : `${queue.length} ${queue.length === 1 ? "lead needs" : "leads need"} you, most urgent first.`}
          </p>
        </div>
        {next ? (
          next.opp.contact_phone ? (
            <a className={ui.btnPrimary} href={`tel:${next.opp.contact_phone}`} onClick={() => onOpen(next.opp.id)}>
              Call next lead · {next.opp.contact_name || who(next.opp) || next.opp.title}
            </a>
          ) : (
            <button type="button" className={ui.btnPrimary} onClick={() => onOpen(next.opp.id)}>
              Open next lead · {who(next.opp) || next.opp.title}
            </button>
          )
        ) : null}
      </div>
      {queue.length === 0 ? (
        <p className={layout.emptyState}>{t("myDay.nothingIsOverdueOrDue")}</p>
      ) : (
        GROUPS.map((g) => {
          const rows = queue.filter((q) => g.ranks.includes(q.rank));
          if (rows.length === 0) return null;
          return (
            <div key={g.title}>
              <h3 className={styles.groupTitle}>
                {g.title} ({rows.length})
              </h3>
              <ul className={styles.queue}>
                {rows.map((q) => (
                  <li key={q.opp.id} className={styles.queueItem}>
                    <button type="button" className={styles.queueMain} onClick={() => onOpen(q.opp.id)}>
                      <strong>{q.opp.title}</strong>
                      <span className={ui.muted}>{[who(q.opp), q.opp.contact_name !== who(q.opp) ? q.opp.contact_name : "", q.opp.contact_phone].filter(Boolean).join(" · ")}</span>
                      <span className={styles.reason} data-tone={q.tone}>
                        {q.reason}
                      </span>
                    </button>
                    <div className={styles.queueSide}>
                      <ScoreChip opp={q.opp} stages={stages} />
                      <ContactActions opp={q.opp} />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}
