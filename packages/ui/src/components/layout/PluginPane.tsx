import { GuestResultCards } from './GuestResultCards';
import { runCreationApprovalRequest } from '@/lib/guests/creation-approval';
import { subscribePlatformAccountState } from '@/lib/platformAccount';
import type { GuestResultCardsRequest } from '@openchamber/sdk';
import { localizeBuiltInGuest } from '@/lib/guests/built-in-copy';
import React from 'react';
import {
  HostRequestError,
  OPENCHAMBER_SDK_CHANNEL,
  OPENCHAMBER_SDK_API_VERSION,
  EMPTY_GUEST_CONNECTION,
  GUEST_REQUEST_TIMEOUT_MS,
  GUEST_POPOVER_HEIGHT_MIN,
  GUEST_POPOVER_HEIGHT_MAX,
  guestFileScope,
  type AttachIssueRequest,
  type GuestHostSurface,
  type GuestItem,
  type GuestPopoverClosedEvent,
  type GuestPopoverContext,
  type GuestPopoverRequest,
  type HostReadyContext,
  type ResolveResultPayload,
} from '@openchamber/sdk';
import { guestMessageSchema } from '@openchamber/sdk/schemas';

import { useThemeSystem } from '@/contexts/useThemeSystem';
import { getReadableThemeColors } from '@/lib/theme/readableColors';
import { ChatSurfaceContext } from '@/components/chat/chatSurfaceContextValue';
import { useChatColumnSession } from '@/components/chat/chatColumnSession';
import { resolveEffectiveDirectory, useEffectiveDirectory, useVisibleDirectory } from '@/hooks/useEffectiveDirectory';
import { useDraftSpaceTarget } from '@/lib/spaces/useDraftSpaceTarget';
import { panelContentDirectory } from '@/lib/spaces/space-creation-requests';
import { spaceIdOfDirectory } from '@/lib/spaces/space-route';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import {
  answerGuestMessage,
  buildConnectionMessage,
  buildDirectoryMessage,
  buildOpenTaskMessage,
  buildItemMessage,
  buildReadyMessage,
  buildResolveMessage,
  buildGenerateLateMessage,
  buildSessionLifecycleMessage,
  buildSessionMessage,
  buildSettingsMessage,
  guestSessionLifecyclePhase,
  guestSessionModelId,
  toGuestSessionSnapshot,
} from '@/lib/guests/host-bridge';
import { isPersistentGuestBadge, useGuestBadgeStore } from '@/lib/guests/badge-store';
import { canAdvertiseDirectoryPicker, guestMay, isGuestActive, NOT_GRANTED_MESSAGE } from '@/lib/guests/capabilities';
import { guestOpenCodePluginEffects, pushGuestOpenCodePluginOptions } from '@/lib/guests/opencode-plugin-effects';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { guestFileOperation } from '@/lib/guests/files';
import { guestGenerate } from '@/lib/guests/generate';
import { guestNotifyEffect } from '@/lib/guests/notify';
import { guestGenerateResults, lateGenerateResult, type GenerateOwner } from '@/lib/guests/generate-results';
import { useConfigStore } from '@/stores/useConfigStore';
import { useGuestPreviewStore } from '@/stores/useGuestPreviewStore';
import { openGuestCommit, readCurrentBranch } from '@/lib/guests/open-commit';
import { resolveOpenFileTarget } from '@/lib/guests/openFileTarget';
import { openGuestSurface } from '@/lib/guests/open-surface';
import { openGuestUrl } from '@/lib/guests/open-url';
import { openXuangenePlatformUrl } from '@/lib/guests/xuangene/workspaceStore';
import { openGuestWalkthrough, readWalkthroughRepository, supportsGuestWalkthrough } from '@/lib/guests/open-walkthrough';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { sessionEvents } from '@/lib/sessionEvents';
import { canRequestNativeDirectoryAccess, isVSCodeRuntime, requestDirectoryAccess } from '@/lib/desktop';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { providersWithVisibleModels } from '@/lib/models/visible-models';
import { XUANGENE_GUEST_ID } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { revealXuangeneSession } from '@/components/session/sidebar/xuangene/revealSession';
// The ClawMessenger start card's "Start" calls openUrl with a workspace URL;
// the host recognizes that URL and switches this panel slot to the webview.
const CLAW_GUEST_ID = 'openchamber-builtin-clawmessenger';
const CLAW_WORKSPACE_HOST = 'agentsbb.quukk.com';
const isClawWorkspaceUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.hostname === CLAW_WORKSPACE_HOST) return true;
    const path = parsed.pathname.replace(/\/+$/, '');
    return path === '/api/auth/benma/assert' || path === '/api/auth/unihub/start';
  } catch {
    return false;
  }
};
import { subscribeOpenTaskIntent, takeOpenTaskIntent } from '@/lib/guests/xuangene/openTaskIntent';
import { useXuangeneTaskDetailStore } from '@/lib/guests/xuangene/taskDetailStore';
import { useXuangeneLogDialogStore } from '@/lib/guests/xuangene/logDialogStore';
import { registerGuestResolver, type GuestResolveOutcome } from '@/lib/guests/resolve';
import type { GuestBackgroundAction } from '@/lib/guests/run-action';
import { useGuestFrameUrl } from '@/lib/guests/useGuestFrameUrl';
import { useGuestFrameShell } from './guestFrameShell';
import { useGuestItemStore } from '@/lib/guests/item-store';
import { isGuestFileMessage, type GuestFileChannel } from '@/lib/guests/file-editor-channel';
import { canUseGuestPageDirtyGuard } from '@/lib/guests/ready-features';
import { useGuestPageDirtyToken } from '@/hooks/useGuestPageDirtyToken';
import { isXiashuoOneShotLoginUrl } from '@/lib/xiashuoUrls';
import { fetchHostLinearIssueGet } from '@/lib/guests/host-linear-request';
import { loadGuestServiceStatus, proxyPanelServiceRequest } from '@/lib/guests/service';
import { getSurfaceViewerId } from '@/lib/guests/surface-viewers';
import {
  AUTHORIZATION_POLL_MS,
  AUTHORIZATION_WATCH_MS,
  disconnectGuestOauth,
  guestAuthorizationCompleted,
  proxyGuestRequest,
  startGuestOauth,
} from '@/lib/guests/oauth';
import { useGuestOauthStore } from '@/lib/guests/oauth-store';
import { linkGuestSession, promptGuestSession, startGuestSession } from '@/lib/guests/start-session';
import { promptExistingSession } from '@/lib/guests/session-prompt';
import { useGuestsStore } from '@/lib/guests/store';
import { useUIStore } from '@/stores/useUIStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { CREATION_GUEST_ID, creationIntentFromWorkUrl, isCreationIntent } from '@/lib/creation';
import { readGuestWorkspace, observeGuestWorkspace, openGuestSession } from '@/lib/guests/workspace';
import { observeGuestShells, readGuestShellOutput } from '@/lib/guests/shells';
import { observeGuestSessionActivities } from '@/lib/guests/session-activities';
import { guestWorkflowEffects } from '@/lib/guests/workflows-effects';
import { guestStorageOperation } from '@/lib/guests/storage';
import { getGuestPopoverController, guestPopoverOwnerBlocked, positionGuestPopover, type GuestPopoverActivation, type GuestPopoverPosition } from '@/lib/guests/popovers';
import { createGuestStatusControls, type GuestStatusControlBinding } from '@/lib/guests/status-controls';
import { showGuestToast } from '@/lib/guests/toast';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { openExternalUrl } from '@/lib/url';
import { cn } from '@/lib/utils';
import { closeGuestTabsEverywhere } from '@/lib/guests/tabs';
import { pluginIdFromMode, type PluginContextPanelMode } from '@/lib/surfaces/modes';
import { useInputStore } from '@/sync/input-store';
import { useBackgroundShellsStore } from '@/sync/background-shells';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { opencodeClient } from '@/lib/opencode/client';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSession, useSessionStatus } from '@/sync/sync-context';
import { GuestPopover } from './GuestPopover';
import { DockedPanelSurfaceContext, usePageColors } from '@/hooks/usePageColors';

type PluginPaneProps = {
  mode: PluginContextPanelMode;
  surface?: GuestHostSurface;
  /** A hash intent for a page surface, so the page opens on the requested entry. */
  pageIntent?: string | null;
  /**
   * The item this surface was opened for (`ready.item`). The dialog passes
   * it explicitly; the rail pane takes it from `useGuestItemStore` when this
   * prop is left undefined.
   */
  item?: GuestItem | null;
  /**
   * Mounted off-screen to answer a command or action: never takes a parked
   * item and never clears the badge, because the user did not open it.
   */
  headless?: boolean;
  backgroundAction?: GuestBackgroundAction;
  onDismiss?: () => void;
  onAttach?: (issue: AttachIssueRequest) => void;
  onSessionStarted?: () => void;
  /** The guest asked for this content height (`setHeight`). The Work Status section sizes its frame from it. */
  onResize?: (height: number) => void;
  onStatusControls?: (binding: GuestStatusControlBinding | null) => void;
  /** The Work Status panel's own directory; null deliberately means no project. */
  statusDirectory?: string | null;
  /**
   * `surface="file"` only: the editor (`contributes.fileEditors[].id`) to load
   * and the channel that hands it the file. Required together.
   */
  fileEditor?: { editorId: string; channel: GuestFileChannel };
  /** An overlay child inherits its owner's actual directory, never the current selection. */
  pinnedDirectory?: string;
  /** Host-only context for a sandboxed popover child. */
  popover?: GuestPopoverContext;
  /** Captured by the owner; guest code cannot select an overlay entry or directory. */
  popoverHost?: { entry: string; directory: string; context: GuestPopoverContext; activation: GuestPopoverActivation; focus: boolean };
  /** Synchronous owner lifecycle authority for popover children. */
  isActive?: () => boolean;
  onPopoverClosed?: (event: GuestPopoverClosedEvent) => void;
  onPopoverActivity?: (active: boolean) => void;
};

const HOST_FONT_FALLBACK = '"SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
const HOST_MONO_FALLBACK = 'ui-monospace, "SFMono-Regular", "Menlo", "Cascadia Mono", "Segoe UI Mono", monospace';
const HOST_RADIUS_FALLBACK = '0.5625rem';

const readCssVar = (name: string, fallback: string): string => {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
};

export const PluginPane: React.FC<PluginPaneProps> = ({
  mode,
  surface = 'panel',
  pageIntent,
  item: itemProp,
  headless = false,
  backgroundAction,
  onDismiss,
  onAttach,
  onSessionStarted,
  onResize,
  onStatusControls,
  statusDirectory,
  fileEditor,
  pinnedDirectory,
  popover,
  popoverHost,
  isActive,
  onPopoverClosed,
  onPopoverActivity,
}) => {
  const { t, locale } = useI18n();
  const isMiniChat = React.useContext(ChatSurfaceContext) === 'mini-chat';
  const chatColumn = useChatColumnSession();
  const followsMainDirectory = !chatColumn && !popoverHost && pinnedDirectory === undefined && !backgroundAction
    && (surface !== 'status' || statusDirectory === undefined);
  const { currentTheme } = useThemeSystem();
  const effectiveDirectory = useEffectiveDirectory();
  const visibleDirectory = useVisibleDirectory();
  const contentDirectory = panelContentDirectory(useDraftSpaceTarget(), effectiveDirectory);
  const selectedSessionId = useSessionUIStore((state) => state.currentSessionId);
  const directory = popoverHost?.directory ?? pinnedDirectory ?? (backgroundAction ? backgroundAction.item.directory ?? ''
    : surface === 'status' && statusDirectory !== undefined ? statusDirectory ?? '' : effectiveDirectory);
  const statusContextKey = surface === 'status' ? directory : null;
  const currentSessionId = backgroundAction ? backgroundAction.item.sessionId : selectedSessionId;
  const session = useSession(currentSessionId, directory || undefined);
  const sessionStatus = useSessionStatus(currentSessionId ?? '', directory || undefined);
  const iframeRef = React.useRef<HTMLIFrameElement>(null);
  const [resultCards, setResultCards] = React.useState<(GuestResultCardsRequest & { sessionId: string | null }) | null>(null);
  const [activePopover, setActivePopover] = React.useState<{ request: GuestPopoverRequest; position: GuestPopoverPosition; entry: string; directory: string; activation: GuestPopoverActivation } | null>(null);
  const activePopoverRef = React.useRef<typeof activePopover>(null);
  const popoverCloseTimerRef = React.useRef<number | null>(null);
  const popoverAnchorActiveRef = React.useRef(false);
  const popoverOverlayActiveRef = React.useRef(false);
  const closeActivePopoverRef = React.useRef<(reason: GuestPopoverClosedEvent['reason']) => void>(() => {});
  const guestId = pluginIdFromMode(mode);
  const guest = useGuestsStore((state) => state.guests.find((entry) => entry.id === guestId) ?? null);
  const catalogStatus = useGuestsStore((state) => state.status);
  // Paused or not yet approved: the frame stays down and every effect refuses.
  const guestEnabled = guest ? isGuestActive(guest) : true;
  const oauthStatus = useGuestOauthStore((state) => state.byId[guestId]);
  const setOauthStatus = useGuestOauthStore((state) => state.setStatus);
  const refreshOauth = useGuestOauthStore((state) => state.refresh);
  // A chip click parks the item under this guest's id; take it (clearing the
  // slot) so a later mount of the same pane starts without a stale item.
  const pendingItem = useGuestItemStore((state) => state.pendingItemByGuest[guestId]);
  const takePendingItem = useGuestItemStore((state) => state.takePendingItem);
  const [railItem, setRailItem] = React.useState<GuestItem | null>(null);
  React.useEffect(() => {
    if (headless || itemProp !== undefined || !pendingItem) return;
    setRailItem(takePendingItem(guestId));
  }, [guestId, headless, itemProp, pendingItem, takePendingItem]);
  const item = headless ? null : itemProp !== undefined ? itemProp : railItem;
  // The user opened this guest's panel: whatever it counted is seen. Badges
  // that mirror content (unread messages, pending requests) are not cleared
  // here; the guest itself lowers them as the user reads/handles the items.
  const clearBadge = useGuestBadgeStore((state) => state.clearBadge);
  React.useEffect(() => {
    if (surface === 'panel' && !headless && !isPersistentGuestBadge(guestId)) clearBadge(guestId);
  }, [clearBadge, guestId, headless, surface]);
  const sessionBusy = sessionStatus?.type === 'busy' || sessionStatus?.type === 'retry';
  const lifecyclePhase = guestSessionLifecyclePhase(sessionStatus);
  const sessionSnapshot = React.useMemo(
    () => toGuestSessionSnapshot(
      currentSessionId
        ? {
          id: session?.id ?? currentSessionId,
          title: session?.title ?? backgroundAction?.item.sessionTitle,
          busy: sessionBusy,
          model: guestSessionModelId(session?.model),
          agent: session?.agent,
        }
        : null,
    ),
    [backgroundAction, currentSessionId, session, sessionBusy],
  );

  const readableColors = React.useMemo(() => getReadableThemeColors(currentTheme), [currentTheme]);
  // A frame in a docked panel paints the panel's colour, not the chat's.
  const pageColors = usePageColors();
  const isPopover = Boolean(popoverHost || popover);
  const canUsePageDirtyGuard = canUseGuestPageDirtyGuard({ surface, headless, isPopover });
  const ready = React.useMemo<HostReadyContext>(() => {
    const features: NonNullable<HostReadyContext['features']> = { serviceBytes: true, sessionActivities: true };
    if (!headless && !isVSCodeRuntime() && !isMobileSurfaceRuntime() && guest?.source === 'bundled'
      && (guest.id === 'openchamber-builtin-creation' || guest.id === 'openchamber-builtin-workbench')
      && (surface === 'panel' || surface === 'page')) features.resultCards = true;
    if (!headless && !isVSCodeRuntime() && !isMobileSurfaceRuntime()
      && (surface === 'page' || surface === 'panel')) features.projectDialog = true;
    // The picker acts on this machine, so a remote runtime never advertises it,
    // and a hidden frame has no dialog to fill.
    if (canAdvertiseDirectoryPicker(headless, canRequestNativeDirectoryAccess())) features.nativeDirectoryPicker = true;
    // A hidden frame has no dialog to fill.
    if (!headless) {
      features.modelPicker = true;
      features.taskDetail = true;
    }
    if (guest?.storageId && globalThis.indexedDB) features.deviceStorage = true;
    if (surface === 'status' && onStatusControls) features.statusControls = true;
    if (!isPopover && !headless && !isVSCodeRuntime() && !isMobileSurfaceRuntime()
      && (surface === 'panel' || surface === 'page' || surface === 'status')) features.popovers = true;
    if (canUsePageDirtyGuard) features.pageDirtyGuard = true;
    // A hidden frame is nobody's panel: it neither takes kept answers nor leaves any.
    if (!headless) features.lateGenerateResults = true;
    if (!isVSCodeRuntime()) features.notify = true;
    if (!isVSCodeRuntime() && !isMobileSurfaceRuntime()) features.opencodePluginOptions = true;
    return {
    theme: {
      mode: currentTheme.metadata.variant === 'dark' ? 'dark' : 'light',
      tokens: {
        background: pageColors.background,
        elevated: currentTheme.colors.surface.elevated,
        foreground: currentTheme.colors.surface.foreground,
        muted: currentTheme.colors.surface.mutedForeground,
        subtle: currentTheme.colors.surface.subtle,
        border: currentTheme.colors.interactive.border,
        hover: currentTheme.colors.interactive.hover,
        selection: currentTheme.colors.interactive.selection,
        focus: currentTheme.colors.interactive.focusRing,
        primary: currentTheme.colors.primary.base,
        mutedSurface: pageColors.mutedSurface,
        elevatedForeground: currentTheme.colors.surface.elevatedForeground,
        active: currentTheme.colors.interactive.active,
        selectionForeground: readableColors.selectionForeground,
        // Same fallback the app's CSS generator uses for themes without one.
        primaryForeground: currentTheme.colors.primary.foreground ?? '#ffffff',
        primaryText: readableColors.tinted.primary,
        successText: readableColors.tinted.success,
        warningText: readableColors.tinted.warning,
        errorText: readableColors.tinted.error,
        infoText: readableColors.tinted.info,
        success: currentTheme.colors.status.success,
        warning: currentTheme.colors.status.warning,
        error: currentTheme.colors.status.error,
        info: currentTheme.colors.status.info,
        font: readCssVar('--font-sans', HOST_FONT_FALLBACK),
        mono: readCssVar('--font-mono', HOST_MONO_FALLBACK),
        radius: readCssVar('--radius', HOST_RADIUS_FALLBACK),
        syntaxKeyword: currentTheme.colors.syntax.base.keyword,
        syntaxString: currentTheme.colors.syntax.base.string,
        syntaxNumber: currentTheme.colors.syntax.base.number,
        syntaxFunction: currentTheme.colors.syntax.base.function,
        syntaxType: currentTheme.colors.syntax.base.type,
        syntaxComment: currentTheme.colors.syntax.base.comment,
        syntaxVariable: currentTheme.colors.syntax.base.variable,
        syntaxOperator: currentTheme.colors.syntax.base.operator,
      },
    },
    locale,
    directory: directory || null,
    session: sessionSnapshot,
    surface: headless && guest?.backgroundEntry ? 'background' : surface,
    connection: oauthStatus?.connection ?? EMPTY_GUEST_CONNECTION,
    settings: oauthStatus?.settings ?? {},
    item,
    popover: popoverHost?.context ?? popover,
    features,
    };
  }, [canUsePageDirtyGuard, currentTheme, pageColors, readableColors, directory, guest?.id, guest?.source, guest?.backgroundEntry, guest?.storageId, headless, isPopover, item, locale, oauthStatus, onStatusControls, popover, popoverHost, sessionSnapshot, surface]);

  const fileEditorEntry = surface === 'file' && fileEditor
    ? guest?.fileEditors?.find((editor) => editor.id === fileEditor.editorId)?.entry ?? null
    : null;
  // Origins the user approved for this list; the frame policy opens them.
  const approvedOrigins = guest?.capabilities.granted.includes('origins') ? guest.origins ?? [] : [];
  const frameKey = `${guestId}:${guest?.storageId ?? ''}:${guest?.version ?? ''}:${guestEnabled}:grants-${guest?.capabilities.granted.join(',') ?? ''}:service-${guest?.service?.granted ? '1' : '0'}:origins-${approvedOrigins.join(',')}:${guest?.entry ?? ''}:${guest?.backgroundEntry ?? ''}:${guest?.statusEntry ?? ''}:${guest?.pageEntry ?? ''}:${guest?.attachEntry ?? ''}:${fileEditorEntry ?? ''}:popover-${popoverHost?.context.id ?? popover?.id ?? ''}`;

  // Scoped auth is minted per mount/version/grant and renewed if an existing
  // iframe navigates after expiry. Healthy documents retain their local state.
  // Visible surfaces only load panel/page entries. Hidden execution prefers
  // background.entry and falls back to panel.entry for existing extensions.
  const guestEntry = popoverHost?.entry ?? (guest
    ? headless ? guest.backgroundEntry ?? guest.entry ?? null
      : surface === 'page' ? guest.pageEntry ?? null
        : surface === 'status' ? guest.statusEntry ?? null
        : surface === 'file' ? fileEditorEntry
        : surface === 'dialog' && guest.attachEntry ? guest.attachEntry : guest.entry ?? null
    : null);
  const { src, srcDoc, status: frameStatus, recoverExpiredNavigation, acknowledgeHandshake } = useGuestFrameUrl({
    guestId, entry: guestEntry, instanceKey: frameKey, enabled: guestEnabled, origins: approvedOrigins,
  });
  const frameSrc = src ? (pageIntent ? `${src}#intent=${encodeURIComponent(pageIntent)}` : src) : '';

  const readyRef = React.useRef(ready);
  readyRef.current = ready;
  const directoryRef = React.useRef(directory);
  directoryRef.current = directory;
  const walkthroughScopeRef = React.useRef({ directory, contentDirectory });
  if (walkthroughScopeRef.current.directory !== directory || walkthroughScopeRef.current.contentDirectory !== contentDirectory) {
    walkthroughScopeRef.current = { directory, contentDirectory };
  }
  const effectiveDirectoryRef = React.useRef(effectiveDirectory);
  effectiveDirectoryRef.current = effectiveDirectory;
  const visibleDirectoryRef = React.useRef(visibleDirectory);
  visibleDirectoryRef.current = visibleDirectory;
  const contentDirectoryRef = React.useRef(contentDirectory);
  contentDirectoryRef.current = contentDirectory;
  const sessionIdRef = React.useRef(currentSessionId);
  sessionIdRef.current = currentSessionId;
  const sessionBusyRef = React.useRef(sessionBusy);
  sessionBusyRef.current = sessionBusy;
  const guestIdRef = React.useRef(guestId);
  guestIdRef.current = guestId;
  const guestEnabledRef = React.useRef(guestEnabled);
  guestEnabledRef.current = guestEnabled;
  const isActiveRef = React.useRef(isActive);
  isActiveRef.current = isActive;
  const popoverHostRef = React.useRef(popoverHost);
  popoverHostRef.current = popoverHost;
  const onPopoverClosedRef = React.useRef(onPopoverClosed);
  onPopoverClosedRef.current = onPopoverClosed;
  const onPopoverActivityRef = React.useRef(onPopoverActivity);
  onPopoverActivityRef.current = onPopoverActivity;
  const guestRef = React.useRef(guest);
  guestRef.current = guest;
  const guestAuthRef = React.useRef(guest?.integration?.auth);
  guestAuthRef.current = guest?.integration?.auth;
  const translateRef = React.useRef(t);
  translateRef.current = t;
  const onAttachRef = React.useRef(onAttach);
  onAttachRef.current = onAttach;
  const onDismissRef = React.useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const onSessionStartedRef = React.useRef(onSessionStarted);
  onSessionStartedRef.current = onSessionStarted;
  const onResizeRef = React.useRef(onResize);
  onResizeRef.current = onResize;
  const onStatusControlsRef = React.useRef(onStatusControls);
  onStatusControlsRef.current = onStatusControls;
  const statusControlsRef = React.useRef<ReturnType<typeof createGuestStatusControls> | null>(null);
  const fileChannel = fileEditor?.channel ?? null;
  const fileChannelRef = React.useRef(fileChannel);
  fileChannelRef.current = fileChannel;
  const oauthPollRef = React.useRef<number | null>(null);
  // Outstanding `resolve` requests this pane sent; answered by `resolve-result`.
  const resolveWaitersRef = React.useRef(new Map<string, (outcome: GuestResolveOutcome) => void>());
  const resolveIdsRef = React.useRef(0);
  const { shell, connectedFrame, retiredFrame, frameDocumentRef, postToGuest, acceptMessage } = useGuestFrameShell(iframeRef, frameSrc, srcDoc);
  const pageDirty = useGuestPageDirtyToken({ enabled: canUsePageDirtyGuard, guestEnabled, guestId, frameKey, src, srcDoc });
  const pageDirtyRef = React.useRef(pageDirty);
  pageDirtyRef.current = pageDirty;

  const stopOauthPoll = React.useCallback(() => {
    if (oauthPollRef.current != null) {
      window.clearInterval(oauthPollRef.current);
      oauthPollRef.current = null;
    }
  }, []);

  const sendBackgroundAction = React.useCallback(() => {
    const message = backgroundAction?.takeMessage();
    if (message) postToGuest(message);
  }, [backgroundAction, postToGuest]);

  // A file editor gets its file once the frame is listening (hello or load),
  // not on every host-state push: theme or session changes are no reload.
  const connectFileChannel = React.useCallback(() => {
    fileChannelRef.current?.connect(postToGuest);
  }, [postToGuest]);
  React.useEffect(() => {
    if (!fileChannel) return;
    return () => fileChannel.disconnect();
  }, [fileChannel, frameKey, src, srcDoc]);

  // Registered once the guest has connected (hello or iframe load), so a
  // resolve is never posted into a frame that is not listening yet. An explicit
  // background entry owns commands; older extensions can use a mounted panel.
  const resolverReadyRef = React.useRef(false);
  const unregisterResolverRef = React.useRef<(() => void) | null>(null);
  const registerResolver = React.useCallback(() => {
    if (resolverReadyRef.current || surface !== 'panel' || (!headless && guestRef.current?.backgroundEntry)) return;
    resolverReadyRef.current = true;
    const registeredGuest = guestRef.current;
    const runtimeKey = getRuntimeKey();
    unregisterResolverRef.current = registerGuestResolver(guestIdRef.current, (request) => {
      const currentGuest = useGuestsStore.getState().guests.find((candidate) => candidate.id === registeredGuest?.id);
      if (getRuntimeKey() !== runtimeKey || !currentGuest || !isGuestActive(currentGuest)
        || currentGuest.version !== registeredGuest?.version || currentGuest.entry !== registeredGuest?.entry
        || currentGuest.backgroundEntry !== registeredGuest?.backgroundEntry) {
        return Promise.resolve({ ok: false, reason: 'unavailable' });
      }
      return new Promise((resolve) => {
        resolveIdsRef.current += 1;
        const id = `resolve-${resolveIdsRef.current}`;
        const timer = window.setTimeout(() => {
          resolveWaitersRef.current.delete(id);
          resolve({ ok: false, reason: 'timeout' });
        }, GUEST_REQUEST_TIMEOUT_MS);
        resolveWaitersRef.current.set(id, (outcome) => {
          window.clearTimeout(timer);
          resolveWaitersRef.current.delete(id);
          resolve(outcome);
        });
        postToGuest(buildResolveMessage(id, request.command, request.args));
      });
    });
  }, [headless, postToGuest, surface]);
  React.useEffect(() => () => {
    unregisterResolverRef.current?.();
    unregisterResolverRef.current = null;
    resolverReadyRef.current = false;
    for (const waiter of resolveWaitersRef.current.values()) {
      waiter({ ok: false, reason: 'unavailable' });
    }
    resolveWaitersRef.current.clear();
  }, [frameKey, src, srcDoc]);

  const pushHostState = React.useCallback(() => {
    postToGuest(buildReadyMessage(readyRef.current));
    postToGuest(buildDirectoryMessage(directoryRef.current || null));
    postToGuest(buildSessionMessage(readyRef.current.session));
    postToGuest(buildConnectionMessage(readyRef.current.connection));
    postToGuest(buildSettingsMessage(readyRef.current.settings));
    postToGuest(buildItemMessage(readyRef.current.item));
  }, [postToGuest]);

  const clearPopoverCloseTimer = React.useCallback(() => {
    if (popoverCloseTimerRef.current != null) {
      window.clearTimeout(popoverCloseTimerRef.current);
      popoverCloseTimerRef.current = null;
    }
  }, []);
  const schedulePopoverClose = React.useCallback((activation: GuestPopoverActivation, reason: GuestPopoverClosedEvent['reason']) => {
    clearPopoverCloseTimer();
    popoverCloseTimerRef.current = window.setTimeout(() => {
      if (activePopoverRef.current?.activation !== activation || popoverAnchorActiveRef.current || popoverOverlayActiveRef.current) return;
      closeActivePopoverRef.current(reason);
    }, 250);
  }, [clearPopoverCloseTimer]);
  const closeActivePopover = React.useCallback((reason: GuestPopoverClosedEvent['reason']) => {
    clearPopoverCloseTimer();
    const active = activePopoverRef.current;
    if (!active) return;
    getGuestPopoverController(document).release(active.activation);
    activePopoverRef.current = null;
    popoverAnchorActiveRef.current = false;
    popoverOverlayActiveRef.current = false;
    setActivePopover(null);
    if (reason === 'escape') iframeRef.current?.focus();
    postToGuest({
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: OPENCHAMBER_SDK_API_VERSION,
      type: 'popover-closed',
      payload: { id: active.request.id, reason },
    });
  }, [clearPopoverCloseTimer, postToGuest]);
  closeActivePopoverRef.current = closeActivePopover;
  React.useEffect(() => () => closeActivePopover('owner'), [closeActivePopover]);
  React.useLayoutEffect(() => {
    if (!popoverHost && !popover) closeActivePopover('owner');
  }, [closeActivePopover, directory, frameKey, popover, popoverHost]);

  React.useEffect(() => {
    if (!guest?.integration) {
      return;
    }
    void refreshOauth(guest.id);
  }, [guest?.id, guest?.integration, refreshOauth]);

  React.useEffect(() => {
    if (guest && !guestEnabled) {
      pageDirtyRef.current.clear();
      onDismiss?.();
    }
  }, [guest, guestEnabled, onDismiss]);

  // Resolve the frame from the ref on every message: auth recovery, version
  // changes and service grants can replace the element and its contentWindow.

  React.useEffect(() => {
    const subscriptions = new Map<string, () => void>();
    const childPopover = popoverHostRef.current;
    let disposed = false;
    const runtimeKey = getRuntimeKey();
    const requestingGuestId = guestIdRef.current;
    const installation = guestRef.current;
    const authorizationSignature = (candidate: typeof installation) => JSON.stringify({
      storageId: candidate?.storageId,
      version: candidate?.version,
      entry: candidate?.entry,
      statusEntry: candidate?.statusEntry,
      pageEntry: candidate?.pageEntry,
      attachEntry: candidate?.attachEntry,
      origins: candidate?.origins ?? [],
      grants: candidate?.capabilities.granted ?? [],
      service: candidate?.service?.granted ?? false,
    });
    const installationAuthorization = authorizationSignature(installation);
    const ownerFrame = iframeRef.current;
    const currentGuest = () => useGuestsStore.getState().guests.find((entry) => entry.id === requestingGuestId) ?? null;
    const ownsFrame = () => {
      const catalog = useGuestsStore.getState();
      const current = currentGuest();
      return !disposed && getRuntimeKey() === runtimeKey && catalog.runtimeKey === runtimeKey
        && catalog.status === 'ready' && Boolean(current && installation && isGuestActive(current)
          && authorizationSignature(current) === installationAuthorization)
        && iframeRef.current === ownerFrame
        && ownerFrame !== retiredFrame.current
        && (!isActiveRef.current || isActiveRef.current())
        && (!backgroundAction || backgroundAction.isActive());
    };
    const statusControls = createGuestStatusControls({
      isActive: () => ownsFrame() && surface === 'status',
      getContext: () => directoryRef.current || null,
      onChange: (binding) => onStatusControlsRef.current?.(binding),
      post: (payload) => postToGuest({ channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION, type: 'status-control-event', payload }),
    });
    statusControlsRef.current = statusControls;
    const clearSubscriptions = () => { for (const unsubscribe of subscriptions.values()) unsubscribe(); subscriptions.clear(); };
    const unsubscribeFrom = (id: string) => { subscriptions.get(id)?.(); subscriptions.delete(id); };
    const subscribeTo = (subscriptionId: string, start: () => () => void) => {
      unsubscribeFrom(subscriptionId);
      if (subscriptions.size >= 32) throw new HostRequestError('HOST_REJECTED', 'At most 32 subscriptions per frame.');
      subscriptions.set(subscriptionId, start());
    };
    const generateOwner = (): GenerateOwner => ({
      runtimeKey,
      guestId: requestingGuestId,
      storageId: installation?.storageId ?? null,
      surface: readyRef.current.surface,
      directory: directoryRef.current || null,
    });
    let stopLateGenerate: (() => void) | null = null;
    const stopLateGenerateListening = () => { stopLateGenerate?.(); stopLateGenerate = null; };
    // The Xuangene panel claims a queued open-task intent on hello, and then
    // listens for later clicks until the next document replaces this one.
    let stopOpenTask: (() => void) | null = null;
    const stopOpenTaskListening = () => { stopOpenTask?.(); stopOpenTask = null; };
    const runtimeUnsubscribe = subscribeRuntimeEndpointChanged(() => { disposed = true; closeActivePopover('owner'); statusControls.dispose(); clearSubscriptions(); stopOauthPoll(); });
    const unsubscribeEvents = ownerFrame && subscribeOpenchamberEvents((event) => {
      if (event.type === 'guest-plugin-options-changed' && event.guestId === requestingGuestId && ownsFrame()) {
        pushGuestOpenCodePluginOptions({
          guestId: requestingGuestId,
          currentGuest,
          canDeliver: () => ownsFrame() && iframeRef.current === ownerFrame,
          postToGuest,
        });
      }
    });
    const requireSessions = () => {
      if (!guestMay(currentGuest(), 'sessions')) throw new HostRequestError('NOT_GRANTED', NOT_GRANTED_MESSAGE);
    };
    const requireShells = () => {
      if (!guestMay(currentGuest(), 'shells')) throw new HostRequestError('NOT_GRANTED', NOT_GRANTED_MESSAGE);
    };
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!frame || frame !== ownerFrame || frame === retiredFrame.current || event.source !== frame.contentWindow) return;
      if (event.data === 'oc:guest-retired') {
        retiredFrame.current = frame;
        disposed = true;
        frameDocumentRef.current = Symbol();
        pageDirtyRef.current.clear();
        clearSubscriptions();
        stopLateGenerateListening();
        stopOpenTaskListening();
        stopOauthPoll();
        fileChannelRef.current?.disconnect();
        unregisterResolverRef.current?.();
        unregisterResolverRef.current = null;
        for (const waiter of resolveWaitersRef.current.values()) waiter({ ok: false, reason: 'unavailable' });
        closeActivePopover('owner');
        statusControls.dispose();
        return;
      }
      const parsed = guestMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      if (disposed || getRuntimeKey() !== runtimeKey || (backgroundAction && !backgroundAction.isActive())
        || (isActiveRef.current && !isActiveRef.current())) return;
      // The frame's identity is the guest id; a payload naming another
      // provider would attach or link under a different guest's name.
      const message = acceptMessage(frame, parsed.data, guestIdRef.current);
      if (!message) return;
      const activeGuest = currentGuest();
      if (!activeGuest || !isGuestActive(activeGuest)) {
        clearSubscriptions();
        if ('id' in message) postToGuest({ channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION,
          type: 'result', id: message.id, ok: false, error: 'Extension is unavailable.', code: 'DISABLED' });
        return;
      }
      if (!ownsFrame()) return;

      if (message.type === 'hello') {
        connectedFrame.current = frame;
        frameDocumentRef.current = Symbol();
        pageDirtyRef.current.handleHello();
        stopLateGenerateListening();
        stopOpenTaskListening();
        acknowledgeHandshake();
        clearSubscriptions();
        pushHostState();
        connectFileChannel();
        registerResolver();
        sendBackgroundAction();
        if (!headless && guestIdRef.current === XUANGENE_GUEST_ID && (surface === 'panel' || surface === 'page')) {
          const deliver = (intent: { taskId: string; directory: string | null; workspaceId?: string | null }) => {
            if (ownsFrame() && iframeRef.current === frame) {
              postToGuest(buildOpenTaskMessage(intent.taskId, intent.directory, intent.workspaceId ?? null));
            }
          };
          stopOpenTask = subscribeOpenTaskIntent(() => {
            const intent = takeOpenTaskIntent();
            if (intent) deliver(intent);
          });
          // Subscribe first, then drain: a click that landed while this frame
          // was still loading is claimed here, and only once.
          const queued = takeOpenTaskIntent();
          if (queued) deliver(queued);
        }
        return;
      }

      if (message.type === 'action-result') {
        if (message.id === backgroundAction?.id) backgroundAction.complete(message.payload);
        return;
      }

      if (message.type === 'generate-late-listen') {
        if (headless) return;
        stopLateGenerateListening();
        stopLateGenerate = guestGenerateResults.listen({
          owner: generateOwner,
          deliver: (result) => {
            if (!ownsFrame() || iframeRef.current !== frame) return false;
            postToGuest(buildGenerateLateMessage(result));
            return true;
          },
        });
        return;
      }

      if (isGuestFileMessage(message)) {
        fileChannelRef.current?.receive(message);
        return;
      }

      if (message.type === 'page-dirty') {
        pageDirtyRef.current.report(runtimeKey, requestingGuestId, message.payload.dirty, message.payload.reason);
        return;
      }

      // A generate answer that finds its frame gone, or a new document in
      // it, is kept for the next frame of this extension that listens.
      const requestOwner = message.type === 'generate' && !headless ? generateOwner() : null;
      const requestDocument = frameDocumentRef.current;

      void answerGuestMessage(message, {
        workspaceRead: (query) => { requireSessions(); return readGuestWorkspace(query, guestIdRef.current); },
        workspaceSubscribe: ({ subscriptionId, query }) => {
          requireSessions();
          subscriptions.get(subscriptionId)?.();
          subscriptions.delete(subscriptionId);
          if (subscriptions.size >= 32) throw new HostRequestError('HOST_REJECTED', 'At most 32 workspace subscriptions per frame.');
          subscriptions.set(subscriptionId, observeGuestWorkspace(query, guestIdRef.current, (snapshot) => {
            if (ownsFrame() && guestMay(guestRef.current, 'sessions')) postToGuest({ channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION,
              type: 'workspace', payload: { subscriptionId, snapshot } });
          }));
        },
        workspaceUnsubscribe: (id) => { subscriptions.get(id)?.(); subscriptions.delete(id); },
        shellsSubscribe: ({ subscriptionId, scope }) => {
          requireShells();
          subscriptions.get(subscriptionId)?.();
          subscriptions.delete(subscriptionId);
          if (subscriptions.size >= 32) throw new HostRequestError('HOST_REJECTED', 'At most 32 subscriptions per frame.');
          subscriptions.set(subscriptionId, observeGuestShells(scope, (snapshot) => {
            if (ownsFrame() && guestMay(guestRef.current, 'shells')) postToGuest({ channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION,
              type: 'shells', payload: { subscriptionId, snapshot } });
          }));
        },
        shellsUnsubscribe: (id) => { subscriptions.get(id)?.(); subscriptions.delete(id); },
        sessionActivitiesSubscribe: ({ subscriptionId, sessionIds }) => {
          requireSessions();
          subscriptions.get(subscriptionId)?.();
          subscriptions.delete(subscriptionId);
          if (subscriptions.size >= 32) throw new HostRequestError('HOST_REJECTED', 'At most 32 workspace subscriptions per frame.');
          subscriptions.set(subscriptionId, observeGuestSessionActivities(sessionIds, (snapshot) => {
            if (ownsFrame() && guestMay(guestRef.current, 'sessions')) postToGuest({ channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION,
              type: 'session-activities', payload: { subscriptionId, snapshot } });
          }));
        },
        sessionActivitiesUnsubscribe: (id) => { subscriptions.get(id)?.(); subscriptions.delete(id); },
        shellOutput: async ({ shellId, cursor, tailBytes }) => {
          requireShells();
          return readGuestShellOutput(shellId, cursor, tailBytes);
        },
        shellStop: async ({ shellId }) => {
          requireShells();
          const shell = useBackgroundShellsStore.getState().byId.get(shellId);
          if (!shell) throw new HostRequestError('NOT_FOUND', 'That shell is not running.');
          const session = useGlobalSessionsStore.getState().entityById.get(shell.sessionID);
          await opencodeClient.stopBackgroundShells({
            sessionID: shell.sessionID,
            sessionDirectory: session?.directory ?? shell.directory,
            shells: [{ shellID: shell.id, shellDirectory: shell.directory, command: shell.command }],
          });
          return { stopped: true as const };
        },
        ...guestWorkflowEffects({
          currentGuest,
          ownsFrame,
          isCurrentDocument: () => frameDocumentRef.current === requestDocument,
          postToGuest,
          subscribeTo,
          unsubscribeFrom,
          directoryRef,
          effectiveDirectoryRef,
          visibleDirectoryRef,
          workflowIdentity: installation?.storageId ? { guestId: requestingGuestId, storageId: installation.storageId } : null,
          isMiniChat,
        }),
        storage: (request) => guestStorageOperation(requestingGuestId, request,
          installation?.storageId ? { runtimeKey, storageId: installation.storageId, authorize: ownsFrame } : undefined),
        setResultCards: (request) => {
          if (!ownsFrame() || !readyRef.current.features?.resultCards) throw new HostRequestError('UNSUPPORTED', 'Result cards are unavailable.');
          if (request.directory !== readyRef.current.directory) throw new HostRequestError('NO_DIRECTORY', 'The result belongs to another project.');
          const next = { ...request, sessionId: readyRef.current.session?.id ?? null };
          setResultCards((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
        },
        setStatusControls: (controls) => {
          if (surface !== 'status' || !onStatusControlsRef.current) throw new HostRequestError('UNSUPPORTED', 'This frame has no status header.');
          statusControls.set(controls);
        },
        openSession: async (id) => {
          requireSessions();
          // A known session opens without waiting; an unknown one waits for
          // the global list before revealing it in the sidebar.
          await openGuestSession(id);
          if (guestIdRef.current === XUANGENE_GUEST_ID) revealXuangeneSession(id);
        },
        toast: (request) => {
          // Full pause: a disabled guest must not spam host toasts while the frame tears down.
          if (!guestEnabledRef.current) return;
          showGuestToast(request);
        },
        // The ClawMessenger start card turns this panel slot into the agentsbb
        // webview (the original workbench effect) when its Start button opens
        // the workspace. Other links from the same card (CLI download page)
        // must follow the normal host link behavior, not replace the card.
        openUrl: async (url) => {
          if (guestIdRef.current === CLAW_GUEST_ID && isClawWorkspaceUrl(url)) {
            // Never retain a one-shot assertion/ticket URL in the workspace
            // store: ClawWorkspacePane mints a fresh login URL on every mount.
            // Keep only the workspace origin and the benma embed marker.
            let target = url;
            try {
              const parsed = new URL(url);
              if (isXiashuoOneShotLoginUrl(url)) {
                parsed.pathname = '/';
                parsed.search = '';
                parsed.hash = '';
              }
              parsed.searchParams.set('benma', '1');
              target = parsed.toString();
            } catch {
              // Keep the original URL if it cannot be parsed.
            }
            useUIStore.getState().openClawWorkspace(target);
            return true;
          }
          if (guestIdRef.current === XUANGENE_GUEST_ID && await openXuangenePlatformUrl(url)) {
            return true;
          }
          // Local addresses (a dev server, a container port) open in the browser panel, like chat links.
          return openGuestUrl(
            url,
            directoryRef.current || effectiveDirectoryRef.current || null,
            !isVSCodeRuntime() && !isMobileSurfaceRuntime(),
          );
        },
        openSurface: (surfaceMode) => openGuestSurface({
          mode: surfaceMode,
          // A status section in a chat draft without a project has no
          // directory of its own; the rail opens its panels under the chat's.
          directory: directoryRef.current || effectiveDirectoryRef.current || null,
          supported: !isVSCodeRuntime() && !isMobileSurfaceRuntime(),
        }),
        openProjectDialog: () => {
          if (headless || isVSCodeRuntime() || isMobileSurfaceRuntime()
            || (surface !== 'page' && surface !== 'panel')) {
            return { ok: false as const, code: 'UNSUPPORTED' as const, message: 'This surface cannot open the project dialog.' };
          }
          sessionEvents.requestDirectoryDialog();
          return { ok: true as const };
        },
        pickDirectory: async () => {
          // The shell answers null for a cancelled pick and for every runtime
          // whose folder would not be the one the task runs on.
          const picked = await requestDirectoryAccess('');
          return { path: picked.success ? picked.path ?? null : null };
        },
        // Same rule as the composer's picker, from the same helper: a hidden
        // model is offered nowhere, and a provider with nothing left is gone.
        listModels: async () => {
          const { providers, currentProviderId, currentModelId } = useConfigStore.getState();
          const hidden = useUIStore.getState().hiddenModels;
          const models = providersWithVisibleModels(providers, hidden).flatMap((provider) => (
            (provider.models ?? []).map((model) => ({
              id: `${provider.id}/${model.id}`,
              name: model.name || model.id,
              providerName: provider.name || provider.id,
            }))
          ));
          const current = currentProviderId && currentModelId ? `${currentProviderId}/${currentModelId}` : null;
          return { models, current };
        },
        openTaskDetail: (detail) => {
          if (headless || !ownsFrame()) {
            return { ok: false as const, code: 'UNSUPPORTED' as const, message: 'This frame cannot show the task detail.' };
          }
          useXuangeneTaskDetailStore.getState().open(detail);
          return { ok: true as const };
        },
        openLogs: () => {
          if (headless || !ownsFrame()) {
            return { ok: false as const, code: 'UNSUPPORTED' as const, message: 'This frame cannot show the log.' };
          }
          useXuangeneLogDialogStore.getState().open();
          return { ok: true as const };
        },
        openPage: (pageId, intent, text) => {
          const page = useGuestsStore.getState().guests.find((entry) => entry.id === pageId && entry.pageEntry && isGuestActive(entry));
          if (!page) return { ok: false as const, code: 'NOT_FOUND' as const, message: 'No extension page with that id.' };
          if (pageId === CREATION_GUEST_ID && isCreationIntent(intent)) {
            const promptText = requestingGuestId === 'openchamber-builtin-workbench' && installation?.source === 'bundled'
              ? text
              : undefined;
            useUIStore.getState().openCreation(intent, promptText);
          } else {
            useUIStore.getState().setOpenGuestPage(pageId);
          }
          return { ok: true as const };
        },
        previewFile: (path) => {
          const directory = directoryRef.current || effectiveDirectoryRef.current || null;
          if (!directory) return { ok: false as const, code: 'NO_DIRECTORY' as const, message: 'No project is open.' };
          useGuestPreviewStore.getState().open({ path, directory });
          return { ok: true as const };
        },
        openFile: async (path) => {
          if (!guestEnabledRef.current) return false;
          const target = resolveOpenFileTarget(path, useProjectsStore.getState().projects);
          if (!target) return false;
          const panelDirectory = effectiveDirectoryRef.current;
          const contentDirectory = contentDirectoryRef.current;
          // Tabs belong to the visible chat, while a pending space draft can
          // route their content elsewhere (or nowhere while preparing).
          if (!panelDirectory || !contentDirectory
            || spaceIdOfDirectory(contentDirectory) !== spaceIdOfDirectory(target.filePath)) return false;
          // A guest page is a full-page overlay: opening the context panel
          // behind it looks like nothing happened. Return to the app first.
          useUIStore.getState().setOpenGuestPage(null);
          useUIStore.getState().openContextFile(panelDirectory, target.filePath, { preview: true });
          return true;
        },
        thumbnailFile: async (path) => {
          if (!guestEnabledRef.current) return null;
          const target = resolveOpenFileTarget(path, useProjectsStore.getState().projects);
          if (!target) return null;
          try {
            const response = await runtimeFetch('/api/fs/thumbnail', {
              query: { path: target.filePath, directory: target.projectPath },
              signal: AbortSignal.timeout(20_000),
            });
            if (!response.ok) return null;
            const blob = await response.blob();
            return await new Promise<string | null>((resolve) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result ? String(reader.result) : null);
              reader.onerror = () => resolve(null);
              reader.readAsDataURL(blob);
            });
          } catch {
            return null;
          }
        },
        writeClipboard: async (text) => {
          const result = await copyTextToClipboard(text);
          return result.ok;
        },
        compose: (text, composeMode) => {
          useInputStore.getState().setPendingInputText(text, composeMode);
        },
        attach: (issue) => {
          if (onAttachRef.current) {
            onAttachRef.current(issue);
            return;
          }
          useInputStore.getState().setPendingGuestIssue(issue);
        },
        startSession: async (request) => {
          if (!guestMay(guestRef.current, 'sessions') || (request.text && !guestMay(guestRef.current, 'prompt'))) {
            return { ok: false, code: 'NOT_GRANTED', message: NOT_GRANTED_MESSAGE };
          }
          const started = await startGuestSession({
            request,
            creationIntent: requestingGuestId === CREATION_GUEST_ID && installation?.source === 'bundled'
              ? creationIntentFromWorkUrl(request.url)
              : undefined,
            directory: directoryRef.current || null,
            t: translateRef.current,
            assertAuthorized: () => {
              requireSessions();
              if (request.text && !guestMay(currentGuest(), 'prompt')) throw new HostRequestError('NOT_GRANTED', NOT_GRANTED_MESSAGE);
            },
          });
          if (started?.sessionId && request.navigation === 'open') {
            onSessionStartedRef.current?.();
            pageDirtyRef.current.clear();
            onDismissRef.current?.();
          }
          return started;
        },
        prompt: (request) => {
          if (request.send && !guestMay(guestRef.current, 'prompt')) {
            return Promise.resolve({ ok: false as const, code: 'NOT_GRANTED' as const, message: NOT_GRANTED_MESSAGE });
          }
          return promptGuestSession({
          request,
          sessionId: sessionIdRef.current,
          directory: directoryRef.current || null,
          busy: sessionBusyRef.current,
          compose: (text, composeMode) => {
            useInputStore.getState().setPendingInputText(text, composeMode);
          },
          t: translateRef.current,
          });
        },
        sessionPrompt: async (request) => {
          if (!guestMay(guestRef.current, 'prompt')) {
            return { ok: false as const, code: 'NOT_GRANTED' as const, message: NOT_GRANTED_MESSAGE };
          }
          return promptExistingSession(request, {
            runtimeKey: getRuntimeKey(),
            getSession: (sessionId) => opencodeClient.getSession(sessionId),
            // A background delivery must not change what the user sees: no tab
            // state and no send animation for a session they have not opened.
            send: (input) => useSessionUIStore.getState().sendMessage(
              input.text,
              input.providerID,
              input.modelID,
              input.agent,
              undefined,
              undefined,
              undefined,
              input.variant,
              'normal',
              {
                target: {
                  runtimeKey: input.runtimeKey,
                  sessionId: input.sessionId,
                  directory: input.directory,
                },
                background: true,
              },
            ),
          }).then((result) => ({ ok: true as const, result }));
        },
        sessionLink: (issue) => linkGuestSession({
          request: issue,
          sessionId: sessionIdRef.current,
          directory: directoryRef.current || null,
          t: translateRef.current,
        }),
        close: () => {
          if (childPopover || popover) {
            const context = childPopover?.context ?? popover;
            if (context) onPopoverClosedRef.current?.({ id: context.id, reason: 'closed' });
            return;
          }
          pageDirtyRef.current.clear();
          onDismissRef.current?.();
        },
        oauthStart: async () => {
          if (!guestEnabledRef.current) return false;
          const id = guestIdRef.current;
          const previous = useGuestOauthStore.getState().byId[id]?.connection ?? EMPTY_GUEST_CONNECTION;
          const authorizationUrl = await startGuestOauth(id);
          if (!authorizationUrl || disposed || getRuntimeKey() !== runtimeKey) {
            return false;
          }
          void openExternalUrl(authorizationUrl);
          stopOauthPoll();
          const deadline = Date.now() + AUTHORIZATION_WATCH_MS;
          oauthPollRef.current = window.setInterval(() => {
            void (async () => {
              if (Date.now() > deadline) {
                stopOauthPoll();
                return;
              }
              const next = await refreshOauth(id);
              if (next && guestAuthorizationCompleted(previous, next.connection)) {
                stopOauthPoll();
              }
            })();
          }, AUTHORIZATION_POLL_MS);
          return true;
        },
        oauthDisconnect: async () => {
          const status = await disconnectGuestOauth(requestingGuestId);
          if (!status || disposed || getRuntimeKey() !== runtimeKey) {
            return false;
          }
          setOauthStatus(requestingGuestId, status);
          return true;
        },
        request: async (request) => {
          if (!guestEnabledRef.current) {
            return {
              ok: false,
              code: 'DISABLED',
              message: 'This extension is disabled in Settings → Extensions.',
            };
          }
          if (request.path === '/api/creation/decision' && request.method === 'POST') {
            const directory = directoryRef.current || null;
            const sessionId = sessionIdRef.current;
            let accountRetired = false;
            const unsubscribeAccount = subscribePlatformAccountState((_state, key) => { if (key === runtimeKey) accountRetired = true; });
            const assertCurrent = () => {
              const candidate = currentGuest();
              if (accountRetired || frameDocumentRef.current !== requestDocument || !ownsFrame() || !candidate || candidate.id !== 'openchamber-builtin-creation' || candidate.source !== 'bundled'
                || !guestMay(candidate, 'prompt') || !guestMay(candidate, 'files') || !guestMay(candidate, 'sessions')
                || directoryRef.current !== directory || sessionIdRef.current !== sessionId || isMobileSurfaceRuntime() || isVSCodeRuntime()
                || !directory || spaceIdOfDirectory(directory)) throw new HostRequestError('NOT_GRANTED', NOT_GRANTED_MESSAGE);
            };
            try {
              const result = await runCreationApprovalRequest({
                request, api: getRegisteredRuntimeAPIs()?.creationApprovals, directory, sessionId, assertCurrent,
                send: async (text) => {
                  const prompted = await promptGuestSession({ request: { text, send: true }, sessionId, directory, busy: sessionBusyRef.current,
                    compose: (value, mode) => useInputStore.getState().setPendingInputText(value, mode), t: translateRef.current });
                  if (!prompted.ok) throw new Error(prompted.message);
                  return prompted.result;
                },
              });
              return { ok: true, result };
            } finally { unsubscribeAccount(); }
          }
          const hosted = await fetchHostLinearIssueGet(guestAuthRef.current, request);
          if (hosted !== undefined) {
            if (!hosted) {
              return { ok: false, code: 'HOST_REJECTED', message: 'Request failed.' };
            }
            return { ok: true, result: hosted };
          }
          const result = await proxyGuestRequest(guestIdRef.current, request);
          if (!result.ok) {
            void refreshOauth(guestIdRef.current);
          }
          return result;
        },
        serviceRequest: (request) => {
          if (!guestEnabledRef.current) {
            return Promise.resolve({
              ok: false as const,
              code: 'DISABLED' as const,
              message: 'This extension is disabled in Settings → Extensions.',
            });
          }
          return proxyPanelServiceRequest(guestIdRef.current, request, getSurfaceViewerId(guestIdRef.current));
        },
        serviceStatus: () => loadGuestServiceStatus(guestIdRef.current),
        file: (request) => {
          if (!guestEnabledRef.current) {
            return Promise.resolve({
              ok: false as const,
              code: 'DISABLED' as const,
              message: 'This extension is disabled in Settings → Extensions.',
            });
          }
          const scope = guestFileScope(request.path);
          // The server owns the authoritative manifest grant and path check.
          // Do not mirror a possibly stale in-memory grant here: a refreshed
          // built-in manifest must be able to read its declared roots.
          const directory = scope === 'project' ? (directoryRef.current || null) : null;
          if (scope === 'project' && !directory) {
            return Promise.resolve({ ok: false as const, code: 'NO_DIRECTORY' as const, message: 'No project is open.' });
          }
          return guestFileOperation(guestIdRef.current, request, directory);
        },
        generate: (request) => {
          if (!guestEnabledRef.current) {
            return Promise.resolve({
              ok: false as const,
              code: 'DISABLED' as const,
              message: 'This extension is disabled in Settings → Extensions.',
            });
          }
          if (!guestMay(guestRef.current, 'model')) {
            return Promise.resolve({ ok: false as const, code: 'NOT_GRANTED' as const, message: NOT_GRANTED_MESSAGE });
          }
          return guestGenerate(
            guestIdRef.current,
            request,
            directoryRef.current || null,
            {
              providerID: useConfigStore.getState().currentProviderId || null,
              modelID: useConfigStore.getState().currentModelId || null,
            },
          );
        },
        ...guestNotifyEffect(() => ({ guestId: guestIdRef.current, enabled: guestEnabledRef.current, guest: guestRef.current })),
        setBadge: (count) => {
          if (!guestEnabledRef.current) return;
          useGuestBadgeStore.getState().setBadge(guestIdRef.current, count);
        },
        openCommit: (sha) => {
          const git = getRegisteredRuntimeAPIs()?.git ?? null;
          return openGuestCommit({
          sha,
          directory: directoryRef.current || null,
          git,
          currentBranch: (dir) => (git ? readCurrentBranch(git, dir) : Promise.resolve(null)),
          supported: !isVSCodeRuntime() && !isMobileSurfaceRuntime(),
          });
        },
        openWalkthrough: (base) => {
          const scope = walkthroughScopeRef.current;
          const apis = getRegisteredRuntimeAPIs();
          const git = apis?.git;
          const sourceControl = apis?.sourceControl;
          return openGuestWalkthrough({
            base,
            directory: scope.directory || null,
            supported: supportsGuestWalkthrough(isMiniChat),
            ownsScope: () => ownsFrame() && walkthroughScopeRef.current === scope && frameDocumentRef.current === requestDocument
              && getRegisteredRuntimeAPIs() === apis
              && (!followsMainDirectory || (
                resolveEffectiveDirectory() === scope.directory && Boolean(scope.contentDirectory)
                && spaceIdOfDirectory(scope.contentDirectory) === spaceIdOfDirectory(scope.directory)
              )),
            readRepository: git && sourceControl ? (dir, isCurrent) => readWalkthroughRepository(git, sourceControl, dir, isCurrent) : null,
          });
        },
        resize: (height) => {
          onResizeRef.current?.(height);
        },
        resolveResult: (id, payload: ResolveResultPayload) => {
          const waiter = resolveWaitersRef.current.get(id);
          if (!waiter) return;
          if ('error' in payload) {
            waiter({ ok: false, reason: 'error', message: payload.error });
            return;
          }
          waiter({ ok: true, item: payload.item });
        },
        openPopover: (request) => {
          if (childPopover || popover || headless || isVSCodeRuntime() || isMobileSurfaceRuntime()
            || !(surface === 'panel' || surface === 'page' || surface === 'status')) {
            throw new HostRequestError('UNSUPPORTED', 'This frame cannot open a popover.');
          }
          const frameBounds = iframeRef.current?.getBoundingClientRect();
          const frame = iframeRef.current;
          if (!frameBounds || !frame) throw new HostRequestError('HOST_REJECTED', 'The popover owner is unavailable.');
          if (guestPopoverOwnerBlocked(frame)) {
            throw new HostRequestError('HOST_REJECTED', 'A host dialog is active.');
          }
          const ownerFocused = document.activeElement === frame;
          if (request.focus && !ownerFocused) {
            throw new HostRequestError('HOST_REJECTED', 'Popover focus requires keyboard interaction with its owner.');
          }
          const position = positionGuestPopover({
            anchor: request.anchor,
            width: request.width,
            height: request.height,
            side: request.side,
            frame: {
              left: frameBounds.left, top: frameBounds.top, width: frameBounds.width, height: frameBounds.height,
              clientWidth: frame.clientWidth, clientHeight: frame.clientHeight,
            },
            viewport: { width: window.innerWidth, height: window.innerHeight },
          });
          if (!position) throw new HostRequestError('HOST_REJECTED', 'The popover anchor is not visible.');
          if (!guestEntry) throw new HostRequestError('UNSUPPORTED', 'This extension has no entry for a popover.');
          const capturedDirectory = directoryRef.current ?? '';
          const activation = getGuestPopoverController(document).claim({
            id: request.id,
            authorize: () => ownsFrame() && directoryRef.current === capturedDirectory && !guestPopoverOwnerBlocked(frame),
            close: (reason) => closeActivePopoverRef.current(reason),
          });
          const next = { request, position, entry: guestEntry, directory: capturedDirectory, activation };
          popoverAnchorActiveRef.current = true;
          popoverOverlayActiveRef.current = false;
          activePopoverRef.current = next;
          setActivePopover(next);
        },
        closePopover: (id, reason) => {
          if (childPopover || popover) {
            const context = childPopover?.context ?? popover;
            if (id !== context?.id) throw new HostRequestError('HOST_REJECTED', 'A popover may close only itself.');
            onPopoverClosedRef.current?.({ id, reason: reason ?? 'closed' });
            return;
          }
          if (activePopoverRef.current?.request.id === id) closeActivePopover(reason ?? 'closed');
        },
        setPopoverAnchorActive: (id, active) => {
          if (childPopover || popover) {
            const context = childPopover?.context ?? popover;
            if (id !== context?.id) throw new HostRequestError('HOST_REJECTED', 'A popover may report only its own activity.');
            onPopoverActivityRef.current?.(active);
            return;
          }
          if (activePopoverRef.current?.request.id !== id) return;
          clearPopoverCloseTimer();
          popoverAnchorActiveRef.current = active;
          if (!active) {
            schedulePopoverClose(activePopoverRef.current.activation, 'anchor');
          }
        },
        ...guestOpenCodePluginEffects({ guestId: requestingGuestId, currentGuest }),
      }).then((reply) => {
        if (!reply) return;
        const deliverable = ownsFrame() && frame === iframeRef.current;
        if (message.type === 'generate' && requestOwner && !(deliverable && frameDocumentRef.current === requestDocument)) {
          const late = lateGenerateResult(message.payload, reply);
          if (late) guestGenerateResults.keep(requestOwner, late);
          return;
        }
        if (deliverable) postToGuest(reply);
      });
    };

    window.addEventListener('message', onMessage);
    return () => {
      disposed = true;
      if (!childPopover) closeActivePopover('owner');
      statusControls.dispose();
      if (statusControlsRef.current === statusControls) statusControlsRef.current = null;
      clearSubscriptions();
      stopOpenTaskListening();
      stopLateGenerateListening();
      unsubscribeEvents?.();
      runtimeUnsubscribe();
      window.removeEventListener('message', onMessage);
    };
  }, [acceptMessage, acknowledgeHandshake, backgroundAction, clearPopoverCloseTimer, closeActivePopover, connectedFrame, connectFileChannel, followsMainDirectory, frameDocumentRef, frameKey, guestEnabled, guestEntry, headless, isMiniChat, popover, postToGuest, pushHostState, refreshOauth, registerResolver, retiredFrame, schedulePopoverClose, sendBackgroundAction, setOauthStatus, src, srcDoc, stopOauthPoll, surface]);

  // A project switch retires header callbacks, not the still-mounted frame's
  // workspace observers or unrelated in-flight requests.
  React.useLayoutEffect(() => { statusControlsRef.current?.retire(); }, [statusContextKey]);
  React.useLayoutEffect(() => { setResultCards(null); }, [frameKey, directory, currentSessionId]);

  React.useEffect(() => {
    if (backgroundAction && (frameStatus === 'error' || !guestEnabled)) {
      backgroundAction.complete({ ok: false, reason: 'unavailable' });
    }
  }, [backgroundAction, frameStatus, guestEnabled]);

  const backgroundMountedRef = React.useRef(false);
  React.useEffect(() => {
    backgroundMountedRef.current = true;
    return () => {
      backgroundMountedRef.current = false;
      // Strict Mode reattaches before this microtask, including while the
      // frame URL is still loading. A real unmount settles the invocation.
      queueMicrotask(() => {
        if (!backgroundMountedRef.current) backgroundAction?.complete({ ok: false, reason: 'unavailable' });
      });
    };
  }, [backgroundAction]);

  // The OAuth poll outlives listener re-attachment: it only stops when the
  // frame goes away, otherwise a parent re-render mid-authorization would
  // leave the panel reporting "not connected" after the browser round trip.
  React.useEffect(() => () => stopOauthPoll(), [frameKey, stopOauthPoll]);

  React.useEffect(() => {
    pushHostState();
  }, [pushHostState, ready, directory]);

  React.useEffect(() => {
    // A Work Status section or a file editor is not a rail tab and may be the package's only frame.
    if (headless || surface === 'status' || surface === 'file' || surface === 'popover' || catalogStatus !== 'ready' || guest?.entry) {
      return;
    }
    closeGuestTabsEverywhere(mode);
    onDismiss?.();
  }, [catalogStatus, guest?.entry, headless, mode, onDismiss, surface]);

  React.useEffect(() => {
    if (!currentSessionId || !lifecyclePhase) {
      return;
    }
    postToGuest(buildSessionLifecycleMessage({
      sessionId: currentSessionId,
      phase: lifecyclePhase,
    }));
  }, [currentSessionId, lifecyclePhase, postToGuest]);

  // A persisted plugin tab renders before the catalog answers. Silence until
  // it does; an uninstalled guest's tabs are closed by the effect above.
  if (!guest && catalogStatus !== 'ready' && catalogStatus !== 'error') {
    return null;
  }

  if (!guest || (!src && !srcDoc)) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-sm text-muted-foreground">
        {t(guest && frameStatus === 'loading' ? 'common.loading' : 'contextPanel.plugin.loadFailed')}
      </div>
    );
  }

  if (!guestEnabled) {
    return null;
  }

  return (
    <>
      {resultCards && resultCards.directory === directory && resultCards.sessionId === currentSessionId && resultCards.cards.length > 0 ? (
        <GuestResultCards request={resultCards} guestId={guestId} sessionId={currentSessionId} />
      ) : null}
      <iframe
      ref={iframeRef}
      key={frameKey}
      title={localizeBuiltInGuest(guest, t).name}
      srcDoc={shell}
      sandbox="allow-scripts"
      className={cn(
        'h-full w-full min-h-0 min-w-0 border-0 overflow-hidden',
        // The attach window and the Work Status card draw their own chrome behind the page.
        surface === 'dialog' || surface === 'status' || surface === 'popover' ? 'bg-transparent' : 'bg-[var(--surface-background)]',
      )}
      onLoad={() => {
        if (!popoverHost && !popover) closeActivePopover('owner');
        if (popoverHost?.focus && isActiveRef.current?.()) iframeRef.current?.focus();
        // A kept-alive iframe can navigate again after its scoped URL token
        // expires. Recover on navigation, never by periodically reloading a
        // healthy extension and discarding its in-memory state.
        if (recoverExpiredNavigation()) return;
        pageDirty.handleLoad();
      }}
      />
      {activePopover ? (
        <GuestPopover
          position={activePopover.position}
          focused={Boolean(activePopover.request.focus)}
          label={localizeBuiltInGuest(guest, t).name}
          ownerFrame={iframeRef.current}
          onClose={(reason) => closeActivePopover(reason)}
          onEnter={() => {
            popoverOverlayActiveRef.current = true;
            clearPopoverCloseTimer();
          }}
          onLeave={() => {
            popoverOverlayActiveRef.current = false;
            schedulePopoverClose(activePopover.activation, 'outside');
          }}
          onOutsideHover={() => {
            if (!popoverAnchorActiveRef.current && !popoverOverlayActiveRef.current && popoverCloseTimerRef.current !== null) return;
            popoverAnchorActiveRef.current = false;
            popoverOverlayActiveRef.current = false;
            schedulePopoverClose(activePopover.activation, 'outside');
          }}
        >
          {/* Floats over the app, so never on a docked panel's page. */}
          <DockedPanelSurfaceContext.Provider value={false}>
          <PluginPane
            mode={mode}
            surface="popover"
            item={null}
            popoverHost={{
              entry: activePopover.entry,
              directory: activePopover.directory,
              context: { id: activePopover.request.id, data: activePopover.request.data },
              activation: activePopover.activation,
              focus: Boolean(activePopover.request.focus),
            }}
            isActive={() => getGuestPopoverController(document).authorize(activePopover.activation)}
            onResize={(height) => {
              const current = activePopoverRef.current;
              const frame = iframeRef.current;
              if (!current || current.activation !== activePopover.activation || !frame
                || !getGuestPopoverController(document).authorize(current.activation)) return;
              // The guest reports content height; include the host's two border pixels.
              const nextHeight = Math.max(GUEST_POPOVER_HEIGHT_MIN, Math.min(GUEST_POPOVER_HEIGHT_MAX, height + 2));
              if (current.request.height === nextHeight) return;
              const bounds = frame.getBoundingClientRect();
              const request = { ...current.request, height: nextHeight };
              const position = positionGuestPopover({
                ...request,
                frame: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height,
                  clientWidth: frame.clientWidth, clientHeight: frame.clientHeight },
                viewport: { width: window.innerWidth, height: window.innerHeight },
              });
              if (!position) { closeActivePopover('anchor'); return; }
              const next = { ...current, request, position };
              activePopoverRef.current = next;
              setActivePopover(next);
            }}
            onPopoverClosed={(event) => {
              if (activePopoverRef.current?.request.id === event.id) closeActivePopover(event.reason);
            }}
            onPopoverActivity={(active) => {
              if (activePopoverRef.current?.activation !== activePopover.activation) return;
              popoverOverlayActiveRef.current = active;
              if (active) clearPopoverCloseTimer();
              else schedulePopoverClose(activePopover.activation, 'outside');
            }}
          />
          </DockedPanelSurfaceContext.Provider>
        </GuestPopover>
      ) : null}
    </>
  );
};
