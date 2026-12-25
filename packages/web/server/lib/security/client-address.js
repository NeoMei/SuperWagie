import net from "net";
import { hasRelayProvenance } from "../relay/provenance.js";
const RELAY_RATE_LIMIT_KEY = "relay";
const isLoopbackAddress = (address) => address === "::1" || address.startsWith("127.");
const withoutMappedPrefix = (address) => address.startsWith("::ffff:") && address.includes(".") ? address.slice(7) : address;
const normalizeAddress = (address) => withoutMappedPrefix((address ?? "").trim().toLowerCase());
let trustedProxySource = null;
let trustedProxies = new net.BlockList;
const configuredProxies = () => {
  const source = process.env.OPENCHAMBER_TRUSTED_PROXIES ?? "";
  if (source === trustedProxySource)
    return trustedProxies;
  const list = new net.BlockList;
  for (const entry of source.split(",")) {
    const [address = "", prefix] = entry.trim().split("/");
    const normalized = normalizeAddress(address);
    const family = net.isIP(normalized);
    if (!family)
      continue;
    const type = family === 6 ? "ipv6" : "ipv4";
    if (prefix === undefined) {
      list.addAddress(normalized, type);
    } else if (/^\d+$/.test(prefix) && Number(prefix) <= (family === 6 ? 128 : 32)) {
      list.addSubnet(normalized, Number(prefix), type);
    }
  }
  trustedProxySource = source;
  trustedProxies = list;
  return list;
};
const isTrustedProxy = (address) => {
  if (isLoopbackAddress(address))
    return true;
  const family = net.isIP(address);
  return family !== 0 && configuredProxies().check(address, family === 6 ? "ipv6" : "ipv4");
};
const firstHeader = (value) => Array.isArray(value) ? value.join(",") : value ?? "";
const FORWARDING_HEADERS = new Set(["forwarded", "x-real-ip", "cf-connecting-ip", "true-client-ip"]);
const isForwarded = (headers) => Object.keys(headers ?? {}).some((name) => {
  const header = name.toLowerCase();
  return FORWARDING_HEADERS.has(header) || header.startsWith("x-forwarded-");
});
const hostnameOf = (value) => {
  try {
    return new URL(`http://${value}`).hostname;
  } catch {
    return null;
  }
};
export const isLoopbackHostHeader = (value) => {
  const hostname = value ? hostnameOf(value) : null;
  if (hostname === null)
    return false;
  if (hostname === "localhost" || hostname === "[::1]")
    return true;
  return net.isIPv4(hostname) && hostname.startsWith("127.");
};
export const isSecureOrLocalConnection = (req) => {
  if (req.socket?.encrypted === true)
    return true;
  const peer = normalizeAddress(req.socket?.remoteAddress);
  if (isLoopbackAddress(peer) && hasRelayProvenance(req))
    return true;
  if (!isTrustedProxy(peer))
    return false;
  if (!isForwarded(req.headers))
    return isLoopbackAddress(peer) && isLoopbackHostHeader(req.headers?.host);
  return firstHeader(req.headers?.["x-forwarded-proto"]).split(",").every((proto) => proto.trim().toLowerCase() === "https");
};
const rateLimitKey = (req, noIpFallback) => {
  const peer = normalizeAddress(req.socket?.remoteAddress);
  if (!peer) {
    return normalizeAddress(req.ip) || noIpFallback;
  }
  if (isLoopbackAddress(peer) && hasRelayProvenance(req)) {
    return RELAY_RATE_LIMIT_KEY;
  }
  const forwarded = firstHeader(req.headers?.["x-forwarded-for"]).split(",").map(normalizeAddress).reverse();
  let client = peer;
  for (const hop of forwarded) {
    if (!isTrustedProxy(client) || !net.isIP(hop))
      break;
    client = hop;
  }
  return client;
};
