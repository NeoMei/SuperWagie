import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { Radio } from './radio';

const mobileCssPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../styles/mobile.css');

describe('Radio', () => {
  test('names itself as a choice radio and is exempted from the mobile touch-target floor', () => {
    const markup = renderToStaticMarkup(<Radio checked={false} onChange={() => {}} />);
    expect(markup.includes('oc-choice-radio')).toBe(true);
    expect(markup.includes('role="radio"')).toBe(true);

    const css = readFileSync(mobileCssPath, 'utf8');
    const selector = css.match(/(?:^|\n)(\s*[^\n{}]*button:not\(\[role="radio"\]\)[^\n{}]*),\s*\n/)?.[1];
    if (selector === undefined) throw new Error('button touch-target rule not found');
    expect(selector).toContain(':not(.oc-choice-radio)');
  });
});
