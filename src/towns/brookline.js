// Brookline town pack: data, property lookup, town-only facts and wording.
import rules from '../../data/brookline/rules.json' with { type: 'json' };
import sources from '../../data/brookline/sources.json' with { type: 'json' };
import questions from '../../data/brookline/questions.json' with { type: 'json' };
import { zoningFacts } from './brookline-zoning.js';

const TOWN_GIS = 'https://gis.brooklinema.gov/server/rest/services/';
const STATE_GIS = 'https://services1.arcgis.com/hGdibHYSPO59RG1h/arcgis/rest/services/';
const LAYER = {
  address: TOWN_GIS + 'AddressBuildingParcel/MapServer/0',
  parcel: TOWN_GIS + 'AddressBuildingParcel/MapServer/2',
  restriction: TOWN_GIS + 'Planning/MapServer/0',
  landmark: TOWN_GIS + 'Planning/MapServer/1',
  registerSite: TOWN_GIS + 'Planning/MapServer/3',
  registerDistrict: TOWN_GIS + 'Planning/MapServer/4',
  localHistoric: TOWN_GIS + 'Planning/MapServer/5',
  flood: TOWN_GIS + 'Planning/MapServer/7',
  zoning: TOWN_GIS + 'Planning/MapServer/9',
  overlay: TOWN_GIS + 'Planning/MapServer/10',
  parcelZoning: TOWN_GIS + 'Planning/MapServer/11',
  wetland: TOWN_GIS + 'Accela/MapServer/5',
  stream: STATE_GIS + '1_25_000_USGS_MassDEP_Hydrography/FeatureServer/0',
  stateParcel: STATE_GIS + 'Massachusetts_Property_Tax_Parcels/FeatureServer/0'
};
const DOWN = 'The Brookline map service did not answer. Try again in a few minutes.';

// POST, because a lot outline can be too long for a URL. A reply without a
// features list is a failure, never "nothing mapped here".
async function query(url, params) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url + '/query', {
      method: 'POST', signal: controller.signal,
      body: new URLSearchParams({f: 'json', returnGeometry: 'false', ...params})
    });
    const data = res.ok ? await res.json() : null;
    if (!Array.isArray(data?.features)) throw new Error(DOWN);
    return data.features;
  } catch {
    throw new Error(DOWN);
  } finally {
    clearTimeout(timer);
  }
}

const quote = s => String(s).replace(/'/g, "''");
// Drops a leftover unit label such as "#_CONDOMAIN".
const siteName = s => titleCase(String(s || '').replace(/ #.*$/, ''));
const titleCase = s => String(s || '').toLowerCase().replace(/(^|[\s-])([a-z])/g, (m, a, b) => a + b.toUpperCase());

// Street endings people type, matched to the Town's spelled-out list.
const ENDINGS = {ST: 'STREET', STR: 'STREET', RD: 'ROAD', AV: 'AVENUE', AVE: 'AVENUE', PL: 'PLACE', EXT: 'EXTENSION', TER: 'TERRACE', TERR: 'TERRACE', CIR: 'CIRCLE', CSWY: 'CROSSWAY', CT: 'COURT', DR: 'DRIVE', SQ: 'SQUARE', LN: 'LANE', CRES: 'CRESCENT', CR: 'CRESCENT', PKY: 'PARKWAY', PKWY: 'PARKWAY'};

// "12 Main St., Unit 3, Brookline MA 02445" -> "12 MAIN STREET"
export function normalizeAddress(input) {
  return String(input || '').toUpperCase().replace(/\s+/g, ' ').trim()
    .replace(/,?\s*\d{5}(?:-\d{4})?$/, '')
    .replace(/,?\s*(?:MA|MASS|MASSACHUSETTS)\.?$/, '')
    .replace(/(?:,\s*|\s)(?:BROOKLINE|CHESTNUT HILL)$/, '')
    .replace(/,?\s*(?:#|\bAPT\b|\bUNIT\b|\bSUITE\b).*$/, '')
    .replace(/(\d)\.(?=\d)/g, '$1@').replace(/[.'’]/g, '').replace(/@/g, '.').replace(/,/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(\S+) ST (?=\S)/, '$1 SAINT ')
    .replace(/^(\S+) VFW\b/, '$1 VETERANS OF FOREIGN WARS')
    .replace(/ (\S+)(?= (?:EXTENSION|EXT|WEST)$)/, (m, word) => ' ' + (ENDINGS[word] || word))
    .replace(/^(\S+ .+ )(\S+)$/, (m, start, end) => start + (ENDINGS[end] || end));
}

export async function searchAddresses(value) {
  const text = quote(normalizeAddress(String(value || '').slice(0, 200)).replace(/[%_]/g, ''));
  if (!text) return [];
  // The spelled-out ending may be a half-typed word ("10 Park Dr" for "Drew"), so the short form is searched too.
  const short = Object.entries(ENDINGS).find(([, full]) => text.endsWith(' ' + full))?.[1];
  const typed = short ? Object.keys(ENDINGS).filter(k => ENDINGS[k] === short).map(k => text.slice(0, -short.length) + k) : [];
  // A few buildings are listed only as a range, such as 31-33.
  const [, number, street] = text.match(/^(\d+) (.+)$/) || [];
  const patterns = [text, ...typed].map(t => `${t}%`).concat(number ? [`${number}-% ${street}%`, `%-${number} ${street}%`] : []);
  const rows = await query(LAYER.address, {
    where: `(${patterns.map(t => `SiteAddress LIKE '${t}'`).join(' OR ')}) AND SiteAddress NOT LIKE '0 %'`,
    outFields: 'SiteAddress,ZIP', returnDistinctValues: 'true', orderByFields: 'SiteAddress', resultRecordCount: '30'
  });
  const seen = new Map();
  for (const {attributes: a} of rows) {
    const site = siteName(a.SiteAddress);
    if (site && !seen.has(site)) seen.set(site, {Address: site, City: 'Brookline', ZipCode: a.ZIP});
  }
  return [...seen.values()].slice(0, 8);
}

export async function resolveProperty(input) {
  const address = normalizeAddress(input);
  if (!/^\d/.test(address)) throw new Error('Enter a Brookline street address, including the house number.');
  const found = await query(LAYER.address, {
    // The Town's list holds one road ending in RD, so the text as typed is tried too,
    // and one condo building with a leftover unit label on its street address.
    where: `SiteAddress IN ('${quote(address)}','${quote(String(input).toUpperCase().trim())}','${quote(address)} #_CONDOMAIN')`,
    outFields: 'SiteAddress,ASSOC_PAR_1', returnGeometry: 'true', resultRecordCount: '200'
  });
  const hit = found.find(f => f.geometry?.x != null && f.geometry?.y != null);
  if (!hit) throw new Error('The Town’s address list has no match for that address. Pick one from the suggestions. No plan was made.');
  const sr = '2249';
  const point = {geometry: JSON.stringify({x: hit.geometry.x, y: hit.geometry.y}), geometryType: 'esriGeometryPoint', inSR: sr, spatialRel: 'esriSpatialRelIntersects'};
  const parcelFields = {outFields: 'PARCEL_ID,PARCELID,CLASS_CODE_DESC,TOT_LND_AREA', returnGeometry: 'true'};
  // The lot under the address point; the recorded parcel number is the backup.
  let parcels = await query(LAYER.parcel, {...point, ...parcelFields});
  if (parcels.length !== 1 && hit.attributes.ASSOC_PAR_1) {
    const recorded = await query(LAYER.parcel, {...parcelFields, where: `PARCEL_ID='${quote(hit.attributes.ASSOC_PAR_1)}'`});
    if (recorded.length) parcels = recorded;
  }
  const parcel = parcels.find(p => p.geometry?.rings);
  if (!parcel) throw new Error('The Town’s map found the address but not its lot. No plan was made.');
  const p = parcel.attributes;
  const byId = `PARCEL_ID='${quote(p.PARCEL_ID)}'`;
  const lot = {geometry: JSON.stringify({rings: parcel.geometry.rings}), geometryType: 'esriGeometryPolygon', inSR: sr, spatialRel: 'esriSpatialRelIntersects'};
  const within = feet => ({...lot, distance: String(feet), units: 'esriSRUnit_Foot'});

  const [zoning, recordZoning, overlays, lhd, regDistrict, regSite, landmark, restriction, flood, wetlands, streams, state] = await Promise.all([
    query(LAYER.zoning, {...point, outFields: 'ZONECLASS'}),
    query(LAYER.parcelZoning, {where: byId, outFields: 'ZONECLASS'}),
    query(LAYER.overlay, {...point, outFields: 'ZONEDESC'}),
    query(LAYER.localHistoric, {...point, outFields: 'LocalHistoricDist'}),
    query(LAYER.registerDistrict, {...point, outFields: 'NRSR_Dist,TYPE'}),
    query(LAYER.registerSite, {where: byId, outFields: 'PARCEL_ID'}),
    query(LAYER.landmark, {where: `ASSOC_PAR_1='${quote(p.PARCEL_ID)}'`, outFields: 'NationalHistoricSite'}),
    query(LAYER.restriction, {where: byId, outFields: 'PreservationRestriction'}),
    // The flood layer also maps low-risk areas; T marks the high-risk zones.
    query(LAYER.flood, {...lot, where: "SFHA_TF='T'", outFields: 'FLD_ZONE'}),
    query(LAYER.wetland, {...within(150), outFields: 'IT_VALDESC'}),
    // 7 and 8 are aqueducts and dams.
    query(LAYER.stream, {...within(200), where: 'ARC_CODE NOT IN (7,8)', outFields: 'ARC_CODE,NAME'}),
    // Year built is context only, so a state outage must not block the plan.
    query(LAYER.stateParcel, {where: `TOWN_ID=46 AND MAP_PAR_ID='${quote(p.PARCELID)}'`, outFields: 'YEAR_BUILT'}).catch(() => [])
  ]);

  const names = (rows, key) => [...new Set(rows.map(f => titleCase(f.attributes[key]).trim()).filter(Boolean))].join(', ');
  const zoningDistrict = zoning[0]?.attributes.ZONECLASS?.trim() || null;
  const recordDistrict = recordZoning[0]?.attributes.ZONECLASS?.trim() || null;
  const zoningConflict = zoning.length > 1 || Boolean(zoningDistrict && recordDistrict && zoningDistrict !== recordDistrict);
  const lotSize = Number(p.TOT_LND_AREA) > 0 ? Number(p.TOT_LND_AREA) : null;
  const years = [...new Set(state.map(f => f.attributes.YEAR_BUILT).filter(y => y > 1600))];
  const yearBuilt = years.length === 1 ? years[0] : null;
  const homeOverlays = names(overlays.filter(f => !/PROPOSED|SOL\)|TRANSIT PARKING|MUNICIPAL/i.test(f.attributes.ZONEDESC || '')), 'ZONEDESC').replace(/Mbta-Ca/g, 'MBTA-CA');
  const national = regDistrict.length + regSite.length + landmark.length > 0;
  const none = 'None returned by layer';
  return {
    resolvedAddress: siteName(hit.attributes.SiteAddress) + ', Brookline',
    parcelId: p.PARCELID || null,
    zoningDistrict, zoningConflict,
    lotSizeSqFt: lotSize,
    yearBuilt,
    historicDistrict: names(lhd, 'LocalHistoricDist') || null,
    historicExteriorReview: lhd.length > 0,
    nationalRegister: national,
    preservationRestriction: restriction.length > 0,
    floodplain: flood.length > 0,
    wetland: wetlands.length > 0,
    stream: streams.length > 0,
    conservationPotential: flood.length + wetlands.length + streams.length > 0,
    historicStatusUnknown: true,
    openPermitsUnknown: true,
    sources: ['brookline-addresses', 'brookline-parcels', 'brookline-zoning-map', 'brookline-overlays', 'brookline-lhd-map', 'brookline-register-map', 'brookline-restrictions-map', 'brookline-flood-map', 'brookline-wetlands-map', 'massgis-hydrography', 'massgis-parcels'],
    evidence: [
      {label: 'Address', value: siteName(hit.attributes.SiteAddress), source: 'brookline-addresses'},
      {label: 'Parcel', value: p.PARCELID || 'Not returned', source: 'brookline-parcels'},
      {label: 'Zoning', value: zoningDistrict || 'Not resolved', source: 'brookline-zoning-map'},
      ...(zoningConflict ? [{label: 'Zoning on parcel record', value: recordDistrict || 'More than one district', source: 'brookline-parcels'}] : []),
      {label: 'Overlay district', value: homeOverlays || none, source: 'brookline-overlays'},
      {label: 'Lot size', value: lotSize == null ? 'Not returned' : lotSize.toLocaleString('en-US') + ' sq ft', source: 'brookline-parcels'},
      {label: 'Year built (state record)', value: yearBuilt ?? 'Not returned', source: 'massgis-parcels'},
      {label: 'Local historic district', value: lhd.length ? names(lhd, 'LocalHistoricDist') || 'Mapped' : none, source: 'brookline-lhd-map'},
      {label: 'National or State Register', value: national ? names(regDistrict, 'NRSR_Dist') || names(landmark, 'NationalHistoricSite') || 'Listed individually' : none, source: 'brookline-register-map'},
      {label: 'Preservation restriction', value: restriction.length ? names(restriction, 'PreservationRestriction') || 'Mapped' : none, source: 'brookline-restrictions-map'},
      {label: 'FEMA high-risk flood zone', value: flood.length ? 'Zone ' + [...new Set(flood.map(f => f.attributes.FLD_ZONE))].join(', ') + ' touches the lot' : none, source: 'brookline-flood-map'},
      {label: 'Wetland', value: wetlands.length ? 'Mapped within 150 ft of the lot' : none, source: 'brookline-wetlands-map'},
      {label: 'Stream or shoreline', value: streams.length ? 'Mapped within 200 ft of the lot' : none, source: 'massgis-hydrography'}
    ]
  };
}

const measured = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export function projectFacts({projectType, area, property, answers: a, zoningApplies}) {
  const isDeck = projectType === 'deck', isAddition = projectType === 'addition';
  const outdoors = isDeck || isAddition || a.siteWork === 'yes' || a.exteriorChange === 'yes';
  // Limit: 2,500 sq ft or 25% of the lot, whichever is smaller.
  const lot = measured(property?.lotSizeSqFt) || null;
  const limit = lot ? Math.min(2500, lot * 0.25) : null;
  const disturbed = measured(a.landDisturbanceSqFt);
  const over = disturbed != null && disturbed > (limit ?? 2500);
  const district = String(property?.zoningDistrict || '');
  const known = district !== '' && !property?.zoningConflict;
  const removal = a.demolition === 'yes' || a.demolition === 'unsure' || a.exteriorExpansion === 'yes';
  return {
    ...zoningFacts(property, a, zoningApplies),
    additionWork: zoningApplies,
    adu: area === 'adu',
    deckProject: isDeck || ['exterior-0', 'exterior-1'].includes(a.projectCatalogId),
    accessoryBuilding: area === 'garage',
    drivewayWork: ['site-3', 'site-4'].includes(a.projectCatalogId),
    floorAreaBonusDistrict: known ? /^SC?-/.test(district) : null,
    landDisturbanceOver: over,
    landDisturbanceUncertain: outdoors && !over && a.landDisturbanceKnown !== 'no' && (disturbed == null || limit == null),
    demolitionReview: a.demolitionExtent === 'yes',
    demolitionReviewUncertain: a.demolitionExtent === 'unsure' || (a.demolitionExtent == null && (isAddition || removal)),
    treeRemoval: a.treeRemoval === 'yes',
    treeWithin30Ft: a.treeWithin30Ft === 'yes',
    treeUncertain: a.treeRemoval === 'unsure' || a.treeWithin30Ft === 'unsure' || (a.treeWithin30Ft == null && outdoors)
  };
}

const LINK_IDS = ['brookline-gis', 'brookline-zoning-table', 'brookline-online', 'brookline-forms', 'brookline-building', 'brookline-coa', 'brookline-accela', 'brookline-special-permit', 'brookline-adu', 'brookline-demolition', 'brookline-historic', 'brookline-tree', 'brookline-stormwater', 'brookline-site-plan', 'brookline-curb-cut', 'brookline-wetlands', 'brookline-energy'];
const links = Object.fromEntries(LINK_IDS.map(id => [id, sources.find(s => s.id === id).url]));

const stepGuidance = {
  property: {
    description: 'Make sure the address and lot shown here are the ones you plan to work on. Check the Town’s maps and property record before relying on anything site-specific.',
    sourceId: 'brookline-gis', where: 'Open the Town’s map page and pick a property or zoning map, then search your address.'
  },
  scope: {
    description: 'Write down exactly what you are changing: rooms, outside work, added area, structural work, utilities, and any change to the footprint. This decides which reviews and forms you need.',
    sourceId: 'brookline-building', where: 'Start with the Building Department. It handles zoning checks and building, plumbing, gas and electrical permits. Call 617-730-2100 with questions.'
  },
  site: {
    description: 'Check what can change your path: zoning, historic status, trees, wetlands, flood zones and stormwater.',
    sourceId: 'brookline-zoning-table', where: 'Use Zoning Table 5.01 for size and setback limits. For historic, tree, wetlands and stormwater questions, use the Town pages linked in your workflow.'
  },
  applications: {
    description: 'Prepare the applications, drawings and forms for the reviews that apply. Get any historic, tree or special permit approval you need first, because it can hold up the building permit.',
    sourceId: 'brookline-online', where: 'Apply through the Town’s Accela portal. The online permits page has the link and a step-by-step guide.'
  },
  inspections: {
    description: 'Schedule an inspection at each stage your permits call for, and keep the results. Don’t cover work that still needs to be inspected.',
    sourceId: 'brookline-building', where: 'Ask the Building Department how to book the inspections for each permit.'
  },
  final: {
    description: 'Finish the final inspections and sign-offs. Get a Certificate of Occupancy if your project needs one.',
    sourceId: 'brookline-forms', where: 'The forms page has the Certificate of Occupancy application and the final cost affidavit.'
  },
  closeout: {
    description: 'Check that every permit is closed, so nothing is left open on your property’s record.',
    sourceId: 'brookline-accela', where: 'Search your address in the Accela portal and look at the status of each permit.'
  }
};

// Where to start for each group of rules, by rule id rather than by wording.
const GUIDANCE = [
  [/^adu\./, 'brookline-adu', 'The Town’s ADU page explains the current rules and the steps to apply.'],
  [/^(zoning\.|property\.zoning|project\.(zoning|far)|addition\.setback|addition\.footprint)/, 'brookline-zoning-table', 'Find your district in Table 5.01, then read the footnotes that go with it.'],
  [/demolition/, 'brookline-demolition', 'The demolition page has the application, the diagrams staff use, and the review steps.'],
  [/^property\.(historic|preservation|national|conservation-district)|^project\.historic/, 'brookline-historic', 'Start with the Local Historic Districts page and contact preservation staff before you finish your plans.'],
  [/^project\.tree/, 'brookline-tree', 'The tree page has the permit application, fees and exemptions.'],
  [/^project\.stormwater/, 'brookline-stormwater', 'The stormwater page explains the by-law and the erosion control plan.'],
  [/^project\.site-plan/, 'brookline-site-plan', 'The site plan page lists what Public Works needs to see.'],
  [/^(property\.floodplain|project\.conservation)/, 'brookline-wetlands', 'The Wetlands Protection page explains the buffer areas and how to reach Conservation staff.'],
  [/^site\.driveway/, 'brookline-curb-cut', 'The street and curb cut page has the application.'],
  [/^project\.energy/, 'brookline-energy', 'The Town posts this guide to the stretch code.'],
  [/^workflow\.open-permits/, 'brookline-accela', 'Search your address in the permit portal.'],
  [/^workflow\.inspections/, 'brookline-building', 'Ask the Building Department how to book inspections.'],
  [/^project\.(building|mechanical|electrical|plumbing|gas|fire)/, 'brookline-online', 'The online permits page links to the portal and a step-by-step guide.']
];
function guidanceForRequirement(x) {
  const g = GUIDANCE.find(([re]) => re.test(x.id));
  return g ? {sourceId: g[1], where: g[2]} : null;
}

const KINDS = [['SC-', 'single-family and converted two-family'], ['S-', 'single-family'], ['T-', 'two-family'], ['F-', 'three-family'], ['M-', 'apartment house']];
const kindOf = code => KINDS.find(([p]) => String(code).trim().toUpperCase().startsWith(p));
const zoningLabel = code => (!code ? 'Zoning not resolved' : kindOf(code) ? `${code} (${kindOf(code)[1]} district)` : 'Zoning ' + code);
const isNonResidentialZoning = code => Boolean(code) && !kindOf(code);

const Y = 'yes', N = 'no';
const NOT_CHECKED = [[Y, 'Yes', Y], [N, 'No, and I have checked', N], ['unknown', 'I have not checked', 'unsure']];
const CONTACT = 'Brookline Building Department, 617-730-2100';

export default {
  id: 'brookline', name: 'Brookline', gov: 'Town', gis: 'Brookline map', evidenceNote: 'the Town of Brookline’s map layers, plus state records for streams and the year built',
  buildingOffice: 'the Brookline Building Department', storagePrefix: 'bhpp-project:', trackPrefix: 'brookline_',
  rules, sources, questions, normalizeAddress, resolveProperty, searchAddresses, projectFacts,
  stepGuidance, links, zoningLabel, isNonResidentialZoning, guidanceForRequirement,
  questionContext(question, property = {}) {
    if (question?.id === 'zoningDwellingType') return 'If you are unsure, HPP compares every building type the Town’s table lists for your district and keeps any difference uncertain.';
    if (question?.id === 'landDisturbanceSqFt' && Number(property?.lotSizeSqFt) > 0) {
      return `On this lot, Brookline’s limit is ${Math.round(Math.min(2500, property.lotSizeSqFt * 0.25)).toLocaleString('en-US')} square feet.`;
    }
    return '';
  },
  unsureHelp: {
    zoningDwellingType: 'Count separate homes with their own kitchen and entrance. Your tax bill or property record usually lists the type.',
    historicPreservationRestriction: 'A preservation restriction is recorded with the deed. The Norfolk Registry of Deeds or Brookline preservation staff can confirm it.',
    demolitionExtent: 'Your designer can work this out from the drawings. The Town posts diagrams that show how staff measure it.',
    treeWithin30Ft: 'Measure the trunk 4.5 feet above the ground. A trunk about 19 inches around is 6 inches wide.',
    treeRemoval: 'Measure the trunk 4.5 feet above the ground. A trunk about 19 inches around is 6 inches wide.'
  },
  followUps: {
    zoningDwellingType: ['How many separate front doors or kitchens will the building have, not counting an ADU?', [['one', 'One, standing on its own', 'one'], ['attached', 'One, sharing a side wall with the next house', 'attached'], ['two', 'Two', 'two'], ['three', 'Three', 'three'], ['more', 'Four or more', 'more'], ['unknown', 'I can’t tell', 'unsure']]],
    historicNationalRegister: ['Has a historic database, the Town, or a past owner ever said the property is on the National Register?', NOT_CHECKED],
    demolitionExtent: ['What will happen to the outside of the building?', [['big', 'A whole side, a quarter of the walls, or much of the roof will be removed or covered', Y], ['small', 'Only small areas will change', N], ['unknown', 'I don’t have drawings yet', 'unsure']]],
    treeWithin30Ft: ['Is there a tree with a trunk at least 19 inches around within 30 feet of the digging, building or demolition?', [[Y, 'Yes', Y], [N, 'No', N], ['unknown', 'I have not measured', 'unsure']]],
    treeRemoval: ['Will any tree with a trunk at least 19 inches around come down?', [[Y, 'Yes', Y], [N, 'No', N], ['unknown', 'I have not measured', 'unsure']]]
  },
  feasibility: {
    constraint: {level: 'constraint', label: 'POTENTIAL ZONING CONSTRAINT', title: 'The project is not shown as allowed by right yet.', description: 'At least one size you entered is outside the Brookline limits HPP can check. You may need a special permit. Only the Town can decide that, from a complete survey and plans.', contact: 'Start with the ' + CONTACT + ', before you take the design further.', sourceId: 'brookline-special-permit'},
    historic: {level: 'review', label: 'TOWN REVIEW NEEDED', title: 'Feasibility depends on historic review.', description: 'The property or the work falls under a historic review. That does not mean the project is banned, but HPP can’t say it is feasible before the Town reviews it.', contact: 'Talk to Brookline preservation staff before relying on the normal permit steps.', sourceId: 'brookline-historic'},
    unresolved: {level: 'unknown', label: 'FEASIBILITY NOT YET ESTABLISHED', title: 'More property or design information is needed.', description: 'HPP could not finish the zoning or historic check. Missing information was not treated as compliance.', contact: 'Ask the ' + CONTACT + ', about zoning. Ask preservation staff about historic status or demolition review.', sourceId: 'brookline-building'},
    screened: {level: 'screened', label: 'NO ISSUE FOUND IN THE LIMITED CHECK', title: 'The sizes you entered are within the limits HPP can check.', description: 'This is not a zoning decision or approval. Front setback, open space, lot size, overlay districts, nonconformities and easements are not checked here.', contact: 'Confirm the final survey and plans with the ' + CONTACT + '.', sourceId: 'brookline-building'},
    fallback: {level: 'unknown', label: 'FEASIBILITY NEEDS TOWN CONFIRMATION', title: 'HPP can’t tell whether this project is allowed from these answers alone.', description: 'Permit, code, zoning and site conditions may still control the project. No missing fact was treated as approval.', contact: 'Start with the ' + CONTACT + '.', sourceId: 'brookline-building'}
  },
  report: {
    limitations: 'This is a preliminary planning analysis based on the information available to HPP. It is not a zoning decision or permit approval, and it does not replace confirmation from the Town of Brookline or a qualified professional.',
    zoningSource: 'brookline-zoning-table',
    notScreened: [
      'Building depth, stories and roof shape in T-5(NH) (§5.93)',
      'Front setback (Brookline can use your neighbors’ average, up to twice the table number, §5.54)',
      'Landscaped and usable open space',
      'Lot size and frontage minimums',
      'Overlay districts and neighborhood conservation districts',
      'Existing nonconformities, easements and special permit relief'
    ],
    dimensionIssues: /Building type|Exact size limit/,
    // The size check records its own reason on every number it can't settle.
    limitsReason: () => null,
    farReason: (screen, far) => far.reason,
    districtConfirmations({screen, addInfo, addConfirmation}) {
      if (screen.applies && screen.districtStatus === 'unknown') {
        addConfirmation({issue: 'Zoning district', reason: 'The Town’s records did not settle which zoning district applies, so HPP did not apply any size limits.', informationNeeded: 'The zoning district for this lot', question: 'Which zoning district applies to this lot?', contact: CONTACT, sourceId: 'brookline-building', priority: 1});
        addInfo('Zoning district for the lot');
      }
      if (screen.applies && screen.districtStatus === 'unsupported') {
        addConfirmation({issue: 'Size limits for this district', reason: `${screen.district} has its own size rules that HPP does not check.`, informationNeeded: `The setback, height and floor area limits in ${screen.district}`, question: `What setback, height and floor area limits apply to this project in ${screen.district}?`, contact: CONTACT, sourceId: 'brookline-building', priority: 1});
      }
    },
    dimensionConfirmations({screen, dimensions, addInfo, addConfirmation, STATUS}) {
      if (dimensions.some(d => d.status === STATUS.NEEDS_CONFIRMATION && /number of homes/.test(d.explanation))) {
        addInfo('The number of homes in the building after the project');
        addConfirmation({issue: 'Building type', reason: 'Brookline’s side setback and height limits change with the number of homes, and the answer changes this result.', informationNeeded: 'The number of homes in the building', question: 'Does this building count as a one-, two- or three-family home for zoning?', contact: CONTACT, sourceId: 'brookline-building', priority: 2});
      }
      const open = dimensions.filter(d => d.status === STATUS.NEEDS_CONFIRMATION && !d.missingInputs.length && !/number of homes/.test(d.explanation));
      if (open.length) addConfirmation({issue: 'Exact size limit', reason: `HPP can’t settle this limit: ${open.map(d => d.label[0].toLowerCase() + d.label.slice(1)).join(', ')}. ${open[0].explanation}`, informationNeeded: 'The limit the Building Department applies to your plans', question: 'Which exact limits apply to my building under Table 5.01 and its footnotes?', contact: CONTACT, sourceId: 'brookline-building', priority: 2});
      if (screen.use === 'no' || screen.use === 'conditions') {
        addConfirmation({issue: 'Number of homes allowed', reason: screen.use === 'no' ? 'The Town’s use table does not list this type of building as allowed in this district. An existing building may keep older rights.' : 'The Town’s use table allows this type of building here only under certain conditions.', informationNeeded: 'How many homes the building legally has now', question: 'Is this number of homes legal on this lot, and what conditions apply?', contact: CONTACT, sourceId: 'brookline-building', priority: 1});
      }
      if (screen.applies && screen.district === 'T-5(NH)') {
        addConfirmation({issue: 'Building depth and roof shape', reason: 'T-5(NH) also limits building depth, stories, roof types and dormers (§5.93). HPP does not measure these.', informationNeeded: 'Building depth, lot depth and the roof plan', question: 'Does the plan meet the T-5(NH) shape rules in §5.93?', contact: CONTACT, sourceId: 'brookline-building', priority: 3, notEvaluated: true});
      }
      if (screen.applies && screen.supportedDistrict) {
        addConfirmation({issue: 'Front setback', reason: 'Brookline can require a deeper front setback based on your neighbors’ houses. HPP can’t measure those, so it shows no front setback result.', informationNeeded: 'Your front setback and those of the houses within 150 feet on your block', question: 'What front setback applies to this lot under the averaging rule in §5.54?', contact: CONTACT, sourceId: 'brookline-building', priority: 5, notEvaluated: true});
      }
    },
    historicConfirmation: {issue: 'Historic status and review', reason: 'The Town’s maps may not show every historic status, and it can change which reviews this work needs.', informationNeeded: 'The property’s historic status, and how much outside wall and roof will change', question: 'What is this property’s historic status, and which historic reviews does this work need?', contact: 'Brookline preservation staff', sourceId: 'brookline-historic', priority: 6},
    stormwaterInfo: 'Area of ground the project will disturb',
    stormwaterConfirmation: {issue: 'Stormwater review', reason: 'The area of ground to be disturbed was not provided, and a missing measurement is never treated as under the limit.', informationNeeded: 'Square feet of ground to be graded or cleared', question: 'Does the site work need an Erosion and Sediment Control Plan?', contact: 'Brookline Engineering, 617-730-2139', sourceId: 'brookline-stormwater', priority: 7}
  }
};
