import { describe, expect, test } from 'bun:test';

import { withXuangeneRunFocus } from './runLink';

describe('withXuangeneRunFocus', () => {
  test('adds focus=flow to an absolute run URL', () => {
    expect(withXuangeneRunFocus('https://kf.example/wf/1?tab=runs&run=2'))
      .toBe('https://kf.example/wf/1?tab=runs&run=2&focus=flow');
    expect(withXuangeneRunFocus('https://kf.example/wf/1')).toBe('https://kf.example/wf/1?focus=flow');
  });

  test('keeps existing query parameters, other focuses, and the hash', () => {
    expect(withXuangeneRunFocus('https://kf.example/wf/1?run=2&focus=graph#node-3'))
      .toBe('https://kf.example/wf/1?run=2&focus=flow#node-3');
  });

  test('is idempotent when focus=flow is already present', () => {
    const url = 'https://kf.example/wf/1?tab=runs&focus=flow';
    expect(withXuangeneRunFocus(url)).toBe(url);
    expect(withXuangeneRunFocus(withXuangeneRunFocus(url))).toBe(url);
  });

  test('returns invalid and non-absolute URLs unchanged', () => {
    for (const url of ['', 'not a url', '/wf/1?run=2', 'kf.example/wf/1']) {
      expect(withXuangeneRunFocus(url)).toBe(url);
    }
  });
});
