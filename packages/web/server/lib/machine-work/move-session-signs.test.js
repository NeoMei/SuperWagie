import { describe, expect, it } from 'vitest';
import { rewriteExport } from './move-session.js';

describe('rewriteExport: the waiting sign', () => {
  const sign = { forMessageID: 'msg_a1', at: 10, waits_reader: true };
  const movedSign = (time) => rewriteExport(
    { info: { id: 'ses_src', time, metadata: { openchamber: { turnSigns: sign } } }, messages: [] },
    [],
    'ses_copy',
    {},
  ).info.metadata.openchamber.turnSigns;

  it.each([
    ['a later turn start', { idle: 9, busy: 11 }, undefined],
    ['a later turn end', { idle: 11, busy: 9 }, undefined],
    ['neither', { idle: 10, busy: 9 }, sign],
    ['no turn times at all', {}, sign],
  ])('moves along only while it counts: %s', (_name, time, expected) => {
    expect(movedSign(time)).toEqual(expected);
  });
});
