import { describe, expect, test } from 'bun:test';
import { createFolderTrustCoordinator, folderTrust, withFolderTrust, type FolderAssessment } from './opencodeTrust';

const assessment: FolderAssessment = {
  directory: '/repo', fingerprint: 'before', trusted: false,
  items: [{ kind: 'mcp', source: 'opencode.json', name: 'fixture', detail: 'fixture-command' }],
};

const untilPrompt = async (getPrompt: () => ReturnType<ReturnType<typeof createFolderTrustCoordinator>['getPrompt']>) => {
  for (let tick = 0; tick < 20; tick++) {
    const prompt = getPrompt();
    if (prompt) return prompt;
    await Promise.resolve();
  }
  throw new Error('Expected folder trust prompt');
};

describe('folder trust prompt ownership', () => {
  test('restoring a blocked project pauses it without a prompt or request replay on each launch', async () => {
    let attempts = 0;
    const attempt = async () => {
      attempts++;
      return Response.json({ code: 'opencode_trust_required', directory: '/repo' }, { status: 403 });
    };
    try {
      for (let launch = 1; launch <= 2; launch++) {
        folderTrust.reset();
        const response = await withFolderTrust(attempt, '/alias')('http://localhost/api/config');
        expect(response.status).toBe(403);
        expect(folderTrust.isPaused('/alias')).toBe(true);
        expect(folderTrust.pausedTarget('/alias')).toBe('/repo');
        expect(folderTrust.getPrompt()).toBeNull();
        expect(attempts).toBe(launch);
      }
    } finally {
      folderTrust.reset();
    }
  });

  test('a paused folder can be reviewed, skipped, then explicitly approved', async () => {
    let saves = 0;
    const owner = createFolderTrustCoordinator({
      read: async () => assessment,
      save: async (shown) => {
        saves++;
        return { ok: true, assessment: { ...shown, trusted: true } };
      },
    });
    await owner.ask('/repo', false, () => true, '/alias');
    const review = () => owner.ask(owner.pausedTarget('/alias'), true, () => true, '/alias');
    const skipped = review();
    (await untilPrompt(owner.getPrompt)).decline();
    expect(await skipped).toBe(false);
    expect(saves).toBe(0);
    expect(owner.isPaused('/repo')).toBe(true);
    const accepted = review();
    await (await untilPrompt(owner.getPrompt)).trust();
    expect(await accepted).toBe(true);
    expect(saves).toBe(1);
    expect(owner.isPaused('/alias')).toBe(false);
    expect(owner.isPaused('/repo')).toBe(false);
  });

  test('shows a changed assessment before saving the replacement', async () => {
    const fingerprints: Array<string | null> = [];
    const updated: FolderAssessment = { ...assessment, fingerprint: 'after' };
    const owner = createFolderTrustCoordinator({
      read: async () => assessment,
      save: async (shown) => {
        fingerprints.push(shown.fingerprint);
        return shown === updated ? { ok: true, assessment: updated } : { ok: false, assessment: updated };
      },
    });
    const pending = owner.ask('/repo', true, () => true);
    const first = await untilPrompt(owner.getPrompt);
    await first.trust();
    const second = await untilPrompt(owner.getPrompt);
    expect(second.assessment.fingerprint).toBe('after');
    await second.trust();
    expect(await pending).toBe(true);
    expect(fingerprints).toEqual(['before', 'after']);
  });

  test('never sends a retired prompt answer to the new runtime', async () => {
    let current = true;
    let saves = 0;
    const owner = createFolderTrustCoordinator({
      read: async () => assessment,
      save: async (shown) => {
        saves++;
        return { ok: true, assessment: shown };
      },
    });
    const pending = owner.ask('/repo', true, () => current);
    const prompt = await untilPrompt(owner.getPrompt);
    current = false;
    owner.reset();
    await prompt.trust();
    expect(await pending).toBe(false);
    expect(saves).toBe(0);
    expect(owner.getPrompt()).toBeNull();
  });
});
