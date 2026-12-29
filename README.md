# Barbell

Personal Olympic lifting tracker for iPhone Safari. It is a static site with no build step, no dependencies and no backend.

- **Publish directory:** `docs/`. All paths are relative, so it works under a subpath such as GitHub Pages `/repo/`.
- **Run locally:** `npm start`, then open http://localhost:8080.
- **Install the test browser once:** `npm run verify:install`.
- **Verify:** `npm run verify`. It drives the app in WebKit at 390x844 and writes screenshots and `report.txt` to `verification/`. The Pale Glass checks also run in Google Chrome, because Playwright's WebKit does not paint `backdrop-filter`. Screens over the made-up test photo go to `node_modules/.photo-shots/` and are never committed. The privacy check also reads private names from `reference/private-words.txt`, one regular expression per line, which git ignores.
- **Regenerate icons:** `/usr/bin/python3 scripts/make-icons.py` (needs Pillow).

## Plan and weights

`docs/plan.js` holds the 14-week plan: 51 sessions and the warm-up templates. Days A, B and C are the core rotation of every week. Day D (weeks 4 to 12) is optional. The app works out each weight as the percentage of the full max, rounded to the nearest 5 lb. The five maxes are editable in Settings.

`python3 scripts/make-plan.py` generates the plan from the newest `reference/update-*/` folder, which is private and not committed. Its docstring lists the files a bundle needs. The build stops if private words are left in the text, if a weight differs from the spreadsheet's, or if a text cut no longer applies.

`scripts/plan-targets.json` holds the spreadsheet's own 175 weights, and `npm run verify` compares every one with the screen.

## Data

All data is one object in localStorage under `barbell-tracker:v1`. `normalize()` in `docs/app.js` defines its shape and checks everything loaded or imported. A plan session is stored only once it changes.

- `warm` on a workout lists the warm-up items checked off, by name.
- Sets are stored per lift in `done`. Round 2 of the accessory circuit is set 2 of every accessory, so ticks from before the circuit still count.
- Calories, active minutes, zone minutes, MEPs and heart rate are no longer shown on Today or Workout Detail. What was logged stays in storage and in backups.

## The session screen

Today and Workout Detail share one session view: the pinned clock with Start and Finish, the warm-up, the lifts, the accessory circuit and the finisher. "Warm-up sets" under a percentage lift uses the ladder in `docs/plan.js` that matches the working percentage. Weights are a percentage of the same full max, rounded to 5 lb, with the 45 lb bar as the minimum. A step at or above the working weight is left out.

## Background

Settings has a background photo and three sliders: blur, panel opacity and photo position. They are kept apart from the workouts and are not part of a backup.

- The sliders are in localStorage under `barbell-appearance:v1`.
- The photo is scaled down to 1600 px and kept in IndexedDB: database `barbell-appearance`, store `bg`, key `photo`, as `{ type, bytes }`. It never leaves the device.
