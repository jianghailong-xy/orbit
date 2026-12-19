import {readFileSync,writeFileSync} from 'node:fs';
import {chromium} from '@playwright/test';
import {fileURLToPath} from 'node:url';
const base = new URL('../',import.meta.url);
const states = JSON.parse(readFileSync(new URL('states.json',import.meta.url)));
const groups = [
  ['Orbit failures', ['today','harness-armed','harness-empty','harness-work']],
  ['Provider and account failures',['limit','unavailable','auth-refused','auth-account']],
  ['Setup and task failures',['setup','request','task-check','policy-gate']],
  ['Fallback and disclosure',['none','details']]
];
const label = id => id==='today'?'Today · released failure':id==='details'?'HARNESS · Show details expanded':states.find(s=>s[0]===id)[1];
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Session failure cards</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#e9ebef;color:#20242b;font:14px system-ui,sans-serif}section{width:1380px;margin:24px auto;padding:28px;background:#f6f7f9;border:1px solid #d8dde5}h1{font-size:28px;margin:0 0 6px}p{margin:0 0 20px;color:#616873}h2{font-size:14px;margin:16px 0 8px;letter-spacing:.035em}figure{margin:0}.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}img{display:block;width:100%;border:1px solid #d4d8df;border-radius:8px}figcaption{font-size:12px;color:#616873;margin-bottom:5px}.note{margin-top:20px;font-size:12px}
</style>${groups.map(([title,ids],i)=>`<section id="part-${i+1}" class="b-part"><h1>${title}</h1><p>Session failure cards · proposed web presentation · §4.2 · ${i+1} of ${groups.length}</p>${ids.map(id=>`<h2>${label(id)}</h2><div class="pair">${['light','dark'].map(theme=>`<figure><figcaption>${theme==='light'?'Light':'Dark'}</figcaption><img src="shots/${id}-${theme}.png" alt="${label(id)} — ${theme}"></figure>`).join('')}</div>`).join('')}<p class="note">Each state shows the session-list row, conversation header and proposed card. Example values fill the plan's placeholders.</p></section>`).join('')}</html>`;
writeFileSync(new URL('01-board.html',base),html);
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1400,height:900},deviceScaleFactor:2});
await page.goto(new URL('01-board.html',base).href);
await page.evaluate(()=>document.fonts.ready);
for(const section of await page.locator('section').all()){
 const id=await section.getAttribute('id');
 await section.screenshot({path:fileURLToPath(new URL('board-'+id.replace('part-','')+'.png',base)),timeout:180000,animations:'disabled'});
}
await browser.close();
