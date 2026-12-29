// Newton town pack: data, property lookup, town-only facts and wording.
import rules from '../../data/rules.json' with { type: 'json' };
import sources from '../../data/sources.json' with { type: 'json' };
import questions from '../../data/questions.json' with { type: 'json' };
import { zoningFacts } from '../zoning.js';
import { historicAgeFacts } from '../historic-age.js';

export function normalizeAddress(input) {
  let s = input.trim().replace(/\s+/g,' ');
  s = s.replace(/,?\s*\d{5}(?:-\d{4})?\s*$/,'');
  s = s.replace(/,?\s*(MA|MASSACHUSETTS)\s*$/i,'');
  s = s.replace(/,\s*$/,'');
  return s;
}

function arcgisUrl(layer, params) {
  const u = new URL(`https://gisweb.newtonma.gov/server/rest/services/Data/MapServer/${layer}/query`);
  for (const [k,v] of Object.entries(params)) u.searchParams.set(k,String(v));
  u.searchParams.set('f','json');
  return u.toString();
}

async function query(layer, params) {
  const res = await fetch(arcgisUrl(layer, params));
  if (!res.ok) throw new Error(`Newton GIS request failed (${res.status})`);
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || 'Newton GIS returned an error');
  return data;
}

export async function resolveProperty(addressInput) {
  const address = normalizeAddress(addressInput);
  if (!address) throw new Error('Enter a Newton street address.');

  const addressData = await query(12, {
    where: `Address='${address.replace(/'/g,"''")}'`,
    outFields: '*', returnGeometry: true, resultRecordCount: 10
  });
  let addressFeature = addressData.features?.[0];

  if (!addressFeature) {
    const parsed = parseStreetAddress(address);
    if (!parsed) throw new Error('Enter a Newton street address, including the house number.');
    const where = `Number=${parsed.number} AND UPPER(FullStName)=UPPER('${parsed.street.replace(/'/g,"''")}')`;
    const fallback = await query(12, {where, outFields:'*', returnGeometry:true, resultRecordCount:10});
    addressFeature = fallback.features?.[0];
  }
  if (!addressFeature) throw new Error('Newton GIS could not resolve that address. No property-specific plan was generated.');

  const a = addressFeature.attributes;
  const point = addressFeature.geometry;
  if (point?.x == null || point?.y == null) {
    throw new Error('Newton GIS resolved the address, but did not return a usable map point.');
  }

  // Do not join the parcel table by street text. Newton's address and parcel
  // layers are separate datasets and their text fields are not guaranteed to
  // use identical formatting. Resolve the parcel spatially from the official
  // address point instead.
  const pointSpatialReference = point.spatialReference?.wkid || addressFeature.geometry?.spatialReference?.wkid || 2249;

  let parcelData = await query(47, {
    geometry: JSON.stringify(point),
    geometryType: 'esriGeometryPoint',
    inSR: pointSpatialReference,
    spatialRel: 'esriSpatialRelIntersects',
    outFields:'*',
    returnGeometry:true,
    resultRecordCount:10
  });

  // Some address points can sit just outside the mapped parcel boundary.
  // Give the parcel resolver a small official-GIS spatial tolerance before
  // declaring the property unresolved.
  if (!parcelData.features?.length) {
    parcelData = await query(47, {
      geometry: JSON.stringify(point),
      geometryType: 'esriGeometryPoint',
      inSR: pointSpatialReference,
      distance: 75,
      units: 'esriSRUnit_Foot',
      spatialRel: 'esriSpatialRelIntersects',
      outFields:'*',
      returnGeometry:true,
      resultRecordCount:10
    });
  }

  // Last fallback: try the parcel's own address fields using the normalized
  // address number/street. This handles parcels whose GIS point/boundary
  // relationship is imperfect.
  if (!parcelData.features?.length) {
    const parsed = parseStreetAddress(a.Address || address);
    if (parsed) {
      const street = parsed.street.replace(/'/g,"''");
      const number = parsed.number.replace(/'/g,"''");
      const variants = [
        `AddressNum='${number}' AND UPPER(Street)=UPPER('${street}')`,
        `Number=${number} AND UPPER(Street)=UPPER('${street}')`
      ];
      for (const where of variants) {
        const candidate = await query(47, {
          where, outFields:'*', returnGeometry:true, resultRecordCount:10
        });
        if (candidate.features?.length) {
          parcelData = candidate;
          break;
        }
      }
    }
  }

  const parcel = parcelData.features?.[0];
  if (!parcel) throw new Error('Newton GIS resolved the address but did not resolve a parcel. The plan is not property-specific yet.');

  const p = parcel.attributes;

  const gisPointParams = {
    geometry: JSON.stringify(point),
    geometryType: 'esriGeometryPoint',
    inSR: pointSpatialReference,
    spatialRel: 'esriSpatialRelIntersects',
    outFields: '*',
    returnGeometry: false,
    resultRecordCount: 10
  };
  // Overlay layers decide negative facts (no floodplain, no historic district).
  // A response without a features array is malformed, not "nothing mapped";
  // fail the lookup rather than turn it into a false negative.
  const overlay = async layer => {
    const data = await query(layer, gisPointParams);
    if (!Array.isArray(data.features)) throw new Error('Newton GIS returned an incomplete map-layer response. Try again later.');
    return data;
  };
  const [zoning, historic, flood, wetlands, wetlandRestrictions, wetlandBuffers, streams] = await Promise.all([
    overlay(24), overlay(39), overlay(41), overlay(27), overlay(26), overlay(29), overlay(16)
  ]);

  const zoningAttrs = zoning.features?.[0]?.attributes || {};
  const historicAttrs = historic.features?.[0]?.attributes || {};
  const floodAttrs = flood.features?.[0]?.attributes || {};
  const wetlandAttrs = wetlands.features?.[0]?.attributes || {};
  const streamAttrs = streams.features?.[0]?.attributes || {};
  const conservationSignals = [flood, wetlands, wetlandRestrictions, wetlandBuffers, streams].some(x => x.features?.length);

  return {
    resolvedAddress: a.Address || address,
    parcelId: p.MAP_PAR_ID || null,
    zoningDistrict: zoningAttrs.Zoning || p.Zoning || null,
    lotSizeSqFt: p.Lot_Size ?? null,
    yearBuilt: p.Year_Built ?? null,
    historicDistrict: historicAttrs.Name || null,
    // Rule contract: property.floodplain is a boolean (mapped / not mapped).
    // The layer name is kept separately; a name string must never be the fact
    // the floodplain rule compares against (incident INC-2026-09-27-01, private log).
    floodplain: Boolean(flood.features?.length),
    floodplainName: floodAttrs.Name || null,
    wetland: wetlandAttrs.Name || null,
    stream: streamAttrs.Name || null,
    conservationPotential: conservationSignals,
    historicExteriorReview: Boolean(historic.features?.length),
    localLandmark: null,
    preservationRestriction: null,
    nationalRegister: null,
    historicStatusUnknown: true,
    openPermitsUnknown: true,
    sources: ['newton-addresses','newton-parcels','newton-zoning','newton-historic-districts','newton-floodplain','newton-wetlands','newton-streams'],
    evidence: [
      {label:'Address',value:a.Address || address,source:'newton-addresses'},
      {label:'Parcel',value:p.MAP_PAR_ID || 'Not returned',source:'newton-parcels'},
      {label:'Zoning',value:zoningAttrs.Zoning || p.Zoning || 'Not resolved',source:'newton-zoning'},
      {label:'Year built',value:p.Year_Built ?? 'Not returned',source:'newton-parcels'},
      {label:'Lot size',value:p.Lot_Size == null ? 'Not returned' : Number(p.Lot_Size).toLocaleString() + ' sq ft',source:'newton-parcels'},
      {label:'Historic district',value:historic.features?.length ? (historicAttrs.Name || 'Mapped (name not returned)') : 'None returned by layer',source:'newton-historic-districts'},
      {label:'Floodplain',value:flood.features?.length ? (floodAttrs.Name || 'Mapped (name not returned)') : 'None returned by layer',source:'newton-floodplain'},
      {label:'Wetlands',value:wetlandAttrs.Name || 'None returned by layer',source:'newton-wetlands'},
      {label:'Stream',value:streamAttrs.Name || 'None returned by layer',source:'newton-streams'},
      {label:'Conservation signal',value:conservationSignals ? 'Potential conservation review area' : 'No mapped signal returned',source:'newton-conservation'}
    ]
  };
}
function parseStreetAddress(s) {
  const m = s.match(/^\s*(\d+)\s+(.+?)\s*$/);
  return m ? {number:m[1],street:m[2]} : null;
}

async function searchAddresses(value) {
  const boundedValue = String(value || '').trim().slice(0, 200);
  if (!boundedValue) return [];
  const u = new URL('https://gisweb.newtonma.gov/server/rest/services/Data/MapServer/12/query');
  u.searchParams.set('where', `UPPER(Address) LIKE UPPER('${boundedValue.replace(/'/g, "''")}%')`);
  u.searchParams.set('outFields', 'Address,AddressID,Number,NumberSuffix,FullStName,City,ZipCode');
  u.searchParams.set('orderByFields', 'Address ASC');
  u.searchParams.set('resultRecordCount', '8');
  u.searchParams.set('returnGeometry', 'false');
  u.searchParams.set('f', 'json');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  let res;
  try {
    res = await fetch(u, {signal: controller.signal});
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Address search timed out. Please try again.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (!res.ok) throw new Error('Address search failed');
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || 'Address search failed');
  return (data.features || []).map(f => f.attributes).filter(x => x.Address);
}

const stepGuidance = {
  property: {
    description:'Confirm that the address and parcel identified by the planner are the property you intend to work on. Use Newton GIS/Assessing tools to check the parcel and property record before relying on site-specific requirements.',
    sourceId:'newton-gis',
    where:'Open Newton GIS and use the property/address search. From there, review the parcel record and available property layers.'
  },
  scope: {
    description:'Write down exactly what you are changing: rooms, exterior work, added area, structural work, utilities, and whether the work changes the building footprint. This determines which reviews and permit materials can be relevant.',
    sourceId:'newton-planning',
    where:'Start with Planning & Development and review Planning Applications, Zoning review, and the Building Permit pathway. Then use the application instructions that match your project.'
  },
  site: {
    description:'Check the property conditions that can change the project path: zoning, historic status, trees, wetlands/conservation, floodplain, setbacks, and other site constraints.',
    sourceId:'newton-zoning',
    where:'For zoning, use Newton’s interactive zoning map or the Planning & Development zoning resources. For historic, conservation, and tree issues, use the corresponding City department pages linked below.'
  },
  applications: {
    description:'Prepare the application, drawings, and supporting documents required for the reviews that apply to this project, then submit them through the City’s current online process.',
    sourceId:'newton-planning',
    where:'Planning applications and building permits are submitted through NewGov. The Planning & Development page explains the application categories and links to the current application system.'
  },
  inspections: {
    description:'Schedule inspections at the stages required for the work and keep the inspection results and trade signoffs with the project record. Do not close up work that still needs to be inspected.',
    sourceId:'newton-inspections',
    where:'Use Newton Inspectional Services’ inspection-request instructions to determine how to request the inspections for your permit.'
  },
  final: {
    description:'Finish the final inspections and required signoffs, then confirm that the permit record contains the required final documentation before treating the project as complete.',
    sourceId:'newton-final-checklist',
    where:'Use the City’s final inspection/checklist guidance and the permit record to verify that required inspections and documents are complete.'
  },
  closeout: {
    description:'Check for open permits or unfinished requirements and complete the City’s closeout process so the project record is not left incomplete.',
    sourceId:'newton-closeout',
    where:'Use Newton’s open-permit search/closeout guidance. If a permit cannot be closed from the available instructions, contact Inspectional Services for the specific record.'
  }
};

const links = {
  'newton-gis':'https://www.newtonma.gov/government/information-technology/gis',
  'newton-zoning':'https://www.newtonma.gov/about/city-maps-available-for-download',
  'newton-planning':'https://www.newtonma.gov/government/planning',
  'newton-zoning-applications':'https://www.newtonma.gov/government/planning/resources/applications-forms-and-brochures',
  'newton-newgov':'https://newtonma.portal.opengov.com/',
  'newton-fire':'https://www.newtonma.gov/government/fire/fire-prevention/plan-reviews',
  'newton-tree':'https://www.newtonma.gov/government/parks-recreation-culture/urban-forestry/tree-preservation-ordinance',
  'newton-conservation':'https://www.newtonma.gov/government/planning/divisions/conservation-office/wetlands-permitting-rev',
  'newton-historic':'https://www.newtonma.gov/government/planning/historic-preservation',
  'newton-inspections':'https://www.newtonma.gov/government/inspectional-services',
  'newton-final-checklist':'https://www.newtonma.gov/government/inspectional-services/inspection-requests-2376',
  'newton-closeout':'https://www.newtonma.gov/government/inspectional-services/how-to-close-open-permits',
  'newton-isd':'https://www.newtonma.gov/government/inspectional-services',
  'newton-zoning-permit':'https://newtonma.portal.opengov.com/categories/1071',
  'newton-engineering-permit':'https://newtonma.viewpointcloud.com/categories/1079/record-types/1006490',
  'newton-stormwater':'https://www.newtonma.gov/government/public-works/engineering'
};

const ZONING_PREFIXES = [['SR','Single Residence'],['MR','Multi-Residence'],['BU','Business'],['MU','Mixed Use'],['MAN','Manufacturing'],['PUB','Public Use'],['OS','Open Space']];
function zoningLabel(code) {
  if (!code) return 'Zoning not resolved';
  const c = String(code).trim().toUpperCase();
  const hit = ZONING_PREFIXES.find(([p]) => c.startsWith(p));
  if (!hit) return 'Zoning ' + code;
  const num = c.slice(hit[0].length).trim();
  return code + ' (' + hit[1] + (num ? ' ' + num : '') + ' district)';
}
function isNonResidentialZoning(code) {
  if (!code) return false;
  const c = String(code).trim().toUpperCase();
  return !c.startsWith('SR') && !c.startsWith('MR');
}
// Driveway items are matched by id because the word checks below would misread
// them ("street" contains "tree").
const DRIVEWAY_GUIDANCE = {
  'project.driveway-zoning': {sourceId:'newton-zoning-permit', where:'On NewGov, open Inspectional Services and choose the Zoning Permit Application.'},
  'project.driveway-engineering': {sourceId:'newton-engineering-permit', where:'This is the NewGov application your contractor files. Call Engineering at 617-796-1020 first if you are not sure it applies.'},
  'project.driveway-uncertain': {sourceId:'newton-stormwater', where:'Call Newton Engineering at 617-796-1020 and describe the driveway work.'}
};
function guidanceForRequirement(x) {
  if (DRIVEWAY_GUIDANCE[x.id]) return DRIVEWAY_GUIDANCE[x.id];
  const t = (x.title + ' ' + x.action + ' ' + (x.explanation || '')).toLowerCase();
  if (t.includes('fire')) return {sourceId:'newton-fire', where:'On the Fire Department Plan Reviews page, use the Residential Plan Review (1–6 dwelling units) section and the NewGov submission link. Residential building permit applications are reviewed by Newton Fire.'};  if (t.includes('zoning') || t.includes('setback') || t.includes('far') || t.includes('lot coverage')) return {sourceId:'newton-zoning-applications', where:'On Planning & Development, use the zoning resources and the Zoning review application. The City’s interactive zoning map is also linked from its map resources.'};
  if (t.includes('tree')) return {sourceId:'newton-tree', where:'On the Tree Preservation Ordinance page, look for Tree Permit Application – Construction and the Tree Save Area requirements. Exterior construction can require a Tree Permit even when no tree is being removed.'};
  if (t.includes('historic')) return {sourceId:'newton-historic', where:'On Historic Preservation, use Submit an Application to determine whether the property follows the Historic District Commission or Newton Historical Commission track.'};
  if (t.includes('conservation') || t.includes('wetland') || t.includes('floodplain') || t.includes('stream')) return {sourceId:'newton-conservation', where:'On Wetlands Permitting Info, review the regulated-area thresholds and the examples/resources for properties near wetlands, streams, or floodplains.'};
  if (t.includes('inspection')) return {sourceId:'newton-inspections', where:'On Inspectional Services, use Online Permitting/inspection request information to determine how and when to request the required inspection.'};
  if (t.includes('energy') || t.includes('hers')) return {sourceId:'newton-planning', where:'Start with the City’s planning/building application resources, then follow the energy-code documentation requirements identified for your permit.'};
  return null;
}
function questionContext(question, property = {}) {
  if (question?.id === 'zoningLotEra') {
    const raw = property?.yearBuilt;
    const year = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^\s*\d{4}\s*$/.test(raw) ? Number(raw) : null);
    if (Number.isInteger(year) && year > 0) {
      return `Newton's property record lists the building year as ${year}. That is not the same as the date the legal lot was created, so HPP cannot answer this question from the building year.`;
    }
    return 'The legal lot-creation date is not available from the property facts HPP received. If you are unsure, HPP will compare every still-possible limit and identify what needs City confirmation.';
  }
  if (question?.id === 'zoningRoofType') {
    return 'Choose the roof form at the house’s highest point. If you are unsure, HPP will compare both published height limits and keep any differing outcome uncertain.';
  }
  return '';
}


const Y = 'yes', N = 'no';
const yn = () => [[Y, 'Yes', Y], [N, 'No', N]];
// A building built in this year or earlier is at least 50 years old today.
const AGE_CUTOFF_YEAR = new Date().getFullYear() - 50;


function eraReason(screen, limits) {
  return !screen.lotEra && limits.length > 1 ? 'the lot creation date (before or on/after 12/7/1953) is not established and the possible limits give different results' : null;
}


// A driveway project with no answer (such as an older saved plan) stays uncertain.
function drivewayFacts(a, area, zoningApplies) {
  const change = a.drivewayWork === 'change', unsure = a.drivewayWork === 'unsure';
  const known = change || a.drivewayWork === 'repave';
  const unanswered = a.drivewayWork == null && ['site-3', 'site-4'].includes(a.projectCatalogId);
  const siteOrDriveway = a.siteWork === 'yes' || known || unsure || unanswered;
  return {
    drivewayChange: change,
    drivewayRepave: a.drivewayWork === 'repave',
    drivewayStreetWork: (change || unsure) && a.drivewayStreetWork === 'yes',
    drivewayUncertain: unsure || unanswered || (change && !['yes', 'no'].includes(a.drivewayStreetWork)),
    siteOrDriveway,
    siteTreeUncertain: siteOrDriveway && a.treeSaveAreaKnown !== 'no' && a.treeImpact !== 'no',
    // Driveway work with no building or wall adds no floor area, so the
    // addition checks do not apply. The general zoning review still does.
    drivewayOnly: known && !zoningApplies && (area || a.primaryWorkArea) === 'site' && a.exteriorChange === 'no' &&
      a.projectCatalogId !== 'site-2' && !['yes', 'unsure'].includes(a.retainingWallNew)
  };
}

export default {
  id: 'newton', name: 'Newton', gov: 'City', gis: 'Newton GIS', evidenceNote: 'Newton’s official GIS layers',
  buildingOffice: 'Newton Inspectional Services', storagePrefix: 'nhpp-project:', trackPrefix: '',
  rules, sources, questions, normalizeAddress, resolveProperty, searchAddresses,
  projectFacts: ({area, property, answers, zoningApplies}) => ({...historicAgeFacts(property, answers), ...zoningFacts(property, answers, zoningApplies), ...drivewayFacts(answers, area, zoningApplies)}),
  stepGuidance, links, zoningLabel, isNonResidentialZoning, guidanceForRequirement, questionContext,
  unsureHelp: {
    zoningLotEra: 'This asks when the legal lot was created, not when the house was built. The Middlesex South Registry of Deeds or Newton Planning staff can confirm it.',
    historicLocalLandmark: 'Newton Historic Preservation staff can tell you whether the property is a designated Local Landmark.',
    historicPreservationRestriction: 'A Preservation Restriction is recorded on the deed. The Registry of Deeds or Newton Historic Preservation staff can confirm.',
    historicAgeKnown: 'Newton’s property record often shows the building year; it can be approximate. Newton Historic Preservation staff can confirm.',
    treeSaveAreaKnown: 'A Tree Save Area is the protected zone around a protected tree’s roots, including a neighbor’s tree near the property line. An arborist can help.',
    drivewayWork: 'Repaving puts new pavement over the same area. If any part gets wider, longer, or moves, choose the first answer. Your paving contractor can tell you.',
    drivewayStreetWork: 'The curb, the sidewalk, and the sloped opening between them are usually in the public way, not on your lot.'
  },
  followUps: {
    zoningLotEra: ['What does your deed or recorded lot plan show for when the lot was created?', [['before', 'Before December 7, 1953', 'before_1953'], ['after', 'On or after December 7, 1953', 'on_or_after_1953'], ['unknown', 'I can\u2019t find it', 'unsure']], 'The year the house was built does not answer this. Only the lot\u2019s recorded creation date does.'],
    historicLocalLandmark: ['Has the City, a deed, or a past owner ever said the property is a Newton Local Landmark?', [[Y, 'Yes', Y], [N, 'No, and I have checked', N], ['unknown', 'I have not checked', 'unsure']]],
    historicNationalRegister: ['Has a historic database, the City, or a past owner ever said the property is on the National Register?', [[Y, 'Yes', Y], [N, 'No, and I have checked', N], ['unknown', 'I have not checked', 'unsure']]],
    historicAgeKnown: ['Roughly when was the building built?', [['older', `In ${AGE_CUTOFF_YEAR} or earlier`, Y], ['newer', `After ${AGE_CUTOFF_YEAR}`, N], ['unknown', 'I can\u2019t tell', 'unsure']]],
    treeSaveAreaKnown: ['Will any digging, building, paving, or equipment be under the branches of a large tree, including a neighbor\u2019s tree?', yn()],
    drivewayWork: ['After the work, will the paved area be the same size and in the same place?', [['same', 'Yes, just new pavement', 'repave'], ['different', 'No, it will be bigger, moved, or new', 'change'], ['none', 'The driveway and parking will not be touched', N], ['unknown', 'I can\u2019t tell yet', 'unsure']]],
    drivewayStreetWork: ['Will your contractor cut, replace, or pave anything between your property line and the street?', [[Y, 'Yes', Y], [N, 'No', N], ['unknown', 'I can\u2019t tell yet', 'unsure']]]
  },
  feasibility: {
    constraint: {
        level:'constraint',
        label:'POTENTIAL ZONING CONSTRAINT',
        title:'The project is not shown as feasible by right yet.',
        description:'At least one entered dimension is outside HPP’s screened Newton limit. Zoning relief may be needed; only the City can determine the applicable path from a complete survey and plans.',
        contact:'Start with Newton Inspectional Services or the Current Planning Division before advancing the design.',
        sourceId:'newton-planning'
      },
    historic: {
        level:'review',
        label:'CITY REVIEW NEEDED',
        title:'Feasibility depends on historic review.',
        description:'The property or proposed work falls within a historic-review pathway. This does not mean the project is prohibited, but HPP cannot establish feasibility before the applicable City review.',
        contact:'Confirm the project with Newton Historic Preservation before relying on the standard permit path.',
        sourceId:'newton-historic'
      },
    unresolved: {
        level:'unknown',
        label:'FEASIBILITY NOT YET ESTABLISHED',
        title:'More property or design information is required.',
        description:'HPP could not complete the relevant zoning or historic screen. Missing information was not treated as compliance.',
        contact:'Ask Newton Inspectional Services or Current Planning to review the property and proposed work; contact Historic Preservation when the unresolved item concerns age or historic status.',
        sourceId:'newton-isd'
      },
    screened: {
        level:'screened',
        label:'NO ISSUE FOUND IN THE LIMITED SCREEN',
        title:'The entered dimensions are within the limits HPP can screen.',
        description:'This is not a zoning determination or approval. Front setback, open space, stories, facade width, nonconformities, easements, and other property-specific conditions are not fully determined here.',
        contact:'Confirm the final survey and plans through Newton’s zoning and building review before construction.',
        sourceId:'newton-planning'
      },
    fallback: {
      level:'unknown',
      label:'FEASIBILITY REQUIRES CITY CONFIRMATION',
      title:'HPP cannot determine whether this project is allowed from these answers alone.',
      description:'Permit, code, zoning, site, and property-specific conditions may still control the project. No missing fact was treated as approval.',
      contact:'Start with Newton Inspectional Services; use Current Planning for zoning and Historic Preservation for historic-property questions.',
      sourceId:'newton-isd'
  }
  },
  report: {
    limitations: 'This is a preliminary planning analysis based on the information available to HPP. It is not a zoning determination, permit approval, or substitute for confirmation from the City of Newton or a qualified professional.',
    zoningSource: 'newton-zoning-ordinance',
    notScreened: [
      'Front setback (Newton applies a front-setback averaging rule HPP cannot calculate)',
      'Usable open space',
      'Number of stories / 2.5-story limits',
      'Residential facade build-out ratio (Sec. 1.5.7)',
      'Existing nonconformities, easements, rear-lot rules and special-permit relief'
    ],
    dimensionIssues: /Lot creation|FAR allowance|Garage/,
    limitsReason: eraReason,
    farReason: screen => screen.lotEra
      ? 'the ratio falls within the pre-1953 +0.02 allowance band, which depends on conditions (including front setback) HPP cannot screen'
      : 'the lot creation date is not established, and a pre-1953 lot may qualify for a conditional +0.02 allowance HPP cannot screen',
    districtConfirmations({screen, addInfo, addConfirmation}) {
      if (screen.applies && screen.districtStatus === 'unknown') {
        addConfirmation({issue: 'Zoning district', reason: 'The property record did not return a zoning district, so HPP cannot apply any dimensional limits.', informationNeeded: 'The zoning district for this parcel', question: 'Which zoning district applies to this property?', contact: 'Newton Planning & Development (Current Planning)', sourceId: 'newton-planning', priority: 1});
        addInfo('Zoning district for the property');
      }
      if (screen.applies && screen.districtStatus === 'unsupported') {
        addConfirmation({issue: 'Dimensional limits for this district', reason: `HPP’s verified dimensional screen covers single-family dwellings in SR1, SR2 and SR3 only; it has no verified limits for ${screen.district}.`, informationNeeded: `The applicable setback, lot coverage, height and FAR limits in ${screen.district}`, question: `What setback, lot coverage, height and FAR limits apply to this project in the ${screen.district} district?`, contact: 'Newton Planning & Development (Current Planning)', sourceId: 'newton-planning', priority: 1});
      }
    },
    dimensionConfirmations({screen, dimensions, addInfo, addConfirmation, STATUS}) {
      const eraMatters = dimensions.some(d => d.status === STATUS.NEEDS_CONFIRMATION && /lot creation date/.test(d.explanation));
      if (eraMatters) {
        addInfo('Confirmation of the lot creation date (before or on/after 12/7/1953) — not the building’s year built');
        addConfirmation({issue: 'Lot creation date', reason: 'Newton applies different dimensional limits to lots created before 12/7/1953, and the answer changes this project’s result. A building’s year built does not establish when the lot was created.', informationNeeded: 'Deed/plan history showing when the lot was created', question: 'Was this lot created before December 7, 1953, so that the pre-1953 dimensional limits apply?', contact: 'Newton Planning & Development (Current Planning) or Inspectional Services', sourceId: 'newton-planning', priority: 2});
      }
      const cov = dimensions.find(d => d.metric === 'lot_coverage');
      if (cov?.status === STATUS.NEEDS_CONFIRMATION && /garage exemption/.test(cov.explanation)) {
        addConfirmation({issue: 'Garage lot-coverage exemption', reason: 'Lot coverage limits do not apply to a qualifying private garage accessory to a house that existed on 12/27/1922; HPP cannot confirm that date from the year built alone.', informationNeeded: 'Evidence of when the house was built', question: 'Does the Sec. 1.5.2.D.2 lot-coverage exemption for a private garage apply to this property?', contact: 'Newton Inspectional Services (zoning review)', sourceId: 'newton-isd', priority: 3});
      }
      const far = dimensions.find(d => d.metric === 'far');
      if (far?.status === STATUS.NEEDS_CONFIRMATION && far.proposedValue != null && /\+0\.02/.test(far.explanation)) {
        addConfirmation({issue: 'Pre-1953 FAR allowance', reason: 'The proposed FAR is inside the conditional +0.02 allowance for pre-1953 lots, which depends on conditions HPP cannot screen.', informationNeeded: 'Lot creation date and whether the new work meets post-1953 setbacks, including front setback', question: 'Does this project qualify for the Sec. 3.1.9.A.1 +0.02 FAR allowance for lots created before December 7, 1953?', contact: 'Newton Planning & Development (Current Planning)', sourceId: 'newton-planning', priority: 4});
      }
      if (screen.applies && screen.supportedDistrict) {
        addConfirmation({issue: 'Front setback', reason: 'HPP does not currently have enough information to calculate Newton’s front-setback averaging requirement, so no front-setback result is shown.', informationNeeded: 'Proposed front setback and the front setbacks of the neighboring lots used for averaging', question: 'What front setback applies to this proposed project under Newton’s front-setback averaging rule?', contact: 'Newton Inspectional Services (zoning review)', sourceId: 'newton-isd', priority: 5, notEvaluated: true});
      }
    },
    historicConfirmation: {issue: 'Historic review applicability', reason: 'HPP could not establish the building-age or historic-status condition that decides whether historic review applies.', informationNeeded: 'Confirmed construction date or historic status of the building', question: 'Does Newton historic review apply to this exterior work, given the building’s construction date and historic status?', contact: 'Newton Historic Preservation', sourceId: 'newton-historic', priority: 6},
    stormwaterInfo: 'Site-work measurements (land disturbance and new impervious area)',
    stormwaterConfirmation: {issue: 'Stormwater review', reason: 'The site-work measurements needed to apply Newton’s stormwater thresholds were not provided, and missing measurements are never treated as meeting or missing a threshold.', informationNeeded: 'Area of land disturbance and new impervious surface', question: 'Does the proposed site work require a Newton stormwater management permit?', contact: 'Newton Engineering (stormwater)', sourceId: 'newton-stormwater', priority: 7}
  }
};
