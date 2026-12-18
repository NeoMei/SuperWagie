import React from 'react';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useLeadView } from '@/hooks/useLeadView';
import { shownMobileWorkspaceTabs, type MobileWorkspaceTab } from '@/lib/mobileWorkspaceTabs';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

function shownTabs() {
  const { mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs } = useUIStore.getState();
  return shownMobileWorkspaceTabs(mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs);
}

export function useMobileWorkspaceTab(setOpen: (open: boolean) => void) {
  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const directory = useEffectiveDirectory();
  const { key } = useLeadView(sessionId, directory);
  const lead = Boolean(key && directory);
  const [workspaceTab, setWorkspaceTab] = React.useState<MobileWorkspaceTab>(() => shownTabs()[0]);
  const openWorkspace = React.useCallback(() => {
    const shown = shownTabs();
    setWorkspaceTab((tab) => (
      shown.some((id) => id === tab) || (tab === 'lead' && lead)
        ? tab : shown[0]
    ));
    setOpen(true);
  }, [lead, setOpen]);
  React.useEffect(() => {
    if (workspaceTab === 'lead' && !lead) {
      setWorkspaceTab(shownTabs()[0]);
    }
  }, [lead, workspaceTab]);
  return { workspaceTab, setWorkspaceTab, openWorkspace, lead };
}
