// Newton driveway work: which permits each answer lists, and what stays open.
import assert from 'node:assert/strict';
import { buildPlan, getQuestions } from '../src/core.js';
import { TOWN } from '../src/town.js';
import { feasibilitySummary } from '../src/feasibility.js';

const property = {resolvedAddress: 'SYNTHETIC TEST ONLY', zoningDistrict: 'SR2', lotSizeSqFt: 10000, yearBuilt: 1990};
const ZONING = 'project.driveway-zoning', ENGINEERING = 'project.driveway-engineering', OPEN = 'project.driveway-uncertain';
const plan = a => buildPlan('general_project', property, {primaryWorkArea: 'site', ...a});
const fired = a => plan(a).results.map(r => r.id).filter(id => id.startsWith('project.driveway-')).sort();

for (const [answers, expected] of [
  [{drivewayWork: 'repave'}, [ENGINEERING]],
  [{drivewayWork: 'repave', drivewayStreetWork: 'unsure'}, [ENGINEERING]],
  [{drivewayWork: 'change', drivewayStreetWork: 'no'}, [ZONING]],
  [{drivewayWork: 'change', drivewayStreetWork: 'yes'}, [ENGINEERING, ZONING]],
  [{drivewayWork: 'change', drivewayStreetWork: 'unsure'}, [OPEN, ZONING]],
  [{drivewayWork: 'change'}, [OPEN, ZONING]],
  [{drivewayWork: 'unsure', drivewayStreetWork: 'yes'}, [ENGINEERING, OPEN]],
  [{drivewayWork: 'unsure', drivewayStreetWork: 'no'}, [OPEN]],
  [{drivewayWork: 'no', drivewayStreetWork: 'yes'}, []],
  [{}, []],
  // "Change a driveway" and "Add or modify parking" with no answer stay open.
  [{projectCatalogId: 'site-3'}, [OPEN]],
  [{projectCatalogId: 'site-4'}, [OPEN]],
  [{projectCatalogId: 'site-3', drivewayWork: 'no'}, []],
  [{projectCatalogId: 'site-0'}, []]
]) assert.deepEqual(fired(answers), expected, JSON.stringify(answers));

// Asked for site projects even when "site work" is no; not asked for a kitchen.
const asked = a => getQuestions('general_project', a).map(q => q.id).filter(id => id.startsWith('driveway'));
assert.deepEqual(asked({primaryWorkArea: 'site', siteWork: 'no'}), ['drivewayWork']);
assert.deepEqual(asked({primaryWorkArea: 'kitchen', siteWork: 'no'}), []);
assert.deepEqual(asked({primaryWorkArea: 'site', drivewayWork: 'repave'}), ['drivewayWork']);
assert.deepEqual(asked({primaryWorkArea: 'site', drivewayWork: 'change'}), ['drivewayWork', 'drivewayStreetWork']);

// New paving reaches the stormwater check even when "site work" is no.
const landAsked = drivewayWork => getQuestions('general_project', {primaryWorkArea: 'site', siteWork: 'no', drivewayWork}).some(q => q.id === 'landDisturbanceKnown');
assert.deepEqual(['change', 'unsure', 'repave', 'no'].map(landAsked), [true, true, false, false]);
assert.ok(plan({siteWork: 'no', drivewayWork: 'change', landDisturbanceKnown: 'yes', newImperviousSqFt: 500}).results.some(r => r.id === 'project.stormwater-minor-impervious'));

// A driveway adds no floor area, so the addition checks stay off; buildings and walls keep them.
const has = (a, p = {}) => { const ids = new Set(buildPlan('general_project', {...property, ...p}, a).results.map(r => r.id)); return (...want) => want.map(id => ids.has(id)); };
const yard = {primaryWorkArea: 'site', siteWork: 'yes', exteriorChange: 'no'};
const ADDITION = ['project.far', 'addition.setback'];
for (const drivewayWork of ['repave', 'change']) assert.deepEqual(has({...yard, drivewayWork})(...ADDITION, 'property.zoning', 'project.engineering'), [false, false, true, true], drivewayWork);
for (const extra of [{retainingWallNew: 'yes'}, {projectCatalogId: 'site-2'}, {projectCatalogId: 'garage-0'}, {primaryWorkArea: 'exterior'}, {exteriorChange: 'yes'}, {drivewayWork: 'no'}])
  assert.deepEqual(has({...yard, drivewayWork: 'repave', ...extra})(...ADDITION), [true, true], JSON.stringify(extra));

// Outdoor work reaches site reviews even when nothing on the building changes.
const HISTORIC = ['property.historic', 'property.historic-site'];
const inDistrict = {historicExteriorReview: true}, quiet = {...yard, siteWork: 'no'};
for (const [a, want] of [
  [{...quiet, drivewayWork: 'change'}, [true, false]], [{...quiet, drivewayWork: 'repave'}, [false, true]],
  [{...quiet, drivewayWork: 'unsure'}, [false, true]], [{...yard, drivewayWork: 'no'}, [false, true]],
  [{...quiet, drivewayWork: 'no'}, [false, false]], [{...yard, exteriorChange: 'yes'}, [true, false]]
]) {
  assert.deepEqual(has(a, inDistrict)(...HISTORIC), want, JSON.stringify(a));
  assert.deepEqual(has(a)(...HISTORIC), [false, false], 'outside a district');
}
assert.equal(feasibilitySummary(buildPlan('general_project', {...property, ...inDistrict}, {...quiet, drivewayWork: 'repave'})), TOWN.feasibility.historic);
for (const status of ['localLandmark', 'preservationRestriction']) {
  const key = status === 'localLandmark' ? 'historicLocalLandmark' : 'historicPreservationRestriction';
  assert.deepEqual([{...quiet, drivewayWork: 'repave'}, yard, {...quiet, drivewayWork: 'no'}, {...yard, exteriorChange: 'yes'}].map(a => has({...a, [key]: 'yes'})('property.landmark-site')[0]), [true, true, false, false], key);
  assert.ok(getQuestions('general_project', {...quiet, drivewayWork: 'repave'}).some(q => q.id === key), key + ' is asked');
}
const SITE = ['project.conservation', 'property.floodplain', 'project.tree-site', 'project.tree-save-area-uncertain'];
const wet = {conservationPotential: true, floodplain: true};
for (const a of [{...quiet, drivewayWork: 'change'}, {...quiet, drivewayWork: 'repave'}, {...quiet, drivewayWork: 'unsure'}, {...quiet, projectCatalogId: 'site-3'}, yard]) assert.deepEqual(has(a, wet)(...SITE), [true, true, true, true], JSON.stringify(a));
assert.deepEqual(has({...quiet, drivewayWork: 'no'}, wet)(...SITE), [false, false, false, false]);
assert.deepEqual(has({...yard, treeSaveAreaKnown: 'no'}, wet)('project.tree-save-area-uncertain'), [false]);
assert.deepEqual(has({...yard, exteriorChange: 'yes'})('project.tree', 'project.tree-site'), [true, false]);
for (const [id, source] of [['property.historic-site', 'newton-historic'], ['project.tree-site', 'newton-tree']])
  assert.equal(TOWN.guidanceForRequirement(buildPlan('general_project', {...property, ...inDistrict}, {...quiet, drivewayWork: 'repave'}).results.find(r => r.id === id)).sourceId, source);

// Each item links to its own City page, never the Tree page ("street" contains "tree").
const guide = {[ZONING]: 'newton-zoning-permit', [ENGINEERING]: 'newton-engineering-permit', [OPEN]: 'newton-stormwater'};
for (const r of [...plan({drivewayWork: 'change', drivewayStreetWork: 'yes'}).results, ...plan({drivewayWork: 'unsure'}).results].filter(x => guide[x.id])) {
  assert.equal(TOWN.guidanceForRequirement(r).sourceId, guide[r.id]);
  assert.ok(TOWN.links[guide[r.id]], r.id + ' link');
  assert.notEqual(r.status, 'required', 'the City text does not settle every job');
}
console.log('driveway permits: PASS');
