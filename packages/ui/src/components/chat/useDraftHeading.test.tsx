import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { I18nProvider, useI18nStore } from '@/lib/i18n';
import { useDraftHeading } from './useDraftHeading';
import { setDraftLead } from '@/sync/session-lead';
import { useSessionUIStore } from '@/sync/session-ui-store';

function HeadingText({ project }: { project: string | null }) {
  return <>{useDraftHeading(project)}</>;
}

function Heading({ project }: { project: string | null }) {
  return <I18nProvider><HeadingText project={project} /></I18nProvider>;
}

describe('draft lead toggle and heading', () => {
  let dom: Window;
  let host: HTMLDivElement;
  let root: Root;
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

  beforeEach(() => {
    dom = new Window({ url: 'http://localhost', width: 1024, height: 768 });
    const entries: Array<[string, PropertyDescriptor]> = [
      ['window', { configurable: true, writable: true, value: dom }],
      ['document', { configurable: true, writable: true, value: dom.document }],
      ['navigator', { configurable: true, writable: true, value: dom.navigator }],
      ['HTMLElement', { configurable: true, writable: true, value: dom.HTMLElement }],
      ['Node', { configurable: true, writable: true, value: dom.Node }],
      ['IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true }],
    ];
    for (const [key, descriptor] of entries) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, descriptor);
    }
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    for (const [key, descriptor] of savedGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    savedGlobals.clear();
    dom.close();
  });

  test('switches between session and lead headings and respects open draft state', async () => {
    const previousLocale = useI18nStore.getState().locale;
    const previousDraft = useSessionUIStore.getState().newSessionDraft;
    try {
      await act(async () => {
        useI18nStore.getState().setLocale('zh-CN');
        useSessionUIStore.setState({
          newSessionDraft: {
            draftId: 1,
            open: true,
            directoryOverride: '/repo',
            parentID: null,
            target: 'project',
          },
        });
        root.render(<Heading project="demo" />);
      });
      expect(host.textContent).toContain('demo');
      expect(host.textContent).not.toContain('负责人');

      await act(async () => {
        setDraftLead(true);
      });
      expect(useSessionUIStore.getState().newSessionDraft.lead).toBe(true);
      expect(host.textContent).toBe('这个负责人要在 demo 中负责什么？');

      await act(async () => {
        root.render(<Heading project={null} />);
      });
      expect(host.textContent).toBe('这个负责人要负责什么？');

      await act(async () => {
        useI18nStore.getState().setLocale('en');
        root.render(<Heading project="demo" />);
      });
      expect(host.textContent).toBe('What will this lead take on in demo?');

      await act(async () => {
        setDraftLead(false);
      });
      expect(useSessionUIStore.getState().newSessionDraft.lead).toBeUndefined();
      expect(host.textContent).not.toContain('lead');

      useSessionUIStore.setState({
        newSessionDraft: { ...useSessionUIStore.getState().newSessionDraft, open: false },
      });
      setDraftLead(true);
      expect(useSessionUIStore.getState().newSessionDraft.lead).toBeUndefined();
    } finally {
      await act(async () => {
        useI18nStore.getState().setLocale(previousLocale);
        useSessionUIStore.setState({ newSessionDraft: previousDraft });
      });
    }
  });
});
