import { useI18n } from '@/lib/i18n';
import { useLeadStrings } from '@/sync/session-lead';
import { useSessionUIStore } from '@/sync/session-ui-store';

export function useDraftHeading(projectLabel: string | null): string {
  const { t } = useI18n();
  const leadStrings = useLeadStrings();
  const lead = useSessionUIStore((state) => state.newSessionDraft.lead === true);
  if (lead) {
    return projectLabel
      ? leadStrings['chat.emptyState.leadDraftTitleWithProject'].replace('{project}', projectLabel)
      : leadStrings['chat.emptyState.leadDraftTitle'];
  }
  return projectLabel
    ? t('chat.emptyState.draftTitleWithProject', { project: projectLabel })
    : t('chat.emptyState.draftTitle');
}
