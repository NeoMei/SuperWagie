import React from 'react';

import { importWithChunkRecovery } from '@/lib/chunkLoadRecovery';
import { replyBlockFences } from './taggedBlocks';

type ReplyBlocksReader = (text: string) => string;

const loadBlocks = async (): Promise<ReplyBlocksReader> => {
  const { parseUiBlock } = await import('./catalog');
  return (text: string) => replyBlockFences(text, (source) => parseUiBlock(source, true, true).kind === 'ready');
};

export function useLeadReplyBlocks(needed: boolean): ReplyBlocksReader | undefined {
  const [reader, setReader] = React.useState<ReplyBlocksReader | null>(null);
  React.useEffect(() => {
    if (!needed || reader) return;
    let cancelled = false;
    void importWithChunkRecovery(loadBlocks).then(
      (loaded) => {
        if (!cancelled) setReader(() => loaded);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [needed, reader]);
  return needed ? (reader ?? undefined) : undefined;
}
