import type { CustomRendererProps } from 'streamdown';
import { replyUiBlockProgram } from '../uiBlocks/taggedBlocks';
import { useReplyUiBlockComponent } from '../uiBlocks/useUiBlockComponent';
import { useMarkdownPresentation } from './MarkdownPresentationContext';

/**
 * `openui-lang` fences of an assistant reply. The block and the answer it
 * collects load with the first one (`ReplyUiBlock`); until then, or when
 * loading failed, the fence shows as code.
 */
export function MarkdownUiBlock({ code, isIncomplete, meta }: CustomRendererProps) {
  const { settledReply, directory } = useMarkdownPresentation();
  const ReplyUiBlock = useReplyUiBlockComponent();
  const program = replyUiBlockProgram(code, meta);
  if (!ReplyUiBlock) return <pre dir="ltr"><code>{program}</code></pre>;
  return <ReplyUiBlock code={program} originalSource={code} complete={!isIncomplete} reply={settledReply} directory={directory ?? ''} />;
}
