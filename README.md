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

The first builds the 7 original guides. The second builds the 101 content guides in `tools/guides/content`, the guide index, `guides.json`, quick answers, `llms.txt`, `llms-full.txt`, `sitemap.xml` and `robots.txt`. Never hand-edit the output.

## Server pieces (Vercel)

- `api/feedback.js` saves feedback from the plan page to a private Google Sheet.
- `api/track.js` counts anonymous visits (no cookies or personal data).
- `api/insights.js` feeds the owner-only dashboard at `/insights/`, protected by a passcode kept in the Sheet.

They need `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` and `GOOGLE_SHEETS_SPREADSHEET_ID` set in Vercel.

## Source monitoring

`.github/workflows/source-monitor.yml` runs daily and checks the official pages, PDFs and GIS layers the rules depend on: `data/sources.json` for Newton and `data/brookline/sources.json` for Brookline, which keeps its own record in `data/source-monitor/brookline/`.

- **What counts as a change:** only a page's main text. Menus, headers, footers, banners and "updated on" dates are ignored. PDFs are compared by file fingerprint, page count and dates.
- **Before and after:** each source's text is saved in `data/source-monitor/snapshots/`, so a change shows exactly which lines were removed and added.
- **Waiting for a decision:** a change to a source that rules cite goes into `data/source-monitor/pending-reviews.json`. Nothing in the planner changes on its own.
- **Recording a decision:** `node scripts/review-source-change.mjs --source <id> --decision approved|needs_fix|noise --note "..."` moves the item to `data/source-monitor/review-log.json`. Add `--town brookline` for Brookline.
- **Skipping announcements:** a source in `data/sources.json` can list `ignoreSections` (`from` / `to` line patterns). Those lines, such as grant rounds or hearing notices, are left out of the comparison. If a marker goes missing, nothing is skipped, so a page redesign still shows up. Changing the list records a fresh baseline for that source only.
- **Sites that refuse automated checks:** a source with `manualEveryDays` is still tried every day. When the site refuses, the run lists it as a hand check and reports it as due once `lastVerified` is older than that. Read the page, compare the rules that cite it, then update `lastVerified`. Never disguise the checker as a person.
- **GitHub issue:** one "[HPP Regulatory Review]" issue is kept up to date with what is waiting and any source that couldn't be read, instead of going quiet after the first one.
- **Limit:** if the City posts a new ordinance PDF at a new address, the old address keeps passing; `data/sources.json` needs the new address.

## Run and test

It is a static site, so any static server works:

```
python3 -m http.server 8000
```

Then open http://localhost:8000. The API routes only run on Vercel (`vercel dev`).

Run all tests with `npm test`. It also checks that `docs/professional-review-packet.md` is current and runs the release gate.

## Launch status

The engineering release gate passes. Public launch stays blocked until REV-002 (professional review of the rules) is done. The owner's live test (REV-006) passed and was closed on 2026-12-16. See `docs/governance.md` and `docs/live-validation-rev-006.md`.

Older research notes are in `docs/archive/`.
