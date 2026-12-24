import { z } from "zod";
import { areRemoteMachineFilesBlocked, areRemoteMachinesBlocked, REMOTE_MACHINES_BLOCKED_ERROR } from "../enterprise-mode.js";
import { NODE_SECRET_ANSWER_CAPABILITY } from "../node-self/status.js";
import { MachineFileSealError } from "../nodes/file-sealing.js";
import { NODES_ROUTE } from "../nodes/http.js";
import { NODE_ID } from "../nodes/registry.js";
import { asControlError } from "../openchamber-control/error.js";
import { isSecureOrLocalConnection } from "../security/client-address.js";
import { answerError, callNodeJson } from "./node-call.js";
import { IntakeError } from "./intake.js";
const MACHINE_SECRET_ROUTE = "/api/openchamber/node/secret";
const SECRETS_BLOCKED_ERROR = "The administrator keeps secrets on the computer they are typed on. Answer this card in the SuperWagie window on the machine running this session.";
const INSECURE_CONNECTION_ERROR = "This window reaches the hub over plain HTTP from another computer. Open the hub over HTTPS or on the hub computer itself, or answer this card on the machine running this session.";
const secretAnswerPurpose = (sessionId, callId) => `secret-answer:${sessionId}:${callId}`;
const callSchema = z.object({ sessionId: z.string().min(1).max(256).regex(/^[^:]+$/), callId: z.string().min(1).max(256) });
const answerSchema = callSchema.catchall(z.json());
const sealedAnswerSchema = callSchema.extend({ sealed: z.string().min(1) }).strict();
const forgetSchema = callSchema.extend({ env: z.string().min(1).max(256) }).strict();
const openedAnswerSchema = z.record(z.string(), z.json());
const RELAYED_STATUSES = new Set([400, 403, 404, 409, 413]);
const relay = (res, answer) => {
  if (answer.status >= 200 && answer.status < 300)
    return res.json(answer.body);
  const status = RELAYED_STATUSES.has(answer.status) ? answer.status : 502;
  const code = z.object({ code: z.string() }).safeParse(answer.body).data?.code ?? "machine_refused";
  return res.status(status).json({ error: answerError(answer), code });
};
const STATUS_PROBE_TIMEOUT_MS = 8000;
export function registerHubSecretRoutes(app, express, { requestNode, prepareMachineFileSeal, knownNodes, liveOf, demandStatus, hubOf, logger = console }) {
  const confirmedCapabilities = async (nodeId) => {
    const live = liveOf(nodeId);
    if (live.status)
      return live.status.capabilities;
    if (live.reach === "needs_update")
      return [];
    const probed = await demandStatus(nodeId, STATUS_PROBE_TIMEOUT_MS);
    if (probed)
      return probed.capabilities;
    return liveOf(nodeId).reach === "needs_update" ? [] : null;
  };
  const forMachine = (handler) => async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (areRemoteMachinesBlocked())
      return res.status(403).json({ error: REMOTE_MACHINES_BLOCKED_ERROR, code: "enterprise_mode" });
    const requested = req.params.id;
    const nodeId = requested !== undefined && NODE_ID.test(requested) ? requested : null;
    const machine = nodeId ? (await knownNodes()).find((node) => node.id === nodeId) : undefined;
    if (!nodeId || !machine)
      return res.status(404).json({ error: "There is no such machine", code: "node_not_found" });
    if (await hubOf(req))
      return res.status(403).json({ error: "Answer this card from a window that sees the machine", code: "no_transit" });
    if (!isSecureOrLocalConnection(req))
      return res.status(403).json({ error: INSECURE_CONNECTION_ERROR, code: "insecure_connection" });
    if (areRemoteMachineFilesBlocked())
      return res.status(403).json({ error: SECRETS_BLOCKED_ERROR, code: "enterprise_mode" });
    const capabilities = await confirmedCapabilities(nodeId);
    if (capabilities === null)
      return res.status(502).json({ error: `Could not reach ${machine.name}`, code: "machine_unreachable" });
    if (!capabilities.includes(NODE_SECRET_ANSWER_CAPABILITY)) {
      return res.status(409).json({ error: `Update SuperWagie on ${machine.name} to answer this card from here`, code: "needs_update" });
    }
    try {
      return await handler(req, res, nodeId);
    } catch (error) {
      if (res.headersSent)
        return;
      if (error instanceof IntakeError || error instanceof MachineFileSealError)
        return res.status(error.status).json({ error: error.message, code: error.code });
      logger.warn(`[secret-answer] ${req.method} ${req.path} failed: ${error instanceof Error ? error.message : String(error)}`);
      return res.status(502).json({ error: `Could not reach ${machine.name}`, code: "machine_unreachable" });
    }
  };
  const route = `${NODES_ROUTE}/:id/secret`;
  app.get(`${route}/fields`, forMachine(async (req, res, nodeId) => {
    const call = callSchema.safeParse(req.query);
    if (!call.success)
      return res.status(400).json({ error: "Name the session and the call", code: "invalid_request" });
    return relay(res, await callNodeJson(requestNode, nodeId, "GET", `${MACHINE_SECRET_ROUTE}/fields?${new URLSearchParams(call.data).toString()}`));
  }));
  app.post(`${route}/answer`, express.json({ limit: "512kb" }), forMachine(async (req, res, nodeId) => {
    const parsed = answerSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: "Name the session and the call", code: "invalid_request" });
    const { sessionId, callId, ...answer } = parsed.data;
    const seal = await prepareMachineFileSeal(nodeId);
    const { sealed } = await seal(answer, secretAnswerPurpose(sessionId, callId));
    return relay(res, await callNodeJson(requestNode, nodeId, "POST", `${MACHINE_SECRET_ROUTE}/answer`, { sessionId, callId, sealed }));
  }));
  app.post(`${route}/forget-saved`, express.json({ limit: "4kb" }), forMachine(async (req, res, nodeId) => {
    const parsed = forgetSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: "Name the session, the call and the saved secret", code: "invalid_request" });
    return relay(res, await callNodeJson(requestNode, nodeId, "POST", `${MACHINE_SECRET_ROUTE}/forget-saved`, parsed.data));
  }));
}
export function registerMachineSecretRoutes(app, express, { secrets, hubOf, openSealed }) {
  const fromHub = (handler) => async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!await hubOf(req))
      return res.status(403).json({ error: "Only a hub that added this computer as a machine may answer its cards here", code: "hub_only" });
    if (areRemoteMachineFilesBlocked())
      return res.status(403).json({ error: SECRETS_BLOCKED_ERROR, code: "enterprise_mode" });
    try {
      return await handler(req, res);
    } catch (error) {
      const controlError = asControlError(error, "Could not answer the card");
      return res.status(controlError.statusCode).json({ error: controlError.message });
    }
  };
  app.get(`${MACHINE_SECRET_ROUTE}/fields`, fromHub(async (req, res) => {
    const call = callSchema.safeParse(req.query);
    if (!call.success)
      return res.status(400).json({ error: "Name the session and the call", code: "invalid_request" });
    try {
      return res.json({ card: secrets.secretFields(call.data) });
    } catch (error) {
      const controlError = asControlError(error, "");
      if (controlError.statusCode !== 404)
        throw error;
      if (secrets.isSecretWaiting(call.data))
        return res.json({ card: null });
      return res.status(404).json({ error: controlError.message, code: "not_waiting" });
    }
  }));
  app.post(`${MACHINE_SECRET_ROUTE}/answer`, express.json({ limit: "1mb" }), fromHub(async (req, res) => {
    const parsed = sealedAnswerSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: "Name the session and the call, with the sealed answer", code: "invalid_request" });
    const { sessionId, callId, sealed } = parsed.data;
    const opened = await openSealed(sealed, secretAnswerPurpose(sessionId, callId)).catch(() => null);
    const answer = openedAnswerSchema.safeParse(opened);
    if (!answer.success)
      return res.status(400).json({ error: "The sealed answer is not for this card", code: "invalid_sealed_answer" });
    return res.json(await secrets.answerSecret({ ...answer.data, sessionId, callId }));
  }));
  app.post(`${MACHINE_SECRET_ROUTE}/forget-saved`, express.json({ limit: "4kb" }), fromHub(async (req, res) => {
    const parsed = forgetSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: "Name the session, the call and the saved secret", code: "invalid_request" });
    return res.json(await secrets.forgetSavedSecret(parsed.data));
  }));
}
