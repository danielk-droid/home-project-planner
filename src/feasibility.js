import { TOWN } from './town.js';

const ZONING_EXCEEDS = new Set([
  'zoning.setback-exceeds',
  'zoning.lot-coverage-exceeds',
  'zoning.height-exceeds',
  'zoning.far-exceeds'
]);

const HISTORIC_REVIEW = new Set([
  'property.historic',
  'property.historic-site',
  'property.landmark-site',
  'property.local-landmark',
  'property.preservation-restriction',
  'property.national-register',
  'property.historic-age',
  'property.historic-age-demolition',
  'property.demolition-review'
]);

const ZONING_UNRESOLVED = new Set([
  'zoning.screen-incomplete',
  'zoning.use-not-listed',
  'zoning.use-conditions',
  'zoning.district-unsupported',
  'zoning.district-unknown'
]);

const HISTORIC_UNRESOLVED = new Set([
  'property.historic-age-boundary-exterior',
  'property.historic-age-unknown',
  'project.historic-status-uncertain',
  'project.age-boundary-uncertain',
  'property.demolition-review-uncertain'
]);

export function feasibilitySummary(plan = {}) {
  const results = Array.isArray(plan.results) ? plan.results : [];
  const ids = new Set(results.map(result => result.id));
  const zoningExceeded = [...ZONING_EXCEEDS].filter(id => ids.has(id));
  const historicReview = [...HISTORIC_REVIEW].filter(id => ids.has(id));
  const unresolved = [...ZONING_UNRESOLVED, ...HISTORIC_UNRESOLVED].filter(id => ids.has(id));
  const screen = plan.project?.zoningScreen;
  const checks = screen?.checks ? Object.values(screen.checks) : [];
  const zoningWithin = screen?.applies && screen.supportedDistrict && checks.length > 0 && checks.every(check => check.status === 'within');

  if (zoningExceeded.length) {
    return TOWN.feasibility.constraint;
  }

  if (historicReview.length) {
    return TOWN.feasibility.historic;
  }

  if (unresolved.length) {
    return TOWN.feasibility.unresolved;
  }

  if (zoningWithin) {
    return TOWN.feasibility.screened;
  }

  return TOWN.feasibility.fallback;
}