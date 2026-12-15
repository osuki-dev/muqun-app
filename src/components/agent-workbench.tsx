import { SessionDraftNotice } from './session-draft-notice';
import { useSessionDraft } from '@/hooks/use-session-draft';
import { hasTaskChildren, isAssignedBot } from '@/lib/agent-task-sessions';
import { useServerTasks } from '@/hooks/use-server-tasks';
import { agentEntryPreviews } from '@/lib/agent-entry-preview';
import { useForegroundAgentSession } from '@/hooks/use-foreground-agent-session';
import { describeConnectionError } from '@/lib/network-error';
import { isAgentSessionPreparingAt, sessionPreparationSource } from '@/lib/agent-session-prepare';
import { isPreparingSessionHistory, sessionReadFeedback } from '@/lib/session-read-feedback';
import {
  bindForegroundSessionAgents,
  foregroundSessionAgent,
} from '@/lib/foreground-session-activation';
import { AgentSessionActivationNotice } from '@/components/agent-session-activation-notice';
import { AgentRuntimeNotice } from '@/components/agent-runtime-notice';
import { createQuestionDrafts } from '@/lib/agent-question-drafts';
import {
  matchesRuntimeTerminal,
  nativeAgentInteraction,
  replaceAgentTranscript,
  terminalPromptInput,
  type AgentSessionRuntime,
} from '@/lib/agent-session-runtime';
import { useGatewayGeneration } from '@/stores/gateway-connection-generation';
import {
  canMutateAgentSession,
  type AgentSessionAction,
  canSendAgentPrompt,
  canReplyAgentForm,
  confirmedAgentModel,
  stagedAgentModelFor,
  type StagedAgentModel,
} from '@/lib/agent-runtime-controls';
import { PAD_LAYOUT_MIN_WIDTH } from '@/lib/responsive-layout';
import { useRootRouteName } from '@/hooks/use-root-route-name';
import { sideInsetPadding, useSideInsets } from '@/hooks/use-side-insets';
import { useStore } from 'zustand';
import { createAgentTranscriptStore } from '@/stores/agent-transcript';
import { GuideCommand } from '@/components/guide-command';
import { useFleetPeers } from '@/stores/fleet-peers';
import {
  buildSessionMentionToken,
  resolveComposerHandoff,
  summarizeMentionAgentQuota,
  type MentionAgent,
  type MentionComputer,
  type MentionSession,
} from '@/lib/composer-mentions';
import { canReadAgentAccountLimits, type AgentAccountLimits } from '@/lib/agent-account-limits';
import { readAgentAccountLimits } from '@/lib/agent-account-limits-client';
import { useToolCallDetailStore } from '@/stores/tool-call-detail';
import { AgentTranscriptList } from '@/components/agent-transcript-list';
import { useBackToClose } from '@/hooks/use-back-to-close';
import { useLatestReader, useLatestRef, useStableHandler } from '@/hooks/use-render-refs';
import { useSessionRevealRequest } from '@/hooks/use-session-reveal';
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  View,
  StyleSheet,
  ActivityIndicator,
  NativeScrollEvent,
  NativeSyntheticEvent,
  RefreshControl,
  Share,
  useWindowDimensions,
} from 'react-native';
import { useIsFocused, useNavigation, usePathname, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Dialog, useThemeTokens, useToast, PressableScale, Text } from '@osuki-dev/ui';
import { useLingui as useLinguiRuntime } from '@lingui/react';
import { Trans, useLingui } from '@lingui/react/macro';
import { AgentIcon, RepositoryIcon, AddItemIcon, RefreshIcon, CloseIcon } from '@/icons';
import { type LegendListRef } from '@legendapp/list/react-native';
import { JumpToLatestPill } from '@/components/jump-to-latest-pill';
import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import { usePaneChatMarkdownStyle } from '@/components/pane-chat-blocks';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { withAlpha } from '@/lib/color';
import { DURATION, fadeIn, fadeInDown, fadeOut, fadeOutUp, riseIn, timing } from '@/lib/motion';
import { emptyCardBottomReserve, emptyCardTopReserve } from '@/lib/agent-empty-layout';
import { StatusDot } from '@/components/status-dot';
import {
  badgeLoadsAllowed,
  workspaceMissingState,
  type WorkspaceMissingState,
} from '@/lib/agent-workspace-missing';
import { AgentTranscriptSkeleton } from '@/components/agent-transcript-skeleton';
import {
  AGENT_TIMELINE_GROUPS_CAPABILITY,
  getAgentSessionSnapshot,
  moveAgentSession,
  sessionWorktreeName,
  listAgentWorktrees,
  listAgentSessions,
  listAgentSessionPage,
  sameDirectory,
  createAgentSession,
  sendAgentPrompt,
  abortAgentSession,
  switchAgentModel,
  switchAgentMode,
  getAgentAutoApprove,
  setAgentAutoApprove,
  nativeAutoApprove,
  replyAgentPermission,
  replyAgentForm,
  getAgentVcsDiff,
  getAgentVcsFiles,
  getAgentCatalog,
  selectableModes,
  peekAgentCatalog,
  loadEarlierAgentTimeline,
  getAgentProjects,
  openAgentSessionStream,
  getAgentTimelineDelta,
  getAgentTimelineGroup,
  backgroundAgentSession,
  compactAgentSession,
  deleteAgentSession,
  renameAgentSession,
  forkAgentSession,
  invokeAgentSkill,
  getAgentContext,
  listAgentSessionChildrenObserved,
  listAgentSessionDescendantsObserved,
  listAgentSessionsObserved,
  listAgentShells,
  listAgentInbox,
  markAgentSessionViewed,
  cancelAgentInboxItem,
  inboxItemRecallAttachments,
  inboxItemText,
  setAgentInboxDelivery,
  stripLeadingImagePlaceholders,
  clearAgentRevert,
  commitAgentRevert,
  revertAgentSession,
  stageAgentRevert,
  exportAgentSession,
  handoffAgentSession,
  sendAgentCommand,
  orderKeyAfter,
  catalogModelInfo,
  formatModelName,
  hasRealSessionTitle,
  sessionTitleOr,
  isBusyStatus,
  type WorkspaceMissing,
  type WorktreeDirectory,
  type AgentContextUsage,
  type AgentDomainEvent,
  type AgentRunStatus,
  type AgentSessionInfo,
  type AgentSessionRevert,
  type CommandInfo,
  type FileDiffItem,
  type ShellInfo,
  type InboxItem,
  type TimelineItem,
  type ToolPart,
  type PermissionRequest,
  type FormRequest,
  type ModelRef,
  type PermissionDecision,
  type ModeInfo,
  type CatalogDefaults,
  type ModelInfo,
  type SkillInfo,
  type AgentProject,
} from '@/lib/agent-session';
import {
  isEmptyAgentCatalog,
  shouldRefetchAgentCatalog,
  type AgentCatalogScope,
} from '@/lib/agent-catalog-scope';
import { loadRememberedAgentDefaults, rememberAgentChoice } from '@/lib/agent-model-memory';
import { loadRememberedAgentSession, rememberOpenedAgentSession } from '@/lib/agent-session-memory';
import { latestSession, pickSessionToOpen } from '@/lib/agent-session-pick';
import {
  AGENT_SESSION_DEFAULTS_CAPABILITY,
  catalogModeId,
  catalogModelRef,
  resolveNewSessionDefaults,
  shownModeId,
} from '@/lib/agent-session-defaults';
import { engineFailureAction } from '@/lib/agent-engine-text';
import { dangerousPermissionReason, yoloDecision } from '@/lib/agent-permission-safety';
import {
  PermissionReplyGate,
  samePermissionReplyOwner,
  type PermissionReplyOwner,
} from '@/lib/agent-permission-replies';
import { mergeAgentSessionUpdate } from '@/lib/agent-protocol';
import {
  agentRevertPath,
  oneStepRevertTarget,
  removeTimelineItems,
  revertedMessageCount,
  stagingUnsupported,
  type OneStepRevertRequest,
} from '@/lib/agent-revert';
import {
  SESSION_HANDOFF_CAPABILITY,
  agentFeaturesFor,
  canLoadEarlierAgentTimeline,
  findAgent,
  hiddenClientCommands,
  normalizeAgentId,
  timelineEarlierUnavailableReason,
} from '@/lib/agent-discovery';
import {
  useAgentFeatures,
  useAgentsDiscoveryRefresh,
  useSelectedAgent,
} from '@/hooks/use-agent-features';
import {
  agentRequestErrorDetail,
  classifyAgentRequestError,
  classifyAgentSessionGone,
  isAgentOfflineError,
  isAgentDeliveryUnconfirmed,
} from '@/lib/agent-request-error';
import { agentDisplayName } from '@/lib/home-launch-model';
import { agentGuideFor } from '@/i18n/labels';
import { agentGuideCommand, agentGuideStart } from '@/lib/home-agent-readiness';
import { hasAgentsDiscoveryFor, useAgents } from '@/stores/agents';
import { sessionChipLead } from '@/lib/agent-session-chip';
import { useServerCapabilities } from '@/stores/server-capabilities';
import { hasObservedCapability, SESSION_DESCENDANTS_CAPABILITY } from '@/lib/server-capabilities';
import { socketReconnectDelay, WS_EVENTS_CAPABILITY } from '@/lib/gateway-socket';
import { gatewaySocketFor } from '@/lib/gateway-socket-runtime';
import { AgentActionMenu, type AgentActionMenuItem } from '@/components/agent-action-menu';
import { capText } from '@/lib/agent-tool-output';
import type { AgentClientCommandId } from '@/lib/agent-commands';
import {
  advanceSeq,
  askCatchUp,
  CATCH_UP_START,
  snapshotSettled,
  type CatchUpState,
} from '@/lib/agent-catch-up';
import {
  buildRootSessionStrip,
  buildSessionStrip,
  indexSessions,
  includeOpenedRoot,
  loadSessionDescendants,
  mergeSessionChildren,
  parentOf,
  rootOf,
  sessionsInWorkspace,
  sessionsOfAgent,
  workbenchAgentId,
  type ChildrenByParent,
  reuseUnchangedSessions,
} from '@/lib/agent-session-tree';
import { sameData } from '@/lib/same-data';
import {
  applySubtaskBlockEvent,
  descendantsOf,
  subtaskSummary,
  type SubtaskBlocks,
} from '@/lib/agent-subtasks';
import {
  agentPromptUsesOptimisticRow,
  filterUpsertItemsForGroupedTimeline,
  reconcileAgentSnapshotPending,
  sameTimeline,
  upsertTimelineItems,
} from '@/lib/agent-timeline-upsert';
import { useAppSettings } from '@/stores/app-settings';
import {
  applyCompactionEvent,
  beginCompaction,
  reconcileCompactionTimeline,
  type CompactionActivity,
} from '@/lib/agent-compaction';
import type { AgentAttachmentSendRequest } from '@/lib/agent-attachment-send';
import { earlierWindowStart, windowStartForSnapshot } from '@/lib/agent-timeline-window';
import { createAgentStreamBatch } from '@/lib/agent-stream-batch';
import { useAgentSessionState } from '@/stores/agent-session-state';
import { useAgentPermissionStore } from '@/stores/agent-permissions';
import { useInAppNotifications } from '@/stores/in-app-notifications';
import { useHomeAttention } from '@/stores/home-attention';
import { useGoneAgentSessions } from '@/stores/gone-agent-sessions';
import { useHomeRecentsStore } from '@/stores/home-recents';
import {
  isRootSessionRecent,
  recentSessionAgentId,
  removeChildSessionRecents,
  rootSessionWithStatus,
} from '@/lib/agent-home-recents';
import { useGatewayConnectionStore } from '@/stores/gateway-connection';
import type { HomeTarget } from '@/lib/home-recents';
import { sessionDeleteFailureMessage } from '@/lib/session-delete-failure';
import { useAppActive } from '@/hooks/use-app-active';
import type { SessionAsset } from '@/lib/session-assets';
import {
  EMPTY_TODOS,
  useAgentSheetBridge,
  type AgentSheetActions,
  type AgentSheetSnapshot,
} from '@/stores/agent-sheet-bridge';
import { ImagePreviewModal, type PreviewImage } from '@/components/image-preview-modal';
import { AssetViewer } from '@/components/asset-viewer';
import { assetFromToolFile, isPdfFile } from '@/lib/session-assets';
import { isThemeFilePath } from '@/lib/audio-markdown';
import { type AgentToolActions } from './agent-message-block';
import { createTranscriptFollow } from '@/lib/transcript-follow';
import { TRANSCRIPT_ESTIMATED_ITEM_SIZE } from '@/lib/transcript-sizing';

import { AgentPermissionCard } from './agent-permission-card';
import { AgentFormCard } from './agent-form-card';
import { AgentComposer, type DraftInjector } from './agent-composer';
import { runningShellCount } from '@/components/agent-background-tray';
import { AGENT_TYPE } from '@/constants/agent-type';
import {
  gatewayAuthHeaders,
  gatewayUrl,
  loadAgents,
  resolveAgentFileAsset,
} from '@/lib/gateway-client';
import { appChrome } from '@/constants/appearance';
import { useTranscriptPlate } from '@/hooks/use-transcript-plate';
import {
  claimAgentWorkbenchGlobalOwner,
  agentWorkbenchNavigationScope,
  ownsAgentWorkbenchGlobalOwner,
  releaseAgentWorkbenchGlobalOwner,
  type AgentWorkbenchGlobalOwner,
} from '@/lib/agent-workbench-global-owner';
import {
  advanceAgentWorkbenchOwnerAfterCreate,
  captureAgentPromptOwnership,
  agentWorkbenchOwnerMatches,
  agentWorkbenchRouteMatches,
  shouldPreserveNewSessionDraft,
  type AgentWorkbenchOwner,
  type AgentPromptOwnership,
} from '@/lib/agent-workbench-ownership';
import { isHomeRelativePath, settledWorkspaceDirectory } from '@/lib/agent-directory-suggest';
import { recoverWith, settleAfter, rethrow } from '@/lib/compiler-safe-control-flow';
import { promptedSessionWaitMs } from '@/lib/prompted-agent-sessions';

/**
 * How many history timeline items the workbench reveals per page. The gateway
 * timeline only supports forward deltas, so history is paged on the client by
 * growing the rendered window downwards from the latest page.
 */
const HISTORY_PAGE_SIZE = 40;

/**
 * How many root sessions one listing asks for.
 *
 * The strip draws a handful of chips and the sessions sheet lists them newest
 * first, so a bound with `order: 'desc'` cuts the oldest rather than the ones
 * anybody is looking at -- and this response is the largest single thing the
 * agent screen fetches.
 */
const SESSION_LIST_LIMIT = 50;

/**
 * How long a session that fell back to SSE waits before trying the event
 * socket again. The fallback used to last until the session was left, so one
 * bad minute on the network pinned a long session to a connection per
 * session for the rest of its life.
 */
const SOCKET_RETRY_AFTER_FALLBACK_MS = 30_000;

/**
 * How long the screen's own notice stays before it fades out by itself.
 *
 * Long enough to be read on the way past, short enough that it is gone before
 * the reader wants the space back. It is dismissible either way.
 */
const SCREEN_NOTICE_DWELL_MS = 4200;

/**
 * The gap between the header's bottom edge and the screen's own notice.
 *
 * `topInset` is the header's bottom edge (`DETAIL_HEADER_HEIGHT` below the safe
 * area, the terminal's geometry), so the notice sits just under it -- the same
 * 4pt the terminal's notice stack leaves -- and never reaches the pills.
 */
const SCREEN_NOTICE_HEADER_GAP = 4;
/** How long the "no earlier history" caption stays before it fades (ms). */
const EARLIER_UNAVAILABLE_NOTICE_MS = 4000;

/** A catalog that has not answered yet, as one object rather than a new `{}`. */
const NO_CATALOG_DEFAULTS: CatalogDefaults = {};
/** What the composer is handed for a feature the session's agent lacks. */
const NO_SKILLS: SkillInfo[] = [];
const NO_INBOX: InboxItem[] = [];
const NO_COMMANDS: CommandInfo[] = [];

/** Between a notice and the first transcript row it is standing over. */
const NOTICE_RESERVE_GAP = 8;

/** The caller's sentences for each kind of failure, in the agent's own name. */
interface AgentErrorSentences {
  /** The agent is not answering, and how to start it. */
  offline: string;
  /** The agent answered and said no; wraps the gateway's own words. */
  refused: (message: string) => string;
  /** `feature_unsupported`: this agent cannot do what was asked. */
  unsupported: string;
  /** `invalid_agent`: the gateway does not know this agent. */
  unknownAgent: string;
  /** ACP `auth_required`: the agent is not signed in on its computer. */
  signInRequired: string;
}

/**
 * The error text to show. Every sentence is the caller's, so nothing here
 * knows one agent's command from another's; `classifyAgentRequestError`
 * decides which applies.
 */
function formatAgentErrorMessage(
  err: unknown,
  fallback: string,
  sentences: AgentErrorSentences
): string {
  if (!err) return fallback;
  const connection = describeConnectionError(err);
  if (connection) return connection;
  const reading = classifyAgentRequestError(err);
  switch (reading.kind) {
    case 'offline':
      return sentences.offline;
    case 'refused':
      return sentences.refused(reading.message);
    case 'unsupported':
      return sentences.unsupported;
    case 'unknown-agent':
      return sentences.unknownAgent;
    case 'sign-in-required':
      return sentences.signInRequired;
    case 'other':
      return reading.message;
  }
}

export interface AgentWorkbenchProps {
  /** Explicit paired server identity; never infer it from a global selection. */
  serverId: string;
  sessionId: string;
  initialAsid?: string;
  /** Directory supplied by Home's explicit new-session intent. */
  initialDirectory?: string;
  /**
   * The agent a Home entry named. Becomes the reader's pick for this server,
   * so the next new session goes there; the open session's own agent still
   * decides what the screen can do.
   */
  initialAgentId?: string;
  /** A route intent is consumed by this screen; opening `/agent` alone resumes. */
  initialIntent?: 'new';
  /** A retained task under the Home overview is mounted, but is not being read. */
  visible?: boolean;
  topInset?: number;
  bottomInset?: number;
  createNewSessionRef?: React.MutableRefObject<(() => void) | null>;
}

export const AgentWorkbench = memo(function AgentWorkbench({
  serverId,
  sessionId,
  initialAsid,
  initialDirectory,
  initialAgentId,
  initialIntent,
  visible: workspaceVisible = true,
  topInset = 0,
  bottomInset = 0,
  createNewSessionRef,
}: AgentWorkbenchProps) {
  const mountedRef = useRef(true);
  const ownerGenerationRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    ownerGenerationRef.current += 1;
    return () => {
      mountedRef.current = false;
      ownerGenerationRef.current += 1;
    };
  }, [serverId, sessionId]);
  const { t } = useLingui();
  const { _ } = useLinguiRuntime();
  const router = useRouter();
  const routeFocused = useIsFocused();
  const pathname = usePathname();
  const rootRouteName = useRootRouteName();
  const navigation = useNavigation();
  const permissionRecord = useGatewayConnectionStore((state) => state.record);
  const entryRestart = useGatewayGeneration((state) => state.restarts[serverId] ?? 0);
  const entrySource =
    permissionRecord?.serverId === serverId
      ? JSON.stringify([
          sessionId,
          sessionPreparationSource(serverId, permissionRecord, entryRestart),
        ])
      : null;
  // A durable session's provider survives a native process restart. Request and
  // acknowledgment ownership still fence restarts in useForegroundAgentSession.
  const preparationSource =
    permissionRecord?.serverId === serverId
      ? JSON.stringify([sessionId, sessionPreparationSource(serverId, permissionRecord)])
      : null;
  const readPreparationSource = useCallback(
    (includeRestart = false) => {
      const record = useGatewayConnectionStore.getState().record;
      return record?.serverId === serverId
        ? JSON.stringify([
            sessionId,
            sessionPreparationSource(
              serverId,
              record,
              includeRestart ? (useGatewayGeneration.getState().restarts[serverId] ?? 0) : 0
            ),
          ])
        : null;
    },
    [serverId, sessionId]
  );
  const [preparationBindings, setPreparationBindings] = useState(() =>
    bindForegroundSessionAgents(
      null,
      preparationSource,
      initialIntent !== 'new' && initialAsid && initialAgentId
        ? [{ asid: initialAsid, agent_id: initialAgentId }]
        : []
    )
  );
  const rootNavigation = useNavigation('/');
  const visible =
    agentWorkbenchNavigationScope({
      pathname,
      rootRouteName,
      routeFocused,
      visible: workspaceVisible,
    }) !== 'release';
  const { width } = useWindowDimensions();
  /*
    Read once here and handed down, like `topInset` and `bottomInset`: the
    rows, the floating controls and the composer all clear the same edges.
    Zero on every portrait iPhone; iPhone Duo keeps its status icons down the
    right edge. Only content is inset -- the screen behind it stays full-bleed.
  */
  const { left: leftInset, right: rightInset } = useSideInsets();
  const sideInsets = useMemo(
    () => ({ left: leftInset, right: rightInset }),
    [leftInset, rightInset]
  );
  const emptySidePadding = sideInsetPadding(sideInsets, EMPTY_GUTTER);
  const globalOwnerRef = useRef<AgentWorkbenchGlobalOwner | null>(null);
  const [globalOwnerEpoch, setGlobalOwnerEpoch] = useState(0);
  const isGlobalOwner = useCallback(
    () => ownsAgentWorkbenchGlobalOwner(globalOwnerRef.current),
    []
  );
  const releaseGlobalOwner = useCallback(() => {
    const owner = globalOwnerRef.current;
    if (!owner) return;
    if (releaseAgentWorkbenchGlobalOwner(owner)) {
      useAgentPermissionStore.getState().reset();
      useAgentSheetBridge.getState().reset();
      useAgentSessionState.getState().setSessionStatus({ running: false, title: undefined });
      useAgentSessionState.getState().setWorkspace(undefined, undefined, undefined);
      useAgentSessionState.getState().setSessionRouting({
        sessionOrder: [],
        activeAsid: undefined,
        switching: false,
        switchSession: () => {},
      });
    }
    globalOwnerRef.current = null;
  }, []);
  useEffect(() => {
    const currentOwner = globalOwnerRef.current;
    const ownsCurrentScope =
      currentOwner !== null &&
      currentOwner.serverId === serverId &&
      currentOwner.sessionId === sessionId &&
      ownsAgentWorkbenchGlobalOwner(currentOwner);
    // Blur can render before the subscribed root-route snapshot updates.
    // Read the current navigator state before releasing shared sheet data.
    const rootState = rootNavigation.getState();
    const navigationScope = agentWorkbenchNavigationScope({
      pathname,
      rootRouteName,
      routeFocused,
      visible: workspaceVisible,
      currentRootRouteName: rootState?.routes[rootState.index]?.name,
      currentRouteFocused: navigation.isFocused(),
    });
    if (navigationScope === 'focused') {
      if (!ownsCurrentScope) {
        releaseGlobalOwner();
        globalOwnerRef.current = claimAgentWorkbenchGlobalOwner({ serverId, sessionId });
        setGlobalOwnerEpoch((value) => value + 1);
      }
      return;
    }
    // A presented agent sheet keeps the focused workbench's existing owner.
    // A buried workbench has no token here, so it cannot steal the sheet's
    // bridge merely because every route observes the same pathname.
    if (navigationScope === 'owned-overlay' && ownsCurrentScope) return;
    releaseGlobalOwner();
  }, [
    navigation,
    pathname,
    releaseGlobalOwner,
    rootNavigation,
    rootRouteName,
    routeFocused,
    serverId,
    sessionId,
    workspaceVisible,
  ]);
  useEffect(() => () => releaseGlobalOwner(), [releaseGlobalOwner]);
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const { showToast, dismissToast } = useToast();
  const readFeedback = sessionReadFeedback(showToast, dismissToast);
  const surfaceBackground = useSurfaceBackground();
  const markdownStyle = usePaneChatMarkdownStyle();
  const listRef = useRef<LegendListRef>(null);
  const [scrollToSentRow, setScrollToSentRow] = useState<string>();
  const injectDraftRef = useRef<DraftInjector | null>(null);

  /**
   * The screen's own notice, under the header rather than over it.
   *
   * "New session" used to be an app-wide toast, and an app-wide toast is
   * placed against the safe-area inset -- which is exactly where this screen's
   * workspace pill and new-session control live, so the one notice the reader
   * did not ask for covered the two controls they did. This one belongs to the
   * screen, so it can start below the chrome, and it is dismissible.
   */
  const [screenNotice, setScreenNotice] = useState<{
    id: number;
    title: string;
    body: string;
  } | null>(null);
  /**
   * The screen's other notice: the workspace folder is gone, and it stays.
   *
   * Not a toast and not on a timer -- it is not news about something that
   * happened, it is the state of the ground under this session, true until the
   * reader moves it somewhere that exists. It carries the one action that
   * changes that. See `badgeLoads` below for what it also stops.
   */
  const [workspaceMissing, setWorkspaceMissing] = useState<WorkspaceMissingState | null>(null);
  const screenNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showScreenNotice = useCallback((title: string, body: string) => {
    if (screenNoticeTimerRef.current) clearTimeout(screenNoticeTimerRef.current);
    setScreenNotice({ id: Date.now(), title, body });
    screenNoticeTimerRef.current = setTimeout(() => setScreenNotice(null), SCREEN_NOTICE_DWELL_MS);
  }, []);
  useEffect(
    () => () => {
      if (screenNoticeTimerRef.current) clearTimeout(screenNoticeTimerRef.current);
    },
    []
  );

  // Only screen-owned conditions reserve space. Global notifications float
  // independently and must not resize the transcript or move its viewport.
  const [screenNoticeHeight, setScreenNoticeHeight] = useState(0);
  const noticeReserve = useSharedValue(0);
  const reserved =
    screenNotice || workspaceMissing ? topInset + SCREEN_NOTICE_HEADER_GAP + screenNoticeHeight : 0;
  const reservedWithGap = reserved > 0 ? reserved + NOTICE_RESERVE_GAP : 0;
  useEffect(() => {
    noticeReserve.set(withTiming(reservedWithGap, timing('dropdown')));
  }, [reservedWithGap, noticeReserve]);
  const transcriptAreaStyle = useAnimatedStyle(() => ({ paddingTop: noticeReserve.value }));

  /**
   * How much of the screen the composer is standing on, as measured rather
   * than guessed.
   *
   * The empty card is centred between the header and the dock, and the dock's
   * height is whatever its contents come to. It was a constant 185 before,
   * which was right on no device and worst on the two that matter: with a
   * session strip up the card sank under the dock, and with the composer
   * offline it floated well above it.
   */
  const [dockHeight, setDockHeight] = useState(0);
  const emptyBottomReserve = emptyCardBottomReserve(dockHeight, bottomInset);
  /*
    The transcript area already carries the notice's reserve as padding, so
    the card's own top padding is the rest of the header inset, not all of it.
    Animated on the same shared value the reserve is, so the card holds still
    while a notice opens and closes rather than jumping the difference.
  */
  const emptyReserveStyle = useAnimatedStyle(() => ({
    marginTop: emptyCardTopReserve(topInset, noticeReserve.value),
  }));

  /**
   * An approval notice outlives the question it asked, and should not.
   *
   * The push arrives while the app is in front, so the reader often answers
   * the card itself -- or another device does, or the agent gives up waiting.
   * The notice knew none of that and stood there until its X was pressed,
   * asking for a decision that had already been made. When the last request
   * leaves `permissions` -- which is what `agent.permission.resolved` does to
   * it -- the notices about them go too.
   */
  const wasWaitingRef = useRef(false);

  const [sessions, setSessions] = useState<AgentSessionInfo[]>([]);
  /**
   * The same list, for the callbacks that only read it.
   *
   * What a new session should run is partly a question about the sessions this
   * host already has (`resolveNewSessionDefaults`), and that question is asked
   * when the reader presses something -- never during a render. A ref answers
   * it without making every session refresh rebuild the screen's handlers.
   */
  const sessionsRef = useRef<readonly AgentSessionInfo[]>(sessions);
  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);
  const sessionListRequestRef = useRef(0);
  const sessionListAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => sessionListAbortRef.current?.abort(), [serverId, sessionId]);
  const workspaceSelectionRef = useRef(0);
  const [availableAgents, setAvailableAgents] = useState<ModeInfo[]>([]);
  /**
   * Every model the host publishes, kept for the two things a `ModelRef`
   * cannot answer on its own: the name the catalogue gives it -- "Nemotron 3.5
   * Lightning Free", not this app's guess at a title from the id -- and the
   * context window, for a session the gateway stated no `limit` for.
   */
  const [catalogModels, setCatalogModels] = useState<readonly ModelInfo[]>([]);
  /**
   * What the host says it prefers, kept rather than read once and dropped.
   *
   * It was applied to the chips and then forgotten, so the create path could
   * not use it -- and a host with a real default configured deserves to have
   * it sent rather than guessed at.
   */
  const [catalogDefaults, setCatalogDefaults] = useState<CatalogDefaults>(NO_CATALOG_DEFAULTS);
  const [activeAsid, setActiveAsid] = useState<string | undefined>(initialAsid);
  const [snapshotFailure, setSnapshotFailure] = useState<{
    source: string | null;
    asid: string;
    error: unknown;
  } | null>(null);
  const snapshotError =
    snapshotFailure?.source === entrySource && snapshotFailure?.asid === activeAsid
      ? snapshotFailure?.error
      : null;
  useEffect(() => {
    if (!visible || !isGlobalOwner() || !entrySource || !activeAsid) return;
    return readFeedback.activate(JSON.stringify([entrySource, activeAsid, 'history']));
  }, [activeAsid, entrySource, globalOwnerEpoch, isGlobalOwner, readFeedback, visible]);
  const newSessionCreationRef = useRef(false);
  const promptDispatchRef = useRef(false);
  const [creatingSession, setCreatingSession] = useState(false);
  // A create response already proves this session exists. Its first snapshot
  // can still precede the first prompt's mirror events.
  const freshSessionRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (freshSessionRef.current !== activeAsid) freshSessionRef.current = undefined;
  }, [activeAsid]);
  const [sessionInfo, setSessionInfo] = useState<AgentSessionInfo | null>(null);
  const readSessionInfo = useLatestReader(sessionInfo);
  const runtime = sessionInfo?.runtime;
  const readRenderedRuntime = useLatestReader(runtime);
  const canInteractNatively = nativeAgentInteraction(runtime);
  const externalRuntime = runtime?.source !== 'native' ? runtime : undefined;
  const supportsHistoryRefresh = useServerCapabilities(
    (state) => state.byServer[serverId]?.includes('agent_session_refresh_v1') === true
  );
  const [refreshingHistory, setRefreshingHistory] = useState(false);
  /**
   * Which agent this screen is on, and which a new session would go to.
   *
   * The open session's own `agent_id` wins; before there is one, the reader's
   * pick for this server, or the gateway's first ready agent. Every gated
   * control below reads `agentFeatures`, which on a gateway too old to say
   * otherwise is the kind's whole feature set -- nothing is taken away by
   * silence.
   */
  const agentChoice = useSelectedAgent(serverId);
  const sessionAgentId = activeAsid
    ? (sessionInfo?.agent_id ??
      foregroundSessionAgent(preparationBindings, preparationSource, activeAsid) ??
      sessions.find((session) => session.asid === activeAsid)?.agent_id ??
      (activeAsid === initialAsid ? initialAgentId : undefined))
    : undefined;
  const draftIdentityReady = !activeAsid || Boolean(sessionAgentId);
  const activeAgentId = sessionAgentId ?? agentChoice.selected;
  const draftAgentId = draftIdentityReady ? (activeAgentId ?? '') : '';
  const sessionDraft = useSessionDraft(
    serverId,
    draftAgentId,
    activeAsid ?? `new:${sessionId}`,
    visible && draftIdentityReady
  );
  const agentFeatures = useAgentFeatures(serverId, activeAgentId);
  // Prompts and Stop also reach a terminal-held conversation that takes input.
  const canSendPrompts = canInteractNatively || terminalPromptInput(runtime, agentFeatures);
  const readCanSendPrompts = useLatestReader(canSendPrompts);
  const historyCapabilities = useServerCapabilities((state) => state.byServer[serverId]);
  // The model and mode memory is the computer's, shared with Home's pills; a
  // screen not yet told its computer keeps the terminal session's scope, which
  // is also where this screen wrote before (read as a fallback only).
  const memoryScope = serverId || sessionId;
  // A host that remembers the last choice answers in the catalog's `defaults`.
  const catalogRemembers = useServerCapabilities(
    (state) => state.byServer[serverId]?.includes(AGENT_SESSION_DEFAULTS_CAPABILITY) === true
  );
  const supportsRemoteEarlier = canLoadEarlierAgentTimeline(historyCapabilities, agentFeatures);
  const earlierUnavailableReason = timelineEarlierUnavailableReason(
    historyCapabilities,
    findAgent(agentChoice.agents, activeAgentId)?.features
  );
  /**
   * The "no earlier history here" caption is a note on arrival, not a fixture:
   * it says its piece for a few seconds when a session opens and then leaves
   * the top of the transcript to the first message. The session it has
   * already said it for is remembered, so a re-render does not bring it back;
   * a different session, or a reason that changes under the reader, gets its
   * own few seconds.
   */
  const [earlierNoticeDoneFor, setEarlierNoticeDoneFor] = useState<string | null>(null);
  const earlierNoticeKey = activeAsid ? `${activeAsid}:${earlierUnavailableReason ?? ''}` : null;
  useEffect(() => {
    if (!earlierNoticeKey || !earlierUnavailableReason) return;
    const timer = setTimeout(
      () => setEarlierNoticeDoneFor(earlierNoticeKey),
      EARLIER_UNAVAILABLE_NOTICE_MS
    );
    return () => clearTimeout(timer);
  }, [earlierNoticeKey, earlierUnavailableReason]);
  const earlierNoticeShown =
    earlierUnavailableReason !== null &&
    earlierNoticeKey !== null &&
    earlierNoticeDoneFor !== earlierNoticeKey;
  /**
   * The agent every catalog and project read names, or none on a gateway
   * without discovery (it drives one agent and predates the parameter).
   *
   * Named whenever there is discovery, the default agent too: asked without
   * one, a multi-agent gateway merges every agent's catalog, and a DeepSeek
   * session's mode sheet listed OpenCode's agents beside its own presets.
   */
  const agentsDiscovered = useAgents(
    useCallback((state) => Boolean(state.index.servers[serverId]?.agents), [serverId])
  );
  const catalogAgentId = agentsDiscovered ? normalizeAgentId(activeAgentId) : undefined;
  /**
   * The agent whose sessions the strip, the sessions sheet and the listing
   * show. Each session belongs to one agent, and a DeepSeek workbench drawing
   * OpenCode's sessions beside its own invited a tap into the wrong agent.
   * None on a gateway without discovery, which has one agent and no filter.
   */
  const listAgentId = workbenchAgentId({
    discovered: agentsDiscovered,
    sessionAgentId: sessionInfo?.agent_id,
    initialAgentId,
    selectedAgentId: agentChoice.selected,
  });
  const listAgentIdRef = useLatestRef(listAgentId);
  const activeAgentEntry = useMemo(
    () => agentChoice.agents.find((entry) => entry.id === activeAgentId),
    [agentChoice.agents, activeAgentId]
  );
  const agentName = agentDisplayName(agentChoice.agents, activeAgentId);
  const agentGuide = agentGuideFor(activeAgentEntry?.kind);
  /**
   * How to bring this agent up: its own sentence, then its command when it has
   * one -- the setup step for an agent that is running but needs setup.
   */
  const guideStatus = activeAgentEntry?.readiness ?? 'offline';
  const startSentence = _(agentGuideStart(agentGuide, guideStatus));
  const startCommand = agentGuideCommand(agentGuide, guideStatus);
  const startAdvice = [startSentence, startCommand].filter(Boolean).join('\n');
  const offlineFallback = t`${agentName} is offline`;
  /** What each kind of failed request says, in this agent's name. */
  const agentErrorSentences = useMemo<AgentErrorSentences>(
    () => ({
      offline: `${offlineFallback}\n${startAdvice}`,
      refused: (message) => t`${agentName} refused the request: ${message}`,
      unsupported: t`${agentName} does not support that action.`,
      unknownAgent: t`This computer does not know ${agentName}. Refresh the agent list and try again.`,
      signInRequired: t`${agentName} is not signed in on this computer. Sign in to it in a terminal there, then try again.`,
    }),
    [agentName, offlineFallback, startAdvice, t]
  );
  /**
   * Turns a failed request into the text to show. A ref, so the many handlers
   * that report errors read the current agent's name and start advice without
   * each depending on them; the effect keeps it current before any handler runs.
   */
  const agentErrorRef = useRef((err: unknown, fallback: string = offlineFallback) =>
    formatAgentErrorMessage(err, fallback, agentErrorSentences)
  );
  useEffect(() => {
    agentErrorRef.current = (err, fallback = offlineFallback) =>
      formatAgentErrorMessage(err, fallback, agentErrorSentences);
  }, [agentErrorSentences, offlineFallback]);
  const hiddenCommands = useMemo(() => hiddenClientCommands(agentFeatures), [agentFeatures]);
  const agentChoiceRef = useLatestRef(agentChoice);
  const markAgentUsed = useAgents((state) => state.markUsed);
  /** The new-session picker, open only while more than one agent is ready. */
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  // Back closes the agent picker before it leaves the session.
  useBackToClose(agentPickerOpen, () => setAgentPickerOpen(false));
  useAgentsDiscoveryRefresh(serverId);
  const selectAgent = agentChoice.select;
  useEffect(() => {
    if (initialAgentId) selectAgent(initialAgentId);
  }, [initialAgentId, selectAgent]);
  const [transcriptStore] = useState(createAgentTranscriptStore);
  const groupToolCalls = useAppSettings((state) => state.groupToolCalls);
  useLayoutEffect(() => {
    transcriptStore.getState().setGrouping(groupToolCalls);
  }, [transcriptStore, groupToolCalls]);
  const supportsSessionHandoff = useServerCapabilities(
    (state) => state.byServer[serverId]?.includes(SESSION_HANDOFF_CAPABILITY) === true
  );
  const currentSessionAgent = (sessionInfo?.agent_id ?? activeAgentId).toLowerCase();
  const currentSessionDir = sessionInfo?.directory;
  const readyAgentChoices = agentChoice.ready;
  const [mentionLimitsByAgent, setMentionLimitsByAgent] = useState<
    Record<string, AgentAccountLimits>
  >({});
  useEffect(() => {
    if (!supportsSessionHandoff || !activeAsid || !serverId) return;
    const targets = readyAgentChoices.filter(
      (agent) =>
        agent.visibility !== 'hidden' &&
        canReadAgentAccountLimits(historyCapabilities, agent.features)
    );
    if (targets.length === 0) return;
    const controller = new AbortController();
    let active = true;
    for (const agent of targets) {
      void readAgentAccountLimits(serverId, agent.id, controller.signal)
        .then((limits) => {
          if (!active) return;
          setMentionLimitsByAgent((prev) =>
            prev[agent.id] === limits ? prev : { ...prev, [agent.id]: limits }
          );
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      controller.abort();
    };
  }, [supportsSessionHandoff, activeAsid, serverId, readyAgentChoices, historyCapabilities]);

  const [allRootSessions, setAllRootSessions] = useState<AgentSessionInfo[]>([]);
  useEffect(() => {
    if (!supportsSessionHandoff || !activeAsid || !serverId) return;
    const controller = new AbortController();
    let active = true;
    void listAgentSessionsObserved(
      sessionId,
      { roots: true, order: 'desc', limit: 200 },
      controller.signal
    )
      .then((result) => {
        if (!active) return;
        setAllRootSessions(result.sessions);
      })
      .catch(() => {});
    return () => {
      active = false;
      controller.abort();
    };
  }, [supportsSessionHandoff, activeAsid, serverId, sessionId]);

  const mentionCandidateSessions = useMemo<AgentSessionInfo[]>(() => {
    if (allRootSessions.length === 0) return sessions;
    const seen = new Set<string>();
    const merged: AgentSessionInfo[] = [];
    for (const s of sessions) {
      if (seen.has(s.asid)) continue;
      seen.add(s.asid);
      merged.push(s);
    }
    for (const s of allRootSessions) {
      if (seen.has(s.asid)) continue;
      seen.add(s.asid);
      merged.push(s);
    }
    return merged;
  }, [sessions, allRootSessions]);

  const mentionAgents = useMemo<MentionAgent[]>(() => {
    if (!supportsSessionHandoff || !activeAsid) return [];
    const counts = new Map<string, number>();
    for (const s of mentionCandidateSessions) {
      counts.set(s.agent_id, (counts.get(s.agent_id) ?? 0) + 1);
    }
    const visible = readyAgentChoices.filter((agent) => {
      if (agent.visibility === 'hidden') return false;
      const quota = summarizeMentionAgentQuota(mentionLimitsByAgent[agent.id]);
      return quota.usable;
    });
    return [...visible]
      .sort(
        (a, b) =>
          Number(a.id.toLowerCase() === currentSessionAgent) -
            Number(b.id.toLowerCase() === currentSessionAgent) ||
          (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0)
      )
      .map((agent) => {
        const quota = summarizeMentionAgentQuota(mentionLimitsByAgent[agent.id]);
        return {
          id: agent.id,
          name: agent.name,
          current: agent.id.toLowerCase() === currentSessionAgent,
          remainingPercent: quota.remainingPercent,
          creditsLabel: quota.creditsLabel,
        };
      });
  }, [
    supportsSessionHandoff,
    activeAsid,
    currentSessionAgent,
    readyAgentChoices,
    mentionLimitsByAgent,
    mentionCandidateSessions,
  ]);

  const mentionSessions = useMemo<MentionSession[]>(() => {
    if (!supportsSessionHandoff || !activeAsid) return [];
    const taken = new Set<string>();
    const out: MentionSession[] = [];
    for (const candidate of mentionCandidateSessions) {
      if (candidate.asid === activeAsid || candidate.parent_id) continue;
      const realTitle = hasRealSessionTitle(candidate);
      const title = realTitle
        ? candidate.title
        : `${candidate.agent_id} · ${candidate.asid.slice(0, 8)}`;
      const token = buildSessionMentionToken(
        realTitle ? candidate.title : undefined,
        candidate.asid,
        taken
      );
      taken.add(token.toLowerCase());
      out.push({
        asid: candidate.asid,
        token,
        title,
        agentId: candidate.agent_id,
        ...(candidate.directory ? { directory: candidate.directory } : {}),
        sameDirectory: Boolean(currentSessionDir && candidate.directory === currentSessionDir),
        updatedMs: candidate.updated_ms,
      });
    }
    return out;
  }, [supportsSessionHandoff, activeAsid, mentionCandidateSessions, currentSessionDir]);
  // the work to. The prompt goes to the session as typed; the session's own
  // instructions already name them.
  const linkedPeers = useFleetPeers((state) => state.byServer[serverId]?.peers);
  const mentionComputers: MentionComputer[] =
    linkedPeers?.map((peer) => ({
      serverId: peer.serverId,
      // The name this computer knows the peer by: the one delegation takes.
      name: peer.name,
      reachable: peer.reachable && !peer.unauthorized,
      current: false,
      ...(peer.unauthorized ? { revoked: true } : {}),
    })) ?? [];
  const setTimeline = transcriptStore.getState().setTimeline;
  const timelineEmpty = useStore(transcriptStore, (state) => state.timeline.length === 0);
  const transcriptChildren = useStore(transcriptStore, (state) => {
    const ids = new Set<string>();
    const collect = (item: TimelineItem | undefined) => {
      if (item?.part.type === 'tool' && item.part.child_session_id)
        ids.add(item.part.child_session_id);
    };
    for (const entry of state.timeline) {
      if (entry.part.type === 'tool_group') {
        collect(entry.part.single_item);
        collect(entry.part.latest);
        for (const surfaced of entry.part.surfaced ?? []) collect(surfaced);
        for (const inner of state.expandedGroups[entry.part.group_id] ?? []) collect(inner);
      } else {
        collect(entry);
      }
    }
    return JSON.stringify([...ids]);
  });
  // Index into `timeline` where the rendered window starts; history above it is
  // paged in on demand so entering a session lands on the latest messages.
  const [windowStart, setWindowStart] = useState(0);
  // Whether a pull for earlier history is still being answered.
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlierExhausted, setEarlierExhausted] = useState(false);
  const historyCursorRef = useRef<string | null | undefined>(undefined);
  const historyPagingRef = useRef(false);
  /**
   * Where the rendered window starts, mirrored for the resync path.
   *
   * A ref rather than a dependency: `loadSnapshot` is what the snapshot effect
   * runs, and taking `windowStart` as a dependency would refetch the whole
   * session every time the reader pulled in a page of history.
   */
  const windowStartRef = useRef(0);
  useEffect(() => {
    windowStartRef.current = windowStart;
  }, [windowStart]);
  /**
   * The session on screen, for the answers that arrive later.
   *
   * A catch-up request started for one session can land after the reader has
   * switched to another; the answer is then about a transcript that is no
   * longer on screen, and applying it would splice one session's rows into
   * another's.
   */
  const activeAsidRef = useRef<string | undefined>(initialAsid);
  // Metadata and timeline events can arrive in one batch before React commits.
  // Their imperative guard must see the last observed owner immediately.
  const observedRuntimeRef = useRef<{
    serverId: string;
    asid: string;
    runtime?: AgentSessionRuntime;
  } | null>(null);
  const readRuntime = useCallback(() => {
    const observed = observedRuntimeRef.current;
    return observed?.serverId === serverId && observed.asid === activeAsidRef.current
      ? observed.runtime
      : readRenderedRuntime();
  }, [readRenderedRuntime, serverId]);
  useEffect(() => {
    activeAsidRef.current = activeAsid;
    historyCursorRef.current = undefined;
    historyPagingRef.current = false;
    setEarlierExhausted(false);
    transcriptStore.getState().resetGroups();
  }, [activeAsid, serverId, entrySource, transcriptStore]);
  // Opening a session answers its question notices: the form is on screen now.
  useEffect(() => {
    if (activeAsid) useInAppNotifications.getState().dismissQuestions(activeAsid, serverId);
  }, [activeAsid, serverId]);
  /**
   * Whether the app is in front, for the stream handler.
   *
   * A ref rather than a dependency: taking `appActive` into `handleStreamEvent`
   * would tear the SSE connection down and rebuild it every time the reader
   * switched apps, which is the one moment a stream should be left alone.
   */
  const appActiveRef = useRef(true);
  /** The workspace on screen, for the calls that are made outside a render. */
  const activeDirectoryRef = useRef<string | undefined>(initialDirectory);
  // Declared ahead of the callbacks that reach them: React Compiler reads a
  // ref or a setter used above its own declaration as an access out of order
  // and declines to compile the workbench. Each is described where it is used.
  const openedAsidRef = useRef<string | undefined>(undefined);
  const entryIntentRef = useRef<string | null>(null);
  const snapshotReadRef = useRef(0);
  const appliedSnapshot = useRef<{
    source: string | null;
    asid: string;
    seq: number;
    request: number;
  } | null>(null);
  const entryRead = useRef<{ source: string; asid: string; promise: Promise<void> } | null>(null);
  const selectionRevision = useRef(0);
  const [displaySource, setDisplaySource] = useState(entrySource);
  const catchUpRef = useRef<() => void>(() => {});
  const handleCreateNewSessionRef = useRef<((agentId?: string) => Promise<void>) | null>(null);
  const [worktreeRevision, setWorktreeRevision] = useState(0);
  const captureWorkbenchOwner = useCallback(
    (asid: string | undefined, directory: string | undefined): AgentWorkbenchOwner => ({
      serverId,
      sessionId,
      generation: ownerGenerationRef.current,
      asid,
      directory,
    }),
    [serverId, sessionId]
  );
  const ownsWorkbench = useCallback(
    (captured: AgentWorkbenchOwner): boolean =>
      mountedRef.current &&
      agentWorkbenchOwnerMatches(
        captured,
        captureWorkbenchOwner(activeAsidRef.current, activeDirectoryRef.current)
      ) &&
      useGatewayConnectionStore.getState().record?.serverId === captured.serverId,
    [captureWorkbenchOwner]
  );
  const homeTargetFor = useCallback(
    (
      asid: string | undefined,
      directory: string | undefined,
      reportedAgentId?: string
    ): Extract<HomeTarget, { kind: 'agent-session' }> | null => {
      if (
        !serverId ||
        !sessionId ||
        !asid ||
        !directory ||
        useGatewayConnectionStore.getState().record?.serverId !== serverId
      ) {
        return null;
      }
      const agentId = recentSessionAgentId(
        asid,
        readSessionInfo(),
        sessionsRef.current,
        reportedAgentId
      );
      return {
        kind: 'agent-session',
        serverId,
        sessionId,
        directory,
        asid,
        ...(agentId ? { agentId } : {}),
      };
    },
    [serverId, sessionId, readSessionInfo]
  );
  /**
   * An auto-title or explicit rename changes display metadata only. Updating a
   * recent row must never count as another visit, because doing so would move
   * it ahead of targets the reader opened later.
   */
  const syncHomeRecentTitle = useCallback(
    (asid: string, title: string, directory?: string, agentId?: string) => {
      if (!hasRealSessionTitle({ asid, title })) return;
      const knownDirectory =
        directory ??
        (asid === activeAsidRef.current
          ? activeDirectoryRef.current
          : sessionsRef.current.find((session) => session.asid === asid)?.directory);
      const target = homeTargetFor(asid, knownDirectory, agentId);
      if (target) void useHomeRecentsStore.getState().updateTitle(target, title);
    },
    [homeTargetFor]
  );
  const syncHomeRecentObservation = useCallback(
    (info: AgentSessionInfo, observedAtMs: number = Date.now()) => {
      if (!isRootSessionRecent(info)) return;
      const target = homeTargetFor(info.asid, info.directory, info.agent_id);
      if (!target) return;
      void useHomeRecentsStore.getState().observeSession(target, {
        status: info.status,
        observedAtMs,
      });
    },
    [homeTargetFor]
  );
  const syncHomeRecentStatus = useCallback(
    (asid: string, status: AgentSessionInfo['status']) => {
      const root = rootSessionWithStatus(sessionsRef.current, asid, status);
      if (root) syncHomeRecentObservation(root);
    },
    [syncHomeRecentObservation]
  );
  /**
   * The directory the open session said it was in.
   *
   * What tells "the reader switched workspace" from "the session we just opened
   * told us where it lives" -- only the first is worth re-listing for.
   */
  const snapshotDirectoryRef = useRef<string | undefined>(undefined);
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const permissionTargetsRef = useRef(
    new Map<string, Extract<HomeTarget, { kind: 'agent-session' }>>()
  );
  useEffect(() => {
    if (permissions.length > 0) {
      wasWaitingRef.current = true;
      return;
    }
    if (!wasWaitingRef.current) return;
    wasWaitingRef.current = false;
    useInAppNotifications.getState().dismissKind('approval');
  }, [permissions.length]);
  const [forms, setForms] = useState<FormRequest[]>([]);
  // What is waiting behind the current turn, as the gateway last stated it.
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  /**
   * A rollback that is staged and not yet applied.
   *
   * `info.revert` on a cold open, `agent.revert.changed` while the screen is
   * live. It is the plate above the composer, and it is the whole of what makes
   * `/undo` answerable: the one-shot route it used to call rolled back on the
   * spot, with no statement of what it had taken.
   */
  const [stagedRevert, setStagedRevert] = useState<AgentSessionRevert | null>(null);
  const [revertBusy, setRevertBusy] = useState(false);
  /**
   * The one-step rollback the reader is being asked about: the session it was
   * asked on and the message it would go back to. Set only for an agent that
   * cannot stage a rollback.
   */
  const [oneStepRevert, setOneStepRevert] = useState<OneStepRevertRequest | null>(null);
  // A compaction in flight, which is a pill above the composer rather than a
  // row: the row lands in the timeline when the boundary is reached.
  const [compactionState, setCompaction] = useState<CompactionActivity | null>(null);
  const compaction = compactionState?.asid === activeAsid ? compactionState : null;
  /**
   * Where this session is in the gateway's event sequence, and whether a
   * catch-up is owed. See `lib/agent-catch-up.ts`: the marker is raised, never
   * assigned, and a catch-up asked for before the first snapshot is remembered
   * rather than dropped. A ref, never state: bumping it must not re-run the
   * stream effect or re-render anything.
   */
  const syncRef = useRef<CatchUpState>(CATCH_UP_START);
  const selectAsid = useStableHandler((nextAsid: string | undefined) => {
    if (activeAsidRef.current === nextAsid) return;
    selectionRevision.current++;
    const leaving = activeAsidRef.current;
    if (leaving && appliedSnapshot.current?.asid === leaving)
      agentEntryPreviews.remember(
        appliedSnapshot.current.source,
        leaving,
        transcriptStore.getState().timeline
      );
    appliedSnapshot.current = null;
    const cached = nextAsid
      ? agentEntryPreviews.read(readPreparationSource(true), nextAsid)
      : undefined;
    transcriptStore.getState().resetGroups();
    setTimeline(cached ?? [], 0);
    setSessionInfo(null);
    windowStartRef.current = 0;
    setWindowStart(0);
    setPermissions([]);
    setForms([]);
    setInbox([]);
    setCompaction(null);
    syncRef.current = CATCH_UP_START;
    activeAsidRef.current = nextAsid;
    setActiveAsid(nextAsid);
  });
  const [loading, setLoading] = useState(true);
  /**
   * Home's dock opened this session right after creating it and sending its
   * first prompt. Its first snapshot can be empty -- the engine has not
   * mirrored the prompt yet -- and an empty timeline is not a new session, so
   * the transcript keeps its loading shape until a row arrives or the short
   * wait runs out (`prompted-agent-sessions.ts`).
   */
  const [awaitingFirstRow, setAwaitingFirstRow] = useState(
    () => promptedSessionWaitMs(serverId, initialAsid) > 0
  );
  useEffect(() => {
    if (!awaitingFirstRow) return;
    const timer = setTimeout(
      () => setAwaitingFirstRow(false),
      promptedSessionWaitMs(serverId, initialAsid)
    );
    return () => clearTimeout(timer);
  }, [awaitingFirstRow, serverId, initialAsid]);
  const [hasDiffs, setHasDiffs] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  /*
    Whether the reader is browsing history, and whether anything arrived while
    they were: together, the two facts the jump-to-latest pill is drawn from.
    New output never moves their viewport, so the pill is the whole of what the
    transcript is allowed to do about it.

    Held outside React because `onScroll` fires on every frame of every drag,
    and as `useState` here each of those frames re-rendered this whole
    component -- composer, header, sheets, footer and the list's element tree
    -- to decide whether one pill was on screen. Exactly one view reads these,
    so exactly one view subscribes. See `lib/transcript-follow.ts`.
  */
  const follow = useMemo(() => createTranscriptFollow(), []);
  const reducedMotion = useReducedMotion();
  const maintainTranscriptEnd = useMemo(() => ({ animated: !reducedMotion }), [reducedMotion]);

  // Attachment image preview. The shared lightbox, not a second copy of it:
  // `ImagePreviewModal` already owns pinch, drag-to-dismiss and the paging.
  const [previewAlbum, setPreviewAlbum] = useState<{
    uris: readonly string[];
    index: number;
  } | null>(null);
  const previewImage = useCallback((uri: string, album?: readonly string[]) => {
    const uris = album && album.length > 0 ? album : [uri];
    setPreviewAlbum({ uris, index: Math.max(0, uris.indexOf(uri)) });
  }, []);
  // A file a tool returned -- a PDF from `read`, say -- opened in the same
  // viewer the artifacts list uses rather than in a second one.
  const [openToolAsset, setOpenToolAsset] = useState<SessionAsset | null>(null);

  const gatewayGeneration = useGatewayGeneration((state) => state.byServer[serverId]);
  const questionDraftOwner = JSON.stringify([serverId, sessionId, activeAsid, gatewayGeneration]);
  const [questionDrafts] = useState(createQuestionDrafts);
  useEffect(() => {
    questionDrafts.enter(questionDraftOwner);
  }, [questionDrafts, questionDraftOwner]);
  const handleQuestionDraftChange = useCallback(
    (request: FormRequest, field: string, value: unknown) => {
      if (activeAsidRef.current !== activeAsid || !canReplyAgentForm(request, readRuntime()))
        return;
      questionDrafts.edit(questionDraftOwner, request, field, value);
    },
    [activeAsid, readRuntime, questionDrafts, questionDraftOwner]
  );
  const [stagedModels, setStagedModels] = useState<Record<string, StagedAgentModel>>({});
  const nextTurnModel = stagedAgentModelFor(
    activeAsid ? stagedModels[activeAsid] : undefined,
    serverId,
    activeAsid,
    gatewayGeneration
  );
  const stagesNextTurnModel = agentFeatures.extra.modelSelectionScope === 'next_turn';
  const [selectedModel, setSelectedModel] = useState<ModelRef | undefined>(undefined);
  /**
   * The agent the session runs, and whether the *reader* chose it.
   *
   * It used to start as `'build'` and be sent on every session create, which
   * overrode whatever the host had configured. The contract is explicit about
   * this: omitting `model` and `agent` is how a new session gets the user's own
   * defaults, and the gateway no longer substitutes one. So what is sent on a
   * create is what the reader picked, and nothing when they have picked
   * nothing -- while the chips still show the catalog's `defaults`, so the
   * screen is not blank about which model is about to run.
   */
  const [selectedAgent, setSelectedAgent] = useState<string | undefined>(undefined);
  const pickedAgentRef = useRef(false);
  const pickedModelRef = useRef(false);
  const [manualModelOverride, setManualModelOverride] = useState(false);
  const manualModelSessionRef = useRef(activeAsid);
  useEffect(() => {
    const previousAsid = manualModelSessionRef.current;
    if (previousAsid && previousAsid !== activeAsid) setManualModelOverride(false);
    manualModelSessionRef.current = activeAsid;
  }, [activeAsid]);
  const permissionOwner = useMemo(
    () => ({
      scope: JSON.stringify([serverId, sessionId, activeAgentId, activeAsid, gatewayGeneration]),
      connection: permissionRecord,
    }),
    [serverId, sessionId, activeAgentId, activeAsid, gatewayGeneration, permissionRecord]
  );
  // The auto-approve switch is the agent's own bypass mode, switched by the
  // gateway for this session; it exists only where the agent has such a
  // session-scoped control (`features.autoApprove`).
  const autoApprove = useMemo(() => nativeAutoApprove(agentFeatures), [agentFeatures]);
  const canAutoApprove = Boolean(
    activeAsid &&
    permissionRecord?.serverId === serverId &&
    canInteractNatively &&
    agentFeatures.toolApprovals &&
    autoApprove.scope === 'session'
  );
  const [permissionReplies] = useState(() => new PermissionReplyGate());
  const [yoloOwner, setYoloOwner] = useState<PermissionReplyOwner | null>(null);
  const yoloMode = canAutoApprove && samePermissionReplyOwner(yoloOwner, permissionOwner);
  const readAutoPermission = useLatestReader({
    owner: permissionOwner,
    allowed: canAutoApprove,
    enabled: yoloMode,
    asid: activeAsid,
    generation: gatewayGeneration,
  });
  useEffect(() => {
    permissionReplies.enter(permissionOwner);
    if (!canAutoApprove || !samePermissionReplyOwner(yoloOwner, permissionOwner))
      setYoloOwner(null);
  }, [permissionReplies, permissionOwner, canAutoApprove, yoloOwner]);
  // The switch shows what the agent reports for this session, read on open;
  // it is never assumed from what was last tapped.
  useEffect(() => {
    if (!canAutoApprove || !activeAsid) return;
    let cancelled = false;
    const owner = permissionOwner;
    getAgentAutoApprove(activeAsid)
      .then((state) => {
        if (!cancelled) setYoloOwner(state.enabled === true ? owner : null);
      })
      .catch((err) => console.warn('Could not read auto-approve state:', err));
    return () => {
      cancelled = true;
    };
  }, [canAutoApprove, activeAsid, permissionOwner]);
  const setYoloMode = useCallback(
    (next: boolean) => {
      const environment = readAutoPermission();
      setYoloOwner(next && environment.allowed ? environment.owner : null);
    },
    [readAutoPermission]
  );
  // The model the workbench has actually settled on, tracked in a ref so the
  // catalog's async default cannot clobber the session model the server
  // restored: whichever source writes first wins, but a session's own model
  // must never be overwritten by the catalog catch-all afterwards.
  const appliedModelRef = useRef<ModelRef | undefined>(undefined);

  const applySelectedModel = useCallback((model: ModelRef | undefined) => {
    appliedModelRef.current = model;
    setSelectedModel(model);
  }, []);

  /**
   * What a `POST /api/agent-sessions` carries.
   *
   * The model follows the selected agent's configuration before unrelated
   * remembered choices. A model explicitly picked in this run still wins.
   *
   * "Chose" used to mean "chose since this app was launched", which made a
   * relaunch forget the model the reader had been working on all week. It now
   * reaches the store, the sessions already on this host, the catalog's
   * defaults and -- last -- the catalog's first free model, because omitting
   * `model` is only safe on a host that has a default configured. See
   * `lib/agent-session-defaults.ts` for the whole ladder and why its bottom
   * rung is not "send nothing".
   *
   * `sessionsRef` rather than `sessions`: the list is refreshed on every turn
   * boundary, and this callback is a dependency of most of the screen's
   * handlers. Reading it through a ref keeps a session list arriving from
   * rebuilding them all.
   */
  const newSessionParams = useCallback(
    (directory?: string, agentId?: string) => {
      // Named only on a gateway that has said which agents it drives: an older
      // gateway has one agent and no `agent_id` to read.
      const agent = hasAgentsDiscoveryFor(serverId)
        ? (agentId ?? agentChoiceRef.current.selected)
        : undefined;
      return {
        ...resolveNewSessionDefaults({
          picked: {
            ...(pickedAgentRef.current && selectedAgent ? { mode: selectedAgent } : {}),
            ...(pickedModelRef.current && selectedModel ? { model: selectedModel } : {}),
          },
          ...loadRememberedAgentDefaults(memoryScope, directory, agent, sessionId),
          catalogRemembers,
          // Another agent's sessions ran another agent's models and modes.
          sessions: sessionsOfAgent(sessionsRef.current, agent),
          ...(directory ? { directory } : {}),
          catalogDefaults,
          models: catalogModels,
          modes: availableAgents,
        }),
        ...(directory ? { directory } : {}),
        ...(agent ? { agentId: agent } : {}),
      };
    },
    [
      selectedAgent,
      selectedModel,
      sessionId,
      memoryScope,
      catalogRemembers,
      serverId,
      agentChoiceRef,
      catalogDefaults,
      catalogModels,
      availableAgents,
    ]
  );
  const [showReasoning, setShowReasoning] = useState<boolean>(true);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  // The catalog's own slash commands, which go to `POST …/command` rather than
  // into the prompt as text.
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  /**
   * Everything still in the model's context, i.e. after the last compaction.
   *
   * Not the same number as `info.tokens`, which is what the session has spent
   * in total: a compaction drops the first and leaves the second alone, and a
   * gauge drawn from the spend would never come down.
   */
  const [fetchedContextUsage, setContextUsage] = useState<{
    serverId: string;
    asid: string;
    usage: AgentContextUsage;
  } | null>(null);
  const contextUsage =
    sessionInfo?.context_usage ??
    (fetchedContextUsage?.serverId === serverId && fetchedContextUsage.asid === activeAsid
      ? fetchedContextUsage.usage
      : null);
  /**
   * The subagent sessions under whichever root is open, keyed by parent.
   *
   * The list route answers with `roots=true`, so a subagent never arrives in
   * it; `GET …/children` is the only way to see one, and it is asked for per
   * parent rather than for the whole workspace -- a session the reader is not
   * looking at has no tree worth fetching.
   */
  const [childrenByParent, setChildrenByParent] = useState<ChildrenByParent>({});
  const childrenByParentRef = useRef(childrenByParent);
  useEffect(() => {
    childrenByParentRef.current = childrenByParent;
  }, [childrenByParent]);
  const childrenRequestRef = useRef(0);
  const childrenRootRequestsRef = useRef(new Map<string, number>());
  /**
   * What is still running after the agent moved on.
   *
   * Detached tools keep running and are readable through `/api/agent-shells`;
   * there is no event for them, so the list is asked for at the moments it can
   * have changed -- entering a session, a turn ending, and right after
   * something was detached.
   */
  const [shells, setShells] = useState<readonly ShellInfo[]>([]);
  /** Ignore a slower shell response that belongs to an older workspace. */
  const shellRequestRef = useRef(0);
  const [knownProjects, setKnownProjects] = useState<AgentProject[]>([]);
  const [activeDirectory, setActiveDirectory] = useState<string | undefined>(initialDirectory);
  useEffect(() => {
    activeDirectoryRef.current = activeDirectory;
  }, [activeDirectory]);

  /**
   * The session on screen, remembered for the next time this screen opens.
   *
   * Written here rather than in each handler because every way into a session
   * ends here: a chip in the strip, a row in the sessions sheet, a swipe across
   * the title, a workspace switch, a session just created, a child opened from
   * its parent. One place, and no path that quietly forgets.
   *
   * It follows the directory as well as the session, so a session moved to a
   * worktree is remembered where it now lives rather than where it used to.
   */
  useEffect(() => {
    // A workspace switch renders its destination before the lookup settles;
    // the source session must not overwrite that destination's remembered pick.
    if (
      !activeAsid ||
      sessionInfo?.asid !== activeAsid ||
      !sameDirectory(sessionInfo.directory, activeDirectory)
    )
      return;
    rememberOpenedAgentSession(sessionId, activeDirectory, activeAsid);
  }, [sessionId, activeDirectory, activeAsid, sessionInfo?.asid, sessionInfo?.directory]);

  /**
   * Whether the badge reads may run: context, diff, shells, worktrees.
   *
   * They are all about the session's workspace folder, and the host does not
   * always still have it -- a worktree removed, a throwaway clone deleted.
   *
   * OpenCode answers every directory-scoped read about it with a `500`, which
   * reached the device as a `502` and read like a passing fault: the badge
   * loads asked again on every entry and every focus, four `404`s at a time,
   * and the reader was told nothing. The gateway now names it --
   * `404 workspace_missing`, with the path -- so the screen says the one
   * sentence there is to say and stops asking until the ground changes.
   *
   * Bound to the session and to the directory, so a move to a worktree or a
   * switch to another workspace clears it by arithmetic. `badgeLoadsAllowed`
   * is that arithmetic, kept pure in `agent-workspace-missing.ts`.
   */
  const badgeLoads = badgeLoadsAllowed({
    asid: activeAsid,
    directory: activeDirectory,
    missing: workspaceMissing,
  });
  /**
   * What each session on this screen has already been told, so it is told once.
   *
   * State alone would be answered again on the way back: the reader steps from
   * a session whose folder is gone to another one and returns, and the screen
   * -- having cleared the notice for the session in between -- asks the four
   * reads a second time and collects four more `404`s. A session's own answer
   * is remembered for as long as the screen is up, and it stops applying the
   * moment that session is somewhere else.
   */
  const workspaceMissingRef = useRef(new Map<string, WorkspaceMissingState>());
  const workspaceMissingDismissedRef = useRef(new Map<string, string>());
  const dismissWorkspaceMissing = useCallback(() => {
    setWorkspaceMissing((prev) => {
      if (prev) {
        workspaceMissingDismissedRef.current.set(prev.asid, prev.directory);
      }
      return null;
    });
  }, []);
  const noteWorkspaceMissing = useCallback(
    (missing: WorkspaceMissing | undefined, asid: string | undefined) => {
      const next = workspaceMissingState(missing, asid);
      if (!next) return;
      workspaceMissingRef.current.set(next.asid, next);
      const dismissedDir = workspaceMissingDismissedRef.current.get(next.asid);
      if (dismissedDir !== undefined && sameDirectory(dismissedDir, next.directory)) {
        return;
      }
      setWorkspaceMissing((prev) =>
        prev && prev.asid === next.asid && sameDirectory(prev.directory, next.directory)
          ? prev
          : next
      );
    },
    []
  );
  useEffect(() => {
    // The session or the ground changed. Either this session is known to be
    // standing on a folder that is gone -- and says so without asking again --
    // or whatever was said about it no longer describes where it is.
    const remembered = activeAsid ? workspaceMissingRef.current.get(activeAsid) : undefined;
    const dismissedDir = activeAsid
      ? workspaceMissingDismissedRef.current.get(activeAsid)
      : undefined;
    const dismissed =
      remembered !== undefined &&
      dismissedDir !== undefined &&
      sameDirectory(dismissedDir, remembered.directory);
    // Nothing is ever dropped from the map: an entry is only *used* when it
    // still describes where the session is, so a session that moved somewhere
    // real simply stops matching. Deleting on a mismatch looked tidier and was
    // wrong -- the directory lags the session by a render on the way back into
    // a session, and the entry was thrown away in that window and asked for
    // again.
    const applies =
      remembered !== undefined &&
      !dismissed &&
      !badgeLoadsAllowed({ asid: activeAsid, directory: activeDirectory, missing: remembered });
    setWorkspaceMissing((prev) => {
      if (applies) {
        return prev &&
          prev.asid === remembered.asid &&
          sameDirectory(prev.directory, remembered.directory)
          ? prev
          : remembered;
      }
      if (dismissed) return null;
      return prev &&
        badgeLoadsAllowed({ asid: activeAsid, directory: activeDirectory, missing: prev })
        ? null
        : prev;
    });
  }, [activeAsid, activeDirectory]);

  /**
   * The catalog for the workspace on screen: agents, skills, commands, models.
   *
   * Read *with* the active directory, because OpenCode scopes agents, commands
   * and skills per project: without it the answer is the global set and a user's
   * own agent under `.opencode/agent` is missing from the composer's chips, from
   * the mode picker, and from `defaults`. The directory is not known on the first
   * pass -- it arrives with the session's snapshot -- so this reads once
   * unscoped and again the moment there is a workspace to name, and again on
   * every workspace switch and on a session moved to a worktree, whose
   * `agent.session.updated` sets `activeDirectory` the same way.
   *
   * `shouldRefetchAgentCatalog` is the rule, kept pure in `agent-catalog-scope`
   * and tested there. The ref is what this effect already read last, so a
   * re-render that changes nothing about the scope does not ask again.
   */
  const catalogScopeRef = useRef<AgentCatalogScope | null>(null);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const readCatalogRevision = useRef(0);
  const [catalogAnsweredFor, setCatalogAnsweredFor] = useState<AgentCatalogScope | null>(null);
  const scope = useMemo<AgentCatalogScope>(
    () => ({
      sessionId,
      ...(activeAsid ? { asid: activeAsid } : {}),
      directory: activeDirectory,
      ...(catalogAgentId ? { agentId: catalogAgentId } : {}),
    }),
    [sessionId, activeAsid, activeDirectory, catalogAgentId]
  );
  useEffect(() => {
    const previous = catalogScopeRef.current;
    const invalidated = catalogRevision !== readCatalogRevision.current;
    if (!invalidated && !shouldRefetchAgentCatalog(previous, scope)) return;
    readCatalogRevision.current = catalogRevision;
    catalogScopeRef.current = scope;
    const peeked = peekAgentCatalog(sessionId, {
      ...(scope.asid ? { asid: scope.asid } : {}),
      ...(scope.directory ? { directory: scope.directory } : {}),
      ...(scope.agentId ? { agentId: scope.agentId } : {}),
    });
    // Another scope is another list: what was on screen belonged to the last
    // session, agent or project and must not be offered here even for a
    // moment. This scope's cached answer, or nothing until it answers.
    setAvailableAgents(peeked?.modes ?? []);
    setCatalogModels(peeked?.models ?? []);
    setCatalogDefaults(peeked?.defaults ?? NO_CATALOG_DEFAULTS);
    setSkills(peeked?.skills ?? []);
    setCommands(peeked?.commands ?? []);
    const agentChanged = previous !== null && (previous.agentId ?? '') !== (scope.agentId ?? '');
    if (agentChanged && !activeAsidRef.current) {
      // A new session on another agent: what was picked or applied for the
      // last agent is not a choice on this one. Its own defaults apply.
      pickedAgentRef.current = false;
      pickedModelRef.current = false;
      applySelectedModel(undefined);
      setSelectedAgent(undefined);
    }
    let mounted = true;
    getAgentCatalog(sessionId, undefined, {
      forceRefresh: true,
      requireFresh: invalidated,
      ...(scope.asid ? { asid: scope.asid } : {}),
      ...(scope.directory ? { directory: scope.directory } : {}),
      ...(scope.agentId ? { agentId: scope.agentId } : {}),
    })
      .then((catalog) => {
        if (!mounted) return;
        setAvailableAgents(catalog?.modes ?? []);
        setCatalogAnsweredFor(scope);
        // An empty list from a project OpenCode has not loaded yet keeps this
        // scope's cached one; it never brings back another scope's.
        if (catalog && (!isEmptyAgentCatalog(catalog) || catalog.skills.length > 0)) {
          setSkills(catalog.skills);
        }
        setCommands(catalog?.commands ?? []);
        setCatalogModels(catalog?.models ?? []);
        setCatalogDefaults(catalog?.defaults ?? NO_CATALOG_DEFAULTS);
        // The host's own defaults, shown as the current selection. What was
        // here before was a guess -- the first model whose id contained "free"
        // or "spark" -- and it was then *sent* on every session create, so a
        // host configured for something else got this app's guess instead.
        if (catalog?.defaults.model && !appliedModelRef.current) {
          applySelectedModel(catalog.defaults.model);
        }
        if (catalog?.defaults.mode && !pickedAgentRef.current) {
          setSelectedAgent(catalog.defaults.mode);
        }
      })
      .catch((err) => {
        console.warn('Failed to load agent catalog:', err);
      });
    return () => {
      mounted = false;
    };
  }, [sessionId, scope, applySelectedModel, catalogRevision]);
  /**
   * Whether the mode chip belongs on screen: the agent's features allow modes
   * and, once its catalog has answered, the catalog lists some. T3 has none.
   */
  const catalogRead = !shouldRefetchAgentCatalog(catalogAnsweredFor, scope);
  const liveCatalog = Boolean(activeAsid && catalogRead);
  const canPickModel =
    canInteractNatively &&
    (agentFeatures.modelSelection ||
      (liveCatalog && catalogModels.some((model) => model.enabled !== false)));
  const offeredModes = selectableModes(availableAgents);
  const canPickMode =
    (agentFeatures.modes || (liveCatalog && offeredModes.length > 0)) &&
    (!activeAsid || agentFeatures.extra.modeSwitching !== false) &&
    (!catalogRead || offeredModes.length > 0);
  // The selection only once this agent's catalog lists it: it can be another
  // agent's mode carried over from the last session on screen.
  const offeredSelectedMode = catalogRead
    ? catalogModeId(selectedAgent, availableAgents)
    : undefined;
  const chipAgents = agentChoice.agents;
  /** What each session chip leads with; the rule is `sessionChipLead`. */
  const sessionLead = useCallback(
    (session: AgentSessionInfo) => {
      const lead = sessionChipLead({
        sessionAgentId: session.agent_id,
        currentAgentId: activeAgentId,
        sessionMode: session.mode,
        ...(offeredSelectedMode ? { fallbackMode: offeredSelectedMode } : {}),
        agentHasModes: canPickMode,
      });
      if (!lead) return undefined;
      if (lead.kind === 'agent') return agentDisplayName(chipAgents, lead.agentId);
      return availableAgents.find((entry) => entry.id === lead.modeId)?.name || lead.modeId;
    },
    [activeAgentId, offeredSelectedMode, canPickMode, chipAgents, availableAgents]
  );

  /**
   * The chips say what a new session is about to run, which is the remembered
   * model rather than the host's default.
   *
   * Only while there is no session on screen. A session that exists has a model
   * of its own and the screen shows that one -- `loadSnapshot` applies
   * `info.model`, and this must never talk over it. So the moment `activeAsid`
   * names a session, the memory stops having anything to say about the display;
   * what it decided about the *create* is already in that session's own model.
   *
   * Runs again when the catalog lands and when the reader moves to another
   * workspace, because both change the answer: the first is what makes a
   * remembered model verifiable at all, and the second is which workspace's
   * memory applies.
   */
  useEffect(() => {
    if (activeAsid) return;
    if (pickedModelRef.current && pickedAgentRef.current) return;
    const resolved = resolveNewSessionDefaults({
      picked: pickedAgentRef.current && selectedAgent ? { mode: selectedAgent } : {},
      ...loadRememberedAgentDefaults(memoryScope, activeDirectory, catalogAgentId, sessionId),
      catalogRemembers,
      sessions: sessionsOfAgent(sessionsRef.current, catalogAgentId),
      ...(activeDirectory ? { directory: activeDirectory } : {}),
      catalogDefaults,
      models: catalogModels,
      modes: availableAgents,
    });
    if (!pickedModelRef.current) applySelectedModel(resolved.model);
    if (!pickedAgentRef.current && resolved.mode) setSelectedAgent(resolved.mode);
  }, [
    sessionId,
    memoryScope,
    catalogRemembers,
    activeAsid,
    activeDirectory,
    catalogAgentId,
    catalogDefaults,
    catalogModels,
    availableAgents,
    selectedAgent,
    sessions,
    applySelectedModel,
  ]);

  const initialCheckDoneRef = useRef(Boolean(initialAsid));
  /** Whether the unscoped listing came back whole, i.e. under its own limit. */
  const hostListCompleteRef = useRef(false);

  /**
   * The roots this host holds, listed once per scope.
   *
   * `activeAsid` used to be a dependency, and this function *sets* it -- so the
   * effect that runs it re-declared the moment it picked a session and listed
   * the whole thing a second time, twenty kilobytes for an answer the app
   * already had. Whether a session has been picked is read from the ref that
   * mirrors it instead, which is the same fact without the feedback loop.
   */
  const refreshSessions = useCallback(
    async (requestedDirectory?: string) => {
      // The parameter's default, spelled out: React Compiler cannot reorder a
      // default that reads a ref, and this is the same "only when omitted".
      const directory =
        requestedDirectory === undefined ? activeDirectoryRef.current : requestedDirectory;
      const request = ++sessionListRequestRef.current;
      sessionListAbortRef.current?.abort();
      const controller = new AbortController();
      sessionListAbortRef.current = controller;
      const capturedOwner: AgentWorkbenchOwner = {
        serverId,
        sessionId,
        generation: ownerGenerationRef.current,
        asid: activeAsidRef.current,
        directory,
        matchAsid: false,
      };
      const source = readPreparationSource();
      const sourceOwner = readPreparationSource(true);
      const ownsList = () =>
        request === sessionListRequestRef.current && ownsWorkbench(capturedOwner);
      if (!ownsList()) return;
      return settleAfter(
        async () => {
          return recoverWith(
            async () => {
              // Roots only, and scoped to the workspace on screen: a subagent session
              // is a row in its parent's tree, never a sibling of it in the strip.
              // Bounded, because the strip draws a handful of chips and every surface
              // that reads this list sorts by recency: `desc` is newest first, so
              // what the limit cuts is the oldest.
              const agentId = listAgentIdRef.current;
              const observation = await listAgentSessionPage(
                sessionId,
                {
                  roots: true,
                  limit: SESSION_LIST_LIMIT,
                  order: 'desc',
                  ...(directory ? { directory } : {}),
                  ...(agentId ? { agentId } : {}),
                },
                {
                  serverId,
                  capabilities: useServerCapabilities.getState().byServer[serverId],
                  features: useAgents
                    .getState()
                    .index.servers[serverId]?.agents?.agents.find((agent) => agent.id === agentId)
                    ?.features,
                  signal: controller.signal,
                }
              );
              const list = observation.sessions;
              if (!ownsList()) return;
              setIsOffline(false);
              if (list) {
                if (source && readPreparationSource(true) === sourceOwner)
                  setPreparationBindings((previous) =>
                    bindForegroundSessionAgents(previous, source, list)
                  );
                if (!directory)
                  hostListCompleteRef.current =
                    observation.authoritative &&
                    (observation.paginated
                      ? observation.nextCursor === null
                      : list.length < SESSION_LIST_LIMIT);
                const fresh = freshSessionRef.current;
                setSessions((previous) => {
                  const local = previous.find((item) => item.asid === fresh);
                  return reuseUnchangedSessions(
                    previous,
                    local && !list.some((item) => item.asid === fresh) ? [local, ...list] : list
                  );
                });
                setChildrenByParent((previous) =>
                  list.reduce(
                    (known, info) => (info.parent_id ? applyChildInfo(known, info) : known),
                    previous
                  )
                );
                const observedAtMs = observation.observedAtMs;
                for (const info of list) {
                  syncHomeRecentTitle(info.asid, info.title, info.directory, info.agent_id);
                  if (observedAtMs !== undefined) syncHomeRecentObservation(info, observedAtMs);
                }
                void removeChildSessionRecents(useHomeRecentsStore.getState, serverId, list);
                // Coming in from Home lands on the session the reader last opened,
                // and only falls back to newest activity when there is no such
                // session any more. Newest activity alone meant an agent finishing a
                // turn elsewhere could take the screen away from the session the
                // reader had chosen -- see `agent-session-pick.ts`.
                const opening =
                  initialIntent === 'new'
                    ? null
                    : pickSessionToOpen(list, loadRememberedAgentSession(sessionId, directory));
                if (opening && !activeAsidRef.current) {
                  activeAsidRef.current = opening.asid;
                  setActiveAsid(opening.asid);
                  setSessionInfo(opening);
                  applySelectedModel(opening.model ?? undefined);
                  if (opening.mode) setSelectedAgent(opening.mode);
                } else if (list.length === 0 || initialIntent === 'new') {
                  setLoading(false);
                }
              } else {
                setLoading(false);
              }
            },
            (err) => {
              if (!ownsList()) return;
              console.warn('Failed to list agent sessions:', err);
              if (isAgentOfflineError(err)) setIsOffline(true);
              setLoading(false);
            }
          );
        },
        () => {
          if (ownsList()) initialCheckDoneRef.current = true;
        }
      );
    },
    [
      applySelectedModel,
      initialIntent,
      listAgentIdRef,
      ownsWorkbench,
      readPreparationSource,
      serverId,
      sessionId,
      syncHomeRecentObservation,
      syncHomeRecentTitle,
    ]
  );

  /**
   * The listing, once per scope that is worth listing.
   *
   * The first read is unscoped, which is every root on the host; the session
   * that opens then tells us its directory, and re-listing for *that* directory
   * asks for a subset of what is already in hand. The scopes the reader chooses
   * themselves -- switching workspace -- are the ones worth a request, and this
   * is what tells the two apart.
   */
  const listedScopeRef = useRef<string | undefined>(undefined);
  /** The agent the listing in hand was asked for; another agent is another list. */
  const listedAgentRef = useRef<string | undefined>(undefined);
  const listedOwnerRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const scope = activeDirectory ?? '';
    const owner = JSON.stringify([serverId, sessionId]);
    if (
      listedOwnerRef.current === owner &&
      listedScopeRef.current !== undefined &&
      listedAgentRef.current === listAgentId
    ) {
      if (listedScopeRef.current === scope) return;
      // A directory that arrived from the session we just opened is a directory
      // the listing already covers -- but only when the listing in hand is the
      // host's, and all of it. Skipping on the directory alone was wrong twice:
      // after the reader had been in project A the list in hand was A's, so
      // opening a session of project B from "All projects" left the strip
      // filtering A's sessions for B's directory and drawing one chip; and a
      // host-wide list cut at its limit does not hold every session of B
      // either.
      if (
        scope &&
        scope === snapshotDirectoryRef.current &&
        listedScopeRef.current === '' &&
        hostListCompleteRef.current
      ) {
        listedScopeRef.current = scope;
        return;
      }
    }
    listedScopeRef.current = scope;
    listedAgentRef.current = listAgentId;
    listedOwnerRef.current = owner;
    void refreshSessions(scope || undefined).catch(() => {});
  }, [activeDirectory, listAgentId, refreshSessions, serverId, sessionId]);

  const handleTimelineScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      if (contentSize.height <= 0) return;
      // For the jump-to-latest affordance, and nothing else. The store drops
      // an unchanged answer, so a drag that stays at the bottom -- or stays
      // away from it -- notifies nobody and renders nothing.
      follow.setGeometry({
        offset: contentOffset.y,
        viewport: layoutMeasurement.height,
        content: contentSize.height,
      });
    },
    [follow]
  );

  const handleJumpToLatest = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // A jump can span many unmeasured Markdown cells. Move the virtual window
    // directly to its destination instead of animating through estimated
    // offsets while native measurement and keyboard reactions move the target.
    // Only onScroll may mark the output as read: requesting a jump is not
    // evidence that it reached the end (it can be interrupted or have no list).
    void listRef.current?.scrollToEnd({ animated: false });
  }, []);

  // Only this authorized session's current pending requests may be auto-answered.
  const handleAutoPermission = useCallback(
    (req: PermissionRequest) => {
      const environment = readAutoPermission();
      if (
        !environment.enabled ||
        req.asid !== environment.asid ||
        useGatewayConnectionStore.getState().record !== environment.owner.connection ||
        useGatewayGeneration.getState().byServer[serverId] !== environment.generation ||
        !nativeAgentInteraction(readRuntime())
      )
        return;
      const decision = yoloDecision(req);
      if (!decision) return;
      const sourceAsid = activeAsidRef.current;
      const directory = activeDirectoryRef.current;
      const capturedOwner = captureWorkbenchOwner(sourceAsid, directory);
      if (!sourceAsid || !ownsWorkbench(capturedOwner)) return;
      const ticket = permissionReplies.begin(environment.owner, req, true);
      if (!ticket) return;
      const target = homeTargetFor(req.asid, directory);
      void replyAgentPermission(sessionId, req.asid, req.id, decision)
        .then(() => {
          permissionReplies.finish(ticket, true);
          if (target) {
            useHomeAttention.getState().resolve(target, req.id);
            permissionTargetsRef.current.delete(req.id);
          }
          if (!ownsWorkbench(capturedOwner)) return;
          setPermissions((previous) => previous.filter((permission) => permission.id !== req.id));
          if (dangerousPermissionReason(req))
            showToast({
              variant: 'danger',
              title: t`Blocked by agent safety`,
              message: req.resources[0] ?? t`Unknown command`,
            });
        })
        .catch((err) => {
          permissionReplies.finish(ticket, false);
          console.warn('YOLO permission reply failed:', err);
          if (ownsWorkbench(capturedOwner))
            showToast({
              variant: 'danger',
              title: t`Could not reply`,
              message: agentErrorRef.current(err),
            });
        });
    },
    [
      readAutoPermission,
      permissionReplies,
      readRuntime,
      captureWorkbenchOwner,
      homeTargetFor,
      ownsWorkbench,
      sessionId,
      serverId,
      showToast,
      t,
    ]
  );

  /**
   * "Read, at this moment" -- the gateway's own answer, put where the dot is
   * drawn from.
   *
   * Not a local guess: `…/view` answers with the millisecond it marked, and
   * that is what goes into `time_viewed`. Without it the mark waits for
   * `agent.session.updated` to come round, which is long enough for the dot to
   * blink on after a turn the reader sat and watched end.
   */
  const applyViewed = useCallback((asid: string, viewed: number | undefined) => {
    if (!viewed) return;
    const stamp = (session: AgentSessionInfo): AgentSessionInfo =>
      session.asid === asid && (session.time_viewed ?? 0) < viewed
        ? { ...session, time_viewed: viewed }
        : session;
    setSessions((prev) => prev.map(stamp));
    setChildrenByParent((prev) => {
      let changed = false;
      const next: Record<string, AgentSessionInfo[]> = {};
      for (const [parent, children] of Object.entries(prev)) {
        next[parent] = children.map((child) => {
          const marked = stamp(child);
          if (marked !== child) changed = true;
          return marked;
        });
      }
      return changed ? next : prev;
    });
    setSessionInfo((prev) => (prev ? stamp(prev) : prev));
  }, []);

  const refreshShells = useCallback(async () => {
    const request = ++shellRequestRef.current;
    const directory = activeDirectory;
    if (!badgeLoads || !agentFeatures.backgroundShells) {
      if (request === shellRequestRef.current) setShells([]);
      return;
    }
    const list = await listAgentShells(directory);
    // Workspace changes can start another read before this one answers. Do not
    // let the old response put its shells back under the new directory.
    if (request !== shellRequestRef.current || directory !== activeDirectoryRef.current) return;
    setShells(list);
  }, [activeDirectory, badgeLoads, agentFeatures.backgroundShells]);

  /**
   * Whether there is anything to open the changes sheet on.
   *
   * Read when a session loads *and* whenever a turn ends: the agent writing a
   * file is the one thing that changes this answer, and a flag read once at
   * load meant the changes chip was missing from exactly the sessions that
   * had written something.
   */
  const refreshDiffs = useCallback(async () => {
    if (!activeAsid || !badgeLoads) {
      setHasDiffs(false);
      return;
    }
    await recoverWith(
      async () => {
        const supportsFiles = useServerCapabilities
          .getState()
          .byServer[serverId]?.includes('agent_vcs_files');
        const files = supportsFiles ? await getAgentVcsFiles(sessionId, activeAsid) : null;
        const answer =
          files ??
          (agentFeatures.extra.legacyVcsDiff !== false
            ? await getAgentVcsDiff(sessionId, activeAsid)
            : null);
        if (activeAsidRef.current !== activeAsid) return;
        if (!answer) {
          setHasDiffs(false);
          return;
        }
        noteWorkspaceMissing(answer.missing, activeAsid);
        setHasDiffs(answer.files.length > 0);
      },
      () => {
        if (activeAsidRef.current === activeAsid) setHasDiffs(false);
      }
    );
  }, [
    sessionId,
    serverId,
    activeAsid,
    badgeLoads,
    noteWorkspaceMissing,
    agentFeatures.extra.legacyVcsDiff,
  ]);

  // Queued prompts are transcript rows too, drawn from the same queue.
  useEffect(() => {
    transcriptStore.getState().setInbox(agentFeatures.inbox ? inbox : NO_INBOX);
  }, [transcriptStore, inbox, agentFeatures.inbox]);

  const refreshInbox = useCallback(async () => {
    if (!activeAsid || !agentFeatures.inbox) {
      setInbox([]);
      return;
    }
    setInbox(await listAgentInbox(activeAsid));
  }, [activeAsid, agentFeatures.inbox]);

  /**
   * What the model can still see, read from the engine rather than guessed.
   *
   * Asked for on entering a session, when a turn ends, and when a compaction
   * finishes -- the three moments the answer can have changed. Never on a
   * stream tick: it is a request, and the gauge does not need to be live to
   * the token.
   */
  const refreshContext = useCallback(async () => {
    if (!activeAsid || !badgeLoads) return;
    const usage = await getAgentContext(activeAsid);
    setContextUsage({ serverId, asid: activeAsid, usage });
  }, [activeAsid, badgeLoads, serverId]);

  /**
   * The four reads that feed the composer's chips, reachable without being
   * depended on.
   *
   * Each of them closes over `activeAsid` or `activeDirectory`, so taking them
   * as dependencies of the snapshot loader gave that loader a new identity
   * every time the snapshot set the directory -- and the effect that runs it
   * then ran a second complete entry: another session snapshot, another
   * context, another shells (now scoped), another inbox, another diff. That was
   * most of the seventeen requests the screen opened with.
   */
  const sideLoadsRef = useRef({
    context: refreshContext,
    shells: refreshShells,
    inbox: refreshInbox,
    diffs: refreshDiffs,
  });
  useEffect(() => {
    sideLoadsRef.current = {
      context: refreshContext,
      shells: refreshShells,
      inbox: refreshInbox,
      diffs: refreshDiffs,
    };
  }, [refreshContext, refreshShells, refreshInbox, refreshDiffs]);

  // Load full snapshot when activeAsid changes
  /**
   * Refetch the session, either as an arrival or as a correction.
   *
   * `mode: 'enter'` is the reader opening a session: the spinner is honest,
   * the window lands on the newest page and the list pins to the end, because
   * that is where they asked to be.
   *
   * `mode: 'silent'` is `agent.resync` -- the gateway saying its event log
   * overflowed and what the app holds may have gaps. That is not the reader
   * doing anything. It used to run the same path: the transcript was swapped
   * for a full-screen spinner, `windowStart` reset to the newest page, and the
   * viewport re-pinned to the bottom -- so a reader three screens up reading a
   * diff was thrown to the end of the conversation by a housekeeping event
   * they had no part in. Nothing moves now: the window is re-anchored on the
   * row that was at its top, and the list re-pins only for a reader who was
   * already at the bottom.
   */
  const loadSnapshot = useCallback(
    async (
      mode: 'enter' | 'silent' | 'refresh' = 'enter',
      current?: () => boolean,
      prepared = false
    ) => {
      const asid = activeAsid;
      if (!asid) {
        if (initialCheckDoneRef.current) {
          setLoading(false);
        }
        return;
      }
      const ownerGeneration = ownerGenerationRef.current;
      const selection = selectionRevision.current;
      const source = readPreparationSource();
      const sourceOwner = readPreparationSource(true);
      const foregroundOwner = globalOwnerRef.current;
      const feedbackScope = JSON.stringify([sourceOwner, asid, 'history']);
      const ownsSnapshot = () =>
        current?.() !== false &&
        selectionRevision.current === selection &&
        mountedRef.current &&
        ownerGenerationRef.current === ownerGeneration &&
        activeAsidRef.current === asid &&
        readPreparationSource(true) === sourceOwner &&
        useGatewayConnectionStore.getState().record?.serverId === serverId;
      if (!ownsSnapshot()) return;
      // A prepared refresh supersedes the earlier cold read's failure, even
      // when that old refusal arrives after preparation has already settled.
      const request = ++snapshotReadRef.current;
      if (mode === 'refresh') readFeedback.clear(feedbackScope);
      if (mode === 'enter' && freshSessionRef.current !== asid) {
        const previous = appliedSnapshot.current;
        const preview = agentEntryPreviews.read(sourceOwner, asid);
        if (previous?.source !== sourceOwner || previous.asid !== asid) {
          appliedSnapshot.current = null;
          // A connect before the first snapshot may already owe a catch-up.
          if (previous) syncRef.current = CATCH_UP_START;
          follow.reset();
          setTimeline(preview ?? [], 0);
          windowStartRef.current = 0;
          setWindowStart(0);
          setPermissions([]);
          setForms([]);
          setInbox([]);
          setSessionInfo(null);
        }
        setDisplaySource(sourceOwner);
        setLoading(transcriptStore.getState().timeline.length === 0);
      }
      const snapshotTicket = useHomeAttention.getState().reserve();
      return settleAfter(
        async () => {
          return recoverWith(
            async () => {
              let requestedCursor = mode === 'enter' ? undefined : historyCursorRef.current;
              const baseline = appliedSnapshot.current;
              const capabilities = useServerCapabilities.getState().byServer[serverId];
              const grouped =
                typeof transcriptStore !== 'undefined'
                  ? transcriptStore.getState()?.grouping
                  : undefined;
              let snap = await getAgentSessionSnapshot(sessionId, asid, {
                current: ownsSnapshot,
                limit: HISTORY_PAGE_SIZE,
                grouped,
                retained:
                  mode === 'enter' &&
                  capabilities?.includes('agent_session_resume_v1') &&
                  Boolean(foregroundSessionAgent(preparationBindings, source, asid)),
                ifSeq:
                  prepared &&
                  requestedCursor &&
                  baseline?.source === sourceOwner &&
                  baseline.asid === asid
                    ? baseline.seq
                    : undefined,
                refresh: mode === 'refresh',
                historyCursor: requestedCursor,
                capabilities: useServerCapabilities.getState().byServer[serverId],
              });
              // A concurrent pull can extend the reader while this resync is
              // in flight. Re-read that boundary before replacing its rows.
              while (
                ownsSnapshot() &&
                mode !== 'enter' &&
                historyCursorRef.current !== requestedCursor
              ) {
                requestedCursor = historyCursorRef.current;
                snap = await getAgentSessionSnapshot(sessionId, asid, {
                  current: ownsSnapshot,
                  limit: HISTORY_PAGE_SIZE,
                  grouped,
                  historyCursor: requestedCursor,
                  capabilities: useServerCapabilities.getState().byServer[serverId],
                });
              }
              if (!ownsSnapshot()) return;
              const last = appliedSnapshot.current;
              if (
                last?.source === sourceOwner &&
                last.asid === asid &&
                ((last.seq > snap.seq && !snap.history_reset) ||
                  (last.request > request && (snap.history_reset || last.seq === snap.seq)))
              )
                return;
              appliedSnapshot.current = { source: sourceOwner, asid, seq: snap.seq, request };
              if (request === snapshotReadRef.current) {
                readFeedback.clear(feedbackScope);
                setSnapshotFailure(null);
              }
              historyCursorRef.current = snap.history_cursor;
              setEarlierExhausted(snap.history_cursor === null);
              const fresh = freshSessionRef.current === asid;
              const timeline = snap.history_unchanged
                ? transcriptStore.getState().timeline
                : fresh
                  ? upsertTimelineItems(transcriptStore.getState().timeline, snap.timeline)
                  : reconcileAgentSnapshotPending(
                      transcriptStore.getState().timeline,
                      snap.timeline,
                      Boolean(snap.info?.deleted || snap.info?.revert)
                    );
              const pendingFirstPrompt =
                fresh && timeline.some((item) => item.id.startsWith('temp_'));
              if (fresh && !pendingFirstPrompt && !promptDispatchRef.current) {
                freshSessionRef.current = undefined;
              }
              const info = snap.info;
              if (info) {
                if (info.asid === asid && source && readPreparationSource(true) === sourceOwner)
                  setPreparationBindings((previous) =>
                    bindForegroundSessionAgents(previous, source, [info])
                  );
                observedRuntimeRef.current = { serverId, asid: info.asid, runtime: info.runtime };
                setSessionInfo((previous) =>
                  pendingFirstPrompt && previous?.status === 'busy' && info.status === 'idle'
                    ? { ...info, status: 'busy' }
                    : info
                );
                if (info.parent_id)
                  setChildrenByParent((previous) => applyChildInfo(previous, info));
                void removeChildSessionRecents(useHomeRecentsStore.getState, serverId, [info]);
                syncHomeRecentTitle(info.asid, info.title, info.directory, info.agent_id);
                syncHomeRecentObservation(info);
                if (info.directory) {
                  snapshotDirectoryRef.current = info.directory;
                  activeDirectoryRef.current = info.directory;
                  setActiveDirectory(info.directory);
                }
              }
              setInbox(snap.inbox);
              setCompaction((current) => reconcileCompactionTimeline(current, timeline, asid));
              // A rollback staged before the app was opened is still staged.
              setStagedRevert(info?.revert ?? null);

              if (ownsSnapshot() && info?.asid === asid && !info.deleted && info.directory) {
                const target = homeTargetFor(asid, info.directory, info.agent_id);
                if (target) {
                  const observedAt = Date.now();
                  // This is the only entry visit publisher: silent resyncs and
                  // output effects never turn background activity into a recent row.
                  if (mode === 'enter' && appActiveRef.current && isRootSessionRecent(info)) {
                    void useHomeRecentsStore
                      .getState()
                      .visit(target, sessionTitleOr(info, ''), observedAt, {
                        status: info.status,
                        observedAtMs: observedAt,
                      });
                  }
                  // Permission ids are the complete summary. The prompt and
                  // resources remain in the source workbench only.
                  for (const permission of snap.permissions) {
                    if (!permission.asid || permission.asid === asid) {
                      permissionTargetsRef.current.set(permission.id, target);
                    }
                  }
                  useHomeAttention.getState().observe(
                    target,
                    snap.permissions
                      .filter((permission) => !permission.asid || permission.asid === asid)
                      .map((permission) => permission.id),
                    observedAt,
                    snapshotTicket
                  );
                }
              }

              if (mode === 'enter' && follow.getSnapshot().atBottom) {
                // Publish the new dataset and its window together; otherwise the list
                // briefly sees the previous session's offset against the new rows.
                const nextWindow = windowStartForSnapshot(
                  [],
                  0,
                  timeline,
                  HISTORY_PAGE_SIZE,
                  transcriptStore.getState()?.grouping ?? true
                );
                windowStartRef.current = nextWindow;
                if (!sameTimeline(transcriptStore.getState().timeline, timeline))
                  setTimeline(timeline, nextWindow);
                setWindowStart(nextWindow);
                follow.reset();
              } else if (replaceAgentTranscript(mode, info?.runtime ?? readRuntime())) {
                // Hold the reader's place across the correction. The row that was at
                // the top of the window is the anchor: its index has moved, because
                // that is what a resync means, so the window start moves with it.
                const nextWindow = windowStartForSnapshot(
                  transcriptStore.getState().timeline,
                  windowStartRef.current,
                  timeline,
                  HISTORY_PAGE_SIZE,
                  transcriptStore.getState()?.grouping ?? true
                );
                windowStartRef.current = nextWindow;
                if (!sameTimeline(transcriptStore.getState().timeline, timeline))
                  setTimeline(timeline, nextWindow);
                setWindowStart(nextWindow);
              }

              if (!snap.history_unchanged) agentEntryPreviews.remember(sourceOwner, asid, timeline);
              setDisplaySource(sourceOwner);
              if (mode === 'enter' && request !== snapshotReadRef.current) setLoading(false);

              const pendingPermissions = permissionReplies.replace(
                readAutoPermission().owner,
                snap.permissions.map((permission) =>
                  permission.asid ? permission : { ...permission, asid }
                )
              );
              setPermissions(pendingPermissions);
              if (
                !snap.history_retained &&
                readAutoPermission().enabled &&
                nativeAgentInteraction(info?.runtime)
              ) {
                for (const permission of pendingPermissions) handleAutoPermission(permission);
              }
              setForms(snap.forms);
              /**
               * Raised to the snapshot's point, not assigned to it -- and a catch-up
               * that was asked for before this landed is paid here rather than lost.
               * See `lib/agent-catch-up.ts`.
               */
              const settled = snapshotSettled(
                snap.history_reset && last && last.seq > snap.seq
                  ? CATCH_UP_START
                  : syncRef.current,
                snap.seq
              );
              syncRef.current = settled.state;
              if (settled.from !== null) catchUpRef.current();
              if (info) applySelectedModel(info.model ?? undefined);
              if (info?.mode) setSelectedAgent(info.mode);

              /**
               * Reading it is what makes it read.
               *
               * `markAgentSessionViewed` existed in the client with no caller and
               * `isSessionUnread` with no reader, so every session on the host was
               * permanently unread and nothing drew the fact. The idle the session
               * reached is what is acknowledged -- not "now" -- so a turn that ends
               * between this call leaving and landing is still unread afterwards,
               * which is the honest answer.
               */
              if (
                !snap.history_unchanged &&
                info &&
                appActiveRef.current &&
                replaceAgentTranscript(mode, info.runtime)
              ) {
                const idle = info.time_idle;
                const viewedAsid = info.asid;
                void (
                  idle === undefined
                    ? markAgentSessionViewed(viewedAsid)
                    : markAgentSessionViewed(viewedAsid, idle)
                )
                  .then((viewed) => applyViewed(viewedAsid, viewed))
                  .catch(() => {});
              }

              /**
               * The chips, after the transcript.
               *
               * None of these draws a word of the conversation: the token gauge, the
               * background count and the changes dot are all composer furniture, and
               * running them on the way in put three requests in front of the first
               * frame. `snap.inbox` has already been applied above, so the inbox is
               * not asked for again at all -- that read was answering a question the
               * snapshot had just answered.
               */
              if (!snap.history_unchanged)
                requestIdleCallback(
                  () => {
                    if (!ownsSnapshot() || !appActiveRef.current) return;
                    void sideLoadsRef.current.context();
                    void sideLoadsRef.current.shells();
                    void sideLoadsRef.current.diffs();
                  },
                  { timeout: 250 }
                );
            },
            (err) => {
              if (!ownsSnapshot() || request !== snapshotReadRef.current) return;
              console.warn('Failed to load snapshot:', err);
              const gone = freshSessionRef.current !== asid ? classifyAgentSessionGone(err) : null;
              if (gone) {
                // The path the screen already stands on wins over the gateway's
                // spelling of it: the notice is bound to the screen's directory.
                const directory =
                  activeDirectoryRef.current ??
                  (gone.kind === 'workspace-missing' ? gone.directory : undefined);
                const target = homeTargetFor(asid, directory);
                if (target)
                  useHomeAttention.getState().observe(target, [], Date.now(), snapshotTicket);
                if (gone.kind === 'workspace-missing') {
                  // The folder is gone for good: forget it on Home, and keep the
                  // gateway's own listing from bringing the row back to open the
                  // same dead session again.
                  if (target) void useHomeRecentsStore.getState().remove(target);
                  useGoneAgentSessions.getState().markGone(serverId, asid);
                } else {
                  // A 404 alone is not a deletion: the gateway answers it for a
                  // session whose agent is still attaching after a restart. The
                  // row is hidden until Home's next listing decides, and the
                  // recent is kept (`lib/gone-agent-sessions`).
                  const agentId =
                    target?.agentId ??
                    recentSessionAgentId(asid, readSessionInfo(), sessionsRef.current);
                  useGoneAgentSessions
                    .getState()
                    .suspect({ serverId, asid, ...(agentId ? { agentId } : {}) });
                }
                setLoading(false);
                setSessionInfo(null);
                agentEntryPreviews.remember(sourceOwner, asid, []);
                setTimeline([]);
                setWindowStart(0);
                setPermissions([]);
                setForms([]);
                if (gone.kind === 'workspace-missing' && directory) {
                  // The folder is gone, not the reader's place: stay on the
                  // session and say so with the screen's standing notice, whose
                  // action is the way to another project. Resetting to an empty
                  // new-session screen read as a bug.
                  noteWorkspaceMissing({ code: 'workspace_missing', message: '', directory }, asid);
                  return;
                }
                showToast({
                  variant: 'warning',
                  title: t`This session no longer exists`,
                  message: '',
                });
                activeAsidRef.current = undefined;
                setActiveAsid(undefined);
                return;
              }
              // A failed read does not create another foreground open intent.
              // Reconnect/resync and explicit Refresh may still recover this reader.
              const record = useGatewayConnectionStore.getState().record;
              const preparing =
                record?.serverId === serverId &&
                isAgentSessionPreparingAt({
                  serverId,
                  record,
                  agentId: foregroundSessionAgent(preparationBindings, source, asid),
                  asid,
                  restart: useGatewayGeneration.getState().restarts[serverId] ?? 0,
                });
              if (isPreparingSessionHistory(err, preparing)) return;
              openedAsidRef.current = undefined;
              setSnapshotFailure({ source: sourceOwner, asid, error: err });
              // The prepare owner's refresh failure belongs in its persistent
              // recovery notice with Retry, rather than another transient toast.
              if (current) return rethrow(err);
              if (isGlobalOwner() && globalOwnerRef.current === foregroundOwner) {
                readFeedback.failed(feedbackScope, {
                  variant: 'danger',
                  title: t`Could not load the session`,
                  message: agentErrorRef.current(err),
                });
              }
            }
          );
        },
        () => {
          if (ownsSnapshot() && request === snapshotReadRef.current) setLoading(false);
        }
      );
    },
    [
      setTimeline,
      transcriptStore,
      sessionId,
      activeAsid,
      applySelectedModel,
      readRuntime,
      applyViewed,
      follow,
      handleAutoPermission,
      permissionReplies,
      readAutoPermission,
      homeTargetFor,
      readSessionInfo,
      noteWorkspaceMissing,
      syncHomeRecentTitle,
      syncHomeRecentObservation,
      serverId,
      readPreparationSource,
      preparationBindings,
      readFeedback,
      isGlobalOwner,
      showToast,
      t,
    ]
  );

  // Read the latest loader without treating catalog/callback updates as user opens.
  const enterSnapshot = useEffectEvent(() => {
    if (!activeAsid) {
      entryIntentRef.current = null;
      openedAsidRef.current = undefined;
      if (initialCheckDoneRef.current) setLoading(false);
      return;
    }
    if (!visible || !isGlobalOwner() || !entrySource) return;
    const intent = JSON.stringify([entrySource, activeAsid, globalOwnerRef.current?.id]);
    if (entryIntentRef.current === intent) return;
    entryIntentRef.current = intent;
    openedAsidRef.current = activeAsid;
    const promise = loadSnapshot('enter').catch(() => {});
    entryRead.current = { source: entrySource, asid: activeAsid, promise };
  });
  useEffect(() => {
    enterSnapshot();
  }, [activeAsid, entrySource, globalOwnerEpoch, visible]);

  // Toggling `grouping` in Settings while a session is open on a Gateway that
  // projects `tool_group` rows refetches `timeline/window` with the new flag.
  const reloadGroupedProjection = useEffectEvent(() => {
    if (
      !activeAsidRef.current ||
      !appliedSnapshot.current ||
      useServerCapabilities
        .getState()
        .byServer[serverId]?.includes(AGENT_TIMELINE_GROUPS_CAPABILITY) !== true
    )
      return;
    historyCursorRef.current = undefined;
    appliedSnapshot.current = null;
    void loadSnapshot('refresh').catch(() => {});
  });
  const previousGroupToolCallsRef = useRef(groupToolCalls);
  useEffect(() => {
    transcriptStore.getState().setGrouping(groupToolCalls);
    if (previousGroupToolCallsRef.current === groupToolCalls) return;
    previousGroupToolCallsRef.current = groupToolCalls;
    reloadGroupedProjection();
  }, [groupToolCalls, transcriptStore]);

  // Load known projects for workspace switcher
  useEffect(() => {
    let mounted = true;
    getAgentProjects(sessionId, undefined, catalogAgentId ? { agentId: catalogAgentId } : {})
      .then((projs) => {
        if (mounted && projs) setKnownProjects(projs);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [sessionId, catalogAgentId]);

  /** Discover all depths without replacing other roots or trusting empty fallbacks. */
  const refreshChildren = useCallback(
    async (rootAsid: string | undefined) => {
      if (!rootAsid) return;
      const generation = childrenRequestRef.current;
      const request = (childrenRootRequestsRef.current.get(rootAsid) ?? 0) + 1;
      childrenRootRequestsRef.current.set(rootAsid, request);
      const owner = {
        ...captureWorkbenchOwner(activeAsidRef.current, activeDirectoryRef.current),
        matchAsid: false,
      };
      const isCurrent = () =>
        generation === childrenRequestRef.current &&
        request === childrenRootRequestsRef.current.get(rootAsid) &&
        ownsWorkbench(owner);
      const observedChildren = childrenByParentRef.current;
      // Unscoped, a multi-agent gateway asks every agent for these children,
      // and an adapter without a parent filter answers with all its roots.
      const agentId = listAgentIdRef.current;
      const query = agentId ? { agentId } : undefined;
      // One request for the whole subtree where the gateway has said it can
      // (`session_descendants` in the snapshot's envelope); the per-parent
      // walk, one request per branch, everywhere else.
      const descendantsInOne = hasObservedCapability(
        useServerCapabilities.getState().observed,
        serverId,
        SESSION_DESCENDANTS_CAPABILITY
      );
      await loadSessionDescendants({
        rootAsid,
        known: observedChildren,
        listChildren: (asid) => listAgentSessionChildrenObserved(asid, query),
        ...(descendantsInOne
          ? { listDescendants: (asid) => listAgentSessionDescendantsObserved(asid, query) }
          : {}),
        isCurrent,
        onChildren: (parent, inventory) => {
          if (!isCurrent()) return;
          setChildrenByParent((previous) =>
            isCurrent()
              ? mergeSessionChildren(
                  previous,
                  parent,
                  inventory.children,
                  inventory.authoritative,
                  observedChildren[parent] ?? []
                )
              : previous
          );
          void removeChildSessionRecents(
            useHomeRecentsStore.getState,
            serverId,
            inventory.children
          );
        },
      });
    },
    [captureWorkbenchOwner, listAgentIdRef, ownsWorkbench, serverId]
  );

  const handleStreamEvent = useCallback(
    (event: AgentDomainEvent) => {
      // Every frame carries the sequence the gateway is at; a reconnect asks
      // for whatever landed after it rather than refetching the world.
      syncRef.current = advanceSeq(syncRef.current, event.seq);

      /**
       * Whether this event is about the session on screen.
       *
       * The per-session stream is filtered, but a subagent's session events
       * reach it too -- a subagent *is* a session, and its status, its inbox
       * and its compaction all announce themselves by their own `asid`. Applied
       * blindly, a subagent finishing flipped the parent to idle, cleared the
       * parent's queued rows and fired three refreshes, in the middle of a turn
       * the parent was still running.
       *
       * An event that names nobody is about the stream's own session, which is
       * the only one it carries.
       */
      const forActiveSession = !event.asid || event.asid === activeAsid;

      switch (event.type) {
        case 'agent.timeline.upsert': {
          if (!replaceAgentTranscript('silent', readRuntime())) break;
          const serverGrouped =
            transcriptStore.getState().grouping &&
            useServerCapabilities
              .getState()
              .byServer[serverId]?.includes(AGENT_TIMELINE_GROUPS_CAPABILITY) === true;
          const incoming = serverGrouped
            ? filterUpsertItemsForGroupedTimeline(event.items, event.groups)
            : event.items;
          setTimeline((prev) => upsertTimelineItems(prev, incoming));
          if (serverGrouped) {
            transcriptStore.getState().upsertExpandedItems(event.items, event.groups);
          }
          setCompaction((current) =>
            reconcileCompactionTimeline(current, event.items, event.asid || activeAsid || '')
          );
          // Pinning to the latest message while the reader is at the bottom is
          // LegendList's `maintainScrollAtEnd` job (threshold-guarded); a
          // manual scrollToEnd here would start a new animation on every
          // stream tick and fight the reader's own gesture.
          break;
        }

        case 'agent.timeline.removed':
          if (!replaceAgentTranscript('silent', readRuntime())) break;
          /**
           * Rows the gateway says are gone. A committed rollback is the one
           * that sends many at once: OpenCode deletes the boundary message and
           * everything after it and has no event of its own for that.
           *
           * Nothing is scrolled and nothing is re-anchored. The rows leave from
           * under the reader's eyes, which is what they asked for, and every
           * group above them keeps its identity -- see `agent-revert.ts`.
           */
          setTimeline((prev) => removeTimelineItems(prev, event.ids));
          break;

        case 'agent.status.changed': {
          // The roots list and the subagent tree take every status, whoever it
          // is about: that is what a chip's own dot is drawn from.
          setSessions((prev) =>
            reuseUnchangedSessions(
              prev,
              prev.map((s) => (s.asid === event.asid ? { ...s, status: event.status } : s))
            )
          );
          setChildrenByParent((prev) => applyChildStatus(prev, event.asid, event.status));
          syncHomeRecentStatus(event.asid || activeAsidRef.current || '', event.status);

          // The transcript takes it only when it is the transcript's own.
          if (!forActiveSession) break;
          if (isBusyStatus(event.status)) {
            // An observed turn consumes the staged choice, including turns
            // started by another client. The model itself still comes from
            // session metadata, never this status notification.
            setStagedModels((previous) => {
              const asid = event.asid || activeAsid;
              if (!asid || !previous[asid]) return previous;
              const next = { ...previous };
              delete next[asid];
              return next;
            });
          }
          // The status the engine reports is the status shown -- `failed`
          // keeps its error, `interrupted` says so, and nothing here forces
          // idle on the way past.
          setSessionInfo((prev) =>
            prev
              ? { ...prev, status: event.status, ...(event.error ? { error: event.error } : {}) }
              : prev
          );
          if (event.status === 'idle') {
            // Delivered: a queued row is now ordinary history.
            setTimeline((prev) => prev.map((it) => (it.queued ? { ...it, queued: false } : it)));
            // A turn that ended under the reader's eyes has been read. The
            // dot is for the sessions they were not looking at.
            if (
              appActiveRef.current &&
              event.asid &&
              replaceAgentTranscript('silent', readRuntime())
            ) {
              const viewedAsid = event.asid;
              void markAgentSessionViewed(viewedAsid)
                .then((viewed) => applyViewed(viewedAsid, viewed))
                .catch(() => {});
            }
            void refreshSessions();
            void refreshContext();
            void refreshShells();
            void refreshDiffs();
          }
          break;
        }

        case 'agent.session.updated': {
          const info = event.info;
          void removeChildSessionRecents(useHomeRecentsStore.getState, serverId, [info]);
          syncHomeRecentObservation(info);

          /**
           * A session that has been deleted leaves.
           *
           * `deleted` was parsed off the wire and read nowhere, so a session
           * removed on the host -- or a whole subtree, which is what deleting
           * a parent does -- stayed in the strip as a chip that opened an
           * empty transcript. OpenCode announces each one.
           */
          if (info.deleted) {
            agentEntryPreviews.remember(readPreparationSource(true), info.asid, []);
            // A late inventory reply must not resurrect an explicitly deleted node.
            childrenRequestRef.current++;
            const deletedTarget = homeTargetFor(info.asid, info.directory, info.agent_id);
            if (deletedTarget) {
              void useHomeRecentsStore.getState().remove(deletedTarget);
              useHomeAttention.getState().observe(deletedTarget, [], Date.now());
            }
            setSessions((prev) => prev.filter((session) => session.asid !== info.asid));
            setChildrenByParent((prev) => dropSession(prev, info.asid));
            if (info.asid === activeAsid) {
              activeAsidRef.current = undefined;
              setActiveAsid(undefined);
              setSessionInfo(null);
              setTimeline([]);
              setWindowStart(0);
              setPermissions([]);
              setForms([]);
              setInbox([]);
            }
            break;
          }

          syncHomeRecentTitle(info.asid, info.title, info.directory, info.agent_id);

          if (forActiveSession) {
            observedRuntimeRef.current = { serverId, asid: info.asid, runtime: info.runtime };
            setSessionInfo((prev) =>
              prev && prev.asid !== info.asid
                ? prev
                : prev
                  ? mergeAgentSessionUpdate(prev, info)
                  : info
            );
            // Some engines announce completion only in session metadata.
            // A reply delivered to the foreground conversation has been read.
            if (
              appActiveRef.current &&
              replaceAgentTranscript('silent', info.runtime) &&
              info.status === 'idle' &&
              info.time_idle !== undefined &&
              info.time_idle > (info.time_viewed ?? 0)
            ) {
              const viewedAsid = info.asid;
              void markAgentSessionViewed(viewedAsid, info.time_idle)
                .then((viewed) => applyViewed(viewedAsid, viewed))
                .catch(() => {});
            }
            // A session update states the staged boundary when there is one.
            // It never states its absence -- a field an event did not mention
            // keeps its previous value -- so clearing is the revert event's job.
            if (info.revert) setStagedRevert(info.revert);
          }
          setSessions((prev) =>
            prev.some((s) => s.asid === info.asid)
              ? reuseUnchangedSessions(
                  prev,
                  prev.map((s) => (s.asid === info.asid ? mergeAgentSessionUpdate(s, info) : s))
                )
              : info.parent_id
                ? prev
                : [...prev, info]
          );
          // An auto-title lands here, and the chip it belongs to may be a
          // subagent rather than a root.
          setChildrenByParent((prev) => applyChildInfo(prev, info));
          break;
        }

        case 'agent.permission.pending': {
          if (!mountedRef.current) break;
          const eventAsid = event.asid || activeAsid;
          const request = event.request.asid
            ? event.request
            : { ...event.request, asid: eventAsid || '' };
          if (!permissionReplies.add(readAutoPermission().owner, request)) break;
          const target =
            forActiveSession && eventAsid === activeAsidRef.current
              ? homeTargetFor(eventAsid, activeDirectoryRef.current)
              : null;
          if (target) {
            permissionTargetsRef.current.set(event.request.id, target);
            useHomeAttention.getState().pending(target, event.request.id, Date.now());
          }
          setPermissions((prev) =>
            prev.some((p) => p.id === request.id) ? prev : [...prev, request]
          );
          if (readAutoPermission().enabled) handleAutoPermission(request);
          break;
        }

        case 'agent.permission.resolved': {
          if (!mountedRef.current) break;
          const target = permissionTargetsRef.current.get(event.request_id);
          permissionTargetsRef.current.delete(event.request_id);
          if (target) {
            useHomeAttention.getState().resolve(target, event.request_id, Date.now());
          }
          permissionReplies.resolve(readAutoPermission().owner, {
            asid: event.asid || activeAsid || '',
            id: event.request_id,
          });
          setPermissions((prev) => prev.filter((p) => p.id !== event.request_id));
          break;
        }

        case 'agent.form.pending':
          useInAppNotifications.getState().reopenQuestion({
            serverId,
            asid: event.asid || activeAsid || '',
            formId: event.request.id,
            generation: gatewayGeneration,
          });
          setForms((prev) =>
            prev.some((f) => f.id === event.request.id) ? prev : [...prev, event.request]
          );
          break;

        case 'agent.form.resolved': {
          useInAppNotifications.getState().resolveQuestion({
            serverId,
            asid: event.asid || activeAsid || '',
            formId: event.form_id,
            generation: gatewayGeneration,
          });
          if (!forActiveSession || activeAsidRef.current !== activeAsid) break;
          const draft = questionDrafts.resolve(questionDraftOwner, event.form_id, event.reason);
          if (draft) injectDraftRef.current?.(draft, { expiredQuestionOwner: questionDraftOwner });
          setForms((prev) => prev.filter((f) => f.id !== event.form_id));
          break;
        }

        case 'agent.revert.changed':
          // A subagent's own rollback is not the plate above this composer.
          if (!forActiveSession) break;
          setStagedRevert(event.state === 'staged' ? event.revert : null);
          break;

        case 'agent.inbox.changed':
          // A subagent has its own queue, and it is not the one drawn above
          // this composer.
          if (!forActiveSession) break;
          // The whole queue every time, so there is no diff to reconcile.
          setInbox(event.items);
          break;

        case 'agent.compaction.changed':
          // Likewise: a subagent compacting its own context is not this
          // session's pill.
          if (!forActiveSession) break;
          setCompaction((current) =>
            reconcileCompactionTimeline(
              applyCompactionEvent(
                current,
                { ...event, asid: event.asid || activeAsid || '' },
                transcriptStore.getState().timeline
              ),
              transcriptStore.getState().timeline,
              activeAsid ?? ''
            )
          );
          // The boundary itself arrives in the timeline; what changed here is
          // how much of the window is left.
          if (event.status === 'completed') void refreshContext();
          break;

        case 'agent.resync':
          if (event.reason === 'agent_catalog_changed') {
            setCatalogRevision((revision) => revision + 1);
          }
          // Housekeeping, not navigation: the reader's place is kept.
          void loadSnapshot('silent');
          break;
        case 'agent.worktree.changed':
          // `ready` as well as the two inventory states: 2.0.1 emits only
          // `worktree.resolved` and `worktree.updated`, and the other is
          // mapped in case a flow that does emit it turns up. `failed` is not
          // here on purpose -- a create that failed refuses its own request,
          // and the sheet already has that message on the row the reader is
          // looking at. Announcing it twice is the second one being wrong.
          if (event.state !== 'failed') setWorktreeRevision((n) => n + 1);
          break;
      }
    },
    [
      setTimeline,
      activeAsid,
      transcriptStore,
      loadSnapshot,
      questionDrafts,
      questionDraftOwner,
      gatewayGeneration,
      readRuntime,
      refreshSessions,
      refreshContext,
      refreshShells,
      refreshDiffs,
      applyViewed,
      handleAutoPermission,
      permissionReplies,
      readAutoPermission,
      homeTargetFor,
      syncHomeRecentTitle,
      syncHomeRecentObservation,
      syncHomeRecentStatus,
      readPreparationSource,
      serverId,
    ]
  );

  /**
   * Whatever the stream missed.
   *
   * Asked for on every (re)connect and on every return to the foreground. A
   * `410` means the point asked for has fallen out of the gateway's ring
   * buffer, and then the snapshot is the only honest answer -- taken silently,
   * so a reader reading history is not thrown to the bottom by it.
   *
   * Asking before the first snapshot has landed -- which is the order entering
   * a session actually takes, because the stream connects first -- used to be a
   * silent no-op, and everything the gateway emitted in that window was lost
   * until the reader left the screen and came back. The gate remembers the
   * debt instead; see `lib/agent-catch-up.ts`.
   */
  const catchUp = useCallback(() => {
    const asid = activeAsidRef.current;
    if (!asid) return;
    // Nothing to catch up *from* yet -- the stream connects before the first
    // snapshot answers, which is exactly when this used to be dropped. The gate
    // remembers, and `openSession` pays it the moment the snapshot lands.
    const asked = askCatchUp(syncRef.current);
    syncRef.current = asked.state;
    if (asked.from === null) {
      // Nothing to catch up *from*, and no snapshot has landed for this
      // session either -- the first one failed. A stream connect is a good
      // moment to try again, and the reconnect backoff bounds how often.
      if (openedAsidRef.current !== asid) void loadSnapshot('silent').catch(() => {});
      return;
    }
    const revision = selectionRevision.current;
    const deltaSource = readPreparationSource(true);
    void getAgentTimelineDelta(sessionId, asid, asked.from, {
      grouped: transcriptStore.getState()?.grouping,
    })
      .then((delta) => {
        if (
          asid !== activeAsidRef.current ||
          revision !== selectionRevision.current ||
          deltaSource !== readPreparationSource(true)
        )
          return;
        if (delta.resync) {
          void loadSnapshot('silent');
          return;
        }
        if (delta.items.length > 0 && replaceAgentTranscript('silent', readRuntime())) {
          setTimeline((prev) => upsertTimelineItems(prev, delta.items));
          const storeState = transcriptStore.getState();
          storeState.upsertExpandedItems(delta.items);
          for (const item of delta.items) {
            if (item.part.type !== 'tool_group') continue;
            const groupId = item.part.group_id;
            if (!storeState.openGroups[groupId] || !storeState.expandedGroups[groupId]) continue;
            void getAgentTimelineGroup(sessionId, asid, groupId)
              .then((group) => {
                if (
                  asid !== activeAsidRef.current ||
                  revision !== selectionRevision.current ||
                  deltaSource !== readPreparationSource(true)
                )
                  return;
                transcriptStore.getState().setGroupItems(groupId, group.items);
              })
              .catch(() => {});
          }
          setCompaction((current) => reconcileCompactionTimeline(current, delta.items, asid));
        }
        // Bound out of the union rather than asserted: there is no `!` on
        // anything that came off the wire anywhere in this surface.
        const nextStatus = delta.status;
        if (nextStatus) {
          setSessionInfo((prev) => (prev ? { ...prev, status: nextStatus } : prev));
          // A reconnect may recover the reply without replaying its idle event.
          // A foreground reader has read that recovered conversation too.
          if (
            nextStatus === 'idle' &&
            appActiveRef.current &&
            replaceAgentTranscript('silent', readRuntime())
          ) {
            void markAgentSessionViewed(asid)
              .then((viewed) => applyViewed(asid, viewed))
              .catch(() => {});
          }
        }
        syncRef.current = advanceSeq(syncRef.current, delta.latest_seq);
      })
      .catch(() => {});
  }, [
    setTimeline,
    transcriptStore,
    sessionId,
    loadSnapshot,
    applyViewed,
    readRuntime,
    readPreparationSource,
  ]);

  useEffect(() => {
    catchUpRef.current = catchUp;
  }, [catchUp]);

  // Returning to the foreground is a reconnect the stream cannot see: the
  // socket may have been held open by the OS and delivered nothing.
  const applicationActive = useAppActive();
  const appActive = applicationActive && visible;
  const sessionActivation = useForegroundAgentSession({
    serverId,
    agentId: foregroundSessionAgent(preparationBindings, preparationSource, activeAsid),
    asid: activeAsid,
    foreground: appActive && globalOwnerEpoch > 0,
    ownsForeground: isGlobalOwner,
    onPrepared: async (current) => {
      setCatalogRevision((revision) => revision + 1);
      const entry = entryRead.current;
      if (
        useServerCapabilities
          .getState()
          .byServer[serverId]?.includes('agent_history_window_options_v1') &&
        entry &&
        entry.source === readPreparationSource(true) &&
        entry.asid === activeAsid
      ) {
        await entry.promise;
        if (!current()) return;
      }
      return loadSnapshot('silent', current, true);
    },
  });
  const retryActivation = sessionActivation.retry;
  const retrySnapshot = useCallback(() => {
    // A user retry is a new foreground intent. Legacy gateways still need the
    // read when they do not advertise explicit session preparation.
    retryActivation();
    void loadSnapshot('refresh').catch(() => {});
  }, [retryActivation, loadSnapshot]);
  useEffect(() => {
    appActiveRef.current = appActive;
    if (appActive) catchUpRef.current();
  }, [appActive]);

  /**
   * Coming back to a session that is already open is reading it again.
   *
   * The snapshot's own `…/view` covers arriving; this covers the app being
   * brought *forward* onto a session that finished a turn in the background --
   * the transition, not the state, or entering the screen would post it twice
   * for the one arrival. No `idle` on this one: the reader is looking at it
   * now, and "now" is what the route defaults to.
   */
  const wasForegroundRef = useRef(true);
  useEffect(() => {
    const returned = appActive && !wasForegroundRef.current;
    wasForegroundRef.current = appActive;
    if (!returned || !activeAsid || !replaceAgentTranscript('silent', readRuntime())) return;
    const viewedAsid = activeAsid;
    void markAgentSessionViewed(viewedAsid)
      .then((viewed) => applyViewed(viewedAsid, viewed))
      .catch(() => {});
  }, [appActive, activeAsid, applyViewed, readRuntime]);

  /**
   * The stream handler, behind a ref for the same reason the sequence is.
   *
   * The effect below opens one SSE connection, and it used to depend on this
   * handler -- whose own dependencies include `activeAsid` and `activeDirectory`.
   * Entering a session changes both, so the live stream was aborted and
   * reopened in the middle of the entry it was opened for, and the catch-up
   * that follows a connect ran twice. The connection now depends on the two
   * things that really identify it.
   */
  const handleStreamEventRef = useRef(handleStreamEvent);
  useEffect(() => {
    handleStreamEventRef.current = handleStreamEvent;
  }, [handleStreamEvent]);

  /**
   * Whether this server carries agent events over its device-wide WebSocket.
   * A boolean, so the stream effect below reconnects only when the answer
   * changes, not on every capability write.
   */
  const wsEvents = useServerCapabilities(
    (state) => state.byServer[serverId]?.includes(WS_EVENTS_CAPABILITY) === true
  );

  // The live channel: the server's event socket when it has one, otherwise the
  // session's SSE stream. Engine output arrives over it; a dropped connection
  // reconnects with a short backoff instead of being papered over by polling.
  useEffect(() => {
    if (!activeAsid) return;
    let mounted = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    let closeStream: () => void = () => {};

    const streamBatch = createAgentStreamBatch((event) => {
      if (mounted) handleStreamEventRef.current(event);
    });

    const connectSse = () => {
      /**
       * Try again, soon.
       *
       * Both ways a stream can end come here. A *failure* is the obvious one.
       * An orderly close is the one that was missing: a gateway restart, a
       * proxy's idle timeout or OpenCode being restarted underneath the
       * connection all end the body with no error at all, and the app used to
       * treat that as nothing happening -- the backoff never armed and the
       * session sat there looking current while the engine moved on.
       */
      const scheduleReconnect = () => {
        // Back on the socket: the stream it closed is not to be reopened.
        if (!mounted || onSocket) return;
        streamBatch.flush();
        // Quiet reconnect. Mobile streams drop often; keep the gap short so
        // a dropped connection costs at most a couple of seconds, not a poll.
        const delay = socketReconnectDelay(attempts);
        attempts += 1;
        reconnectTimer = setTimeout(connectSse, delay);
      };

      // Kept, so unmounting closes the connection a reconnect opened too and
      // not only the first one.
      closeStream = openAgentSessionStream({
        asid: activeAsid,
        sessionId,
        onConnected: () => {
          if (!mounted) return;
          // The gap between the last frame of the old connection and the first
          // of this one.
          catchUpRef.current();
        },
        onEvent: (event) => {
          if (!mounted) return;
          attempts = 0;
          streamBatch.push(event);
        },
        onError: scheduleReconnect,
        onClose: scheduleReconnect,
      });
    };

    /**
     * The socket owns its own reconnects and re-subscribes after each one; its
     * `subscribed` is this session's connect, and the catch-up runs there.
     * Two failed opens in a row, or a socket that cannot be used at all, put
     * this session on SSE -- and not for good: every
     * `SOCKET_RETRY_AFTER_FALLBACK_MS` the socket is tried again beside the
     * stream, and the first `subscribed` moves the session back onto it and
     * closes the stream. A refused pairing (`unauthorized`) or an unusable
     * socket (`unavailable`) is not retried.
     */
    let releaseSocket: (() => void) | null = null;
    let socketRetryTimer: ReturnType<typeof setTimeout> | null = null;
    let onSocket = wsEvents;
    const scheduleSocketRetry = () => {
      if (socketRetryTimer) clearTimeout(socketRetryTimer);
      socketRetryTimer = null;
      const state = gatewaySocketFor(serverId).state;
      // Neither a refused pairing nor a socket this build cannot use comes
      // back on a timer.
      if (!mounted || state === 'unauthorized' || state === 'unavailable') return;
      socketRetryTimer = setTimeout(() => {
        socketRetryTimer = null;
        if (mounted && !onSocket && !releaseSocket) watchSocket();
      }, SOCKET_RETRY_AFTER_FALLBACK_MS);
    };
    const fallBackToSse = () => {
      if (!mounted) return;
      const leaving = onSocket;
      onSocket = false;
      // Can fire inside `watch()` itself, before its release is in hand.
      queueMicrotask(() => {
        releaseSocket?.();
        releaseSocket = null;
        if (!mounted) return;
        if (leaving) {
          streamBatch.flush();
          connectSse();
        }
        // Already on SSE, this was a retry of the socket that failed again.
        scheduleSocketRetry();
      });
    };
    const watchSocket = () => {
      const asid = activeAsid;
      releaseSocket = gatewaySocketFor(serverId).watch(asid, {
        onSubscribed: () => {
          if (!mounted) return;
          if (!onSocket) {
            // Recovered: the socket carries this session again.
            onSocket = true;
            attempts = 0;
            if (reconnectTimer) clearTimeout(reconnectTimer);
            reconnectTimer = null;
            closeStream();
            closeStream = () => {};
          }
          streamBatch.flush();
          catchUpRef.current();
        },
        onEvent: (event) => {
          if (mounted && onSocket) streamBatch.push(event);
        },
        onResync: () => {
          if (mounted && onSocket) streamBatch.push({ type: 'agent.resync', asid, seq: 0 });
        },
        onOpenFailed: (consecutive) => {
          if (consecutive >= 2) fallBackToSse();
        },
        onUnavailable: fallBackToSse,
      });
    };
    if (wsEvents) {
      watchSocket();
    } else {
      connectSse();
    }

    return () => {
      mounted = false;
      streamBatch.cancel();
      if (socketRetryTimer) clearTimeout(socketRetryTimer);
      releaseSocket?.();
      closeStream();
      if (reconnectTimer) clearTimeout(reconnectTimer);
    };
  }, [sessionId, activeAsid, serverId, wsEvents]);

  const handleSelectModel = useCallback(
    (model: ModelRef) => {
      if (activeAsid && !nativeAgentInteraction(readRuntime())) return;
      const owner = captureWorkbenchOwner(activeAsid, activeDirectoryRef.current);
      const applyModel = () => {
        if (!ownsWorkbench(owner)) return;
        pickedModelRef.current = true;
        setManualModelOverride(true);
        applySelectedModel(model);
        rememberAgentChoice(memoryScope, owner.directory, { model }, undefined, activeAgentId);
      };
      if (!activeAsid) {
        applyModel();
        return;
      }
      if (stagesNextTurnModel && isBusyStatus(sessionInfo?.status)) {
        showToast({
          variant: 'info',
          title: t`The agent is still running`,
          message: t`Wait for the turn to end before choosing a model.`,
        });
        return;
      }
      const generation = useGatewayGeneration.getState().byServer[serverId];
      void switchAgentModel(sessionId, activeAsid, model)
        .then(() => {
          if (!ownsWorkbench(owner)) return;
          if (stagesNextTurnModel) {
            if (useGatewayGeneration.getState().byServer[serverId] !== generation) return;
            setStagedModels((previous) => ({
              ...previous,
              [activeAsid]: { serverId, asid: activeAsid, gatewayGeneration: generation, model },
            }));
          } else {
            applyModel();
          }
        })
        .catch((err) => {
          if (!ownsWorkbench(owner)) return;
          showToast({
            variant: 'danger',
            title: t`Could not switch model`,
            message: agentErrorRef.current(err),
          });
        });
    },
    [
      applySelectedModel,
      readRuntime,
      sessionId,
      memoryScope,
      serverId,
      stagesNextTurnModel,
      sessionInfo?.status,
      activeAsid,
      activeAgentId,
      captureWorkbenchOwner,
      ownsWorkbench,
      showToast,
      t,
    ]
  );

  /**
   * Compaction, through the route that exists for it.
   *
   * `/compact` used to be sent as an ordinary prompt and hope OpenCode read it
   * as a command. It is a real endpoint: the request is admitted to the inbox,
   * runs at the next step boundary, and reports itself on
   * `agent.compaction.changed` -- none of which a text prompt could do.
   */
  const handleCompactContext = useCallback(() => {
    if (!activeAsid) return;
    const requested = beginCompaction(
      activeAsid,
      'manual',
      syncRef.current.seq,
      transcriptStore.getState().timeline
    );
    setCompaction(requested);
    compactAgentSession(activeAsid).catch((err) => {
      console.warn('Failed to compact session:', err);
      setCompaction((current) => (current === requested ? null : current));
      showToast({
        variant: 'danger',
        title: t`Could not compact`,
        message: agentErrorRef.current(err),
      });
    });
  }, [activeAsid, showToast, t, transcriptStore]);

  /**
   * Clearing the context is starting a session, not typing `/clear`.
   *
   * v2 has no route that empties a session's history, and a prompt saying
   * "/clear" is a prompt: the model reads it, answers it, and the context is
   * one turn longer than it was. A session with a clean context is a new
   * session -- unless the host's own command catalog carries a `clear`, in
   * which case that is what the reader asked for and it goes to the engine.
   */
  /**
   * A command from the host's own catalog.
   *
   * `POST …/command {name, arguments}` -- not the literal text typed into the
   * prompt, which is what this used to be and what the model then answered as
   * prose.
   */
  const handleRunCommand = useCallback(
    (name: string, args: string) => {
      if (!activeAsid) return;
      sendAgentCommand(activeAsid, {
        name,
        ...(args ? { arguments: args } : {}),
        ...(isBusyStatus(sessionInfo?.status) ? { delivery: 'steer' as const } : {}),
      }).catch((err) => {
        console.warn('Failed to run command:', err);
        showToast({
          variant: 'danger',
          title: t`Could not run that`,
          message: agentErrorRef.current(err),
        });
      });
    },
    [activeAsid, sessionInfo?.status, showToast, t]
  );

  /**
   * A skill from the host's catalog, run as one.
   *
   * The slash menu has listed skills as `/<id>` since it was written, and a
   * picked one went out as a prompt -- so the model was handed the literal
   * "/commit-message" and answered it as prose. `POST …/skill` is the route
   * that exists for it; the failure lands on this screen's own notice and the
   * draft comes back rather than being swallowed.
   */
  const handleInvokeSkill = useCallback(
    async (skill: string, args: string): Promise<boolean> => {
      if (!activeAsid) return false;
      try {
        await invokeAgentSkill(sessionId, activeAsid, { skill });
        // A skill takes no arguments on the wire. Anything typed after it is
        // said out loud rather than dropped in silence.
        if (args) {
          showScreenNotice(
            t`Skill started`,
            t`“${args}” was not sent: a skill takes no arguments.`
          );
        }
        return true;
      } catch (err) {
        console.warn('Failed to run skill:', err);
        showScreenNotice(t`Could not run that skill`, agentErrorRef.current(err));
        return false;
      }
    },
    [activeAsid, sessionId, showScreenNotice, t]
  );

  /** A failed notice or a completed stream awaiting its boundary can be dismissed. */
  const dismissCompaction = useCallback(() => {
    setCompaction((current) => (current?.status !== 'running' ? null : current));
  }, []);

  const handleCancelInboxItem = useCallback(
    (inboxId: string) => {
      if (!activeAsid) return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      // Optimistic, then confirmed: `agent.inbox.changed` carries the whole
      // queue and will correct this if the engine had already delivered it.
      setInbox((prev) => prev.filter((item) => item.id !== inboxId));
      cancelAgentInboxItem(activeAsid, inboxId).catch((err) => {
        // Already delivered or gone: the refetched queue is the answer.
        if (agentRequestErrorDetail(err).code !== 'inbox_item_not_found')
          console.warn('Failed to cancel queued item:', err);
        void refreshInbox();
      });
    },
    [activeAsid, refreshInbox]
  );

  /**
   * Move a queued prompt to the front of the turn, or back into line.
   *
   * `setAgentInboxDelivery` existed with no caller: a prompt's delivery was
   * decided when it was sent and the only thing that could be done to it
   * afterwards was to cancel it. Optimistic, then corrected --
   * `agent.inbox.changed` carries the whole queue and is the state that counts.
   */
  const handleSetInboxDelivery = useCallback(
    (inboxId: string, delivery: 'steer' | 'queue') => {
      if (!activeAsid) return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setInbox((prev) => prev.map((item) => (item.id === inboxId ? { ...item, delivery } : item)));
      setAgentInboxDelivery(activeAsid, inboxId, delivery).catch((err) => {
        void refreshInbox();
        // An item that was delivered or cancelled meanwhile is not a failure
        // to report: the refetched queue shows where it went.
        if (agentRequestErrorDetail(err).code === 'inbox_item_not_found') return;
        console.warn('Failed to change delivery:', err);
        showScreenNotice(t`Could not change delivery`, agentErrorRef.current(err));
      });
    },
    [activeAsid, refreshInbox, showScreenNotice, t]
  );

  const handleClearContext = useCallback(() => {
    const serverCommand = commands.find((command) => command.name.replace(/^\//, '') === 'clear');
    if (activeAsid && serverCommand) {
      sendAgentCommand(activeAsid, { name: serverCommand.name }).catch((err) => {
        console.warn('Failed to run /clear:', err);
      });
      return;
    }
    void handleCreateNewSessionRef.current?.();
  }, [activeAsid, commands]);

  /**
   * The session creator, reachable from a handler declared above it.
   *
   * Assigned in an effect rather than during render: a ref written while
   * rendering is a ref React may throw away under Strict Mode.
   */
  /**
   * The three sheet openers, reachable from the command dispatcher above them.
   *
   * Assigned in an effect rather than during render, for the reason
   * `react/refs` gives everywhere else in this file.
   */
  const openSessionsSheetRef = useRef<(() => void) | null>(null);
  const openModelSheetRef = useRef<(() => void) | null>(null);
  const openModeSheetRef = useRef<(() => void) | null>(null);

  // Held in a ref so the sheet actions that use it stay stable and do not
  // re-publish the action object on every render.
  const handleSendPromptRef = useRef<
    | ((text: string, attachments?: string[], delivery?: 'steer' | 'queue') => Promise<boolean>)
    | null
  >(null);

  /**
   * Send, and say so when it did not.
   *
   * Answers whether the prompt was accepted, because the composer clears the
   * draft and the staged attachments on the strength of it. All three failure
   * paths here used to be a `console.warn`: the draft was cleared, the
   * attachments were dropped, and the optimistic row sat in the transcript
   * looking exactly like a message that had been delivered. The reader waited
   * for a reply to something the engine had never been told about.
   */
  const dispatchPrompt = async (
    text: string,
    attachments?: string[],
    delivery?: 'steer' | 'queue',
    attachmentOwnership?: AgentPromptOwnership
  ): Promise<boolean> => {
    if (attachmentOwnership && !attachmentOwnership.isCurrent()) return false;
    const running = isBusyStatus(sessionInfo?.status);
    if (
      !canSendPrompts ||
      !canSendAgentPrompt(
        running,
        agentFeatures.inbox,
        agentFeatures.extra.promptSteering === true,
        delivery
      )
    )
      return false;
    const promptDelivery = running ? delivery : undefined;
    const sourceAsid = activeAsidRef.current;
    const stagedChoice = sourceAsid ? stagedModels[sourceAsid] : undefined;
    let directory = activeDirectoryRef.current ?? sessionInfo?.directory;
    let requestOwner = captureWorkbenchOwner(sourceAsid, directory);
    const ownsRoute = () =>
      mountedRef.current &&
      (!attachmentOwnership || attachmentOwnership.isCurrent()) &&
      agentWorkbenchRouteMatches(
        requestOwner,
        captureWorkbenchOwner(activeAsidRef.current, activeDirectoryRef.current)
      ) &&
      useGatewayConnectionStore.getState().record?.serverId === requestOwner.serverId &&
      activeDirectoryRef.current === directory;
    const ownsSource = () => ownsRoute() && activeAsidRef.current === sourceAsid;
    let currentAsid = sourceAsid;
    let promptAgentId = activeAgentId;
    if (!currentAsid) {
      if (newSessionCreationRef.current) return false;
      newSessionCreationRef.current = true;
      setCreatingSession(true);
      const params = newSessionParams(directory);
      if (!ownsSource()) {
        newSessionCreationRef.current = false;
        setCreatingSession(false);
        return false;
      }
      // Every exit below still returns `false` from this function, and the
      // flag clears whichever way it ends; see `settleAfter` and `recoverWith`.
      const sessionStarted = await settleAfter(
        async () =>
          recoverWith(
            async () => {
              const created = await createAgentSession(sessionId, params);
              markAgentUsed(serverId, created.agent_id);
              if (!ownsSource()) return false;
              const advancedOwner = advanceAgentWorkbenchOwnerAfterCreate(
                requestOwner,
                captureWorkbenchOwner(activeAsidRef.current, activeDirectoryRef.current),
                created.asid
              );
              if (!advancedOwner) return false;
              directory = created.directory ?? directory;
              if (
                attachmentOwnership &&
                !attachmentOwnership.advanceAfterCreate(created.asid, directory)
              )
                return false;
              activeDirectoryRef.current = directory;
              setActiveDirectory(directory);
              freshSessionRef.current = created.asid;
              setSessions((previous) => [
                created,
                ...previous.filter((item) => item.asid !== created.asid),
              ]);
              setLoading(false);
              currentAsid = created.asid;
              promptAgentId = created.agent_id;
              activeAsidRef.current = created.asid;
              setActiveAsid(created.asid);
              setSessionInfo(created);
              requestOwner = { ...advancedOwner, directory };
              return true;
            },
            (err) => {
              console.warn('Failed to create session on prompt send:', err);
              if (ownsSource()) {
                const unconfirmed = isAgentDeliveryUnconfirmed(err);
                if (unconfirmed) void refreshSessions().catch(() => {});
                showToast({
                  variant: 'danger',
                  title: unconfirmed
                    ? t`Could not confirm submission`
                    : t`Could not start a session`,
                  message: unconfirmed
                    ? t`Your draft is kept. Check the conversation before sending again. ${agentErrorRef.current(err)}`
                    : agentErrorRef.current(err),
                });
              }
              return false;
            }
          ),
        () => {
          newSessionCreationRef.current = false;
          setCreatingSession(false);
        }
      );
      if (!sessionStarted) return false;
    }
    if (!currentAsid || !ownsRoute() || activeAsidRef.current !== currentAsid) return false;
    // The session this prompt goes to, fixed here: `currentAsid` is assigned
    // inside the create above, so closures below read this narrowed copy.
    const promptAsid = currentAsid;

    const resolvedHandoff = supportsSessionHandoff
      ? resolveComposerHandoff(text, mentionAgents, mentionSessions)
      : null;
    if (resolvedHandoff) {
      return recoverWith(
        async () => {
          if (!ownsRoute() || activeAsidRef.current !== promptAsid) return false;
          const receipt = await handoffAgentSession(sessionId, promptAsid, {
            text: resolvedHandoff.text,
            ...(resolvedHandoff.kind === 'session'
              ? { targetAsid: resolvedHandoff.asid }
              : {
                  targetAgentId: resolvedHandoff.agentId,
                  ...(directory ? { directory } : {}),
                }),
            attachments,
            delivery: promptDelivery,
          });
          if (!ownsRoute() || activeAsidRef.current !== promptAsid) return false;
          if (receipt.target_agent_id) markAgentUsed(serverId, receipt.target_agent_id);
          if (receipt.target_session) {
            const targetSession = receipt.target_session;
            setSessions((previous) => [
              targetSession,
              ...previous.filter((item) => item.asid !== targetSession.asid),
            ]);
          } else {
            void refreshSessions().catch(() => {});
          }
          if (receipt.target_asid) {
            selectAsid(receipt.target_asid);
          }
          return true;
        },
        (err) => {
          console.warn('Failed to hand off session:', err);
          if (ownsRoute() && activeAsidRef.current === promptAsid) {
            showToast({
              variant: 'danger',
              title: t`Handoff failed`,
              message: agentErrorRef.current(err),
              durationMs: 6000,
            });
          }
          return false;
        }
      );
    }

    const nativeQueuesWhileRunning = running && agentFeatures.extra.promptSteering !== true;
    const isQueued =
      promptDelivery === 'queue' || (promptDelivery === undefined && nativeQueuesWhileRunning);
    const immediateText = !attachments?.length && !isQueued;
    const optimistic = agentPromptUsesOptimisticRow(
      promptAgentId,
      attachments,
      isQueued ? 'queue' : promptDelivery
    );
    const tempKey = `temp_usr_${Date.now()}`;

    if (optimistic) {
      // Optimistically add user text item.
      //
      // With an order key, not on the strength of its id: a locally made
      // `msg_1758…` sorts after the engine's `msg_019…`, so the reply to this
      // message used to render above it and jump back into place when the turn
      // ended. The key puts the row after everything on screen and before
      // anything the engine makes next, and the acknowledged row inherits it.
      const tempUserItem: TimelineItem = {
        id: tempKey,
        // The key the list will draw this row under, kept when the engine's own
        // row takes its place: see `TimelineItem.row_key`.
        row_key: tempKey,
        message_id: `msg_${Date.now()}`,
        ordinal: 0,
        seq: syncRef.current.seq + 1,
        updated_ms: Date.now(),
        role: 'user',
        part: { type: 'text', text },
        attachments,
        queued: isQueued,
        order: orderKeyAfter(transcriptStore.getState().timeline),
      };
      setTimeline((prev) => [...prev, tempUserItem]);
      setScrollToSentRow(`grp_${tempKey}`);
    } else if (immediateText) {
      // Follow the soon-to-arrive native row when sending from further up.
      void listRef.current?.scrollToEnd({ animated: false });
    }

    // No optimistic title. Auto-titling happens on the engine's first turn and
    // arrives as `agent.session.updated`; a client-side guess made from the
    // first thirty characters was only ever replaced a few seconds later, and
    // it is what put a truncated prompt in the strip instead of a real title.
    if (immediateText)
      setSessionInfo((previous) =>
        previous?.asid === promptAsid ? { ...previous, status: 'busy' } : previous
      );

    return recoverWith(
      async () => {
        // Selection can change between the optimistic row and the network call.
        // Do not send a newly-created prompt through the newly-selected gateway.
        if (!ownsRoute() || activeAsidRef.current !== promptAsid) return false;
        await sendAgentPrompt(sessionId, promptAsid, {
          text,
          attachments,
          delivery: promptDelivery,
        });
        if (!ownsRoute() || activeAsidRef.current !== promptAsid) return false;
        // The inbox item is the queued row. `agent.inbox.changed` normally
        // brings it; a read covers an event that is late or was missed.
        if (isQueued) void refreshInbox().catch(() => {});
        // Starting a new turn consumes staging; steering the current turn does not.
        // Session metadata confirms the resulting model and effort.
        if (stagedChoice && !running) {
          setStagedModels((previous) => {
            if (previous[promptAsid] !== stagedChoice) return previous;
            const next = { ...previous };
            delete next[promptAsid];
            return next;
          });
        }
        setSessionInfo((prev) => {
          if (!prev || prev.asid !== promptAsid || !prev.prompt_suggestion) return prev;
          const cleared = { ...prev };
          delete cleared.prompt_suggestion;
          return cleared;
        });
        setSessions((prev) =>
          prev.some((s) => s.asid === promptAsid && s.prompt_suggestion !== undefined)
            ? prev.map((s) => {
                if (s.asid !== promptAsid || s.prompt_suggestion === undefined) return s;
                const cleared = { ...s };
                delete cleared.prompt_suggestion;
                return cleared;
              })
            : prev
        );
        return true;
      },
      (err) => {
        console.warn('Failed to send prompt:', err);
        if (!ownsRoute() || activeAsidRef.current !== promptAsid) return false;
        // A deadline is not a refusal: the gateway may have delivered the
        // prompt and answered too late, and a message the reader resends on
        // that reading arrives twice. The row stays until the snapshot says
        // whether it landed, and the toast says to check before sending again.
        const unconfirmed = isAgentDeliveryUnconfirmed(err);
        const refused = immediateText && !unconfirmed;
        // Otherwise the row goes with the failure. A message that was never
        // delivered has no business sitting in the transcript, and the draft
        // comes back so the reader can try again rather than retype it.
        if (refused && optimistic)
          setTimeline((prev) => prev.filter((item) => item.id !== tempKey));
        // Read authoritative state after an unknown receipt. This neither
        // invents a canonical attachment row nor repeats the prompt.
        if (immediateText || unconfirmed) void loadSnapshot('silent');
        if (unconfirmed && (promptDelivery || running)) void refreshInbox().catch(() => {});
        showToast({
          variant: 'danger',
          title: refused ? t`Message not sent` : t`Could not confirm submission`,
          message: refused
            ? agentErrorRef.current(err)
            : t`Your draft is kept. Check the conversation before sending again. ${agentErrorRef.current(err)}`,
          durationMs: 6000,
        });
        return false;
      }
    );
  };

  const handleSendPrompt = async (...args: Parameters<typeof dispatchPrompt>): Promise<boolean> => {
    // React state does not synchronously lock two taps in the same frame.
    if (promptDispatchRef.current || newSessionCreationRef.current) return false;
    promptDispatchRef.current = true;
    return settleAfter(
      async () => {
        return await dispatchPrompt(...args);
      },
      () => {
        promptDispatchRef.current = false;
      }
    );
  };

  // Assigned in an effect rather than during render: a ref written while
  // rendering is a ref React may throw away under Strict Mode, and the rule
  // that forbids it is the same one `react/refs` enforces everywhere else.
  useEffect(() => {
    handleSendPromptRef.current = handleSendPrompt;
  });

  /**
   * Stop, and then wait to be told what happened.
   *
   * This used to force `status: 'idle'` in a `finally`, including when the
   * abort threw -- so a failed abort showed a stopped agent that was still
   * running, and the reader's next prompt landed in the middle of a turn they
   * believed was over. The engine answers an interrupt with
   * `agent.status.changed: interrupted`; that is the status, and a refusal is
   * said out loud rather than papered over.
   */
  const handleAbort = useCallback(async () => {
    if (!activeAsid || !readCanSendPrompts()) return;
    try {
      await abortAgentSession(sessionId, activeAsid);
    } catch (err) {
      console.warn('Failed to abort session:', err);
      showToast({
        variant: 'danger',
        title: t`Could not stop it`,
        message: agentErrorRef.current(err),
      });
    }
  }, [activeAsid, sessionId, showToast, t, readCanSendPrompts]);

  /**
   * The agent mode, switched on the session rather than in a local variable.
   *
   * `switchAgentMode` existed in the client with no caller: picking Plan set a
   * string in this component, drew a different word on the chip, and the
   * session went on running Build. Model and agent are both session state in
   * v2 -- switch first, then prompt -- so this is the same shape as the model
   * picker, including the toast when the engine refuses (it does refuse: agent
   * ids are lowercase, and a display name is rejected).
   */
  const handleSelectAgentMode = useCallback(
    (agent: string) => {
      const configuredModel = catalogModelRef(
        availableAgents.find((entry) => entry.id === agent)?.model,
        catalogModels
      );
      const owner = captureWorkbenchOwner(activeAsid, activeDirectoryRef.current);
      const applyMode = () => {
        if (!ownsWorkbench(owner)) return;
        pickedAgentRef.current = true;
        pickedModelRef.current = false;
        setManualModelOverride(false);
        setSelectedAgent(agent);
        rememberAgentChoice(
          memoryScope,
          owner.directory,
          { mode: agent },
          undefined,
          activeAgentId
        );
      };
      if (!activeAsid) {
        applyMode();
        if (configuredModel) applySelectedModel(configuredModel);
        return;
      }
      void switchAgentMode(activeAsid, agent)
        .then(async () => {
          if (!ownsWorkbench(owner)) return;
          applyMode();
          if (!configuredModel) return;
          try {
            await switchAgentModel(sessionId, activeAsid, configuredModel);
            if (!ownsWorkbench(owner)) return;
            applySelectedModel(configuredModel);
          } catch (err) {
            if (!ownsWorkbench(owner)) return;
            showToast({
              variant: 'danger',
              title: t`Could not switch model`,
              message: agentErrorRef.current(err),
            });
          }
        })
        .catch((err) => {
          if (!ownsWorkbench(owner)) return;
          showToast({
            variant: 'danger',
            title: t`Could not switch agent`,
            message: agentErrorRef.current(err),
          });
        });
    },
    [
      activeAsid,
      sessionId,
      memoryScope,
      showToast,
      t,
      availableAgents,
      catalogModels,
      applySelectedModel,
      activeAgentId,
      captureWorkbenchOwner,
      ownsWorkbench,
    ]
  );

  /**
   * How many "Always allow" replies have landed.
   *
   * `allow_always` is the one answer whose consequence outlives the prompt, so
   * the context sheet's list of saved rules has to be told that it has changed.
   * The count rather than the list: the sheet is the only thing that reads the
   * rules, and it reads them from the gateway.
   */
  const [savedPermissionsRevision, setSavedPermissionsRevision] = useState(0);
  /**
   * How many times a project's worktree inventory has moved under us.
   *
   * `agent.worktree.changed` carries no `asid` and no `seq`: it belongs to a
   * project rather than to a session, so it reaches every reader and is not
   * replayable from anyone's ring buffer. Nothing here needs its payload --
   * the sheet re-lists from the route, which is the only thing that can answer
   * authoritatively -- so what is kept is the count, and the sheet watches it.
   */

  const handlePermissionDecision = useCallback(
    async (permId: string, decision: PermissionDecision) => {
      if (!nativeAgentInteraction(readRuntime())) return;
      const request = permissions.find((permission) => permission.id === permId);
      if (!request) return;
      const asid = request.asid || activeAsidRef.current;
      if (!asid) return;
      const capturedTarget = permissionTargetsRef.current.get(permId);
      const directory = activeDirectoryRef.current;
      const sourceAsid = capturedTarget?.asid ?? activeAsidRef.current;
      const target =
        capturedTarget ?? (sourceAsid === asid ? homeTargetFor(asid, directory) : null);
      const capturedOwner = captureWorkbenchOwner(sourceAsid, directory);
      if (!ownsWorkbench(capturedOwner)) return;
      const environment = readAutoPermission();
      if (useGatewayConnectionStore.getState().record !== environment.owner.connection) return;
      const ticket = permissionReplies.begin(environment.owner, request, false);
      if (!ticket) return;
      try {
        await replyAgentPermission(sessionId, asid, permId, decision);
      } catch (err) {
        permissionReplies.finish(ticket, false);
        console.warn('Failed to reply permission:', err);
        if (ownsWorkbench(capturedOwner))
          showToast({
            variant: 'danger',
            title: t`Could not reply`,
            message: agentErrorRef.current(err),
          });
        return;
      }
      permissionReplies.finish(ticket, true);
      // The gateway confirmed this exact request. Its Home summary is allowed
      // to settle after navigation, while the visible workbench is not.
      if (target) {
        useHomeAttention.getState().resolve(target, permId);
        permissionTargetsRef.current.delete(permId);
      }
      if (!ownsWorkbench(capturedOwner)) return;
      if (decision === 'allow_always') setSavedPermissionsRevision((count) => count + 1);
      setPermissions((prev) => prev.filter((p) => p.id !== permId));
    },
    [
      readRuntime,
      permissionReplies,
      readAutoPermission,
      captureWorkbenchOwner,
      homeTargetFor,
      ownsWorkbench,
      permissions,
      sessionId,
      showToast,
      t,
    ]
  );

  // One switch in flight at a time: the agent answers, then the switch moves.
  const yoloSwitchingRef = useRef(false);
  const handleToggleYoloMode = useCallback(() => {
    const environment = readAutoPermission();
    if (
      !samePermissionReplyOwner(permissionOwner, environment.owner) ||
      useGatewayConnectionStore.getState().record !== permissionOwner.connection ||
      !environment.asid ||
      yoloSwitchingRef.current
    )
      return;
    yoloSwitchingRef.current = true;
    const next = !environment.enabled;
    setAgentAutoApprove(environment.asid, next)
      .then((state) => {
        if (samePermissionReplyOwner(readAutoPermission().owner, environment.owner))
          setYoloMode(state.enabled === true);
      })
      .catch((err) => {
        showToast({
          variant: 'danger',
          title: t`Could not switch auto-approve`,
          message: agentErrorRef.current(err),
        });
      })
      .finally(() => {
        yoloSwitchingRef.current = false;
      });
  }, [permissionOwner, setYoloMode, readAutoPermission, showToast, t]);

  /**
   * Switching auto-approval on answers what is already waiting.
   *
   * The switch used to apply only to the next request: a reader who turned
   * it on because a prompt was in the way found that prompt still there, and
   * the badge saying the opposite. `handleAutoPermission` keeps every check
   * of its own -- owner, session, native interaction, the decision -- so
   * what it leaves alone here it would have left alone on arrival too.
   */
  const answerWaitingPermissions = useEffectEvent(() => {
    for (const permission of permissions) handleAutoPermission(permission);
  });
  useEffect(() => {
    if (yoloMode) answerWaitingPermissions();
  }, [yoloMode]);

  const handleFormSubmit = useCallback(
    async (formId: string, answers: Record<string, unknown>) => {
      const request = forms.find((form) => form.id === formId);
      if (!request || !canReplyAgentForm(request, readRuntime())) return;
      if (!activeAsid || activeAsidRef.current !== activeAsid) return;
      const ownsReply = () =>
        activeAsidRef.current === activeAsid &&
        useGatewayGeneration.getState().byServer[serverId] === gatewayGeneration &&
        useGatewayConnectionStore.getState().record?.serverId === serverId;
      if (!ownsReply()) return;
      try {
        await replyAgentForm(sessionId, activeAsid, formId, answers);
      } catch (err) {
        console.warn('Failed to reply form:', err);
        showToast({
          variant: 'danger',
          title: t`Could not reply`,
          message: agentErrorRef.current(err),
        });
        return;
      }
      if (ownsReply()) {
        useInAppNotifications
          .getState()
          .resolveQuestion({ serverId, asid: activeAsid, formId, generation: gatewayGeneration });
        questionDrafts.resolve(questionDraftOwner, formId, 'answered');
        setForms((prev) => prev.filter((f) => f.id !== formId));
      }
    },
    [
      readRuntime,
      activeAsid,
      forms,
      serverId,
      sessionId,
      showToast,
      t,
      questionDrafts,
      questionDraftOwner,
      gatewayGeneration,
    ]
  );

  const handleCreateNewSession = useCallback(
    async (agentId?: string) => {
      if (newSessionCreationRef.current || promptDispatchRef.current) return;
      // More than one agent is ready and none was named: ask first. The picker
      // calls back here with its answer.
      if (!agentId && agentChoiceRef.current.offersChoice) {
        setAgentPickerOpen(true);
        return;
      }
      if (isOffline) {
        showToast({
          variant: 'danger',
          title: t`${agentName} is offline`,
          message: startAdvice,
        });
        return;
      }
      newSessionCreationRef.current = true;
      setCreatingSession(true);
      const directory = activeDirectoryRef.current ?? sessionInfo?.directory;
      const sourceAsid = activeAsidRef.current;
      const capturedOwner = captureWorkbenchOwner(sourceAsid, directory);
      const params = newSessionParams(directory, agentId);
      const ownsCreate = () => ownsWorkbench(capturedOwner) && activeAsidRef.current === sourceAsid;
      if (!ownsCreate()) {
        newSessionCreationRef.current = false;
        setCreatingSession(false);
        return;
      }
      return settleAfter(
        async () => {
          try {
            const created = await createAgentSession(sessionId, params);
            markAgentUsed(serverId, created.agent_id);
            if (agentId) agentChoiceRef.current.select(agentId);
            if (!ownsCreate()) return;
            freshSessionRef.current = created.asid;
            setSessions((previous) => [
              created,
              ...previous.filter((item) => item.asid !== created.asid),
            ]);
            setLoading(false);
            activeAsidRef.current = created.asid;
            setActiveAsid(created.asid);
            setSessionInfo(created);
            setTimeline([]);
            setWindowStart(0);
            setPermissions([]);
            setForms([]);
            syncRef.current = CATCH_UP_START;
            refreshSessions();
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            showScreenNotice(t`New session`, t`Started with a clean context.`);
          } catch (err) {
            console.warn('Failed to create session:', err);
            if (ownsCreate()) {
              if (isAgentOfflineError(err)) setIsOffline(true);
              showToast({
                variant: 'danger',
                title: t`Could not create session`,
                message: agentErrorRef.current(err, t`Failed to create agent session`),
              });
            }
          }
        },
        () => {
          newSessionCreationRef.current = false;
          setCreatingSession(false);
        }
      );
    },
    [
      agentName,
      startAdvice,
      setTimeline,
      isOffline,
      sessionId,
      serverId,
      newSessionParams,
      sessionInfo,
      captureWorkbenchOwner,
      ownsWorkbench,
      agentChoiceRef,
      markAgentUsed,
      t,
      refreshSessions,
      showToast,
      showScreenNotice,
    ]
  );

  // Left to the compiler: a row per ready agent, and a way out.
  const agentPickerItems: AgentActionMenuItem[] = [
    ...agentChoice.ready.map((agent) => ({
      id: agent.id,
      label: agent.name,
      testID: `agent-new-session-picker-${agent.id}`,
      onPress: () => {
        setAgentPickerOpen(false);
        void handleCreateNewSession(agent.id);
      },
    })),
    {
      id: 'cancel',
      label: t`Cancel`,
      testID: 'agent-new-session-picker-cancel',
      onPress: () => setAgentPickerOpen(false),
    },
  ];

  useEffect(() => {
    handleCreateNewSessionRef.current = handleCreateNewSession;
    if (createNewSessionRef) {
      createNewSessionRef.current = handleCreateNewSession;
    }
  }, [createNewSessionRef, handleCreateNewSession]);

  const canMutateSession = useCallback(
    (action: AgentSessionAction, asid: string, supplied?: AgentSessionInfo) => {
      const info =
        (sessionInfo?.asid === asid ? sessionInfo : undefined) ??
        sessions.find((session) => session.asid === asid) ??
        Object.values(childrenByParent)
          .flat()
          .find((session) => session.asid === asid) ??
        supplied;
      if (!info || info.asid !== asid) return false;
      const current = asid === activeAsidRef.current ? { ...info, runtime: readRuntime() } : info;
      return canMutateAgentSession(
        action,
        current,
        agentFeaturesFor(
          useAgents.getState().index.servers[serverId]?.agents?.agents,
          info.agent_id
        ),
        useServerCapabilities.getState().byServer[serverId]
      );
    },
    [sessionInfo, sessions, childrenByParent, readRuntime, serverId]
  );

  const handleForkSession = useCallback(
    async (source: AgentSessionInfo) => {
      if (
        newSessionCreationRef.current ||
        promptDispatchRef.current ||
        !canMutateSession('fork', source.asid, source)
      )
        return;
      const owner = captureWorkbenchOwner(activeAsidRef.current, activeDirectoryRef.current);
      if (!ownsWorkbench(owner)) return;
      newSessionCreationRef.current = true;
      setCreatingSession(true);
      return settleAfter(
        async () => {
          try {
            const created = await forkAgentSession(source.asid, source.agent_id);
            if (!ownsWorkbench(owner)) return;
            setSessions((previous) => [
              created,
              ...previous.filter((item) => item.asid !== created.asid),
            ]);
            // Navigation follows the accepted fork. A failure leaves the original
            // transcript, scroll position, and composer draft untouched.
            selectAsid(created.asid);
          } catch (error) {
            if (ownsWorkbench(owner))
              showScreenNotice(t`Could not fork`, agentErrorRef.current(error));
          }
        },
        () => {
          newSessionCreationRef.current = false;
          setCreatingSession(false);
        }
      );
    },
    [canMutateSession, captureWorkbenchOwner, ownsWorkbench, selectAsid, showScreenNotice, t]
  );

  /**
   * A new name for a session, everywhere it is shown, before the engine has
   * answered -- and the old one back if it refuses.
   *
   * `renameAgentSession` existed with no caller: the only title a session could
   * ever have was the one OpenCode auto-titled it with on its first turn. The
   * rename lands in three places at once (the header pill, the strip's chip and
   * the sheet's row), which is why it is written here rather than in the sheet:
   * they all read the same lists.
   */
  const handleRenameSession = useCallback(
    (asid: string, title: string, supplied?: AgentSessionInfo) => {
      if (!canMutateSession('rename', asid, supplied)) return;
      const next = title.trim();
      if (!asid || !next) return;
      const previous =
        sessions.find((session) => session.asid === asid)?.title ??
        (sessionInfo?.asid === asid ? sessionInfo.title : undefined);
      if (previous === next) return;
      const renameDirectory =
        asid === activeAsidRef.current
          ? (activeDirectoryRef.current ??
            (sessionInfo?.asid === asid ? sessionInfo.directory : undefined))
          : sessions.find((session) => session.asid === asid)?.directory;
      const renameTarget = homeTargetFor(asid, renameDirectory, supplied?.agent_id);

      const apply = (value: string) => {
        setSessions((prev) =>
          prev.map((session) => (session.asid === asid ? { ...session, title: value } : session))
        );
        setChildrenByParent((prev) => applyChildTitle(prev, asid, value));
        setSessionInfo((prev) => (prev && prev.asid === asid ? { ...prev, title: value } : prev));
      };

      apply(next);
      renameAgentSession(asid, next)
        .then(() => {
          if (renameTarget) {
            void useHomeRecentsStore.getState().updateTitle(renameTarget, next);
          }
        })
        .catch((err) => {
          console.warn('Failed to rename session:', err);
          // Back to what it was called, rather than leaving a name on screen that
          // exists nowhere else.
          if (previous !== undefined) apply(previous);
          showScreenNotice(t`Could not rename`, agentErrorRef.current(err));
        });
    },
    [canMutateSession, homeTargetFor, sessions, sessionInfo, showScreenNotice, t]
  );

  /**
   * Delete a session, and go somewhere honest if it was the one on screen.
   *
   * The latest of what is left, or the empty state -- never a new session made
   * on the reader's behalf: deleting one thing must not create another. The
   * confirmation is the caller's; by the time this runs it has been given.
   * Nothing moves until the gateway agrees: a refusal ("a terminal holds this
   * session") leaves every row where it was and answers with what to say,
   * which the asking surface shows in place. Never retried.
   */
  const handleDeleteSession = useCallback(
    async (asid: string, supplied?: AgentSessionInfo): Promise<string | null> => {
      if (!asid || !canMutateSession('delete', asid, supplied)) return null;
      const deletedInfo =
        sessions.find((session) => session.asid === asid) ??
        Object.values(childrenByParent)
          .flat()
          .find((session) => session.asid === asid);
      // Capture identity before the answer, while the session is still listed.
      const deletedTarget = homeTargetFor(asid, deletedInfo?.directory, deletedInfo?.agent_id);
      try {
        await deleteAgentSession(asid);
      } catch (err) {
        console.warn('Failed to delete session:', err);
        return sessionDeleteFailureMessage(err);
      }

      childrenRequestRef.current++;
      const remaining = sessionsRef.current.filter((session) => session.asid !== asid);
      setSessions((prev) => prev.filter((session) => session.asid !== asid));
      setChildrenByParent((prev) => dropSession(prev, asid));
      if (activeAsidRef.current === asid) {
        const next = latestSession(remaining);
        setTimeline([]);
        setWindowStart(0);
        setPermissions([]);
        setForms([]);
        setInbox([]);
        syncRef.current = CATCH_UP_START;
        activeAsidRef.current = next?.asid;
        setActiveAsid(next?.asid);
        setSessionInfo(next ?? null);
      }
      if (deletedTarget) {
        void useHomeRecentsStore.getState().remove(deletedTarget);
        useHomeAttention.getState().observe(deletedTarget, [], Date.now());
      }
      return null;
    },
    [canMutateSession, setTimeline, sessions, childrenByParent, homeTargetFor]
  );

  const handleSelectWorkspace = useCallback(
    async (directory: string, project?: AgentProject) => {
      const selection = ++workspaceSelectionRef.current;
      const capturedOwner: AgentWorkbenchOwner = {
        serverId,
        sessionId,
        generation: ownerGenerationRef.current,
        asid: activeAsidRef.current,
        directory: activeDirectoryRef.current,
        // This command intentionally changes the workspace after it is
        // accepted; selectionRef still invalidates an older picker result.
        matchDirectory: false,
      };
      const ownsSelection = () =>
        selection === workspaceSelectionRef.current && ownsWorkbench(capturedOwner);
      if (!ownsSelection()) return;
      // A `~` path is the reader's spelling, not a workspace: only the
      // gateway knows which folder it names, and an older one refuses it
      // (`400 invalid_directory`). Kept as typed, it became a workspace of
      // its own -- `~/Work/muqun/themes`, with no sessions in it -- and a
      // refusal left the screen standing on it. So the session the gateway
      // answers with names the folder, and a refusal puts the old one back.
      const typedHome = isHomeRelativePath(directory);
      const previousDirectory = activeDirectoryRef.current;
      const remembered = loadRememberedAgentSession(sessionId, directory);
      activeDirectoryRef.current = directory;
      setActiveDirectory(directory);
      // Home's explicit new-session intent has no backend session yet. Keep
      // this draft on the chosen directory; the first prompt is the operation
      // that creates the session. Calling list/create here would silently
      // replace the fresh draft with an existing or empty project session.
      if (shouldPreserveNewSessionDraft(initialIntent, activeAsidRef.current)) return;
      const params = newSessionParams(directory);
      return recoverWith(
        async () => {
          // A workspace that already has sessions opens on the one the reader
          // last had open there, or on its most recent one; only an empty
          // workspace gets a new session made for it.
          const existing = await listAgentSessions(sessionId, { roots: true, directory });
          if (!ownsSelection()) return;
          const opening = existing ? pickSessionToOpen(existing, remembered) : null;
          let target = opening;
          if (!target) {
            if (!ownsSelection()) return;
            target = await createAgentSession(sessionId, params);
            if (!ownsSelection()) return;
          }
          if (!ownsSelection()) return;
          // The gateway's canonical folder wins over what was typed.
          const settled = settledWorkspaceDirectory(directory, target.directory);
          if (settled !== activeDirectoryRef.current) {
            activeDirectoryRef.current = settled;
            setActiveDirectory(settled);
          }
          activeAsidRef.current = target.asid;
          setActiveAsid(target.asid);
          setSessionInfo(target);
          if (!opening) {
            // The directory's list may already have settled empty before create.
            const created = target;
            freshSessionRef.current = created.asid;
            setSessions((previous) => [
              created,
              ...previous.filter((item) => item.asid !== created.asid),
            ]);
          }
          setTimeline([]);
          setWindowStart(0);
          setPermissions([]);
          setForms([]);
          syncRef.current = CATCH_UP_START;
        },
        (err) => {
          console.warn('Failed to switch workspace session:', err);
          if (ownsSelection()) {
            if (typedHome && activeDirectoryRef.current === directory) {
              activeDirectoryRef.current = previousDirectory;
              setActiveDirectory(previousDirectory);
            }
            if (isAgentOfflineError(err)) setIsOffline(true);
            showToast({
              variant: 'danger',
              title: t`Could not create session`,
              // An older gateway takes absolute paths only, and its own
              // sentence for that does not say what to type instead.
              message:
                typedHome && agentRequestErrorDetail(err).code === 'invalid_directory'
                  ? t`This computer does not expand ~. Type the full path, starting with /.`
                  : agentErrorRef.current(err, t`Failed to switch project`),
            });
          }
        }
      );
    },
    [setTimeline, newSessionParams, ownsWorkbench, initialIntent, serverId, sessionId, showToast, t]
  );

  /**
   * Point the open session at another directory, and keep it open.
   *
   * Not `handleSelectWorkspace`: that one *leaves* -- it finds or starts a
   * session in the workspace picked and swaps the transcript for that
   * session's. A move keeps this session, its history and whatever it is
   * running, and changes the ground under it. A running session may be moved;
   * the engine handles delivery, and refusing here would be the app inventing
   * a rule OpenCode does not have.
   *
   * The reply is applied *and* `agent.session.updated` follows with the same
   * directory, which is deliberate belt and braces: the event is what moves
   * the header pill and the strip, and the reply is what makes the sheet's own
   * dismissal land on a screen that has already changed.
   */
  const handleMoveSession = useCallback(
    async (directory: string) => {
      const asid = activeAsid;
      if (!asid) return;
      try {
        const moved = await moveAgentSession(asid, directory);
        activeDirectoryRef.current = directory;
        setActiveDirectory(directory);
        if (moved) {
          setSessionInfo((prev) =>
            prev && prev.asid === moved.asid ? { ...prev, ...moved } : moved
          );
          setSessions((prev) =>
            prev.map((session) =>
              session.asid === moved.asid ? { ...session, ...moved } : session
            )
          );
        }
        refreshSessions();
      } catch (err) {
        console.warn('Failed to move session:', err);
        // A target that is not there any more is named, not spelled as a
        // status -- the same sentence the screen and both sheets use. Nothing
        // is latched: the session has not moved, so this is about the folder
        // that was picked and not the one it is still standing in.
        const detail = err instanceof Error ? err.message : String(err);
        const gone = detail.includes('workspace_missing') ? { directory } : null;
        showScreenNotice(
          t`Could not move this session`,
          gone ? t`Project folder is missing: ${gone.directory}` : agentErrorRef.current(err)
        );
      }
    },
    [activeAsid, refreshSessions, showScreenNotice, t]
  );

  /**
   * Opening a picker is a navigation, not a boolean.
   *
   * Each of these used to flip a `visible` flag on a `<Modal>` that was in the
   * tree either way -- six components, six `useSafeAreaInsets` subscriptions
   * and, for the model and mode sheets, an effect watching that flag so it
   * could fetch the catalog. As routes they are mounted by the navigator when
   * the reader arrives and unmounted when they leave, so none of that work
   * exists until it is asked for. Identity travels as a param; what the sheet
   * reads while it is open comes from `stores/agent-sheet-bridge.ts`.
   */
  const openSessionsSheet = useCallback(() => {
    router.push('/agent-sessions');
  }, [router]);

  // Lock before navigation commits; a rapid third/fourth tap cannot stack sheets.
  const treeSheetOpeningRef = useRef(false);
  useEffect(() => {
    if (rootRouteName !== 'agent-session-tree') treeSheetOpeningRef.current = false;
  }, [rootRouteName]);
  const openSessionTree = (rootAsid: string) => {
    if (!isGlobalOwner() || treeSheetOpeningRef.current || rootRouteName === 'agent-session-tree')
      return;
    treeSheetOpeningRef.current = true;
    void refreshChildren(rootAsid).catch(() => {});
    router.navigate({ pathname: '/agent-session-tree', params: { rootAsid } });
  };

  // One detail route at a time. The route itself changes nested targets with
  // setParams, and this pre-navigation lock prevents rapid presses from pushing
  // two native sheets before the first transition commits.
  const detailSheetOpeningRef = useRef(false);
  useEffect(() => {
    if (rootRouteName !== 'agent-subagent-detail') detailSheetOpeningRef.current = false;
  }, [rootRouteName]);
  const openSubagentDetail = useCallback(
    (asid: string) => {
      if (
        !asid ||
        !isGlobalOwner() ||
        detailSheetOpeningRef.current ||
        rootRouteName === 'agent-subagent-detail'
      )
        return;
      detailSheetOpeningRef.current = true;
      router.navigate({ pathname: '/agent-subagent-detail', params: { sessionId, asid } });
    },
    [isGlobalOwner, rootRouteName, router, sessionId]
  );

  /**
   * The two catalog sheets carry the workspace as well as the gateway session.
   *
   * Both read the catalog themselves when they mount, and a catalog read
   * without a directory is the global one -- so a project-defined agent was
   * absent from the mode picker even once the workbench had it. The directory
   * travels as a route param for the same reason `sessionId` does: it is
   * identity, it is what the sheet has to be able to ask with, and a deep link
   * has to be able to state it.
   */
  const openModelSheet = useCallback(() => {
    router.push({
      pathname: '/agent-model',
      params: {
        sessionId,
        ...(activeAsid ? { asid: activeAsid } : {}),
        memoryScope,
        ...(activeDirectory ? { directory: activeDirectory } : {}),
        ...(catalogAgentId ? { agentId: catalogAgentId } : {}),
      },
    });
  }, [router, sessionId, activeAsid, memoryScope, activeDirectory, catalogAgentId]);

  const openModeSheet = useCallback(() => {
    router.push({
      pathname: '/agent-mode',
      params: {
        sessionId,
        ...(activeAsid ? { asid: activeAsid } : {}),
        ...(activeDirectory ? { directory: activeDirectory } : {}),
        ...(catalogAgentId ? { agentId: catalogAgentId } : {}),
      },
    });
  }, [router, sessionId, activeAsid, activeDirectory, catalogAgentId]);

  const openWorkspaceSheet = useCallback(() => {
    router.push({ pathname: '/agent-workspace', params: { sessionId } });
  }, [router, sessionId]);

  useEffect(() => {
    openSessionsSheetRef.current = openSessionsSheet;
    openModelSheetRef.current = openModelSheet;
    openModeSheetRef.current = openModeSheet;
  }, [openSessionsSheet, openModelSheet, openModeSheet]);

  const openContextSheet = useCallback(() => {
    router.push('/agent-context');
  }, [router]);

  const openTasksSheet = useCallback(() => {
    router.push('/agent-tasks');
  }, [router]);

  // A shell card that names its shell opens the tray on that row; the
  // composer's pill opens the tray at its top.
  const openBackgroundTray = useCallback(
    (shellId?: string) => {
      const params = {
        ...(activeDirectory ? { directory: activeDirectory } : {}),
        ...(shellId ? { shell: shellId } : {}),
      };
      router.push({ pathname: '/agent-shells', params });
    },
    [router, activeDirectory]
  );

  const openDiffSheet = useCallback(
    (path?: string) => {
      if (!activeAsid) return;
      router.push({
        pathname: '/agent-vcs-diff',
        params: { sessionId, asid: activeAsid, ...(path ? { path } : {}) },
      });
    },
    [router, sessionId, activeAsid]
  );

  /** One tool call, whole, read live out of this workbench's transcript. */
  const openToolDetail = useCallback(
    (part: ToolPart) => {
      useToolCallDetailStore.getState().open({
        part,
        asid: activeAsid ?? undefined,
        sessionId,
        directory: activeDirectory,
        transcript: transcriptStore,
      });
      router.push('/agent-tool-detail');
    },
    [activeAsid, activeDirectory, router, sessionId, transcriptStore]
  );

  const handleToggleReasoning = useCallback(() => {
    setShowReasoning((prev) => !prev);
  }, []);

  /**
   * Stage a rollback to one message, and show what it would do.
   *
   * Never commit here: `POST …/revert` is stage-and-apply in one call, which is
   * what `/undo` used to be -- four characters typed and a turn's work gone,
   * with no statement of what had been taken. This asks for the boundary *and
   * the files it would put back*, and the plate above the composer is where the
   * reader decides.
   *
   * The one exception is an agent that cannot stage (`stagedRevert: false`, or
   * a stage call refused as unsupported): it has only the one-step call, so the
   * reader is asked first, in a dialog that says the turn cannot come back.
   */
  const revertPath = agentRevertPath(agentFeatures);
  const handleStageRevert = useCallback(
    (messageId: string) => {
      // A rollback already in flight is not asked for twice.
      if (!activeAsid || !messageId || revertBusy) return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      // An agent that cannot stage (T3) has only the one-step rollback, and
      // that is asked about first: nothing previews it and nothing brings it back.
      if (revertPath === 'one-step') {
        setOneStepRevert({ asid: activeAsid, messageId });
        return;
      }
      stageAgentRevert(activeAsid, messageId)
        .then((staged) => {
          // The stream says the same thing a moment later; this is so the plate
          // is up before it does.
          if (staged) setStagedRevert(staged);
        })
        .catch((err) => {
          // A gateway that predates `stagedRevert` says so only by refusing
          // the stage call; that is the one-step agent, not a failure.
          if (stagingUnsupported(err)) {
            setOneStepRevert({ asid: activeAsid, messageId });
            return;
          }
          console.warn('Failed to stage revert:', err);
          showScreenNotice(t`Could not stage the rollback`, agentErrorRef.current(err));
        });
    },
    [activeAsid, revertBusy, revertPath, showScreenNotice, t]
  );

  /**
   * The confirmed one-step rollback, on the session it was asked about; if the
   * screen has moved to another one since, the question is simply dropped. The rows it removes arrive as
   * `agent.timeline.removed`, as a committed staging's do.
   */
  const handleConfirmOneStepRevert = useCallback(() => {
    const target = oneStepRevertTarget(oneStepRevert, activeAsid);
    setOneStepRevert(null);
    if (!target) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    setRevertBusy(true);
    revertAgentSession(sessionId, target.asid, target.messageId)
      .catch((err) => {
        console.warn('Failed to revert session:', err);
        showScreenNotice(t`Could not undo`, agentErrorRef.current(err));
      })
      .finally(() => setRevertBusy(false));
  }, [activeAsid, oneStepRevert, sessionId, showScreenNotice, t]);

  const handleCancelOneStepRevert = useCallback(() => setOneStepRevert(null), []);

  /** Apply what is staged. The rows it deletes arrive as `agent.timeline.removed`. */
  const handleCommitRevert = useCallback(() => {
    if (!activeAsid) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    setRevertBusy(true);
    commitAgentRevert(activeAsid)
      .then(() => {
        // `agent.revert.changed: committed` takes the plate down; clearing it
        // here as well keeps the two from disagreeing on a slow stream.
        setStagedRevert(null);
      })
      .catch((err) => {
        console.warn('Failed to apply revert:', err);
        showScreenNotice(t`Could not undo`, agentErrorRef.current(err));
      })
      .finally(() => setRevertBusy(false));
  }, [activeAsid, showScreenNotice, t]);

  /**
   * Withdraw it and keep everything.
   *
   * This is what `/redo` was misnamed for: there has never been a redo in v2,
   * only a staging that can be cleared.
   */
  const handleKeepRevert = useCallback(() => {
    if (!activeAsid) return;
    const previous = stagedRevert;
    setStagedRevert(null);
    clearAgentRevert(activeAsid).catch((err) => {
      console.warn('Failed to clear revert:', err);
      setStagedRevert(previous);
      showScreenNotice(t`Could not keep it`, agentErrorRef.current(err));
    });
  }, [activeAsid, stagedRevert, showScreenNotice, t]);

  /**
   * The app's own commands, dispatched where the routes and the session live.
   *
   * `/undo` stages a rollback to the last thing the reader said and shows what
   * it would take; `/keep` withdraws it. Neither was reachable before: the
   * client functions existed with no caller, and the one `/undo` would have
   * called applied the rollback without asking.
   */
  const handleClientCommand = useCallback(
    (name: AgentClientCommandId) => {
      // A command the session's agent cannot answer is not listed, and typed
      // in full it does nothing rather than send a request that will fail.
      if (hiddenCommands.includes(name)) return;
      switch (name) {
        case 'new':
          void handleCreateNewSessionRef.current?.();
          return;
        case 'sessions':
          openSessionsSheetRef.current?.();
          return;
        case 'models':
          openModelSheetRef.current?.();
          return;
        case 'agents':
          openModeSheetRef.current?.();
          return;
        case 'compact':
          handleCompactContext();
          return;
        case 'clear':
          handleClearContext();
          return;
        case 'undo': {
          if (!activeAsid) return;
          const lastUser = [...transcriptStore.getState().timeline]
            .reverse()
            .find((item) => item.role === 'user');
          if (!lastUser) {
            showToast({
              variant: 'info',
              title: t`Nothing to undo`,
              message: t`This session has no message to roll back to.`,
            });
            return;
          }
          handleStageRevert(lastUser.message_id);
          return;
        }
        case 'keep': {
          if (!stagedRevert) {
            showToast({
              variant: 'info',
              title: t`Nothing staged`,
              message: t`There is no rollback waiting to be applied.`,
            });
            return;
          }
          handleKeepRevert();
          return;
        }
        case 'export': {
          if (!activeAsid) return;
          void exportAgentSession(activeAsid)
            .then((transcript) => {
              if (!transcript) return;
              // Capped: a long session's transcript is megabytes, and a share
              // sheet is not a file transfer.
              const text = capText(JSON.stringify(transcript, null, 2)).text;
              return Share.share({ message: text });
            })
            .catch((err) => {
              console.warn('Failed to export session:', err);
            });
          return;
        }
      }
    },
    [
      activeAsid,
      transcriptStore,
      stagedRevert,
      hiddenCommands,
      handleStageRevert,
      handleKeepRevert,
      handleCompactContext,
      handleClearContext,
      showToast,
      t,
    ]
  );

  const sendPromptLatest = useLatestRef(handleSendPrompt);
  const clientCommandLatest = useLatestRef(handleClientCommand);
  const sendFromComposer = useCallback(
    (...args: Parameters<typeof handleSendPrompt>) => sendPromptLatest.current(...args),
    [sendPromptLatest]
  );
  const captureAttachmentSend = useCallback((): AgentAttachmentSendRequest => {
    const record = useGatewayConnectionStore.getState().record;
    const generation = useGatewayGeneration.getState().byServer[serverId];
    const ownership = captureAgentPromptOwnership(
      captureWorkbenchOwner(activeAsidRef.current, activeDirectoryRef.current),
      () => captureWorkbenchOwner(activeAsidRef.current, activeDirectoryRef.current),
      () =>
        mountedRef.current &&
        record?.serverId === serverId &&
        useGatewayConnectionStore.getState().record === record &&
        useGatewayGeneration.getState().byServer[serverId] === generation
    );
    return {
      isCurrent: ownership.isCurrent,
      send: (text, attachments, delivery) =>
        sendPromptLatest.current(text, attachments, delivery, ownership),
    };
  }, [captureWorkbenchOwner, sendPromptLatest, serverId]);
  const commandFromComposer = useCallback(
    (name: AgentClientCommandId) => clientCommandLatest.current(name),
    [clientCommandLatest]
  );

  /**
   * A queued row is an inbox item (`inboxTimelineRows`), and the row's id
   * names it: `inbox_<id>`. Cancel and edit act on that item, never on
   * whichever queued prompt happens to carry the same text. An older local
   * optimistic row has no item and only leaves the transcript.
   */
  const queuedInboxId = useCallback(
    (itemId: string) =>
      Object.values(transcriptStore.getState().rows)
        .flatMap((group) => group.items)
        .find((it) => it.id === itemId)?.inbox?.id,
    [transcriptStore]
  );

  const readInbox = useLatestReader(inbox);

  /** Recall a queued inbox item (text and already-uploaded attachments) back to the composer. */
  const recallInboxItem = useCallback(
    (item: InboxItem, timelineItemId?: string) => {
      const attachments = inboxItemRecallAttachments(item);
      const rawText = inboxItemText(item);
      const draftText = attachments.length > 0 ? stripLeadingImagePlaceholders(rawText) : rawText;
      handleCancelInboxItem(item.id);
      injectDraftRef.current?.(draftText, attachments.length > 0 ? { attachments } : undefined);
      if (timelineItemId) {
        setTimeline((prev) => prev.filter((it) => it.id !== timelineItemId));
      }
    },
    [handleCancelInboxItem, setTimeline]
  );

  const handleEditInboxItem = useCallback(
    (item: InboxItem) => {
      recallInboxItem(item, `inbox_${item.id}`);
    },
    [recallInboxItem]
  );

  /** Editing takes the prompt (and any attachments) back into the draft, so the queued copy goes. */
  const handleEditQueuedItem = useCallback(
    (itemId: string, text: string) => {
      const inboxId = queuedInboxId(itemId);
      const inboxItem = inboxId ? readInbox().find((entry) => entry.id === inboxId) : undefined;
      if (inboxItem) {
        recallInboxItem(inboxItem, itemId);
        return;
      }
      if (inboxId) handleCancelInboxItem(inboxId);
      else void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      injectDraftRef.current?.(text);
      setTimeline((prev) => prev.filter((it) => it.id !== itemId));
    },
    [setTimeline, queuedInboxId, readInbox, recallInboxItem, handleCancelInboxItem]
  );

  /**
   * Cancelling a queued message cancels it on the engine too: the row goes
   * with the item, because a cancel that leaves the message on screen has not
   * cancelled anything the reader can see.
   */
  const handleCancelQueuedItem = useCallback(
    (itemId: string) => {
      const inboxId = queuedInboxId(itemId);
      if (inboxId) handleCancelInboxItem(inboxId);
      else void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setTimeline((prev) => prev.filter((it) => it.id !== itemId));
    },
    [setTimeline, queuedInboxId, handleCancelInboxItem]
  );

  /**
   * Detach the foreground tools blocking the loop -- the TUI's `ctrl+b`.
   *
   * There is no per-call route: `POST …/background` detaches whatever is
   * blocking the session, which for a card offering the button is the shell it
   * is drawing. The card's own id is passed so a later engine that grows a
   * per-call route needs no change here.
   */
  const handleRunInBackground = useCallback(
    (_toolCallId: string) => {
      if (!activeAsid) return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      backgroundAgentSession(activeAsid)
        .then(() => refreshShells())
        .catch((err) => {
          console.warn('Failed to background tools:', err);
          showToast({
            variant: 'danger',
            title: t`Could not detach`,
            message: agentErrorRef.current(err),
          });
        });
    },
    [activeAsid, refreshShells, showToast, t]
  );

  const handleOpenToolFile = useCallback(
    (file: { uri: string; mime?: string; name?: string }) => {
      // A theme is resolved by the gateway like a PDF: the path may be relative to
      // the session, and the viewer needs its real name and size to preview it.
      if (activeAsid && (isPdfFile(file) || isThemeFilePath(file.uri))) {
        const owner = captureWorkbenchOwner(activeAsid, activeDirectory);
        void resolveAgentFileAsset(activeAsid, file.uri, new AbortController().signal, serverId)
          .then((asset) => {
            if (ownsWorkbench(owner)) setOpenToolAsset(asset);
          })
          .catch(() => {
            if (ownsWorkbench(owner)) showScreenNotice(t`Could not open file`, t`Try again`);
          });
        return;
      }
      const asset = assetFromToolFile(file, sessionId);
      if (asset) setOpenToolAsset({ ...asset, gatewayServerId: serverId });
    },
    [
      activeAsid,
      activeDirectory,
      captureWorkbenchOwner,
      ownsWorkbench,
      serverId,
      sessionId,
      showScreenNotice,
      t,
    ]
  );

  /**
   * The live status of every child session, keyed by its id.
   *
   * A subagent's card shows the child's own dot, not the tool's: the call that
   * started it returns long before the child is finished, and `agent.status.changed`
   * for the child arrives on the same list this is read from.
   */
  const childSessions = useMemo(() => {
    const sessions: Record<string, AgentSessionInfo> = {};
    // Out of the fetched tree, not out of the session list: the list is roots
    // only, so a subagent is never in it and this map would always be empty.
    for (const children of Object.values(childrenByParent)) {
      for (const child of children) sessions[child.asid] = child;
    }
    return sessions;
  }, [childrenByParent]);

  /**
   * What the tool cards read, published rather than passed.
   *
   * A permission that names a call is drawn under that call's card; handing
   * every card the pending list meant one arriving re-rendered all of them.
   */
  useEffect(() => {
    if (!isGlobalOwner()) return;
    useAgentPermissionStore.getState().publish(permissions);
  }, [globalOwnerEpoch, isGlobalOwner, permissions]);

  useEffect(() => {
    if (!isGlobalOwner()) return;
    useAgentPermissionStore.getState().setDecider(handlePermissionDecision);
  }, [globalOwnerEpoch, handlePermissionDecision, isGlobalOwner]);

  const canRunInBackground = agentFeatures.backgroundShells;
  // A turn the reader stopped: a call it left running never reports an end.
  const turnStopped = sessionInfo?.status === 'interrupted';
  const toolActions = useMemo<AgentToolActions>(
    () => ({
      sessionId,
      audioSessionId: activeAsid ?? undefined,
      onOpenChildSession: openSubagentDetail,
      onOpenHandoffSession: selectAsid,
      ...(canRunInBackground ? { onRunInBackground: handleRunInBackground } : {}),
      onPreviewImage: previewImage,
      onOpenFile: handleOpenToolFile,
      ...(canRunInBackground ? { onOpenBackgroundTray: openBackgroundTray } : {}),
      onOpenFullDiff: openDiffSheet,
      onOpenToolDetail: openToolDetail,
      childSessions,
      turnStopped,
    }),
    [
      sessionId,
      turnStopped,
      activeAsid,
      canRunInBackground,
      handleRunInBackground,
      handleOpenToolFile,
      openBackgroundTray,
      openDiffSheet,
      openToolDetail,
      childSessions,
      openSubagentDetail,
      selectAsid,
      previewImage,
    ]
  );

  // A matching tool can be folded or virtualized off screen. Keep every
  // unresolved permission reachable at the composer until it is answered.
  const footerPermissions = permissions;
  const handleSendQueuedItem = useCallback(
    (itemId: string) => {
      const inboxId = queuedInboxId(itemId);
      if (inboxId) handleSetInboxDelivery(inboxId, 'steer');
    },
    [queuedInboxId, handleSetInboxDelivery]
  );
  const rowProps = useMemo(
    () => ({
      showReasoning,
      markdownStyle,
      onPreviewImage: previewImage,
      onEditQueued: handleEditQueuedItem,
      onCancelQueued: handleCancelQueuedItem,
      onSendQueued: agentFeatures.extra.promptSteering === true ? handleSendQueuedItem : undefined,
      // Roll-back is offered on any agent that can revert; one that cannot
      // stage gets the one-step path behind a confirmation.
      onUndoToHere: agentFeatures.revert ? handleStageRevert : undefined,
      actions: toolActions,
    }),
    [
      showReasoning,
      markdownStyle,
      handleEditQueuedItem,
      handleCancelQueuedItem,
      handleSendQueuedItem,
      agentFeatures.extra.promptSteering,
      handleStageRevert,
      agentFeatures.revert,
      toolActions,
      previewImage,
    ]
  );

  const isRunning = isBusyStatus(sessionInfo?.status);

  // Surface the active session's run state and title where the header can read
  // it without the workbench owning the header's render. A store write, not a
  // prop callback: both sides read the same value.
  useEffect(() => {
    if (!isGlobalOwner()) return;
    useAgentSessionState.getState().setSessionStatus({
      running: isRunning,
      title: sessionInfo?.title,
      agentId: sessionInfo?.agent_id,
    });
  }, [globalOwnerEpoch, isGlobalOwner, isRunning, sessionInfo?.title, sessionInfo?.agent_id]);

  const activeProject = useMemo(() => {
    if (!activeDirectory) return undefined;
    return knownProjects.find(
      (p) => p.canonical === activeDirectory || activeDirectory.startsWith(p.canonical)
    );
  }, [activeDirectory, knownProjects]);

  /**
   * The directory the open session is in, as its project's own inventory has it.
   *
   * Asked of the engine rather than worked out here, because every local way
   * of working it out is wrong, and the device showed both. `activeProject` is
   * matched on a path *prefix*: a session in `/tmp/muqun-c10/repo` matches a
   * known project whose canonical is `/tmp`, which makes the repository itself
   * look like a worktree called "repo" -- a branch line on a session that is
   * in no worktree at all. And matching by `project_id` instead only answers
   * when `/api/agent-projects` happens to list that project, which for a
   * repository opened by path it does not.
   *
   * `GET /api/agent-worktrees` resolves whatever directory it is given to the
   * project that owns it and lists that project's checkouts, the root among
   * them as the entry with no `strategy`. So one read answers both halves --
   * which directory is the project, and whether this one is a worktree of it
   * -- and `sessionWorktreeName` is handed the list rather than a guess.
   * `readJson` dedupes it, and it is re-read only when the directory changes
   * or the inventory says it moved.
   */
  const [worktreeEntries, setWorktreeEntries] = useState<readonly WorktreeDirectory[]>([]);
  // An agent without worktrees has no inventory to read and no badge to show.
  const worktreesSupported = agentFeatures.worktrees;
  useEffect(() => {
    if (!activeDirectory || !badgeLoads || !worktreesSupported) {
      setWorktreeEntries([]);
      return;
    }
    let active = true;
    void listAgentWorktrees(activeDirectory)
      .then((listing) => {
        if (!active) return;
        setWorktreeEntries(listing.entries);
        // The one refusal that speaks. Everything else about this read stays
        // quiet, below.
        noteWorkspaceMissing(listing.missing, activeAsidRef.current);
      })
      .catch(() => {
        // Quiet: with no inventory the header says nothing, which is the same
        // thing it says for a session sitting in its own project.
        if (active) setWorktreeEntries([]);
      });
    return () => {
      active = false;
    };
  }, [activeDirectory, worktreeRevision, badgeLoads, worktreesSupported, noteWorkspaceMissing]);

  const activeWorktree = useMemo(() => {
    const root = worktreeEntries.find((entry) => !entry.strategy)?.directory;
    return sessionWorktreeName(activeDirectory, root, worktreeEntries);
  }, [activeDirectory, worktreeEntries]);

  useEffect(() => {
    if (!isGlobalOwner()) return;
    useAgentSessionState.getState().setWorkspace(activeDirectory, activeProject, activeWorktree);
  }, [activeDirectory, activeProject, activeWorktree, globalOwnerEpoch, isGlobalOwner]);

  useLayoutEffect(() => {
    transcriptStore.getState().configure({ windowStart, status: sessionInfo?.status });
  }, [transcriptStore, windowStart, sessionInfo?.status]);

  useEffect(() => {
    const updateMark = () => {
      const timeline = transcriptStore.getState().timeline;
      follow.setMark({ rows: timeline.length, seq: timeline.at(-1)?.seq ?? 0 });
    };
    updateMark();
    return transcriptStore.subscribe(updateMark);
  }, [transcriptStore, follow]);

  /**
   * Earlier history is pulled for, not asked for with a button.
   *
   * The button said how many messages were above it, which is a number nobody
   * acts on, and it took a row of the transcript to say it. The gesture is the
   * one every other list in this app uses, and the viewport is held by the
   * list's own `maintainVisibleContentPosition` -- which is what the
   * `scrollToIndex` on a 60ms timer was approximating, one frame late and with
   * a guess at how long the prepend would take.
   */
  const handleLoadEarlier = useCallback(() => {
    if (windowStart > 0) {
      setLoadingEarlier(true);
      setWindowStart((prev) => {
        const state = transcriptStore.getState();
        return earlierWindowStart(state.timeline, prev, HISTORY_PAGE_SIZE, state.grouping);
      });
      return;
    }
    if (!activeAsid || earlierExhausted || !supportsRemoteEarlier || historyPagingRef.current)
      return;
    historyPagingRef.current = true;
    setLoadingEarlier(true);
    const owner = activeAsid;
    const ownerGeneration = ownerGenerationRef.current;
    const revision = selectionRevision.current;
    const pageSource = readPreparationSource(true);
    const ownsPage = () =>
      activeAsidRef.current === owner &&
      ownerGenerationRef.current === ownerGeneration &&
      selectionRevision.current === revision &&
      readPreparationSource(true) === pageSource;
    const grouped = transcriptStore.getState().grouping;
    void loadEarlierAgentTimeline(sessionId, owner, historyCursorRef.current, { grouped })
      .then(async (page) => {
        // The adapter lost the cursor this paging read from (a restart, an
        // eviction): the snapshot is read again, which gives it one, and the
        // same pull goes on from there. It is not the end of the history.
        if (!page.cursorLost || !ownsPage()) return page;
        await loadSnapshot('refresh');
        if (!ownsPage()) return page;
        return loadEarlierAgentTimeline(sessionId, owner, historyCursorRef.current, {
          grouped: transcriptStore.getState().grouping,
        });
      })
      .then((page) => {
        if (!ownsPage() || page.cursorLost) return;
        if (page.history_cursor !== undefined) historyCursorRef.current = page.history_cursor;
        // Only the source knows whether older history remains. Filtering can
        // produce an empty page; keep the next pull available without spinning.
        setEarlierExhausted(page.exhausted);
        if (page.items.length > 0) setTimeline((prev) => upsertTimelineItems(prev, page.items));
      })
      .catch((err) => {
        console.warn('Failed to load earlier messages:', err);
      })
      .finally(() => {
        if (ownsPage()) {
          historyPagingRef.current = false;
          setLoadingEarlier(false);
        }
      });
  }, [
    activeAsid,
    earlierExhausted,
    loadSnapshot,
    sessionId,
    setTimeline,
    supportsRemoteEarlier,
    readPreparationSource,
    transcriptStore,
    windowStart,
  ]);

  // The window grew (or there was nothing left to grow into), so the pull is
  // answered and the indicator can retract.
  useEffect(() => {
    setLoadingEarlier(false);
  }, [windowStart]);

  // A search hit opened this session: bring its row into view.
  useSessionRevealRequest({
    serverId,
    asid: activeAsid,
    ready: !loading && sessionInfo?.asid === activeAsid,
    store: transcriptStore,
    listRef,
    loadingEarlier,
    canLoadEarlier: windowStart > 0 || (supportsRemoteEarlier && !earlierExhausted),
    loadEarlier: handleLoadEarlier,
    showFrom: (index) => setWindowStart((current) => Math.min(current, index)),
  });

  /**
   * What the engine last said about itself, when that is worth a row.
   *
   * `failed`, `interrupted` and `retry` are three of the six statuses the
   * contract defines, and none of them had anywhere to appear: a turn that
   * ended in an error simply stopped, and the only clue was the composer's
   * Stop button going away. The sniffer this replaces read the *model's own
   * prose* for the words "overload", "rate limit" and two Chinese phrases, and
   * offered a switch to a model id (`opencode/union-alpha`) that appears
   * nowhere else in this app or in any catalog it fetches.
   */
  const historyRefreshInFlight = useRef(false);
  const refreshHistory = useCallback(async () => {
    if (historyRefreshInFlight.current) return;
    historyRefreshInFlight.current = true;
    setRefreshingHistory(true);
    await settleAfter(
      () => loadSnapshot('refresh'),
      () => {
        historyRefreshInFlight.current = false;
        setRefreshingHistory(false);
      }
    );
  }, [loadSnapshot]);
  const openRuntimeTerminal = useCallback(async () => {
    const terminal = readRuntime()?.terminal;
    if (!terminal || readRuntime()?.interaction !== 'terminal') return;
    const owner = captureWorkbenchOwner(activeAsid, activeDirectoryRef.current);
    if (!ownsWorkbench(owner)) return;
    await recoverWith(
      async () => {
        const agents = await loadAgents(terminal.session_id);
        if (!ownsWorkbench(owner)) return;
        const current = readRuntime();
        if (
          current?.interaction !== 'terminal' ||
          current.terminal?.session_id !== terminal.session_id ||
          current.terminal.pane_id !== terminal.pane_id ||
          current.terminal.instance_id !== terminal.instance_id ||
          !matchesRuntimeTerminal(terminal, agents)
        ) {
          showToast({
            variant: 'info',
            title: t`Terminal unavailable`,
            message: t`The linked agent is no longer in that terminal.`,
          });
          return;
        }
        router.push({
          pathname: '/servers/[serverId]',
          params: { serverId, sessionId: terminal.session_id, paneId: terminal.pane_id },
        });
      },
      (error) => {
        if (!ownsWorkbench(owner)) return;
        showToast({
          variant: 'danger',
          title: t`Could not open terminal`,
          message: agentErrorRef.current(error),
        });
      }
    );
  }, [
    activeAsid,
    captureWorkbenchOwner,
    ownsWorkbench,
    readRuntime,
    router,
    serverId,
    showToast,
    t,
  ]);

  const statusPlate = useTranscriptPlate();
  const [retryNoticeDismissed, setRetryNoticeDismissed] = useState(false);
  useEffect(() => {
    // Dismissal belongs to this retry episode, never to the engine's state.
    // A recovered session that later retries must be able to explain why again.
    setRetryNoticeDismissed(false);
  }, [activeAsid, sessionInfo?.status, sessionInfo?.error?.message]);
  const statusNotice = useMemo(() => {
    if (externalRuntime) return null;
    const status = sessionInfo?.status;
    if (status === 'failed') {
      const detail = sessionInfo?.error?.message ?? '';
      return {
        tone: theme.colors.danger,
        label: t`The turn failed`,
        detail,
        /**
         * A failure the picker can answer says so.
         *
         * "Model jev-latest is not supported" is the host having no configured
         * default, so OpenCode ran the first entry of its own list and then
         * refused it. The reader did not choose that model and cannot tell
         * from the sentence that choosing one is the whole fix -- so the plate
         * offers the picker rather than leaving them to find it.
         */
        action: engineFailureAction(detail),
      };
    }
    if (status === 'interrupted') {
      return { tone: theme.colors.warning, label: t`Stopped`, detail: '' };
    }
    if (status === 'retry') {
      if (retryNoticeDismissed) return null;
      return {
        tone: theme.colors.warning,
        label: t`Retrying…`,
        detail: sessionInfo?.error?.message ?? '',
        dismissible: true,
      };
    }
    if (status === 'unknown') {
      /**
       * The engine has not said what this session is doing.
       *
       * `unknown` is one of the six statuses and it is not idle: an idle
       * session is one the engine has told us is idle. Rendering it as idle
       * meant the composer looked ready over a session that might have been
       * mid-turn. Nothing is disabled -- the reader may well want to send --
       * but the screen says it does not know, and offers the one thing that
       * would settle it.
       */
      return {
        tone: theme.colors.textMuted,
        label: t`Status unknown`,
        detail: t`Tap to refresh this session.`,
        refresh: true,
      };
    }
    return null;
  }, [
    externalRuntime,
    sessionInfo?.status,
    sessionInfo?.error?.message,
    retryNoticeDismissed,
    theme.colors,
    t,
  ]);

  // A form field in the footer took focus: once the keyboard has risen, bring
  // the card up above the composer. The inset at the end of the list is what
  // makes that scroll possible.
  const scrollFooterAboveKeyboard = useCallback(() => {
    setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), DURATION.medium);
  }, []);

  /*
    Both of these were written inline, which made them a new object and a new
    element on every render of this component -- so every stream tick, status
    change and opened sheet re-rendered `LegendList` itself with props it could
    not tell apart from real ones. They change when the insets or the theme
    change, which is to say almost never.
  */
  const timelineContentStyle = useMemo(
    () => [
      styles.timelineContent,
      {
        paddingTop: topInset + 10,
        ...sideInsetPadding(sideInsets, width < PAD_LAYOUT_MIN_WIDTH ? 8 : 14),
        // The composer is an absolute dock and grows with session chips,
        // controls, approvals and the input row. A fixed 185pt reserve left
        // the last tool/image row underneath it on a tall dock.
        paddingBottom: Math.max(bottomInset + 185, dockHeight + 16) + 16,
      },
    ],
    [topInset, bottomInset, dockHeight, width, sideInsets]
  );

  // Keep floating actions above the measured dock rather than above a guessed
  // height. The minimum preserves the old position before the first layout.
  const latestBottom = Math.max(bottomInset + 196, dockHeight + 10);

  const timelineRefresh = useMemo(
    () => (
      <RefreshControl
        refreshing={loadingEarlier}
        enabled={windowStart > 0 || (supportsRemoteEarlier && !!activeAsid && !earlierExhausted)}
        onRefresh={handleLoadEarlier}
        progressViewOffset={topInset}
        // The same three colours the terminal transcript's own pull uses,
        // so the two surfaces answer a pull the same way.
        colors={[theme.colors.primary]}
        tintColor={theme.colors.textMuted}
        progressBackgroundColor={theme.colors.surfaceRaised}
      />
    ),
    [
      earlierExhausted,
      supportsRemoteEarlier,
      activeAsid,
      loadingEarlier,
      windowStart,
      handleLoadEarlier,
      topInset,
      theme.colors.primary,
      theme.colors.textMuted,
      theme.colors.surfaceRaised,
    ]
  );

  const replyableForms = useMemo(
    () => forms.filter((form) => canReplyAgentForm(form, runtime)),
    [forms, runtime]
  );
  const listFooter = useMemo(() => {
    const hasFormsOrPerms = footerPermissions.length > 0 || replyableForms.length > 0;
    if (!hasFormsOrPerms && !statusNotice && !externalRuntime && !sessionActivation.error)
      return null;
    return (
      <View style={styles.footerContainer}>
        <AgentSessionActivationNotice
          error={sessionActivation.error}
          retrying={sessionActivation.retrying}
          onRetry={sessionActivation.retry}
        />
        {externalRuntime ? (
          <AgentRuntimeNotice
            runtime={externalRuntime}
            offline={isOffline}
            refreshing={refreshingHistory}
            onOpenTerminal={
              externalRuntime.interaction === 'terminal' ? openRuntimeTerminal : undefined
            }
            onRefresh={supportsHistoryRefresh ? refreshHistory : undefined}
          />
        ) : null}
        {statusNotice ? (
          <PressableScale
            testID="agent-status-notice"
            accessible={!statusNotice.dismissible}
            accessibilityRole={statusNotice.refresh ? 'button' : 'text'}
            accessibilityLabel={statusNotice.label}
            disabled={!statusNotice.refresh}
            onPress={() => {
              void refreshHistory();
            }}
            style={[
              styles.statusNotice,
              // The transcript's own plate, like every other line in it. This
              // was a tenth-strength wash of the status colour, which over an
              // artwork pack is a wash of nothing: "The turn failed" was dark
              // text on a painting, in a bar that matched no other element on
              // the screen. The status is still said in colour -- by the dot
              // and by the hairline -- and the words stand on a plate that is
              // proven against the pack's text.
              statusPlate,
              { borderColor: withAlpha(statusNotice.tone, 0.45) },
              // A bare label hugs, like the model and thought pills above it; a
              // notice carrying OpenCode's sentence, or a button, is a block.
              statusNotice.detail || statusNotice.action ? null : styles.statusNoticeHug,
            ]}>
            <StatusDot color={statusNotice.tone} filled size={7} />
            <View style={styles.statusNoticeText}>
              <Text variant="caption" weight="semibold" color={theme.colors.text}>
                {statusNotice.label}
              </Text>
              {/* OpenCode's own message, said as it was said. */}
              {statusNotice.detail ? (
                <Text variant="caption" selectable color={theme.colors.textMuted}>
                  {statusNotice.detail}
                </Text>
              ) : null}
              {statusNotice.action === 'choose-model' ? (
                <Animated.View entering={riseIn()} style={styles.statusNoticeAction}>
                  <PressableScale
                    testID="agent-status-notice-choose-model"
                    accessibilityRole="button"
                    accessibilityLabel={t`Choose a model`}
                    onPress={openModelSheet}
                    style={[
                      styles.statusNoticeButton,
                      {
                        backgroundColor: withAlpha(theme.colors.danger, 0.14),
                        borderColor: withAlpha(theme.colors.danger, 0.4),
                        borderRadius: profile.chrome.control,
                      },
                    ]}>
                    <Text variant="caption" weight="semibold" color={theme.colors.danger}>
                      <Trans>Choose a model</Trans>
                    </Text>
                  </PressableScale>
                </Animated.View>
              ) : null}
            </View>
            {statusNotice.dismissible ? (
              <PressableScale
                testID="agent-status-notice-dismiss"
                accessibilityRole="button"
                accessibilityLabel={t`Dismiss`}
                onPress={() => setRetryNoticeDismissed(true)}
                style={[styles.statusNoticeDismiss, { borderRadius: profile.chrome.control }]}>
                <CloseIcon size={16} color={theme.colors.textMuted} />
              </PressableScale>
            ) : null}
          </PressableScale>
        ) : null}
        {footerPermissions.map((p) => (
          <AgentPermissionCard
            key={p.id}
            request={p}
            onDecision={(dec) => handlePermissionDecision(p.id, dec)}
          />
        ))}
        {replyableForms.map((f) => (
          <AgentFormCard
            key={f.id}
            request={f}
            onSubmit={(answers) => handleFormSubmit(f.id, answers)}
            onDraftChange={(field, value) => handleQuestionDraftChange(f, field, value)}
            onFieldFocus={scrollFooterAboveKeyboard}
          />
        ))}
      </View>
    );
  }, [
    footerPermissions,
    replyableForms,
    sessionActivation.error,
    sessionActivation.retry,
    sessionActivation.retrying,
    handleQuestionDraftChange,
    statusNotice,
    externalRuntime,
    isOffline,
    refreshingHistory,
    supportsHistoryRefresh,
    refreshHistory,
    openRuntimeTerminal,
    openModelSheet,
    handlePermissionDecision,
    handleFormSubmit,
    scrollFooterAboveKeyboard,
    statusPlate,
    profile.chrome.control,
    t,
    theme.colors,
  ]);

  /**
   * Everything the strip knows about, and the chips it draws.
   *
   * `sessions` is roots; `childrenByParent` is the open root's tree. Both are
   * indexed together so "which root is this child under" and "what is above
   * the session I am reading" are one lookup rather than two lists to search.
   */
  /**
   * The roots this workspace owns.
   *
   * The listing is already scoped by `directory` on the way out; this is the
   * second filter, for a gateway that ignored the parameter. With no workspace
   * chosen yet there is nothing to filter against, so the list stands as it is
   * rather than coming back empty.
   */
  const { tasks: ledgerTasks } = useServerTasks(serverId);
  const workspaceRoots = useMemo(() => {
    // The agent first: the listing is asked for one agent, but the default
    // agent is never named on the wire, and live updates arrive for every agent.
    const agentSessions = sessionsOfAgent(sessions, listAgentId).filter(
      (session) => !isAssignedBot(ledgerTasks, session.asid, session.agent_id)
    );
    if (!activeDirectory && !activeProject)
      return includeOpenedRoot(agentSessions, sessionInfo, activeAsid);
    const scoped = sessionsInWorkspace(agentSessions, {
      ...(activeDirectory ? { directory: activeDirectory } : {}),
      ...(activeProject?.id ? { projectId: activeProject.id } : {}),
      ...(activeProject?.canonical ? { canonical: activeProject.canonical } : {}),
    });
    return includeOpenedRoot(scoped, sessionInfo, activeAsid);
  }, [sessions, listAgentId, activeDirectory, activeProject, sessionInfo, activeAsid, ledgerTasks]);

  const sessionIndex = useMemo(
    () =>
      indexSessions(
        sessionInfo ? [...workspaceRoots, sessionInfo] : workspaceRoots,
        childrenByParent
      ),
    [workspaceRoots, childrenByParent, sessionInfo]
  );
  const activeRootAsid = useMemo(
    () => rootOf(activeAsid, sessionIndex)?.asid,
    [activeAsid, sessionIndex]
  );
  const sessionStrip = useMemo(
    () => buildSessionStrip(workspaceRoots, childrenByParent, activeAsid),
    [workspaceRoots, childrenByParent, activeAsid]
  );
  const rootStrip = useMemo(() => {
    const strip = buildRootSessionStrip(workspaceRoots, childrenByParent, activeAsid);
    return {
      ...strip,
      nodes: strip.nodes.map((node) => ({
        ...node,
        hasChildren: node.hasChildren || hasTaskChildren(ledgerTasks, node.session),
      })),
    };
  }, [workspaceRoots, childrenByParent, activeAsid, ledgerTasks]);
  const activeParent = useMemo(
    () => parentOf(activeAsid, sessionIndex),
    [activeAsid, sessionIndex]
  );

  /**
   * The open session's subtasks, at every depth, and what they are waiting on.
   *
   * Read out of the same index as the strip, so a child's status is whatever
   * `childrenByParent` last heard: its own stream below, the parent's stream,
   * or the inventory refresh.
   */
  const [subtaskBlocks, setSubtaskBlocks] = useState<SubtaskBlocks>({});
  const openDescendants = useMemo(
    () => descendantsOf(sessionIndex.values(), activeAsid),
    [sessionIndex, activeAsid]
  );
  const openSummary = useMemo(
    () => subtaskSummary(openDescendants, subtaskBlocks),
    [openDescendants, subtaskBlocks]
  );
  const rootSubtaskActivity = useMemo(() => {
    const root = rootStrip.selectedRootAsid;
    if (!root) return undefined;
    const summary =
      root === activeAsid
        ? openSummary
        : subtaskSummary(descendantsOf(sessionIndex.values(), root), subtaskBlocks);
    return summary ? { running: summary.running, blocked: summary.blocked } : undefined;
  }, [rootStrip.selectedRootAsid, activeAsid, openSummary, sessionIndex, subtaskBlocks]);
  /** Which sessions to follow; a string, so a status change does not resubscribe. */
  const descendantKey = useMemo(
    () => openDescendants.map((node) => node.session.asid).join(' '),
    [openDescendants]
  );
  const anySubtaskRunning = (openSummary?.running ?? 0) > 0;

  const subtaskRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The socket gave up on this server; the descendants fall back to the walk. */
  const [subtaskSocketDown, setSubtaskSocketDown] = useState(false);

  /** A descendant's own event: its status, its info and what it waits on -- never its timeline. */
  const applyDescendantEvent = useEffectEvent((event: AgentDomainEvent) => {
    switch (event.type) {
      case 'agent.status.changed':
        setChildrenByParent((prev) => applyChildStatus(prev, event.asid, event.status));
        break;
      case 'agent.session.updated':
        setChildrenByParent((prev) =>
          event.info.deleted ? dropSession(prev, event.info.asid) : applyChildInfo(prev, event.info)
        );
        break;
      default:
        break;
    }
    setSubtaskBlocks((prev) => applySubtaskBlockEvent(prev, event));
  });
  /** One inventory walk for however many descendant streams (re)connected at once. */
  const refreshSubtasksSoon = useEffectEvent(() => {
    if (subtaskRefreshTimerRef.current) return;
    subtaskRefreshTimerRef.current = setTimeout(() => {
      subtaskRefreshTimerRef.current = null;
      void refreshChildren(activeRootAsid).catch(() => {});
    }, 500);
  });
  /**
   * One descendant's children, read again after its socket (re)subscribed:
   * what it may have spawned while its channel was down. The whole tree was
   * walked for this before, once per descendant, which on a tree of fifty
   * was fifty walks on every reconnect.
   */
  const refreshNodeChildren = useEffectEvent(async (asid: string) => {
    const generation = childrenRequestRef.current;
    const agentId = listAgentIdRef.current;
    const observed = childrenByParentRef.current[asid] ?? [];
    const inventory = await listAgentSessionChildrenObserved(
      asid,
      agentId ? { agentId } : undefined
    );
    if (generation !== childrenRequestRef.current) return;
    setChildrenByParent((previous) =>
      mergeSessionChildren(previous, asid, inventory.children, inventory.authoritative, observed)
    );
    void removeChildSessionRecents(useHomeRecentsStore.getState, serverId, inventory.children);
  });
  /**
   * Follow every descendant while its ancestor is open.
   *
   * The event socket is strictly per session (`subscribe` names one asid) and
   * so is the SSE stream, so the parent's channel never carries a child's
   * status. On the socket each descendant gets a `watch()` of its own, released
   * when it leaves the tree or the workbench moves on. Without the socket a
   * second SSE stream per child would be a connection each, so the tree is
   * walked again every 15 s instead -- and only while a subtask is running.
   */
  useEffect(() => {
    const watched = descendantKey ? descendantKey.split(' ') : [];
    setSubtaskBlocks((prev) => {
      const kept = Object.keys(prev).filter((asid) => watched.includes(asid));
      if (kept.length === Object.keys(prev).length) return prev;
      return Object.fromEntries(kept.map((asid) => [asid, prev[asid] ?? []]));
    });
    if (!wsEvents || watched.length === 0) return;
    const socket = gatewaySocketFor(serverId);
    const releases = watched.map((asid) =>
      socket.watch(asid, {
        onSubscribed: () => void refreshNodeChildren(asid),
        onResync: () => refreshSubtasksSoon(),
        onEvent: (event) => {
          if (event.asid === asid) applyDescendantEvent(event);
        },
        onUnavailable: () => setSubtaskSocketDown(true),
      })
    );
    return () => {
      for (const release of releases) release();
    };
  }, [descendantKey, serverId, wsEvents]);
  useEffect(() => {
    if ((wsEvents && !subtaskSocketDown) || !anySubtaskRunning) return;
    const timer = setInterval(() => refreshSubtasksSoon(), 15_000);
    return () => clearInterval(timer);
  }, [wsEvents, subtaskSocketDown, anySubtaskRunning]);
  useEffect(
    () => () => {
      if (subtaskRefreshTimerRef.current) clearTimeout(subtaskRefreshTimerRef.current);
    },
    []
  );

  /**
   * The strip's order, the selection and the strip's own switch handler, put
   * where the header pill can read them.
   *
   * The pill swipes between sessions, and to do that it has to know what is
   * either side of the current one *before* the finger lands: whether the
   * gesture is live at all, and which edges get a mark. That is the strip's
   * order and nothing else, so it is published rather than recomputed -- a
   * second answer to "what is next" is a second answer that can be wrong.
   *
   * `selectAsid` travels with it for the same reason the sheet bridge
   * carries it: a committed swipe must be the same act as tapping a chip, not
   * a parallel route into the same state.
   */
  const sessionOrder = useMemo(() => sessionStrip.map((node) => node.session), [sessionStrip]);
  useEffect(() => {
    if (!isGlobalOwner()) return;
    useAgentSessionState.getState().setSessionRouting({
      sessionOrder,
      activeAsid,
      switching: loading,
      switchSession: selectAsid,
    });
  }, [globalOwnerEpoch, isGlobalOwner, sessionOrder, activeAsid, loading, selectAsid]);

  /**
   * Every session in hand, for the surfaces that want one list.
   *
   * The list route is asked for roots only now, so the sessions sheet -- which
   * groups by `parent_id` itself -- would otherwise never see a subagent
   * again. Memoised because the bridge commits on reference change.
   */
  const allSessions = useMemo(() => [...sessionIndex.values()], [sessionIndex]);

  /**
   * The open root's tree: once when the root changes, and again when a turn
   * ends -- which is when a subagent has finished and a new one may exist.
   *
   * One effect, not two. There were two, both calling this on the same commit,
   * so entering a session asked for the children twice; the second differed
   * only in returning early while a turn was running, which is the guard this
   * one carries.
   */
  const childrenRootRef = useRef<string | undefined>(undefined);
  const childrenTranscriptRef = useRef('[]');
  useEffect(() => {
    const rootChanged = childrenRootRef.current !== activeRootAsid;
    const childrenChanged = childrenTranscriptRef.current !== transcriptChildren;
    if (!rootChanged && !childrenChanged && isRunning) return;
    childrenRootRef.current = activeRootAsid;
    childrenTranscriptRef.current = transcriptChildren;
    // react-doctor-disable-next-line react-doctor/no-pass-live-state-to-parent -- refreshChildren loads the workbench-owned child index; it is not a parent state callback.
    void refreshChildren(activeRootAsid).catch(() => {});
    // Not on `activeDirectory`: a workspace change re-keys the roots and
    // arrives here as a new root; on its own it re-walked the same tree.
  }, [refreshChildren, activeRootAsid, isRunning, transcriptChildren]);

  const currentSession = useMemo(() => {
    return sessions.find((s) => s.asid === activeAsid) ?? sessionInfo;
  }, [sessions, activeAsid, sessionInfo]);

  const activeTokens = currentSession?.tokens ?? sessionInfo?.tokens;

  /**
   * The catalogue's own entry for the model this session runs on.
   *
   * A `ModelRef` is three strings; everything else about a model -- its name as
   * its publisher spells it, how much it can hold -- is in the catalogue.
   */
  // The mode the pill names and the mode sheet marks: one this agent offers.
  const activeAgent = shownModeId({
    selected: selectedAgent,
    sessionMode: activeAsid ? (currentSession?.mode ?? sessionInfo?.mode) : undefined,
    catalogDefault: catalogDefaults.mode,
    modes: availableAgents,
    catalogRead,
  });
  const activeAgentModel = catalogModelRef(
    availableAgents.find((entry) => entry.id === activeAgent)?.model,
    catalogModels
  );
  const activeModelRef = nextTurnModel
    ? nextTurnModel
    : stagesNextTurnModel && activeAsid
      ? confirmedAgentModel(activeAsid, sessionInfo, currentSession)
      : manualModelOverride
        ? selectedModel
        : (activeAgentModel ??
          selectedModel ??
          currentSession?.model ??
          sessionInfo?.model ??
          undefined);
  const activeModelInfo = useMemo(
    () => catalogModelInfo(catalogModels, activeModelRef, catalogDefaults.model),
    [catalogModels, activeModelRef, catalogDefaults.model]
  );

  const activeModelName = formatModelName(activeModelRef, '', activeModelInfo?.name);

  /**
   * The window the context gauge measures against.
   *
   * The session's own `limit` when the gateway stated one, and the catalogue's
   * entry for the model otherwise -- the window is a property of the model, and
   * "window not reported" was this app declining to read a number it already
   * had in hand.
   */
  const contextLimit =
    contextUsage?.limit?.context ?? sessionInfo?.limit?.context ?? activeModelInfo?.limit?.context;

  /**
   * How many things the Background tasks sheet can actually show.
   *
   * The route currently lists `/api/agent-shells`. A non-shell tool marked
   * `background` lives in the transcript, not that endpoint, so including it
   * here made the pill say "1" while opening an empty shell list. Keep this
   * count bound to the sheet's source until the UI has a route for other
   * background work too.
   */
  const backgroundCount = runningShellCount(shells);
  const revertedMessages = useStore(transcriptStore, (state) =>
    stagedRevert ? revertedMessageCount(state.timeline, stagedRevert.message_id) : 0
  );
  const revertPreview = useMemo(
    () =>
      stagedRevert
        ? {
            messages: revertedMessages,
            files: stagedRevert.files ?? EMPTY_REVERT_FILES,
          }
        : null,
    [stagedRevert, revertedMessages]
  );
  const activeTodos = useStore(transcriptStore, (state) => state.todos);

  /**
   * What the sheet routes read, published rather than passed.
   *
   * A store write, not a prop: the sheets are mounted by the navigator above
   * this screen, so there is nowhere to pass a prop to. `publish` commits
   * nothing when every field is unchanged, so a stream tick that only grows
   * the timeline never re-renders an open sheet -- and the workbench does not
   * subscribe to the bridge at all, so nothing a sheet writes back re-renders
   * the workbench either. Each sheet route selects only the fields it reads.
   */
  useEffect(() => {
    if (!isGlobalOwner()) return;
    const snapshot: Partial<AgentSheetSnapshot> = {
      sessionId,
      serverId,
      agentId: activeAgentId,
      catalogAgentId,
      activeAsid,
      sessions: allSessions,
      listAgentId,
      childrenByParent,
      knownProjects,
      activeDirectory,
      activeProject,
      sessionInfo: sessionInfo ?? undefined,
      tokens: activeTokens,
      cost: sessionInfo?.cost,
      selectedModel: activeModelRef,
      selectedModelName: activeModelName,
      contextLimit,
      selectedAgent: activeAgent,
      showReasoning,
      yoloMode,
      autoApprove,
      todos: activeTodos ?? EMPTY_TODOS,
      inbox,
      compaction:
        compaction && compaction.status !== 'completed'
          ? { status: compaction.status, reason: compaction.reason }
          : null,
      contextUsage,
      commands,
      savedPermissionsRevision,
      // Absent on an older gateway, which drove only OpenCode: listed.
      savedPermissionsListed: agentFeatures.extra.savedPermissions !== false,
      worktreeRevision,
      models: catalogModels,
    };
    useAgentSheetBridge.getState().publish(snapshot);
  }, [
    sessionId,
    serverId,
    activeAgentId,
    listAgentId,
    catalogAgentId,
    activeAsid,
    allSessions,
    childrenByParent,
    knownProjects,
    activeDirectory,
    activeProject,
    sessionInfo,
    activeTokens,
    activeModelRef,
    activeModelName,
    contextLimit,
    activeAgent,
    showReasoning,
    yoloMode,
    autoApprove,
    activeTodos,
    inbox,
    compaction,
    contextUsage,
    commands,
    savedPermissionsRevision,
    agentFeatures,
    worktreeRevision,
    catalogModels,
    globalOwnerEpoch,
    isGlobalOwner,
  ]);

  const sheetActions = useMemo<AgentSheetActions>(
    () => ({
      selectSession: selectAsid,
      createSession: () => {
        void handleCreateNewSession();
      },
      renameSession: handleRenameSession,
      deleteSession: handleDeleteSession,
      forkSession: handleForkSession,
      selectModel: handleSelectModel,
      selectAgentMode: handleSelectAgentMode,
      selectWorkspace: (directory, project) => {
        void handleSelectWorkspace(directory, project);
      },
      moveSession: (directory) => {
        void handleMoveSession(directory);
      },
      toggleReasoning: handleToggleReasoning,
      toggleYolo: canAutoApprove ? handleToggleYoloMode : undefined,
      compactContext:
        canInteractNatively && agentFeatures.compaction ? handleCompactContext : undefined,
      clearContext: handleClearContext,
    }),
    [
      handleCreateNewSession,
      handleForkSession,
      handleRenameSession,
      handleDeleteSession,
      handleSelectModel,
      handleSelectAgentMode,
      handleSelectWorkspace,
      handleMoveSession,
      handleToggleReasoning,
      handleToggleYoloMode,
      canAutoApprove,
      canInteractNatively,
      agentFeatures.compaction,
      handleCompactContext,
      handleClearContext,
      selectAsid,
    ]
  );

  useEffect(() => {
    if (!isGlobalOwner()) return;
    useAgentSheetBridge.getState().setActions(sheetActions);
  }, [globalOwnerEpoch, isGlobalOwner, sheetActions]);

  /**
   * The one image the reader tapped, in the shape the shared lightbox takes.
   * Memoised so opening the viewer does not hand it a new array on every
   * stream tick, which would reset its pager.
   */
  const previewImages = useMemo<PreviewImage[] | null>(() => {
    if (!previewAlbum) return null;
    // A thumbnail served by the gateway was loaded with the device's token;
    // the lightbox fetches the same URL itself and needs the same headers.
    return previewAlbum.uris.map((uri) => {
      const fromGateway = uri.startsWith(gatewayUrl('/'));
      return {
        id: uri,
        uri,
        ...(fromGateway ? { headers: gatewayAuthHeaders() } : {}),
      };
    });
  }, [previewAlbum]);

  return (
    <View style={styles.root}>
      {/* Main Content Stream, standing clear of whatever notice is up. */}
      <Animated.View style={[styles.transcriptArea, transcriptAreaStyle]}>
        {creatingSession ? (
          <View style={[styles.emptyScrollWrapper, emptySidePadding, { paddingTop: topInset }]}>
            <ActivityIndicator color={theme.colors.primary} />
            <Text style={styles.emptySubtitle} color={theme.colors.textMuted}>
              <Trans>Creating session…</Trans>
            </Text>
          </View>
        ) : loading ||
          displaySource !== entrySource ||
          (awaitingFirstRow &&
            activeAsid === initialAsid &&
            timelineEmpty &&
            permissions.length === 0 &&
            forms.length === 0) ? (
          /*
            The shape of what is coming, which is what every other surface in
            this app answers a wait with. This branch is also the whole of the
            switch: choosing another session or another workspace re-enters
            `loadSnapshot`, which raises `loading` again, so the placeholder
            fades in over the old transcript and the one that arrives rises in
            after it. Neither leaves with an exit animation: these branches can
            swap back and forth within a frame or two when a read fails.
          */
          <AgentTranscriptSkeleton paddingTop={topInset + 20} />
        ) : timelineEmpty &&
          permissions.length === 0 &&
          forms.length === 0 &&
          !externalRuntime &&
          (sessionActivation.error || snapshotError) ? (
          <Animated.View
            style={[
              styles.emptyScrollWrapper,
              emptySidePadding,
              emptyReserveStyle,
              { paddingBottom: emptyBottomReserve },
            ]}>
            <AgentSessionActivationNotice
              error={sessionActivation.error || snapshotError}
              retrying={sessionActivation.retrying}
              title={t`Could not load the session`}
              onRetry={retrySnapshot}
            />
          </Animated.View>
        ) : timelineEmpty && permissions.length === 0 && forms.length === 0 && !externalRuntime ? (
          <Animated.View
            style={[
              styles.emptyScrollWrapper,
              emptySidePadding,
              emptyReserveStyle,
              { paddingBottom: emptyBottomReserve },
            ]}>
            {/*
              No `layout` here. A single centred card has nothing to reflow
              around, and a layout animation on a view that is also leaving
              takes the exit over: the card was left in the native tree at the
              position it had under the old notice reserve, a translucent
              second copy sitting on top of the live one and swallowing every
              tap meant for the pill and the two buttons.
            */}
            {/*
              No `exiting` either: this card's wrapper is the branch, and the
              branch is replaced whenever an error, the placeholder or the
              transcript takes its place. An exit on a child of a view removed
              in the same commit is what Fabric on Android crashes on
              ("Unable to find parentView").
            */}
            <Animated.View
              entering={riseIn()}
              style={[
                styles.emptyContainer,
                {
                  backgroundColor: surfaceBackground(theme.colors.surface),
                  borderRadius: profile.chrome.transcriptPlate,
                },
              ]}>
              {isOffline ? (
                <>
                  <AgentIcon size={44} color={theme.colors.textMuted} />
                  <Text
                    variant="subheading"
                    weight="semibold"
                    color={theme.colors.text}
                    style={styles.emptyTitle}>
                    <Trans>{agentName} is offline</Trans>
                  </Text>
                  <Text
                    variant="caption"
                    color={theme.colors.textMuted}
                    style={styles.emptySubtitle}>
                    {startSentence}
                  </Text>
                  {startCommand ? (
                    <View style={styles.emptyCommand}>
                      <GuideCommand
                        serverId={serverId}
                        command={startCommand}
                        testID="agent-offline-cmd"
                      />
                    </View>
                  ) : null}
                  <PressableScale
                    testID="agent-offline-retry-btn"
                    onPress={async () => {
                      setCheckingHealth(true);
                      await refreshSessions();
                      setCheckingHealth(false);
                    }}
                    style={[
                      styles.emptyNewBtn,
                      { backgroundColor: surfaceBackground(withAlpha(theme.colors.primary, 0.14)) },
                    ]}>
                    {checkingHealth ? (
                      <ActivityIndicator size="small" color={theme.colors.primary} />
                    ) : (
                      <RefreshIcon size={14} color={theme.colors.primary} />
                    )}
                    <Text
                      variant="caption"
                      weight="semibold"
                      color={theme.colors.primary}
                      style={styles.emptyNewBtnText}>
                      <Trans>Check again</Trans>
                    </Text>
                  </PressableScale>
                </>
              ) : (
                <>
                  <AgentIcon size={44} color={theme.colors.primary} />
                  <Text
                    variant="subheading"
                    weight="semibold"
                    color={theme.colors.text}
                    style={styles.emptyTitle}>
                    <Trans>Welcome to {agentName}</Trans>
                  </Text>
                  <Text
                    variant="caption"
                    color={theme.colors.textMuted}
                    style={styles.emptySubtitle}>
                    <Trans>Ask questions, inspect files, or run commands in your project.</Trans>
                  </Text>
                  <View style={styles.emptyActionsRow}>
                    <PressableScale
                      testID="agent-empty-new-session-btn"
                      onPress={() => void handleCreateNewSession()}
                      style={[
                        styles.emptyNewBtn,
                        {
                          backgroundColor: surfaceBackground(withAlpha(theme.colors.primary, 0.14)),
                        },
                      ]}>
                      <AddItemIcon size={14} color={theme.colors.primary} />
                      {/* Sentence case, like every other button on this
                        surface: `variant="label"` is the kit's 11pt all-caps
                        instrument style, and a sign is not a button. */}
                      <Text
                        variant="caption"
                        weight="semibold"
                        color={theme.colors.primary}
                        style={styles.emptyNewBtnText}>
                        <Trans>New session</Trans>
                      </Text>
                    </PressableScale>
                    <PressableScale
                      testID="agent-empty-choose-project-btn"
                      onPress={openWorkspaceSheet}
                      style={[
                        styles.emptySecondaryBtn,
                        {
                          backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                        },
                      ]}>
                      <RepositoryIcon size={14} color={theme.colors.text} />
                      <Text
                        variant="caption"
                        weight="semibold"
                        color={theme.colors.text}
                        style={styles.emptyNewBtnText}>
                        <Trans>Choose project</Trans>
                      </Text>
                    </PressableScale>
                  </View>
                </>
              )}
            </Animated.View>
          </Animated.View>
        ) : (
          /*
            The transcript rises in, once, through the placeholder it replaces.
            On the container rather than on the rows: a preset on each cell
            would re-run every time the list brought one back into the draw
            distance, so scrolling would animate rows the reader has already
            read, and the entrance of the screen would be indistinguishable
            from the list doing its job. One rise, of the whole transcript, is
            what the home cards and the terminal workspace do.
          */
          /*
            No exit: a failed or repeated snapshot read swaps this branch for
            the placeholder and back within a frame or two, and an exiting copy
            of the whole list left behind under its replacement is a native
            tree Fabric cannot reconcile.
          */
          <Animated.View entering={riseIn()} style={styles.timelineScroll}>
            {/*
              The list that knows about the keyboard, from Legend List's own
              `keyboard` entry point over keyboard-controller's chat scroll
              view. What stood here before was a plain list with a footer whose
              *height* followed the keyboard frame by frame: a layout change on
              every frame of the keyboard's travel, inside a virtualised list
              that re-measures its footer, re-runs its end-alignment and
              re-decides whether to follow the end each time. The owner saw
              exactly that -- the transcript stuttering as the keyboard rose.
              This moves the content with the keyboard on the UI thread, as an
              inset and an offset, and lays nothing out while it travels.
            */}
            <AgentTranscriptList
              store={transcriptStore}
              rowProps={rowProps}
              ref={listRef}
              scrollToSentRow={scrollToSentRow}
              toolScrollTopInset={topInset}
              /*
            Lift only for a reader at the latest message. Someone who has
            scrolled up to read is not moved by a keyboard any more than by
            new output -- the same rule `maintainScrollAtEnd` keeps below.
          */
              keyboardLiftBehavior="whenAtEnd"
              /*
            Reserve containers for short rows, not the assistant-heavy mean.
            The 165dp mean under-allocated the pool in live use; the measured
            81dp user-row size leaves room for short messages without creating
            containers during the scroll. Actual row heights remain dynamic.
          */
              estimatedItemSize={TRANSCRIPT_ESTIMATED_ITEM_SIZE}
              /*
            The dataset's identity, stated rather than inferred. Switching
            session replaces `data` wholesale, and without a `dataKey` the list
            reads that as the same list having changed enormously -- it keeps
            the previous session's measurements and scroll intent and reconciles
            them against rows they do not describe. With it, the switch is a
            switch: sizes and position start clean and the list is not
            remounted to say so.
          */
              dataKey={activeAsid}
              /*
            A short transcript sits on the bottom of the viewport rather than
            hanging from the top of it, which is what the docs' chat guide
            prescribes in place of `inverted` -- and `inverted`, the same guide
            says, is what causes the animation and scroll-edge trouble this
            screen must not have.
          */
              alignItemsAtEnd={true}
              initialScrollAtEnd={true}
              /*
            The reader's place across a change of *data* -- which is what
            "Load earlier messages" is here: the window comes back longer at the
            top, and the message they were reading has to stay under their eyes.
            The default covers rows changing size and skips that case.
          */
              maintainVisibleContentPosition={MAINTAIN_TIMELINE_POSITION}
              /*
            Follow the newest message, but only for a reader already at it --
            that is the threshold's job. New output must never move the viewport
            of someone who has scrolled up, which is also why there is no manual
            `scrollToEnd` on a stream tick.
          */
              maintainScrollAtEnd={maintainTranscriptEnd}
              maintainScrollAtEndThreshold={0.1}
              onScroll={handleTimelineScroll}
              /*
            The transcript says where the reader is with the jump-to-latest
            pill and the pull indicator, and with nothing else. A scrollbar
            over the artwork is a third answer to the same question, drawn in
            a colour the theme pack does not choose.
          */
              showsVerticalScrollIndicator={false}
              refreshControl={timelineRefresh}
              ListHeaderComponent={
                windowStart === 0 && earlierNoticeShown ? (
                  // No exit: the list drops its header wrapper with this element.
                  <Animated.View entering={fadeInDown('short')}>
                    <Text variant="caption" color={theme.colors.textMuted}>
                      {earlierUnavailableReason === 'gateway-upgrade'
                        ? t`Update the Gateway to load earlier remote history.`
                        : t`${agentName} does not support loading earlier remote history.`}
                    </Text>
                  </Animated.View>
                ) : null
              }
              ListFooterComponent={listFooter}
              style={styles.timelineScroll}
              contentContainerStyle={timelineContentStyle}
            />
          </Animated.View>
        )}
      </Animated.View>

      {/*
        Everything that floats over the transcript, in a layer that stops at
        the safe edges so each keeps its own 14pt from the glass it can use.
      */}
      <View
        pointerEvents="box-none"
        style={[styles.edgeOverlay, { left: leftInset, right: rightInset }]}>
        {/*
        The screen's own notices: under the header, never over it.

        Two of them, in one column and measured as one, because the room the
        transcript gives up is the room they actually take. The standing one is
        first: a folder that is gone outlives whatever the transient one has to
        say about a single action.
      */}
        {/*
          Always mounted, empty when there is nothing to say: the notices below
          fade out, and an exit inside a column removed in the same commit
          crashes Fabric on Android.
        */}
        <View
          pointerEvents="box-none"
          onLayout={(event) => setScreenNoticeHeight(Math.round(event.nativeEvent.layout.height))}
          style={[styles.screenNoticeWrap, { top: topInset + SCREEN_NOTICE_HEADER_GAP }]}>
          {workspaceMissing ? (
            <Animated.View
              entering={fadeInDown('short')}
              exiting={fadeOutUp('short')}
              style={styles.screenNoticeItem}>
              <View
                testID="agent-workspace-missing-notice"
                style={[
                  styles.screenNotice,
                  {
                    backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                    borderColor: 'transparent',
                    borderRadius: profile.chrome.noticeBanner,
                  },
                ]}>
                <StatusDot color={theme.colors.warning} filled size={7} />
                <View style={styles.screenNoticeText}>
                  <Text variant="caption" weight="bold" color={theme.colors.text} numberOfLines={2}>
                    {t`Project folder is missing: ${workspaceMissing.directory}`}
                  </Text>
                </View>
                <PressableScale
                  testID="agent-workspace-missing-choose"
                  accessibilityRole="button"
                  accessibilityLabel={t`Choose project`}
                  onPress={openWorkspaceSheet}
                  style={styles.screenNoticeAction}>
                  <Text variant="caption" weight="bold" color={theme.colors.primary}>
                    {t`Choose project`}
                  </Text>
                </PressableScale>
                <PressableScale
                  testID="agent-workspace-missing-dismiss"
                  accessibilityRole="button"
                  accessibilityLabel={t`Dismiss`}
                  hitSlop={8}
                  onPress={dismissWorkspaceMissing}
                  style={styles.screenNoticeDismiss}>
                  <CloseIcon size={14} color={theme.colors.textMuted} />
                </PressableScale>
              </View>
            </Animated.View>
          ) : null}
          {screenNotice ? (
            <Animated.View
              key={screenNotice.id}
              entering={fadeInDown('short')}
              exiting={fadeOutUp('short')}
              style={styles.screenNoticeItem}>
              <PressableScale
                testID="agent-screen-notice"
                accessibilityRole="button"
                accessibilityLabel={t`Dismiss the notice: ${screenNotice.title}`}
                onPress={() => setScreenNotice(null)}
                style={[
                  styles.screenNotice,
                  {
                    backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                    borderColor: 'transparent',
                    borderRadius: profile.chrome.noticeBanner,
                  },
                ]}>
                <StatusDot color={theme.colors.primary} filled size={7} />
                <View style={styles.screenNoticeText}>
                  <Text variant="caption" weight="bold" color={theme.colors.text}>
                    {screenNotice.title}
                  </Text>
                  <Text variant="caption" color={theme.colors.textMuted} numberOfLines={2}>
                    {screenNotice.body}
                  </Text>
                </View>
                <CloseIcon size={14} color={theme.colors.textMuted} />
              </PressableScale>
            </Animated.View>
          ) : null}
        </View>

        {/*
        Offer the way back whenever the reader browses history, even when no
        new output has arrived. The button disappears when they reach the
        latest message; only their explicit tap requests a scroll.
      */}
        <JumpToLatestPill
          follow={follow}
          enabled={!loading}
          bottom={latestBottom}
          onPress={handleJumpToLatest}
        />

        {/*
        Which agent the new session goes to, asked only when the gateway has
        more than one ready. One row per agent, in the gateway's order, and
        the pick is remembered for this server. Drawn with the row menu the
        rest of the surface already uses; the launch surfaces get their own
        treatment in the next phase.
      */}
        {agentPickerOpen ? (
          <Animated.View
            entering={fadeIn('micro')}
            exiting={fadeOut('micro')}
            style={[styles.agentPickerWrap, { top: topInset + 4 }]}
            pointerEvents="box-none">
            <AgentActionMenu testID="agent-new-session-picker" items={agentPickerItems} />
          </Animated.View>
        ) : null}
      </View>

      {/* Floating Glass Composer at Bottom */}
      <AgentComposer
        key={JSON.stringify([serverId, draftAgentId, activeAsid ?? sessionId])}
        draftMemory={sessionDraft.memory}
        fieldHeader={<SessionDraftNotice entry={sessionDraft.entry} choose={sessionDraft.choose} />}
        commandServerId={serverId}
        voiceContext={visible ? JSON.stringify([serverId, sessionId, activeAsid ?? 'new']) : ''}
        mentionComputers={mentionComputers}
        mentionAgents={mentionAgents}
        mentionSessions={mentionSessions}
        disabled={isOffline || !draftIdentityReady}
        agentName={agentName}
        agentKind={activeAgentEntry?.kind}
        running={isRunning && canSendPrompts}
        interactionBlocked={!canSendPrompts}
        interactionBlockedReason={
          !canSendPrompts && runtime?.interaction === 'terminal'
            ? t`Continue in the linked terminal. Your draft stays here.`
            : undefined
        }
        canSendWhileRunning={agentFeatures.inbox || agentFeatures.extra.promptSteering === true}
        canMentionFiles={agentFeatures.extra.fileMentions !== false}
        onTurnOffYolo={!loading && yoloMode ? handleToggleYoloMode : undefined}
        sessionStrip={rootStrip.nodes}
        selectedRootAsid={rootStrip.selectedRootAsid}
        onOpenSessionTree={openSessionTree}
        rootSubtaskActivity={rootSubtaskActivity}
        parentSession={activeParent}
        availableAgents={availableAgents}
        skills={agentFeatures.skills ? skills : NO_SKILLS}
        sessionId={sessionId}
        activeAsid={activeAsid}
        activeDirectory={activeDirectory}
        activeProject={activeProject}
        selectedAgent={activeAgent}
        selectedModel={activeModelRef}
        hasDiffs={hasDiffs}
        bottomInset={bottomInset}
        topInset={topInset}
        sideInsets={sideInsets}
        onDockHeight={setDockHeight}
        tasks={activeTodos}
        tokens={activeTokens}
        contextUsage={contextUsage}
        contextLimit={contextLimit}
        modelName={activeModelName}
        revert={agentFeatures.revert ? revertPreview : null}
        onCommitRevert={handleCommitRevert}
        onKeepRevert={handleKeepRevert}
        revertBusy={revertBusy}
        compaction={agentFeatures.compaction ? compaction : null}
        onDismissCompaction={dismissCompaction}
        cost={sessionInfo?.cost}
        sessionTitle={sessionInfo?.title}
        promptSuggestion={sessionInfo?.prompt_suggestion}
        onSend={sendFromComposer}
        captureAttachmentSend={captureAttachmentSend}
        onAbort={handleAbort}
        onSelectSession={selectAsid}
        onSelectAgentMode={handleSelectAgentMode}
        onCreateNewSession={handleCreateNewSession}
        onOpenModeSheet={canPickMode ? openModeSheet : undefined}
        canPickMode={canPickMode}
        canAttach
        sessionLead={sessionLead}
        onOpenModelSheet={canPickModel ? openModelSheet : undefined}
        onOpenDiffSheet={openDiffSheet}
        onOpenSessionsSheet={openSessionsSheet}
        onOpenTasksSheet={activeTodos && activeTodos.length > 0 ? openTasksSheet : undefined}
        backgroundCount={agentFeatures.backgroundShells ? backgroundCount : 0}
        onOpenBackgroundTray={agentFeatures.backgroundShells ? openBackgroundTray : undefined}
        commands={agentFeatures.slashCommands ? commands : NO_COMMANDS}
        onRunCommand={handleRunCommand}
        onInvokeSkill={handleInvokeSkill}
        onClientCommand={commandFromComposer}
        hiddenClientCommands={hiddenCommands}
        inbox={agentFeatures.inbox ? inbox : NO_INBOX}
        onEditInboxItem={handleEditInboxItem}
        onCancelInboxItem={handleCancelInboxItem}
        onSetInboxDelivery={handleSetInboxDelivery}
        onPressTokens={openContextSheet}
        injectDraftRef={injectDraftRef}
        draftOwnerKey={questionDraftOwner}
      />

      {/*
        The only overlay the workbench still mounts, and only while an image is
        open. Every picker is a route under `src/app/agent-*.tsx` now, so none
        of them is in this tree -- or fetching a catalog, or parsing a diff --
        unless the reader has actually navigated to it.
      */}
      {previewImages ? (
        <ImagePreviewModal
          images={previewImages}
          initialIndex={previewAlbum?.index ?? 0}
          onClose={() => setPreviewAlbum(null)}
        />
      ) : null}

      {oneStepRevert ? (
        <Dialog
          visible
          testID="agent-one-step-revert-dialog"
          onClose={handleCancelOneStepRevert}
          tone="danger"
          title={t`Undo this turn?`}
          message={t`${agentName} cannot preview a rollback. This removes the message and everything after it, the whole turn, and it cannot be undone.`}
          actionLayout="row"
          actions={[
            { id: 'cancel', label: t`Cancel`, onPress: handleCancelOneStepRevert },
            {
              id: 'undo',
              label: t`Undo`,
              tone: 'destructive',
              onPress: handleConfirmOneStepRevert,
            },
          ]}
        />
      ) : null}

      {/* A file a tool returned, in the artifacts viewer rather than a second
          copy of it. */}
      {openToolAsset ? (
        <AssetViewer asset={openToolAsset} onClose={() => setOpenToolAsset(null)} />
      ) : null}
    </View>
  );
});

/** A status event, applied to whichever branch of the tree carries that id. */
function applyChildStatus(
  previous: ChildrenByParent,
  asid: string,
  status: AgentRunStatus
): ChildrenByParent {
  let changed = false;
  const next: Record<string, AgentSessionInfo[]> = {};
  for (const [parent, children] of Object.entries(previous)) {
    next[parent] = children.map((child) => {
      if (child.asid !== asid || child.status === status) return child;
      changed = true;
      return { ...child, status };
    });
  }
  return changed ? next : previous;
}

/** A session removed on the host, taken out of the tree wherever it sits. */
function dropSession(previous: ChildrenByParent, asid: string): ChildrenByParent {
  let changed = false;
  const next: Record<string, AgentSessionInfo[]> = {};
  for (const [parent, children] of Object.entries(previous)) {
    // Its own branch goes with it: deleting a session deletes its children,
    // and OpenCode announces each of those too.
    if (parent === asid) {
      changed = true;
      continue;
    }
    const kept = children.filter((child) => child.asid !== asid);
    if (kept.length !== children.length) changed = true;
    next[parent] = kept;
  }
  return changed ? next : previous;
}

/** A rename, applied to whichever branch of the tree carries that id. */
function applyChildTitle(
  previous: ChildrenByParent,
  asid: string,
  title: string
): ChildrenByParent {
  let changed = false;
  const next: Record<string, AgentSessionInfo[]> = {};
  for (const [parent, children] of Object.entries(previous)) {
    next[parent] = children.map((child) => {
      if (child.asid !== asid || child.title === title) return child;
      changed = true;
      return { ...child, title };
    });
  }
  return changed ? next : previous;
}

/** The same, for the whole info an `agent.session.updated` carries. */
function applyChildInfo(previous: ChildrenByParent, info: AgentSessionInfo): ChildrenByParent {
  let changed = false;
  const next: Record<string, AgentSessionInfo[]> = {};
  for (const [parent, children] of Object.entries(previous)) {
    next[parent] = children.map((child) => {
      if (child.asid !== info.asid) return child;
      const merged = mergeAgentSessionUpdate(child, info);
      // Every inventory read re-applies each child: unchanged is not news.
      if (sameData(merged, child)) return child;
      changed = true;
      return merged;
    });
  }
  if (info.parent_id && !(next[info.parent_id] ?? []).some((child) => child.asid === info.asid)) {
    next[info.parent_id] = [...(next[info.parent_id] ?? []), info];
    changed = true;
  }
  return changed ? next : previous;
}

const EMPTY_REVERT_FILES: readonly FileDiffItem[] = Object.freeze([]);

/** Anchor on a change of data, not only on rows changing size. */
const MAINTAIN_TIMELINE_POSITION = { data: true, size: true } as const;

/** The empty and creating states' gutter, measured from the safe edges. */
const EMPTY_GUTTER = 14;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  transcriptArea: {
    flex: 1,
  },
  timelineScroll: {
    flex: 1,
  },
  timelineContent: {
    // The rows carry their own rhythm (`TRANSCRIPT_ROW_GAP`); a gap here as
    // well is what made a message boundary twice the gap of a row boundary.
    gap: 0,
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 36,
    paddingHorizontal: 20,
    marginHorizontal: 8,
    gap: 10,
  },
  // Size only; the weight is the kit's prop on both titles that wear this.
  // `expo-font` registers a reader's interface face under Typeface.NORMAL and
  // nothing else, so Android rounds a 700 request up to BOLD, misses, and ends
  // on a system family that does not contain theirs. This card is the surface
  // that made it visible: "Welcome to OpenCode Agent" stayed in the platform's
  // bold while its own subtitle, one line below, followed the reader. A style
  // `fontWeight` wins over the kit's capped prop, so this key stays weightless.
  emptyTitle: {
    fontSize: 16,
  },
  emptyCommand: { alignSelf: 'stretch' },
  emptySubtitle: {
    fontSize: AGENT_TYPE.meta.size,
    textAlign: 'center',
    maxWidth: 260,
    lineHeight: AGENT_TYPE.mono.lineHeight,
  },
  emptyActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 6,
  },
  emptyNewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  emptySecondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  emptyNewBtnText: {
    fontWeight: '600',
    fontSize: AGENT_TYPE.meta.size,
  },
  // Horizontal padding is `EMPTY_GUTTER` from the safe edges, set at render.
  emptyScrollWrapper: {
    flex: 1,
    justifyContent: 'center',
  },
  workspacePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: '85%',
  },
  workspacePillPath: {
    fontSize: AGENT_TYPE.micro.size,
    flexShrink: 1,
  },
  statusNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    marginVertical: 4,
  },
  statusNoticeHug: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  statusNoticeDismiss: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 'auto',
  },
  // Shrinks, never grows: inside a plate that hugs, a `flex: 1` column measures
  // to nothing and the row collapses to its dot.
  statusNoticeText: {
    flexShrink: 1,
    minWidth: 0,
    gap: 2,
  },
  statusNoticeAction: {
    alignSelf: 'flex-start',
    paddingTop: 6,
  },
  statusNoticeButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  footerContainer: {
    gap: 10,
    marginTop: 4,
  },
  // Left and right are the side insets, set at render time.
  edgeOverlay: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    zIndex: 6,
  },
  screenNoticeWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 6,
    alignItems: 'center',
    gap: 8,
  },
  screenNoticeItem: {
    width: '100%',
    maxWidth: 480,
  },
  screenNotice: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    maxWidth: 480,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: appChrome.shadow.notice,
  },
  screenNoticeText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  screenNoticeAction: {
    flexShrink: 0,
    paddingVertical: 2,
    paddingLeft: 4,
  },
  screenNoticeDismiss: {
    flexShrink: 0,
    paddingVertical: 2,
    paddingLeft: 2,
  },
  agentPickerWrap: {
    position: 'absolute',
    right: 14,
    zIndex: 6,
  },
});
