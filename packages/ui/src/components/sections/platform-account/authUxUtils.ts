export interface WebmailShortcut {
  name: string;
  url: string;
}

const WEBMAIL_DOMAINS: Record<string, WebmailShortcut> = {
  'gmail.com': { name: 'Gmail', url: 'https://mail.google.com' },
  'googlemail.com': { name: 'Gmail', url: 'https://mail.google.com' },
  'qq.com': { name: 'QQ 邮箱', url: 'https://mail.qq.com' },
  'foxmail.com': { name: 'QQ 邮箱', url: 'https://mail.qq.com' },
  '163.com': { name: '163 邮箱', url: 'https://mail.163.com' },
  '126.com': { name: '126 邮箱', url: 'https://mail.126.com' },
  'yeah.net': { name: 'Yeah 邮箱', url: 'https://mail.yeah.net' },
  'outlook.com': { name: 'Outlook', url: 'https://outlook.live.com' },
  'hotmail.com': { name: 'Outlook', url: 'https://outlook.live.com' },
  'live.com': { name: 'Outlook', url: 'https://outlook.live.com' },
  'icloud.com': { name: 'iCloud', url: 'https://www.icloud.com/mail' },
  'me.com': { name: 'iCloud', url: 'https://www.icloud.com/mail' },
  'feishu.cn': { name: '飞书邮箱', url: 'https://mail.feishu.cn' },
  'larksuite.com': { name: 'Lark Mail', url: 'https://mail.larksuite.com' },
  'aliyun.com': { name: '阿里邮箱', url: 'https://mail.aliyun.com' },
  'sina.com': { name: '新浪邮箱', url: 'https://mail.sina.com.cn' },
};

export function resolveWebmailShortcut(email: string): WebmailShortcut | null {
  const at = email.lastIndexOf('@');
  if (at < 0) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return WEBMAIL_DOMAINS[domain] ?? null;
}

export function accountMonogram(displayName?: string, identifier?: string): string {
  const source = (displayName?.trim() || identifier?.trim() || '?');
  const first = Array.from(source)[0] ?? '?';
  return first.toUpperCase();
}

export function computePasswordStrength(password: string, policyValid: boolean): 0 | 1 | 2 | 3 {
  if (!password) return 0;
  let types = 0;
  if (/[a-z]/.test(password)) types += 1;
  if (/[A-Z]/.test(password)) types += 1;
  if (/\d/.test(password)) types += 1;
  if (/[^A-Za-z0-9]/.test(password)) types += 1;
  if (!policyValid) return 1;
  if (password.length >= 12 && types >= 3) return 3;
  if (password.length >= 10 && types >= 2) return 2;
  return types >= 3 ? 2 : 1;
}
