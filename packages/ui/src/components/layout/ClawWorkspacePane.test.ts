import { describe, expect, test } from 'bun:test';

import {
  extractXiashuoAssertionSubject,
  isXiashuoAppUrl,
  isXiashuoOneShotLoginUrl,
  isXiashuoSignedOutUrl,
  isXiashuoUnihubLoginUrl,
  resolveXiashuoOrigin,
} from '@/lib/xiashuoUrls';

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

  test('extracts the signed user subject from a benma assertion URL and resolves custom origins', () => {
    const payload = Buffer.from(JSON.stringify({ v: '1', sub: 'user-123', iat: 1, exp: 121 })).toString('base64url');
    const url = `https://shuo.example.com/api/auth/benma/assert?assertion=${payload}.sig`;
    expect(extractXiashuoAssertionSubject(url)).toBe('user-123');
    expect(resolveXiashuoOrigin(url)).toBe('https://shuo.example.com');
    expect(extractXiashuoAssertionSubject('https://agentsbb.quukk.com/api/auth/unihub/start')).toBeNull();
  });

  test('marks assertion and ticket URLs as one-shot so remounts mint a fresh login', () => {
    const payload = Buffer.from(JSON.stringify({ v: '1', sub: 'user-123' })).toString('base64url');
    expect(isXiashuoOneShotLoginUrl(`https://agentsbb.quukk.com/api/auth/benma/assert?assertion=${payload}.sig`)).toBe(true);
    expect(isXiashuoOneShotLoginUrl('https://agentsbb.quukk.com/?login_ticket=ticket-1')).toBe(true);
    expect(isXiashuoOneShotLoginUrl('https://agentsbb.quukk.com/api/auth/unihub/start')).toBe(true);
    expect(isXiashuoOneShotLoginUrl('https://agentsbb.quukk.com/app')).toBe(false);
    expect(isXiashuoOneShotLoginUrl('https://agentsbb.quukk.com/?benma=1')).toBe(false);
  });

  test('recognizes the external UniHub login page as a recoverable embedded-pane login state', () => {
    expect(isXiashuoUnihubLoginUrl('https://unihub.quukk.com/login?app_id=x&state=y')).toBe(true);
    expect(isXiashuoUnihubLoginUrl('https://unihub.quukk.com/login')).toBe(true);
    expect(isXiashuoUnihubLoginUrl('https://unihub.quukk.com/forgot-password')).toBe(false);
    expect(isXiashuoUnihubLoginUrl('https://agentsbb.quukk.com/login')).toBe(false);
  });
});
