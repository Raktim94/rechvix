"""Apply translations for pending keys.
  python3 scripts/i18n_translate.py NS        -> lists English strings with no entry in scripts/i18n_memory.json
  python3 scripts/i18n_translate.py NS --apply -> writes keys into all 8 locale files (fails if any missing)
Memory format: {"English text": ["es","fr","de","it","pt","nl","hi"]}. Add entries with scripts/i18n_remember.py."""
import json, os, sys
here = os.path.dirname(__file__)
ns = sys.argv[1]
pending = json.load(open(os.path.join(here, "pending", ns + ".json"), encoding="utf8"))
mem_path = os.path.join(here, "i18n_memory.json")
mem = json.load(open(mem_path, encoding="utf8")) if os.path.exists(mem_path) else {}
missing = sorted({v for v in pending.values() if v not in mem})
if "--apply" not in sys.argv:
    print(len(missing), "missing of", len({*pending.values()}))
    for m in missing: print(json.dumps(m, ensure_ascii=False))
    sys.exit()
if missing: print("MISSING", missing); sys.exit(1)
en0 = json.load(open(os.path.join(here, "..", "src/i18n/locales/en.json"), encoding="utf8")).get(ns, {})
clash = [k for k, v in pending.items() if isinstance(en0.get(k.split(".", 1)[1]), (str, dict)) and en0.get(k.split(".", 1)[1]) != v]
if clash: print("KEY CLASH with existing text:", clash); sys.exit(1)
LANGS = ["en", "es", "fr", "de", "it", "pt", "nl", "hi"]
for i, lang in enumerate(LANGS):
    p = os.path.join(here, "..", "src/i18n/locales", lang + ".json")
    data = json.load(open(p, encoding="utf8"))
    node = data.setdefault(ns, {})
    for key, en in pending.items():
        leaf = key.split(".", 1)[1]
        node[leaf] = en if lang == "en" else mem[en][i - 1]
    json.dump(data, open(p, "w", encoding="utf8"), ensure_ascii=False, indent=2); open(p, "a").write("\n")
print("applied", len(pending))
