import { describe, expect, test } from 'bun:test';
import { DEFAULT_PLATFORM_PASSWORD_POLICY, evaluatePasswordPolicy } from './passwordPolicy';

describe('evaluatePasswordPolicy', () => {
  test('evaluates length, ascii, character types, sequence/repetition, and userInfo rules live', () => {
    const policy = {
      ...DEFAULT_PLATFORM_PASSWORD_POLICY,
      minLength: 10,
      maxLength: 64,
      characterTypesMin: 2,
    };

    const empty = evaluatePasswordPolicy('', policy, 'alice.chen@example.com');
    expect(empty.valid).toBe(false);
    expect(empty.rules.find((r) => r.id === 'length')?.state).toBe('idle');

    const weak = evaluatePasswordPolicy('alice123', policy, 'alice.chen@example.com');
    expect(weak.valid).toBe(false);
    expect(weak.rules.find((r) => r.id === 'length')?.state).toBe('fail');
    expect(weak.rules.find((r) => r.id === 'sequence')?.state).toBe('fail');
    expect(weak.rules.find((r) => r.id === 'userInfo')?.state).toBe('fail');

    const nonAscii = evaluatePasswordPolicy('Strong中文Password!', policy, 'alice.chen@example.com');
    expect(nonAscii.valid).toBe(false);
    expect(nonAscii.rules.find((r) => r.id === 'ascii')?.state).toBe('fail');

    const repeated = evaluatePasswordPolicy('X9$mmmK7!vQ2', policy, 'alice.chen@example.com');
    expect(repeated.valid).toBe(false);
    expect(repeated.rules.find((r) => r.id === 'sequence')?.state).toBe('fail');

    const strong = evaluatePasswordPolicy('X9$mK7!vQ2', policy, 'alice.chen@example.com');
    expect(strong.valid).toBe(true);
    expect(strong.rules.filter((r) => r.id !== 'pwned').every((r) => r.state === 'pass')).toBe(true);
    expect(strong.rules.find((r) => r.id === 'pwned')?.state).toBe('info');

    const containsPhone = evaluatePasswordPolicy('My13800138000!Pass', policy, '+86 138 0013 8000');
    expect(containsPhone.valid).toBe(false);
    expect(containsPhone.rules.find((r) => r.id === 'userInfo')?.state).toBe('fail');
  });
});
