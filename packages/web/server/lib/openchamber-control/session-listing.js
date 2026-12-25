import { asNonEmptyString } from "../shared/guards.js";
import { OpenChamberControlError } from "./error.js";
import { isLead, isListedAsChild, listedSession } from "./listed-session.js";
import { isOperatorChildSession, sessionParentId } from "../session-lineage.js";
import { reportForSessionList, sessionReportMetadataSchema } from "../dispatch-results/report.js";
import { createSessionReport } from "./session-report.js";
export const positiveInteger = (value, fallback, field) => {
  if (value === undefined || value === null)
    return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new OpenChamberControlError(`${field} must be a positive integer`, 400);
  }
  return number;
};
const createSessionListing = ({
  assertSingleScope,
  resolveReadDirectory,
  readSessionWorkSettings,
  getClient,
  activeSessions,
  asPublicStatus,
  withArchiveEntry,
  isHiddenSession,
  workMembership,
  assertSessionExists,
  sessionService,
  updateSessionMetadata,
  boundWaits
}) => {
  const FILTERED_PAGE_SIZE = 200;
  const { report } = createSessionReport({
    updateSessionMetadata,
    readSession: async (sessionID) => assertSessionExists(await getClient(), sessionID),
    readWork: boundWaits?.readWork,
    readLastIdleId: async (sessionID) => {
      const page = await (await getClient()).message.list({ sessionID, limit: 100, order: "desc" });
      return (Array.isArray(page?.data) ? page.data : []).find((record) => record?.type === "idle")?.id ?? null;
    }
  });
  const listSessions = async (input, contextDirectory, contextSessionId) => {
    assertSingleScope(input);
    const inWork = input.inWork === true;
    const busy = input.busy === true;
    const peers = input.peers === true;
    const mine = input.mine === true;
    const leads = input.leads === true;
    const caller = asNonEmptyString(contextSessionId);
    if (mine && peers)
      throw new OpenChamberControlError("Use mine or peers, not both", 400);
    if (mine && !caller)
      throw new OpenChamberControlError("mine lists the sessions the calling session created, so it needs a calling session", 400);
    if (peers && !caller)
      throw new OpenChamberControlError("peers lists the other sessions of the agent that runs the calling session, so it needs a calling session", 400);
    const owner = peers && caller ? sessionParentId(await assertSessionExists(await getClient(), caller)) : caller;
    if (peers && !owner)
      throw new OpenChamberControlError("peers needs a session another agent on this machine runs; this one has no such owner", 400);
    const terms = (asNonEmptyString(input.query) ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const scoped = Boolean(asNonEmptyString(input.projectId) || asNonEmptyString(input.directory));
    const owned = mine || peers;
    const filtered = inWork || busy || leads || owned;
    const everywhere = filtered && !scoped;
    const directory = everywhere ? null : await resolveReadDirectory(input, contextDirectory);
    const limit = positiveInteger(input.limit, filtered ? null : 10, "limit");
    const { enabled: workEnabled, pinnedInWork, doneHint } = await readSessionWorkSettings();
    if (inWork && !workEnabled)
      throw new OpenChamberControlError("In work is turned off in Settings", 409);
    const client = await getClient(directory ?? "");
    const wantStatus = busy || owned || input.withStatus === true;
    const statuses = wantStatus ? await activeSessions(client).catch(() => null) : null;
    if (busy && !statuses)
      throw new OpenChamberControlError("Could not read which sessions are running", 503);
    const runningCount = busy ? Object.keys(statuses ?? {}).length : 0;
    const collected = [];
    const full = () => limit !== null && collected.length >= limit;
    const seenCursors = new Set;
    const seenSessionIds = new Set;
    let runningSeen = 0;
    let cursor;
    while (!(busy && runningSeen >= runningCount)) {
      const listInput = {};
      if (directory)
        listInput.directory = directory;
      if (input.children !== true)
        listInput.parentID = null;
      if (filtered || terms.length > 0)
        listInput.limit = FILTERED_PAGE_SIZE;
      if (cursor)
        listInput.cursor = cursor;
      const response = await client.session.list(listInput);
      const page = await Promise.all((Array.isArray(response?.data) ? response.data : []).map(withArchiveEntry));
      for (const record of page) {
        const id = asNonEmptyString(record?.id);
        if (isHiddenSession(id, record))
          continue;
        if (owned && !(isOperatorChildSession(record) && sessionParentId(record) === owner && id !== (peers ? caller : null)))
          continue;
        if (!owned && input.children !== true && isListedAsChild(record))
          continue;
        if (id) {
          if (seenSessionIds.has(id))
            continue;
          seenSessionIds.add(id);
        }
        const running = Boolean(id && statuses?.[id]);
        if (running)
          runningSeen += 1;
        if (input.all !== true && record?.time?.archived)
          continue;
        if (busy && !running)
          continue;
        if (leads && !isLead(record))
          continue;
        if (terms.length > 0) {
          const title = (asNonEmptyString(record?.title) ?? "").toLowerCase();
          if (!terms.every((term) => title.includes(term)))
            continue;
        }
        const session = listedSession(record, workEnabled ? { membership: workMembership, pinnedInWork, doneHint } : null);
        if (inWork && !session.inWork)
          continue;
        const childReport = mine ? sessionReportMetadataSchema.safeParse(record.metadata).data ?? null : null;
        collected.push(childReport ? { ...session, report: reportForSessionList(childReport, id ? boundWaits?.boundWait(id) ?? null : null) } : session);
        if (full())
          break;
      }
      if (full())
        break;
      const next = asNonEmptyString(response?.cursor?.next);
      if (!next || page.length === 0 || seenCursors.has(next))
        break;
      seenCursors.add(next);
      cursor = next;
    }
    const sessions = wantStatus ? await Promise.all(collected.map(async (session) => ({
      ...session,
      status: statuses ? await asPublicStatus(statuses, session.id) : { type: "unknown" }
    }))) : collected;
    return { sessions, limit, directory, archived: input.all === true ? "included" : "excluded" };
  };
  const archiveOwnSession = async (input, contextSessionId) => {
    const owner = asNonEmptyString(contextSessionId);
    if (!owner)
      throw new OpenChamberControlError("session.archive needs a calling session", 400);
    const sessionID = asNonEmptyString(input.sessionId);
    if (!sessionID)
      throw new OpenChamberControlError("sessionId is required", 400);
    const session = await assertSessionExists(await getClient(), sessionID);
    if (!(isOperatorChildSession(session) && sessionParentId(session) === owner)) {
      throw new OpenChamberControlError(`${sessionID} is not a session you created with ownWork; only those can be archived here`, 403);
    }
    const { failedIds } = await sessionService.archive({ ids: [sessionID] });
    if (failedIds.length > 0)
      throw new OpenChamberControlError(`Could not archive ${sessionID}`, 502);
    return { sessionId: sessionID, archived: true };
  };
  const execute = (action, input, contextDirectory, contextSessionId) => {
    if (action === "session.list")
      return listSessions(input, contextDirectory, contextSessionId);
    if (action === "session.archive")
      return archiveOwnSession(input, contextSessionId);
    return report(input, asNonEmptyString(contextSessionId));
  };
  return { execute };
};
