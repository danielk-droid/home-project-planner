// Regression tests for the December 2026 audit fixes.
import assert from 'node:assert/strict';
import {buildPlan, deriveProject, catalogArea, getQuestions} from '../src/core.js';

const prop = {resolvedAddress: '1 Test St', zoningDistrict: 'SR2', lotAreaSqFt: 10000, yearBuilt: 1950, historicDistrict: false, floodplain: false};
const ids = p => new Set(p.results.map(r => r.id));

// Library items carry ids like "expansion-1"; they map to their area.
assert.equal(catalogArea('expansion-1'), 'expansion');
assert.equal(catalogArea('garage'), 'garage');
assert.equal(catalogArea(null), null);

// A second-story addition picked from the library gets the addition checks.
{
  const p = buildPlan('general_project', prop, {projectCatalogId: 'expansion-1'});
  const d = p.project;
  assert.equal(d.expansion, true, 'library additions count as expansion');
  assert.equal(d.zoningRelevant, true);
  assert.equal(d.zoningScreen.applies, true, 'zoning screen runs for library additions');
  for (const id of ['property.zoning', 'project.far', 'addition.setback']) assert.ok(ids(p).has(id), `library addition lists ${id}`);
}

// Library garage items count as garage work.
assert.equal(deriveProject('general_project', {projectCatalogId: 'garage-0'}, prop).buildingWork, true);

// Stormwater stays uncertain until both areas are measured; "no" to wall/dewatering does not settle it.
assert.equal(deriveProject('deck', {retainingWallNew: 'no', trenchDewatering: 'no'}, prop).stormwaterFactsUncertain, true);
assert.equal(deriveProject('deck', {landDisturbanceSqFt: 200}, prop).stormwaterFactsUncertain, true);
assert.equal(deriveProject('deck', {landDisturbanceSqFt: 200, newImpervious: 1, newImperviousSqFt: 300}, prop).stormwaterFactsUncertain, false);
assert.equal(deriveProject('deck', {landDisturbanceKnown: 'no'}, prop).stormwaterFactsUncertain, false);

// 400.5 sq ft of new impervious area is in the Minor range (no gap between 400 and 401).
assert.ok(ids(buildPlan('deck', prop, {landDisturbanceSqFt: 100, newImperviousSqFt: 400.5})).has('project.stormwater-minor-impervious'));
assert.ok(!ids(buildPlan('deck', prop, {landDisturbanceSqFt: 100, newImperviousSqFt: 400})).has('project.stormwater-minor-impervious'));

// A skipped deck height still lists the elevated-deck structure review.
assert.ok(ids(buildPlan('deck', prop, {deckNew: 'yes', deckHeight: null})).has('deck.elevated'));
assert.ok(!ids(buildPlan('deck', prop, {deckNew: 'yes', deckHeight: 0})).has('deck.elevated'));

console.log('audit fix regression tests passed');

// Live test, Dec 14: a deck owner who says no trees are affected should not be told to confirm a Tree Save Area,
// and a deck with no demolition should not be asked about gutting the house.
{
  const base = { deckNew: 'yes', deckHeight: 4, structuralChanges: 'yes', demolition: 'no' };
  const noTrees = deriveProject('deck', { ...base, treeImpact: 'no' }, {});
  assert.equal(noTrees.treeSaveAreaUncertain, false);
  const unsureTrees = deriveProject('deck', { ...base, treeImpact: 'unsure' }, {});
  assert.equal(unsureTrees.treeSaveAreaUncertain, true);
  const ids = getQuestions('deck', base).map(q => q.id);
  assert.ok(!ids.includes('guttingExtent'));
  assert.ok(getQuestions('deck', { ...base, demolition: 'yes' }).some(q => q.id === 'guttingExtent'));
}
console.log('live-test fixes passed');
