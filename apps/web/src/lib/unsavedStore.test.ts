import assert from "node:assert/strict";
import { test } from "node:test";
import { recentFor, unsavedOwner } from "./unsavedStore.ts";

const now = Date.now();
const owner = unsavedOwner("org", "user");
const entry = (id: string, savedAt: number, who = owner) => ({ id, owner: who, kind: "sale" as const, savedAt, label: id, data: {} });

test("shows only this user's recent work, newest first", () => {
  const all = [entry("older", now - 2000), entry("newer", now - 1000), entry("stale", now - 15 * 86_400_000), entry("theirs", now, unsavedOwner("org", "someone-else"))];
  assert.deepEqual(recentFor(all, owner, now).map((e) => e.id), ["newer", "older"]);
});
