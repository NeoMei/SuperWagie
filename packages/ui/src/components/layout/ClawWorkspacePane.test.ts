import { describe, expect, test } from 'bun:test';

import { isXiashuoAppUrl, isXiashuoSignedOutUrl } from './ClawWorkspacePane';

describe('ClawWorkspacePane auth URL detection', () => {
  test('recognizes the signed-in workbench url', () => {
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/app')).toBe(true);
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/app?c=conv-1')).toBe(true);
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/')).toBe(false);
    expect(isXiashuoAppUrl('https://unihub.quukk.com/app')).toBe(false);
  });

  test('treats the landing/logout redirect as signed out', () => {
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/')).toBe(true);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/login')).toBe(true);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/app')).toBe(false);
  });

  test('does not treat the transient login_ticket landing or OAuth hop as signed out', () => {
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/?login_ticket=abc')).toBe(false);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/api/auth/unihub/start')).toBe(false);
    expect(isXiashuoSignedOutUrl('https://unihub.quukk.com/login')).toBe(false);
  });
});
