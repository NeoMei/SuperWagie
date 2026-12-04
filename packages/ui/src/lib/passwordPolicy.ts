export interface PlatformPasswordPolicy {
  minLength: number;
  maxLength: number;
  characterTypesMin: number;
  rejectSequences: boolean;
  rejectPwned: boolean;
  rejectUserInfo: boolean;
  asciiPrintableOnly: boolean;
}

export const DEFAULT_PLATFORM_PASSWORD_POLICY: PlatformPasswordPolicy = {
  minLength: 8,
  maxLength: 256,
  characterTypesMin: 1,
  rejectSequences: true,
  rejectPwned: true,
  rejectUserInfo: true,
  asciiPrintableOnly: true,
};

export type PasswordRuleId = 'length' | 'ascii' | 'charTypes' | 'sequence' | 'userInfo' | 'pwned';
export type PasswordRuleState = 'idle' | 'pass' | 'fail' | 'info';

export interface EvaluatedPasswordRule {
  id: PasswordRuleId;
  state: PasswordRuleState;
}

const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890'];

export const hasPasswordRepetitionOrSequence = (password: string): boolean => {
  if (/(.)\1\1/.test(password)) return true;
  const lower = password.toLowerCase();
  for (let i = 0; i <= lower.length - 3; i += 1) {
    const a = lower.charCodeAt(i);
    const b = lower.charCodeAt(i + 1);
    const c = lower.charCodeAt(i + 2);
    const isAlpha = a >= 97 && a <= 122 && b >= 97 && b <= 122 && c >= 97 && c <= 122;
    const isDigit = a >= 48 && a <= 57 && b >= 48 && b <= 57 && c >= 48 && c <= 57;
    if ((isAlpha || isDigit) && ((b - a === 1 && c - b === 1) || (b - a === -1 && c - b === -1))) {
      return true;
    }
    const slice = lower.slice(i, i + 3);
    for (const row of KEYBOARD_ROWS) {
      const reversed = row.split('').reverse().join('');
      if (row.includes(slice) || reversed.includes(slice)) return true;
    }
  }
  return false;
};

export const countPasswordCharacterTypes = (password: string): number => {
  let count = 0;
  if (/[a-z]/.test(password)) count += 1;
  if (/[A-Z]/.test(password)) count += 1;
  if (/[0-9]/.test(password)) count += 1;
  if (/[^a-zA-Z0-9]/.test(password)) count += 1;
  return count;
};

const extractUserInfoTokens = (identifier?: string): string[] => {
  if (!identifier) return [];
  const trimmed = identifier.trim().toLowerCase();
  if (!trimmed) return [];
  const at = trimmed.indexOf('@');
  const base = at > 0 ? trimmed.slice(0, at) : trimmed;
  const parts = [base, ...base.split(/[._+-]+/)];
  if (at < 0) {
    const digits = trimmed.replace(/[\s\-()+]+/g, '');
    if (/^\d{7,15}$/.test(digits)) {
      parts.push(digits);
      if (/^861[3-9]\d{9}$/.test(digits)) parts.push(digits.slice(2));
    }
  }
  return [...new Set(parts.filter((part) => part.length >= 3))];
};

export const containsPasswordUserInfo = (password: string, identifier?: string): boolean => {
  const tokens = extractUserInfoTokens(identifier);
  if (!tokens.length) return false;
  const lower = password.toLowerCase();
  return tokens.some((token) => lower.includes(token));
};

export const evaluatePasswordPolicy = (
  password: string,
  policy: PlatformPasswordPolicy = DEFAULT_PLATFORM_PASSWORD_POLICY,
  identifier?: string,
): { rules: EvaluatedPasswordRule[]; valid: boolean } => {
  const hasValue = password.length > 0;
  const codePointLength = Array.from(password).length;
  const lengthOk = codePointLength >= policy.minLength && codePointLength <= policy.maxLength;
  const asciiOk = !policy.asciiPrintableOnly || /^[\x20-\x7E]*$/.test(password);
  const typesOk = policy.characterTypesMin <= 1 || countPasswordCharacterTypes(password) >= policy.characterTypesMin;
  const sequenceOk = !policy.rejectSequences || !hasPasswordRepetitionOrSequence(password);
  const userInfoOk = !policy.rejectUserInfo || !containsPasswordUserInfo(password, identifier);

  const rules: EvaluatedPasswordRule[] = [
    { id: 'length', state: hasValue ? (lengthOk ? 'pass' : 'fail') : 'idle' },
  ];
  if (policy.asciiPrintableOnly) {
    rules.push({ id: 'ascii', state: hasValue ? (asciiOk ? 'pass' : 'fail') : 'idle' });
  }
  if (policy.characterTypesMin > 1) {
    rules.push({ id: 'charTypes', state: hasValue ? (typesOk ? 'pass' : 'fail') : 'idle' });
  }
  if (policy.rejectSequences) {
    rules.push({ id: 'sequence', state: hasValue ? (sequenceOk ? 'pass' : 'fail') : 'idle' });
  }
  if (policy.rejectUserInfo) {
    rules.push({ id: 'userInfo', state: hasValue ? (userInfoOk ? 'pass' : 'fail') : 'idle' });
  }
  if (policy.rejectPwned) {
    rules.push({ id: 'pwned', state: 'info' });
  }

  return {
    rules,
    valid: hasValue && lengthOk && asciiOk && typesOk && sequenceOk && userInfoOk,
  };
};
