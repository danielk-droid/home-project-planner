import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
const root=path.resolve(import.meta.dirname,'..');
const script=path.join(root,'scripts','monitor-sources.mjs'),validator=path.join(root,'scripts','validate-monitor-output.mjs'),reviewer=path.join(root,'scripts','review-source-change.mjs');
assert.ok(fs.existsSync(script)&&fs.existsSync(validator));
assert.match(fs.readFileSync(script,'utf8'),/changed_high_impact/);
assert.match(fs.readFileSync(script,'utf8'),/changed_irrelevant/);
assert.match(fs.readFileSync(script,'utf8'),/extraction_failure/);
assert.match(fs.readFileSync(script,'utf8'),/history/);
function run(file,env,args=['--write-state']){return new Promise((resolve,reject)=>{const p=spawn(process.execPath,[file,...args],{cwd:root,env:{...process.env,...env}});let out='',err='';p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>err+=d);p.on('error',reject);p.on('close',code=>resolve({code,out,err}))})}
const tmp=fs.mkdtempSync(path.join(root,'.tmp-monitor-test-')),out=path.join(tmp,'out'),sources=path.join(tmp,'sources.json'),state=path.join(tmp,'state.json');
let mode='same';
const server=http.createServer((req,res)=>{if(req.url==='/unavailable'){res.writeHead(503);return res.end('down')}if(req.url==='/refused'){res.writeHead(403);return res.end('no')}if(req.url==='/gone'){res.writeHead(404);return res.end('gone')}if(req.url==='/malformed'){res.writeHead(200,{'content-type':'application/json'});return res.end('{bad')}if(req.url==='/pdf'){res.writeHead(200,{'content-type':'application/pdf'});return res.end('%PDF-fake')}res.writeHead(200,{'content-type':'text/html'});
 const nav=mode==='nav'?'<nav>Menu: New City alert</nav>':'<nav>Menu</nav>';
 res.end(mode==='changed'?nav+'<main><p>Changed permit guidance</p><p>Decks over 30 inches need a permit.</p></main><footer>Updated 09/23/2026</footer>':nav+'<main><p>Guidance</p><p>Decks over 30 inches need a permit.</p></main><footer>Updated 09/22/2026</footer>')});
try{
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 const port=server.address().port, source=(id,p)=>({id,title:id,publisher:'Official test',url:`http://127.0.0.1:${port}${p}`,authority:'official_guidance',sourceType:'official_guidance'});
 fs.writeFileSync(sources,JSON.stringify([source('unmapped','/unmapped'),source('newton-planning','/mapped'),source('unavailable','/unavailable'),source('malformed','/malformed'),source('pdf-source','/pdf')]));
 fs.writeFileSync(state,JSON.stringify({version:2,sources:{}}));
 let r=await run(script,{MONITOR_SOURCES_PATH:sources,MONITOR_STATE_PATH:state,MONITOR_OUT:out});assert.equal(r.code,0,r.err);
 let report=JSON.parse(fs.readFileSync(path.join(out,'monitor-results.json'),'utf8'));assert.equal(report.firstSeen,3);assert.equal(report.unreachable,1);assert.equal(report.extractionFailures,1);
 assert.equal(report.results.find(x=>x.sourceId==='pdf-source').extractionStatus,'ok');
 assert.match(fs.readFileSync(path.join(tmp,'snapshots','pdf-source.txt'),'utf8'),/PDF file/);
 assert.match(fs.readFileSync(path.join(tmp,'snapshots','newton-planning.txt'),'utf8'),/^Guidance\nDecks over 30 inches need a permit\.\n$/);
 r=await run(script,{MONITOR_SOURCES_PATH:sources,MONITOR_STATE_PATH:state,MONITOR_OUT:out});assert.equal(r.code,0,r.err);report=JSON.parse(fs.readFileSync(path.join(out,'monitor-results.json'),'utf8'));assert.equal(report.unchanged,3);assert.equal(report.changed,0);
 // A site-wide menu or banner change is not a content change.
 mode='nav';r=await run(script,{MONITOR_SOURCES_PATH:sources,MONITOR_STATE_PATH:state,MONITOR_OUT:out});assert.equal(r.code,0,r.err);
 report=JSON.parse(fs.readFileSync(path.join(out,'monitor-results.json'),'utf8'));assert.equal(report.changed,0);assert.equal(report.pendingReviews,0);
 mode='changed';r=await run(script,{MONITOR_SOURCES_PATH:sources,MONITOR_STATE_PATH:state,MONITOR_OUT:out});assert.equal(r.code,0,r.err);
 report=JSON.parse(fs.readFileSync(path.join(out,'monitor-results.json'),'utf8'));
 assert.equal(report.changed,2);
 assert.equal(report.results.find(x=>x.sourceId==='unmapped').changeStatus,'changed_irrelevant');
 const mapped=report.results.find(x=>x.sourceId==='newton-planning');assert.equal(mapped.changeStatus,'changed_known_impact');assert.ok(mapped.reviewRequired);assert.ok(mapped.impactedRuleIds.includes('property.zoning'));
 // The change waits for a decision, with exactly what was removed and added.
 let pending=JSON.parse(fs.readFileSync(path.join(tmp,'pending-reviews.json'),'utf8'));
 assert.equal(pending.items.length,1);assert.equal(pending.items[0].sourceId,'newton-planning');
 assert.deepEqual(pending.items[0].removedLines,['Guidance']);assert.deepEqual(pending.items[0].addedLines,['Changed permit guidance']);
 // An unrelated source with no cited rule never waits for a decision.
 assert.ok(!pending.items.some(x=>x.sourceId==='unmapped'));
 assert.ok(JSON.parse(fs.readFileSync(path.join(out,'proposals.json'),'utf8')).proposals.some(x=>x.sourceId==='newton-planning'));
 r=await run(validator,{MONITOR_OUT:out});assert.equal(r.code,0,r.err);
 const proposals=JSON.parse(fs.readFileSync(path.join(out,'proposals.json'),'utf8'));proposals.proposals[0].automaticContentUpdate=true;fs.writeFileSync(path.join(out,'proposals.json'),JSON.stringify(proposals));
 r=await run(validator,{MONITOR_OUT:out});assert.notEqual(r.code,0);

 // Recording a decision clears the item and keeps a log.
 r=await run(reviewer,{MONITOR_DIR:tmp},['--source','newton-planning','--decision','approved','--note','test']);assert.equal(r.code,0,r.err);
 pending=JSON.parse(fs.readFileSync(path.join(tmp,'pending-reviews.json'),'utf8'));assert.equal(pending.items.length,0);
 const log=JSON.parse(fs.readFileSync(path.join(tmp,'review-log.json'),'utf8'));assert.equal(log.decisions.length,1);assert.equal(log.decisions[0].decision,'approved');
 r=await run(reviewer,{MONITOR_DIR:tmp},['--source','newton-planning','--decision','maybe']);assert.notEqual(r.code,0);
 // A source compared by an older method gets a fresh baseline, not a false change.
 const st=JSON.parse(fs.readFileSync(state,'utf8'));st.sources['newton-planning'].normalizerVersion=1;st.sources['newton-planning'].hash='old';fs.writeFileSync(state,JSON.stringify(st));
 r=await run(script,{MONITOR_SOURCES_PATH:sources,MONITOR_STATE_PATH:state,MONITOR_OUT:out});assert.equal(r.code,0,r.err);
 report=JSON.parse(fs.readFileSync(path.join(out,'monitor-results.json'),'utf8'));
 assert.equal(report.results.find(x=>x.sourceId==='newton-planning').changeStatus,'baseline_created');assert.equal(report.pendingReviews,0);

 // A site that refuses automated visitors is reported as a hand check with a due date, never as fine or as broken.
 const day=n=>new Date(Date.now()-n*864e5).toISOString().slice(0,10),refused=(id,p,age)=>({...source(id,p),manualEveryDays:90,lastVerified:day(age)});
 fs.writeFileSync(sources,JSON.stringify([refused('fresh','/refused',5),refused('stale','/refused',91),{...refused('undated','/refused',0),lastVerified:undefined},refused('gone','/gone',5),refused('answers','/ok',200),source('plain','/refused')]));
 r=await run(script,{MONITOR_SOURCES_PATH:sources,MONITOR_STATE_PATH:state,MONITOR_OUT:out});assert.equal(r.code,0,r.err);
 report=JSON.parse(fs.readFileSync(path.join(out,'monitor-results.json'),'utf8'));
 assert.deepEqual(Object.fromEntries(report.results.map(x=>[x.sourceId,x.changeStatus])),{fresh:'manual_check_current',stale:'manual_check_due',undated:'manual_check_due',gone:'source_unavailable',answers:'baseline_created',plain:'source_unavailable'});
 assert.equal(report.unreachable,2);assert.equal(report.manualDue,2);
 r=await run(validator,{MONITOR_OUT:out});assert.equal(r.code,0,r.err);
 // Each town reads its own sources and rules, and keeps its own record.
 fs.writeFileSync(sources,JSON.stringify([source('brookline-tree','/mapped')]));
 r=await run(script,{MONITOR_TOWN:'brookline',MONITOR_SOURCES_PATH:sources,MONITOR_STATE_PATH:state,MONITOR_OUT:out});assert.equal(r.code,0,r.err);
 report=JSON.parse(fs.readFileSync(path.join(out,'monitor-results.json'),'utf8'));
 assert.ok(report.results[0].impactedRuleIds.includes('project.tree'));
}finally{if(server.listening)server.close();fs.rmSync(tmp,{recursive:true,force:true})}
console.log('source monitor automation tests: PASS');
