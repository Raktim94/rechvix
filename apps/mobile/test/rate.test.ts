import assert from "node:assert/strict";
import { test } from "node:test";
import { migrate } from "../src/db/schema";
import { ASK_AFTER_INVOICES, maybeAskForReview } from "../src/lib/rate";
import { memoryDb } from "./nodedb";

test("asks for a rating once, only after enough invoices", async () => {
  const db = memoryDb(); await migrate(db);
  let asked = 0;
  const store = { hasAction: async () => true, requestReview: async () => { asked++; } };
  const add = (i: number) => db.run("INSERT INTO sales(local_id, state, payload, total, created_at) VALUES(?,?,?,?,?)", [`s${i}`, "pending", "{}", "100", i]);
  for (let i = 1; i < ASK_AFTER_INVOICES; i++) await add(i);
  assert.equal(await maybeAskForReview(db, store), false);
  await add(ASK_AFTER_INVOICES);
  assert.equal(await maybeAskForReview(db, store), true);
  assert.equal(await maybeAskForReview(db, store), false);
  assert.equal(asked, 1);
});
