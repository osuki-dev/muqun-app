import { assetFromLocalPdf, assetFromLocalVideo } from '@/lib/session-assets';
import { useQuestionComposerDraft } from '@/hooks/use-question-composer-draft';
import { AssetViewer } from '@/components/asset-viewer';
import type { HomeComposerOutset } from '@/theme/home-composer-outset';
import { ComposerAttachmentButton } from '@/components/composer-attachment-button';
import { useRouter } from 'expo-router';
import { useServerSimfarmAccess } from '@/hooks/use-server-simfarm-access';
import { CompactionPill } from '@/components/agent-compaction-pill';
import type { CompactionActivity } from '@/lib/agent-compaction';
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ScrollViewInstance,
  type TextInputInstance,
  type TextInputSelectionChangeEvent,
} from 'react-native';
import { Spinner, useThemeTokens, useToast, PressableScale, Text } from '@osuki-dev/ui';
import { useLingui as useLinguiRuntime } from '@lingui/react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  BackIcon,
  TaskIcon,
  DisclosureDownIcon,
  ProcessorIcon,
  CompareIcon,
  ForkIcon,
  InboxIcon,
  StackIcon,
  TerminalIcon,
  StopIcon,
  DeleteIcon,
  EditIcon,
  QuickActionIcon,
  DevicesIcon,
  NetworkIcon,
  TrustWarningIcon,
} from '@/icons';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  cancelAnimation,
  useReducedMotion,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useKeyboardState, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';

import { AgentActionMenu, type AgentActionMenuItem } from '@/components/agent-action-menu';
import { AgentRevertPlate } from '@/components/agent-revert-plate';
import { AgentUnreadDot } from '@/components/agent-unread-dot';
import { AgentMark } from '@/components/agent-mark';
import { agentMarkKind } from '@/lib/agent-mark-kind';
import { TerminalComposer } from '@/components/terminal-composer';
import { AttachmentMenu } from '@/components/attachment-menu';
import { FloatingMenu } from '@/components/floating-menu';
import { AgentModeMenu } from '@/components/agent-mode-menu';
import { AttachmentStrip } from '@/components/attachment-strip';
import { AttachmentThumbnailRow } from '@/components/attachment-thumbnail-row';
import { ImagePreviewModal, type PreviewImage } from '@/components/image-preview-modal';
import { GlassChrome } from '@/components/glass-chrome';
import { TextSegment, useSegmentHitSlop, useSegmentRowLead } from '@/components/text-segment';
import type { DockAutoHide } from '@/hooks/use-dock-auto-hide';
import { EdgeFade } from '@/components/edge-fade';
import { FileMentionPanel, MENTION_PAGE_SIZE } from '@/components/file-mention-panel';
import { ComposerPopup } from '@/components/composer-popup';
import { useComposerPopup } from '@/hooks/use-composer-popup';
import { useBackToClose } from '@/hooks/use-back-to-close';
import { useLatestReader } from '@/hooks/use-render-refs';
import { NO_SIDE_INSETS, type SideInsets } from '@/hooks/use-side-insets';
import { composerChipIds } from '@/lib/agent-composer-chips';
import { canSendAgentPrompt } from '@/lib/agent-runtime-controls';
import { slashCommandTrigger, type PaneSlashCommand } from '@/lib/pane-composer';
import {
  findFileMentionTrigger,
  insertFileMention,
  type FileMentionHit,
  type FileMentionTrigger,
} from '@/lib/file-mentions';
import {
  deleteMentionAtomically,
  mentionRanges,
  orderMentionAgents,
  orderMentionComputers,
  orderMentionSessions,
  type MentionAgent,
  type MentionComputer,
  type MentionSession,
  type MentionToken,
} from '@/lib/composer-mentions';
import { MentionSpans } from '@/components/mention-spans';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import { useAppActive } from '@/hooks/use-app-active';
import { useInterfaceFontFamily } from '@/hooks/use-user-fonts';
import { useAttachmentUploads } from '@/hooks/use-attachment-uploads';
import { onOrphanedPick, stashOrphanedPick, takeOrphanedPick } from '@/lib/orphaned-picks';
import { useGatewayConnectionStore } from '@/stores/gateway-connection';
import { useServerCapabilities } from '@/stores/server-capabilities';
import {
  gatewayImageBinding,
  readUploadImageSource,
  uploadImageSource,
  uploadNameFromPath,
} from '@/lib/gateway-client';
import {
  pickAttachments,
  describePickerFailure,
  isImageAttachment,
  type AttachmentSource,
  type UploadedAttachment,
  describeBlockedSend,
  takePickTruncationNotice,
} from '@/lib/attachments';
import { DURATION, RISE_DISTANCE, fadeIn, fadeOut, listLayout, riseIn, timing } from '@/lib/motion';
import { appChrome } from '@/constants/appearance';
import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { withAlpha } from '@/lib/color';
import type { SessionNode } from '@/lib/agent-session-tree';
import {
  readSkillInvocation,
  readSlashCommand,
  skillPopupTrigger,
  type AgentClientCommandId,
} from '@/lib/agent-commands';
import { agentHostCommandDescription } from '@/i18n/labels';
import {
  agentUsageSummary,
  catalogChoiceLabel,
  formatModelName,
  hasRealSessionTitle,
  isSessionUnread,
  listAgentFiles,
  inboxItemAttachments,
  inboxItemText,
  type AgentContextUsage,
  type ModeInfo,
  type CommandInfo,
  type InboxItem,
  type AgentProject,
  type AgentSessionInfo,
  type FileDiffItem,
  type ModelRef,
  type SkillInfo,
  type TodoItem,
  type TokensUsage,
} from '@/lib/agent-session';
import { AGENT_TYPE } from '@/constants/agent-type';
import { settleAfter } from '@/lib/compiler-safe-control-flow';
import { ComposerSendGuard } from '@/lib/composer-send-guard';
import {
  deliverAgentAttachmentPrompt,
  type AgentAttachmentSendRequest,
} from '@/lib/agent-attachment-send';

/** What a root's subtasks are doing; `blocked` ones are waiting on the reader. */
export interface SubtaskActivity {
  running: number;
  blocked: number;
}

/**
 * The fork on a root chip. It breathes while a subtask runs, in the attention
 * colour while one waits on the reader, and is still otherwise. Under reduce
 * motion, or with the app in the background, the state is colour alone.
 */
function TreeMark({
  color,
  state,
  testID,
}: {
  color: string;
  state: 'idle' | 'running' | 'waiting';
  testID?: string;
}) {
  const theme = useThemeTokens();
  const reduceMotion = useReducedMotion();
  const appActive = useAppActive();
  const animate = state !== 'idle' && !reduceMotion && appActive;
  const glow = useSharedValue(1);
  useEffect(() => {
    if (!animate) {
      cancelAnimation(glow);
      glow.set(1);
      return;
    }
    glow.set(
      withRepeat(withSequence(withTiming(0.35, timing('long')), withTiming(1, timing('long'))), -1)
    );
    return () => cancelAnimation(glow);
  }, [animate, glow]);
  const style = useAnimatedStyle(() => ({ opacity: glow.value }));
  const tone =
    state === 'waiting'
      ? theme.colors.warning
      : state === 'running' && reduceMotion
        ? theme.colors.info
        : color;
  return (
    <Animated.View testID={testID} style={style}>
      <ForkIcon size={13} color={tone} />
    </Animated.View>
  );
}

const NO_SERVER_CAPABILITIES: readonly string[] = [];

/**
 * The bottom-left agent / sessions icon button. Keeps exact 36x36 chrome
 * geometry at all times; while the session is busy, tints with the primary
 * accent and gently breathes to show active work in place of a timeline pill.
 */
function SessionAgentButton({
  agentKind,
  running,
  chromeGlass,
  chromeText,
  onPress,
}: {
  agentKind?: string;
  running: boolean;
  chromeGlass: string;
  chromeText: string;
  onPress?: () => void;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const surfaceBackground = useSurfaceBackground();
  const reduceMotion = useReducedMotion();
  const appActive = useAppActive();
  const animate = running && !reduceMotion && appActive;
  const pulse = useSharedValue(1);

  useEffect(() => {
    if (!animate) {
      cancelAnimation(pulse);
      pulse.set(1);
      return;
    }
    pulse.set(
      withRepeat(withSequence(withTiming(0.45, timing('long')), withTiming(1, timing('long'))), -1)
    );
    return () => cancelAnimation(pulse);
  }, [animate, pulse]);

  const iconStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
    transform: [{ scale: 0.92 + 0.08 * pulse.value }],
  }));

  const iconColor = running ? theme.colors.primary : chromeText;
  const hasBrandMark = Boolean(agentKind && agentMarkKind(agentKind));

  return (
    <PressableScale
      testID="agent-composer-sessions-btn"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t`All sessions`}
      accessibilityState={{ busy: running }}
      style={[
        styles.actionBtn,
        {
          borderRadius: profile.chrome.roundControl,
          borderWidth: 1,
          borderColor: running ? withAlpha(theme.colors.primary, 0.35) : 'transparent',
          backgroundColor: surfaceBackground(
            running ? withAlpha(theme.colors.primary, 0.14) : chromeGlass
          ),
        },
      ]}>
      <Animated.View style={iconStyle}>
        {hasBrandMark && agentKind ? (
          <AgentMark kind={agentKind} size={16} color={iconColor} />
        ) : (
          <StackIcon size={16} color={iconColor} />
        )}
      </Animated.View>
    </PressableScale>
  );
}

/**
 * One root in Row 1. An inactive root selects; the root already on screen opens
 * its known descendants. Untitled sessions never show their raw id, and titles
 * cross-fade when they arrive.
 */
const SessionChip = memo(function SessionChip({
  session,
  hasChildren,
  active,
  current,
  lead,
  onPress,
  onOpenTree,
  onMeasure,
  subtaskActivity,
}: {
  /**
   * The session and its flag, not the strip node: nodes are rebuilt on every
   * read, which defeated this chip's memo.
   */
  session: AgentSessionInfo;
  hasChildren: boolean;
  active: boolean;
  /** This root is the session on screen, not merely a highlighted ancestor. */
  current: boolean;
  /**
   * What the chip leads with: the mode, or another agent's name, or nothing.
   * See `lib/agent-session-chip.ts`.
   */
  lead?: string;
  onPress: (asid: string) => void;
  onOpenTree?: (asid: string) => void;
  /** Where this chip sits in the strip, so the strip can bring it into view. */
  onMeasure?: (asid: string, x: number, width: number) => void;
  /** What the sessions under this root are doing, for its tree mark. */
  subtaskActivity?: SubtaskActivity | undefined;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const surfaceBackground = useSurfaceBackground();

  const titled = hasRealSessionTitle(session);
  // Untitled reads as untitled; the time is the caption a listing shows, not
  // the name a chip stands under.
  const title = titled ? session.title : t`Untitled session`;
  // The gateway's two numbers, and nothing else: a chip never says "unread"
  // because this app thought something had happened over there.
  const unread = isSessionUnread(session);
  const running = subtaskActivity?.running ?? 0;
  const waiting = subtaskActivity?.blocked ?? 0;
  const pressSession = () => {
    if (current && hasChildren && onOpenTree) {
      onOpenTree(session.asid);
    } else {
      onPress(session.asid);
    }
  };

  return (
    <View
      style={styles.chipRow}
      onLayout={(event) => {
        const { x, width } = event.nativeEvent.layout;
        onMeasure?.(session.asid, x, width);
      }}>
      <PressableScale
        testID={`agent-composer-session-chip-${session.asid}`}
        onPress={pressSession}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        accessibilityHint={hasChildren ? t`Contains subagent sessions` : undefined}
        accessibilityActions={
          hasChildren && onOpenTree
            ? [{ name: 'openSessionTree', label: t`Open session tree` }]
            : undefined
        }
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === 'openSessionTree') onOpenTree?.(session.asid);
        }}
        accessibilityLabel={
          unread
            ? lead
              ? t`${lead}: ${title} — finished while you were away`
              : t`${title} — finished while you were away`
            : lead
              ? `${lead}: ${title}`
              : title
        }
        style={[
          styles.sessionChip,
          { borderRadius: profile.chrome.navigationPill },
          // Opacity audit: selection -- the lit chip stays solid primary, the
          // one fill its `onPrimary` ink is proven against; idle chips thin.
          active
            ? { backgroundColor: theme.colors.primary }
            : {
                backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
              },
        ]}>
        {/* On a lit chip the primary ink is the chip itself, so the dot takes
            the ink that reads on it. */}
        {unread ? (
          <AgentUnreadDot
            testID={`agent-composer-session-unread-${session.asid}`}
            {...(active ? { tone: theme.colors.onPrimary } : {})}
          />
        ) : null}
        {/* `lead` is whatever the host called the mode or the agent, so it can
            be `code-reviewer-specialist`. It gives way before the title does:
            the title is what tells two sessions apart. */}
        {lead ? (
          <>
            <Text
              variant="caption"
              weight="semibold"
              numberOfLines={1}
              color={active ? theme.colors.onPrimary : theme.colors.primary}
              style={styles.sessionChipAgentBadge}>
              {lead}
            </Text>
            <Text
              variant="caption"
              color={active ? withAlpha(theme.colors.onPrimary, 0.6) : theme.colors.textMuted}
              style={styles.sessionChipDot}>
              •
            </Text>
          </>
        ) : null}
        {/* Keyed on the title so the arriving auto-title fades in where the
            placeholder was, rather than replacing it between two frames. */}
        <Animated.View key={title} entering={fadeIn('short')} style={styles.sessionChipTitleSlot}>
          <Text
            variant="caption"
            weight="medium"
            numberOfLines={1}
            color={
              active ? theme.colors.onPrimary : titled ? theme.colors.text : theme.colors.textMuted
            }
            style={styles.sessionChipTitle}>
            {title}
          </Text>
        </Animated.View>
        {hasChildren ? (
          <TreeMark
            testID={`agent-composer-session-tree-mark-${session.asid}`}
            color={active ? theme.colors.onPrimary : theme.colors.primary}
            state={waiting > 0 ? 'waiting' : running > 0 ? 'running' : 'idle'}
          />
        ) : null}
      </PressableScale>
    </View>
  );
});

/** See `AgentComposerProps.draftMemory`. */
export type ComposerDraftMemory = {
  attachments?: import('@/hooks/use-attachment-uploads').AttachmentMemory;
  read: () => string;
  write: (text: string) => void;
  subscribe?: (receive: (text: string) => void) => () => void;
};

/** See `AgentComposerProps.injectDraftRef`. */
export type DraftInjector = (
  text: string,
  /** `focusOnly`: leave the draft as it is and only focus the field. */
  options?: {
    ifEmpty?: boolean;
    expiredQuestionOwner?: string;
    focusOnly?: boolean;
    attachments?: readonly UploadedAttachment[];
  }
) => boolean;

export interface AgentComposerProps {
  running: boolean;
  /** Ordinary prompt delivery only; request reply controls are independent. */
  canSendWhileRunning?: boolean;
  canMentionFiles?: boolean;
  /**
   * Where `@` looks for files, when not this session's project: Home's dock
   * replying to a terminal pane searches that pane's folder. A new function
   * means a new place, and the hits on screen are dropped with the old one.
   */
  searchFiles?: (query: string) => Promise<FileMentionHit[]>;
  /** A session observed elsewhere keeps its draft, but cannot send through this runtime. */
  interactionBlocked?: boolean;
  /** Where to go instead, shown above the field; implies `interactionBlocked`. */
  interactionBlockedReason?: string;
  /**
   * Says why sending waits in the field's placeholder instead of a caption row
   * above the field. Home's field carries a decoration that overhangs its rim
   * into a clearance the dock reserves; a row in between leaves a hole.
   */
  blockedReasonInField?: boolean;
  /** Row 1 contains roots only. Descendants belong in the tree sheet. */
  sessionStrip?: readonly SessionNode[];
  selectedRootAsid?: string;
  onOpenSessionTree?: (asid: string) => void;
  /** What the selected root's descendants are doing, for its chip's tree mark. */
  rootSubtaskActivity?: SubtaskActivity;
  /** The session above the one on screen, for the way back out of a subagent. */
  parentSession?: AgentSessionInfo;
  availableAgents?: ModeInfo[];
  /**
   * The computers `@` offers above the files, in the order they are given
   * (`orderMentionComputers` ranks them). Absent or empty: no Computers group.
   */
  mentionComputers?: readonly MentionComputer[];
  mentionAgents?: readonly MentionAgent[];
  mentionSessions?: readonly MentionSession[];
  skills?: SkillInfo[];
  sessionId?: string;
  activeAsid?: string;
  activeDirectory?: string;
  activeProject?: AgentProject;
  selectedAgent?: string;
  selectedModel?: ModelRef;
  hasDiffs?: boolean;
  bottomInset?: number;
  tasks?: TodoItem[];
  tokens?: TokensUsage;
  /** What the model can still see, from `GET …/context`. */
  contextUsage?: AgentContextUsage | null;
  /**
   * Where the screen's content begins under the header.
   *
   * A popup raised from the dock grows upwards, and with the keyboard up it
   * grew straight through the header pills and past the top of the screen --
   * so its last row was cut in half by the edge it had run out of. This is the
   * line it may not cross.
   */
  topInset?: number;
  /** The session's own context window, when the engine stated one. */
  contextLimit?: number;
  /**
   * The catalogue's own name for the selected model.
   *
   * `formatModelName` reads a `ModelRef`'s id and can only guess at a title;
   * its table also drops the "Free" the catalogue puts in the name, so the chip
   * said "Nemotron 3.5 Lightning" for a model called "Nemotron 3.5 Lightning
   * Free" in the picker the reader chose it from.
   */
  modelName?: string;
  /**
   * A rollback that is staged and waiting to be confirmed.
   *
   * The plate above the dock is the whole of the preview: how many messages,
   * which files, and the two words that decide it. `null` when nothing is
   * staged, which is most of the time.
   */
  revert?: { messages: number; files: readonly FileDiffItem[] } | null;
  onCommitRevert?: () => void;
  onKeepRevert?: () => void;
  revertBusy?: boolean;
  /** A running compaction, or terminal details not yet handed back to history. */
  compaction?: CompactionActivity | null;
  onDismissCompaction?: () => void;
  cost?: number;
  sessionTitle?: string;
  /**
   * Send it. Answers whether the engine accepted it.
   *
   * The draft and the staged attachments are cleared on the strength of that
   * answer, and only on it -- a refusal used to clear both anyway, so the
   * reader lost what they had written to a gateway that was not listening.
   */
  onSend: (
    text: string,
    attachments?: string[],
    delivery?: 'steer' | 'queue'
  ) => Promise<boolean | void>;
  /** Bind attachment delivery before uploads settle; the workbench can advance its own create. */
  captureAttachmentSend?: () => AgentAttachmentSendRequest;
  onAbort: () => Promise<void>;
  onSelectSession?: (asid: string) => void;
  onSelectAgentMode?: (agent: string) => void;
  onCreateNewSession?: () => void;
  onOpenModelSheet?: () => void;
  onOpenModeSheet?: () => void;
  /**
   * Whether the session's agent has modes: the mode chip is drawn only then.
   * Absent means yes.
   */
  canPickMode?: boolean;
  /** Whether the session's agent takes attachments. Absent means yes. */
  canAttach?: boolean;
  /** Home uploads to its selected computer, not a temporarily connected neighbor. */
  attachmentTargetId?: string;
  /** Replaces the field's own invitation, e.g. to say why attaching is off. */
  placeholder?: string;
  inputAccessibilityLabel?: string;
  /** Persistent recipient context above the draft, including while typing. */
  fieldHeader?: React.ReactNode;
  /** What a session chip leads with; see `lib/agent-session-chip.ts`. */
  sessionLead?: (session: AgentSessionInfo) => string | undefined;
  onOpenDiffSheet: () => void;
  disabled?: boolean;
  /** The agent's display name, for the offline placeholder. */
  agentName?: string;
  /** Provider kind from discovery, independent of the selected agent mode. */
  agentKind?: string;
  onOpenSessionsSheet?: () => void;
  onOpenTasksSheet?: () => void;
  /** How many running shells the Background tasks sheet can show. */
  backgroundCount?: number;
  onOpenBackgroundTray?: () => void;
  /** The host's own slash commands, from `GET /api/agent-catalog`. */
  commands?: readonly CommandInfo[];
  /** A command from that catalog: `POST …/command`, never a typed prompt. */
  onRunCommand?: (name: string, args: string) => void;
  /**
   * A skill from that catalog: `POST …/skill`, never a typed prompt either.
   *
   * Answers whether the engine took it, because the draft is cleared on the
   * strength of that answer and comes back when it did not.
   */
  onInvokeSkill?: (skill: string, args: string) => Promise<boolean | void>;
  /** One of the app's own commands, dispatched by the screen that owns them. */
  onClientCommand?: (name: AgentClientCommandId) => void;
  /**
   * YOLO mode is on: a chip after Command says so, and a tap on it turns
   * YOLO off. Absent while it is off.
   */
  onTurnOffYolo?: () => void;
  /** The app's own commands the session's agent cannot answer; not listed. */
  hiddenClientCommands?: readonly AgentClientCommandId[];
  /** What is waiting behind the current turn. */
  inbox?: readonly InboxItem[];
  onEditInboxItem?: (item: InboxItem) => void;
  onCancelInboxItem?: (inboxId: string) => void;
  /**
   * Move one queued prompt between the two deliveries.
   *
   * `steer` runs it at the next step boundary -- ahead of everything queued
   * behind it -- and `queue` puts it back in line. `setAgentInboxDelivery` is
   * the route; it existed with no caller, so a prompt's place in the queue was
   * decided once, when it was sent, and could only be cancelled afterwards.
   */
  onSetInboxDelivery?: (inboxId: string, delivery: 'steer' | 'queue') => void;
  onPressTokens?: () => void;
  /**
   * Puts a line into the field. With `ifEmpty`, only when the field is empty
   * (a refused send coming back must not replace what the reader has typed
   * since); answers whether it did.
   */
  injectDraftRef?: React.MutableRefObject<DraftInjector | null>;
  draftOwnerKey?: string;
  /**
   * Keeps the typed text across a remount of this composer: read once when it
   * mounts, written as it changes. Home passes one, because unfolding iPhone
   * Duo swaps the phone page for the Pad one and with it the dock.
   */
  draftMemory?: ComposerDraftMemory;
  /**
   * Empties the field, files included, if it still holds `text` -- what a
   * send from elsewhere (Home's failed row) just delivered.
   */
  clearDraftRef?: React.MutableRefObject<((text: string) => void) | null>;
  /** See `useAttachmentUploads`' `holdStaged`. */
  holdStagedAttachments?: (reason: 'blur' | 'switch') => boolean;
  /**
   * The dock's height, whenever it changes.
   *
   * The dock floats over the transcript, so nothing above it can work out how
   * much of the screen it is standing on. The empty-state card has to: it is
   * centred in the room between the header and the dock, and that room is not
   * a constant -- a session strip, a chips row and a two-line draft are all
   * optional. The first height includes decorative overflow for scroll clearance;
   * the second ends at the painted surface for clipping scrolling foreground.
   */
  onDockHeight?: (height: number, clipHeight: number) => void;
  /**
   * A line drawn as the dock's first row, inside its glass: it rides the
   * keyboard with the dock and is counted in `onDockHeight`. Home's assignment bar -- where Send
   * is about to go, before there is a session to say so -- is the one caller.
   */
  accessory?: React.ReactNode;
  /**
   * Drawn under everything the dock draws, in a layer as tall as the dock's
   * parent that rides the keyboard and the dock's auto-hide with it. Home's
   * reply drawer, which rises from behind the field. The layer, not the dock
   * strip, bounds it: Android only delivers touches to views inside their
   * parents' bounds, so a drawer overflowing the strip let its scrolls fall
   * through to the page behind.
   */
  dockUnderlay?: React.ReactNode;
  /** Keeps an auto-hiding dock shown, as a focused field does (Home's drawer open). */
  pinDock?: boolean;
  /** Home consolidates its choices in one control beside the attachment button. */
  toolbarLeading?: React.ReactNode;
  /** The conversation's computer, independent of Home's current selection. */
  commandServerId?: string;
  /**
   * The floating card `toolbarLeading`'s button opens. It takes the attachment
   * menu's anchor, card and tap-outside catcher; opening either closes the
   * other, so one menu is up at a time. The caller owns `open` and its button.
   */
  toolbarMenu?: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    content: React.ReactNode;
    testID?: string;
  };
  /** Optional decoration inside the draft field, behind text and controls. */
  fieldBackground?: React.ReactNode;
  fieldBackgroundColor?: string;
  /** Optional bounded artwork overflow; the field and its controls remain clipped. */
  fieldBackgroundOutset?: HomeComposerOutset;
  fieldDecoration?: React.ReactNode;
  /** How far the decoration reaches above the field: reported in `onDockHeight` even while it is hidden. */
  fieldDecorationOverhang?: number;
  /** The shadow the field's own plate casts; see `TerminalComposer`. */
  fieldShadow?: string;
  hideFieldDecoration?: boolean;
  fieldTextTopInset?: number;
  hideParameterRow?: boolean;
  /** Home's field owns the dock surface, including the iOS bottom safe area. */
  flushField?: boolean;
  /** Space outside Home's surface, in addition to the current bottom safe area. */
  outerInsets?: { horizontal: number; bottom: number };
  /**
   * The safe area's left and right, for the dock's controls to clear (iPhone
   * Duo keeps its status icons down the right edge). Opt-in and zero when
   * absent, so a caller that already clears the edges -- for example through
   * `outerInsets` -- is not inset twice. Added to `outerInsets.horizontal`.
   * Popups, notices and the field stand inside the insets; a session or bar
   * dock's material and its fade still reach the glass, with its rows padded
   * in. A `flushField` dock has no material of its own, so it moves in whole.
   */
  sideInsets?: SideInsets;
  /** Cancels inline dictation when the dispatch destination changes. */
  voiceContext?: string;
  /**
   * The phone Home's bar: edge to edge at the foot of the screen, with the
   * safe area inside it, the cards' corner (`chrome.surface`) on its top
   * corners only, and its one edge on top -- the hairline `border` and the
   * dock's upward shadow (`appChrome.shadow.composerDock`), the edge the
   * session dock casts too. `inset` is the page gutter: the field runs from
   * gutter to gutter, like the cards, and the text rows start at its left
   * edge.
   */
  bar?: { inset: number };
  /**
   * Home's dock: the mode and model as a second line of text segments rather
   * than pills, the compact spacing between the rows, and a field one line
   * high while empty (`TerminalComposer`'s `shortPlaceholder`).
   */
  compact?: boolean;
  /** The field's height while empty, in lines (one by default); it still grows to its max. */
  fieldLines?: number;
  /**
   * Slide down out of view as Home's list scrolls down (`useDockAutoHide`).
   * The dock pins itself shown while its field is focused, the keyboard is
   * up or a send is in flight.
   */
  autoHide?: DockAutoHide;
  /** Told when the field gains or loses focus (the Pad cover keeps its left column still). */
  onFieldFocus?: (focused: boolean) => void;
  /** Home measures the mounted dock before revealing it after its computers. */
  revealed?: boolean;
  /** The field's and Send's test ids. Home hosts this same dock beside a Pad
   * workspace whose own composers keep the defaults, so it names its own.
   */
  inputTestID?: string;
  sendTestID?: string;
  /** Predicted next-step user prompt (`agent_prompt_suggestions_v1`), shown when empty. */
  promptSuggestion?: string;
}

export const AgentComposer = memo(function AgentComposer({
  running,
  canSendWhileRunning = true,
  canMentionFiles = true,
  searchFiles,
  interactionBlocked: interactionBlockedProp = false,
  interactionBlockedReason,
  blockedReasonInField = false,
  sessionStrip = EMPTY_STRIP,
  selectedRootAsid,
  onOpenSessionTree,
  rootSubtaskActivity,
  parentSession,
  availableAgents: availableAgentsProp,
  mentionComputers,
  mentionAgents,
  mentionSessions,
  skills = [],
  sessionId,
  activeAsid,
  activeDirectory,
  activeProject,
  selectedAgent,
  selectedModel,
  hasDiffs = false,
  bottomInset = 0,
  topInset = 0,
  tasks,
  tokens,
  contextUsage,
  contextLimit,
  modelName,
  revert,
  onCommitRevert,
  onKeepRevert,
  revertBusy = false,
  compaction,
  onDismissCompaction,
  cost,
  sessionTitle,
  onSend,
  captureAttachmentSend,
  onAbort,
  onSelectSession,
  onSelectAgentMode,
  onCreateNewSession,
  disabled,
  agentName,
  agentKind,
  onOpenModelSheet,
  onOpenModeSheet,
  canPickMode = true,
  canAttach = true,
  attachmentTargetId,
  placeholder,
  inputAccessibilityLabel,
  fieldHeader,
  sessionLead,
  onOpenDiffSheet,
  onOpenSessionsSheet,
  onOpenTasksSheet,
  backgroundCount = 0,
  onOpenBackgroundTray,
  commands = EMPTY_COMMANDS,
  onRunCommand,
  onInvokeSkill,
  onTurnOffYolo,
  inbox = EMPTY_INBOX,
  onEditInboxItem,
  onCancelInboxItem,
  onSetInboxDelivery,
  onPressTokens,
  injectDraftRef,
  draftOwnerKey,
  draftMemory,
  clearDraftRef,
  holdStagedAttachments,
  onDockHeight,
  accessory,
  dockUnderlay,
  pinDock = false,
  toolbarLeading,
  commandServerId,
  toolbarMenu,
  fieldBackground,
  fieldBackgroundColor,
  fieldBackgroundOutset,
  fieldDecoration,
  fieldDecorationOverhang = 0,
  fieldShadow,
  hideFieldDecoration = false,
  fieldTextTopInset,
  hideParameterRow = false,
  flushField = false,
  outerInsets,
  sideInsets,
  voiceContext,
  bar,
  compact = false,
  fieldLines,
  autoHide,
  onFieldFocus,
  revealed = true,
  inputTestID = 'agent-composer-input',
  sendTestID,
  promptSuggestion,
}: AgentComposerProps) {
  const { t } = useLingui();
  const { _ } = useLinguiRuntime();
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const { showToast } = useToast();
  const router = useRouter();
  const surfaceBackground = useSurfaceBackground();
  /**
   * The message field is prose, so it follows the reader's interface font --
   * and it has to say so, because the field it is borrowing does not.
   *
   * `TerminalComposer` is the terminal's line field and it puts the reader's
   * monospace slot on its own `TextInput`, correctly: a shell line is a
   * literal and its alignment is part of what it says. This composer reuses
   * the same component for something else entirely. "Send a message, type /
   * for commands, $ for skills, @ for files…" is a sentence, and it was
   * being drawn in a typewriter face beside a transcript set in the reader's
   * own. The placeholder is where a reader meets that first, for the ordinary
   * reason that an empty field is nothing but its placeholder.
   *
   * The composer merges its family ahead of `inputProps.style` precisely so a
   * caller can say otherwise, and this is the caller that has to. A family and
   * nothing else: the size, the line height and the top-aligned multiline
   * behaviour are the composer's own and are not ours to restate. `null`
   * becomes `undefined` because that is React Native's way of naming the
   * platform's UI face, which is the right answer for a reader who has chosen
   * no font -- and it still has to be written, because leaving the property
   * out would let the mono family underneath stand.
   */
  const interfaceFontFamily = useInterfaceFontFamily() ?? undefined;
  const { text, setText, appendAnswer } = useQuestionComposerDraft(
    draftOwnerKey ?? 'shared',
    draftMemory?.read
  );
  const persistedText = useRef<string | null>(null);
  useEffect(() => {
    persistedText.current = text;
    draftMemory?.write(text);
  }, [draftMemory, text]);
  useEffect(
    () =>
      draftMemory?.subscribe?.((remote) => {
        const before = persistedText.current;
        // A network response must not replace a keystroke awaiting its save effect.
        setText((current) => (before === null || current === before ? remote : current));
      }),
    [draftMemory, setText]
  );
  /**
   * One answer to "what is this mode called", for the chip strip and the
   * action row alike: the catalog's name when the host publishes one, else
   * the id made readable (`bypassPermissions` → `Bypass permissions`), never
   * the raw id.
   */
  // No mode -- the catalog has not answered, or offers none of the
  // candidates -- says so rather than naming another agent's default.
  const modeLabel = (id: string | undefined) =>
    id ? catalogChoiceLabel(availableAgentsProp, id) : t`Mode`;
  const [sending, setSending] = useState(false);
  const [attachmentSendGuard] = useState(() => new ComposerSendGuard());
  const [pendingAttachmentSend, setPendingAttachmentSend] = useState<{
    request: AgentAttachmentSendRequest;
    token: symbol;
    running: boolean;
  } | null>(null);
  const interactionBlocked = interactionBlockedProp || interactionBlockedReason !== undefined;
  const promptAllowed = !interactionBlocked && canSendAgentPrompt(running, canSendWhileRunning);
  const fieldBlockedReason =
    blockedReasonInField && !promptAllowed ? interactionBlockedReason : undefined;
  const trimmedPromptSuggestion = promptSuggestion?.trim();
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [commandMenuServer, setCommandMenuServer] = useState<string | null>(null);
  const commandMenuOpen = Boolean(commandServerId && commandMenuServer === commandServerId);
  // Only opening the menu probes this computer. Mounting a conversation adds no health request.
  const commandAccess = useServerSimfarmAccess(commandServerId, commandMenuOpen);
  const toolbarMenuOpen = toolbarMenu?.open ?? false;
  // The toolbar menu's button belongs to the caller, so its opening is seen
  // here as a prop change; it closes the attachment menu in the same render.
  const [seenToolbarMenuOpen, setSeenToolbarMenuOpen] = useState(toolbarMenuOpen);
  if (seenToolbarMenuOpen !== toolbarMenuOpen) {
    setSeenToolbarMenuOpen(toolbarMenuOpen);
    if (toolbarMenuOpen) {
      setAttachmentMenuOpen(false);
      setCommandMenuServer(null);
    }
  }
  const closeToolbarMenu = () => {
    if (toolbarMenuOpen) toolbarMenu?.onOpenChange(false);
  };
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  /** Which queued prompt has its actions open, if any. */
  const [inboxMenuId, setInboxMenuId] = useState<string | null>(null);
  const closePopups = () => {
    setAttachmentMenuOpen(false);
    setCommandMenuServer(null);
    closeToolbarMenu();
    setModeMenuOpen(false);
    setInboxOpen(false);
    setInboxMenuId(null);
  };
  // Back closes an open menu before it leaves the screen.
  useBackToClose(
    attachmentMenuOpen || modeMenuOpen || inboxOpen || commandMenuOpen || toolbarMenuOpen,
    closePopups
  );

  // A provider may report session spend without reporting context occupancy.
  const contextPill = useMemo(() => {
    const usage = agentUsageSummary(contextUsage, tokens, contextLimit);
    if (!usage)
      return activeAsid && onPressTokens
        ? { label: t`Context`, ratio: null, source: 'unknown' as const }
        : null;
    const { total, ratio, source } = usage;
    let tokStr = `${total}`;
    if (total >= 1_000_000) tokStr = `${(total / 1_000_000).toFixed(1)}M`;
    else if (total >= 1_000) tokStr = `${(total / 1_000).toFixed(1)}k`;
    const costStr =
      cost === undefined || cost === null ? null : cost === 0 ? t`Free` : `$${cost.toFixed(2)}`;
    const amount = costStr === null ? tokStr : `${tokStr} • ${costStr}`;
    return {
      label: source === 'session' ? `${t`Session Tokens`} · ${amount}` : amount,
      ratio,
      source,
    };
  }, [contextUsage, tokens, contextLimit, cost, activeAsid, onPressTokens, t]);

  const modelDisplayName = useMemo(
    () => modelName || formatModelName(selectedModel, t`Model`),
    [modelName, selectedModel, t]
  );

  const inputRef = useRef<TextInputInstance>(null);
  const [caret, setCaret] = useState<number | undefined>(undefined);
  const [mentionHits, setMentionHits] = useState<FileMentionHit[]>([]);
  const [fileMentionFilter, setFileMentionFilter] = useState<{
    scopeKey: string;
    triggerStart: number;
    search: string;
    page: number;
  }>({ scopeKey: '', triggerStart: -1, search: '', page: 0 });

  const chromeText = theme.colors.text;
  const chromeGlass = withAlpha(theme.colors.text, appChrome.opacity.chromeControl);

  const record = useGatewayConnectionStore((state) => state.record);
  const serverCapabilities = useServerCapabilities((state) =>
    record?.serverId
      ? (state.byServer[record.serverId] ?? NO_SERVER_CAPABILITIES)
      : NO_SERVER_CAPABILITIES
  );
  const attachmentUploads = useAttachmentUploads(
    record,
    undefined,
    holdStagedAttachments,
    draftMemory?.attachments
  );
  const pickScope = voiceContext ?? `${sessionId}:${activeAsid ?? 'new'}`;
  const addPickedFiles = attachmentUploads.addFiles;
  useEffect(() => {
    const take = () => {
      const files = takeOrphanedPick(pickScope);
      if (!files) return;
      console.warn('[attachments] picked files handed to the rebuilt composer', files.length);
      addPickedFiles(files);
    };
    take();
    return onOrphanedPick(take);
  }, [pickScope, addPickedFiles]);
  const { clearAttachments } = attachmentUploads;
  const submittingAttachments = Boolean(sending && pendingAttachmentSend);
  // Only staged files belong in the composer. An ACK clears them through the
  // owned submission callback; it does not establish a canonical timeline row.
  const visibleAttachments = attachmentUploads.attachments;

  // Staged images page in the lightbox; local PDFs and videos use the file viewer.
  const [previewAttachmentId, setPreviewAttachmentId] = useState<string | null>(null);
  const previewImages = useMemo<PreviewImage[]>(() => {
    const images: PreviewImage[] = [];
    for (const item of visibleAttachments) {
      if (!isImageAttachment(item.mime)) continue;
      if (item.localUri) {
        images.push({ id: item.id, uri: item.localUri });
        continue;
      }
      if (item.asset) {
        const binding = gatewayImageBinding(item.asset, serverCapabilities);
        if (binding) {
          images.push({ ...binding.image, id: item.id });
          continue;
        }
      }
      if (item.remotePath) {
        const upload = uploadNameFromPath(item.remotePath);
        if (!upload) continue;
        const direct = uploadImageSource(upload);
        if (direct) {
          images.push({ id: item.id, uri: direct.uri, headers: direct.headers });
        } else {
          images.push({
            id: item.id,
            uri: '',
            deferred: true,
            resolveSource: (signal) => readUploadImageSource(upload, { signal }),
          });
        }
      }
    }
    return images;
  }, [visibleAttachments, serverCapabilities]);
  const previewAttachment = visibleAttachments.find((item) => item.id === previewAttachmentId);
  const previewFile =
    assetFromLocalVideo(previewAttachment) ?? assetFromLocalPdf(previewAttachment);
  const previewIndex = previewAttachmentId
    ? previewImages.findIndex((item) => item.id === previewAttachmentId)
    : -1;

  useEffect(() => {
    // A source change discards only this still-locked source's staged files. Its late
    // ACK/error cannot clear a replacement draft or end a newer request. An
    // owned first-session create advances the captured owner and keeps it.
    if (!pendingAttachmentSend || pendingAttachmentSend.request.isCurrent()) return;
    const wasSending = attachmentSendGuard.release(pendingAttachmentSend.token);
    if (wasSending) {
      setPendingAttachmentSend(null);
      setPreviewAttachmentId(null);
      if (wasSending) {
        setSending(false);
        clearAttachments();
      }
    }
  }, [
    draftOwnerKey,
    activeDirectory,
    record,
    pendingAttachmentSend,
    attachmentSendGuard,
    clearAttachments,
  ]);
  useEffect(() => () => attachmentSendGuard.reset(), [attachmentSendGuard]);
  const removeStagedAttachment = (id: string) => {
    if (!attachmentSendGuard.isPending()) attachmentUploads.removeAttachment(id);
  };
  const retryStagedAttachment = (id: string) => {
    if (!attachmentSendGuard.isPending()) attachmentUploads.retryUpload(id);
  };

  /** Only commands reported by the current recipient belong in its slash menu. */
  const serverCommands: PaneSlashCommand[] = useMemo(
    () =>
      commands.map((command) => {
        const key = command.name.replace(/^\//, '');
        const known = agentHostCommandDescription[key];
        return {
          name: command.name.startsWith('/') ? command.name : `/${command.name}`,
          description: known ? _(known) : (command.description ?? command.mode ?? ''),
          argsHint: command.template ? '…' : '',
          source: 'workspace' as const,
        };
      }),
    [commands, _]
  );

  /**
   * `/` is the host's commands. Skills are `$`, for
   * every agent, so a skill the host also lets be typed as `/name` is not
   * listed here a second time; typing it by hand still runs it.
   */
  const slashCatalog = useMemo(() => {
    const seen = new Set<string>();
    const rows = [];
    for (const command of serverCommands) {
      const key = command.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(command);
    }
    return rows;
  }, [serverCommands]);
  const slashTrigger = useMemo(() => slashCommandTrigger(slashCatalog), [slashCatalog]);

  /**
   * The chips row, as a list rather than as ten nested conditions.
   *
   * See `lib/agent-composer-chips.ts`: each chip is there on its own terms,
   * and the row scrolls rather than dropping one to fit.
   */
  const chipIds = useMemo(
    () =>
      new Set(
        composerChipIds({
          canOpenSessions: Boolean(onOpenSessionsSheet),
          canPickMode,
          canOpenModel: Boolean(onOpenModelSheet),
          taskCount: tasks?.length ?? 0,
          canOpenTasks: Boolean(onOpenTasksSheet),
          inboxCount: inbox.length,
          backgroundCount,
          canOpenBackground: Boolean(onOpenBackgroundTray),
          hasContextPill: Boolean(contextPill),
          hasDiffs: Boolean(hasDiffs),
          running,
        })
      ),
    [
      onOpenSessionsSheet,
      canPickMode,
      onOpenModelSheet,
      tasks,
      onOpenTasksSheet,
      inbox.length,
      backgroundCount,
      onOpenBackgroundTray,
      contextPill,
      hasDiffs,
      running,
    ]
  );

  const slashPopup = useComposerPopup({
    draft: text,
    onDraftChange: setText,
    trigger: slashTrigger,
  });
  // Every skill the screen was given, not only the slash menu's subset. An
  // empty list leaves `$` as a plain character.
  const skillTrigger = useMemo(() => skillPopupTrigger(skills ?? []), [skills]);
  const skillPopup = useComposerPopup({
    draft: text,
    onDraftChange: setText,
    trigger: skillTrigger,
  });

  // File mentions (@) trigger
  const effectiveCaret = caret ?? text.length;
  const mentionTrigger = useMemo<FileMentionTrigger | null>(
    () => findFileMentionTrigger(text, effectiveCaret),
    [effectiveCaret, text]
  );
  const mentionQuery = mentionTrigger?.query ?? null;
  const mentionScopeKey = `${sessionId ?? ''}:${activeAsid ?? ''}`;
  const activeFileFilter =
    mentionTrigger !== null &&
    fileMentionFilter.scopeKey === mentionScopeKey &&
    fileMentionFilter.triggerStart === mentionTrigger.start
      ? fileMentionFilter
      : null;
  const mentionFileSearch = activeFileFilter?.search ?? '';
  const mentionFilePage = activeFileFilter?.page ?? 0;
  const effectiveFileQuery =
    mentionQuery === null ? null : mentionFileSearch.trim() || mentionQuery;

  useEffect(() => {
    if (effectiveFileQuery === null || !canMentionFiles) {
      setMentionHits([]);
      return;
    }
    const offset = mentionFilePage * MENTION_PAGE_SIZE;
    const limit = MENTION_PAGE_SIZE + 1;
    let active = true;
    (searchFiles
      ? searchFiles(effectiveFileQuery).then((all) => all.slice(offset, offset + limit))
      : listAgentFiles(sessionId, activeAsid, effectiveFileQuery, limit, offset)
    )
      .then((hits) => {
        if (active) setMentionHits(hits);
      })
      .catch(() => {
        if (active) setMentionHits([]);
      });
    return () => {
      active = false;
    };
  }, [effectiveFileQuery, mentionFilePage, sessionId, activeAsid, canMentionFiles, searchFiles]);
  // Another session or pane searches another workspace: its file hits never
  // stay on screen while this one's are read.
  useEffect(() => {
    setMentionHits([]);
  }, [sessionId, activeAsid, searchFiles]);

  // Which words of the draft are mentions: every computer this composer
  // offers (typed by hand or picked) and the file paths picked in this draft.
  const [fileTokens, setFileTokens] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!text) setFileTokens((current) => (current.length ? [] : current));
  }, [text]);
  const mentionTokens = useMemo<MentionToken[]>(() => {
    const computerSet = new Set(
      (mentionComputers ?? []).map((computer) => `@${computer.name.toLowerCase()}`)
    );
    return [
      ...(mentionComputers ?? []).map((computer) => ({
        text: `@${computer.name}`,
        kind: 'computer' as const,
      })),
      ...(mentionAgents ?? [])
        .filter((agent) => !computerSet.has(`@${agent.id.toLowerCase()}`))
        .map((agent) => ({
          text: `@${agent.id}`,
          kind: 'agent' as const,
        })),
      ...(mentionSessions ?? []).map((session) => ({
        text: `@${session.token}`,
        kind: 'session' as const,
      })),
      ...fileTokens.map((path) => ({ text: path, kind: 'file' as const })),
    ];
  }, [mentionComputers, mentionAgents, mentionSessions, fileTokens]);
  const ranges = useMemo(() => mentionRanges(text, mentionTokens), [text, mentionTokens]);
  // The caret after a pick or an atomic delete, held for exactly the render
  // that shows it (the `useComposerPopup` rule: a permanently controlled
  // selection fights the user on Android).
  const [heldCaret, setHeldCaretState] = useState<{ draft: string; caret: number } | null>(null);
  // The same caret, readable from the native selection callback, which can
  // run before the render that set it (Android reports the old caret first).
  const heldCaretRef = useRef<{ draft: string; caret: number } | null>(null);
  const setHeldCaret = (next: { draft: string; caret: number } | null) => {
    heldCaretRef.current = next;
    setHeldCaretState(next);
  };
  const changeText = (next: string) => {
    const whole = deleteMentionAtomically(text, next, ranges, effectiveCaret);
    if (whole) {
      setText(whole.text);
      setCaret(whole.caret);
      setHeldCaret({ draft: whole.text, caret: whole.caret });
      return;
    }
    setText(next);
  };
  const activePromptSuggestion =
    !disabled &&
    !sending &&
    !interactionBlocked &&
    !fieldBlockedReason &&
    text.length === 0 &&
    attachmentUploads.attachments.length === 0 &&
    trimmedPromptSuggestion
      ? trimmedPromptSuggestion
      : undefined;
  const acceptPromptSuggestion = () => {
    if (!activePromptSuggestion) return;
    setText(activePromptSuggestion);
    setCaret(activePromptSuggestion.length);
    setHeldCaret({ draft: activePromptSuggestion, caret: activePromptSuggestion.length });
    inputRef.current?.focus();
  };
  // Android can apply the new text after the `selection` prop of the same
  // render and leave its own caret; place it once more after the commit.
  useEffect(() => {
    if (!heldCaret || heldCaret.draft !== text) return;
    const place = () => inputRef.current?.setSelection(heldCaret.caret, heldCaret.caret);
    place();
    // Once more after the native text update has landed (a frame later),
    // then let go: the reader's own caret moves are theirs again.
    const timer = setTimeout(() => {
      place();
      heldCaretRef.current = null;
    }, CARET_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [heldCaret, text]);
  const selection =
    heldCaret && heldCaret.draft === text
      ? { start: heldCaret.caret, end: heldCaret.caret }
      : (skillPopup.inputProps.selection ?? slashPopup.inputProps.selection);
  // Span mode starts as soon as a trigger or mention can appear in the
  // draft, so the field switches from `value` to spans on a keystroke rather
  // than in the same commit as a pick -- Android drops the first colouring
  // otherwise.
  const spans =
    /^[@$/]/.test(text) || ranges.length > 0 || (mentionTokens.length > 0 && text.includes('@')) ? (
      <MentionSpans text={text} ranges={ranges} />
    ) : undefined;

  const offeredComputers = useMemo(
    () =>
      mentionTrigger && mentionComputers?.length
        ? orderMentionComputers(mentionComputers, mentionTrigger.query)
        : [],
    [mentionComputers, mentionTrigger]
  );
  const offeredAgents = useMemo(
    () =>
      mentionTrigger && mentionAgents?.length
        ? orderMentionAgents(mentionAgents, mentionTrigger.query)
        : [],
    [mentionAgents, mentionTrigger]
  );
  const offeredSessions = useMemo(
    () =>
      mentionTrigger && mentionSessions?.length
        ? orderMentionSessions(mentionSessions, mentionTrigger.query)
        : [],
    [mentionSessions, mentionTrigger]
  );

  const chooseMention = useCallback(
    (hit: FileMentionHit) => {
      if (!mentionTrigger) return;
      const next = insertFileMention(text, mentionTrigger, hit.path);
      setText(next.text);
      setCaret(next.caret);
      setHeldCaret({ draft: next.text, caret: next.caret });
      setFileTokens((current) => (current.includes(hit.path) ? current : [...current, hit.path]));
      setMentionHits([]);
    },
    [text, mentionTrigger, setText]
  );
  const chooseComputer = (computer: MentionComputer) => {
    if (!mentionTrigger || !computer.reachable) return;
    const next = insertFileMention(text, mentionTrigger, `@${computer.name}`);
    setText(next.text);
    setCaret(next.caret);
    setHeldCaret({ draft: next.text, caret: next.caret });
  };
  const chooseAgent = (agent: MentionAgent) => {
    if (!mentionTrigger) return;
    const next = insertFileMention(text, mentionTrigger, `@${agent.id}`);
    setText(next.text);
    setCaret(next.caret);
    setHeldCaret({ draft: next.text, caret: next.caret });
  };
  const chooseSession = (session: MentionSession) => {
    if (!mentionTrigger) return;
    const next = insertFileMention(text, mentionTrigger, `@${session.token}`);
    setText(next.text);
    setCaret(next.caret);
    setHeldCaret({ draft: next.text, caret: next.caret });
  };

  const handleSelectionChange = useCallback(
    (event: TextInputSelectionChangeEvent) => {
      const next = event.nativeEvent.selection.start;
      // A held caret stays until the field reports it: Android applies the
      // new text after the selection of the same commit and moves its own
      // caret, which would otherwise be taken as where the reader put it.
      const held = heldCaretRef.current;
      if (held && next !== held.caret) {
        inputRef.current?.setSelection(held.caret, held.caret);
        return;
      }
      setCaret(next);
      setHeldCaret(null);
      slashPopup.inputProps.onSelectionChange(event);
      skillPopup.inputProps.onSelectionChange(event);
    },
    [slashPopup.inputProps, skillPopup.inputProps]
  );

  const chooseAttachmentSource = useCallback(
    (source: AttachmentSource) => {
      setAttachmentMenuOpen(false);
      if (
        attachmentTargetId !== undefined &&
        useGatewayConnectionStore.getState().record?.serverId !== attachmentTargetId
      )
        return;
      const picker = attachmentUploads.capturePicker();
      if (!picker.isCurrent()) return;
      // The screen can be rebuilt under the system picker (a tablet re-lays
      // out on return); the composer for the same conversation takes the files.
      const scope = pickScope;
      void pickAttachments(source)
        .then((files) => {
          console.warn('[attachments] picker answered', files.length);
          if (!picker.isCurrent()) {
            stashOrphanedPick(scope, files);
            return;
          }
          picker.addFiles(files);
          const cut = takePickTruncationNotice();
          if (cut && picker.isCurrent())
            showToast({ variant: 'warning', title: t`Not every file was added`, message: cut });
        })
        .catch((failure: unknown) => {
          if (!picker.isCurrent()) return;
          showToast({
            variant: 'danger',
            title: t`Could not add a file`,
            message: describePickerFailure(source, failure),
          });
        });
    },
    [attachmentUploads, attachmentTargetId, pickScope, showToast, t]
  );

  const readText = useLatestReader(text);
  useEffect(() => {
    if (injectDraftRef) {
      injectDraftRef.current = (draftText, options) => {
        if (options?.focusOnly) {
          setTimeout(() => inputRef.current?.focus(), 50);
          return true;
        }
        if (options?.expiredQuestionOwner) {
          if (options.expiredQuestionOwner !== draftOwnerKey) return false;
          appendAnswer(draftText);
          return true;
        }
        if (options?.ifEmpty && readText().trim()) return false;
        if (options?.attachments?.length) {
          attachmentUploads.addUploadedFiles(options.attachments);
        }
        setText(draftText);
        setTimeout(() => inputRef.current?.focus(), 50);
        return true;
      };
    }
  }, [injectDraftRef, readText, draftOwnerKey, appendAnswer, setText, attachmentUploads]);

  const clearAcceptedDraft = useCallback(
    (sent: string) => {
      // Acceptance can arrive after navigation unmounted this composer. Persist the
      // clear against the captured session even when React can no longer update it.
      if (draftMemory?.read().trim() === sent) draftMemory.write('');
      setText((current) => (current.trim() === sent ? '' : current));
    },
    [draftMemory, setText]
  );

  const handleSend = useCallback(async () => {
    const trimmed = text.trim();
    const sentAttachmentIds = attachmentUploads.attachments.map((file) => file.id);
    const hasAttachments = attachmentUploads.attachments.length > 0;
    if ((!trimmed && !hasAttachments) || sending || interactionBlocked) return;

    // A slash command is a command. It used to be sent as the literal text it
    // was typed as, and whatever the model made of it was the result.
    if (!hasAttachments) {
      const parsed = readSlashCommand(trimmed, commands, skills);
      if (parsed?.kind === 'server' && onRunCommand) {
        onRunCommand(parsed.name, parsed.args);
        setText('');
        return;
      }
      const skillCall =
        parsed?.kind === 'skill'
          ? { name: parsed.name, args: parsed.args }
          : readSkillInvocation(trimmed, skills);
      if (skillCall && onInvokeSkill) {
        // The draft stays put until the engine has taken it: a skill the
        // gateway refused with the composer already emptied is a line the
        // reader has to remember and retype. `$id` and `$id args` use this
        // same path; `/` still only matches skills the catalog marks slash.
        setSending(true);
        await settleAfter(
          async () => {
            const accepted = await onInvokeSkill(skillCall.name, skillCall.args);
            if (accepted === false) return;
            clearAcceptedDraft(trimmed);
          },
          () => {
            setSending(false);
          }
        );
        return;
      }
    }

    if (!promptAllowed || disabled) return;
    if (hasAttachments && captureAttachmentSend) {
      const token = attachmentSendGuard.acquire();
      if (!token) return;
      const captured = captureAttachmentSend();
      const request = {
        ...captured,
        isCurrent: () => attachmentSendGuard.owns(token) && captured.isCurrent(),
      };
      setPendingAttachmentSend({ request: captured, token, running });
      setSending(true);
      return settleAfter(
        async () => {
          const result = await deliverAgentAttachmentPrompt(
            request,
            trimmed,
            attachmentUploads.awaitUploads,
            () => {
              clearAcceptedDraft(trimmed);
              attachmentUploads.clearAttachments(sentAttachmentIds);
            }
          );
          if (result === 'upload-failed') {
            showToast({
              variant: 'danger',
              title: t`Upload failed`,
              message: t`Please retry or remove failed attachments.`,
            });
          } else if (result === 'obsolete' && attachmentSendGuard.owns(token)) {
            // A late result can beat the source-change effect. The field is
            // still locked by this request, so discard only its old staged files.
            attachmentUploads.clearAttachments(sentAttachmentIds);
            setPreviewAttachmentId(null);
          }
        },
        () => {
          if (attachmentSendGuard.release(token)) {
            setPendingAttachmentSend((previous) => (previous?.token === token ? null : previous));
            setSending(false);
          }
        }
      );
    }
    setSending(true);
    return settleAfter(
      async () => {
        let uploadedFilePaths: string[] = [];
        if (hasAttachments) {
          const paths = await attachmentUploads.awaitUploads();
          if (!paths) {
            showToast({
              variant: 'danger',
              title: t`Upload failed`,
              message: describeBlockedSend(attachmentUploads.attachments),
            });
            return;
          }
          // Switching computers during an upload must not dispatch old host
          // paths to the replacement destination, or silently drop the files.
          if (
            attachmentTargetId !== undefined &&
            (paths.length === 0 ||
              record?.serverId !== attachmentTargetId ||
              useGatewayConnectionStore.getState().record !== record)
          )
            return;
          uploadedFilePaths = paths;
        }
        const accepted = await onSend(
          trimmed,
          uploadedFilePaths.length > 0 ? uploadedFilePaths : undefined
        );
        // `void` from a caller that does not report is taken as accepted, which
        // is the behaviour every other composer in this app has.
        if (accepted === false) return;
        clearAcceptedDraft(trimmed);
        attachmentUploads.clearAttachments(sentAttachmentIds);
      },
      () => {
        setSending(false);
      }
    );
  }, [
    text,
    setText,
    clearAcceptedDraft,
    attachmentUploads,
    attachmentTargetId,
    record,
    sending,
    promptAllowed,
    interactionBlocked,
    disabled,
    onSend,
    captureAttachmentSend,
    attachmentSendGuard,
    setPreviewAttachmentId,
    showToast,
    t,
    running,
    commands,
    skills,
    onRunCommand,
    onInvokeSkill,
  ]);

  useEffect(() => {
    if (!clearDraftRef) return;
    clearDraftRef.current = (sent) => {
      if (readText().trim() !== sent.trim()) return;
      setText('');
      attachmentUploads.clearAttachments();
    };
    return () => {
      clearDraftRef.current = null;
    };
  }, [clearDraftRef, readText, attachmentUploads, setText]);

  /**
   * What can be done to one queued prompt.
   *
   * "Send now" is `steer`: it runs at the next step boundary, in front of
   * everything queued behind it. "Queue" is the way back, and is only offered
   * when the prompt is not already in line -- an option that does nothing is an
   * option the reader has to think about.
   */
  const inboxActions = useCallback(
    (item: InboxItem): AgentActionMenuItem[] => {
      const items: AgentActionMenuItem[] = [];
      if (onSetInboxDelivery && item.delivery !== 'steer') {
        items.push({
          id: 'steer',
          label: t`Send now`,
          Icon: QuickActionIcon,
          onPress: () => {
            setInboxMenuId(null);
            onSetInboxDelivery(item.id, 'steer');
          },
          testID: `agent-composer-inbox-steer-${item.id}`,
        });
      }
      if (onSetInboxDelivery && item.delivery === 'steer') {
        items.push({
          id: 'queue',
          label: t`Queue`,
          Icon: InboxIcon,
          onPress: () => {
            setInboxMenuId(null);
            onSetInboxDelivery(item.id, 'queue');
          },
          testID: `agent-composer-inbox-queue-${item.id}`,
        });
      }
      if (onEditInboxItem) {
        items.push({
          id: 'edit',
          label: t`Edit`,
          Icon: EditIcon,
          onPress: () => {
            setInboxMenuId(null);
            setInboxOpen(false);
            onEditInboxItem(item);
          },
          testID: `agent-composer-inbox-edit-${item.id}`,
        });
      }
      if (onCancelInboxItem) {
        items.push({
          id: 'cancel',
          label: t`Cancel`,
          Icon: DeleteIcon,
          tone: 'danger',
          onPress: () => {
            setInboxMenuId(null);
            onCancelInboxItem(item.id);
          },
          testID: `agent-composer-inbox-drop-${item.id}`,
        });
      }
      return items;
    },
    [onSetInboxDelivery, onEditInboxItem, onCancelInboxItem, t]
  );

  // Resolve available agents (workspace agents + defaults)
  const availableAgents =
    availableAgentsProp && availableAgentsProp.length > 0
      ? availableAgentsProp
      : [
          { id: 'build', name: 'build', description: t`The default agent. Executes tools.` },
          {
            id: 'general',
            name: 'general',
            description: t`General-purpose agent for researching complex tasks.`,
          },
          {
            id: 'explore',
            name: 'explore',
            description: t`Fast agent specialized for exploring codebases.`,
          },
        ];

  const handleSelectSession = useCallback(
    (asid: string) => {
      if (asid !== activeAsid) onSelectSession?.(asid);
    },
    [activeAsid, onSelectSession]
  );

  /**
   * The strip follows the session on screen.
   *
   * Opening a session from the sessions sheet, or a subagent from a child
   * chip, changes which chip is lit -- and on a workspace with more sessions
   * than fit, the lit one was frequently off the right-hand edge, so the strip
   * went on showing a different session than the transcript above it. Each
   * chip reports where it sits; when the active one changes, the strip scrolls
   * it to the left edge.
   */
  const sessionStripRef = useRef<ScrollViewInstance>(null);
  const chipOffsetsRef = useRef<Record<string, { x: number; width: number }>>({});
  const measureChip = useCallback((asid: string, x: number, width: number) => {
    chipOffsetsRef.current[asid] = { x, width };
  }, []);

  useEffect(() => {
    if (!selectedRootAsid) return;
    // One frame after the chips have laid out: a session opened from a sheet
    // arrives with the strip rebuilding under it, and the chip's offset is not
    // known until it has.
    const timer = setTimeout(() => {
      const offset = chipOffsetsRef.current[selectedRootAsid];
      if (!offset) return;
      sessionStripRef.current?.scrollTo({
        x: Math.max(0, offset.x - SESSION_CHIP_REVEAL_MARGIN),
        animated: true,
      });
    }, DURATION.short);
    return () => clearTimeout(timer);
  }, [selectedRootAsid]);

  const { height: keyboardOffset } = useReanimatedKeyboardAnimation();
  const revealProgress = useSharedValue(revealed ? 1 : 0);
  useEffect(() => {
    const target = revealed ? 1 : 0;
    if (revealProgress.get() !== target) revealProgress.set(withTiming(target, timing('micro')));
  }, [revealed, revealProgress]);
  const composerKeyboardStyle = useAnimatedStyle(() => ({
    opacity: revealProgress.get(),
    transform: [
      {
        translateY:
          keyboardOffset.get() +
          (autoHide?.offset.get() ?? 0) +
          (1 - revealProgress.get()) * RISE_DISTANCE,
      },
    ],
  }));
  const underlayStyle = useAnimatedStyle(() => ({
    opacity: revealProgress.get(),
    transform: [
      {
        translateY:
          keyboardOffset.get() +
          (autoHide?.offset.get() ?? 0) +
          (1 - revealProgress.get()) * RISE_DISTANCE,
      },
    ],
  }));

  /**
   * How much room a popup raised from the dock actually has.
   *
   * The dock is pinned to the bottom and slides up with the keyboard, so the
   * space above it is the window minus the keyboard, minus the dock, minus the
   * header the popup must stay clear of. The keyboard's height is read in JS
   * here rather than off the shared value the dock animates with: this is a
   * layout bound, and it only has to be right when the keyboard has settled.
   */
  const { height: windowHeight } = useWindowDimensions();
  const keyboardHeight = useKeyboardState((state) => state.height);
  const safeAreaFoot = keyboardHeight === 0 ? bottomInset : 0;
  // Home floats above the safe area; keep its card padding unchanged when
  // the keyboard closes. Edge-to-edge session fields paint the inset inside.
  const fieldBottomInset = process.env.EXPO_OS === 'ios' && !flushField ? safeAreaFoot : 0;
  const dockFoot =
    flushField && process.env.EXPO_OS === 'ios'
      ? Math.max(safeAreaFoot, outerInsets?.bottom ?? 0)
      : (flushField ? safeAreaFoot : 0) + (outerInsets?.bottom ?? 0);
  const [surfaceHeight, setSurfaceHeight] = useState(0);
  const [surfaceLeft, setSurfaceLeft] = useState(0);
  const [inputRowHeight, setInputRowHeight] = useState(0);
  const [inputRowLeft, setInputRowLeft] = useState(0);
  const [inputRowWidth, setInputRowWidth] = useState(0);
  const [actionRowHeight, setActionRowHeight] = useState(0);
  const commandButtonRef = useRef<ComponentRef<typeof View>>(null);
  const commandDockRef = useRef<ComponentRef<typeof View>>(null);
  const [commandMenuRight, setCommandMenuRight] = useState(0);
  /** The field's left edge in the dock, where the toolbar menus start. */
  const fieldLeft = surfaceLeft + inputRowLeft;
  const [compactionRowHeight, setCompactionRowHeight] = useState(0);
  const compactionClearance = compaction ? compactionRowHeight : 0;
  const decorationHidden =
    hideFieldDecoration ||
    attachmentUploads.attachments.length > 0 ||
    attachmentMenuOpen ||
    commandMenuOpen ||
    toolbarMenuOpen ||
    modeMenuOpen ||
    inboxOpen ||
    slashPopup.open ||
    skillPopup.open ||
    Boolean(mentionTrigger);
  // The decoration is absolutely positioned and draws above the session strip,
  // so it reserves no room: the strip stays where the dock's own height puts it,
  // and the artwork simply sits on top of its cards.
  const dockHeight = surfaceHeight + dockFoot;
  // Home paints only the input plate. Its options/notice overlays must not
  // erase the foreground behind their transparent or rounded edges.
  const dockClipHeight = flushField ? inputRowHeight + dockFoot : dockHeight;
  // The status row occupies transcript space, but does not move the material's clip edge.
  const reportDockHeight = useEffectEvent((height: number, clipHeight: number) =>
    onDockHeight?.(height + compactionClearance, clipHeight)
  );
  useEffect(() => {
    if (surfaceHeight > 0) reportDockHeight(dockHeight, dockClipHeight);
  }, [surfaceHeight, dockHeight, dockClipHeight, compactionClearance]);
  const popupMaxHeight = Math.max(
    0,
    windowHeight - keyboardHeight - dockHeight - compactionClearance - topInset - POPUP_HEADER_GAP
  );
  // The compact dock's second line holds the two choices that define a new
  // turn and nothing else; Home has no running turn, queue or diff to show.
  const [segmentMode, segmentModel] = (['mode', 'model'] as const).map(
    (id) => compact && chipIds.has(id)
  );
  const [focused, setFocused] = useState(false);
  const keyboardOpen = keyboardHeight > 0;
  const reportFocus = useEffectEvent((next: boolean) => onFieldFocus?.(next));
  useEffect(() => {
    reportFocus(focused);
  }, [focused]);
  // A dock that goes while focused has lost its focus too.
  useEffect(() => () => reportFocus(false), []);
  useEffect(() => {
    autoHide?.setPinned(focused || keyboardOpen || sending || pinDock);
  }, [autoHide, focused, keyboardOpen, sending, pinDock]);
  const segmentRowLead = useSegmentRowLead();
  const segmentHitSlop = useSegmentHitSlop();
  const toggleMode = () => {
    setAttachmentMenuOpen(false);
    setCommandMenuServer(null);
    if (onOpenModeSheet) {
      setModeMenuOpen(false);
      onOpenModeSheet();
    } else {
      // A second press closes the menu it opened.
      setModeMenuOpen((prev) => !prev);
    }
  };
  /** What sits under the field inside the glass. */
  // On iOS the field paints the safe area while its controls stay above it.
  // Account for that inset once, including when the keyboard replaces it.
  const innerBottomPadding = flushField
    ? 0
    : bar
      ? Math.max(theme.spacing.sm, safeAreaFoot) - fieldBottomInset
      : Math.max(10, (process.env.EXPO_OS === 'ios' ? safeAreaFoot : bottomInset) + 6) -
        fieldBottomInset;
  /** From the dock's foot to the field's, which the anchored menu has to clear too. */
  const dockBottomPadding = innerBottomPadding + dockFoot;
  // The dock's padding keeps its popups and notices inside the safe edges. A
  // material dock then reaches back out to the glass and pads its rows in.
  const sideLeft = sideInsets?.left ?? 0;
  const sideRight = sideInsets?.right ?? 0;
  const materialBleed = !flushField && (sideLeft > 0 || sideRight > 0);
  const innerGutter = bar ? bar.inset : COMPOSER_INNER_GUTTER;
  // The session strip and the action row run under the side status bar to the
  // material's edge and rest clear of it.
  const rowBleed = materialBleed ? { left: sideLeft, right: sideRight } : NO_SIDE_INSETS;

  const sessionCommandButton = commandServerId ? (
    <View ref={commandButtonRef} collapsable={false}>
      <PressableScale
        testID="agent-composer-commands"
        accessibilityRole="button"
        accessibilityLabel={t`Command`}
        accessibilityState={{ expanded: commandMenuOpen }}
        onPress={() => {
          closeToolbarMenu();
          setAttachmentMenuOpen(false);
          setModeMenuOpen(false);
          setInboxOpen(false);
          if (commandMenuOpen) {
            setCommandMenuServer(null);
            return;
          }
          // Measure at the tap, after horizontal scrolling has moved the button.
          commandButtonRef.current?.measureInWindow((x, _y, width) => {
            commandDockRef.current?.measureInWindow((dockX, _dockY, dockWidth) => {
              const menuWidth = Math.min(190, inputRowWidth || dockWidth);
              setCommandMenuRight(
                Math.max(
                  8,
                  Math.min(dockWidth - (x + width - dockX), dockWidth - menuWidth - fieldLeft)
                )
              );
              setCommandMenuServer(commandServerId);
            });
          });
        }}
        style={[
          styles.actionBtnWithLabel,
          { borderRadius: profile.chrome.roundControl },
          { backgroundColor: surfaceBackground(chromeGlass) },
        ]}>
        <QuickActionIcon size={14} color={commandMenuOpen ? theme.colors.primary : chromeText} />
        <Text variant="caption" color={chromeText} style={styles.actionBtnLabel}>
          {t`Command`}
        </Text>
      </PressableScale>
    </View>
  ) : null;

  return (
    <>
      {dockUnderlay ? (
        <Animated.View
          pointerEvents={revealed ? 'box-none' : 'none'}
          accessibilityElementsHidden={!revealed}
          importantForAccessibility={revealed ? 'auto' : 'no-hide-descendants'}
          style={[
            styles.dockUnderlay,
            underlayStyle,
            outerInsets && { left: outerInsets.horizontal, right: outerInsets.horizontal },
            { paddingLeft: sideLeft, paddingRight: sideRight },
          ]}>
          {dockUnderlay}
        </Animated.View>
      ) : null}
      <Animated.View
        ref={commandDockRef}
        pointerEvents={revealed ? 'auto' : 'none'}
        accessibilityElementsHidden={!revealed}
        importantForAccessibility={revealed ? 'auto' : 'no-hide-descendants'}
        style={[
          styles.dockOuter,
          composerKeyboardStyle,
          outerInsets && { left: outerInsets.horizontal, right: outerInsets.horizontal },
          { paddingBottom: dockFoot, paddingLeft: sideLeft, paddingRight: sideRight },
        ]}>
        {bar ? null : (
          <EdgeFade edge="bottom" color={theme.colors.background} style={styles.composerFade} />
        )}

        {/*
        Dismiss backdrop for popups.

        It used to be `absoluteFill` inside the dock, which is a strip at the
        bottom of the screen -- so a tap anywhere above the composer went
        straight through to the transcript and the menu stayed open. It reaches
        the top of the window now. It is a touch catcher and nothing else: no
        fill, no dim. The floating card is the menu; a panel drawn around it
        read as a block pasted over the page.
      */}
        {attachmentMenuOpen || modeMenuOpen || inboxOpen ? (
          <Pressable
            testID="agent-composer-popup-scrim"
            style={[styles.backdrop, { top: -windowHeight }]}
            onPress={closePopups}
          />
        ) : null}

        {/*
        Attachment source popup, over the paperclip that opened it.

        It used to sit above the whole dock -- session strip, chips row, input
        -- which on a busy composer put it some five hundred points north of
        the control it belongs to, pointing at nothing. It is anchored to the
        input row's left edge instead, one gap above it, its left edge on the
        field's whatever the dock's own inset (none on Home, a bar's inset or
        the sheet's gutter elsewhere).
      */}
        {attachmentMenuOpen ? (
          <View
            pointerEvents="box-none"
            style={[
              styles.attachmentAnchor,
              { left: fieldLeft, bottom: inputRowHeight + dockBottomPadding + ATTACHMENT_MENU_GAP },
            ]}>
            <AttachmentMenu onSelect={chooseAttachmentSource} textColor={chromeText} />
          </View>
        ) : null}

        {/* What is queued behind the current turn, and a way to take it back */}
        {inboxOpen && inbox.length > 0 ? (
          <Animated.View
            entering={fadeIn('micro')}
            exiting={fadeOut('micro')}
            style={styles.popupWrapper}>
            <GlassChrome
              surface="composer"
              artworkEnabled={false}
              shape="popover"
              style={styles.inboxCard}>
              {/* The strip said nothing about itself: three lines of text over
                the transcript, in the same ink as a sent message, floating
                across the thinking pill. It says what it is. */}
              <View style={styles.inboxHeading}>
                <Text variant="caption" weight="bold" color={theme.colors.textMuted}>
                  {t`Waiting to send`}
                </Text>
              </View>
              {inbox.map((item) => {
                const steering = item.delivery === 'steer';
                const files = inboxItemAttachments(item).map((file, index) => ({
                  ...file,
                  key: `${index}:${file.uri.slice(0, 256)}`,
                }));
                const text = inboxItemText(item);
                const summary =
                  text ||
                  (files.length
                    ? t`${plural(files.length, { one: '# attachment', other: '# attachments' })}`
                    : item.type);
                return (
                  // No exit: the last row leaves with the popover around it.
                  <Animated.View key={item.id} entering={riseIn()} layout={listLayout('short')}>
                    {/* The row is the control: tapping a queued prompt is how its
                      actions are reached, which is the same gesture a session
                      row answers in the sessions sheet. */}
                    <PressableScale
                      testID={`agent-composer-inbox-row-${item.id}`}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: inboxMenuId === item.id }}
                      accessibilityLabel={
                        steering ? t`Sending next: ${summary}` : t`Queued: ${summary}`
                      }
                      onPress={() =>
                        setInboxMenuId((current) => (current === item.id ? null : item.id))
                      }
                      style={[
                        styles.inboxRow,
                        {
                          borderRadius: profile.chrome.control,
                          backgroundColor: surfaceBackground(withAlpha(theme.colors.text, 0.05)),
                        },
                      ]}>
                      <InboxIcon size={13} color={theme.colors.primary} />
                      <View style={styles.inboxBody}>
                        {text || files.length === 0 ? (
                          <Text
                            variant="caption"
                            numberOfLines={2}
                            color={theme.colors.textMuted}
                            style={styles.inboxText}>
                            {text || item.type}
                          </Text>
                        ) : null}
                        <AttachmentThumbnailRow entries={files} />
                      </View>
                      {/* Queued is not sent, and the two used to look identical.
                        Nor is queued the same as steering, which the chip said
                        it was: this is the item's own `delivery`. */}
                      <View
                        style={[
                          styles.queuedChip,
                          { borderRadius: profile.chrome.control },
                          {
                            backgroundColor: surfaceBackground(
                              withAlpha(
                                steering ? theme.colors.warning : theme.colors.primary,
                                0.16
                              )
                            ),
                          },
                        ]}>
                        <Text
                          variant="caption"
                          weight="bold"
                          color={steering ? theme.colors.warning : theme.colors.primary}>
                          {steering ? t`Next` : t`Queued`}
                        </Text>
                      </View>
                      {onCancelInboxItem ? (
                        <PressableScale
                          testID={`agent-composer-inbox-cancel-${item.id}`}
                          accessibilityRole="button"
                          accessibilityLabel={t`Cancel this queued message`}
                          hitSlop={8}
                          onPress={() => onCancelInboxItem(item.id)}
                          style={styles.inboxCancel}>
                          <Text variant="caption" weight="bold" color={theme.colors.danger}>
                            ×
                          </Text>
                        </PressableScale>
                      ) : null}
                    </PressableScale>
                    {inboxMenuId === item.id ? (
                      <AgentActionMenu
                        testID={`agent-composer-inbox-menu-${item.id}`}
                        surface="ground"
                        items={inboxActions(item)}
                      />
                    ) : null}
                  </Animated.View>
                );
              })}
            </GlassChrome>
          </Animated.View>
        ) : null}

        {/* Agent mode popup */}
        {modeMenuOpen ? (
          <View style={styles.popupWrapper}>
            <AgentModeMenu
              agents={availableAgents}
              selectedAgent={selectedAgent}
              onSelectAgent={(agId) => {
                setModeMenuOpen(false);
                onSelectAgentMode?.(agId);
              }}
              textColor={chromeText}
            />
          </View>
        ) : null}

        {/* File mention (@) floating list */}
        {mentionTrigger &&
        (offeredAgents.length > 0 ||
          offeredSessions.length > 0 ||
          offeredComputers.length > 0 ||
          (canMentionFiles &&
            (mentionHits.length > 0 ||
              mentionFileSearch.trim().length > 0 ||
              mentionFilePage > 0))) ? (
          <View
            style={[
              styles.composerFloatingContent,
              (bar || flushField) && { paddingHorizontal: 0 },
            ]}>
            <FileMentionPanel
              hits={canMentionFiles ? mentionHits.slice(0, MENTION_PAGE_SIZE) : []}
              hasMoreFiles={canMentionFiles && mentionHits.length > MENTION_PAGE_SIZE}
              canSearchFiles={canMentionFiles}
              fileSearchQuery={mentionFileSearch}
              onChangeFileSearchQuery={(nextQuery) => {
                setFileMentionFilter({
                  scopeKey: mentionScopeKey,
                  triggerStart: mentionTrigger.start,
                  search: nextQuery,
                  page: 0,
                });
              }}
              filePage={mentionFilePage}
              onChangeFilePage={(nextPage) => {
                setFileMentionFilter({
                  scopeKey: mentionScopeKey,
                  triggerStart: mentionTrigger.start,
                  search: mentionFileSearch,
                  page: Math.max(0, nextPage),
                });
              }}
              agents={offeredAgents}
              onSelectAgent={chooseAgent}
              sessions={offeredSessions}
              onSelectSession={chooseSession}
              computers={offeredComputers}
              onSelectComputer={chooseComputer}
              query={mentionTrigger.query}
              onSelect={chooseMention}
              scope="project"
              maxHeight={popupMaxHeight}
            />
          </View>
        ) : null}

        {/* Slash command and skills (/) floating list */}
        {slashPopup.open ? (
          <View style={styles.composerPopup}>
            <ComposerPopup
              rows={slashPopup.rows}
              onPick={slashPopup.pick}
              maxHeight={popupMaxHeight}
              testIDPrefix="slash-command"
              scope="project"
            />
          </View>
        ) : null}

        {/* Skills ($) floating list. `#` can take this same slot later. */}
        {skillPopup.open ? (
          <View style={styles.composerPopup}>
            <ComposerPopup
              rows={skillPopup.rows}
              onPick={skillPopup.pick}
              maxHeight={popupMaxHeight}
              testIDPrefix="skill"
              scope="project"
            />
          </View>
        ) : null}

        {/* What a staged rollback would take, and the two words that decide it.
          Above the dock, where the reader's hands already are. */}
        {revert && onCommitRevert && onKeepRevert ? (
          <AgentRevertPlate
            messages={revert.messages}
            files={revert.files}
            onCommit={onCommitRevert}
            onKeep={onKeepRevert}
            busy={revertBusy}
          />
        ) : null}

        {/* Real streamed details stay accessible until the completed summary
          lands in the timeline, or the reader dismisses the terminal notice. */}
        <View
          onLayout={(event) => {
            const { height } = event.nativeEvent.layout;
            setCompactionRowHeight(height);
          }}>
          {compaction ? (
            <CompactionPill
              key={compaction.startedSeq}
              activity={compaction}
              {...(onDismissCompaction ? { onDismiss: onDismissCompaction } : {})}
            />
          ) : null}
        </View>

        {/* The wrapper is here to be measured: `GlassChrome` is a material and
          takes no `onLayout` of its own. */}
        <View
          onLayout={(event) => {
            const { height, x } = event.nativeEvent.layout;
            setSurfaceLeft(x);
            setSurfaceHeight(height);
          }}
          // Enclosing bars cast their shadow outside the clipped material.
          // Home's field owns its plate; leave the ornament above it transparent.
          style={[
            bar &&
              !flushField && {
                borderTopLeftRadius: profile.chrome.surface,
                borderTopRightRadius: profile.chrome.surface,
                boxShadow: appChrome.shadow.composerDock,
              },
            materialBleed && { marginLeft: -sideLeft, marginRight: -sideRight },
          ]}>
          <ComposerSurface
            flushField={flushField}
            surface="composer"
            artworkEnabled={false}
            borderless
            shape={flushField ? 'composerField' : bar ? 'none' : 'sheet'}
            style={[
              styles.composerDock,
              bar &&
                !flushField && {
                  borderTopLeftRadius: profile.chrome.surface,
                  borderTopRightRadius: profile.chrome.surface,
                },
            ]}>
            <View
              style={[
                styles.composerInner,
                { paddingBottom: innerBottomPadding },
                // Above row 1, the same step as under the field.
                compact && { paddingTop: theme.spacing.sm },
                bar && { paddingHorizontal: bar.inset },
                materialBleed && {
                  paddingLeft: innerGutter + sideLeft,
                  paddingRight: innerGutter + sideRight,
                },
                flushField && { paddingHorizontal: 0, paddingTop: 0 },
              ]}>
              {accessory}
              {/* Row 1: roots only. Tapping the current root opens its tree. */}
              {sessionStrip.length > 0 ? (
                <ScrollView
                  ref={sessionStripRef}
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={[
                    styles.sessionStripContent,
                    { paddingLeft: rowBleed.left, paddingRight: rowBleed.right },
                  ]}
                  style={[
                    styles.sessionStripViewport,
                    { marginLeft: -rowBleed.left, marginRight: -rowBleed.right },
                  ]}>
                  {/* Keep the direct way back out of the selected subagent. */}
                  {parentSession ? (
                    <PressableScale
                      testID="agent-composer-session-back"
                      onPress={() => onSelectSession?.(parentSession.asid)}
                      accessibilityRole="button"
                      accessibilityLabel={t`Back to the parent session`}
                      style={[
                        styles.backChip,
                        { borderRadius: profile.chrome.navigationPill },
                        {
                          backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                        },
                      ]}>
                      <BackIcon size={13} color={theme.colors.primary} />
                    </PressableScale>
                  ) : null}
                  {sessionStrip.map((node) => (
                    <SessionChip
                      key={node.session.asid}
                      session={node.session}
                      hasChildren={node.hasChildren}
                      active={node.session.asid === selectedRootAsid}
                      current={node.session.asid === activeAsid}
                      lead={
                        sessionLead
                          ? sessionLead(node.session)
                          : node.session.mode || selectedAgent
                            ? modeLabel(node.session.mode || selectedAgent)
                            : undefined
                      }
                      onPress={handleSelectSession}
                      onOpenTree={onOpenSessionTree}
                      onMeasure={measureChip}
                      subtaskActivity={
                        node.session.asid === selectedRootAsid ? rootSubtaskActivity : undefined
                      }
                    />
                  ))}
                </ScrollView>
              ) : null}

              {/* Row 2: Function Keyboard / Toolbar (功能键盘) */}
              {/*
            The row scrolls and always did; nothing said so. The last chip ran
            off the right-hand edge mid-glyph -- `$0.0` for a cost of $0.00 --
            which reads as a clipped layout rather than as more to come. The
            fade says there is more, and the content's own right padding keeps
            the last chip whole under it.
          */}
              {hideParameterRow ? null : compact ? (
                // The quiet line: caption type in the subtle tone, under row 1's
                // body-size primary line, then the compact gap to the field.
                // One step more to the field than between the two text rows:
                // the field is a different thing.
                <View
                  testID="agent-composer-action-row"
                  onLayout={(event) => setActionRowHeight(event.nativeEvent.layout.height)}
                  style={[styles.segmentRow, segmentRowLead, { marginBottom: theme.spacing.sm }]}>
                  {segmentMode ? (
                    <TextSegment
                      testID="agent-composer-mode-btn"
                      hitSlop={segmentHitSlop.next}
                      onPress={toggleMode}
                      accessibilityRole="button"
                      accessibilityLabel={t`Select agent mode`}>
                      <Text
                        variant="caption"
                        numberOfLines={1}
                        color={modeMenuOpen ? theme.colors.primary : theme.colors.textSubtle}>
                        {modeLabel(selectedAgent)}
                      </Text>
                      <DisclosureDownIcon size={QUIET_CHEVRON} color={theme.colors.textSubtle} />
                    </TextSegment>
                  ) : null}
                  {segmentModel ? (
                    <TextSegment
                      testID="agent-composer-model-btn"
                      hitSlop={segmentHitSlop.next}
                      onPress={onOpenModelSheet}
                      accessibilityRole="button"
                      accessibilityLabel={t`Select model: ${modelDisplayName}`}>
                      <Text variant="caption" numberOfLines={1} color={theme.colors.textSubtle}>
                        {segmentMode ? `· ${modelDisplayName}` : modelDisplayName}
                      </Text>
                      <DisclosureDownIcon size={QUIET_CHEVRON} color={theme.colors.textSubtle} />
                    </TextSegment>
                  ) : null}
                  {sessionCommandButton}
                </View>
              ) : (
                <View
                  testID="agent-composer-action-row"
                  onLayout={(event) => setActionRowHeight(event.nativeEvent.layout.height)}
                  style={[
                    styles.actionRowViewport,
                    { marginLeft: -rowBleed.left, marginRight: -rowBleed.right },
                  ]}>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={[
                      styles.actionRowContent,
                      {
                        paddingLeft: rowBleed.left,
                        paddingRight: styles.actionRowContent.paddingRight + rowBleed.right,
                      },
                    ]}
                    style={styles.actionRowScroll}>
                    {/* All-sessions button (icon only) */}
                    {chipIds.has('sessions') ? (
                      <SessionAgentButton
                        agentKind={agentKind}
                        running={running}
                        chromeGlass={chromeGlass}
                        chromeText={chromeText}
                        onPress={onOpenSessionsSheet}
                      />
                    ) : null}

                    {/* Quick Agent Mode Popover Button */}
                    {chipIds.has('mode') ? (
                      <PressableScale
                        testID="agent-composer-mode-btn"
                        onPress={toggleMode}
                        accessibilityRole="button"
                        accessibilityLabel={t`Select agent mode`}
                        style={[
                          styles.actionBtnWithLabel,
                          { borderRadius: profile.chrome.roundControl },
                          // Keep chip geometry stable; the material and label carry its state.
                          {
                            borderWidth: 1,
                            borderColor: 'transparent',
                          },
                          { backgroundColor: surfaceBackground(chromeGlass) },
                        ]}>
                        <Text
                          variant="caption"
                          color={theme.colors.text}
                          style={styles.actionBtnLabel}>
                          {modeLabel(selectedAgent)}
                        </Text>
                        <DisclosureDownIcon size={12} color={theme.colors.textMuted} />
                      </PressableScale>
                    ) : null}

                    {/* Quick Model Selector Button */}
                    {chipIds.has('model') ? (
                      <PressableScale
                        testID="agent-composer-model-btn"
                        onPress={onOpenModelSheet}
                        accessibilityRole="button"
                        accessibilityLabel={t`Select model: ${modelDisplayName}`}
                        style={[
                          styles.actionBtnWithLabel,
                          { borderRadius: profile.chrome.roundControl },
                          { backgroundColor: surfaceBackground(chromeGlass) },
                        ]}>
                        <Text
                          variant="caption"
                          color={theme.colors.text}
                          style={styles.actionBtnLabel}>
                          {modelDisplayName}
                        </Text>
                        <DisclosureDownIcon size={12} color={theme.colors.textMuted} />
                      </PressableScale>
                    ) : null}

                    {/* The queue, as the gateway last stated it */}
                    {chipIds.has('inbox') ? (
                      <PressableScale
                        testID="agent-composer-inbox-pill"
                        onPress={() => {
                          setCommandMenuServer(null);
                          setInboxOpen((open) => !open);
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: inboxOpen }}
                        accessibilityLabel={t`${inbox.length} queued`}
                        style={[
                          styles.actionBtnWithLabel,
                          { borderRadius: profile.chrome.roundControl },
                          {
                            backgroundColor: surfaceBackground(
                              withAlpha(theme.colors.primary, 0.18)
                            ),
                          },
                        ]}>
                        <InboxIcon size={13} color={theme.colors.primary} />
                        <Text
                          variant="caption"
                          weight="bold"
                          color={theme.colors.primary}
                          style={styles.actionBtnLabel}>
                          {inbox.length}
                        </Text>
                      </PressableScale>
                    ) : null}

                    {/* What is still running after the agent moved on */}
                    {chipIds.has('background') ? (
                      <PressableScale
                        testID="agent-composer-background-pill"
                        onPress={onOpenBackgroundTray}
                        accessibilityRole="button"
                        accessibilityLabel={t`${backgroundCount} running in the background`}
                        style={[
                          styles.actionBtnWithLabel,
                          { borderRadius: profile.chrome.roundControl },
                          {
                            backgroundColor: surfaceBackground(
                              withAlpha(theme.colors.warning, 0.18)
                            ),
                          },
                        ]}>
                        <TerminalIcon size={13} color={theme.colors.warning} />
                        <Text
                          variant="caption"
                          weight="bold"
                          color={theme.colors.warning}
                          style={styles.actionBtnLabel}>
                          {backgroundCount}
                        </Text>
                      </PressableScale>
                    ) : null}

                    {/* OpenCode Tasks Button */}
                    {chipIds.has('tasks') ? (
                      <PressableScale
                        testID="agent-composer-tasks-btn"
                        onPress={onOpenTasksSheet}
                        accessibilityRole="button"
                        accessibilityLabel={t`Tasks progress`}
                        style={[
                          styles.actionBtnWithLabel,
                          { borderRadius: profile.chrome.roundControl },
                          { backgroundColor: surfaceBackground(chromeGlass) },
                        ]}>
                        <TaskIcon
                          size={14}
                          color={
                            tasks && tasks.length > 0 && tasks.every((t) => t.done)
                              ? theme.colors.success
                              : theme.colors.primary
                          }
                        />
                        <Text
                          variant="caption"
                          color={theme.colors.text}
                          style={styles.actionBtnLabel}>
                          {tasks && tasks.length > 0
                            ? t`Tasks (${tasks.filter((t) => t.done).length}/${tasks.length})`
                            : t`Tasks`}
                        </Text>
                        <DisclosureDownIcon size={12} color={theme.colors.textMuted} />
                      </PressableScale>
                    ) : null}

                    {/* Context window, token spend and cost, in one pill */}
                    {chipIds.has('context') && contextPill ? (
                      <PressableScale
                        testID="agent-composer-tokens-pill"
                        onPress={() => {
                          if (onPressTokens) {
                            onPressTokens();
                          } else if (tokens) {
                            showToast({
                              variant: 'info',
                              title: t`Session Tokens`,
                              message: `Input: ${tokens.input.toLocaleString()} • Output: ${tokens.output.toLocaleString()}${tokens.reasoning ? ` • Reasoning: ${tokens.reasoning.toLocaleString()}` : ''}`,
                            });
                          }
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={
                          contextPill.source === 'unknown'
                            ? t`Context`
                            : contextPill.source === 'session'
                              ? `${contextPill.label}. ${t`Context`}: ${t`Not available`}`
                              : contextPill.ratio === null
                                ? t`Tokens usage and cost`
                                : t`Context ${Math.round(contextPill.ratio * 100)}% full`
                        }
                        style={[
                          styles.actionBtnWithLabel,
                          { borderRadius: profile.chrome.roundControl },
                          { backgroundColor: surfaceBackground(chromeGlass) },
                        ]}>
                        <ProcessorIcon size={13} color={chromeText} />
                        <Text
                          variant="caption"
                          color={theme.colors.textMuted}
                          style={styles.actionBtnLabel}>
                          {contextPill.label}
                        </Text>
                        {/* A gauge only when the engine stated a window to measure. */}
                        {contextPill.ratio !== null ? (
                          <View
                            style={[
                              styles.contextTrack,
                              { backgroundColor: withAlpha(theme.colors.text, 0.12) },
                            ]}>
                            <View
                              style={[
                                styles.contextFill,
                                {
                                  width: `${Math.max(3, Math.round(contextPill.ratio * 100))}%`,
                                  backgroundColor:
                                    contextPill.ratio > 0.9
                                      ? theme.colors.danger
                                      : contextPill.ratio > 0.7
                                        ? theme.colors.warning
                                        : theme.colors.primary,
                                },
                              ]}
                            />
                          </View>
                        ) : null}
                        <DisclosureDownIcon size={12} color={theme.colors.textMuted} />
                      </PressableScale>
                    ) : null}

                    {/* Changes stay independent of the context pill. */}
                    {chipIds.has('diff') ? (
                      <PressableScale
                        onPress={onOpenDiffSheet}
                        accessibilityRole="button"
                        accessibilityLabel={t`View file changes`}
                        style={[
                          styles.actionBtn,
                          { borderRadius: profile.chrome.roundControl },
                          {
                            backgroundColor: surfaceBackground(
                              withAlpha(theme.colors.primary, 0.18)
                            ),
                          },
                        ]}>
                        <CompareIcon size={15} color={theme.colors.primary} />
                        <View
                          style={[styles.diffIndicator, { backgroundColor: theme.colors.primary }]}
                        />
                      </PressableScale>
                    ) : null}

                    {sessionCommandButton}
                    {/* YOLO mode: the pack's warning tone on the icon and label only. */}
                    {onTurnOffYolo ? (
                      <PressableScale
                        testID="agent-yolo-indicator"
                        onPress={onTurnOffYolo}
                        accessibilityRole="button"
                        accessibilityLabel={t`YOLO mode is on — tap to turn it off`}
                        style={[
                          styles.actionBtnWithLabel,
                          { borderRadius: profile.chrome.roundControl },
                          { backgroundColor: surfaceBackground(chromeGlass) },
                        ]}>
                        <TrustWarningIcon size={14} color={theme.colors.warning} />
                        <Text
                          variant="caption"
                          color={theme.colors.warning}
                          numberOfLines={1}
                          style={styles.actionBtnLabel}>
                          <Trans>YOLO mode</Trans>
                        </Text>
                      </PressableScale>
                    ) : null}
                    {chipIds.has('stop') ? (
                      <PressableScale
                        onPress={onAbort}
                        accessibilityRole="button"
                        accessibilityLabel={t`Stop agent execution`}
                        style={[
                          styles.actionBtnWithLabel,
                          { borderRadius: profile.chrome.roundControl },
                          styles.stopActionBtn,
                          { backgroundColor: theme.colors.danger },
                        ]}>
                        <StopIcon size={12} color={theme.colors.onPrimary} />
                        <Text
                          variant="caption"
                          color={theme.colors.onPrimary}
                          style={styles.actionBtnLabel}>
                          <Trans>Stop</Trans>
                        </Text>
                      </PressableScale>
                    ) : null}
                  </ScrollView>
                </View>
              )}

              {/* Attachment staged preview strip */}
              {visibleAttachments.length > 0 ? (
                // No exit: sending swaps this for the submission line and a
                // refused send brings it back within a second; Home's field
                // also restores its artwork under where it was.
                <Animated.View
                  entering={fadeIn('micro')}
                  style={[
                    styles.stripWrapper,
                    flushField && {
                      backgroundColor: surfaceBackground(theme.colors.surface),
                      borderRadius: profile.chrome.noticeBanner,
                    },
                  ]}>
                  <AttachmentStrip
                    previewing={Boolean(previewFile) || previewIndex >= 0}
                    attachments={visibleAttachments}
                    onRemove={removeStagedAttachment}
                    onRetry={retryStagedAttachment}
                    onPreview={setPreviewAttachmentId}
                    textColor={chromeText}
                    readOnly={submittingAttachments}
                  />
                </Animated.View>
              ) : null}

              {/* Submission feedback stays outside the canonical transcript. */}
              {(sending && attachmentUploads.uploading) || submittingAttachments ? (
                <Animated.View
                  testID="agent-composer-attachment-submission"
                  // Up for the length of one send: no exit.
                  entering={fadeIn('micro')}
                  style={[
                    styles.uploadWait,
                    flushField && {
                      backgroundColor: surfaceBackground(theme.colors.surface),
                      borderRadius: profile.chrome.noticeBanner,
                    },
                  ]}>
                  <Spinner size="sm" color={theme.colors.textMuted} />
                  <Text variant="caption" color={theme.colors.textMuted} style={styles.noticeText}>
                    {attachmentUploads.uploading ? (
                      <Trans>Waiting for uploads to finish…</Trans>
                    ) : pendingAttachmentSend?.running ? (
                      <Trans>Submitting follow-up…</Trans>
                    ) : (
                      <Trans>Sending attachment message…</Trans>
                    )}
                  </Text>
                </Animated.View>
              ) : null}

              {/* A turn that cannot take a message says so on the disabled
                  send button only; a caller's reason (a terminal holding the
                  session) is where to go instead, so it stays. */}
              {interactionBlockedReason && !fieldBlockedReason ? (
                <Text variant="caption" color={theme.colors.textMuted}>
                  {interactionBlockedReason}
                </Text>
              ) : null}

              {/* TerminalComposer reused for agent prompt */}
              <View
                onLayout={(event) => {
                  const { height, width, x } = event.nativeEvent.layout;
                  setInputRowHeight(height);
                  setInputRowLeft(x);
                  setInputRowWidth(width);
                }}>
                <TerminalComposer
                  fieldHeader={fieldHeader}
                  fieldBackground={fieldBackground}
                  fieldBackgroundColor={fieldBackgroundColor}
                  fieldBackgroundOutset={fieldBackgroundOutset}
                  fieldDecoration={decorationHidden ? undefined : fieldDecoration}
                  fieldTextTopInset={fieldTextTopInset}
                  fieldBottomInset={fieldBottomInset}
                  fieldShadow={fieldShadow}
                  spans={spans}
                  compact={compact}
                  minLines={fieldLines}
                  voiceContext={voiceContext ?? `${sessionId}:${activeAsid ?? 'new'}`}
                  inputRef={inputRef}
                  leading={
                    canAttach || toolbarLeading ? (
                      <>
                        {canAttach ? (
                          <ComposerAttachmentButton
                            testID="agent-composer-attach"
                            label={
                              attachmentMenuOpen ? t`Close the attachment menu` : t`Attach a file`
                            }
                            expanded={attachmentMenuOpen}
                            disabled={
                              sending ||
                              disabled ||
                              (attachmentTargetId !== undefined &&
                                record?.serverId !== attachmentTargetId)
                            }
                            onPress={() => {
                              closeToolbarMenu();
                              setCommandMenuServer(null);
                              setAttachmentMenuOpen((open) => !open);
                            }}
                            size={16}
                            color={attachmentMenuOpen ? theme.colors.primary : chromeText}
                          />
                        ) : null}
                        {toolbarLeading}
                      </>
                    ) : undefined
                  }
                  inputProps={{
                    value: text,
                    onChangeText: changeText,
                    placeholder: disabled
                      ? agentName
                        ? t`${agentName} is offline`
                        : t`The agent is offline`
                      : (fieldBlockedReason ??
                        activePromptSuggestion ??
                        placeholder ??
                        (slashCatalog.length
                          ? t`Send a message, type / for commands, $ for skills, @ for files`
                          : t`Send a message`)),
                    shortPlaceholder:
                      fieldBlockedReason ??
                      activePromptSuggestion ??
                      (placeholder === '' ? '' : t`Send a message`),
                    accessibilityLabel: inputAccessibilityLabel,
                    editable: !disabled,
                    testID: inputTestID,
                    selection,
                    onSelectionChange: handleSelectionChange,
                    onKeyPress: (event) => {
                      if (
                        !slashPopup.open &&
                        !skillPopup.open &&
                        !mentionTrigger &&
                        activePromptSuggestion &&
                        event.nativeEvent.key === 'Tab'
                      ) {
                        event.preventDefault?.();
                        acceptPromptSuggestion();
                        return;
                      }
                      slashPopup.inputProps.onKeyPress(event);
                      skillPopup.inputProps.onKeyPress(event);
                    },
                    onSubmitEditing: handleSend,
                    onFocus: () => setFocused(true),
                    onBlur: () => setFocused(false),
                    style: { fontFamily: interfaceFontFamily },
                  }}
                  send={
                    activePromptSuggestion
                      ? {
                          mode: 'acceptSuggestion',
                          accessibilityLabel: t`Accept suggestion`,
                          armed: true,
                          sending: false,
                          disabled: false,
                          onPress: acceptPromptSuggestion,
                          ...(sendTestID ? { testID: sendTestID } : {}),
                        }
                      : {
                          accessibilityLabel: interactionBlocked
                            ? (interactionBlockedReason ?? t`Send message`)
                            : !promptAllowed
                              ? t`Waiting for the current turn to end`
                              : t`Send message`,
                          armed:
                            (Boolean(text.trim()) || attachmentUploads.attachments.length > 0) &&
                            !sending &&
                            !disabled &&
                            promptAllowed,
                          sending,
                          disabled:
                            sending ||
                            disabled ||
                            !promptAllowed ||
                            (!text.trim() && attachmentUploads.attachments.length === 0),
                          onPress: handleSend,
                          ...(sendTestID ? { testID: sendTestID } : {}),
                        }
                  }
                />
              </View>
            </View>
          </ComposerSurface>
        </View>
        {previewFile ? (
          <AssetViewer asset={previewFile} onClose={() => setPreviewAttachmentId(null)} />
        ) : null}
        {previewIndex >= 0 ? (
          <ImagePreviewModal
            images={previewImages}
            initialIndex={previewIndex}
            onClose={() => setPreviewAttachmentId(null)}
          />
        ) : null}
      </Animated.View>
      {/* Full-height bounds keep the toolbar popup touchable above the dock on Android. */}
      {commandMenuOpen || toolbarMenuOpen ? (
        <Animated.View
          pointerEvents={revealed ? 'box-none' : 'none'}
          accessibilityElementsHidden={!revealed}
          importantForAccessibility={revealed ? 'auto' : 'no-hide-descendants'}
          style={[
            styles.dockUnderlay,
            underlayStyle,
            outerInsets && { left: outerInsets.horizontal, right: outerInsets.horizontal },
          ]}>
          <Pressable
            testID="agent-composer-popup-scrim"
            style={StyleSheet.absoluteFill}
            onPress={() => {
              setCommandMenuServer(null);
              closeToolbarMenu();
            }}
          />
          {commandMenuOpen && commandServerId ? (
            <View
              pointerEvents="box-none"
              style={[
                styles.attachmentAnchor,
                {
                  right: commandMenuRight,
                  left: fieldLeft,
                  maxWidth: inputRowWidth || undefined,
                  bottom:
                    inputRowHeight +
                    dockBottomPadding +
                    actionRowHeight +
                    styles.actionRowViewport.marginBottom +
                    ATTACHMENT_MENU_GAP,
                },
              ]}>
              <AgentActionMenu
                testID="agent-composer-command-menu"
                style={{ marginHorizontal: 0, alignSelf: 'flex-end', maxWidth: '100%' }}
                error={
                  commandAccess.status === 'offline'
                    ? t`Computer offline`
                    : commandAccess.status === 'unpaired'
                      ? t`This computer is no longer paired.`
                      : commandAccess.status === 'blocked' && commandAccess.reason === 'ssh-tunnel'
                        ? t`The SSH tunnel carries the Gateway's port and no other, so the simulator and the browser cannot be reached from here. Connect over the local network or Tailscale.`
                        : commandAccess.status === 'blocked'
                          ? t`Unavailable`
                          : undefined
                }
                items={[
                  {
                    id: 'web',
                    label: t`Open Web`,
                    Icon: NetworkIcon,
                    disabled: commandAccess.status !== 'ready',
                    onPress: () => {
                      setCommandMenuServer(null);
                      router.push({
                        pathname: '/web-service',
                        params: { serverId: commandServerId },
                      });
                    },
                    testID: 'agent-composer-command-web',
                  },
                  {
                    id: 'simulator',
                    label: t`Open simulator`,
                    Icon: DevicesIcon,
                    onPress: () => {
                      setCommandMenuServer(null);
                      router.push({ pathname: '/simfarm', params: { serverId: commandServerId } });
                    },
                    testID: 'agent-composer-command-simulator',
                  },
                ]}
              />
            </View>
          ) : null}
          {/* The toolbar's other menu (Home's task options), in the same place
          and card. Wider, so a value such as a model and its effort fits on
          its row, but never past the field's right edge; and bounded by the room
          above the keyboard, scrolling inside rather than under the header. */}
          {toolbarMenu && toolbarMenuOpen ? (
            <View
              pointerEvents="box-none"
              style={[
                styles.attachmentAnchor,
                {
                  left: fieldLeft,
                  bottom: inputRowHeight + dockBottomPadding + ATTACHMENT_MENU_GAP,
                },
              ]}>
              <FloatingMenu
                testID={toolbarMenu.testID}
                width={
                  inputRowWidth > 0 ? Math.min(inputRowWidth, TOOLBAR_MENU_MAX_WIDTH) : undefined
                }
                maxHeight={Math.max(POPUP_MIN_HEIGHT, popupMaxHeight - TOOLBAR_MENU_CLEARANCE)}>
                {toolbarMenu.content}
              </FloatingMenu>
            </View>
          ) : null}
        </Animated.View>
      ) : null}
    </>
  );
});

/** Home owns one painted field; session docks retain their enclosing glass material. */
function ComposerSurface({
  flushField,
  children,
  style,
  ...props
}: React.ComponentProps<typeof GlassChrome> & { flushField: boolean }) {
  if (!flushField)
    return (
      <GlassChrome {...props} style={style}>
        {children}
      </GlassChrome>
    );
  return <View style={[style, styles.flushSurface]}>{children}</View>;
}

/** The least room a popup is given, even on a short window with the keyboard up. */
const POPUP_MIN_HEIGHT = 120;

/** The clearance a popup keeps below the header it must not reach. */
const POPUP_HEADER_GAP = 16;

/** Between the paperclip's row and the menu it opens. */
const ATTACHMENT_MENU_GAP = 8;

/** The toolbar menu's widest; narrower docks take their width less the gutters. */
const TOOLBAR_MENU_MAX_WIDTH = 360;

/** The card's own padding, margin and anchor gap, out of the popup room. */
const TOOLBAR_MENU_CLEARANCE = 24;

/** How wide the chips row's right-hand fade is, and its content's right padding. */

/** How much of the strip stays visible to the left of the chip brought into view. */
const SESSION_CHIP_REVEAL_MARGIN = 24;

/** How long after a programmatic edit the native field has applied it. */
const CARET_SETTLE_MS = 50;

/** A chevron at the caption line's size: about its cap height, as 12 is to body text. */
const QUIET_CHEVRON = AGENT_TYPE.meta.size - 2;

/** The session dock's rows, from the material's edges (or the safe ones). */
const COMPOSER_INNER_GUTTER = 12;

const EMPTY_STRIP: readonly SessionNode[] = Object.freeze([]);
const EMPTY_COMMANDS: readonly CommandInfo[] = Object.freeze([]);
const EMPTY_INBOX: readonly InboxItem[] = Object.freeze([]);

const styles = StyleSheet.create({
  flushSurface: {
    overflow: 'visible',
  },
  dockOuter: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 50,
  },
  dockUnderlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 50,
  },
  composerFade: {
    position: 'absolute',
    top: -36,
    left: 0,
    right: 0,
    height: 48,
    pointerEvents: 'none',
  },
  composerDock: {
    // The dock is a sheet-shaped edge over the timeline, so it takes the
    // sheet's profile corner rather than a number of its own.
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  segmentRow: { minWidth: 0, flexDirection: 'row', alignItems: 'center' },
  composerInner: {
    paddingHorizontal: COMPOSER_INNER_GUTTER,
    paddingTop: 8,
  },
  backdrop: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  // `left` is the measured field edge, set at render time.
  attachmentAnchor: {
    position: 'absolute',
    zIndex: 2,
  },
  popupWrapper: {
    paddingHorizontal: 12,
    marginBottom: 6,
  },
  composerFloatingContent: {
    width: '100%',
    paddingHorizontal: 12,
    marginBottom: 6,
  },
  composerPopup: {
    width: '100%',
    paddingHorizontal: 12,
    marginBottom: 6,
  },
  stripWrapper: {
    marginBottom: 6,
  },
  uploadWait: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
    paddingHorizontal: 6,
    marginBottom: 4,
  },
  noticeText: {
    flex: 1,
    minWidth: 0,
  },
  sessionStripViewport: {
    marginBottom: 6,
  },
  sessionStripContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 2,
  },
  sessionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    /**
     * No width cap, by the owner's call: a chip is as wide as its title.
     *
     * The strip is a horizontal `ScrollView`, so a long title costs a swipe.
     * An ellipsis cost the reader the end of the title, which is usually the
     * part that tells two sessions apart.
     */
    /**
     * `minHeight`, not `height`.
     *
     * The text inside is vertically centred, so a fixed 32 clips the
     * ascenders of a face whose ascent is taller than the one this was
     * measured against. Every other chip in the app already says `minHeight`
     * -- the assignment bar's, the attachment strip's, the terminal notice's
     * -- and this was the odd one out.
     */
    minHeight: 32,
    paddingHorizontal: 12,
    borderCurve: 'continuous',
  },
  chipRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  backChip: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 32,
    height: 32,
    borderCurve: 'continuous',
  },
  // No `fontWeight` here: the badge asks for its weight through the kit's prop,
  // which the app's font registry caps at semibold. `expo-font` files a reader's
  // face under Typeface.NORMAL alone, so Android rounds 700 and over up to BOLD,
  // finds nothing filed there, and falls back to a system lookup that does not
  // know the family -- the badge would be the one run on the chip set in the
  // platform's face. A style `fontWeight` is applied after the kit's resolved
  // font style, so putting the 700 back here would defeat the cap.
  sessionChipAgentBadge: {
    fontSize: AGENT_TYPE.meta.size,
    // Never shrinks: see `sessionChipTitleSlot`.
    flexShrink: 0,
  },
  sessionChipDot: {
    fontSize: AGENT_TYPE.micro.size,
    opacity: 0.7,
  },
  /**
   * The title, at its own width, always.
   *
   * The owner's rule for a session strip is no ellipsis: the end of a title is
   * usually what tells two sessions of one agent apart, and the strip scrolls,
   * so a long chip costs a swipe and nothing else. Every level from the chip
   * down therefore refuses to shrink. It used to be the opposite -- an unbroken
   * shrink path, so that a width cap could ellipsise the title -- and with the
   * cap gone that path still ellipsised whenever the strip itself was narrower
   * than one chip.
   */
  sessionChipTitleSlot: {
    flexShrink: 0,
  },
  sessionChipTitle: {
    fontSize: AGENT_TYPE.meta.size,
    fontWeight: '500',
    flexShrink: 0,
  },
  actionRowViewport: {
    marginBottom: 8,
  },
  actionRowScroll: {
    overflow: 'visible',
  },
  actionRowContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 2,
    paddingRight: 8,
  },
  actionBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 36,
    height: 36,
    borderCurve: 'continuous',
    position: 'relative',
  },
  actionBtnWithLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    // `minHeight` for the reason the session chip above gives: a fixed height
    // around centred text clips a taller face's ascenders.
    minHeight: 36,
    paddingHorizontal: 12,
    borderCurve: 'continuous',
  },
  actionBtnLabel: {
    fontSize: AGENT_TYPE.meta.size,
    fontWeight: '600',
  },
  stopActionBtn: {
    paddingHorizontal: 10,
  },
  inboxCard: {
    borderCurve: 'continuous',
    overflow: 'hidden',
    paddingVertical: 4,
  },
  inboxHeading: {
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 4,
  },
  inboxRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 8,
    marginVertical: 3,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderCurve: 'continuous',
  },
  queuedChip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderCurve: 'continuous',
  },
  inboxBody: {
    flex: 1,
    minWidth: 0,
    gap: 6,
  },
  inboxText: {
    fontSize: AGENT_TYPE.meta.size,
  },
  inboxCancel: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contextTrack: {
    width: 26,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  contextFill: {
    height: '100%',
    borderRadius: 2,
  },
  diffIndicator: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
});
