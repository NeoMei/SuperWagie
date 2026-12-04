import { compileTrackerUrlTemplate, identifierPatternOf } from "../trackers/extension-descriptor.js";
import { isWildcardLinkOrigin } from "@openchamber/sdk";
export const toPublicLinks = (links) => {
  const declaredUrls = links.urls;
  const urls = declaredUrls ? {
    origin: declaredUrls.origin,
    identifierPattern: identifierPatternOf(declaredUrls.identifier),
    patterns: declaredUrls.item.map((template) => compileTrackerUrlTemplate(template, declaredUrls.identifier)),
    itemTemplate: isWildcardLinkOrigin(declaredUrls.origin) ? null : declaredUrls.item.find((template) => !template.includes("{segment")) ?? null
  } : null;
  return { action: links.action, keys: [...links.identifier?.keys ?? []], urls };
};
