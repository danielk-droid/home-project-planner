// Building-age facts for the historic pathways. Newton's property record gives a
// year only, so on a given date the building's exact age is either
// (currentYear - yearBuilt - 1) or (currentYear - yearBuilt). A threshold is
// treated as met only when both possible ages meet it; when they straddle it
// the result is a boundary case that needs confirmation.
//   general exterior Historic Review: age > 50
//   historic demolition review:        age >= 50
export function historicAgeFacts(property, answers = {}, asOf = new Date()) {
  const raw = property?.yearBuilt;
  const year = typeof raw === 'number' ? raw
    : (typeof raw === 'string' && /^\s*\d{4}\s*$/.test(raw) ? Number(raw) : NaN);
  const asOfYear = asOf.getFullYear();
  const yearKnown = Number.isInteger(year) && year > 0 && year <= asOfYear;
  const known = answers?.historicAgeKnown;
  const answered = known === 'yes' || known === 'no';
  const minAge = yearKnown ? asOfYear - year - 1 : null;
  const maxAge = yearKnown ? asOfYear - year : null;
  // The City record wins over a homeowner's guess: an answer can add review
  // (a "yes" for an old building) but never remove one the record shows.
  return {
    ageOver50: yearKnown && minAge > 50,
    ageOver50Boundary: yearKnown && minAge <= 50 && maxAge > 50,
    ageAtLeast50: known === 'yes' || (yearKnown && minAge >= 50),
    ageBoundaryUncertain: yearKnown && known !== 'yes' && minAge < 50 && maxAge >= 50,
    ageUnknown: !yearKnown && !answered,
  };
}
