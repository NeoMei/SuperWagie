import { OPERATOR_CHILD_KIND } from '../session-lineage.js';

const REPORT_TOOL = 'openchamber_report';
const OPERATOR_CHILD_NOTE_SOURCE = 'openchamber-operator-child';

export const OPERATOR_CHILD_RULES = [
  ...['question', 'openchamber_secret'].map((action) => ({ action, resource: '*', effect: 'deny' })),
  { action: REPORT_TOOL, resource: '*', effect: 'allow' },
];

const OPERATOR_CHILD_STATUS_NOTE = [
  `End every turn by calling ${REPORT_TOOL}. With result delivery active, the owner may batch routine results. Decisions and failures bypass batching.`,
  '- done: what was done and the proof that it works.',
  '- waiting: only when something you started will wake you (a background shell command, a subagent, wait.start). Name it and say how many minutes it should take.',
  '- needs-decision: put the question in plain text in the report. With result delivery active, the report can wake the parent agent when your turn ends so it can reply.',
  '- failed: what stopped you.',
  'Keep the report brief and to the point; put full details in your answer.',
  'A dev server or another process you keep for later is not something you wait for. Report your status while it runs and stop it when you no longer need it.',
].join('\n');

const OPERATOR_CHILD_NOTE = [
  'The user does not interact with this session. Your parent agent started it as part of its own work and can reply with a follow-up message.',
  `When you need a decision to proceed, ask your parent agent. Put the question in plain text in your answer, call ${REPORT_TOOL} with state "needs-decision" and the question, then end your turn. Do not use tools that wait for an answer, and do not draw openui-lang blocks with buttons or choices.`,
  'When an action is refused, do not get it done another way: say in your answer what was refused and why the work needs it.',
  'What you start must wake you: run a long command as a background command of your shell tool, or use wait.start. A process you detach yourself (nohup, &, tmux) wakes nobody when it ends.',
  OPERATOR_CHILD_STATUS_NOTE,
].join('\n\n');

export const withoutOperatorChildRules = (permissions) => {
  const rules = Array.isArray(permissions) ? permissions : [];
  return rules.filter((rule) => !OPERATOR_CHILD_RULES.some((own) => (
    rule?.action === own.action && rule?.resource === own.resource && rule?.effect === own.effect
  )));
};

export const operatorChildMetadata = (parentSessionId) => ({ kind: OPERATOR_CHILD_KIND, parentID: parentSessionId });

export const admitOperatorChildNote = async (client, sessionID, parentSessionId) => {
  try {
    await client.session.synthetic({
      sessionID,
      text: OPERATOR_CHILD_NOTE,
      description: "Part of another session's work",
      metadata: { source: OPERATOR_CHILD_NOTE_SOURCE, parentSessionID: parentSessionId },
      resume: false,
    });
  } catch (error) {
    console.warn(`[OpenChamberSessions] could not tell ${sessionID} that the user does not interact with it:`, error?.message ?? error);
  }
};
