import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.cwd();
// MONITOR_TOWN picks a town pack folder such as data/brookline; empty means Newton's files in data/.
const TOWN = process.env.MONITOR_TOWN || '';
const DATA = path.join(ROOT, 'data', TOWN);
const SOURCES_PATH = process.env.MONITOR_SOURCES_PATH || path.join(DATA, 'sources.json');
const STATE_PATH = process.env.MONITOR_STATE_PATH || path.join(ROOT, 'data', 'source-monitor', TOWN, 'state.json');
const OUT_DIR = process.env.MONITOR_OUT || path.join(ROOT, 'source-monitor-output', TOWN);
const args = new Set(process.argv.slice(2));
const writeState = args.has('--write-state');
const historyLimit = Number(process.env.MONITOR_HISTORY_LIMIT || 20);
const MONITOR_DIR = path.dirname(STATE_PATH);
const SNAPSHOT_DIR = process.env.MONITOR_SNAPSHOT_DIR || path.join(MONITOR_DIR, 'snapshots');
const PENDING_PATH = process.env.MONITOR_PENDING_PATH || path.join(MONITOR_DIR, 'pending-reviews.json');
// Bump when the way pages are turned into comparable text changes. A source whose
// stored hash was made by another version gets a fresh baseline instead of a false "changed".
const NORMALIZER_VERSION = 2;
const MAX_DIFF_LINES = 40;
const timeoutMs = Number(process.env.MONITOR_TIMEOUT_MS || 30000);

function sha256(input) { return crypto.createHash('sha256').update(input).digest('hex'); }
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  return value;
}
function decodeEntities(text) {
  return text.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'").replace(/&ldquo;|&rdquo;/gi, '"').replace(/&ndash;|&mdash;/gi, '-');
}
function tidyLines(text) {
  return text.replace(/\b(?:last updated|updated)\s*:?\s*\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/gi, ' ')
    .split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n');
}
// Plain text, used for non-HTML text sources and kept for compatibility.
function normalizeText(text) {
  return tidyLines(decodeEntities(text.replace(/\r\n?/g, '\n').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ')));
}
// HTML pages: compare only the page's own content. Site-wide menus, headers, footers,
// sidebars and alerts change on every page at once and are not rule changes.
function normalizeHtml(html) {
  let text = String(html).replace(/\r\n?/g, '\n')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ').replace(/<template[\s\S]*?<\/template>/gi, ' ');
  const main = text.match(/<main\b[^>]*>([\s\S]*)<\/main>/i);
  if (main) text = main[1];
  else {
    const body = text.match(/<body\b[^>]*>([\s\S]*)<\/body>/i);
    if (body) text = body[1];
  }
  for (const tag of ['nav', 'header', 'footer', 'aside', 'form', 'button', 'select', 'iframe'])
    text = text.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, 'gi'), ' ');
  text = text.replace(/<(?:br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|td|th|section|article|table|ul|ol|dt|dd|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return tidyLines(decodeEntities(text));
}
// PDFs: compare the exact file bytes, and keep a short readable description for review.
function describePdf(buffer) {
  const head = buffer.toString('latin1');
  const pick = key => { const m = head.match(new RegExp(`/${key}\\s*\\(([^)]{0,200})\\)`)); return m ? m[1].replace(/\\([()\\])/g, '$1').trim() : null; };
  const pages = (head.match(/\/Type\s*\/Page\b/g) || []).length;
  const lines = [`PDF file, ${buffer.length} bytes`];
  if (pages) lines.push(`Pages found: ${pages}`);
  for (const [key, label] of [['Title', 'Title'], ['ModDate', 'Modified'], ['CreationDate', 'Created']]) {
    const value = pick(key);
    if (value) lines.push(`${label}: ${value}`);
  }
  lines.push(`File fingerprint: ${sha256(buffer)}`);
  return lines.join('\n');
}
function normalizeJson(body) { try { return JSON.stringify(stable(JSON.parse(body))); } catch { return null; } }
function normalize(body, contentType, source) {
  const lower=(contentType||'').toLowerCase();
  if (Buffer.isBuffer(body)) {
    const isPdf = lower.includes('pdf') || body.subarray(0, 5).toString('latin1') === '%PDF-';
    if (isPdf) return {text:body,snapshot:describePdf(body),kind:'pdf',extractionStatus:'ok'};
    return {text:body,kind:'binary',extractionStatus:'unsupported_binary'};
  }
  const raw=String(body),trimmed=raw.trim();
  if (lower.includes('json')||lower.includes('+json')||(source.sourceType==='official_gis'&&/^[{[]/.test(trimmed))) {
    const json=normalizeJson(raw);
    if (json!==null) return {text:json,snapshot:JSON.stringify(stable(JSON.parse(raw)),null,1),kind:'json',extractionStatus:'ok'};
    if (source.sourceType==='official_gis') return {text:normalizeText(raw),kind:'text',extractionStatus:'json_parse_failed'};
  }
  if (lower.includes('html')||(!lower&&/<html|<body|<main/i.test(raw))) return {text:normalizeHtml(raw),kind:'html',extractionStatus:'ok'};
  if (lower.includes('text')||lower.includes('xml')||!lower) return {text:normalizeText(raw),kind:'text',extractionStatus:'ok'};
  return {text:raw,kind:'text',extractionStatus:'opaque'};
}
async function fetchSource(source) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    let url = source.url;
    if (source.sourceType === 'official_gis' && /MapServer\/\d+(?:\?|$)/i.test(url) && !/[?&]f=/i.test(url)) url += (url.includes('?') ? '&' : '?') + 'f=pjson';
    const response = await fetch(url, {signal: controller.signal, redirect: 'follow',
      headers: { 'user-agent': 'HPP-source-monitor/1.0', 'accept': 'text/html,application/json,text/plain,application/pdf,*/*' }});
    const buffer = Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get('content-type') || '';
    const normalized = normalize(contentType.includes('text') || contentType.includes('json') || contentType.includes('xml') ? buffer.toString('utf8') : buffer, contentType, source);
    if (normalized.kind === 'html' || normalized.kind === 'text') normalized.text = applyIgnoreSections(normalized.text, source.ignoreSections);
    const normalizedText = Buffer.isBuffer(normalized.text) ? normalized.text : String(normalized.text);
    return {ok:response.ok,status:response.status,finalUrl:response.url,contentType,bytes:buffer.length,
      normalizedBytes:Buffer.byteLength(normalizedText),hash:sha256(normalizedText),elapsedMs:Date.now()-started,body:buffer,
      extractionStatus:normalized.extractionStatus,kind:normalized.kind,
      snapshot:normalized.snapshot ?? (Buffer.isBuffer(normalized.text) ? null : String(normalized.text))};
  } catch (error) {
    return {ok:false,status:null,finalUrl:source.url,contentType:'',bytes:0,normalizedBytes:0,hash:null,
      extractionStatus:'fetch_failed',elapsedMs:Date.now()-started, error:error?.name === 'AbortError' ? 'timeout' : String(error?.message || error)};
  } finally { clearTimeout(timer); }
}
// Some City pages carry rotating notices (grant rounds, hearing dates, scam alerts) that are not rules.
// A source can list ignoreSections in data/sources.json: each removes the lines from the first line matching
// `from` up to, but not including, the next line matching `to` (or to the end when `to` is left out).
// If a marker is missing the section is left in, so a page redesign shows up as a change instead of hiding one.
function applyIgnoreSections(text, sections) {
  if (!Array.isArray(sections) || !sections.length || typeof text !== 'string') return text;
  let lines = text.split('\n');
  for (const section of sections) {
    if (!section || !section.from) continue;
    const from = new RegExp(section.from, 'i');
    const start = lines.findIndex(line => from.test(line));
    if (start < 0) continue;
    let end = lines.length;
    if (section.to) {
      const to = new RegExp(section.to, 'i');
      const rel = lines.slice(start + 1).findIndex(line => to.test(line));
      if (rel < 0) continue;
      end = start + 1 + rel;
    }
    lines = [...lines.slice(0, start), ...lines.slice(end)];
  }
  return lines.join('\n');
}
function ignoreKey(source) {
  return Array.isArray(source.ignoreSections) && source.ignoreSections.length
    ? sha256(JSON.stringify(source.ignoreSections.map(x => [x.from, x.to || null]))).slice(0, 16) : null;
}
function loadJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }

const sources=loadJson(SOURCES_PATH,[]);
const oldState=loadJson(STATE_PATH,{version:2,sources:{}});
const rules=loadJson(path.join(DATA,'rules.json'),[]);
const questions=loadJson(path.join(DATA,'questions.json'),[]);
if(!Array.isArray(sources)||!sources.length)throw new Error('No sources found in '+SOURCES_PATH);
fs.mkdirSync(OUT_DIR,{recursive:true});

// Some official sites refuse automated visitors. A source with manualEveryDays is still tried every run; when the
// site refuses, a person must have read it (lastVerified) within that many days, or it is reported as due.
// A missing page (404, 410) is never treated as a refusal.
function manualCheck(source,result){
  if(!source.manualEveryDays||result.ok||[404,410].includes(result.status))return null;
  const age=Math.floor((Date.now()-Date.parse(source.lastVerified))/864e5);
  const due=!(age<source.manualEveryDays);
  return {due,rationale:`The site did not answer the automatic check (${result.error||'HTTP '+result.status}). Last read by hand ${source.lastVerified||'never'}; due every ${source.manualEveryDays} days.`};
}

function buildMappings(sources,rules,questions){
  const map=new Map(sources.map(s=>[s.id,{sourceId:s.id,ruleIds:[],questionIds:[],projectTypes:[]}]));
  const fields=new Map();
  for(const flow of questions)for(const q of flow.questions||[]){if(!fields.has(q.id))fields.set(q.id,[]);fields.get(q.id).push(`${flow.id}.${q.id}`);}
  for(const rule of rules)for(const sid of rule.sourceIds||[]){
    const m=map.get(sid);if(!m)continue;m.ruleIds.push(rule.id);
    const names=[...String(rule.when||'').matchAll(/(?:project|property)\.([A-Za-z0-9_]+)/g)].map(x=>x[1]);
    for(const name of names)m.questionIds.push(...(fields.get(name)||[]));
    const p=String(rule.id).split('.')[0];
    m.projectTypes.push(['basement','bathroom','deck','addition'].includes(p)?p:p==='project'?'cross-project':p==='property'?'property-context':p==='workflow'?'workflow':'other');
  }
  return [...map.values()].map(m=>({...m,ruleIds:[...new Set(m.ruleIds)],questionIds:[...new Set(m.questionIds)],projectTypes:[...new Set(m.projectTypes)]}));
}

function snapshotPath(id){return path.join(SNAPSHOT_DIR,id.replace(/[^A-Za-z0-9._-]/g,'_')+'.txt');}
function readSnapshot(id){try{return fs.readFileSync(snapshotPath(id),'utf8');}catch{return null;}}
function lineDiff(before,after){
  if(before==null||after==null)return {removedLines:[],addedLines:[],diffAvailable:false};
  const a=before.split('\n').filter(Boolean),b=after.split('\n').filter(Boolean),inA=new Set(a),inB=new Set(b);
  const removedLines=a.filter(x=>!inB.has(x)),addedLines=b.filter(x=>!inA.has(x));
  return {removedLines:removedLines.slice(0,MAX_DIFF_LINES),addedLines:addedLines.slice(0,MAX_DIFF_LINES),
    removedCount:removedLines.length,addedCount:addedLines.length,diffAvailable:true};
}
function mergeLines(oldLines,newLines){return [...new Set([...(oldLines||[]),...(newLines||[])])].slice(0,MAX_DIFF_LINES);}
const pending=loadJson(PENDING_PATH,{version:1,items:[]});
if(!Array.isArray(pending.items))pending.items=[];
const pendingBySource=new Map(pending.items.map(x=>[x.sourceId,x]));

const mappings=buildMappings(sources,rules,questions);
const mappingBySource=new Map(mappings.map(x=>[x.sourceId,x]));
const results=[],nextSources={},proposals=[];
for(const source of sources){
  if(!source.id||!source.url)throw new Error('Source registry contains an entry without id or url');
  const previous=oldState.sources?.[source.id]||null;
  const result=await fetchSource(source);
  const mapping=mappingBySource.get(source.id)||{ruleIds:[],questionIds:[],projectTypes:[]};
  const manual=manualCheck(source,result);
  let status,risk,confidence,reviewRequired,rationale;
  if(manual){status=manual.due?'manual_check_due':'manual_check_current';risk=manual.due?'medium':'none';confidence='high';reviewRequired=manual.due;rationale=manual.rationale;}
  else if(!result.ok){status='source_unavailable';risk='high';confidence='high';reviewRequired=true;rationale=result.error||`HTTP ${result.status}`;}
  else if(result.extractionStatus!=='ok'){status='extraction_failure';risk='high';confidence='low';reviewRequired=true;rationale=`Source extraction failed: ${result.extractionStatus}`;}
  else if(!previous?.hash){status='baseline_created';risk='low';confidence='high';reviewRequired=false;rationale='No prior normalized version exists.';}
  else if((previous.normalizerVersion||1)!==NORMALIZER_VERSION){status='baseline_created';risk='low';confidence='high';reviewRequired=false;
    rationale=`Comparison method updated (version ${previous.normalizerVersion||1} to ${NORMALIZER_VERSION}); new baseline recorded instead of reporting a change.`;}
  else if((previous.ignoreKey||null)!==ignoreKey(source)){status='baseline_created';risk='low';confidence='high';reviewRequired=false;
    rationale='Skipped sections for this source changed; new baseline recorded instead of reporting a change.';}
  else if(result.hash===previous.hash){status='unchanged';risk='none';confidence='high';reviewRequired=false;rationale='Normalized source content is unchanged.';}
  else if(!mapping.ruleIds.length){status='changed_irrelevant';risk='low';confidence='high';reviewRequired=false;rationale='Source changed but no HPP rule currently cites it.';}
  else{
    const highRisk=source.authority==='primary'||source.sourceType==='primary'||source.sourceType==='official_gis';
    status=highRisk?'changed_high_impact':'changed_known_impact';risk=highRisk?'high':'medium';confidence='medium';reviewRequired=true;
    rationale=`Normalized content changed and ${mapping.ruleIds.length} HPP rule(s) cite this source. Regulatory interpretation remains review-only.`;
  }
  const checkedAt=new Date().toISOString();
  const record={sourceId:source.id,title:source.title,publisher:source.publisher,url:source.url,authority:source.authority,sourceType:source.sourceType,
    checkedAt,health:result.ok?'healthy':manual?'manual':'unreachable',httpStatus:result.status,finalUrl:result.finalUrl,contentType:result.contentType,bytes:result.bytes,
    normalizedBytes:result.normalizedBytes,hash:result.hash,previousHash:previous?.hash||null,firstSeen:status==='baseline_created',
    changed:/^changed_/.test(status),changeStatus:status,risk,confidence,reviewRequired,impactedRuleIds:mapping.ruleIds,
    potentiallyAffectedQuestionIds:mapping.questionIds,potentiallyAffectedProjectTypes:mapping.projectTypes,rationale,
    extractionStatus:result.extractionStatus||'unknown',elapsedMs:result.elapsedMs,error:result.error||null,automaticContentUpdate:false};
  const isContentChange=/^changed_(known|high)_impact$/.test(status);
  let diff=null;
  if(isContentChange){
    diff=lineDiff(readSnapshot(source.id),result.snapshot);
    record.diff=diff;
    const existing=pendingBySource.get(source.id);
    const item={id:`${source.id}:${checkedAt}`,sourceId:source.id,title:source.title||source.id,url:source.url,
      firstDetectedAt:existing?.firstDetectedAt||checkedAt,lastDetectedAt:checkedAt,detections:(existing?.detections||0)+1,
      classification:status,risk,impactedRuleIds:mapping.ruleIds,reviewedHash:existing?.reviewedHash??previous?.hash??null,newHash:result.hash,
      diffAvailable:diff.diffAvailable||!!existing?.diffAvailable,
      removedLines:mergeLines(existing?.removedLines,diff.removedLines),addedLines:mergeLines(existing?.addedLines,diff.addedLines),
      decision:'pending'};
    if(existing)Object.assign(existing,item,{id:existing.id});else{pending.items.push(item);pendingBySource.set(source.id,item);}
  }
  results.push(record);
  const version={checkedAt,hash:result.hash,status,contentType:result.contentType,bytes:result.bytes,normalizedBytes:result.normalizedBytes,finalUrl:result.finalUrl};
  const history=[...(previous?.history||[]),version].slice(-historyLimit);
  const stateOk=writeState&&result.ok&&result.hash&&result.extractionStatus==='ok';
  nextSources[source.id]=stateOk
    ? {hash:result.hash,normalizerVersion:NORMALIZER_VERSION,ignoreKey:ignoreKey(source),checkedAt,contentType:result.contentType,bytes:result.bytes,normalizedBytes:result.normalizedBytes,finalUrl:result.finalUrl,history}
    : {...(previous||{}),history};
  if(stateOk&&result.snapshot!=null){fs.mkdirSync(SNAPSHOT_DIR,{recursive:true});fs.writeFileSync(snapshotPath(source.id),result.snapshot.endsWith('\n')?result.snapshot:result.snapshot+'\n');}
  if(reviewRequired)proposals.push({proposalId:`${source.id}:${checkedAt}`,sourceId:source.id,sourceUrl:source.url,classification:status,risk,confidence,
    reviewRequired:true,impactedRuleIds:mapping.ruleIds,potentiallyAffectedQuestionIds:mapping.questionIds,potentiallyAffectedProjectTypes:mapping.projectTypes,
    proposedAction:status==='manual_check_due'?'Read the page by hand, compare the rules that cite it, then update lastVerified.':
      status==='source_unavailable'?'Restore source availability, then rerun monitoring before considering any content update.':
      status==='extraction_failure'?'Repair or extend extraction, then rerun monitoring before interpreting content.':
      'Human review: inspect the official source change, verify the cited HPP rules, update content only if the change is deterministic, then run the full test suite.',
    automaticContentUpdate:false});
  if(result.ok&&/^(baseline_created|changed_)/.test(status)){
    const ext=result.contentType.includes('json')?'json':result.contentType.includes('html')?'html':result.contentType.includes('pdf')?'pdf':'bin';
    fs.writeFileSync(path.join(OUT_DIR,source.id+'.'+ext),result.body);
  }
}
// A source that is gone from the registry can't be reviewed against anything; keep only live ones.
const liveIds=new Set(sources.map(x=>x.id));
pending.items=pending.items.filter(x=>liveIds.has(x.sourceId));
pending.generatedAt=new Date().toISOString();
fs.writeFileSync(path.join(OUT_DIR,'pending-reviews.json'),JSON.stringify(pending,null,2)+'\n');
if(writeState){fs.mkdirSync(path.dirname(PENDING_PATH),{recursive:true});fs.writeFileSync(PENDING_PATH,JSON.stringify(pending,null,2)+'\n');}
const summary={generatedAt:new Date().toISOString(),mode:writeState?'live-write-state':'live-review',sourceCount:results.length,
  healthy:results.filter(x=>x.health==='healthy').length,unreachable:results.filter(x=>x.health==='unreachable').length,
  manual:results.filter(x=>x.health==='manual').length,manualDue:results.filter(x=>x.changeStatus==='manual_check_due').length,changed:results.filter(x=>x.changed).length,
  firstSeen:results.filter(x=>x.firstSeen).length,unchanged:results.filter(x=>x.changeStatus==='unchanged').length,irrelevant:results.filter(x=>x.changeStatus==='changed_irrelevant').length,
  extractionFailures:results.filter(x=>x.changeStatus==='extraction_failure').length,highImpact:results.filter(x=>x.changeStatus==='changed_high_impact').length,
  reviewRequired:results.filter(x=>x.reviewRequired).length,pendingReviews:pending.items.length,automaticContentUpdates:0,substantiveRulesNotModifiedByMonitor:true,mappings,
  mappingPolicy:'Deterministic sourceId and condition-field mapping; inferred impact never authorizes automatic regulatory interpretation.',results};
fs.writeFileSync(path.join(OUT_DIR,'monitor-results.json'),JSON.stringify(summary,null,2)+'\n');
fs.writeFileSync(path.join(OUT_DIR,'proposals.json'),JSON.stringify({generatedAt:summary.generatedAt,proposals},null,2)+'\n');
fs.writeFileSync(path.join(OUT_DIR,'mappings.json'),JSON.stringify(mappings,null,2)+'\n');
if(writeState){fs.mkdirSync(path.dirname(STATE_PATH),{recursive:true});fs.writeFileSync(STATE_PATH,JSON.stringify({version:2,generatedAt:summary.generatedAt,sources:nextSources},null,2)+'\n');}
console.log(JSON.stringify({sourceCount:summary.sourceCount,healthy:summary.healthy,unreachable:summary.unreachable,manual:summary.manual,manualDue:summary.manualDue,changed:summary.changed,irrelevant:summary.irrelevant,
  extractionFailures:summary.extractionFailures,highImpact:summary.highImpact,reviewRequired:summary.reviewRequired,pendingReviews:summary.pendingReviews,automaticContentUpdates:0,stateWritten:writeState},null,2));
