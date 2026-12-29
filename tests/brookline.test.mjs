// Brookline town pack: rules resolve, no Newton wording or data can leak in,
// the size screen matches Table 5.01, and the lookup never turns a failed or
// low-risk map answer into a wrong fact.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
globalThis.HPP_TOWN = 'brookline';
const { TOWN } = await import('../src/town.js');
const core = await import('../src/core.js');
const { feasibilitySummary } = await import('../src/feasibility.js');
const { feasibilityReport, sourceUrl } = await import('../src/feasibility-report.js');
const guidance = await import('../src/question-guidance.js');
const { FOLLOW_UPS } = await import('../src/unsure-followups.js');
const { STORAGE_PREFIX, isFromAnotherTown } = await import('../src/project-state.js');

assert.equal(TOWN.id, 'brookline');
assert.deepEqual(core.validateRules(), []);
assert.ok(!STORAGE_PREFIX.startsWith('nhpp-project:'), 'saved Newton plans must never open under Brookline rules');

const questions = Object.values(core.PROJECTS).flatMap(p => p.questions);
for (const q of questions) {
  if (q.options?.some(([v]) => v === 'unsure')) assert.ok(FOLLOW_UPS[q.id] || guidance.CLARIFIER_QUESTION_IDS.includes(q.id) || q.id === 'primaryWorkAreaDetail' || q.id === 'primaryWorkAreaDetail2' || q.id === 'exteriorChangeDetail', q.id + ' has no follow-up');
}
// Every fact a rule reads must exist, or the rule silently never fires.
const property = {resolvedAddress: '1 Test Street, Brookline', zoningDistrict: 'S-10', lotSizeSqFt: 10000, floodplain: false, conservationPotential: false, historicExteriorReview: false, nationalRegister: false, preservationRestriction: false, zoningConflict: false, openPermitsUnknown: true, historicStatusUnknown: true};
const sample = core.buildPlan('addition', property, {});
for (const rule of TOWN.rules) for (const [, scope, key] of rule.when.matchAll(/\b(project|property)\.(\w+)/g)) {
  assert.ok(key in (scope === 'project' ? sample.project : property), `${rule.id} reads missing fact ${scope}.${key}`);
}
for (const id of Object.keys(TOWN.stepGuidance)) assert.ok(TOWN.links[TOWN.stepGuidance[id].sourceId], id + ' step link');

// Deterministic walk over many projects: nothing shown may come from Newton,
// and every rule must be reachable.
let seed = 11;
const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = list => list[Math.floor(rnd() * list.length)];
const catalog = [...core.PROJECT_CATALOG.common.map(c => c[0]), ...core.PROJECT_CATALOG.categories.flatMap(c => c.items.map((_, i) => c.id + '-' + i))];
const fired = new Set(), text = [];
for (let i = 0; i < 3000; i++) {
  const type = pick(Object.keys(core.PROJECTS)), a = {};
  if (rnd() < 0.5) a.projectCatalogId = pick(catalog);
  for (let k = 0; k < 5; k++) for (const q of core.getQuestions(type, a)) {
    if (a[q.id] !== undefined || rnd() < 0.2) continue;
    a[q.id] = q.options ? pick(q.options)[0] : pick([0, 3, 7.5, 12, 30, 36, 50, 900, 2600, 4000, null]);
  }
  const prop = {...property, zoningDistrict: pick(['S-10', 'SC-7', 'T-5', 'F-1.0', 'T-5(NH)', 'M-1.0', 'M-1.5', 'G-2.0', 'H-MS', null]), lotSizeSqFt: pick([4000, 10000, 40000, null]), zoningConflict: rnd() < 0.1, floodplain: rnd() < 0.2, conservationPotential: rnd() < 0.3, historicExteriorReview: rnd() < 0.3, nationalRegister: rnd() < 0.2, preservationRestriction: rnd() < 0.1};
  const plan = core.buildPlan(type, prop, a);
  plan.results.forEach(r => { fired.add(r.id); const g = TOWN.guidanceForRequirement(r); if (g) assert.ok(TOWN.links[g.sourceId], r.id + ' guidance link'); });
  assert.ok(plan.results.filter(r => r.id.startsWith('project.site-plan-review')).length <= 1, 'one site plan answer per plan');
  const report = feasibilityReport(plan), summary = feasibilitySummary(plan);
  assert.ok(sourceUrl(summary.sourceId) && TOWN.links[summary.sourceId], 'summary link');
  for (const c of report.confirmations) assert.ok(c.sourceUrl, c.issue + ' link');
  assert.ok(!report.dimensions.some(d => d.metric === 'lot_coverage'), 'Brookline has no lot-coverage row');
  if (i % 10 === 0) text.push(JSON.stringify([plan.results, report, summary]));
}
assert.deepEqual(TOWN.rules.map(r => r.id).filter(id => !fired.has(id)), [], 'rules that can never fire');
const all = text.join('') + JSON.stringify([questions, TOWN.sources, TOWN.stepGuidance, FOLLOW_UPS, questions.map(q => [guidance.unsureGuidance(q), guidance.questionContext(q, property)])]);
const leak = all.replaceAll('"askNewton":', '').match(/.{60}(?:Newton|newton|NewGov|\bISD\b|\b[Cc]ity\b|1953|Middlesex).{40}/);
assert.equal(leak, null, 'Newton wording in Brookline: ' + leak?.[0]);

// Yard work in a historic district gets a check, not a required certificate.
const yardIds = (a, lhd = true) => core.buildPlan('general_project', {...property, historicExteriorReview: lhd}, {exteriorChange: 'no', ...a}).results.map(r => r.id).filter(id => id.startsWith('property.historic'));
assert.ok(yardIds({siteWork: 'yes'}).includes('property.historic-yard') && yardIds({siteWork: 'no', projectCatalogId: 'site-3'}).includes('property.historic-yard'));
assert.ok(!yardIds({siteWork: 'yes'}).includes('property.historic') && !yardIds({siteWork: 'yes'}, false).includes('property.historic-yard') && !yardIds({siteWork: 'yes', exteriorChange: 'yes'}).includes('property.historic-yard'));

// Table 5.01 checks.
const screen = (d, a, extra = {}) => core.buildPlan('addition', {...property, zoningDistrict: d, ...extra}, a).project;
const fits = {zoningDwellingType: 'one', zoningSideSetbackFt: 10, zoningRearSetbackFt: 30, zoningHeightFt: 35, zoningTotalFloorAreaSqFt: 3000};
let s = screen('S-10', fits);
assert.ok(!s.zoningSetbackExceeds && !s.zoningHeightExceeds && !s.zoningFarExceeds && !s.zoningScreenIncomplete, 'exact limits are within');
s = screen('S-10', {...fits, zoningSideSetbackFt: 9.9, zoningHeightFt: 35.1, zoningTotalFloorAreaSqFt: 3001});
assert.ok(s.zoningSetbackExceeds && s.zoningHeightExceeds && s.zoningFarExceeds);
assert.ok(screen('T-5', {...fits, zoningDwellingType: 'unsure', zoningSideSetbackFt: 8}).zoningScreenIncomplete, '8 ft passes for one home, fails for two');
assert.ok(screen('T-5', {...fits, zoningDwellingType: 'two', zoningSideSetbackFt: 8}).zoningSetbackExceeds);
s = screen('S-7', {...fits, zoningDwellingType: 'two', zoningSideSetbackFt: 8});
assert.ok(s.zoningSetbackExceeds && s.zoningUseNotListed, 'footnote 10: two homes in S need 10 ft, and the use is not allowed');
s = screen('T-5(NH)', fits);
assert.ok(s.zoningMassing && !s.zoningScreenIncomplete && !s.zoningSetbackExceeds, 'T-5(NH) uses the T-5 row plus the shape rules');
const st = (d, a) => { const c = screen(d, {...fits, ...a}).zoningScreen.checks; return [c.setbacks.parts.side.status, c.setbacks.parts.rear.status, c.height.status, c.far.status].map(x => x[0]).join(''); };
for (const [d, a, want, why] of [
  ['T-5', {zoningDwellingType: 'attached', zoningSideSetbackFt: 0}, 'uwww', 'a rowhouse side wall is never called a violation'],
  ['T-5', {zoningDwellingType: 'attached', zoningSideSetbackFt: 20}, 'uwww', 'the end of a long row can need more'],
  ['M-1.0', {zoningDwellingType: 'three', zoningSideSetbackFt: 9}, 'ewww', '10 + L/10 is always over 10'],
  ['M-1.0', {zoningDwellingType: 'three', zoningSideSetbackFt: 14}, 'uwww', 'wall length unknown'],
  ['M-1.0', {zoningDwellingType: 'three', zoningSideSetbackFt: 0}, 'uwww', 'footnote 2 allows the lot line in some cases'],
  ['M-1.5', {zoningDwellingType: 'more', zoningHeightFt: 44, zoningRearSetbackFt: 29}, 'ueww', '30 ft rear is the floor at any height'],
  ['M-1.5', {zoningDwellingType: 'more', zoningHeightFt: 44}, 'uuww', 'tall formula'],
  ['M-1.5', {zoningDwellingType: 'more', zoningHeightFt: 48}, 'uuuw', '45 or 50 ft depends on the buffer'],
  ['M-1.5', {zoningDwellingType: 'more', zoningHeightFt: 51}, 'uuew', 'over both height limits'],
  ['M-2.0', {zoningDwellingType: 'one'}, 'wwww', 'detached house in M'],
  ['SC-7', {zoningDwellingType: 'two', zoningTotalFloorAreaSqFt: 4500}, 'wwwu', '.45 is between the two rows'],
  ['SC-7', {zoningDwellingType: 'two', zoningTotalFloorAreaSqFt: 5100}, 'wwwe', 'over both rows'],
  ['L-0.5', {zoningDwellingType: 'two', zoningTotalFloorAreaSqFt: 5100, zoningHeightFt: 40}, 'wwwe', 'business height and ratio, M yards'],
  ['T-5', {zoningDwellingType: 'unsure', zoningSideSetbackFt: 12}, 'uwww', 'could be a rowhouse']
]) assert.equal(st(d, a), want, d + ': ' + why);
assert.ok(screen('F-1.0', {...fits, zoningDwellingType: 'attached'}).zoningUseConditions);
assert.ok(screen('H-MS', fits).zoningDistrictUnsupported && screen('G-1.75(CC)', fits).zoningDistrictUnsupported);
// Every district and type resolves to a row and a use answer.
const dims = JSON.parse(readFileSync(new URL('../data/brookline/zoning_dimensional.json', import.meta.url)));
for (const d of Object.keys(dims.districts)) for (const t of ['one', 'attached', 'two', 'three', 'more']) {
  assert.ok(dims.districts[d][t]?.length, d + ' ' + t);
  assert.ok(['yes', 'no', 'conditions'].includes(screen(d, {...fits, zoningDwellingType: t}).zoningScreen.use), d + ' ' + t + ' use');
}
assert.ok(screen('S-10', fits, {zoningConflict: true}).zoningDistrictUnknown);
assert.ok(screen('S-10', fits, {lotSizeSqFt: null}).zoningScreenIncomplete, 'missing lot size is never compliance');

// Stormwater: the smaller of 2,500 sq ft or 25% of the lot.
const dirt = (sqft, lot) => core.buildPlan('addition', {...property, lotSizeSqFt: lot}, {siteWork: 'yes', landDisturbanceSqFt: sqft}).project;
assert.ok(dirt(1100, 4000).landDisturbanceOver);
assert.ok(core.buildPlan('addition', property, {siteWork: 'yes', landDisturbanceSqFt: 2600}).results.some(r => r.id === 'project.site-plan-review'), 'digging over the limit needs site plan review');
assert.ok(!dirt(1000, 4000).landDisturbanceOver && !dirt(1000, 4000).landDisturbanceUncertain);
assert.ok(dirt(2000, null).landDisturbanceUncertain && dirt(2600, null).landDisturbanceOver);

// Lookup, with a stubbed network.
for (const [typed, stored] of [
  ['12 Main St., Unit 3, Brookline, MA 02445', '12 MAIN STREET'], ['20 St. Paul St', '20 SAINT PAUL STREET'],
  ['20 Saint Paul Street', '20 SAINT PAUL STREET'], ["9 St. Mary's Ct", '9 SAINT MARYS COURT'], ['5 Unity Rd', '5 UNITY ROAD'],
  ['31.5 Englewood Ave', '31.5 ENGLEWOOD AVENUE'], ['7 VFW Pkwy', '7 VETERANS OF FOREIGN WARS PARKWAY'],
  ['4 Oakland Rd Ext', '4 OAKLAND ROAD EXTENSION'], ['1 Brookline Pl', '1 BROOKLINE PLACE'], ['31-33 Summit Ave', '31-33 SUMMIT AVENUE']
]) assert.equal(core.normalizeAddress(typed), stored);
const ring = [[0, 0], [0, 100], [100, 100], [100, 0], [0, 0]];
const base = {
  'AddressBuildingParcel/MapServer/0': [{attributes: {SiteAddress: '12 MAIN STREET', ASSOC_PAR_1: '001 0100'}, geometry: {x: 5, y: 5}}],
  'AddressBuildingParcel/MapServer/2': [{attributes: {PARCEL_ID: '001 0100', PARCELID: '001-01-00', TOT_LND_AREA: 0}, geometry: {rings: [ring]}}],
  'Planning/MapServer/9': [{attributes: {ZONECLASS: 'S-10'}}], 'Planning/MapServer/11': [{attributes: {ZONECLASS: 'S-10'}}],
  'Property_Tax_Parcels': [{attributes: {YEAR_BUILT: 1900}}, {attributes: {YEAR_BUILT: 0}}]
};
const hosts = new Set(), sent = {};
const stub = replies => { globalThis.fetch = async (url, init) => {
  hosts.add(new URL(url).origin);
  const key = Object.keys(replies).find(k => url.includes(k + '/query') || url.includes(k + '/FeatureServer')) ;
  sent[url] = init.body;
  const r = key ? replies[key] : [];
  if (r === 'fail') return {ok: false, json: async () => ({})};
  return {ok: true, json: async () => (r === 'malformed' ? {error: {message: 'bad'}} : {features: r})};
}; };
stub(base);
let p = await core.resolveProperty('12 Main St');
assert.equal(p.zoningDistrict, 'S-10');
assert.equal(p.lotSizeSqFt, null, 'a lot size of 0 is unknown');
assert.equal(p.yearBuilt, 1900);
assert.ok(!p.floodplain && !p.conservationPotential && !p.zoningConflict);
const body = part => Object.entries(sent).find(([u]) => u.includes(part))[1];
assert.equal(body('Planning/MapServer/7').get('where'), "SFHA_TF='T'", 'low-risk flood areas must not count');
assert.equal(body('Accela/MapServer/5').get('distance'), '150');
assert.equal(body('Hydrography').get('distance'), '200');
stub({'AddressBuildingParcel/MapServer/0': [{attributes: {SiteAddress: '10-12 FENENO TERRACE #_CONDOMAIN', ZIP: '02445'}}]});
assert.deepEqual((await core.searchAddresses('10-12 Feneno Ter')).map(x => x.Address), ['10-12 Feneno Terrace'], 'no leftover unit label in suggestions');
stub({...base, 'Planning/MapServer/11': [{attributes: {ZONECLASS: 'T-5'}}], 'Accela/MapServer/5': [{attributes: {IT_VALDESC: 'BOG'}}]});
p = await core.resolveProperty('12 Main St');
assert.ok(p.zoningConflict && p.wetland && p.conservationPotential);
for (const layer of ['Planning/MapServer/7', 'Planning/MapServer/5', 'Accela/MapServer/5', '1_25_000_USGS_MassDEP_Hydrography']) for (const bad of ['fail', 'malformed']) {
  stub({...base, [layer]: bad});
  await assert.rejects(core.resolveProperty('12 Main St'), /did not answer/, layer + ' ' + bad + ' must stop the plan');
}
stub({...base, 'Property_Tax_Parcels': 'fail'});
assert.equal((await core.resolveProperty('12 Main St')).yearBuilt, null, 'state outage only drops the year built');

// The live site blocks any host missing from this policy.
const csp = JSON.stringify(JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url))));
for (const h of hosts) assert.ok(csp.includes(h), h + ' missing from connect-src');

assert.ok(isFromAnotherTown({}) && isFromAnotherTown({town: 'newton'}) && !isFromAnotherTown({town: 'brookline'}), 'a Newton backup must not open under Brookline rules');

// Same features in both towns: the Brookline page is stale if index.html changed without a rebuild.
const read = f => readFileSync(new URL(f, import.meta.url), 'utf8');
const controls = html => html.match(/\b(?:id|data-page-link|data-project-start|data-project-catalog|data-picker-project|data-catalog-id|name)="[^"]+"/g).filter(x => !/twitter|description|viewport/.test(x));
assert.deepEqual(controls(read('../brookline/index.html')), controls(read('../index.html')), 'run python tools/guides/build.py');
const feedback = [...read('../brookline/index.html').matchAll(/name="project" value="([^"]+)"/g)].map(m => m[1]);
for (const v of feedback) assert.ok(read('../api/feedback.js').includes(`'${v}'`), 'feedback server refuses ' + v);
assert.match(read('../app.js'), /TOWN\.trackPrefix \+ projectType/);

console.log(`brookline: PASS (${TOWN.rules.length} rules all reachable, 3000 plans, ${hosts.size} data hosts allowed)`);
