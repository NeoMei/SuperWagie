import { z } from "zod";
const WORK_KINDS = ["shell", "job", "subagent", "session", "wait", "workflow"];
const boundItemSchema = z.object({
  kind: z.enum(WORK_KINDS),
  id: z.string().min(1),
  label: z.string(),
  file: z.string().optional(),
  directory: z.string().optional()
});
const watchedItemSchema = boundItemSchema.extend({ ended: z.literal(true).optional() });
const noticeMetadataSchema = z.object({
  source: z.string().optional(),
  jobID: z.string().optional(),
  shellID: z.string().optional(),
  childID: z.string().optional(),
  sessionID: z.string().optional(),
  state: z.string().optional()
});
const LABEL_SHOWN = 120;
export const describeItem = (item) => {
  const label = item.label.replace(/\s+/g, " ").trim().slice(0, LABEL_SHOWN);
  return `${item.kind} ${item.id}${label ? ` (${label})` : ""}`;
};
const matches = (item, id) => item.id === id || item.alias === id;
const BIND_HOW = "a background shell command, a subagent, a session you send with returnResult or create with ownWork, a wait (wait.start) or a workflow run";
const NOTHING_TO_BIND = `Nothing you started is running now, so nothing would wake this session. Start what you wait for so that it wakes you: ${BIND_HOW}. Then report waiting again; waitingOn takes its id. If nothing is left to wait for, report done, needs-decision or failed.`;
const toBound = ({ kind, id, label, file, directory }) => {
  const item = { kind, id, label };
  if (file)
    item.file = file;
  if (directory)
    item.directory = directory;
  return item;
};
export const bindWait = (requested, running) => {
  const unique = (items) => [...new Map(items.map((item) => [`${item.kind}:${item.id}`, item])).values()];
  if (!requested || requested.length === 0) {
    if (running.length === 0)
      return { error: NOTHING_TO_BIND };
    return { items: unique([...running]).map(toBound) };
  }
  const unknown = requested.filter((id) => !running.some((item) => matches(item, id)));
  if (unknown.length > 0) {
    const what = running.length > 0 ? `What you run now: ${running.map(describeItem).join("; ")}. Pass those ids in waitingOn, or leave waitingOn out to wait on all of them.` : NOTHING_TO_BIND;
    return { error: `waitingOn names what is not running now: ${unknown.join(", ")}. ${what}` };
  }
  return { items: unique(running.filter((item) => requested.some((id) => matches(item, id)))).map(toBound) };
};
const isLive = (item, live) => live.some((candidate) => matches(candidate, item.id));
const noticeOf = (item, notices) => notices.find((notice) => {
  if (item.kind === "shell" || item.kind === "job")
    return notice.jobID === item.id || notice.shellID === item.id;
  if (item.kind === "subagent")
    return notice.source === "subagent" && notice.childID === item.id;
  if (item.kind === "session")
    return notice.source === "openchamber-session" && notice.sessionID === item.id;
  return false;
});
const jobOf = (item, jobs) => jobs.find((job) => item.kind === "subagent" ? job.kind === "subagent" && job.childSessionID === item.id : job.id === item.id);
const endedLine = (item, { notices, jobs, shells }) => {
  const name = describeItem(item);
  const lost = item.kind === "subagent" ? jobs.find((job) => job.sessionID === item.id && job.status === "running") : undefined;
  if (lost)
    return `${name} stopped: its ${lost.kind === "shell" ? "background command" : lost.kind} ${lost.childSessionID ?? lost.id} is gone, as after an OpenCode restart, and will not wake it. Send the subagent a message if you still need its work.`;
  const notice = noticeOf(item, notices);
  if (notice) {
    const ended = `${name} ended${notice.state ? ` (${notice.state})` : ""}`;
    return notice.where === "inbox" ? `${ended}; OpenCode's notice with its result arrives with this message.` : `${ended}; its result is in your history.`;
  }
  const job = jobOf(item, jobs);
  const file = item.file ? ` Its output file: ${item.file}` : "";
  if (job && job.status !== "running")
    return `${name} ended (${job.status}), but OpenCode has not delivered its result to you.${file}`;
  const shell = shells.get(item.id);
  if (shell && shell !== "gone")
    return `${name} ended (${shell.status}${shell.exit === undefined ? "" : `, exit code ${shell.exit}`}), but OpenCode has not delivered its result to you.${file}`;
  if (item.kind === "shell")
    return `${name} is gone: OpenCode no longer knows it and recorded no result.${item.file ? ` Its output file, if it survived: ${item.file}` : ""}`;
  if (item.kind === "job")
    return `${name} is gone: OpenCode no longer knows it and recorded no result.`;
  if (item.kind === "subagent")
    return `${name} stopped without reporting: it is idle and nothing of it runs. Read its last reply with session.messages for ${item.id}, and start it again if you still need it.`;
  if (item.kind === "session")
    return `${name} no longer runs; read its answer with session.messages for ${item.id}.`;
  if (item.kind === "workflow")
    return `${name} no longer runs; read its result with workflow.result for ${item.id}.`;
  return `${name} ended without waking you.`;
};
const endedText = (waitingFor, ended, stillRunning) => [
  `You reported waiting for: ${waitingFor}. Since then:`,
  ...ended.map((line) => `- ${line}`),
  ...stillRunning.length > 0 ? [`Still running: ${stillRunning.map(describeItem).join("; ")}.`] : [],
  "Take what you need from it and report where things stand."
].join(`
`);
const historyNoticeSchema = z.object({ type: z.literal("synthetic"), metadata: noticeMetadataSchema });
const inboxNoticeSchema = z.object({ type: z.literal("synthetic"), payload: z.object({ metadata: noticeMetadataSchema }) });
const historyNotices = (records) => records.flatMap((record) => {
  const parsed = historyNoticeSchema.safeParse(record);
  return parsed.success ? [{ where: "history", ...parsed.data.metadata }] : [];
});
const inboxNotices = (items) => items.flatMap((item) => {
  const parsed = inboxNoticeSchema.safeParse(item);
  return parsed.success ? [{ where: "inbox", ...parsed.data.payload.metadata }] : [];
});
