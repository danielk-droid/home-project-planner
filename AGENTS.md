# Engineering rules

- Keep question clarification logic in `src/question-guidance.js` so semantic uncertainty behavior is testable without a browser.
- Derive the feasibility-first summary from deterministic plan results in `src/feasibility.js`; never create a second regulatory engine.
- Treat Newton building year and legal lot-creation date as separate facts; never infer one from the other.
- Human review items and incidents live only in the private repo danielk-droid/hpp-governance-private — the main repo is public, so it keeps IDs only.

- Planning guides under `/guides/` are static HTML. Run `python3 scripts/generate-guides.py` (7 original guides, with their search titles in `SEO`), then `python3 tools/guides/build.py` (the 101 content guides in `tools/guides/content`, the guide index, `guides.json`, quick answers, `llms.txt`, `llms-full.txt`, `sitemap.xml`, `robots.txt`). Edit the scripts or content and re-run; never hand-edit output. Why: keeps Newton claims tied to sources and the indexes in sync.
- Each town is a pack in `src/towns/`, picked by `src/town.js` from `<html data-town>`. Shared code must not name a town; put town rules, lookups and wording in the pack. Why: one engine keeps every town's features the same.
- Brookline rules, sources and questions live in `data/brookline/` and have not had a professional review. Never copy a Newton rule, source or threshold there. Why: the rules differ by town.
- `brookline/index.html` is made from `index.html` by `tools/guides/brookline_home.py`; the other pages under `/brookline/` come from `tools/guides/content/brookline`. All are built by `build.py`, which fails if a Brookline page mentions Newton outside the town switcher. After editing `index.html`, rerun `build.py`.
- All pages share one stylesheet, `site.css`.
- Question navigation lives in src/question-flow.js: forward goes to the first unanswered step, Back retraces completed-step history, and only questions shown solely for a parent's "unsure" are inline clarifiers — keeps one source of truth so answered questions are never re-asked.
- "I'm not sure" opens exactly one follow-up per question, defined as data in src/unsure-followups.js, and it hides once answered. Where the homeowner may truly be unable to tell (records, deeds, building age, condo approval), the follow-up offers an honest "I can't tell" option that keeps the answer as unsure, so the plan lists it under what still needs confirming instead of assuming no. The UI and tests share flow.applyFollowUps — keeps the interaction single-step and deterministic.
