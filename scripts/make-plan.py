#!/usr/bin/env python3
"""Build docs/plan.js and scripts/plan-targets.json from the newest reference/update-*/ bundle.

reference/ is private and not committed. A bundle folder holds four files:
  plan-bundle-sanitized.json   maxes, weeks and sessions
  plan-targets-sanitized.json  the spreadsheet's own weights: [week, day, exercise, sets, reps, pct, lb]
  warmups-sanitized.json       rows of the warm-up templates
  plan-cuts.json               {"cuts": [[pattern, replacement, weeks?]], "private": pattern}

The repo is public, so the cuts remove personal remarks and outdated wording from the coaching text.
The build stops if a cut no longer matches anything or if private words are left. Weights are not
written to plan.js: the app works them out from the maxes. plan-targets.json is for the tests.
"""
import json
import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = max((ROOT / "reference").glob("update-*"))


def read(name):
    return json.loads((SRC / name).read_text())


BUNDLE, TARGETS, ROWS, CUTS = map(read, ("plan-bundle-sanitized.json", "plan-targets-sanitized.json",
                                         "warmups-sanitized.json", "plan-cuts.json"))
PRIVATE = re.compile(CUTS["private"], re.I)
unused = {c[0] for c in CUTS["cuts"]}


def clean(s, week=None):
    for pattern, new, *weeks in CUTS["cuts"]:
        if weeks and week not in weeks[0]:
            continue
        s, n = re.subn(pattern, new, s or "")
        if n:
            unused.discard(pattern)
    return s.strip()


def dump(x):
    return json.dumps(x, ensure_ascii=False)


# ---------- warm-ups ----------
RAMP = re.compile(r"^Ramp-up sets.*?: (?P<low>bar .*?) \(working <75%\)\. Working 75–84%: (?P<mid>.*?)\. "
                  r"Working ≥85%: (?P<high>.*?) \(rest (?P<bridge>.*?)\)\. Tendon/joint primer \((?P<time>.*?), (?P<when>.*?)\): "
                  r"(?P<hold>.*?) \+ (?P<rocks>.*?)\. (?P<rest>Rest about .*)$")
TRIM = re.compile(r"\s*Heavy blocks \(Wk (\d+–\d+)\): trim empty-bar complex to 3 reps/move to stay crisp.*$")


def first_up(s):
    return s[:1].upper() + s[1:]


def parse_warmups(rows):
    intro, templates, shared, code = None, {}, set(), None
    for cols in (r["cols"] for r in rows):
        head = clean(cols[0])
        if m := re.match(r"(WU-\w): (.*)", head):
            code = m[1]
            templates[code] = {"title": m[2], "steps": []}
        elif head.isdigit():
            segment, drill, dose, cue = map(clean, cols[1:])
            if m := TRIM.search(cue):
                shared.add(("trim", m[1]))
                cue = cue[:m.start()].rstrip(".")
            templates[code]["steps"].append([segment.removesuffix(" (empty bar/PVC)"), drill, dose, cue])
        elif m := RAMP.match(head):
            shared.add(("ramp", tuple(m.groupdict().items())))
            templates[code]["ladders"] = True
        elif head.startswith("Ramp sets are listed"):
            templates[code]["note"] = head
        elif head.startswith("Do the general prep"):
            intro = head.replace("day-specific complex", "day-specific complex (empty bar or PVC)")
        else:
            assert head == "Step" or head.startswith("Warm-up / prep templates"), head
    shared = dict(shared) if len(shared) == 2 else None
    assert shared and intro, "the ladders, primer or trim tip differ between templates"
    ramp = dict(shared["ramp"])
    return {
        "intro": intro,
        "primer": {"time": ramp["time"], "when": ramp["when"].replace("or heavy week", "or in a heavy week"),
                   "items": [first_up(ramp["hold"]), first_up(ramp["rocks"])]},
        "trim": f"Weeks {shared['trim']}: trim the empty-bar complex to 3 reps per move to stay crisp.",
        "ladders": [{"under": 75, "label": "Working <75%", "steps": ramp["low"].split(" → ")},
                    {"under": 85, "label": "Working 75–84%", "steps": ramp["mid"].split(" → ")},
                    {"label": "Working ≥85%", "steps": ramp["high"].split(" → "), "note": f"Rest {ramp['bridge']}."}],
        "rest": ramp["rest"],
        "templates": templates,
    }


def parse_hinge(label):
    """Day D has no template of its own: its warm-up is written out in the session."""
    title, minutes, bike, *drills, bar, ramp = re.fullmatch(
        r"Deadlifts (& hinge prep) — (\d+ min) \((\d+ min) bike, (.*?), (.*?), (.*?), bar RDL×(\d+), ramps: (.*)\)", label).groups()
    steps = [["General prep", "Easy bike", bike, ""]] + [["Activation", first_up(d), "", ""] for d in drills]
    return f"Deadlift {title}, ~{minutes}", {
        "title": f"Deadlift {title}", "steps": steps + [["Barbell complex", "Bar RDL", f"1×{bar}", ""]],
        "ramp": [r.replace("×", " ×") for r in ramp.split(" → ")]}


warmups = parse_warmups(ROWS)
assert list(warmups["templates"]) == ["WU-A", "WU-B", "WU-C", "WU-T"]

# ---------- weeks and sessions ----------
maxes = BUNDLE["maxes"]
weeks = []
for w in BUNDLE["weeks"]:
    focus, notes = clean(w["focus"], w["week"]), clean(w["notes"], w["week"])
    weeks.append({"week": w["week"], "block": w["block"], "intensity": w["intensity"], "focus": focus.rstrip(".") + ".",
                  **({"notes": notes} if notes else {})})

sessions, targets = [], []
for s in BUNDLE["sessions"]:
    week, day, code, label = s["week"], s["day"], s["warmupCode"], clean(s["warmup"])
    if day == "D":
        code, (label, hinge) = "DL", parse_hinge(label)
        assert warmups["templates"].setdefault("DL", hinge) == hinge
    lifts = []
    for e in s["lifts"]:
        lift = {k: e[k] for k in ("name", "sets", "reps", "rpe", "load", "unit") if k in e}
        if "load" in e:
            lb = math.floor(e["load"] * maxes[e["unit"]] / 500 + 0.5 + 1e-9) * 5
            targets.append([week, day, e["name"], e["sets"], e["reps"], e["load"], lb])
        if cue := clean(e.get("cue"), week):
            lift["cue"] = cue
        if "done" in e:
            lift["done"] = e["done"]
        lifts.append(lift)
    sessions.append({"id": s["id"], "week": week, "day": day, **({"optional": True} if s["optional"] else {}),
                     **({"status": s["status"]} if "status" in s else {}),
                     "warmupCode": code, "warmup": label, "brief": clean(s["brief"], week), "lifts": lifts})

# ---------- checks ----------
assert len(weeks) == 14 and len(sessions) == 51 and len(targets) == 175
assert targets == TARGETS, [t for t in zip(targets, TARGETS) if t[0] != t[1]][:5]
assert [(s["week"], s["day"]) for s in sessions] == [(w, d) for w in range(1, 15) for d in ("ABCD" if 4 <= w <= 12 else "ABC")]
assert all(s.get("optional", False) == (s["day"] == "D") and s["warmupCode"] in warmups["templates"] for s in sessions)
assert all((s.get("status") == "completed") == (s["week"] <= 3) for s in sessions)
assert not unused, f"these cuts matched nothing: {unused}"

# ---------- output ----------
out = ["// Generated by scripts/make-plan.py. Do not edit.", "window.BARBELL_PLAN = {", f'"maxes": {dump(maxes)},',
       '"weeks": [\n' + ",\n".join(map(dump, weeks)) + "\n],",
       '"warmups": {\n' + ",\n".join(f"{dump(k)}: {dump(v)}" for k, v in warmups.items() if k != "templates") + ',\n"templates": {\n'
       + ",\n".join(f'{dump(k)}: {dump({**t, "steps": 0})[:-1]}'.replace('"steps": 0', '"steps": [\n  '
                    + ",\n  ".join(map(dump, t["steps"])) + "\n]") + "}" for k, t in warmups["templates"].items()) + "\n}},",
       '"sessions": [']
out.append(",\n".join(dump({k: v for k, v in s.items() if k != "lifts"})[:-1] + ', "lifts": [\n  '
                      + ",\n  ".join(map(dump, s["lifts"])) + "\n]}" for s in sessions))
out.append("]\n};\n")
text = "\n".join(out)
assert '"start"' not in text and '"date"' not in text
left = [f"{m[0]!r} in: {line[:120]}" for line in text.splitlines() for m in PRIVATE.finditer(line)]
assert not left, left[:5]
(ROOT / "docs/plan.js").write_text(text)
(ROOT / "scripts/plan-targets.json").write_text("[\n" + ",\n".join(map(dump, targets)) + "\n]\n")
print(f"{SRC.name}: {len(weeks)} weeks, {len(sessions)} sessions, {len(targets)} weights, {len(text)} bytes")
