import { SERVICE_MARKS_MAX, isGuestApproved, requestedGuestCapabilities } from "@openchamber/sdk";
import { guestIdOfServiceToken } from "./service.js";
import { isString } from "./input-guards.js";
const targetKey = (target) => isString(target.sessionId) ? JSON.stringify(["session", target.sessionId]) : JSON.stringify(["directory", target.directory, target.branch ?? null]);
const sameMark = (a, b) => a.icon === b.icon && a.tone === b.tone && a.text === b.text && (a.url ?? null) === (b.url ?? null);
export const mayGuestShowMarks = (guest) => guest.marks === true && guest.enabled !== false && guest.capabilityGrants?.includes("marks") === true && isGuestApproved({ requested: requestedGuestCapabilities(guest), granted: guest.capabilityGrants });
export const createGuestMarks = ({ guestIdOfToken = guestIdOfServiceToken } = {}) => {
  const held = new Map;
  const current = (guestId) => {
    const entry = held.get(guestId);
    if (!entry)
      return null;
    if (guestIdOfToken(entry.token) === guestId)
      return entry;
    held.delete(guestId);
    return null;
  };
  return {
    set: (guestId, token, target, mark, mayChange = () => true) => {
      if (guestIdOfToken(token) !== guestId)
        return "ended";
      const entry = current(guestId);
      const marks = entry?.token === token ? entry.marks : new Map;
      const key = targetKey(target);
      const previous = marks.get(key);
      if (mark === null) {
        if (!previous)
          return "unchanged";
        if (!mayChange())
          return "limited";
        marks.delete(key);
        if (marks.size === 0)
          held.delete(guestId);
        return "changed";
      }
      if (previous && sameMark(previous.mark, mark))
        return "unchanged";
      if (!previous && marks.size >= SERVICE_MARKS_MAX)
        return "full";
      if (!mayChange())
        return "limited";
      marks.set(key, { target, mark });
      held.set(guestId, { token, marks });
      return "changed";
    },
    clearGuest: (guestId) => held.delete(guestId),
    dropEnded: (guestId) => held.has(guestId) && current(guestId) === null,
    list: (guestId) => [...current(guestId)?.marks.values() ?? []]
  };
};
export const guestMarks = createGuestMarks();
