import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { FIXTURE_IDS, installFixtures } from './fixtures.mjs';
const out=process.argv[2], dist=join(out,'dist');
const cap=JSON.parse(readFileSync('src/web/src/test/sandboxMacosPayloads.json','utf8')).runningAndQueued;
const asOf=Date.parse(cap.usage.asOf);
const [mRun,...mEnd]=cap.all.items, tpl=mEnd[0];
const at=(m)=>new Date(asOf-m*60000).toISOString();
let n=0; const mk=(base,o)=>({...base,...o,id:'S'+(++n)+base.id.slice(2),publicId:'S'+(n)+base.id.slice(2)});
const lin={kind:'LINUX',profile:null,imageRef:'10.66.0.3:30500/orbit-sandbox@sha256:68ec',cpuMillis:2000,memoryMiB:8192,diskGiB:16,diskUsedBytes:'5046586572'};
const linStop={...lin,state:'STOPPED',stopReason:'AGENT',purgeAt:new Date(asOf+30*864e5).toISOString(),purgedAt:null};
const active=[mRun, mk(mRun,{...lin,purpose:'Run the apiserver pg specs',createdAt:at(22),runStartedAt:at(21),coreHours:.7})];
const rows=[...active,
 mk(tpl,{...linStop,purpose:'Compile and test the merged Android client',createdAt:at(40),runStartedAt:at(40),stoppedAt:at(20),coreHours:1.52}),
 mk(mEnd[0],{createdAt:at(65)}),
 mk(tpl,{kind:'WINDOWS',profile:'win11-dev',imageRef:'10.66.0.3:30500/orbit/win11-dev@sha256:0604',cpuMillis:4000,memoryMiB:8192,purpose:'Install the runner with install.ps1',createdAt:at(120),coreHours:.8}),
 mk(mEnd[1],{createdAt:at(150)}),
 mk(tpl,{...linStop,purpose:'Check the migration on Postgres 17',createdAt:at(200),runStartedAt:at(200),stoppedAt:at(190),coreHours:.07}),
 mk(mEnd[2],{createdAt:at(260)})];
const month=(vals)=>{const days=vals.map((v,i)=>({day:`2026-12-${String(i+1).padStart(2,'0')}`,coreHours:v,sandboxes:v?2:0})).filter(d=>d.coreHours); return [{...cap.usage.months[0],coreHours:Math.round(days.reduce((a,d)=>a+d.coreHours,0)*100)/100,days}]};
const L=[0,3,5,2,8,6,1,0,4,9,7,3,6,2,0,5,8,4,6,9,3,2,1.5],M=[...Array(18).fill(0),1,2,0,4,7],W=[0,0,1,3,0,2,0,0,0,1,4,0,0,2,0,0,1,3,0,0,0,1,.8];
const usage={...cap.usage,kinds:['LINUX','WINDOWS','ANDROID','MACOS'],months:month(L.map((v,i)=>v+M[i]+W[i])),byKind:{LINUX:month(L),MACOS:month(M),WINDOWS:month(W),ANDROID:month([])},countByKind:{LINUX:3,MACOS:4,WINDOWS:1,ANDROID:0}};
usage.months[0].sandboxes=[{sandboxId:mRun.id,coreHours:3.01},{sandboxId:active[1].id,coreHours:.7}];
const T={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
const srv=createServer((q,r)=>{let f=join(dist,decodeURIComponent(new URL(q.url,'http://x').pathname)); if(!existsSync(f)||statSync(f).isDirectory())f=join(dist,'index.html'); r.writeHead(200,{'content-type':T[extname(f)]??'application/octet-stream'}); r.end(readFileSync(f));});
await new Promise(r=>srv.listen(0,'127.0.0.1',r)); const b=await chromium.launch();
async function shot(name,theme,pick,w=1420){
 const p=await b.newPage({viewport:{width:w,height:1900},deviceScaleFactor:1.5,baseURL:`http://127.0.0.1:${srv.address().port}`,locale:'en-US',timezoneId:'UTC'});
 await p.addInitScript(t=>{window.Date=new Proxy(Date,{construct:(D,a)=>Reflect.construct(D,a.length?a:[t]),apply:D=>new D(t).toString(),get:(D,k)=>k==='now'?()=>t:Reflect.get(D,k)})},asOf+30000);
 await installFixtures(p,{theme});
 await p.route('**/api/{users/me,providers/mine,terminals/requests}',r=>new URL(r.request().url()).pathname!=='/api/users/me'?r.fulfill({json:[]}):r.fulfill({json:{id:FIXTURE_IDS.user,name:'Reviewer',email:'reviewer@example.test',createdAt:at(9e4),avatarUpdatedAt:null,role:'MEMBER',preferences:{theme,defaultPermissionMode:'default'},sandboxesAvailable:true,previewsAvailable:true}}));
 await p.route('**/api/sandboxes**',r=>{const u=new URL(r.request().url()); if(u.pathname.endsWith('/usage'))return r.fulfill({json:usage}); if(u.pathname.endsWith('/account/page'))return r.fulfill({json:u.searchParams.get('scope')==='active'?{items:active,nextCursor:null,total:rows.length}:{items:rows,nextCursor:null,total:rows.length}}); return r.fulfill({json:[]})});
 await p.goto('/settings/sandboxes'); await p.locator('.sandbox-bill-row').first().waitFor({timeout:20000});
 await p.locator('.sandbox-fold').click(); await p.locator('.sandbox-trouble-row').first().waitFor();
 if(pick)await p.locator(`[data-kind="${pick}"]`).click(); await p.mouse.move(2,2); await p.waitForTimeout(500);
 await p.locator('.sandboxes-page').screenshot({path:join(out,`${name}.png`)});
 console.log(name,await p.locator('.sandbox-type').evaluateAll(e=>new Set(e.map(x=>x.getBoundingClientRect().top)).size),'row(s) of tiles'); await p.close();
}
await Promise.all([shot('all','light'),shot('macos','light','MACOS'),shot('macos-dark','dark','MACOS'),shot('android-empty','light','ANDROID'),shot('narrow','light','MACOS',390)]);
await b.close(); srv.close();