import { expect, it } from 'vitest';
import {
  createStreamingActionParser,
  createCaptionParser,
  readPlannerStream,
  isSafeForStreamingDispatch,
  parseCompactActionLine,
} from './superpilot-stream-parser.js';

it('parses chunked compact @act lines across arbitrary SSE splits and unescapes quotes', () => {
  const parser = createStreamingActionParser();
  expect(parser.push('@act open_')).toEqual([]);
  expect(parser.push('app Safari\n@act ty')).toEqual([
    { action: { type: 'open_app', name: 'Safari' }, streamable: true },
  ]);
  expect(parser.push('pe "Hello \\"World\\"\\nLine2"\n')).toEqual([
    { action: { type: 'type', text: 'Hello "World"\nLine2' }, streamable: true },
  ]);
  const end = parser.flush();
  expect(end.allActions).toHaveLength(2);
});

it('strictly blocks high-risk or destructive actions from early streaming dispatch', () => {
  const parser = createStreamingActionParser();
  const out = parser.push([
    '@act click 511 413',
    '@act delete_line 2',
    '@act press command+a',
    '@act type "请删除全部文件"',
    '@act scroll down 4',
    '',
  ].join('\n'));
  expect(out.map((x) => [x.action.type, x.streamable])).toEqual([
    ['click', false],
    ['delete_line', false],
    ['press', false],
    ['type', false],
    ['scroll', true],
  ]);
  expect(isSafeForStreamingDispatch(parseCompactActionLine('@act press return'))).toBe(true);
  expect(isSafeForStreamingDispatch(parseCompactActionLine('@act press command+q'))).toBe(false);
});

it('shows partial top-level captions, keeps escaped text intact and ignores nested actions', () => {
  let time = 0;
  const labels = [];
  const push = createCaptionParser(text => labels.push(text), () => time);
  push('{"actions":[{"thought":"不应显示"}],"thought":"正在寻找按钮');
  expect(labels).toEqual(['正在寻找按钮']);
  push('的');
  expect(labels).toHaveLength(1);
  time += 95;
  push('位置","step_lab');
  push('el":"点开\\\"设置\\\"","thought":"被覆盖","reply":"已完成"}');
  expect(labels).toEqual(['正在寻找按钮', '正在寻找按钮的位置', '点开"设置"']);
});

it('keeps subtitles independent of tool calls, cancellation and stream billing failures', async () => {
  const encoder = new TextEncoder();
  const labels = [];
  const controller = new AbortController();
  const source = new ReadableStream({ start(stream) {
    const delta = { content: '{"step_label":"正在检查菜单"', reasoning_content: 'hidden' };
    const bytes = encoder.encode('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\r\ndata: {"error":{"code":402}}\n');
    for (const byte of bytes) stream.enqueue(Uint8Array.of(byte));
    stream.close();
  } });
  const result = await readPlannerStream(source, controller.signal, () => controller.signal.throwIfAborted(), text => labels.push(text));
  expect(result).toEqual({ billing: true });
  expect(labels).toEqual(['正在检查菜单']);
  const waiting = readPlannerStream(new ReadableStream(), controller.signal, () => controller.signal.throwIfAborted());
  controller.abort();
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
});

it('handles 512-char backslash cap boundary in captions and pre-aborted signals in readPlannerStream', async () => {
  const labels = [];
  const push = createCaptionParser((text) => labels.push(text), () => 1000);
  // Put an escape sequence right across char index 511 (including after an escaped backslash)
  push('{"step_label":"' + 'a'.repeat(511) + '\\"done"}');
  expect(labels).toEqual(['a'.repeat(80)]);
  const labels2 = [];
  const push2 = createCaptionParser((text) => labels2.push(text), () => 1000);
  push2('{"step_label":"' + 'b'.repeat(509) + '\\\\' + '\\"done"}');
  expect(labels2).toEqual(['b'.repeat(80)]);

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await expect(
    readPlannerStream(new ReadableStream(), alreadyAborted.signal, () => {}),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
