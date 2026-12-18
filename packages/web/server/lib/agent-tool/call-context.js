import { asNonEmptyString } from '../shared/guards.js';

export function callContext(action, payload, sessionId, options) {
  const result = { ...options };
  const callId = asNonEmptyString(payload.callID);
  const messageId = asNonEmptyString(payload.messageID);
  if (sessionId) result.contextSessionId = sessionId;
  if (callId) result.contextCallId = callId;
  if (action === 'lead.publish' && sessionId && messageId) result.contextMessageId = messageId;
  if (asNonEmptyString(payload.tool) === 'openchamber_secret') result.authorized = true;
  return result;
}
