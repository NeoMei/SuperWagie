import { buildDispatchResultMessage, dispatchResultBody } from "../dispatch-results/message.js";
const DELIVERY_TIMEOUT_MS = 15000;
export function createResultDelivery({ buildOpenCodeUrl, getOpenCodeAuthHeaders, isSessionArchived, watchReports, onSessionReport = () => {
  return;
}, workflowAgents = () => null, fetchImpl = fetch, logger = console }) {
  return async (entry, node) => {
    const { recipient } = entry;
    if (recipient.kind === "workflow-agent")
      return workflowAgents()?.(entry, node) ?? "skipped";
    const parentId = recipient.sessionId;
    const message = buildDispatchResultMessage({
      sessionId: entry.metadata.sessionID,
      title: entry.metadata.title ?? "",
      outcome: { state: entry.metadata.state, text: "", errorMessage: "" },
      body: dispatchResultBody(entry.text),
      status: entry.metadata.status,
      origin: { kind: "node", id: node.id, name: node.name },
      chosenByAuto: entry.metadata.chosenByAuto,
      wakesLead: entry.metadata.wakesLead
    });
    if (entry.metadata.assignment)
      message.metadata.assignment = entry.metadata.assignment;
    if (entry.metadata.wait)
      message.metadata.wait = entry.metadata.wait;
    const deferred = await watchReports?.accept(parentId, entry.id, message, entry.wake);
    onSessionReport(parentId);
    if (deferred)
      return "delivered";
    const archived = await Promise.resolve(isSessionArchived(parentId)).catch(() => false);
    const response = await fetchImpl(String(buildOpenCodeUrl(`/api/session/${encodeURIComponent(parentId)}/synthetic`, "")), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...getOpenCodeAuthHeaders() },
      body: JSON.stringify({ id: entry.id, ...message, delivery: "steer", resume: entry.wake && archived !== true }),
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS)
    });
    await response.body?.cancel().catch(() => {
      return;
    });
    if (response.status === 404) {
      logger.log?.(`[nodes] dropped the result of ${entry.sessionId} from ${node.name}: session ${parentId} no longer exists`);
      return "parent-gone";
    }
    if (!response.ok && response.status !== 409)
      throw new Error(`OpenCode took the result of ${entry.sessionId} with ${response.status}`);
    logger.log?.(`[nodes] delivered the ${entry.metadata.state} result of ${entry.sessionId} from ${node.name} to ${parentId}`);
    return "delivered";
  };
}
