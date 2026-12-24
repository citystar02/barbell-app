# Barbell

Personal Olympic lifting tracker for iPhone Safari. It is a static site with no build step, no dependencies and no backend.

- **Publish directory:** `docs/`. All paths are relative, so it works under a subpath such as GitHub Pages `/repo/`.
- **Run locally:** `npm start`, then open http://localhost:8080.
- **Install the test browser once:** `npm run verify:install`.
- **Verify:** `npm run verify`. It drives the app in WebKit at 390x844 and writes screenshots and `report.txt` to `verification/`.
- **Regenerate icons:** `/usr/bin/python3 scripts/make-icons.py` (needs Pillow).

## Plan and weights

`docs/plan.js` holds the 14-week plan (5 maxes, 51 sessions, warmup templates). `scripts/make-plan.py` regenerates it from a sanitized bundle; the private spreadsheet stays out of this public repo. The app works out each weight as the percentage of the full max, rounded to the nearest 5 lb. The maxes are editable in Settings.

```
python3 scripts/make-plan.py \
  --bundle path/to/plan-bundle-sanitized.json \
  --targets path/to/plan-targets-sanitized.json \
  --warmups path/to/warmups-sanitized.json
```

`scripts/plan-targets.json` holds the spreadsheet's own 175 weights, and `npm run verify` compares every one with the screen.

## Data

All data is one object in localStorage under `barbell-tracker:v1`. `normalize()` in `docs/app.js` defines its shape and checks everything loaded or imported. A plan session is stored only once it changes.
