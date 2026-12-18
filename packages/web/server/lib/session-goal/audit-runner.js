import { isString } from '../shared/guards.js';
import {
  buildJevAuditRequest,
  buildSmallModelAuditPrompt,
  decideProgress,
  readJevAnswers,
  readSmallModelAnswers,
} from './audit.js';

export const createGoalAudit = ({
  classifierEndpoint,
  getAuditTimeoutMs,
  getChecker,
  getSmallModelService,
  jev,
}) => {
  const resolveAuditEndpoint = async (signal) => {
    if (signal.aborted) return null;
    let onAbort;
    const cancelled = new Promise((resolve) => {
      onAbort = () => resolve(null);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([classifierEndpoint(), cancelled]);
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  };

  const checkWithJev = async ({ objective, answer, sessionId, remaining, signal }) => {
    try {
      const endpoint = await resolveAuditEndpoint(signal);
      const timeoutMs = remaining();
      if (!endpoint || !jev || signal.aborted || timeoutMs === 0) return null;
      const { answers } = await jev.ask(buildJevAuditRequest({ objective, answer }), endpoint, { timeoutMs, signal });
      if (signal.aborted) return null;
      const scores = readJevAnswers(answers);
      if (!scores) {
        console.warn('[session-goal] progress check: Jev left a question unanswered', { sessionId });
        return null;
      }
      return { scores, evaluationProviderID: '', evaluationModelID: endpoint.model };
    } catch (error) {
      if (!signal.aborted) console.warn('[session-goal] progress check: Jev failed:', error?.message || error);
      return null;
    }
  };

  const checkWithSmallModel = async ({ objective, answer, directory, lastAssistantInfo, remaining, signal }) => {
    let service;
    try {
      service = await getSmallModelService();
    } catch {
      return null;
    }
    try {
      const timeoutMs = remaining();
      if (signal.aborted || timeoutMs === 0) return null;
      const generated = await service.generateSmallModelText({
        // Background feature: conversation content stays on the session's own
        // provider unless the user explicitly picked a small model (settings
        // override / opencode config); naming the provider is what keeps it.
        prompt: buildSmallModelAuditPrompt({ objective, answer }),
        directory,
        signal,
        timeoutMs,
        sessionID: isString(lastAssistantInfo?.sessionID) ? lastAssistantInfo.sessionID : undefined,
        preferredProviderID: isString(lastAssistantInfo?.providerID) ? lastAssistantInfo.providerID : undefined,
        preferredModelID: isString(lastAssistantInfo?.modelID) ? lastAssistantInfo.modelID : undefined,
      });
      if (signal.aborted) return null;
      const scores = readSmallModelAnswers(generated?.text);
      if (!scores) {
        console.warn('[session-goal] progress check: small model reply is not the asked-for JSON', {
          sessionId: lastAssistantInfo?.sessionID ?? null,
          provider: generated?.providerID ?? null,
          model: generated?.modelID ?? null,
          outputChars: String(generated?.text ?? '').length,
        });
        return null;
      }
      return { scores, evaluationProviderID: generated.providerID, evaluationModelID: generated.modelID };
    } catch (error) {
      // No authenticated small model (404) or a transient failure.
      if (!signal.aborted && Number(error?.statusCode) !== 404) {
        console.warn('[session-goal] progress check: small model failed:', error?.message || error);
      }
      return null;
    }
  };

  return async ({ objective, assistantText, directory, lastAssistantInfo, lifecycle }) => {
    const timeoutMs = getAuditTimeoutMs();
    const deadline = timeoutMs === undefined ? undefined : performance.now() + timeoutMs;
    const remaining = () => (deadline === undefined ? undefined : Math.max(0, Math.ceil(deadline - performance.now())));
    const budget = new AbortController();
    const signal = AbortSignal.any([lifecycle, budget.signal]);
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => budget.abort(), timeoutMs);
    timer?.unref?.();
    const input = { objective, answer: assistantText };
    const sessionId = lastAssistantInfo?.sessionID ?? null;
    try {
      let checked = getChecker() === 'classifier' ? await checkWithJev({ ...input, sessionId, remaining, signal }) : null;
      if (!checked && !signal.aborted && remaining() !== 0) {
        checked = await checkWithSmallModel({ ...input, directory, lastAssistantInfo, remaining, signal });
      }
      if (!checked || signal.aborted || remaining() === 0) return null;
      const verdict = decideProgress(checked.scores);
      console.log('[session-goal:diagnostic] progress check', {
        sessionId,
        model: checked.evaluationModelID || null,
        scores: checked.scores,
        verdict,
      });
      return { verdict, evaluationProviderID: checked.evaluationProviderID, evaluationModelID: checked.evaluationModelID };
    } finally {
      clearTimeout(timer);
    }
  };
};
