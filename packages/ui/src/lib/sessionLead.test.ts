import { describe, expect, test } from 'bun:test';

import type { Metadata, Session } from '@/lib/opencode/model';

import {
  getLeadDigest,
  isLeadSession,
  leadParentId,
  leadReplySchema,
  leadReplyText,
  leadTargets,
  readSessionReport,
  withDismissedSuggestions,
} from './sessionLead';

const lead = (digest: Metadata, dismissed: string[] = [], answered?: string[]): Metadata => {
  const stored: Metadata = { at: 1, digest, dismissed };
  if (answered) stored.answered = answered;
  return { openchamber: { lead: stored } };
};

const session = (metadata: Metadata, overrides: Partial<Session> = {}): Session => ({
  id: 'ses_1', projectID: 'project', directory: '/repo', title: 'Lead', cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
  metadata,
  ...overrides,
});

const question = (id: string): Metadata => ({
  id, title: `Title ${id}`, about: 'What this is about', question: 'Which one?',
  options: [{ label: 'Keep', effect: 'Nothing changes' }, { label: 'Drop' }], recommended: 'Keep', sessionId: 'ses_child', at: 7,
});

describe('lead digest', () => {
  test('reads question cards, tracks and dated news, and hides the answered revision of a question and dismissed suggestions', () => {
    const metadata = lead({
      questions: [question('relay'), question('license')],
      tracks: [{ id: 'sync', title: 'Sync', line: 'tests running', sessionId: 'ses_child' }],
      news: [{ text: 'Merged the fix', at: 9 }],
      suggestions: ['Speed up CI', 'Drop v1'],
      needsYou: null,
      now: null,
      updatedAt: 10,
    }, ['drop  V1'], ['license@7', 'relay@3', 'relay']);
    expect(getLeadDigest(session(metadata))).toEqual({
      questions: [question('relay')],
      tracks: [{ id: 'sync', title: 'Sync', line: 'tests running', sessionId: 'ses_child' }],
      news: [{ text: 'Merged the fix', at: 9 }],
      suggestions: ['Speed up CI'],
      updatedAt: 10,
    });
  });

  test('reads a digest stored before question cards: ids the server derives the same way, lines as tracks, news dated by the digest', () => {
    const metadata = lead({
      needsYou: ['Keep the old relay?', { question: 'Which license?', options: ['MIT', 'Apache'], recommended: 'MIT' }],
      now: ['relay: waiting on CI'], news: ['Merged the fix'], suggestions: [], updatedAt: 5,
    });
    expect(getLeadDigest(session(metadata))).toEqual({
      questions: [
        { id: 'q-7v98d4', title: 'Keep the old relay?', about: '', question: '', options: [], recommended: undefined, sessionId: undefined, at: 5 },
        { id: 'q-1yr8pw2', title: 'Which license?', about: '', question: '', options: [{ label: 'MIT' }, { label: 'Apache' }], recommended: 'MIT', sessionId: undefined, at: 5 },
      ],
      tracks: [{ id: 's-1', title: '', line: 'relay: waiting on CI', sessionId: undefined }],
      news: [{ text: 'Merged the fix', at: 5 }],
      suggestions: [],
      updatedAt: 5,
    });
  });

  test('a digest whose every question is answered and nothing else is left shows nothing', () => {
    const metadata = lead({ questions: [question('relay')], tracks: [], news: [], suggestions: [], updatedAt: 5 }, [], ['relay@7']);
    expect(getLeadDigest(session(metadata))).toBeNull();
  });

  test('a child or associated session is no lead, and leadTargets excludes other locations and archives', () => {
    const metadata = lead({ needsYou: [], now: ['x'], news: [], suggestions: [], updatedAt: 5 });
    const mainLead = session(metadata, { id: 'ses_lead' });
    const child = session(metadata, { id: 'ses_child', parentID: 'ses_lead' });
    const associated = session({ openchamber: { leadParentID: 'ses_lead', lead: { at: 1 } } }, { id: 'ses_assoc' });
    const elsewhere = session(metadata, { id: 'ses_other', directory: '/elsewhere' });
    const archived = session(metadata, { id: 'ses_archived', time: { created: 1, updated: 1, archived: 2 } });
    expect(isLeadSession(mainLead)).toBe(true);
    expect(isLeadSession(child)).toBe(false);
    expect(isLeadSession(associated)).toBe(false);
    expect(leadParentId(associated)).toBe('ses_lead');
    expect(getLeadDigest(child)).toBeNull();
    expect(leadTargets([mainLead, child, associated, elsewhere, archived], session({}, { id: 'ses_job' }))).toEqual([mainLead]);
  });

  test('records a dismissal once, keeps the digest, and leaves a session that is no lead alone', () => {
    const digest = { needsYou: [], now: ['x'], news: [], suggestions: ['Drop v1'], updatedAt: 5 };
    expect(withDismissedSuggestions(lead(digest, ['Drop v1', 'Old']), ['drop v1', 'Speed up CI'])).toEqual(lead(digest, ['Old', 'drop v1', 'Speed up CI']));
    expect(withDismissedSuggestions({ openchamber: {} }, ['x'])).toEqual({ openchamber: {} });
  });

  test('reads a child report and ignores one with an unknown state', () => {
    const child = (report: Metadata) => session({ openchamber: { report } });
    expect(readSessionReport(child({ state: 'waiting', summary: 'CI', waitingFor: 'CI run', minutes: 20, at: 3 })))
      .toEqual({ state: 'waiting', summary: 'CI', waitingFor: 'CI run', minutes: 20, question: undefined, at: 3 });
    expect(readSessionReport(child({ state: 'thinking', summary: '', at: 3 }))).toBeNull();
    expect(readSessionReport(session({}))).toBeNull();
  });

  test('formats replies with picks, notes and suggestion decisions', () => {
    const text = leadReplyText({
      answers: [
        { id: 'q1', at: 1, question: 'Proceed?', answer: 'Wait for approval', note: 'after CI' },
        { id: 'q2', at: 2, question: 'Scope?', note: 'keep it minimal' },
      ],
      suggestions: [{ item: 'Update the guide', accepted: true }, { item: 'Reformat it', accepted: false }],
    });
    expect(text).toContain('- Question: Proceed?\n  Picked: Wait for approval\n  Their note: after CI');
    expect(text).toContain('- Question: Scope?\n  No option picked.\n  Their note: keep it minimal');
    expect(text).toContain('- Update the guide');
    expect(text).toContain('- Reformat it');
    expect(leadReplySchema.safeParse({ question: 'Old?', answer: 'Yes' }).success).toBe(true);
  });
});
