import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import type { MachineWindowControls } from './MachineRow';

const makeControl = (address: string, isCurrent: boolean): MachineWindowControls => ({
  label: 'Workshop',
  address,
  status: { reach: 'online', text: 'Online' },
  isDefault: address.includes('192.0.2'),
  isCurrent,
  switchTo: () => undefined,
  openWindow: () => undefined,
  setDefault: () => undefined,
  edit: () => undefined,
  remove: async () => undefined,
});

for (const current of ['lan', 'vpn'] as const) {
  test(`marks the current address on a machine with LAN and VPN connections (${current})`, async () => {
    const dom = new Window({ url: 'http://localhost/' });
    const globals = {
      window: dom,
      document: dom.document,
      navigator: dom.navigator,
      HTMLElement: dom.HTMLElement,
      Element: dom.Element,
      Node: dom.Node,
      Event: dom.Event,
      CustomEvent: dom.CustomEvent,
      KeyboardEvent: dom.KeyboardEvent,
      PointerEvent: dom.PointerEvent,
      MutationObserver: dom.MutationObserver,
      ResizeObserver: dom.ResizeObserver,
      getComputedStyle: dom.getComputedStyle.bind(dom),
      requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
      cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
      localStorage: dom.localStorage,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    Object.assign(globalThis, globals);

    const { createRoot } = await import('react-dom/client');
    const { I18nProvider } = await import('@/lib/i18n');
    const { MachineRow } = await import('./MachineRow');

    const lan = 'http://192.0.2.20:3000/';
    const vpn = 'http://198.51.100.20:3000/';
    const controls = [
      makeControl(lan, current === 'lan'),
      makeControl(vpn, current === 'vpn'),
    ];
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => root.render(
        <I18nProvider>
          <MachineRow machine={null} controls={controls} onChange={() => undefined} />
        </I18nProvider>,
      ));

      const trigger = container.querySelector<HTMLButtonElement>('button[aria-label]');
      expect(trigger).not.toBeNull();
      await act(async () => {
        trigger!.click();
      });

      const labels = [...document.querySelectorAll('[data-slot="dropdown-menu-label"]')];
      const switchActions = [...document.querySelectorAll('[data-slot="dropdown-menu-item"]')].filter(
        (item) => item.textContent === 'Switch this window to it',
      );
      expect(labels).toHaveLength(2);
      expect(switchActions).toHaveLength(2);
      expect(switchActions.map((action) => document.getElementById(action.getAttribute('aria-describedby') ?? ''))).toEqual(labels);

      const currentAddress = current === 'lan' ? lan : vpn;
      const otherAddress = current === 'lan' ? vpn : lan;
      expect(labels.find((label) => label.textContent?.startsWith(currentAddress))?.textContent).toContain('Current');
      expect(labels.find((label) => label.textContent?.startsWith(otherAddress))?.textContent).toBe(otherAddress);
    } finally {
      await act(async () => root.unmount());
      await dom.happyDOM.close();
      for (const [name, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });
}
