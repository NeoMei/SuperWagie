import { ensureSpriteSymbol } from '@/components/icon/spriteSymbol';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { parseUrlSafely } from '@/lib/url';
import { readConfirmedEnterpriseMode, useEnterprisePolicyStore } from '@/stores/useEnterprisePolicyStore';
import { useRoutingStore } from '@/stores/useRoutingStore';

export const LINK_ICON_CLASS = 'me-1 inline-flex size-[18px] items-center justify-center align-middle';
export const TOOL_LINK_ICON_CLASS = 'inline-flex size-[18px] flex-shrink-0 items-center justify-center';

const PRIVATE_NAME_SUFFIXES = ['.local', '.lan', '.internal'];
const PRIVATE_LABEL = /^(?:corp|internal|intranet|private|localhost|local|lan|localdomain|home)$/;
const PRIVATE_SUFFIX = /\.(?:onion|invalid|test|example|alt|arpa|ts\.net)$/;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

type LinkIconName = 'github-fill' | 'gitlab' | 'global';
type LinkIcon = { name: LinkIconName; host?: string };

const isPrivateNetworkHost = (hostname: string): boolean => {
  const value = hostname.toLowerCase().replace(/\.$/, '');
  if (!value) return false;
  const ipv4 = value.split('.');
  if (ipv4.length === 4 && ipv4.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) {
    const [a, b] = ipv4.map(Number);
    return a === 10 || (a === 172 && b !== undefined && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (value.startsWith('[')) return /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(value);
  if (/^[\d.]+$/.test(value)) return false;
  return !value.includes('.') || PRIVATE_NAME_SUFFIXES.some((suffix) => value.endsWith(suffix) && value.length > suffix.length);
};

const createIconElement = (name: LinkIconName): SVGSVGElement => {
  ensureSpriteSymbol(name);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'remixicon size-3.5 text-foreground');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#oc-${name}`);
  svg.appendChild(use);
  return svg;
};

export function linkIcon(href: string): LinkIcon | null {
  const url = parseUrlSafely(href.trim());
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'github.com' || host === 'www.github.com' || host === 'gist.github.com') return { name: 'github-fill' };
  if (host === 'gitlab.com' || host === 'www.gitlab.com') return { name: 'gitlab' };
  if (
    url.username || url.password || host.length > 253 || isPrivateNetworkHost(host)
    || !/\.[a-z]{2,63}$/.test(host) || PRIVATE_SUFFIX.test(host)
    || host.split('.').some((label) => !DNS_LABEL.test(label) || PRIVATE_LABEL.test(label))
  ) {
    return { name: 'global' };
  }
  return { name: 'global', host };
}

const pending = new WeakMap<Element, { host: string; current: () => boolean }>();
let observer: IntersectionObserver | undefined;

async function loadVisible(entries: IntersectionObserverEntry[], source: IntersectionObserver) {
  const visible = entries.filter((entry) => entry.isIntersecting);
  if (!visible.length) return;
  const batch = visible.map(({ target }) => {
    source.unobserve(target);
    return { target, icon: pending.get(target) };
  });
  if (
    await readConfirmedEnterpriseMode() !== false
    || useEnterprisePolicyStore.getState().enterpriseMode
    || useRoutingStore.getState().enterpriseMode
  ) {
    return;
  }
  for (const { target, icon } of batch) {
    if (!icon || pending.get(target) !== icon || !target.isConnected || !icon.current()) continue;
    const image = document.createElement('img');
    image.className = 'size-3.5';
    image.alt = '';
    image.referrerPolicy = 'no-referrer';
    image.decoding = 'async';
    image.onload = () => {
      if (pending.get(target) === icon && icon.current()) target.replaceChildren(image);
    };
    image.src = `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&nfrp=2&url=${encodeURIComponent(`https://${icon.host}`)}&size=32`;
  }
}

export function mountLinkIcon(frame: HTMLElement, icon: LinkIcon) {
  frame.replaceChildren(createIconElement(icon.name));
  if (!icon.host || !globalThis.IntersectionObserver) return;
  observer ??= new IntersectionObserver(loadVisible);
  pending.set(frame, { host: icon.host, current: captureRuntimeInstance() });
  observer.observe(frame);
  return () => {
    observer?.unobserve(frame);
    pending.delete(frame);
  };
}
