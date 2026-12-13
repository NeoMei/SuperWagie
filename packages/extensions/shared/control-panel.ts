import { mountSpinner } from '@openchamber/sdk/ui';

// Both control panels own a single scroll container. Keep its controls intact
// on idle polls and restore the same action (including its target) on change.
export const createPanelRenderer = (root: HTMLElement) => {
  let previous = '';
  return {
    pending(error: string | null, retryLabel: string) {
      previous = '';
      const panel = document.createElement('div');
      panel.className = 'panel';
      if (error) {
        const message = document.createElement('div');
        message.className = 'error';
        message.setAttribute('role', 'alert');
        message.textContent = error;
        const retry = document.createElement('button');
        retry.className = 'btn';
        retry.dataset.act = 'refresh';
        retry.textContent = retryLabel;
        panel.append(message, retry);
      } else {
        mountSpinner(panel);
      }
      root.replaceChildren(panel);
    },
    update(html: string) {
      if (previous === html) return;
      const scrollTop = root.firstElementChild?.scrollTop ?? 0;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const controls = () => Array.from(root.querySelectorAll<HTMLElement>('[data-act]'));
      const matches = (el: HTMLElement) => el.dataset.act === active?.dataset.act
        && el.dataset.sessionId === active?.dataset.sessionId;
      const index = active && root.contains(active)
        ? controls().filter(matches).indexOf(active) : -1;
      root.innerHTML = html;
      previous = html;
      if (root.firstElementChild) root.firstElementChild.scrollTop = scrollTop;
      if (index >= 0) controls().filter(matches)[index]?.focus({ preventScroll: true });
    },
  };
};
