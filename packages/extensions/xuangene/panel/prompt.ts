// The first prompt is an entry point, not the protocol: its whole job is to
// point the agent at the issue. It carries the task's identity, the one command
// that reads it, and the instruction to stop rather than guess when that fails.
export type FirstPromptInput = {
  /** From `task claim`, never from `taskId`: `issue get` only knows issue ids. */
  issueId: string | null;
  issueNumber: string | null;
  issueTitle: string;
  nodeName: string | null;
  /**
   * The workspace the task belongs to. The agent runs in the OpenCode server
   * process, which has no `XUANGENE_WORKSPACE_ID`, so the CLI would fall back to
   * the user's default workspace and 404 on everything else. Absent/null keeps
   * the prompt byte-identical to the old one (the old-CLI fallback path).
   */
  workspaceId?: string | null;
};

export const firstPrompt = (input: FirstPromptInput): string | null => {
  const issueId = input.issueId?.trim() ?? '';
  if (!issueId) return null;
  const workspaceId = input.workspaceId?.trim() ?? '';
  const heading = input.issueNumber ? `#${input.issueNumber} ${input.issueTitle}` : input.issueTitle || issueId;
  const lines = [
    `璇玑协作任务 ${heading}`.trim(),
  ];
  if (input.nodeName) lines.push(`来自节点 ${input.nodeName}`);
  lines.push(
    '',
    `请先执行 \`xuangene issue get ${issueId}${workspaceId ? ` --workspace-id ${workspaceId}` : ''}\` 读取这个任务的完整内容，再开始工作。`,
    '如果读不到，请停下，把命令的原始错误原样报告给我，不要凭标题猜测任务内容。',
  );
  if (workspaceId) {
    lines.push(`本任务属于工作区 ${workspaceId}，本会话里所有 xuangene 命令都要带 --workspace-id ${workspaceId}。`);
  }
  return lines.join('\n');
};

export type ReworkPromptInput = FirstPromptInput & {
  /** The round the platform put the task on; only > 1 means it came back. */
  attempt: number | null;
  /** Already one line, at most 80 characters, possibly empty. Used verbatim. */
  reworkReason: string | null;
};

/**
 * The resumed session keeps its earlier conversation; what it lacks is this
 * round. The prompt names the round and the reason before the issue read, so
 * the agent knows why it is working the task again. The reason is the
 * platform's own text: no client-side truncation or line handling.
 */
export const reworkPrompt = (input: ReworkPromptInput): string | null => {
  const base = firstPrompt(input);
  if (!base) return null;
  const lines: string[] = [];
  if (input.attempt !== null && input.attempt > 1) lines.push(`这是第 ${input.attempt} 轮返工。`);
  const reason = input.reworkReason?.trim() ?? '';
  if (reason) lines.push(`上次打回的原因：${reason}`);
  if (lines.length === 0) return base;
  const [heading, ...rest] = base.split('\n');
  return [heading, ...lines, ...rest].join('\n');
};
