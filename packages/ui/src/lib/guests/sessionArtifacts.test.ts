import { describe, expect, test } from 'bun:test';

import { sessionArtifactsInText } from './sessionArtifacts';

const directory = '/Users/me/Documents/SuperWagie/PPT/新 PPT 2026-10-21';

describe('sessionArtifactsInText', () => {
  test('finds a backticked absolute path with spaces', () => {
    const text = '文件：`/Users/me/Documents/SuperWagie/PPT/新 PPT 2026-10-21/task/交付/怎么礼貌地放屁.pptx`\n需要修改回来说。';
    expect(sessionArtifactsInText(text, directory)).toEqual([
      {
        path: '/Users/me/Documents/SuperWagie/PPT/新 PPT 2026-10-21/task/交付/怎么礼貌地放屁.pptx',
        name: '怎么礼貌地放屁.pptx',
      },
    ]);
  });

  test('resolves a relative markdown link and ignores non-artifacts', () => {
    const text = '见 [成品](交付/方案.pdf)、[需求](需求.md) 和 https://example.com/a.pdf';
    expect(sessionArtifactsInText(text, directory)).toEqual([
      { path: `${directory}/交付/方案.pdf`, name: '方案.pdf' },
    ]);
  });

  test('keeps an absolute file URL and drops planning previews', () => {
    const text = '`file:///Users/me/Downloads/report.pdf` `planning/style-selection.html`';
    expect(sessionArtifactsInText(text, directory)).toEqual([
      { path: '/Users/me/Downloads/report.pdf', name: 'report.pdf' },
    ]);
  });

  for (const text of [
    '`C:/work/交付/方案.pdf`', '[成品](C:/work/交付/方案.pdf)', '文件：C:/work/交付/方案.pdf',
    '`C:\\work\\交付\\方案.pdf`', '文件：C:\\work\\交付\\方案.pdf',
    '`file:///C:/work/%E4%BA%A4%E4%BB%98/%E6%96%B9%E6%A1%88.pdf`',
    '[成品](file://localhost/C:/work/%E4%BA%A4%E4%BB%98/%E6%96%B9%E6%A1%88.pdf)',
  ]) {
    test(`keeps the Windows artifact absolute without duplicate fragments: ${text}`, () => {
      expect(sessionArtifactsInText(text, 'C:/work')).toEqual([
        { path: 'C:/work/交付/方案.pdf', name: '方案.pdf' },
      ]);
    });
  }

  test('preserves the share in a UNC file URL', () => {
    expect(sessionArtifactsInText('`file://server/share/work/report.pdf`', 'C:/work')).toEqual([
      { path: '//server/share/work/report.pdf', name: 'report.pdf' },
    ]);
  });

  test('keeps relative Windows artifacts in the session directory and skips previews', () => {
    expect(sessionArtifactsInText('`交付\\方案.pdf` `C:\\work\\planning\\preview.html`', 'C:/work')).toEqual([
      { path: 'C:/work/交付/方案.pdf', name: '方案.pdf' },
    ]);
  });

  test('ignores remote links and malformed file URLs', () => {
    expect(sessionArtifactsInText('[remote](//example.com/report.pdf) `file://[bad/report.pdf`', 'C:/work')).toEqual([]);
  });

  test('drops supervideo export bundles, raw assets, and input materials while keeping real deliverables', () => {
    const videoDir = '/Users/me/Documents/SuperWagie/视频/新视频 2026-12-23';
    const text = [
      '成片：`交付/指尖说话-参赛视频.mp4`',
      '宣传片：[正式版](犇马宣传片/交付/犇马视频能力宣传片-正式版.mp4)',
      '内部归档：`交付/supervideo-1f3acf49-29bf-4a1f-a574-c15b80034eef/assets/00f3.mp4`',
      '渲染占位：`renders/…/video.mp4` `工程/素材/s06.mp4` `资料/理论设计报告.pdf` `交付/~$方案.docx`',
    ].join('\n');
    expect(sessionArtifactsInText(text, videoDir)).toEqual([
      { path: `${videoDir}/交付/指尖说话-参赛视频.mp4`, name: '指尖说话-参赛视频.mp4' },
      { path: `${videoDir}/犇马宣传片/交付/犇马视频能力宣传片-正式版.mp4`, name: '犇马视频能力宣传片-正式版.mp4' },
    ]);
  });
});
