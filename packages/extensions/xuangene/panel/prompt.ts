// The first prompt is an entry point, not the protocol: its whole job is to
// point the agent at the issue. It carries the task's identity, the one command
// that reads it, and the instruction to stop rather than guess when that fails.
export type FirstPromptInput = {
  /** From `task claim`, never from `taskId`: `issue get` only knows issue ids. */
  issueId: string | null;
  issueNumber: string | null;
  issueTitle: string;
  nodeName: string | null;
};

export const firstPrompt = (input: FirstPromptInput): string | null => {
  const issueId = input.issueId?.trim() ?? '';
  if (!issueId) return null;
  const heading = input.issueNumber ? `#${input.issueNumber} ${input.issueTitle}` : input.issueTitle || issueId;
  const lines = [
    `璇玑协作任务 ${heading}`.trim(),
  ];
  if (input.nodeName) lines.push(`来自节点 ${input.nodeName}`);
  lines.push(
    '',
    `请先执行 \`xuangene issue get ${issueId}\` 读取这个任务的完整内容，再开始工作。`,
    '如果读不到，请停下，把命令的原始错误原样报告给我，不要凭标题猜测任务内容。',
  );
  return lines.join('\n');
};
