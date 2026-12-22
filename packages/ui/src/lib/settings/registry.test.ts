import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { useUIStore } from '@/stores/useUIStore';
import { DEFAULT_SELECTION_QUICK_REPLIES } from '@/lib/selectionQuickReplies';
import {
  AUTO_SAVE_KEYS,
  DESKTOP_SHELL_KEYS,
  LOCAL_DEVICE_KEYS,
  MIRRORED_KEYS,
  SETTINGS_KEYS,
  SETTINGS_REGISTRY,
  applySettingsToStores,
  buildSettingsRegistrySnapshot,
  parseSettingsDocument,
  readAutoSaveSnapshot,
} from './registry';
import { renderSettingsRegistrySnapshot, SETTINGS_REGISTRY_SNAPSHOT_PATHS } from './registry-snapshot';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');

describe('settings registry', () => {
  test('round-trips selection quick replies and migrates the old approval text', async () => {
    const options = useUIStore.persist.getOptions();
    const original = useUIStore.getState();
    let saved: Parameters<NonNullable<typeof options.storage>['setItem']>[1] = { state: original, version: options.version };
    try {
      useUIStore.persist.setOptions({ storage: { getItem: () => saved, setItem: (_name, value) => { saved = value; }, removeItem: () => undefined } });
      const lists = [
        [{ icon: 'thumb-up', prompt: '认可此方案 👍' }, { icon: 'question-mark', prompt: 'What changed?' }],
        [],
      ] as const;
      for (const replies of lists) {
        const parsed = parseSettingsDocument(JSON.parse(JSON.stringify({ selectionQuickReplies: replies })));
        expect(parsed).toEqual({ selectionQuickReplies: replies });
        if (!parsed) throw new Error('Expected valid settings');
        applySettingsToStores(parsed);
        expect(readAutoSaveSnapshot().selectionQuickReplies).toEqual(replies);
        const persisted = saved;
        useUIStore.persist.setOptions({ storage: { getItem: () => persisted, setItem: () => undefined, removeItem: () => undefined } });
        useUIStore.getState().setSelectionQuickReplies([{ icon: 'bug', prompt: 'other' }]);
        await useUIStore.persist.rehydrate();
        expect(useUIStore.getState().selectionQuickReplies).toEqual(replies);
        useUIStore.persist.setOptions({ storage: { getItem: () => saved, setItem: (_name, value) => { saved = value; }, removeItem: () => undefined } });
      }
      expect(parseSettingsDocument({ selectionApprovalText: '  Keep this  ' })?.selectionQuickReplies).toEqual([
        { icon: 'thumb-up', prompt: 'Keep this' },
      ]);
      expect(parseSettingsDocument({ selectionApprovalText: 'Keep this', selectionQuickReplies: [] })?.selectionQuickReplies).toEqual([]);
      expect(parseSettingsDocument({ selectionApprovalText: 'x'.repeat(1500) })?.selectionQuickReplies?.[0].prompt).toHaveLength(1000);
      expect(parseSettingsDocument({ selectionQuickReplies: [{ icon: 'unknown', prompt: 'x' }, { icon: 'bug', prompt: 42 }] })).toEqual({});
      expect(parseSettingsDocument({ selectionQuickReplies: 42, selectionApprovalText: '' })).toEqual({ selectionApprovalText: '' });
      expect(parseSettingsDocument({ selectionQuickReplies: 'thumb-up' })).toEqual({});

      useUIStore.persist.setOptions({
        storage: {
          getItem: () => ({ state: { selectionApprovalText: '  Keep this offline  ' }, version: 29 }),
          setItem: () => undefined,
          removeItem: () => undefined,
        },
      });
      await useUIStore.persist.rehydrate();
      expect(useUIStore.getState().selectionQuickReplies).toEqual([{ icon: 'thumb-up', prompt: 'Keep this offline' }]);
    } finally {
      useUIStore.persist.setOptions(options);
      useUIStore.setState(original, true);
    }
  });

  test('round-trips all large text paste modes through settings and local persistence', async () => {
    const options = useUIStore.persist.getOptions();
    const original = useUIStore.getState();
    let saved: Parameters<NonNullable<typeof options.storage>['setItem']>[1] = { state: original, version: options.version };
    try {
      useUIStore.persist.setOptions({ storage: { getItem: () => saved, setItem: (_name, value) => { saved = value; }, removeItem: () => undefined } });
      for (const mode of ['ask', 'attach', 'inline', 'inline-double-paste']) {
        const parsed = parseSettingsDocument(JSON.parse(JSON.stringify({ largeTextPasteBehavior: mode })));
        expect(parsed).toEqual({ largeTextPasteBehavior: mode });
        if (!parsed) throw new Error('Expected valid mode');
        applySettingsToStores(parsed);
        expect(useUIStore.getState().largeTextPasteBehavior).toBe(mode);
        expect(readAutoSaveSnapshot().largeTextPasteBehavior).toBe(mode);
        const persisted = saved;
        useUIStore.persist.setOptions({ storage: { getItem: () => persisted, setItem: () => undefined, removeItem: () => undefined } });
        useUIStore.getState().setLargeTextPasteBehavior('ask');
        await useUIStore.persist.rehydrate();
        expect(useUIStore.getState().largeTextPasteBehavior).toBe(mode);
        useUIStore.persist.setOptions({ storage: { getItem: () => saved, setItem: (_name, value) => { saved = value; }, removeItem: () => undefined } });
      }
      expect(parseSettingsDocument({ largeTextPasteBehavior: 'invalid' })).toEqual({});
    } finally {
      useUIStore.persist.setOptions(options);
      useUIStore.setState(original, true);
    }
  });
  test('round-trips attachment save modes and migrates the pasted-image preference', async () => {
    const options = useUIStore.persist.getOptions();
    const original = useUIStore.getState();
    try {
      expect(useUIStore.getInitialState().attachmentSaveMode).toBe('none');
      expect(parseSettingsDocument({ attachmentSaveMode: true })).toEqual({});
      for (const mode of ['none', 'pasted-images', 'all'] as const) {
        expect(parseSettingsDocument({ attachmentSaveMode: mode, savePastedImagesAsFiles: true }))
          .toEqual({ attachmentSaveMode: mode });
        applySettingsToStores({ attachmentSaveMode: mode });
        expect(readAutoSaveSnapshot().attachmentSaveMode).toBe(mode);
      }
      for (const legacy of [true, false]) {
        const expected = legacy ? 'pasted-images' : 'none';
        expect(parseSettingsDocument({ savePastedImagesAsFiles: legacy })).toEqual({ attachmentSaveMode: expected });
        useUIStore.persist.setOptions({
          storage: {
            getItem: () => ({ version: 29, state: { savePastedImagesAsFiles: legacy } }),
            setItem: () => undefined,
            removeItem: () => undefined,
          },
        });
        await useUIStore.persist.rehydrate();
        expect(useUIStore.getState().attachmentSaveMode).toBe(expected);
        expect(useUIStore.getState()).not.toHaveProperty('savePastedImagesAsFiles');
      }
    } finally {
      useUIStore.persist.setOptions(options);
      useUIStore.setState(original, true);
    }
  });
  test('round-trips the small model thinking variant', () => {
    expect(parseSettingsDocument({ smallModelVariant: 'high' })).toEqual({ smallModelVariant: 'high' });
    expect(parseSettingsDocument({ smallModelVariant: '' })).toEqual({});
    expect(parseSettingsDocument({ smallModelVariant: 3 })).toEqual({});
  });

  test('keeps mobile push suppression off until the active server sets it', () => {
    const original = useUIStore.getState();
    try {
      expect(useUIStore.getInitialState().suppressMobilePushWhileDesktopActive).toBe(false);
      expect(parseSettingsDocument({ suppressMobilePushWhileDesktopActive: 'true' })).toEqual({});
      applySettingsToStores({ suppressMobilePushWhileDesktopActive: true });
      expect(readAutoSaveSnapshot().suppressMobilePushWhileDesktopActive).toBe(true);
      expect(useUIStore.persist.getOptions().partialize?.(useUIStore.getState())).toMatchObject({ suppressMobilePushWhileDesktopActive: true });
      applySettingsToStores({ suppressMobilePushWhileDesktopActive: false });
      expect(readAutoSaveSnapshot().suppressMobilePushWhileDesktopActive).toBe(false);
    } finally {
      useUIStore.setState(original, true);
    }
  });

  test('accepts only interface languages the UI ships', () => {
    expect(parseSettingsDocument({ locale: 'zh-CN' })).toEqual({ locale: 'zh-CN' });
    expect(parseSettingsDocument({ locale: 'en' })).toEqual({ locale: 'en' });
    expect(parseSettingsDocument({ locale: 'ar' })).toEqual({ locale: 'zh-CN' });
    expect(parseSettingsDocument({ locale: 'zh-TW' })).toEqual({ locale: 'zh-CN' });
    expect(parseSettingsDocument({ locale: 'xx' })).toEqual({});
    expect(parseSettingsDocument({ locale: 3 })).toEqual({});
  });
  test('project paths retain absolute Windows roots across parsing and serialization', () => {
    const parsed = parseSettingsDocument({ projects: [
      { path: 'c:\\', label: 'Drive' },
      { path: 'c:\\Users\\Developer\\Project\\' },
      { path: 'C:/Users/Developer/Project' },
      { path: '\\\\Server\\Share\\' },
    ] });
    expect(parsed?.projects?.map((project) => project.path)).toEqual(['C:/', 'C:/Users/Developer/Project', '//Server/Share']);
    expect(parseSettingsDocument(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  test('round-trips section order without coupling it to visibility or partial snapshots', () => {
    const initial = useUIStore.getState().workStatusSectionOrder;
    const hidden = useUIStore.getState().workStatusHiddenSections;
    const explicit = useUIStore.getState().workStatusHiddenSectionsExplicit;
    try {
      useUIStore.getState().setWorkStatusSectionOrder(['mcp', 'repository', 'session']);
      const order = useUIStore.getState().workStatusSectionOrder;
      expect(order.slice(0, 3)).toEqual(['mcp', 'repository', 'session']);
      expect(AUTO_SAVE_KEYS).toContain('workStatusSectionOrder');
      expect(MIRRORED_KEYS).toContain('workStatusSectionOrder');
      const parsed = parseSettingsDocument(JSON.parse(JSON.stringify({ workStatusSectionOrder: readAutoSaveSnapshot().workStatusSectionOrder })));
      useUIStore.getState().setWorkStatusSectionOrder([]);
      if (!parsed) throw new Error('Expected valid settings');
      applySettingsToStores(parsed);
      expect(useUIStore.getState().workStatusSectionOrder).toEqual(order);
      applySettingsToStores({ workStatusHiddenSections: ['mcp'] });
      expect(useUIStore.getState().workStatusSectionOrder).toEqual(order);
      expect(parseSettingsDocument({ workStatusSectionOrder: 'bad' })).toEqual({});
      applySettingsToStores({});
      expect(useUIStore.getState().workStatusSectionOrder).toEqual(order);
    } finally {
      useUIStore.setState({ workStatusSectionOrder: initial, workStatusHiddenSections: hidden, workStatusHiddenSectionsExplicit: explicit });
    }
  });

  test('restores section order from the actual local persisted projection', async () => {
    const options = useUIStore.persist.getOptions();
    const original = useUIStore.getState();
    let saved: Parameters<NonNullable<typeof options.storage>['setItem']>[1] = { state: original, version: options.version };
    try {
      useUIStore.persist.setOptions({ storage: {
        getItem: () => saved,
        setItem: (_name, value) => { saved = value; },
        removeItem: () => undefined,
      } });
      useUIStore.getState().setWorkStatusSectionOrder(['tasks', 'mcp', 'session']);
      const chosen = useUIStore.getState().workStatusSectionOrder;
      useUIStore.persist.setOptions({ storage: { getItem: () => saved, setItem: () => undefined, removeItem: () => undefined } });
      useUIStore.getState().setWorkStatusSectionOrder([]);
      await useUIStore.persist.rehydrate();
      expect(useUIStore.getState().workStatusSectionOrder).toEqual(chosen);
    } finally {
      useUIStore.persist.setOptions(options);
      useUIStore.setState(original, true);
    }
  });

  test('every key lives in exactly one table', () => {
    const all = [...SETTINGS_KEYS, ...LOCAL_DEVICE_KEYS, ...DESKTOP_SHELL_KEYS];
    expect(new Set(all).size).toBe(all.length);
  });

  test('covers every key the ui-store persists, under its settings name', () => {
    const partialize = useUIStore.persist.getOptions().partialize;
    expect(partialize).toBeTruthy();
    // zustand types the persisted slice loosely; only its key names matter here.
    const persistedKeys = Object.keys(z.object({}).passthrough().parse(partialize!(useUIStore.getInitialState())));
    // The store's name for the shared `draftStarters` field.
    const aliases = new Map([['globalDraftStarters', 'draftStarters']]);
    const known = new Set<string>([...SETTINGS_KEYS, ...LOCAL_DEVICE_KEYS]);
    const missing = persistedKeys.map((key) => aliases.get(key) ?? key).filter((key) => !known.has(key));
    expect(missing).toEqual([]);
  });

  test('per-surface storage is a profile-only marker', () => {
    for (const key of SETTINGS_KEYS) {
      if (SETTINGS_REGISTRY[key].perSurface) {
        expect(SETTINGS_REGISTRY[key].scope).toBe('profile');
      }
    }
  });

  test('computed and secret fields never reach the mirror; computed ones are never auto-saved', () => {
    for (const key of MIRRORED_KEYS) {
      expect(SETTINGS_REGISTRY[key].secret).toBe(undefined);
      expect(SETTINGS_REGISTRY[key].computed).toBe(undefined);
      expect(SETTINGS_REGISTRY[key].scope).not.toBe('device');
    }
    for (const key of AUTO_SAVE_KEYS) {
      expect(SETTINGS_REGISTRY[key].computed).toBe(undefined);
    }
  });

  test('parses a document at the boundary: unknown keys dropped, rejected values absent, legacy keys mapped', () => {
    const parsed = parseSettingsDocument({
      fontSize: 15,
      toolJsonViewMode: 'invalid',
      queueModeEnabled: false,
      gitProviderId: 'anthropic',
      markdownDisplayMode: 'x',
      autoDeleteAfterDays: 900,
      sttProvider: 'server',
    });
    expect(parsed).toEqual({
      fontSize: 15,
      followUpBehavior: 'steer',
      queueModeEnabled: false,
      autoDeleteAfterDays: 365,
      sttProvider: 'openai-compatible',
    });
    expect(parseSettingsDocument(null)).toBeNull();
    expect(parseSettingsDocument([])).toBeNull();
  });

  test('reads the removed Sorted chat mode as collapsed activity until the user picks a mode', () => {
    expect(parseSettingsDocument({ chatRenderMode: 'sorted', activityRenderMode: 'summary' }))
      .toEqual({ chatRenderMode: 'sorted', activityRenderMode: 'collapsed' });
    expect(parseSettingsDocument({ chatRenderMode: 'sorted' }))
      .toEqual({ chatRenderMode: 'sorted', activityRenderMode: 'collapsed' });
    // Picking a mode in Settings writes chatRenderMode 'live' along with it.
    expect(parseSettingsDocument({ chatRenderMode: 'live', activityRenderMode: 'summary' }))
      .toEqual({ chatRenderMode: 'live', activityRenderMode: 'summary' });
    expect(parseSettingsDocument({ activityRenderMode: 'summary' })).toEqual({ activityRenderMode: 'summary' });
  });

  test('round-trips Show notes through the profile registry', () => {
    const parsed = parseSettingsDocument({ chatRenderMode: 'live', activityRenderMode: ' text ' });
    expect(parsed?.activityRenderMode).toBe('text');
    if (parsed) applySettingsToStores(parsed);
    expect(useUIStore.getState().activityRenderMode).toBe('text');
    expect(parseSettingsDocument({ activityRenderMode: 'notes' })).toEqual({});
  });

  test('applies only the fields a snapshot carries and leaves the rest alone', () => {
    useUIStore.getState().setTerminalShell('fish');
    useUIStore.getState().setSelectionQuickReplies([{ icon: 'bug', prompt: 'Keep this' }]);
    useUIStore.getState().setShowReasoningTraces(true);
    applySettingsToStores({ showReasoningTraces: false });
    expect(useUIStore.getState().showReasoningTraces).toBe(false);
    expect(useUIStore.getState().terminalShell).toBe('fish');
    expect(useUIStore.getState().selectionQuickReplies).toEqual([{ icon: 'bug', prompt: 'Keep this' }]);
    useUIStore.getState().setSelectionQuickReplies([...DEFAULT_SELECTION_QUICK_REPLIES]);
  });

  test('persists archived-only retention as an opt-in boolean and enforces its delete action', () => {
    expect(useUIStore.getInitialState().sessionRetentionOnlyArchived).toBe(false);
    expect(parseSettingsDocument({ sessionRetentionOnlyArchived: true })).toEqual({ sessionRetentionOnlyArchived: true });
    expect(parseSettingsDocument({ sessionRetentionOnlyArchived: false })).toEqual({ sessionRetentionOnlyArchived: false });
    expect(parseSettingsDocument({ sessionRetentionOnlyArchived: 'true' })).toEqual({});
    expect(AUTO_SAVE_KEYS).toContain('sessionRetentionOnlyArchived');
    expect(MIRRORED_KEYS).toContain('sessionRetentionOnlyArchived');

    applySettingsToStores({ sessionRetentionOnlyArchived: false, sessionRetentionAction: 'archive' });
    useUIStore.getState().setSessionRetentionOnlyArchived(true);
    expect(useUIStore.getState().sessionRetentionAction).toBe('delete');
    useUIStore.getState().setSessionRetentionAction('archive');
    expect(useUIStore.getState().sessionRetentionAction).toBe('delete');
    expect(readAutoSaveSnapshot().sessionRetentionOnlyArchived).toBe(true);
    expect(readAutoSaveSnapshot().sessionRetentionAction).toBe('delete');

    applySettingsToStores({ sessionRetentionOnlyArchived: true, sessionRetentionAction: 'archive' });
    expect(useUIStore.getState().sessionRetentionAction).toBe('delete');
    applySettingsToStores({ fontSize: 100 });
    expect(useUIStore.getState().sessionRetentionOnlyArchived).toBe(true);
    applySettingsToStores({ sessionRetentionOnlyArchived: false, sessionRetentionAction: 'archive' });
    expect(useUIStore.getState().sessionRetentionOnlyArchived).toBe(false);
    expect(useUIStore.getState().sessionRetentionAction).toBe('archive');
  });

  test('applies the hidden-sections list together with its explicit marker', () => {
    applySettingsToStores({ workStatusHiddenSections: ['mcp', 'telemetry'] });
    expect(useUIStore.getState().workStatusHiddenSections).toEqual(['mcp']);
    expect(useUIStore.getState().workStatusHiddenSectionsExplicit).toBe(false);
    applySettingsToStores({ workStatusHiddenSections: ['mcp', 'telemetry'], workStatusHiddenSectionsExplicit: true });
    expect(useUIStore.getState().workStatusHiddenSections).toEqual(['mcp', 'telemetry']);
    expect(useUIStore.getState().workStatusHiddenSectionsExplicit).toBe(true);
  });

  test('the checked-in JSON snapshots match the registry (run `bun run settings-registry:generate`)', () => {
    const rendered = renderSettingsRegistrySnapshot();
    for (const relativePath of SETTINGS_REGISTRY_SNAPSHOT_PATHS) {
      expect(readFileSync(resolve(repoRoot, relativePath), 'utf8')).toBe(rendered);
    }
  });

  test('the snapshot names every key of every table', () => {
    const snapshot = buildSettingsRegistrySnapshot();
    const keys = Object.keys(snapshot.fields);
    expect(keys.length).toBe(SETTINGS_KEYS.length + LOCAL_DEVICE_KEYS.length + DESKTOP_SHELL_KEYS.length);
    for (const key of LOCAL_DEVICE_KEYS) expect(snapshot.fields[key]).toEqual({ scope: 'device', local: true });
    for (const key of DESKTOP_SHELL_KEYS) expect(snapshot.fields[key].owner).toBe('desktop-shell');
  });

  test('scopes session recap and next-message suggestion metadata to server-backed surfaces', () => {
    const snapshot = buildSettingsRegistrySnapshot();
    for (const key of ['sessionRecapEnabled', 'sessionSuggestionEnabled', 'sessionReviewOfferEnabled'] as const) {
      expect(SETTINGS_REGISTRY[key].surfaces).toEqual(['web', 'desktop', 'mobile']);
      expect(snapshot.fields[key]?.surfaces).toEqual(['web', 'desktop', 'mobile']);
    }
  });
});
