import React from 'react';
import type { PermissionReply, PermissionRequest } from '@/types/permission';
import { useChatColumnActions, useChatSessionSelection } from './chatColumnSession';
import { useSessions } from '@/sync/sync-context';
import * as sessionActions from '@/sync/session-actions';
import { canSavePermission } from './permissionSummary';
import { eventMatchesShortcut, getEffectiveShortcutCombo, shortcutRegistry, type ShortcutActionId } from '@/lib/shortcuts';
import { useUIStore } from '@/stores/useUIStore';
import { isIMECompositionEvent } from '@/lib/ime';
import { hasActiveSelectionToolbar } from '@/lib/addSelectionToChat';

type ColumnKind = 'main' | 'pinned';

// Newest pending card of a chat owns that chat's keyboard; older cards wait
// their turn. With a chat pinned in the side panel, each chat answers only the
// keys pressed inside it (anywhere else counts as the main chat).
const activePermissionCards: Array<{
  id: string;
  sessionId: string;
  column: ColumnKind;
  actionsRef: React.RefObject<HTMLDivElement | null>;
}> = [];

const columnOfEvent = (event: KeyboardEvent): ColumnKind => (
  event.target instanceof Element && event.target.closest('[data-chat-column="pinned"]') ? 'pinned' : 'main'
);

/**
 * The reply a key press gives. "Always" needs something to save. Bindings are
 * single chords matched here, in the capture phase, because the composer would
 * otherwise take the default Alt+Enter as a new line.
 */
export const permissionShortcutReply = (
  event: KeyboardEvent,
  canSave: boolean,
  overrides?: Record<string, string>,
): PermissionReply | null => {
  if (event.defaultPrevented || event.repeat || isIMECompositionEvent(event)) return null;
  const pressed = (actionId: ShortcutActionId) => (
    eventMatchesShortcut(event, getEffectiveShortcutCombo(actionId, overrides))
  );
  if (pressed('permission_allow_once')) return 'once';
  if (pressed('permission_deny')) return 'reject';
  return canSave && pressed('permission_allow_always') ? 'always' : null;
};

/** The request was raised by a child of the session the user is looking at. */
export const usePermissionFromSubagent = (permission: PermissionRequest): boolean => {
  const { sessionId: currentSessionId, directory: currentSessionDirectory } = useChatSessionSelection();
  const sessions = useSessions(currentSessionDirectory ?? undefined);
  return React.useMemo(() => {
    if (!currentSessionId || permission.sessionID === currentSessionId) return false;
    const sourceSession = sessions.find((session) => session.id === permission.sessionID);
    return Boolean(sourceSession?.parentID && sourceSession.parentID === currentSessionId);
  }, [permission.sessionID, currentSessionId, sessions]);
};

/**
 * Replies to one request and owns its keyboard shortcuts while it is the
 * newest pending one (see `permissionShortcutReply`). Shared by the inline
 * card and the dock.
 */
export const usePermissionResponse = (
  permission: PermissionRequest,
  onResponse?: (response: PermissionReply) => void,
) => {
  const column: ColumnKind = useChatColumnActions().pinned ? 'pinned' : 'main';
  const [isResponding, setIsResponding] = React.useState(false);
  const [hasResponded, setHasResponded] = React.useState(false);
  const [denyReason, setDenyReason] = React.useState('');
  const actionsRef = React.useRef<HTMLDivElement>(null);
  const respondToPermission = sessionActions.respondToPermission;
  const canSave = canSavePermission(permission.save);
  const respondingRef = React.useRef(false);

  const respond = React.useCallback(async (response: PermissionReply) => {
    if (respondingRef.current) return;
    respondingRef.current = true;
    setIsResponding(true);
    try {
      await respondToPermission(permission.sessionID, permission.id, response, undefined, response === 'reject' ? denyReason : undefined);
      setDenyReason('');
      setHasResponded(true);
      onResponse?.(response);
    } catch (error) {
      respondingRef.current = false;
      console.error('[PermissionCard] Failed to respond to permission:', error);
    } finally {
      setIsResponding(false);
    }
  }, [denyReason, onResponse, permission.id, permission.sessionID, respondToPermission]);

  const respondRef = React.useRef(respond);
  respondRef.current = respond;

  React.useEffect(() => {
    if (hasResponded) return;
    const card = { id: permission.id, sessionId: permission.sessionID, column, actionsRef };
    activePermissionCards.push(card);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.matches('[data-permission-deny-reason]')) return;
      if (respondingRef.current || shortcutRegistry.isSuspended() || hasActiveSelectionToolbar()) return;
      const target = columnOfEvent(event);
      let owner: typeof card | undefined;
      let focused: typeof card | undefined;
      for (const entry of activePermissionCards) {
        if (entry.column !== target) continue;
        owner = entry;
        if (event.target instanceof Element && entry.actionsRef.current?.contains(event.target)) focused = entry;
      }
      if (focused && owner && focused.id === owner.id && focused.sessionId === owner.sessionId) owner = focused;
      if (owner !== card) return;
      const response = permissionShortcutReply(event, canSave, useUIStore.getState().shortcutOverrides);
      if (!response) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void respondRef.current(response);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      const index = activePermissionCards.lastIndexOf(card);
      if (index !== -1) activePermissionCards.splice(index, 1);
    };
  }, [canSave, column, hasResponded, permission.id, permission.sessionID]);

  return { isResponding, hasResponded, respond, denyReason, setDenyReason, actionsRef };
};
