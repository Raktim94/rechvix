import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const LANGS = ["en", "es", "fr", "de", "it", "pt", "nl", "hi"];
const load = (l: string) => JSON.parse(readFileSync(new URL(`./locales/${l}.json`, import.meta.url), "utf8")) as Record<string, unknown>;

function flatten(o: Record<string, unknown>, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === "object") Object.assign(out, flatten(v as Record<string, unknown>, `${prefix}${k}.`));
    else out[`${prefix}${k}`] = String(v);
  }
  return out;
}
// i18next plural suffixes differ per language (e.g. _one/_other); compare on the base key.
const base = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, "");
const vars = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).filter((v) => v !== "count").sort().join(",");

const en = flatten(load("en"));
const enBases = new Set(Object.keys(en).map(base));

for (const lang of LANGS.slice(1)) {
  test(`${lang}: has every English key, no extras, no empty values`, () => {
    const l = flatten(load(lang));
    const bases = new Set(Object.keys(l).map(base));
    assert.deepEqual([...enBases].filter((k) => !bases.has(k)), [], `${lang} is missing keys`);
    assert.deepEqual([...bases].filter((k) => !enBases.has(k)), [], `${lang} has keys English lacks`);
    assert.deepEqual(Object.entries(l).filter(([, v]) => v.trim() === "").map(([k]) => k), [], `${lang} has empty values`);
  });
  test(`${lang}: placeholders match English`, () => {
    const l = flatten(load(lang));
    const bad = Object.keys(l).filter((k) => en[k] !== undefined && vars(l[k]) !== vars(en[k]));
    assert.deepEqual(bad, [], `${lang} placeholder mismatch`);
  });
}
