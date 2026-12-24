#!/usr/bin/env python3
"""Build docs/plan.js and scripts/plan-targets.json from a sanitized plan bundle.

The public repo does not keep the private spreadsheet. Pass the sanitized JSON files:

  python3 scripts/make-plan.py \\
    --bundle path/to/plan-bundle-sanitized.json \\
    --targets path/to/plan-targets-sanitized.json \\
    --warmups path/to/warmups-sanitized.json

Weights are not written into plan.js: the app works them out from the maxes.
plan-targets.json holds the spreadsheet's own weights for the tests.
"""
from __future__ import annotations

import argparse
import json
import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAX_KEYS = {
    "Snatch": "snatch",
    "Clean & Jerk": "cj",
    "Back Squat": "back",
    "Front Squat": "front",
    "Conventional Deadlift": "deadlift",
}
PRIVATE = re.compile(
    r"Freestyle|Sprint|\bSaturday\b|\bSunday\b|\bMonday\b|\bTuesday\b|\bWednesday\b|"
    r"\bThursday\b|\bFriday\b|cardio class|\bclasses\b|\bride\b|fat[-\s]?loss|"
    r"body\s*weight|waist|injury|tell me|12/24|heckman",
    re.I,
)
CUTS = [
    (re.compile(r"Fat-loss base;\s*", re.I), ""),
    (re.compile(r"\s*and tell me\.?", re.I), "."),
    (re.compile(r"\s*tell me\.?", re.I), ""),
]


def clean(s):
    s = s or ""
    for pattern, new in CUTS:
        s = pattern.sub(new, s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[0].upper() + s[1:] if s else s


def number(x):
    return int(x) if isinstance(x, float) and x == int(x) else x


def nearest5(pct, mx):
    return math.floor(pct * mx / 500 + 0.5 + 1e-9) * 5


def dump(x):
    return json.dumps(x, ensure_ascii=False)


def parse_warmups(rows):
    intro = clean(next(r["cols"][0] for r in rows if r["row"] == 2))
    templates, current = {}, None
    primer = (
        "Tendon/joint primer (~2 min, especially if stiff or heavy week): "
        "2×30 s submaximal wall sit / Spanish squat hold (~50–60% effort) + "
        "wrist rocks & band external rotations (1×15)."
    )
    pape = [
        {"when": "Working <75%", "steps": "bar ×3 → ~40% ×3 → ~55% ×2 → ~65% ×1"},
        {"when": "Working 75–84%", "steps": "bar ×3 → 45% ×3 → 60% ×2 → 70% ×1 → 75% ×1"},
        {"when": "Working ≥85%", "steps": "bar ×3 → 50% ×2 → 65% ×2 → 75% ×1 → 82–85% ×1 (rest 2–3 min before Set 1 for PAPE)"},
    ]
    trim = "Weeks 8–13: trim empty-bar complex to 3 reps/move to stay crisp (no extra forearm/back fatigue)."
    for row in rows:
        head = (row["cols"][0] or "").strip()
        if head.startswith("WU-"):
            code, title = head.split(":", 1)
            current = {"code": code.strip(), "title": clean(title), "steps": [], "note": ""}
            templates[current["code"]] = current
            continue
        if not current:
            continue
        if head in ("", "Step"):
            continue
        if head[0].isdigit() and row["cols"][1]:
            current["steps"].append({
                "step": head,
                "segment": clean(row["cols"][1]),
                "exercise": clean(row["cols"][2]),
                "dose": clean(row["cols"][3]),
                "cue": clean(row["cols"][4]),
            })
        elif head:
            current["note"] = clean(head)
    templates["WU-D"] = {
        "code": "WU-D",
        "title": "Deadlift hinge prep",
        "steps": [],
        "note": "",
    }
    return {
        "intro": intro,
        "primer": primer,
        "trimTip": trim,
        "pape": pape,
        "templates": templates,
    }


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--bundle", required=True)
    p.add_argument("--targets", required=True)
    p.add_argument("--warmups", required=True)
    args = p.parse_args()

    bundle = json.loads(Path(args.bundle).read_text())
    targets_in = json.loads(Path(args.targets).read_text())
    warmups = parse_warmups(json.loads(Path(args.warmups).read_text()))
    maxes = {k: bundle["maxes"][k] for k in ("snatch", "cj", "back", "front", "deadlift")}

    weeks = [{
        "week": w["week"],
        "block": w["block"],
        "intensity": w["intensity"],
        "focus": clean(w["focus"]),
        "optionalDayD": bool(w.get("optionalDayD")),
    } for w in bundle["weeks"]]

    sessions, targets = [], []
    for s in bundle["sessions"]:
        day = s["day"]
        done = s["week"] <= 3
        lifts = []
        for e in s["lifts"]:
            lift = {"name": e["name"], "sets": e["sets"], "reps": str(e["reps"]), "rpe": number(e["rpe"])}
            if e.get("load") is not None:
                lift |= {"load": number(e["load"]), "unit": e["unit"]}
                want = nearest5(e["load"], maxes[e["unit"]])
                targets.append([s["week"], day, e["name"], lift["sets"], lift["reps"], lift["load"], want])
            if clean(e.get("cue")):
                lift["cue"] = clean(e["cue"])
            if e.get("done") and all(e["done"]):
                lift["done"] = [True] * e["sets"]
            lifts.append(lift)
        warmup_code = s.get("warmupCode") or ("WU-D" if day == "D" else "")
        warmup = clean(s.get("warmup"))
        if day == "D" and not warmups["templates"]["WU-D"]["note"]:
            warmups["templates"]["WU-D"]["note"] = warmup
        session = {
            "id": s["id"],
            "week": s["week"],
            "day": day,
            **({"optional": True} if s.get("optional") else {}),
            **({"status": "completed"} if done else {}),
            "warmupCode": warmup_code,
            "warmup": warmup,
            "brief": clean(s.get("brief")),
            "lifts": lifts,
        }
        sessions.append(session)

    assert len(weeks) == 14 and len(sessions) == 51 and len(targets) == 175
    assert targets == targets_in, "generated targets do not match the sanitized spreadsheet rows"
    assert all("start" not in w for w in weeks)
    assert [s["id"] for s in sessions if s["day"] == "D"] == [f"plan-w{w}-d" for w in range(4, 13)]

    notes = {
        "rotation": "Flexible A → B → C core rotation, with optional Day D conventional deadlift in Weeks 4–12.",
        "deloads": clean(bundle["notes"]["deloads"]),
        "week14Split": clean(bundle["notes"]["week14Split"]),
        "weekStartDefault": clean(bundle["notes"]["weekStartDefault"]),
    }

    out = [
        "// Generated by scripts/make-plan.py. Do not edit.",
        "window.BARBELL_PLAN = {",
        f'"maxes": {dump(maxes)},',
        '"weeks": [\n' + ",\n".join(map(dump, weeks)) + "\n],",
        f'"notes": {dump(notes)},',
        f'"warmups": {dump(warmups)},',
        '"sessions": [',
    ]
    out.append(",\n".join(
        dump({k: v for k, v in s.items() if k != "lifts"})[:-1]
        + ', "lifts": [\n  ' + ",\n  ".join(map(dump, s["lifts"])) + "\n]}"
        for s in sessions
    ))
    out.append("]\n};\n")
    text = "\n".join(out)
    left = [line for line in text.splitlines()[1:] if PRIVATE.search(line)]
    assert not left, left[:8]
    (ROOT / "docs/plan.js").write_text(text)
    (ROOT / "scripts/plan-targets.json").write_text("[\n" + ",\n".join(map(dump, targets)) + "\n]\n")
    print(f"{len(sessions)} sessions, {len(targets)} weights, {len(text)} bytes")


if __name__ == "__main__":
    main()
