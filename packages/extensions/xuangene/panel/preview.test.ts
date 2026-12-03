import { describe, expect, test } from 'bun:test';

import { previewText } from './preview.ts';

describe('previewText', () => {
  test('平台样例：去掉行首与成对记号，保留命令行', () => {
    const source = [
      '## 任务',
      '运行命令：',
      '```bash',
      'xuangene issue get iss_1',
      '```',
      '- **完整代码**（必需）',
      '',
      '',
      '## 输入',
      '- 需求文档.md',
      '1. 先读需求',
      '> ⚠️ 这一轮不能当成上一版的成品',
      '落单的 ** 和 ` 原样保留',
    ].join('\n');

    const out = previewText(source);
    expect(out).not.toContain('#');
    expect(out).not.toContain('```');
    expect(out).not.toContain('**');
    expect(out).not.toContain('`');
    expect(out).toContain('xuangene issue get iss_1');
    expect(out).toContain('完整代码（必需）');
  });

  test('只剥成对的行内记号，落单的不动，⚠️ 行保留', () => {
    const out = previewText('## 任务\n> ⚠️ 不能当成成品\n用 **粗体** 和 `code`，但 **落单 与 `落单 保留');
    expect(out).toContain('⚠️ 不能当成成品');
    expect(out).toContain('粗体');
    expect(out).toContain('code，但 **落单');
    expect(out).toContain('`落单');
  });

  test('折叠连续空行，最多四行', () => {
    const out = previewText('一\n\n\n\n二\n三\n四\n五');
    expect(out).toBe('一\n\n二\n三');
  });
});
