/**
 * The 66px inline preview of a task description. The source is platform
 * markdown, but the panel is hand-built DOM and does not ship a renderer: strip
 * line-leading markers and paired inline ones, keep the text, and show the
 * first few lines. The full text still goes to the host's detail dialog.
 */
const FENCE = /^\s*```/;
const HEADING = /^\s*#{1,6}\s+/;
const QUOTE = /^\s*>\s?/;
const BULLET = /^\s*[-*+]\s+/;
const NUMBERED = /^\s*\d+[.)]\s+/;

const stripPaired = (line: string): string => line
  .replace(/\*\*([^*]+)\*\*/g, '$1')
  .replace(/`([^`]+)`/g, '$1');

export const previewText = (text: string, maxLines = 4): string => {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (FENCE.test(raw)) continue;
    const line = stripPaired(raw.replace(HEADING, '').replace(QUOTE, '').replace(BULLET, '').replace(NUMBERED, ''));
    if (line.trim() === '') {
      if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
      continue;
    }
    lines.push(line);
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(0, maxLines).join('\n');
};
