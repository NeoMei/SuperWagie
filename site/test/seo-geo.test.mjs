import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

test('site build emits valid GEO discovery files and reciprocal hreflang sitemap', () => {
  const llms = fs.readFileSync(path.join(DIST, 'llms.txt'), 'utf8');
  const llmsFull = fs.readFileSync(path.join(DIST, 'llms-full.txt'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'agent-manifest.json'), 'utf8'));
  const sitemap = fs.readFileSync(path.join(DIST, 'sitemap.xml'), 'utf8');
  const robots = fs.readFileSync(path.join(DIST, 'robots.txt'), 'utf8');

  assert.ok(llms.startsWith('# 犇马 SuperWagie'));
  assert.ok(llms.includes('https://www.superwagie.com/llms-full.txt'));
  assert.ok(llmsFull.includes('## 1. 产品定义'));
  assert.equal(manifest.schema_version, '1.0');
  assert.equal(manifest.entity.id, 'superwagie');
  assert.equal(manifest.pages.zh.length, 18);
  assert.equal(manifest.pages.en.length, 18);
  assert.ok(sitemap.includes('xmlns:xhtml="http://www.w3.org/1999/xhtml"'));
  assert.ok(sitemap.includes('hreflang="en" href="https://www.superwagie.com/en/"'));
  assert.ok(robots.includes('User-agent: GPTBot'));
  assert.ok(!/openchamber|opencode/i.test(llms), 'llms.txt must not expose upstream brand names');
  assert.ok(!/openchamber|opencode/i.test(llmsFull), 'llms-full.txt must not expose upstream brand names');
  assert.ok(!/openchamber|opencode/i.test(JSON.stringify(manifest)), 'agent-manifest.json must not expose upstream brand names');
  assert.ok(robots.includes('Disallow: /downloads/'));
});

test('built bilingual HTML pages carry robots max-snippet, GEO link tags, and Speakable JSON-LD', () => {
  for (const rel of ['index.html', 'en/index.html', 'docs/index.html', 'en/faq/index.html']) {
    const html = fs.readFileSync(path.join(DIST, rel), 'utf8');
    assert.ok(html.includes('max-snippet:-1'), rel);
    assert.ok(html.includes('href="/llms.txt"'), rel);
    assert.ok(html.includes('href="/agent-manifest.json"'), rel);
    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(ldMatch, `JSON-LD missing in ${rel}`);
    const parsed = JSON.parse(ldMatch[1]);
    assert.ok(Array.isArray(parsed['@graph']), rel);
    assert.ok(parsed['@graph'].some((node) => node.speakable?.['@type'] === 'SpeakableSpecification'), rel);
  }
});
