# Barbell

Personal Olympic lifting tracker for iPhone Safari. It is a static site with no build step, no dependencies and no backend.

- **Publish directory:** `docs/`. All paths are relative, so it works under a subpath such as GitHub Pages `/repo/`.
- **Run locally:** `npm start`, then open http://localhost:8080.
- **Install the test browser once:** `npm run verify:install`.
- **Verify:** `npm run verify`. It drives the app in WebKit at 390x844 and writes screenshots and `report.txt` to `verification/`.
- **Regenerate icons:** `/usr/bin/python3 scripts/make-icons.py` (needs Pillow).

All data is one object in localStorage under `barbell-tracker:v1`. `normalize()` in `docs/app.js` defines its shape and checks everything loaded or imported.
