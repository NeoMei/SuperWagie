import { describe, expect, it } from 'vitest';
import {
  clearSuggestionPatch,
  dropWaitingSignPatch,
  offerReviewPatch,
  openPatch,
  readWaitingSign,
  readWork,
  renewWaitingSignPatch,
  settleWorkClose,
  suggestDonePatch,
  userStatePatch,
  waitingOnYouPatch,
} from './state.js';

const withWork = (work) => ({ openchamber: { goal: { id: 'g' }, work } });

describe('session work state', () => {
  it('reads a work record, and a missing or malformed one as none', () => {
    expect(readWork(withWork({ state: 'open', openedAt: 1 }))).toMatchObject({ state: 'open' });
    expect(readWork({})).toBeNull();
    expect(readWork(withWork({ state: 'maybe' }))).toBeNull();
  });

  it('opens a session that is not in work and records that it opened on its own', () => {
    expect(openPatch({}, { requestAt: 5, now: 10 })).toEqual({
      openchamber: { work: { state: 'open', openedAt: 10, openedBy: 'auto', doneAt: null, suggestDoneAt: null } },
    });
    expect(openPatch(withWork({ state: 'open', openedAt: 1 }), { requestAt: 5, now: 10 })).toBeNull();
  });

  it('reopens a closed session only for a message sent after the user closed it', () => {
    const closedAt7 = withWork({ state: 'done', doneAt: 7 });
    expect(openPatch(closedAt7, { requestAt: 5, now: 10 })).toBeNull();
    expect(openPatch(closedAt7, { requestAt: 7, now: 10 })).toBeNull();
    expect(openPatch(closedAt7, { requestAt: 8, now: 10 })).toMatchObject({ openchamber: { work: { state: 'open' } } });
  });

  it('leaves a xuangene task session out of work: the task panel owns it', () => {
    const taskSession = { openchamber: { xuangene: { taskId: 'tsk_01' } } };
    expect(openPatch(taskSession, { requestAt: 5, now: 10 })).toBeNull();
    // Not even a close record on the same session reopens it.
    expect(openPatch({
      openchamber: { xuangene: { taskId: 'tsk_01' }, work: { state: 'done', doneAt: 7 } },
    }, { requestAt: 8, now: 10 })).toBeNull();
  });

  it('leaves a xuangene project-group session out of work, even after done and a new message', () => {
    const projectGroup = { groupId: 'grp_01', memberId: 'mem_01', workspaceId: 'ws_01' };
    const groupSession = { openchamber: { xuangene: { projectGroup } } };
    expect(openPatch(groupSession, { requestAt: 5, now: 10 })).toBeNull();
    // Not even a close record on the same session reopens it.
    expect(openPatch({
      openchamber: { xuangene: { projectGroup }, work: { state: 'done', doneAt: 7 } },
    }, { requestAt: 8, now: 10 })).toBeNull();
    // A missing or empty projectGroup leaves the ordinary path alone.
    expect(openPatch({ openchamber: { xuangene: { projectGroup: null } } }, { requestAt: 5, now: 10 }))
      .toMatchObject({ openchamber: { work: { state: 'open' } } });
  });

  it('keeps ordinary sessions on the existing path with the xuangene key present', () => {
    expect(openPatch({ openchamber: { goal: { id: 'g' }, xuangene: {} } }, { requestAt: 5, now: 10 })).toEqual({
      openchamber: { work: { state: 'open', openedAt: 10, openedBy: 'auto', doneAt: null, suggestDoneAt: null } },
    });
    expect(openPatch({ openchamber: { xuangene: { taskId: '' } } }, { requestAt: 5, now: 10 }))
      .toMatchObject({ openchamber: { work: { state: 'open' } } });
  });

  it('hints done only on a session in work, and retires the hint once', () => {
    expect(suggestDonePatch(withWork({ state: 'open' }), { now: 3 })).toEqual({ openchamber: { work: { suggestDoneAt: 3 } } });
    expect(suggestDonePatch(withWork({ state: 'done' }), { now: 3 })).toBeNull();
    expect(suggestDonePatch({}, { now: 3 })).toBeNull();
    expect(clearSuggestionPatch(withWork({ state: 'open', suggestDoneAt: 3 }))).toEqual({ openchamber: { work: { suggestDoneAt: null } } });
    expect(clearSuggestionPatch(withWork({ state: 'open' }))).toBeNull();
  });

  it('offers a review on any session, and a new turn retires both hints', () => {
    expect(offerReviewPatch({}, { now: 3 })).toEqual({ openchamber: { reviewOffer: { at: 3 } } });
    expect(clearSuggestionPatch({ openchamber: { reviewOffer: { at: 3 } } })).toEqual({ openchamber: { reviewOffer: null } });
    expect(clearSuggestionPatch({ openchamber: { work: { state: 'open', suggestDoneAt: 3 }, reviewOffer: { at: 3 } } }))
      .toEqual({ openchamber: { work: { suggestDoneAt: null }, reviewOffer: null } });
  });

  it('drops the waiting sign when the work is closed, and keeps it when it is tracked again', () => {
    const turnSigns = { forMessageID: 'msg_a', at: 3, waits_reader: true };
    expect(userStatePatch({ openchamber: { work: { state: 'open' }, turnSigns } }, { state: 'done', now: 10 }))
      .toEqual({ openchamber: { work: { state: 'done', doneAt: 10, suggestDoneAt: null }, turnSigns: null } });
    expect(userStatePatch({ openchamber: { work: { state: 'done' }, turnSigns } }, { state: 'open', now: 10 }).openchamber)
      .not.toHaveProperty('turnSigns');
    expect(settleWorkClose({ openchamber: { work: { state: 'done', doneAt: 1 } } }, { now: 25 }))
      .toEqual({ openchamber: { work: { state: 'done', doneAt: 25 }, turnSigns: null } });
    expect(settleWorkClose({ openchamber: { pinned: { at: 1 } } }, { now: 25 }))
      .toEqual({ openchamber: { pinned: { at: 1 } } });
  });

  it('reads, renews, and drops the waiting sign only while it matches', () => {
    const sign = { forMessageID: 'msg_a', at: 10, waits_reader: true };
    const metadata = { openchamber: { turnSigns: sign } };
    expect(readWaitingSign(metadata)).toEqual(sign);
    expect(renewWaitingSignPatch(metadata, sign, { now: 30 })).toEqual({
      openchamber: { turnSigns: { forMessageID: 'msg_a', at: 30, waits_reader: true } },
    });
    expect(renewWaitingSignPatch(metadata, { forMessageID: 'msg_b', at: 10 }, { now: 30 })).toBeNull();
    expect(dropWaitingSignPatch(metadata, { forMessageID: 'msg_a' })).toEqual({ openchamber: { turnSigns: null } });
    expect(dropWaitingSignPatch(metadata, { forMessageID: 'msg_b' })).toBeNull();
    expect(waitingOnYouPatch({}, { forMessageID: 'msg_a', answeredAt: 4, workBefore: null, now: 15 })).toEqual({
      openchamber: { turnSigns: { forMessageID: 'msg_a', at: 15, waits_reader: true } },
    });
  });
});
