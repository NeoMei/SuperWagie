import { getSyncMessages, getSyncParts } from '@/sync/sync-refs';
import { sessionArtifactsInText } from '@/lib/guests/sessionArtifacts';

const OUTPUT_FOLDER_SEGMENT = /\/(?:交付|导出)\//;

/**
 * Deliverable file paths the assistant named in this session, ordered from
 * newest assistant message to oldest. Within a single message, paths under
 * `交付/` or `导出/` outrank previews or bare filenames.
 */
export const latestArtifactPaths = (sessionId: string, directory: string): string[] => {
  const messages = getSyncMessages(sessionId, directory);
  const results: string[] = [];
  const seen = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== 'assistant') continue;
    const outputPaths: string[] = [];
    const otherPaths: string[] = [];
    const inMessage = new Set<string>();
    for (const part of getSyncParts(message.id, directory)) {
      const texts: string[] = [];
      if (part.type === 'text') texts.push(part.text.slice(0, 20_000));
      else if (part.type === 'file') texts.push(part.filename ?? '', part.url);
      for (const text of texts) {
        for (const artifact of sessionArtifactsInText(text, directory)) {
          if (inMessage.has(artifact.path)) continue;
          inMessage.add(artifact.path);
          if (OUTPUT_FOLDER_SEGMENT.test(artifact.path)) outputPaths.push(artifact.path);
          else otherPaths.push(artifact.path);
        }
      }
    }
    for (const path of [...outputPaths, ...otherPaths]) {
      if (seen.has(path)) continue;
      seen.add(path);
      results.push(path);
    }
  }
  return results;
};

/**
 * The final file path the assistant named, preferring its newest answer. This
 * is the same source the workbench uses; a 作品 shortcut should not land on the
 * project folder when the conversation already names the file.
 */
export const latestArtifactPath = (sessionId: string, directory: string): string | null =>
  latestArtifactPaths(sessionId, directory)[0] ?? null;
