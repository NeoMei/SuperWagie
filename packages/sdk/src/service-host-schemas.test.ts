import { describe, expect, test } from 'bun:test';

import { serviceHostCallSchema } from './service-host-schemas.ts';
import { SERVICE_EVENT_TOPIC_MAX, SERVICE_HOST_METHODS, SERVICE_STATUS_MESSAGE_MAX } from './service-host.ts';

describe('locale.read', () => {
  test('is a call the host knows, with no input', () => {
    expect(SERVICE_HOST_METHODS).toContain('locale.read');
    expect(serviceHostCallSchema.safeParse({ method: 'locale.read', input: {} }).success).toBe(true);
    expect(serviceHostCallSchema.safeParse({ method: 'locale.read', input: { locale: 'es' } }).success).toBe(false);
  });
});

describe('settings.read', () => {
  test('is a call the host knows, with no input', () => {
    expect(SERVICE_HOST_METHODS).toContain('settings.read');
    expect(serviceHostCallSchema.safeParse({ method: 'settings.read', input: {} }).success).toBe(true);
    expect(serviceHostCallSchema.safeParse({ method: 'settings.read', input: { key: 'a' } }).success).toBe(false);
  });
});

describe('panels.emit', () => {
  test('requires a bounded non-empty topic and optional JSON data', () => {
    expect(SERVICE_HOST_METHODS).toContain('panels.emit');
    expect(serviceHostCallSchema.safeParse({ method: 'panels.emit', input: { topic: '  sync  ', data: { ok: true } } })).toMatchObject({
      success: true,
      data: { method: 'panels.emit', input: { topic: 'sync', data: { ok: true } } },
    });
    expect(serviceHostCallSchema.safeParse({ method: 'panels.emit', input: { topic: 'ping' } }).success).toBe(true);
    expect(serviceHostCallSchema.safeParse({ method: 'panels.emit', input: { topic: '   ' } }).success).toBe(false);
    expect(serviceHostCallSchema.safeParse({ method: 'panels.emit', input: { topic: 'x'.repeat(SERVICE_EVENT_TOPIC_MAX + 1) } }).success).toBe(false);
    expect(serviceHostCallSchema.safeParse({ method: 'panels.emit', input: { topic: 'ping', extra: true } }).success).toBe(false);
  });
});

describe('status.set', () => {
  test('accepts a bounded note or null and refuses blank or oversized text', () => {
    expect(SERVICE_HOST_METHODS).toContain('status.set');
    expect(serviceHostCallSchema.safeParse({ method: 'status.set', input: { needsConfiguration: '  Sign in  ' } })).toMatchObject({
      success: true,
      data: { method: 'status.set', input: { needsConfiguration: 'Sign in' } },
    });
    expect(serviceHostCallSchema.safeParse({ method: 'status.set', input: { needsConfiguration: null } }).success).toBe(true);
    expect(serviceHostCallSchema.safeParse({ method: 'status.set', input: { needsConfiguration: '   ' } }).success).toBe(false);
    expect(serviceHostCallSchema.safeParse({ method: 'status.set', input: { needsConfiguration: 'x'.repeat(SERVICE_STATUS_MESSAGE_MAX + 1) } }).success).toBe(false);
    expect(serviceHostCallSchema.safeParse({ method: 'status.set', input: {} }).success).toBe(false);
  });
});
