import { useEffect, useRef, useState } from "react";
import { readSessionHint } from "../auth/session";
import { listUnsaved, removeUnsaved, saveUnsaved, unsavedOwner, type UnsavedEntry, type UnsavedKind } from "./unsavedStore";

const CHANGED = "rechvix:unsaved-changed";
const RESTORE = "rechvix:unsaved-restore";

/** Ids of the forms currently on screen: those are not "interrupted work". */
const openIds = new Set<string>();
let pending: UnsavedEntry | null = null;

// Other tabs answer which forms they have open, so one tab does not offer to
// "recover" what is being typed in another.
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("rechvix-unsaved");
const elsewhere = new Set<string>();
channel?.addEventListener("message", (e: MessageEvent<{ ask?: boolean; open?: string[]; changed?: boolean }>) => {
  if (e.data.changed) window.dispatchEvent(new Event(CHANGED));
  if (e.data.ask) channel.postMessage({ open: [...openIds] });
  if (e.data.open) {
    e.data.open.forEach((id) => elsewhere.add(id));
    window.dispatchEvent(new Event(CHANGED));
  }
});

// crypto.randomUUID does not exist on plain-HTTP LAN installs.
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function currentOwner(): string | null {
  const hint = readSessionHint();
  return hint ? unsavedOwner(hint.organisationId, hint.userId) : null;
}

function changed() {
  window.dispatchEvent(new Event(CHANGED));
  channel?.postMessage({ changed: true });
}

export async function interruptedWork(): Promise<UnsavedEntry[]> {
  const owner = currentOwner();
  if (!owner) return [];
  return (await listUnsaved(owner)).filter((e) => !openIds.has(e.id) && !elsewhere.has(e.id));
}

export function onUnsavedChange(listener: () => void): () => void {
  window.addEventListener(CHANGED, listener);
  elsewhere.clear();
  channel?.postMessage({ ask: true });
  return () => {
    window.removeEventListener(CHANGED, listener);
  };
}

export function discardUnsaved(id: string): void {
  void removeUnsaved(id).then(changed);
}

/** Signing out on purpose leaves nothing behind on a shared computer. */
export async function discardAllUnsaved(): Promise<void> {
  const owner = currentOwner();
  if (!owner) return;
  await Promise.all((await listUnsaved(owner)).map((e) => removeUnsaved(e.id)));
  changed();
}

/** Hands an entry to the form of its kind, whether it is mounted yet or not. */
export function requestRestore(entry: UnsavedEntry): void {
  pending = entry;
  window.dispatchEvent(new Event(RESTORE));
}

/** For a page that has to open its form before the form can take the entry. */
export function useRestoreRequested(kind: UnsavedKind, open: () => void): void {
  const ref = useRef(open);
  useEffect(() => {
    ref.current = open;
  });
  useEffect(() => {
    const check = () => {
      if (pending?.kind === kind) ref.current();
    };
    check();
    window.addEventListener(RESTORE, check);
    return () => window.removeEventListener(RESTORE, check);
  }, [kind]);
}

interface Options<T> {
  kind: UnsavedKind;
  /** True while the form holds something worth keeping. */
  dirty: boolean;
  label: string;
  data: T;
  restore: (data: T) => void;
  /** false when the server already holds the work, so leaving the page on purpose loses nothing. */
  keepOnExit?: boolean;
}

export function useUnsavedWork<T>({ kind, dirty, label, data, restore, keepOnExit = true }: Options<T>) {
  const [firstId] = useState(newId);
  const id = useRef(firstId);
  const wrote = useRef(false);
  const finished = useRef(false);
  const restoreRef = useRef(restore);
  useEffect(() => {
    restoreRef.current = restore;
  });
  const serialised = JSON.stringify(data);

  function forget() {
    openIds.delete(id.current);
    void removeUnsaved(id.current).then(changed);
    wrote.current = false;
    id.current = newId();
  }

  useEffect(() => {
    if (!dirty) {
      finished.current = false;
      if (wrote.current) forget();
      return;
    }
    const owner = currentOwner();
    if (!owner || finished.current) return;
    openIds.add(id.current);
    void saveUnsaved(owner, { id: id.current, kind, savedAt: Date.now(), label, data: JSON.parse(serialised) }).then(changed);
    wrote.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, dirty, label, serialised]);

  useEffect(() => {
    const take = () => {
      if (pending?.kind !== kind) return;
      const entry = pending;
      pending = null;
      openIds.delete(id.current);
      id.current = entry.id;
      openIds.add(entry.id);
      wrote.current = false;
      finished.current = false;
      restoreRef.current(entry.data as T);
      changed();
    };
    take();
    window.addEventListener(RESTORE, take);
    return () => window.removeEventListener(RESTORE, take);
  }, [kind]);

  const keepRef = useRef(keepOnExit);
  useEffect(() => {
    keepRef.current = keepOnExit;
  });
  useEffect(
    () => () => {
      openIds.delete(id.current);
      // A signed-out unmount (session expired) is an interruption: keep the entry.
      if (!keepRef.current && currentOwner()) void removeUnsaved(id.current).then(changed);
      else changed();
    },
    [],
  );

  return {
    /** Stable for one piece of work, including after it is restored. */
    id: () => id.current,
    /** The work reached the server: stop keeping it. */
    done: () => {
      finished.current = true;
      forget();
    },
  };
}
