import { normalizeRepositoryUrl } from "../projects/repository-identity.js";
const SCP = /^(?:[a-z0-9_][a-z0-9_.-]*@)?[a-z0-9][a-z0-9.-]*:(?![:/]{2})[^:][^?#\\]*$/i;
const NETWORK_URL = /^(https?|ssh):\/\/(?:([a-z0-9_][a-z0-9_.-]*)@)?(\[[a-f0-9:.]+\]|[a-z0-9][a-z0-9.-]*)(?::[0-9]+)?\/[^?#\\]+$/i;
const hasControlCharacters = (value) => [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
export const satelliteRemoteOf = (remotes) => remotes.find((remote) => remote.name === "origin") ?? (remotes.length === 1 ? remotes[0] : undefined);
export function parseSatelliteUrl(value, allowHttp = true) {
  const cloneUrl = value.trim();
  if (cloneUrl.length > 2000 || /\s/u.test(cloneUrl) || hasControlCharacters(cloneUrl))
    return null;
  const match = NETWORK_URL.exec(cloneUrl);
  if (match) {
    const protocol = match[1]?.toLowerCase();
    if (protocol === "http" && !allowHttp || protocol !== "ssh" && match[2])
      return null;
  } else if (cloneUrl.includes("://") || !SCP.test(cloneUrl)) {
    return null;
  }
  const identity = normalizeRepositoryUrl(cloneUrl);
  return identity && identity.length <= 500 && !hasControlCharacters(identity) && !/[?#]/u.test(identity) ? { cloneUrl, identity } : null;
}
