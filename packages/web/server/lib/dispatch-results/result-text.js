const ANSWER_CHAR_LIMIT = 50000;
const WAIT_LIMIT_MS = 30 * 60000;
const SHOWN_WORK = 5;
const CUT_NOTE_ROOM = 200;
const MAX_CUT_BODIES = 50;
const HELD_FOR = `Held for ${WAIT_LIMIT_MS / 60000} minutes`;
const NOTHING_LEFT_NOTICE = "Its background work ended without waking it, and nothing it runs is left to wake it.";
const NEXT_TURN_NOTICE = `${HELD_FOR}; it is working on its next turn.`;
const stillRunningNotice = (running) => {
  const more = running.length > SHOWN_WORK ? [`- ${running.length - SHOWN_WORK} more`] : [];
  return [`${HELD_FOR} because its own work still runs:`, ...running.slice(0, SHOWN_WORK).map((item) => `- ${item}`), ...more].join(`
`);
};
const joinBodies = (bodies, sessionId) => {
  const joined = bodies.join(`

`);
  if (joined.length <= ANSWER_CHAR_LIMIT)
    return joined;
  const kept = bodies.slice(-MAX_CUT_BODIES);
  const share = Math.floor(ANSWER_CHAR_LIMIT / (kept.length + 1)) - CUT_NOTE_ROOM;
  const cut = kept.map((body) => body.length > share ? `${body.slice(0, share)}

[Cut; read the rest with session.messages for ${sessionId}.]` : body);
  const omitted = bodies.length - kept.length;
  return (omitted > 0 ? [`[${omitted} earlier answers are left out; read them with session.messages for ${sessionId}.]`, ...cut] : cut).join(`

`);
};
export const capAnswerText = (text, sessionId) => text.length > ANSWER_CHAR_LIMIT ? `${text.slice(0, ANSWER_CHAR_LIMIT)}

[Cut at ${ANSWER_CHAR_LIMIT} characters; read the rest with session.messages for ${sessionId}.]` : text;
const outcomeBody = ({ state, text, errorMessage }, sessionId) => {
  const answer = capAnswerText(text, sessionId);
  if (state === "completed")
    return answer || "The session finished without a text reply.";
  if (state === "error") {
    const failure = errorMessage ? `The session failed: ${errorMessage}` : "The session failed.";
    return answer ? `${failure}

Its last reply:
${answer}` : failure;
  }
  const stopped = "The session was stopped before it finished.";
  return answer ? `${stopped}

Its last reply:
${answer}` : stopped;
};
const DELETED_OUTCOME = { state: "cancelled", text: "", errorMessage: "" };
const HELD_OUTCOME = { state: "completed", text: "", errorMessage: "" };
const combinedOutcome = (turns, entry, notice) => {
  const held = entry.held?.bodies ?? [];
  const last = turns.at(-1)?.outcome ?? (held.length > 0 || notice ? HELD_OUTCOME : DELETED_OUTCOME);
  const outcome = turns.some((turn) => turn.outcome.state === "error") ? { ...last, state: "error" } : last;
  if (turns.length === 0 && held.length === 0 && !notice)
    return { outcome, body: outcomeBody(outcome, entry.sessionId) };
  const bodies = [...held, ...turns.map((turn) => outcomeBody(turn.outcome, entry.sessionId)), ...notice ? [notice] : []];
  return { outcome, body: bodies.length === 1 ? bodies.join("") : joinBodies(bodies, entry.sessionId) };
};
