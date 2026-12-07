"""Helper for converting a page to t(): merge keys into all 8 locale files and apply source replacements.
Usage from a batch script:  from i18n_apply import apply;  apply(keys, edits)
keys:  {"purchases.title": ("en","es","fr","de","it","pt","nl","hi"), ...}
edits: {"src/pages/x.tsx": [(old, new), ...]}  -- each old must occur exactly once (or use ("*", old, new) for all)."""
import json, os
LANGS = ["en", "es", "fr", "de", "it", "pt", "nl", "hi"]
ROOT = os.path.join(os.path.dirname(__file__), "..")

def apply(keys, edits):
    for i, lang in enumerate(LANGS):
        p = os.path.join(ROOT, "src/i18n/locales", lang + ".json")
        data = json.load(open(p, encoding="utf8"))
        for key, vals in keys.items():
            assert len(vals) == 8, key
            node = data
            parts = key.split(".")
            for part in parts[:-1]:
                node = node.setdefault(part, {})
            node[parts[-1]] = vals[i]
        json.dump(data, open(p, "w", encoding="utf8"), ensure_ascii=False, indent=2)
        open(p, "a").write("\n")
    for f, reps in edits.items():
        p = os.path.join(ROOT, f)
        s = open(p, encoding="utf8").read()
        for r in reps:
            if r[0] == "*":
                assert r[1] in s, (f, r[1]); s = s.replace(r[1], r[2])
            else:
                assert s.count(r[0]) == 1, (f, s.count(r[0]), r[0]); s = s.replace(r[0], r[1])
        open(p, "w", encoding="utf8").write(s)
