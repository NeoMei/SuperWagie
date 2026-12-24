import { randomBytes, timingSafeEqual } from "node:crypto";
import { isString } from "../shared/guards.js";
const RELAY_PROOF_HEADER = "x-openchamber-relay-proof";
const proof = randomBytes(32).toString("base64url");
const proofBytes = Buffer.from(proof, "utf8");
const relayRequests = new WeakSet;
const relayProofHeaders = () => ({ [RELAY_PROOF_HEADER]: proof });
const matchesProof = (value) => {
  if (!isString(value))
    return false;
  const bytes = Buffer.from(value, "utf8");
  return bytes.length === proofBytes.length && timingSafeEqual(bytes, proofBytes);
};
const consumeRelayProof = (req) => {
  const value = req.headers?.[RELAY_PROOF_HEADER];
  if (value === undefined)
    return;
  delete req.headers?.[RELAY_PROOF_HEADER];
  if (matchesProof(value))
    relayRequests.add(req);
};
export const hasRelayProvenance = (req) => req != null && relayRequests.has(req);
