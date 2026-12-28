// Brookline size screen from Zoning By-Law Table 5.01. Same statuses as
// src/zoning.js: within, exceeds, unknown. Missing numbers stay unknown.
import table from '../../data/brookline/zoning_dimensional.json' with { type: 'json' };
import { toMeasurement } from '../zoning.js';

const EPS = 1e-9;
const TYPES = ['one', 'attached', 'two', 'three', 'more'];
const WHY = {
  homes: 'the number of homes in the building is not established and the possible limits give different results',
  attached: 'a middle rowhouse needs no side setback, but one at the end of a row needs 10 ft or more',
  converted: 'the limit depends on whether this building was converted from a one-family house',
  sideFormula: 'the side limit here is 10 ft plus a tenth of the wall’s length, and HPP does not have that length',
  tall: 'at 40 ft or taller, the side and rear limits here grow with the building’s height and length',
  buffer: 'the lower height limit applies near S, SC, T and F districts, and HPP does not measure that distance'
};

export function zoningScreen(property = {}, answers = {}, applies = true) {
  const raw = property?.zoningDistrict;
  const district = typeof raw === 'string' && raw.trim() ? raw.trim().toUpperCase() : null;
  const base = {applies: Boolean(applies), district, supportedDistrict: false, checks: {}, missing: []};
  if (!applies) return base;
  // Two Town records that disagree on the district establish neither.
  if (!district || property.zoningConflict) return {...base, districtStatus: 'unknown'};
  const spec = table.districts[district];
  if (!spec) return {...base, districtStatus: 'unsupported'};
  const type = TYPES.includes(answers.zoningDwellingType) ? answers.zoningDwellingType : null;

  const possible = type ? spec[type] : Object.values(spec).flat();
  const lotRaw = toMeasurement(answers.zoningLotAreaSqFt) ?? toMeasurement(property?.lotSizeSqFt);
  const lotArea = lotRaw > 0 ? lotRaw : null;
  const missing = [];
  const need = (value, label) => { if (value == null) missing.push(label); return value; };
  const heightFt = need(toMeasurement(answers.zoningHeightFt), 'building height');
  // A formula limit can prove a number too small, but never that it is enough.
  const isFormula = (row, key) => (key === 'side' && row.sideFloor) || (key === 'rear' && row.tall && !(heightFt < 40));
  const outcome = (row, key, value, ok) => {
    if (key === 'side' && row.tall && !(heightFt < 40)) return 'unknown';
    // Footnote 2: some buildings here may sit exactly on the side line.
    if (key === 'side' && row.sideFloor && value === 0) return 'unknown';
    if (!ok(value, row[key])) return 'exceeds';
    return isFormula(row, key) ? 'unknown' : 'within';
  };
  const reason = key => {
    if (!type) return WHY.homes;
    if (key === 'height') return WHY.buffer;
    if (type === 'attached' && possible.some(row => row.side === 0)) return WHY.attached;
    if (possible.some(row => row.tall) && !(heightFt < 40)) return WHY.tall;
    return possible.some(row => row.sideFloor) ? WHY.sideFormula : WHY.converted;
  };
  // Definite only when every row that could apply gives the same answer.
  const judge = (value, key, ok) => {
    const outcomes = value == null ? ['unknown'] : [...new Set(possible.map(row => outcome(row, key, value, ok)))];
    const status = outcomes.length === 1 ? outcomes[0] : 'unknown';
    const plain = status === 'exceeds' || !possible.some(row => isFormula(row, key));
    return {status, value, limits: plain ? Object.fromEntries(possible.map((row, i) => [i, row[key]])) : {}, ...(status === 'unknown' && value != null ? {reason: reason(key)} : {})};
  };
  const atLeast = (v, l) => v + EPS >= l, atMost = (v, l) => v <= l + EPS;

  need(lotArea, 'lot area');
  const parts = {
    side: judge(need(toMeasurement(answers.zoningSideSetbackFt), 'side setback'), 'side', atLeast),
    rear: judge(need(toMeasurement(answers.zoningRearSetbackFt), 'rear setback'), 'rear', atLeast)
  };
  const height = judge(heightFt, 'height', atMost);
  const gfa = need(toMeasurement(answers.zoningTotalFloorAreaSqFt), 'total floor area');
  const far = judge(gfa == null || lotArea == null ? null : gfa / lotArea, 'far', atMost);
  const both = [parts.side.status, parts.rear.status];
  return {
    ...base, supportedDistrict: true, districtStatus: 'supported', sourceId: table.source.id,
    dwellingType: type, use: type ? table.uses[district.match(/^[A-Z]+/)[0]][type] : null, lotArea, missing,
    checks: {
      setbacks: {status: both.includes('exceeds') ? 'exceeds' : both.includes('unknown') ? 'unknown' : 'within', parts},
      height: {status: height.status, height: height.value, limits: height.limits, reason: height.reason},
      far: {status: far.status, ratio: far.value == null ? null : Math.round(far.value * 10000) / 10000, limits: far.limits, reason: far.reason}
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
    zoningUseNotListed: s.use === 'no',
    zoningUseConditions: s.use === 'conditions',
    zoningMassing: s.applies && s.district === 'T-5(NH)',
    zoningDistrictUnsupported: s.applies && s.districtStatus === 'unsupported',
    zoningDistrictUnknown: s.applies && s.districtStatus === 'unknown'
  };
}
