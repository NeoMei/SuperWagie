import { z } from "zod";
import { CLIENT_POLICY_REFUSAL } from "./client-policy.js";
export const HUB_CLIENT_KIND = "hub";
export const isPersonAccountDeviceKind = (kind) => kind === "desktop" || kind === "mobile" || kind === "browser";
const HUB_DEDUPE_PREFIX = "hub:";
const SERVER_ID = /^[A-Za-z0-9_-]{16,128}$/;
export const isClientKindAllowed = (clientKind, dedupeKey, refusesClientKind) => {
  if (clientKind && refusesClientKind(clientKind))
    return false;
  const hubKey = dedupeKey?.startsWith(HUB_DEDUPE_PREFIX) === true;
  return clientKind === HUB_CLIENT_KIND ? hubKey : !hubKey;
};
export const hubServerIdOf = ({ clientKind, dedupeKey }) => clientKind === HUB_CLIENT_KIND && dedupeKey?.startsWith(HUB_DEDUPE_PREFIX) ? dedupeKey.slice(HUB_DEDUPE_PREFIX.length) : null;
export const hubStandingOf = (authenticated) => {
  if (authenticated?.client?.clientKind !== HUB_CLIENT_KIND || !authenticated.hubServerId)
    return "revoked";
  return authenticated.client.agentsOff ? "agents_off" : "allowed";
};
const resolveClientDedupeKey = ({ clientKind, dedupeKey, hubServerId }) => {
  if (clientKind === HUB_CLIENT_KIND) {
    if (!hubServerId || !SERVER_ID.test(hubServerId))
      return { ok: false, error: "A hub names its own server id" };
    return { ok: true, dedupeKey: `${HUB_DEDUPE_PREFIX}${hubServerId}` };
  }
  if (dedupeKey?.startsWith(HUB_DEDUPE_PREFIX))
    return { ok: false, error: "This dedupe key belongs to a hub" };
  return { ok: true, dedupeKey };
};
const text = z.string().trim().min(1);
const textOf = (value) => {
  const parsed = text.safeParse(value);
  return parsed.success ? parsed.data : null;
};
export const resolveClientCreation = (body, refusesClientKind) => {
  const clientKind = textOf(body?.clientKind);
  if (clientKind && refusesClientKind(clientKind)) {
    return { ok: false, status: 403, answer: { ...CLIENT_POLICY_REFUSAL } };
  }
  const dedupe = resolveClientDedupeKey({ clientKind, dedupeKey: textOf(body?.dedupeKey), hubServerId: textOf(body?.hubServerId) });
  return dedupe.ok ? { ok: true, clientKind, dedupeKey: dedupe.dedupeKey } : { ok: false, status: 400, answer: { error: dedupe.error } };
};
