"""Keeps only what --words reads of a saved result: python3 keep-words.py <result.json> <out.json>"""
import json, sys
r = json.load(open(sys.argv[1]))
o = {k: v for k, v in r["outline"].items() if k not in ("set", "setPlate", "references", "coverScene", "artText", "storySummary", "editorNotes", "draft", "drafting", "bookCheck", "bookCheckKey")}
json.dump({"story": r["story"], "title": r["title"], "people": r["people"], "opening": r.get("opening"), "outline": o, "pages": [{"n": p["n"], "text": p["text"], "scene": None, "layout": p["layout"], "textZone": p["textZone"]} for p in r["pages"]]}, open(sys.argv[2], "w"), indent=1)
