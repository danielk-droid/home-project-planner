// Newton driveway work: which permits each answer lists, and what stays open.
import assert from 'node:assert/strict';
import { buildPlan, getQuestions } from '../src/core.js';
import { TOWN } from '../src/town.js';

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

// Each item links to its own City page, never the Tree page ("street" contains "tree").
const guide = {[ZONING]: 'newton-zoning-permit', [ENGINEERING]: 'newton-engineering-permit', [OPEN]: 'newton-stormwater'};
for (const r of [...plan({drivewayWork: 'change', drivewayStreetWork: 'yes'}).results, ...plan({drivewayWork: 'unsure'}).results].filter(x => guide[x.id])) {
  assert.equal(TOWN.guidanceForRequirement(r).sourceId, guide[r.id]);
  assert.ok(TOWN.links[guide[r.id]], r.id + ' link');
  assert.notEqual(r.status, 'required', 'the City text does not settle every job');
}
console.log('driveway permits: PASS');
