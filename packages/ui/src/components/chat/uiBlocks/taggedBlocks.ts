const OPEN_TAG = '<openui-lang>';
const CLOSE_TAG = '</openui-lang>';
const OPEN_LINE = /^ {0,3}<openui-lang>/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// A fence named after the library instead of its language.
const SHORT_FENCE = /^( {0,3}(?:`{3,}|~{3,}))[ \t]*openui[ \t\r]*$/;
const UI_PROGRAM = /root[ \t]*=[ \t]*Stack[ \t]*\(/;
const BARE_OPENER = /^ {0,3}(?:`{3,}|~{3,})[ \t\r]*$/m;

type ProgramCheck = (source: string) => boolean;
let programCheck: ProgramCheck | null = null;

/** Loads the UI-block parser in the background and keeps it, so the first real block parses at once. */
export const loadProgramCheck = (): Promise<ProgramCheck> => programCheck
  ? Promise.resolve(programCheck)
  : import('./catalog').then(({ parseUiBlock }) => {
    programCheck = (source) => parseUiBlock(source, true).kind === 'ready';
    return programCheck;
  });

/** Whether a streaming text already looks like a bare-fenced UI program, so the parser should load ahead of it. */
export const needsProgramCheck = (text: string): boolean => !programCheck && BARE_OPENER.test(text) && UI_PROGRAM.test(text);

/**
 * Turns the ways models mislabel a UI block into an `openui-lang` fence; the
 * program inside is fine in both.
 *
 * - `<openui-lang>…</openui-lang>`: weaker models read the guidance inside XML
 *   context tags and wrap a block in a tag of the same shape. A tag opens only
 *   at the start of a line outside code fences, so a sample of the tag in code
 *   stays text. An unclosed tag becomes an unclosed fence, which draws as a
 *   streaming block.
 * - A fence opened as `openui`, the library's name.
 */
export function fenceUiBlocks(text: string): string {
  if (!text.includes('openui')) return text;
  const out: string[] = [];
  let outerFence: string | null = null;
  let inTag = false;

  const takeBody = (line: string) => {
    const close = line.indexOf(CLOSE_TAG);
    if (close < 0) {
      out.push(line);
      return;
    }
    const body = line.slice(0, close);
    const after = line.slice(close + CLOSE_TAG.length).trim();
    if (body.trim()) out.push(body);
    out.push('```');
    if (after) out.push(after);
    inTag = false;
  };

  for (const line of text.split('\n')) {
    if (inTag) {
      takeBody(line);
      continue;
    }
    const fence = FENCE.exec(line)?.[1];
    if (outerFence) {
      if (fence && fence[0] === outerFence[0] && fence.length >= outerFence.length && !line.trim().slice(fence.length)) outerFence = null;
      out.push(line);
      continue;
    }
    if (fence) {
      outerFence = fence;
      const short = SHORT_FENCE.exec(line);
      out.push(short ? `${short[1]}openui-lang` : line);
      continue;
    }
    if (!OPEN_LINE.test(line)) {
      out.push(line);
      continue;
    }
    out.push('```openui-lang');
    inTag = true;
    const rest = line.slice(line.indexOf(OPEN_TAG) + OPEN_TAG.length);
    if (rest.trim()) takeBody(rest);
  }
  return out.join('\n');
}
