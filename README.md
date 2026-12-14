# Newton Home Project Planner

A free planning tool for homeowners in Newton, Massachusetts. You describe a home project and enter your address, and the planner tells you which permits and reviews are likely to apply, what still needs to be checked, and in what order to do things. Live at https://home-project-planner-mvp.vercel.app/.

## What it does

1. Turns a homeowner's goal ("finish the basement", "add a deck", "build an addition") into a project from the catalog in `data/project_catalog.json`.
2. Looks up the address in the City of Newton's public GIS (parcel, zoning district, historic districts, floodplain) straight from the browser. No API key is needed.
3. Asks only the questions that can change the plan. "I'm not sure" always works, and the plan keeps a list of what still needs confirming.
4. Runs deterministic, source-backed rules (`data/rules.json`) and builds a plan with a checklist and a workflow, which can be printed or saved.

The planner never claims a permit is approved or that a project complies. Missing data produces "needs confirmation", not a reassuring answer.

## Planning guides

`/guides/` holds 105 static guide pages with Newton specifics and sources. To rebuild them:

```
python3 scripts/generate-guides.py
python3 tools/guides/build.py
```

The first builds the 7 original guides. The second builds the 98 content guides in `tools/guides/content`, the guide index, `guides.json`, quick answers, `llms.txt`, `llms-full.txt`, `sitemap.xml` and `robots.txt`. Never hand-edit the output.

## Server pieces (Vercel)

- `api/feedback.js` saves feedback from the plan page to a private Google Sheet.
- `api/track.js` counts anonymous visits (no cookies or personal data).
- `api/insights.js` feeds the owner-only dashboard at `/insights/`, protected by a passcode kept in the Sheet.

They need `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` and `GOOGLE_SHEETS_SPREADSHEET_ID` set in Vercel.

## Source monitoring

`.github/workflows/source-monitor.yml` runs daily, checks the City pages and GIS layers the rules depend on, records the result in `data/source-monitor/state.json`, and opens an issue when a source changes.

## Run and test

It is a static site, so any static server works:

```
python3 -m http.server 8000
```

Then open http://localhost:8000. The API routes only run on Vercel (`vercel dev`).

Run all tests with `npm test`. It also checks that `docs/professional-review-packet.md` is current and runs the release gate.

## Launch status

The engineering release gate passes. Public launch stays blocked until the owner closes REV-002 (professional review of the rules) and REV-006 (owner's live test). See `docs/governance.md` and `docs/live-validation-rev-006.md`.

Older research notes are in `docs/archive/`.
