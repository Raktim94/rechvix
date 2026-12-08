import i18n from "../../i18n";
import { leadScore, whenLabel, type Activity, type Opp, type Stage } from "./crm";

export interface Item {
  opp: Opp;
  rank: number;
  reason: string;
  tone: "late" | "today" | "idea";
}

export function buildQueue(opps: Opp[], tasks: Activity[], stages: Stage[]): Item[] {
  const firstTask = new Map<string, Activity>();
  for (const t of [...tasks].sort((a, b) => (a.due_at ?? "9999").localeCompare(b.due_at ?? "9999"))) {
    if (!firstTask.has(t.opportunity_id)) firstTask.set(t.opportunity_id, t);
  }
  const items: Item[] = [];
  for (const o of opps) {
    if (o.stage_kind !== "OPEN") continue;
    const t = firstTask.get(o.id);
    const due = t ? whenLabel(t.due_at) : null;
    if (t && due?.late) items.push({ opp: o, rank: 0, reason: `${t.subject} · ${due.label}`, tone: "late" });
    else if (t && due?.label === "Today") items.push({ opp: o, rank: 1, reason: `${t.subject} · Today`, tone: "today" });
    else if (whenLabel(o.expected_close).late) items.push({ opp: o, rank: 2, reason: i18n.t("msgs.myDay.pastItsExpectedCloseDate"), tone: "late" });
    else if (!t && leadScore(o, stages)?.band === "HOT") items.push({ opp: o, rank: 3, reason: "Hot lead with no follow-up booked", tone: "idea" });
    else if (!t && !o.contact_phone && !o.contact_email) items.push({ opp: o, rank: 4, reason: i18n.t("msgs.myDay.noWayToReachThem"), tone: "idea" });
  }
  return items.sort((a, b) => a.rank - b.rank || (leadScore(b.opp, stages)?.score ?? 0) - (leadScore(a.opp, stages)?.score ?? 0));
}
