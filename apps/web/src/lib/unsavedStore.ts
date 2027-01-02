/** Work typed but not yet saved, kept on this computer so a power cut, crash or
 * closed tab does not lose it.
 *
 * IndexedDB with strict durability, not localStorage: browsers hold localStorage
 * writes in memory for a minute or more, so a power cut would lose them. */
export type UnsavedKind = "sale" | "purchase" | "product" | "contact" | "expense";

export interface UnsavedEntry {
  id: string;
  kind: UnsavedKind;
  savedAt: number;
  label: string;
  data: unknown;
}

interface StoredEntry extends UnsavedEntry {
  /** organisation and user: nobody else is shown it. */
  owner: string;
}

const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const STORE = "work";

export const unsavedOwner = (organisationId: string, userId: string) => `${organisationId}:${userId}`;

/** This owner's entries, newest first, without the ones too old to matter. */
export function recentFor(all: StoredEntry[], owner: string, now = Date.now()): UnsavedEntry[] {
  return all.filter((e) => e.owner === owner && now - e.savedAt < MAX_AGE_MS).sort((a, b) => b.savedAt - a.savedAt);
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("rechvix-unsaved", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

// Calls run in the order made: each waits for the same open() promise, and
// IndexedDB runs write transactions on one store in the order they were created.
async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const transaction = (await open()).transaction(STORE, mode, { durability: "strict" });
    const request = work(transaction.objectStore(STORE));
    return await new Promise<T>((resolve, reject) => {
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch (err) {
    console.warn("rechvix: could not keep a copy of unsaved work", err);
    return undefined;
  }
}

export async function listUnsaved(owner: string): Promise<UnsavedEntry[]> {
  const all = (await run<StoredEntry[]>("readonly", (s) => s.getAll())) ?? [];
  // Too old to offer is too old to keep: customer details should not sit on disk.
  for (const e of all) if (Date.now() - e.savedAt >= MAX_AGE_MS) void removeUnsaved(e.id);
  return recentFor(all, owner);
}

export async function saveUnsaved(owner: string, entry: UnsavedEntry): Promise<void> {
  await run("readwrite", (s) => s.put({ ...entry, owner }));
}

export async function removeUnsaved(id: string): Promise<void> {
  await run("readwrite", (s) => s.delete(id));
}
