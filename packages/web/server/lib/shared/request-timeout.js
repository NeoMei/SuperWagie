import { isRecord } from './guards.js';

const isDispatcher = (value) => (
  isRecord(value) && 'dispatch' in value && value.dispatch instanceof Function
);

const dispatcherFor = (handler) => {
  const modern = 'onRequestStart' in handler;
  for (const version of modern ? [2, 1] : [1, 2]) {
    const dispatcher = Object.getOwnPropertyDescriptor(globalThis, Symbol.for(`undici.globalDispatcher.${version}`))?.value;
    if (isDispatcher(dispatcher)) return dispatcher;
  }
  throw new Error('Node fetch did not initialize a dispatcher');
};

export const fetchWithRequestTimeout = (fetchImpl, input, init, timeoutMs) => {
  if (timeoutMs === undefined) return fetchImpl(input, init);
  if (process.versions.bun) {
    return fetchImpl(input, Object.assign({}, init, { timeout: false }));
  }
  let upstream;
  const dispatcher = {
    dispatch: (options, handler) => {
      upstream ??= dispatcherFor(handler);
      return upstream.dispatch({ ...options, headersTimeout: timeoutMs, bodyTimeout: timeoutMs }, handler);
    },
  };
  return fetchImpl(input, Object.assign({}, init, { dispatcher }));
};
