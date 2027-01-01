"""Keeps only what --plans-again and --paint read of a saved result: python3 keep-plan.py <result.json> <out.json>"""
import json, sys
r = json.load(open(sys.argv[1]))
o = {k: v for k, v in r["outline"].items() if k not in ("setPlate", "references", "draft", "drafting", "editorNotes", "bookCheck", "bookCheckKey")}
pages = [{k: p[k] for k in ("n", "text", "scene", "layout", "textZone")} for p in r["pages"]]
for s in [p["scene"] for p in pages]:
    (s.get("plan") or {}).pop("changed", None)
json.dump({"story": r["story"], "title": r["title"], "people": r["people"], "opening": r.get("opening"), "outline": o, "pages": pages}, open(sys.argv[2], "w"), indent=1)
