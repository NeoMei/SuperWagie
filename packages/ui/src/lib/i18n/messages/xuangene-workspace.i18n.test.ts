import { expect, test } from 'bun:test';

import { xuangeneWorkspaceI18n } from './xuangene-workspace.i18n';

test('Xuangene workspace English and Chinese dictionaries carry the same keys', () => {
  const english = Object.keys(xuangeneWorkspaceI18n.en).sort();
  expect(Object.keys(xuangeneWorkspaceI18n['zh-CN']).sort()).toEqual(english);
  for (const [key, value] of Object.entries(xuangeneWorkspaceI18n.en)) {
    expect(value.trim().length).toBeGreaterThan(0);
    expect(xuangeneWorkspaceI18n['zh-CN'][key as keyof typeof xuangeneWorkspaceI18n['zh-CN']].trim().length).toBeGreaterThan(0);
  }
});
