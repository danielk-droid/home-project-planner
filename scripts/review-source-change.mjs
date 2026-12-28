// Records a decision on a City source change that the daily monitor flagged.
// Usage: node scripts/review-source-change.mjs --source <sourceId> --decision approved|needs_fix|noise [--note "..."] [--by "name"] [--town brookline]
//   approved  = the change was read and the planner already matches it (or was updated to match)
//   needs_fix = the planner must be updated; a fix is tracked elsewhere
//   noise     = layout or wording only; nothing in the planner depends on it
// The decision moves the item out of data/source-monitor/pending-reviews.json into data/source-monitor/review-log.json.
// It never changes rules, questions or sources: those change only through a reviewed pull request.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DECISIONS = new Set(['approved', 'needs_fix', 'noise']);

const argv = process.argv.slice(2);
const opt = name => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : undefined; };
const town = opt('town') || '';
if (!/^[a-z]*$/.test(town)) { console.error('Unknown town.'); process.exit(2); }
const DIR = process.env.MONITOR_DIR || path.join(ROOT, 'data', 'source-monitor', town);
const PENDING_PATH = path.join(DIR, 'pending-reviews.json');
const LOG_PATH = path.join(DIR, 'review-log.json');
const sourceId = opt('source'), decision = opt('decision'), note = opt('note') || '', by = opt('by') || 'owner';
if (!sourceId || !DECISIONS.has(decision)) {
  console.error('Usage: --source <sourceId> --decision approved|needs_fix|noise [--note "..."] [--by "name"]');
  process.exit(2);
}
const load = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const pending = load(PENDING_PATH, { version: 1, items: [] });
const log = load(LOG_PATH, { version: 1, decisions: [] });
const item = (pending.items || []).find(x => x.sourceId === sourceId);
if (!item) { console.error(`No pending review for ${sourceId}.`); process.exit(1); }

log.decisions.push({
  sourceId, title: item.title, url: item.url, decision, note, decidedBy: by, decidedAt: new Date().toISOString(),
  firstDetectedAt: item.firstDetectedAt, lastDetectedAt: item.lastDetectedAt, reviewedHash: item.newHash,
  impactedRuleIds: item.impactedRuleIds, removedLines: item.removedLines, addedLines: item.addedLines
});
pending.items = pending.items.filter(x => x.sourceId !== sourceId);
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(PENDING_PATH, JSON.stringify(pending, null, 2) + '\n');
fs.writeFileSync(LOG_PATH, JSON.stringify(log, null, 2) + '\n');
console.log(`${sourceId}: recorded "${decision}". ${pending.items.length} change(s) still waiting.`);
