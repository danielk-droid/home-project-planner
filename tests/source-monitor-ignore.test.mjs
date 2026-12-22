// Announcements on a City page (grant rounds, hearing notices) are skipped, so only real changes wait for review.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
const root=path.resolve(new URL('..',import.meta.url).pathname);
const script=path.join(root,'scripts','monitor-sources.mjs');
function run(env){return new Promise((resolve,reject)=>{const p=spawn(process.execPath,[script,'--write-state'],{cwd:root,env:{...process.env,...env}});let err='';p.stderr.on('data',d=>err+=d);p.on('error',reject);p.on('close',code=>resolve({code,err}))})}
const tmp=fs.mkdtempSync(path.join(root,'.tmp-monitor-ignore-')),out=path.join(tmp,'out'),sources=path.join(tmp,'sources.json'),state=path.join(tmp,'state.json');
let notice='FY28 grants coming soon',rule='Demolition Review',scam=true;
const page=()=>`<main><p>What We Do</p><p>Intro text</p><p>${notice}</p><p>Click on the image to go to the page</p><p>Planning Applications</p><p>${rule}</p>${scam?'<p>SCAM ALERT NOTICE!</p><p>Do not pay emailed invoices.</p>':''}<p>Connect with Us</p></main>`;
const server=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end(page())});
const env={MONITOR_SOURCES_PATH:sources,MONITOR_STATE_PATH:state,MONITOR_OUT:out};
const results=()=>JSON.parse(fs.readFileSync(path.join(out,'monitor-results.json'),'utf8'));
const planning=()=>results().results.find(x=>x.sourceId==='newton-planning');
try{
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 const url=`http://127.0.0.1:${server.address().port}/planning`;
 const base={id:'newton-planning',title:'Planning',publisher:'Official test',url,authority:'official_guidance',sourceType:'official_guidance'};
 const ignoreSections=[{from:'^What We Do$',to:'^Click on the image to go to the page$'},{from:'^SCAM ALERT',to:'^Connect with Us$'}];
 // Before skip rules exist: a notice change is flagged (old behavior).
 fs.writeFileSync(sources,JSON.stringify([base]));fs.writeFileSync(state,JSON.stringify({version:2,sources:{}}));
 assert.equal((await run(env)).code,0);
 // Adding skip rules records a fresh baseline instead of a false change.
 fs.writeFileSync(sources,JSON.stringify([{...base,ignoreSections}]));
 let r=await run(env);assert.equal(r.code,0,r.err);
 assert.equal(planning().changeStatus,'baseline_created');assert.equal(results().pendingReviews,0);
 const snap=fs.readFileSync(path.join(tmp,'snapshots','newton-planning.txt'),'utf8');
 assert.ok(!snap.includes('FY28')&&!snap.includes('SCAM'));assert.ok(snap.includes('Demolition Review')&&snap.includes('Click on the image'));
 // A new announcement or a removed scam alert is not a change.
 notice='Public hearing on demo delay, January 11';scam=false;
 r=await run(env);assert.equal(r.code,0,r.err);
 assert.equal(planning().changeStatus,'unchanged');assert.equal(results().pendingReviews,0);
 // A change outside the skipped sections still waits for review.
 rule='Demolition Review (new 18-month delay)';
 r=await run(env);assert.equal(r.code,0,r.err);
 assert.equal(planning().changeStatus,'changed_known_impact');
 const pending=JSON.parse(fs.readFileSync(path.join(tmp,'pending-reviews.json'),'utf8'));
 assert.equal(pending.items.length,1);assert.deepEqual(pending.items[0].addedLines,['Demolition Review (new 18-month delay)']);
 // If the end marker disappears, nothing is skipped, so the redesign shows up instead of hiding content.
 fs.writeFileSync(sources,JSON.stringify([{...base,ignoreSections:[{from:'^What We Do$',to:'^No such line$'},ignoreSections[1]]}]));
 r=await run(env);assert.equal(r.code,0,r.err);assert.equal(planning().changeStatus,'baseline_created');
 assert.ok(fs.readFileSync(path.join(tmp,'snapshots','newton-planning.txt'),'utf8').includes('Public hearing'));
}finally{if(server.listening)server.close();fs.rmSync(tmp,{recursive:true,force:true})}
console.log('source monitor skip-announcements tests: PASS');
