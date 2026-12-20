import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const built = (file) => readFileSync(new URL(`../dist/${file}`, import.meta.url));
const version = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 10);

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
