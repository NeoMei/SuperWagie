import crypto from "node:crypto";
import { z } from "zod";
import { machineFileKeySchema } from "../node-self/file-seal.js";
import { deriveServerId } from "../relay/signing-key.js";
const envelopeSchema = z.object({
  body: z.json(),
  key: machineFileKeySchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/)
});
export const digestEnvelopeBody = (body) => crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
const statement = (domain, from, to, context, digest) => JSON.stringify([domain, from, to, context, digest]);
export function signEnvelope(identity, domain, to, context, body) {
  return {
    body,
    key: machineFileKeySchema.parse(identity.signingPublicJwk),
    signature: identity.sign(statement(domain, identity.serverId, to, context, digestEnvelopeBody(body)))
  };
}
export function openEnvelope(wire, domain, from, to, context) {
  try {
    const { body, key, signature } = envelopeSchema.parse(wire);
    const signed = deriveServerId({ crypto }, key) === from && crypto.verify("sha256", Buffer.from(statement(domain, from, to, context, digestEnvelopeBody(body))), { key: crypto.createPublicKey({ key, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
    return signed ? body : null;
  } catch {
    return null;
  }
}
