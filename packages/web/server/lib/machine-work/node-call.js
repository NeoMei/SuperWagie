import { z } from "zod";
import { failureCode } from "../nodes/errors.js";
import { INSECURE_FILE_ROUTE } from "../nodes/route-privacy.js";
import { readAnswerText } from "../nodes/transport.js";
import { IntakeError } from "./intake.js";
const parseJson = (text) => {
  try {
    const parsed = JSON.parse(text);
    return parsed;
  } catch {
    return null;
  }
};
const errorBodySchema = z.object({ error: z.string() });
const codeBodySchema = z.object({ code: z.string() });
export const callNodeJson = async (requestNode, nodeId, method, path, body, { timeoutMs = 30000, requireSecureRoute = false, answerLimit } = {}) => {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
  const requestHeaders = payload ? { accept: "application/json", "content-type": "application/json" } : { accept: "application/json" };
  const answer = await requestNode(nodeId, {
    method,
    path,
    headers: requestHeaders,
    body: payload,
    timeoutMs
  }, requireSecureRoute ? { requireSecureRoute } : undefined).catch((error) => {
    if (failureCode(error) === "insecure_route")
      throw new IntakeError("insecure_route", INSECURE_FILE_ROUTE, 409);
    throw error;
  });
  return { status: answer.status, body: parseJson(await readAnswerText(answer.body, answer.status < 300 ? answerLimit : undefined)) };
};
export const answerError = (answer) => errorBodySchema.safeParse(answer.body).data?.error ?? `the machine answered ${answer.status}`;
export const answerCode = (answer) => codeBodySchema.safeParse(answer.body).data?.code ?? "machine_refused";
