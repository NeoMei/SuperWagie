import { z } from "zod";
import { compileTrackerUrlTemplate, identifierOfPattern, identifierPatternOf, templateOfTrackerUrl } from "../trackers/extension-descriptor.js";

const isWildcardLinkOrigin = (origin) => {
  try {
    return new URL(origin.replace("://*.", "://")).protocol === "https:" && origin.startsWith("https://*.");
  } catch {
    return false;
  }
};

const guestLinksSchema = z.object({
  action: z.enum(["open", "attach"]),
  identifier: z.object({ keys: z.array(z.string().trim().min(1)).min(1).max(16) }).strict().optional(),
  urls: z.object({
    origin: z.string().trim().min(1),
    identifier: z.enum(["key-number", "number", "short-code"]),
    item: z.array(z.string().trim().min(1)).min(1).max(16),
  }).strict().optional(),
}).strict();

const toPublicLinks = (links) => {
  const declaredUrls = links.urls;
  const urls = declaredUrls ? {
    origin: declaredUrls.origin,
    identifierPattern: identifierPatternOf(declaredUrls.identifier),
    patterns: declaredUrls.item.map((template) => compileTrackerUrlTemplate(template, declaredUrls.identifier)),
    itemTemplate: isWildcardLinkOrigin(declaredUrls.origin) ? null : declaredUrls.item.find((template) => !template.includes("{segment")) ?? null
  } : null;
  return { action: links.action, keys: [...links.identifier?.keys ?? []], urls };
};

export const rebuildPublicLinks = ({ action, keys, urls }) => {
  const identifier = urls && identifierOfPattern(urls.identifierPattern);
  if (urls && !identifier)
    return null;
  const links = guestLinksSchema.safeParse({
    action,
    ...keys.length > 0 && { identifier: { keys } },
    ...urls && identifier && { urls: { origin: urls.origin, identifier, item: urls.patterns.map((pattern) => templateOfTrackerUrl(pattern, identifier)) } }
  });
  return links.data ? toPublicLinks(links.data) : null;
};
