const ANSWER_CHAR_LIMIT = 50_000;
const DISPATCH_RESULT_SOURCE = 'openchamber-session';

const ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export const createMessageId = (now) => {
  const time = (BigInt(now) * 0x1000n + BigInt(Math.floor(Math.random() * 0x1000))).toString(16).padStart(12, '0').slice(-12);
  let random = '';
  for (let index = 0; index < 14; index += 1) random += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  return `msg_${time}${random}`;
};

export const escapeAttribute = (value) => value
  .replace(/&/g, '&amp;')
  .replace(/"/g, '&quot;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const capAnswerText = (text, sessionId) => (
  text.length > ANSWER_CHAR_LIMIT
    ? `${text.slice(0, ANSWER_CHAR_LIMIT)}\n\n[Cut at ${ANSWER_CHAR_LIMIT} characters; read the rest with session.messages for ${sessionId}.]`
    : text
);

const outcomeBody = ({ state, text, errorMessage }, sessionId) => {
  const answer = capAnswerText(text, sessionId);
  if (state === 'completed') return answer || 'The session finished without a text reply.';
  if (state === 'error') {
    const failure = errorMessage ? `The session failed: ${errorMessage}` : 'The session failed.';
    return answer ? `${failure}\n\nIts last reply:\n${answer}` : failure;
  }
  const stopped = 'The session was stopped before it finished.';
  return answer ? `${stopped}\n\nIts last reply:\n${answer}` : stopped;
};

const ENVELOPE = /^<openchamber-session\b[^>]*>\n([\s\S]*)\n<\/openchamber-session>$/;

export const dispatchResultBody = (text) => ENVELOPE.exec(text)?.[1] ?? text;

export const buildDispatchResultMessage = ({
  sessionId,
  title,
  outcome,
  body = outcomeBody(outcome, sessionId),
  status,
  origin,
  chosenByAuto,
  wakesLead,
}) => {
  const label = title || 'Dispatched session';
  const machine = origin ? ` machine="${escapeAttribute(origin.name)}"` : '';
  const attributes = `sessionID="${escapeAttribute(sessionId)}" state="${outcome.state}"${status ? ` status="${status}"` : ''} title="${escapeAttribute(label)}"${machine}`;
  const metadata = { source: DISPATCH_RESULT_SOURCE, sessionID: sessionId, state: outcome.state };
  if (status) metadata.status = status;
  if (title) metadata.title = title;
  if (origin) metadata.origin = origin;
  if (chosenByAuto) metadata.chosenByAuto = true;
  if (wakesLead) metadata.wakesLead = true;
  return {
    text: `<openchamber-session ${attributes}>\n${body}\n</openchamber-session>`,
    description: label,
    metadata,
  };
};
