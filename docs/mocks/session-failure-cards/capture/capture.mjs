import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const base = new URL('../', import.meta.url);
const states = JSON.parse(readFileSync(new URL('states.json', import.meta.url)));
const browser = await chromium.launch({executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args:['--no-sandbox']});
const page = await browser.newPage({viewport:{width:1420,height:720},deviceScaleFactor:2});
page.on("pageerror", error => console.error(error));
page.on("console", message => {if (message.type()==="error") console.error(message.text());});
const origin = process.env.CAPTURE_ORIGIN || 'http://127.0.0.1:5173';
for (const theme of ['light','dark']) {
  for (const state of [...states.map(s=>s[0]),'details','today']) {
    if (process.env.CAPTURE_ONLY && !process.env.CAPTURE_ONLY.split(',').includes(state)) continue;
    const scene = state === 'details' ? 'harness-work' : state;
    await page.goto(origin+'/docs/mocks/session-failure-cards/capture/index.html?state='+scene+'&theme='+theme+(state==='details'?'&expanded':''),{timeout:180000,waitUntil:'domcontentloaded'});
    await page.locator('.scene').waitFor({timeout:180000});
    await page.evaluate(()=>document.fonts.ready);
    const root = page.locator('.scene');
    const text = await root.innerText();
    const fixture = states.find(s => s[0] === scene);
    if (fixture) {
      for (const expected of [fixture[2],fixture[3],fixture[4] === 'Auto-retry switch' ? 'Auto-retry' : fixture[4],fixture[5],'Show details']) assert.ok(text.includes(expected), state + ': ' + expected);
      const marks = await root.locator('.session-mark').all();
      assert.equal(marks.length,2);
      for (const mark of marks) {
        assert.equal(await mark.innerText(),fixture[6]);
        assert.ok((await mark.getAttribute('class')).includes('tone-'+fixture[7]));
      }
      if (state === 'details') for (const expected of [fixture[9],fixture[8],'Session id:','Copy']) assert.ok(text.includes(expected));
      if (fixture[4]==='Auto-retry switch') assert.equal(await root.getByRole('switch').getAttribute('aria-checked'),'false');
      assert.equal(await root.locator('summary').count(),1);
    } else {
      assert.equal(await root.locator('.session-mark').innerText(),'Failed');
      assert.ok((await root.locator('.session-mark').getAttribute('class')).includes('tone-red'));
    }
    const clip = await root.boundingBox({timeout:180000});
    await page.screenshot({path:fileURLToPath(new URL('shots/'+state+'-'+theme+'.png',base)),clip,timeout:180000,animations:'disabled'});
    console.log(theme,state,await page.locator('.scene').innerText());
  }
}
await browser.close();
