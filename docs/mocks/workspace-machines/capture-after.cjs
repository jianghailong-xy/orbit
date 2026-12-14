const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const scenes = {
  onboarding: ['From GitHub', 'From a machine', 'Orbit Cloud is getting ready'],
  connect: ['Connect GitHub'],
  github: ['Private', 'Pushed today', 'Branch (optional)', 'Run on', 'Add more anytime'],
  local: ['Connect a machine', 'Existing folder', 'Folder found on Lab Mac'],
  'local-new': ['New folder', 'Creates /Users/dev/repos/orbit-docs'],
  machines: ['1st priority', 'Auto', 'Manual only', 'Ready', 'Cloning 42%', 'Failed', 'Retry', '+ Add machine'],
  add: ['Clone automatically', 'Use existing folder', 'Build Box'],
  'add-existing': ['Use existing folder', 'Choose a folder under home or the repos root'],
  last: ['Cannot remove the last machine'],
  'local-settings': ['Local-folder workspaces run on one machine'],
  auto: ['Auto · Orbit Cloud', 'Auto (priority order)', 'Recommended: Orbit Cloud', 'Manual only', 'Wakes when the session starts'],
  override: ['Lab Mac', 'Machine override for this session'],
  empty: ['No machines attached', 'Add a machine', 'Previous conversations are still available'],
  'empty-settings': ['No machines attached', '+ Add machine'],
  sync: ['Lab Mac · synced 8f3a1c2', 'returned 9d0e4b1'],
};
const pngSize = file => {
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG', file);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};
const board = pathToFileURL(path.join(__dirname, 'index.html')).href;

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    for (const [device, width, height] of [['desktop',1280,900], ['mobile',393,852]]) {
      const page = await browser.newPage({ viewport: { width, height } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      for (const [scene, required] of Object.entries(scenes)) {
        await page.goto(board + '?frame=' + scene);
        const text = await page.locator('.surface').textContent();
        assert.doesNotMatch(text, /\p{Script=Han}/u, scene);
        for (const copy of required) assert.ok(text.includes(copy), scene + ' missing ' + copy);
        if (scene === 'last') assert.equal(await page.getByRole('button',{name:'Remove',exact:true}).isDisabled(), true);
        if (scene === 'empty') assert.equal(await page.getByRole('button',{name:'Send'}).isDisabled(), true);
        if (scene === 'add' || scene === 'add-existing') {
          assert.ok(await page.getByRole('radio',{name:scene==='add'?'Clone automatically':'Use existing folder'}).isChecked());
        }
        const geometry = await page.locator('.surface').evaluate(el => ({
          width: el.clientWidth, scrollWidth: el.scrollWidth,
          height: el.clientHeight, scrollHeight: el.scrollHeight,
        }));
        assert.ok(geometry.scrollWidth <= geometry.width && geometry.scrollHeight <= geometry.height,
          JSON.stringify({scene,device,geometry}));
        const out = path.join(__dirname,'after',scene+'-'+device+'.png');
        if (process.argv.includes('--render')) await page.screenshot({ path: out });
        assert.deepEqual(pngSize(out), [width,height], out);
        console.log(device, scene, '— fits the viewport; checked', required.join(' / '));
      }
      for (const scene of ['create','setup','onboarding','settings','composer']) {
        const file = path.join(__dirname,'before',scene+'-'+device+'.png');
        assert.deepEqual(pngSize(file), [width,height], file);
      }
      await page.goto(board);
      const figures = await page.locator('figure img').evaluateAll(images => images.map(img => img.getAttribute('src')));
      assert.equal(new Set(figures).size, 40);
      if (device === 'mobile') for (const src of figures) assert.ok(fs.existsSync(path.join(__dirname,src)), src);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
