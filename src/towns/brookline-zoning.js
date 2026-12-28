// Brookline size screen from Zoning By-Law Table 5.01. Same statuses as
// src/zoning.js: within, exceeds, unknown. Missing numbers stay unknown.
import table from '../../data/brookline/zoning_dimensional.json' with { type: 'json' };
import { toMeasurement } from '../zoning.js';

const EPS = 1e-9;
const TYPES = ['one', 'two', 'three', 'more'];

export function zoningScreen(property = {}, answers = {}, applies = true) {
  const raw = property?.zoningDistrict;
  const district = typeof raw === 'string' && raw.trim() ? raw.trim().toUpperCase() : null;
  const base = {applies: Boolean(applies), district, supportedDistrict: false, checks: {}, missing: []};
  if (!applies) return base;
  // Two Town records that disagree on the district establish neither.
  if (!district || property.zoningConflict) return {...base, districtStatus: 'unknown'};
  const spec = table.districts[district];
  const type = TYPES.includes(answers.zoningDwellingType) ? answers.zoningDwellingType : null;
  if (!spec || (type && !spec[type])) return {...base, districtStatus: 'unsupported'};

  const possible = type ? {[type]: spec[type]} : spec;
  const lotRaw = toMeasurement(answers.zoningLotAreaSqFt) ?? toMeasurement(property?.lotSizeSqFt);
  const lotArea = lotRaw > 0 ? lotRaw : null;
  const missing = [];
  const need = (value, label) => { if (value == null) missing.push(label); return value; };
  // Definite only when every still-possible building type gives the same answer.
  const judge = (value, key, ok) => {
    const limits = Object.fromEntries(Object.entries(possible).map(([t, s]) => [t, s[key]]));
    const outcomes = [...new Set(Object.values(limits).map(l => (value == null ? 'unknown' : ok(value, l) ? 'within' : 'exceeds')))];
    return {status: outcomes.length === 1 ? outcomes[0] : 'unknown', value, limits};
  };
  const atLeast = (v, l) => v + EPS >= l, atMost = (v, l) => v <= l + EPS;

  need(lotArea, 'lot area');
  const parts = {
    side: judge(need(toMeasurement(answers.zoningSideSetbackFt), 'side setback'), 'side', atLeast),
    rear: judge(need(toMeasurement(answers.zoningRearSetbackFt), 'rear setback'), 'rear', atLeast)
  };
  const height = judge(need(toMeasurement(answers.zoningHeightFt), 'building height'), 'height', atMost);
  const gfa = need(toMeasurement(answers.zoningTotalFloorAreaSqFt), 'total floor area');
  const far = judge(gfa == null || lotArea == null ? null : gfa / lotArea, 'far', atMost);
  const both = [parts.side.status, parts.rear.status];
  return {
    ...base, supportedDistrict: true, districtStatus: 'supported', sourceId: table.source.id,
    dwellingType: type, lotArea, missing,
    checks: {
      setbacks: {status: both.includes('exceeds') ? 'exceeds' : both.includes('unknown') ? 'unknown' : 'within', parts},
      height: {status: height.status, height: height.value, limits: height.limits},
      far: {status: far.status, ratio: far.value == null ? null : Math.round(far.value * 10000) / 10000, limits: far.limits}
    }
  };
}

export function zoningFacts(property, answers, applies) {
  const s = zoningScreen(property, answers, applies);
  const st = k => s.checks[k]?.status;
  return {
    zoningScreen: s,
    zoningSetbackExceeds: st('setbacks') === 'exceeds',
    zoningHeightExceeds: st('height') === 'exceeds',
    zoningFarExceeds: st('far') === 'exceeds',
    zoningScreenIncomplete: s.supportedDistrict && ['setbacks', 'height', 'far'].some(k => st(k) === 'unknown'),
    zoningDistrictUnsupported: s.applies && s.districtStatus === 'unsupported',
    zoningDistrictUnknown: s.applies && s.districtStatus === 'unknown'
  };
}
