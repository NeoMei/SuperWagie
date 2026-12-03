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

  test('真实形态：列表内缩进 3 空格的围栏、### 标题与引用', () => {
    const source = [
      '## 输入',
      '- 附件：需求文档.md',
      '   ```bash',
      '   xuangene attachment download 01a23bb0-fe72-7062-8a3a-e411b65b622d',
      '   ```',
      '### 事件',
      '> 这一行不能当成上一版的成品',
    ].join('\n');

    const out = previewText(source, 10);
    expect(out).not.toContain('```');
    expect(out).not.toContain('###');
    expect(out).toContain('附件：需求文档.md');
    expect(out).toContain('xuangene attachment download 01a23bb0-fe72-7062-8a3a-e411b65b622d');
    expect(out).toContain('事件');
    expect(out).toContain('这一行不能当成上一版的成品');
  });

  test('真实产出行：id、全角括号与文件名保留，成对记号剥掉', () => {
    const source = [
      '- 附件：需求文档.md（01a23bb0-fe72-7062-8a3a-e411b65b622d）',
      '- **完整代码**（必需）— 文件名必须为 `完整代码.html`（不得改名）',
    ].join('\n');

    const out = previewText(source);
    expect(out).toBe('附件：需求文档.md（01a23bb0-fe72-7062-8a3a-e411b65b622d）\n完整代码（必需）— 文件名必须为 完整代码.html（不得改名）');
  });

  test('折叠连续空行，最多四行', () => {
    const out = previewText('一\n\n\n\n二\n三\n四\n五');
    expect(out).toBe('一\n\n二\n三');
  });
});
