import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import sharp from 'sharp';

const built = (file) => readFileSync(new URL(`../dist/${file}`, import.meta.url));
const version = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 10);

test('the downloadable logo has transparent facial cutouts and an opaque pupil', async () => {
  const { data, info } = await sharp(built('assets/brand-logo.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1013, 933]);
  const alpha = (x, y) => data[(y * info.width + x) * 4 + 3];
  assert.equal(alpha(540, 450), 0, 'eye');
  assert.equal(alpha(580, 401), 255, 'pupil');
  assert.equal(alpha(805, 615), 0, 'left nostril');
  assert.equal(alpha(911, 619), 0, 'right nostril');
  assert.equal(alpha(700, 698), 0, 'smile');
  assert.equal(alpha(715, 743), 0, 'tooth');
  assert.equal(alpha(450, 172), 0, 'left inner ear');
  assert.equal(alpha(715, 195), 0, 'right inner ear');
});

test('pages, downloads and CSS masks refresh when the logo changes', () => {
  const logo = `/assets/brand-logo.png?v=${version(built('assets/brand-logo.png'))}`;
  const css = built('styles.css');
  assert.ok(css.includes(`url('${logo}')`));
  for (const file of ['index.html', 'brand/index.html', 'en/brand/index.html', '404.html']) {
    const html = built(file).toString();
    assert.ok(html.includes(`/styles.css?v=${version(css)}`), file);
    assert.ok(html.includes(`rel="icon" href="${logo}"`), file);
    assert.ok(html.includes(`src="${logo}"`), file);
    if (file.includes('brand/')) assert.ok(html.includes(`href="${logo}" download`), file);
  }
});
