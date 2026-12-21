import { test, expect } from '@playwright/test';

// A cold open of a conversation: every picture's bytes are still on their way when its row is first drawn. A picture
// whose size the event states (a sent image's `attachments[]`, a reply's `imageSizes`) holds its row at the height it will
// have once the picture loads; one with no stored size keeps the fixed grey box and moves its row when it arrives, which
// is what shows the probe can see a move at all.

/** Each row's height, and each picture box's size, by the seq or the alt that names it. */
async function measure(page) {
  return page.evaluate(() => {
    const rows = {};
    for (const seq of ['1', '2', '3']) {
      const row = document.querySelector(`[data-seq="${seq}"]`);
      rows[seq] = row ? Math.round(row.getBoundingClientRect().height * 100) / 100 : null;
    }
    return rows;
  });
}

test('rows of pictures with stored sizes are as tall in the first frame as once the pictures load', async ({ page }, info) => {
  await page.goto('/ui-migration/transcript-image.html');
  await expect(page.locator('[data-reserved-size]')).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
  const first = await measure(page);
  const reserved = await page.locator('[data-reserved-size]').evaluateAll((boxes) =>
    boxes.map((box) => ({ size: box.getAttribute('data-reserved-size'), ...box.getBoundingClientRect().toJSON() })));

  await page.evaluate(() => window.releaseImages());
  await expect(page.locator('img.md-image, img.chat-image')).toHaveCount(5);
  await page.waitForFunction(() => [...document.querySelectorAll('img.md-image, img.chat-image')].every((img) => img.complete && img.naturalWidth > 0));
  const loaded = await measure(page);
  const drawn = await page.locator('img.md-image, img.chat-image').evaluateAll((imgs) =>
    imgs.map((img) => ({ alt: img.alt, natural: `${img.naturalWidth}x${img.naturalHeight}`, ...img.getBoundingClientRect().toJSON() })));

  await info.attach('measurements', {
    body: JSON.stringify({ project: info.project.name, first, loaded, reserved, drawn }, null, 2),
    contentType: 'application/json',
  });
  expect(Math.abs(loaded['1'] - first['1']), `the sent image row: ${first['1']} → ${loaded['1']}`).toBeLessThan(0.5);
  expect(Math.abs(loaded['2'] - first['2']), `the reply with three pictures: ${first['2']} → ${loaded['2']}`).toBeLessThan(0.5);
  expect(Math.abs(loaded['3'] - first['3']), 'the picture with no stored size moves its row, as before').toBeGreaterThan(10);
  // Each placeholder was the box its picture is drawn in.
  for (const box of reserved) {
    const picture = drawn.find((img) => img.natural === box.size);
    expect(picture, box.size).toBeTruthy();
    expect(Math.abs(box.width - picture.width), `${box.size} width`).toBeLessThan(0.5);
    expect(Math.abs(box.height - picture.height), `${box.size} height`).toBeLessThan(0.5);
  }
});
