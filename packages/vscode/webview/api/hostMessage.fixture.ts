export const location = { origin: 'https://webview.example' };

type HostMessageSource = EventTarget | readonly EventTarget[] | null;

export function hostMessage<Data>(data: Data, source: HostMessageSource = window, origin = location.origin) {
  // Node's MessageEvent constructor only accepts MessagePorts as sources.
  return Object.defineProperty(new MessageEvent('message', { data, origin }), 'source', { value: source });
}
