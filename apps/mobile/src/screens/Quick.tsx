import React, { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { allPayments, lowStockItems, remindersFor, type Payment, type Product } from "../db/repo";
import { parseMinor } from "../lib/decimal";
import { useLocal, useNow } from "../lib/hooks";
import { formatMinor } from "../lib/money";
import { buildNotices, urgentCount, type Notice } from "../lib/notices";
import { owing } from "../lib/receivables";
import { stockState } from "../lib/stock";
import { qrMatrix, upiLink, validUpiId } from "../lib/upi";
import { useLedgers } from "../state/ledgers";
import { useApp } from "../state/app";
import { fonts, radius, space, usePalette } from "../theme";
import { Badge, Button, Card, Divider, Empty, Field, Header, Icon, Screen, Tap, type IconName } from "../ui/kit";
import { T } from "../ui/text";
import { ReminderComposer } from "./Reminder";

/** Everything worth attention right now, worked out from what is on the phone. */
export function useNotices(): Notice[] {
  const { currency, counts } = useApp();
  const ledgers = useLedgers();
  const low = useLocal((db) => lowStockItems(db), [] as Product[]);
  const pays = useLocal((db) => allPayments(db), [] as Payment[]);
  const now = useNow();
  return useMemo(() => {
    const m = (x: bigint) => formatMinor(x, currency);
    const dayStart = new Date(now).setHours(0, 0, 0, 0);
    const names = new Map(ledgers.map((l) => [l.partyId, l.name]));
    return buildNotices({
      overdue: ledgers.filter((l) => l.balance.overdueMinor > 0n).sort((a, z) => (z.balance.overdueMinor > a.balance.overdueMinor ? 1 : -1)).map((l) => ({ partyId: l.partyId, name: l.name, overdueText: `${m(l.balance.overdueMinor)} is past its due date` })),
      lowStock: low.map((p) => ({ name: p.name, out: stockState(p.stock, p.low_at) === "out", text: `${p.stock} ${p.unit_label}` })),
      failedInvoices: counts.failed, failedPayments: pays.filter((p) => p.state === "failed").length,
      receivedToday: pays.filter((p) => p.paid_at >= dayStart && p.reversed_at == null && p.state !== "void" && p.state !== "failed").map((p) => ({ name: names.get(p.party_id) ?? "a customer", text: m(parseMinor(p.amount)) })),
    });
  }, [ledgers, low, pays, counts.failed, currency, now]);
}

export const useUrgentCount = (): number => urgentCount(useNotices());

const KIND_ICON: Record<Notice["kind"], IconName> = { overdue: "time-outline", lowstock: "cube-outline", outofstock: "alert-circle-outline", syncfailed: "cloud-offline-outline", payment: "arrow-down-circle-outline" };

/** One inbox instead of banners scattered over the screens. Tapping an entry goes where it can be fixed. */
export function Inbox({ onBack, go, openCustomer }: { onBack: () => void; go: (t: "dues" | "items" | "sales") => void; openCustomer: (id: string) => void }) {
  const c = usePalette();
  const notices = useNotices();
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        <Header title="Inbox" onBack={onBack} sub="What needs you today" />
        <View style={{ padding: space.lg, paddingTop: space.xs, gap: space.md }}>
          {notices.length === 0 ? <Empty title="Nothing needs you right now" hint="Overdue customers, low stock and sync problems show up here." icon="checkmark-circle-outline" /> : (
            <Card style={{ padding: 0 }}>
              {notices.map((n, i) => (
                <View key={n.id}>
                  <Tap label={`${n.title}. ${n.detail}`} onPress={() => (n.target === "customer" && n.partyId ? openCustomer(n.partyId) : go(n.target === "customer" ? "dues" : n.target))} style={{ minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12, padding: space.lg }}>
                    <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: n.urgent ? c.negativeSoft : c.surfaceAlt, alignItems: "center", justifyContent: "center" }}><Icon name={KIND_ICON[n.kind]} size={20} color={n.urgent ? c.negative : n.kind === "payment" ? c.positive : c.warning} /></View>
                    <View style={{ flex: 1 }}><T v="strong">{n.title}</T><T v="small" muted>{n.detail}</T></View>
                    <Icon name="chevron-forward" size={18} color={c.muted} />
                  </Tap>
                  {i < notices.length - 1 ? <Divider /> : null}
                </View>
              ))}
            </Card>
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}

/** Scan-to-pay QR for the counter. The amount is optional: without it the customer types it in their payment app. */
export function ReceivePayment({ onBack, openProfile }: { onBack: () => void; openProfile: () => void }) {
  
  const { profile, businessName } = useApp();
  const [amount, setAmount] = useState("");
  const upi = profile?.upiId?.trim() ?? "";
  const minor = useMemo(() => { const t = amount.trim(); if (!/^\d{1,9}(\.\d{1,2})?$/.test(t)) return undefined; try { const v = parseMinor(t); return v > 0n ? v : undefined; } catch { return undefined; } }, [amount]);
  const link = upi && validUpiId(upi) ? upiLink({ upiId: upi, name: businessName, amountMinor: minor }) : null;
  const matrix = useMemo(() => (link ? qrMatrix(link) : null), [link]);
  const size = 264, cell = matrix ? size / (matrix.length + 2) : 0;   // +2: a one-cell quiet zone on each side
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <Header title="Receive payment" onBack={onBack} sub="Customer scans with any UPI app" />
        <View style={{ padding: space.lg, gap: space.lg, paddingTop: space.xs, alignItems: "center" }}>
          {!link ? (
            <Card style={{ gap: 10, alignSelf: "stretch" }}>
              <T v="h3">{upi ? "That UPI ID doesn't look right" : "Add your UPI ID first"}</T>
              <T v="small" muted>{upi ? `"${upi}" should look like shop@bank.` : "Your UPI ID (like shop@bank) turns into a QR that customers scan to pay you."}</T>
              <Button title="Edit business details" icon="create-outline" onPress={openProfile} />
            </Card>
          ) : (
            <>
              {/* White card on purpose, whatever the theme: scanners need dark modules on a light background. */}
              <View accessible accessibilityLabel={`Payment QR for ${businessName}${minor ? `, amount ${amount}` : ", any amount"}`} style={{ width: size, height: size, backgroundColor: "#fff", borderRadius: radius.md, padding: cell }}>
                {matrix!.map((row, r) => <View key={r} style={{ flexDirection: "row" }}>{row.map((on, k) => <View key={k} style={{ width: cell, height: cell, backgroundColor: on ? "#000" : "#fff" }} />)}</View>)}
              </View>
              <T v="strong">{businessName}</T>
              <T v="small" muted>{upi}</T>
              <View style={{ alignSelf: "stretch" }}><Field label="Amount (optional)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" hint="Leave empty and the customer types the amount." /></View>
            </>
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}

/** Remind every overdue customer in one pass. Each reminder still opens the normal composer (nothing is sent without a tap), and customers
 *  already reminded today are left unticked so nobody gets two messages in a day. */
export function BulkReminders({ onBack }: { onBack: () => void }) {
  const c = usePalette();
  const { db, currency } = useApp();
  const ledgers = useLedgers();
  const now = useNow();
  const list = owing(ledgers).filter((l) => l.balance.overdueMinor > 0n);
  const dayStart = new Date(now).setHours(0, 0, 0, 0);
  const today = useLocal(async (d) => {
    const set = new Set<string>();
    for (const l of list) { const r = await remindersFor(d, l.partyId); if (r[0] && r[0].at >= dayStart && r[0].status !== "cancelled") set.add(l.partyId); }
    return set;
  }, new Set<string>(), [list.map((l) => l.partyId).join(","), dayStart]);
  const [pick, setPick] = useState<Set<string> | null>(null);
  const [queue, setQueue] = useState<string[] | null>(null);
  const [done, setDone] = useState(0);
  const chosen = pick ?? new Set(list.filter((l) => !today.has(l.partyId)).map((l) => l.partyId));
  const toggle = (id: string) => { const n = new Set(chosen); if (n.has(id)) n.delete(id); else n.add(id); setPick(n); };
  const m = (x: bigint) => formatMinor(x, currency);
  const next = () => { setDone((d) => d + 1); setQueue((q) => (q && q.length > 1 ? q.slice(1) : null)); };
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        <Header title="Remind customers" onBack={onBack} sub="Overdue accounts, one after another" />
        <View style={{ padding: space.lg, gap: space.md, paddingTop: space.xs }}>
          {list.length === 0 ? <Empty title="Nobody is overdue" hint="Customers past their due date appear here." icon="checkmark-circle-outline" /> : (
            <>
              <Card style={{ padding: 0 }}>
                {list.map((l, i) => {
                  const on = chosen.has(l.partyId);
                  return (
                    <View key={l.partyId}>
                      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={`${l.name}, ${m(l.balance.overdueMinor)} overdue`} onPress={() => toggle(l.partyId)} style={{ minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12, padding: space.lg }}>
                        <Icon name={on ? "checkbox" : "square-outline"} size={24} color={on ? c.accent : c.muted} />
                        <View style={{ flex: 1 }}><T v="strong" numberOfLines={1}>{l.name}</T><T v="small" muted>{m(l.balance.overdueMinor)} overdue</T></View>
                        {today.has(l.partyId) ? <Badge tone="good" text="Reminded today" /> : null}
                      </Pressable>
                      {i < list.length - 1 ? <Divider /> : null}
                    </View>
                  );
                })}
              </Card>
              <Button title={chosen.size ? `Start with ${chosen.size} customer${chosen.size === 1 ? "" : "s"}` : "Pick at least one customer"} icon="notifications-outline" disabled={!chosen.size || !db} onPress={() => { setDone(0); setQueue(list.filter((l) => chosen.has(l.partyId)).map((l) => l.partyId)); }} />
              {done > 0 && !queue ? <T v="small" color={c.positive}>Went through {done} reminder{done === 1 ? "" : "s"}. Each is saved in that customer&apos;s history.</T> : null}
              <T v="small" muted>For each customer the message opens ready to review. Close it to move to the next. Nothing is sent until you press send in WhatsApp.</T>
            </>
          )}
        </View>
      </ScrollView>
      {queue ? <ReminderComposer key={queue[0]} partyId={queue[0]!} onClose={next} /> : null}
    </Screen>
  );
}

/** What the big + button offers: the jobs a shopkeeper repeats all day, one tap each. */
export function QuickActions({ visible, onClose, items }: { visible: boolean; onClose: () => void; items: { icon: IconName; title: string; hint: string; primary?: boolean; onPress: () => void }[] }) {
  const c = usePalette();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close quick actions" onPress={onClose} style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" }}>
        <SafeAreaView edges={["bottom"]} style={{ backgroundColor: c.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24 }}>
          <Pressable accessible={false} style={{ padding: space.lg, gap: 8 }}>
            <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: c.borderStrong, marginBottom: 6 }} />
            {items.map((it) => (
              <Tap key={it.title} label={`${it.title}. ${it.hint}`} onPress={() => { onClose(); it.onPress(); }} style={{ minHeight: 60, flexDirection: "row", alignItems: "center", gap: 14, padding: space.md, borderRadius: radius.lg, backgroundColor: it.primary ? c.accent : c.surfaceAlt }}>
                <Icon name={it.icon} size={26} color={it.primary ? c.onAccent : c.accent} />
                <View style={{ flex: 1 }}><T v="strong" color={it.primary ? c.onAccent : undefined} style={{ fontFamily: fonts.bodySemi }}>{it.title}</T><T v="small" color={it.primary ? c.onAccent : undefined} muted={!it.primary}>{it.hint}</T></View>
              </Tap>
            ))}
          </Pressable>
        </SafeAreaView>
      </Pressable>
    </Modal>
  );
}
