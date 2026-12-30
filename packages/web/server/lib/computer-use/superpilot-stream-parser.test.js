import { expect, it } from 'vitest';
import {
  createStreamingActionParser,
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
