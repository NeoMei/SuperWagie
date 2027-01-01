import { describe, expect, test } from 'bun:test';

import {
  extractXiashuoAssertionSubject,
  isXiashuoAppUrl,
  isXiashuoOneShotLoginUrl,
  isXiashuoSignedOutUrl,
  isXiashuoUnihubLoginUrl,
  resolveXiashuoOrigin,
  withXiashuoBenmaEmbed,
} from '@/lib/xiashuoUrls';
import { parseXiashuoUnreadCount } from '@/lib/xiashuoRelay';

describe('ClawWorkspacePane auth URL detection', () => {
  test('recognizes the signed-in workbench url', () => {
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/app')).toBe(true);
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/app?c=conv-1')).toBe(true);
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/#/app')).toBe(true);
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/#/app?c=conv-1')).toBe(true);
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/#/app/unihub?seamless_handoff=abc')).toBe(false);
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/')).toBe(false);
    expect(isXiashuoAppUrl('https://agentsbb.quukk.com/#/')).toBe(false);
    expect(isXiashuoAppUrl('https://unihub.quukk.com/app')).toBe(false);
  });

  test('treats the landing/logout redirect as signed out', () => {
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/')).toBe(true);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/login')).toBe(true);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/#/')).toBe(true);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/#/login')).toBe(true);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/app')).toBe(false);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/#/app')).toBe(false);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/#/app/unihub?seamless_handoff=abc')).toBe(false);
  });

  test('does not treat the transient login_ticket landing or OAuth hop as signed out', () => {
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/?login_ticket=abc')).toBe(false);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/#/?login_ticket=abc')).toBe(false);
    expect(isXiashuoSignedOutUrl('https://agentsbb.quukk.com/#/?seamless_handoff=abc')).toBe(false);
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
    expect(isXiashuoOneShotLoginUrl('https://agentsbb.quukk.com/#/app/unihub?seamless_handoff=abc&returnTo=%2Fapp')).toBe(true);
    expect(isXiashuoOneShotLoginUrl('https://agentsbb.quukk.com/api/auth/unihub/start')).toBe(true);
    expect(isXiashuoOneShotLoginUrl('https://agentsbb.quukk.com/app')).toBe(false);
    expect(isXiashuoOneShotLoginUrl('https://agentsbb.quukk.com/?benma=1')).toBe(false);
  });

  test('rewrites legacy handoff paths into hash routes with benma embed flag', () => {
    const legacy = 'https://agentsbb.quukk.com/app/unihub?seamless_handoff=abc123&returnTo=%2Fapp';
    const embedded = withXiashuoBenmaEmbed(legacy);
    expect(embedded).toBe('https://agentsbb.quukk.com/#/app/unihub?seamless_handoff=abc123&returnTo=%2Fapp&benma=1');
    expect(withXiashuoBenmaEmbed('https://agentsbb.quukk.com/')).toBe('https://agentsbb.quukk.com/?benma=1');
  });

  test('recognizes the external UniHub login page as a recoverable embedded-pane login state', () => {
    expect(isXiashuoUnihubLoginUrl('https://unihub.quukk.com/login?app_id=x&state=y')).toBe(true);
    expect(isXiashuoUnihubLoginUrl('https://unihub.quukk.com/login')).toBe(true);
    expect(isXiashuoUnihubLoginUrl('https://unihub.quukk.com/forgot-password')).toBe(false);
    expect(isXiashuoUnihubLoginUrl('https://agentsbb.quukk.com/login')).toBe(false);
  });

  test('parses and bounds the unread count reported by the embedded web app', () => {
    expect(parseXiashuoUnreadCount({ count: 3 })).toBe(3);
    expect(parseXiashuoUnreadCount(2)).toBe(2);
    expect(parseXiashuoUnreadCount({ count: 0 })).toBe(0);
    expect(parseXiashuoUnreadCount({ count: 1200 })).toBe(999);
    expect(parseXiashuoUnreadCount({ count: -4 })).toBe(0);
    expect(parseXiashuoUnreadCount('3' as never)).toBeNull();
  });
});
