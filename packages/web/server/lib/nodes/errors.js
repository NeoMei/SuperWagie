import { z } from "zod";

export class NodeError extends Error {
  code;
  details;
  constructor(code, message, details = {}) {
    super(message);
    this.name = "NodeError";
    this.code = code;
    this.details = details;
  }
}
export const failureMessage = (error) => error instanceof Error ? error.message : String(error);
const codedError = z.object({ code: z.string() });
export const failureCode = (error) => {
  if (error instanceof NodeError)
    return error.code;
  const coded = codedError.safeParse(error);
  return coded.success ? coded.data.code : null;
};
const ERROR_TEXT_CHARACTERS = 300;
export const shortText = (text) => text.replace(/\s+/g, " ").trim().slice(0, ERROR_TEXT_CHARACTERS);
const ROUTE_REFUSALS = new Set(["node_refused", "server_mismatch", "https_required", "relay_not_allowed"]);
export const isRouteRefusal = (code) => code !== null && ROUTE_REFUSALS.has(code);
