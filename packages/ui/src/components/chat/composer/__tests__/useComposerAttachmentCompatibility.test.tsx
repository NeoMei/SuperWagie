import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import { toast } from '@/components/ui';
import { createChatDraftIdentity, type ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import { I18nProvider, useI18n } from '@/lib/i18n';
import type { InlineCommentDraft } from '@/stores/useInlineCommentDraftStore';
import type { AttachedFile } from '@/stores/types/sessionTypes';
import type { ModelMetadata } from '@/types';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useComposerAttachmentCompatibility } from '../useComposerAttachmentCompatibility';

const draftA = createChatDraftIdentity('rt-1', '/repo', 'ses_a')!;
const draftB = createChatDraftIdentity('rt-1', '/repo', 'ses_b')!;

const makeAttachment = (id: string, filename: string, mimeType: string, composerAnchor = filename): AttachedFile => ({
  id,
  file: new File(['x'], filename, { type: mimeType }),
  filename,
  mimeType,
  size: 12,
  dataUrl: `data:${mimeType};base64,eA==`,
  source: 'local',
  composerAnchor,
});

const makeModel = (id: string, input: string[]): ModelMetadata => ({
  id,
  providerId: 'demo',
  name: id,
  modalities: { input, output: ['text'] },
});

let dom: Window;
let originals: Map<string, PropertyDescriptor | undefined>;
let host: HTMLDivElement;
let root: Root;
let infos: string[];
let restoreToast: (() => void) | null = null;

beforeEach(() => {
  dom = new Window({ url: 'http://compat.test' });
  originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  infos = [];
  const spy = spyOn(toast, 'info').mockImplementation((msg) => {
    infos.push(String(msg));
    return 'toast-id';
  });
  restoreToast = () => spy.mockRestore();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useSessionUIStore.setState({ currentSessionId: 'ses_a' });
});

afterEach(async () => {
  restoreToast?.();
  restoreToast = null;
  await act(async () => root.unmount());
  host.remove();
  await dom.happyDOM.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

function Harness(props: {
  message: string;
  attachedFiles: AttachedFile[];
  inlineDrafts?: InlineCommentDraft[];
  identity: ChatDraftIdentity;
  sessionId: string | null;
  model: ModelMetadata;
  columnPinned?: boolean;
  isBtwActive?: boolean;
  btwModel?: ModelMetadata;
}) {
  const { t } = useI18n();
  useComposerAttachmentCompatibility({
    message: props.message,
    attachedFiles: props.attachedFiles,
    inlineDrafts: props.inlineDrafts,
    chatDraftIdentity: props.identity,
    currentSessionId: props.sessionId,
    isBtwActive: props.isBtwActive ?? false,
    columnPinned: props.columnPinned ?? false,
    currentModelMetadata: props.model,
    btwModelMetadata: props.btwModel,
    t,
  });
  return null;
}

describe('useComposerAttachmentCompatibility', () => {
  test('warns only for attachments the current draft will send, re-warns after undo restores a deleted citation, and stays quiet on return to an unchanged draft', async () => {
    const clip = makeAttachment('att-video', 'clip.mp4', 'video/mp4');
    const uncited = makeAttachment('att-audio', 'note.mp3', 'audio/mpeg');
    const textOnly = makeModel('TextModel', ['text']);

    const render = (message: string, files: AttachedFile[], identity = draftA, sessionId = 'ses_a', model = textOnly) =>
      act(async () => root.render(
        <I18nProvider>
          <Harness message={message} attachedFiles={files} identity={identity} sessionId={sessionId} model={model} />
        </I18nProvider>,
      ));

    // Uncited files stay quiet.
    await render('hello world', [clip, uncited]);
    expect(infos).toEqual([]);

    // Citing clip.mp4 warns for video only, not uncited audio.
    await render('check [clip.mp4]', [clip, uncited]);
    expect(infos).toHaveLength(1);
    expect(infos[0]).toContain('Video');
    expect(infos[0]).toContain('clip.mp4');
    expect(infos[0]).not.toContain('note.mp3');

    // Switching away and returning to the unchanged draft on the same model stays quiet.
    useSessionUIStore.setState({ currentSessionId: 'ses_b' });
    await render('', [], draftB, 'ses_b');
    useSessionUIStore.setState({ currentSessionId: 'ses_a' });
    await render('check [clip.mp4]', [clip, uncited], draftA, 'ses_a');
    expect(infos).toHaveLength(1);

    // Deleting the last citation clears the check so Undo warns once again.
    await render('check ', [clip, uncited]);
    await render('check [clip.mp4]', [clip, uncited]);
    expect(infos).toHaveLength(2);
  });

  test('waits for the shown session to match live selection on main chat and includes citations in inline comment drafts', async () => {
    const shot = makeAttachment('att-img', 'shot.png', 'image/png');
    const textOnly = makeModel('TextModel', ['text']);

    // Live selection already moved to ses_b while this main composer still renders ses_a.
    useSessionUIStore.setState({ currentSessionId: 'ses_b' });
    await act(async () => root.render(
      <I18nProvider>
        <Harness message="[shot.png]" attachedFiles={[shot]} identity={draftA} sessionId="ses_a" model={textOnly} />
      </I18nProvider>,
    ));
    expect(infos).toEqual([]);

    // Once shown session catches up (or via inline comment citation with empty message), it warns.
    useSessionUIStore.setState({ currentSessionId: 'ses_a' });
    const inlineComment: InlineCommentDraft = {
      id: 'icd-1',
      sessionKey: 'ses_a',
      source: 'chat-quote',
      fileLabel: 'quote',
      startLine: 1,
      endLine: 1,
      code: 'quoted',
      language: 'markdown',
      text: 'See [shot.png]',
      createdAt: 1,
    };
    await act(async () => root.render(
      <I18nProvider>
        <Harness
          message=""
          attachedFiles={[shot]}
          inlineDrafts={[inlineComment]}
          identity={draftA}
          sessionId="ses_a"
          model={textOnly}
        />
      </I18nProvider>,
    ));
    expect(infos).toHaveLength(1);
    expect(infos[0]).toContain('shot.png');
  });
});
