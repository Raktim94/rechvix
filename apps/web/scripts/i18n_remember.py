"""Merge translation entries (JSON on stdin: {"English": ["es","fr","de","it","pt","nl","hi"]}) into i18n_memory.json."""
import json, os, sys
p = os.path.join(os.path.dirname(__file__), "i18n_memory.json")
mem = json.load(open(p, encoding="utf8")) if os.path.exists(p) else {}
new = json.load(sys.stdin)
for k, v in new.items(): assert isinstance(v, list) and len(v) == 7, k
mem.update(new); json.dump(mem, open(p, "w", encoding="utf8"), ensure_ascii=False, indent=0, sort_keys=True)
print("memory entries:", len(mem))
