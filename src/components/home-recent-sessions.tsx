import { HomeSessionGroups } from '@/components/home-session-groups';
import { isAssignedBot } from '@/lib/agent-task-sessions';
import { useLingui as useLinguiRuntime } from '@lingui/react';
import { useLingui } from '@lingui/react/macro';
import { useThemeTokens, PressableScale, Text, TextField } from '@osuki-dev/ui';
import { NextIcon, DeleteIcon, CloseIcon, MessageSendIcon, SearchIcon } from '@/icons';
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  AppState,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { LegendList, type LegendListRenderItemProps } from '@legendapp/list/react-native';

import { AgentMark } from '@/components/agent-mark';
import { AgentActionMenu, type AgentActionMenuItem } from '@/components/agent-action-menu';
import { HomeFoldLink } from '@/components/home-fold-link';
import { SessionContentSearch } from '@/components/session-content-results';
import { SESSION_SEARCH_CAPABILITY, type ServerSessionSearchHit } from '@/lib/session-search';
import { useSessionReveal } from '@/stores/session-reveal';
import { ThemeIcon } from '@/components/theme-icon';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import { useLatestReader, useStableHandler } from '@/hooks/use-render-refs';
import { useMinuteNow } from '@/hooks/use-minute-now';
import {
  HOME_CONTINUE_REFRESH_MS,
  refreshHomeContinue,
  refreshHomeGateways,
  homeAgentSessionsListPath,
} from '@/lib/home-continue-refresh';
import {
  endHomeRefresh,
  homeRefreshAttempt,
  homeRefreshDue,
  onHomeRefreshRetry,
  retryHomeRefresh,
  startHomeRefresh,
  forgetHomeRefresh,
} from '@/lib/home-refresh-schedule';
import { onNetworkChange } from '@/lib/network-events';
import { snapshotServesAgents } from '@/lib/session-snapshot';
import { useServerCapabilities } from '@/stores/server-capabilities';
import { useServerChannels } from '@/stores/server-channels';
import { useAppActive } from '@/hooks/use-app-active';
import {
  deleteGatewayRecordJson,
  loadRecordSessions,
  readGatewayRecordJson,
} from '@/lib/gateway-client';
import { resolveSessionId, sessionChoices, type SessionChoice } from '@/lib/session-switcher';
import { useServerSession } from '@/stores/server-session';
import { isDemoRecord } from '@/lib/demo-gateway';
import type { GatewayRecord } from '@/lib/gateway-storage';
import type { HomeCommand } from '@/lib/home-commands';
import { findAgent } from '@/lib/agent-discovery';
import { agentDisplayName } from '@/lib/home-launch-model';
import { useAgents } from '@/stores/agents';
import { useHomeAgentSessions } from '@/stores/home-agent-sessions';
import { useHomeThreads } from '@/stores/home-thread';
import { useHomeAttention } from '@/stores/home-attention';
import { taskAttentionView } from '@/lib/task-attention';
import {
  agentSessionStatusPresentation,
  homeContinueCommand,
  homeContinueEntries,
  homeContinueKind,
  homeContinueObservationNow,
  type HomeContinueObservation,
  type HomeContinueObservationView,
  homeContinueTarget,
  shouldShowHomeContinueOverflow,
  HOME_CONTINUE_INITIAL_LIMIT,
  type HomeContinueEntry,
} from '@/lib/home-continue';
import { agentSessionStatusWord, agentStatusWord, taskStateWord } from '@/i18n/labels';
import { rowStatusTask } from '@/lib/home-in-progress';
import { useHomeTasksStore as useServerTasksStore } from '@/stores/home-tasks';
import { agentBrandName, agentStatusTone, isLaunchCommandTitle } from '@/lib/herdr-entity';
import {
  paneLedgerTask,
  sessionLedgerTask,
  sessionRowTitle,
  taskRowTitle,
  taskRowVisual,
} from '@/lib/home-computer-cards';
import type { ActiveServerConnection, ServerReachability } from '@/lib/server-reachability';
import { selectServerAgentsContent, useServerAgents } from '@/stores/server-agents';
import { useAppSettings } from '@/stores/app-settings';
import type { SshHostRecord } from '@/lib/ssh-hosts';
import { useHomeRecentsStore } from '@/stores/home-recents';
import {
  freshHomeOverview,
  publishHomeOverview,
  settleGoneSessions,
} from '@/lib/home-overview-sync';
import { useGoneAgentSessions } from '@/stores/gone-agent-sessions';
import { useGatewayConnectionStore } from '@/stores/gateway-connection';
import { homeTargetAgentId } from '@/lib/home-recents';
import {
  deleteHomeSession,
  homeSessionDeleteTarget,
  AGENT_SESSION_DELETE_SCOPED_CAPABILITY,
  type HomeDeletableTarget,
} from '@/lib/home-session-delete';
import { sessionDeleteFailureMessage } from '@/lib/session-delete-failure';
import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { settleAfter } from '@/lib/compiler-safe-control-flow';
import { homeProviderTextColor, searchedHomeContinueEntries } from '@/lib/home-continue-search';
import { COMPUTER_SESSIONS_SHOWN } from '@/lib/home-computer-sessions';
import { heldOrder } from '@/lib/home-sort-hold';
import { sortHoldTouches, useHomeSortHold } from '@/stores/home-sort-hold';
import { useFrozenValue } from '@/hooks/use-frozen-value';
import {
  homeContinueComputerLabel,
  homeContinueMetaChars,
  homeContinueMetaParts,
  homePathLabel,
  META_SEPARATOR,
  terminalRowPath,
  terminalRowTitle,
} from '@/lib/home-continue-row';

/**
 * The Herdr sessions each computer offered, so a Continue pass does not read
 * `/api/sessions` again every time. Refreshed every few minutes, and dropped
 * when a pass against that computer fails.
 */
const SESSION_CHOICES_TTL_MS = 5 * 60_000;
const sessionChoicesByServer = new Map<string, { choices: SessionChoice[]; atMs: number }>();

async function homeSessionChoices(record: GatewayRecord): Promise<SessionChoice[]> {
  const nowMs = Date.now();
  const cached = sessionChoicesByServer.get(record.serverId);
  if (cached && nowMs - cached.atMs < SESSION_CHOICES_TTL_MS) return cached.choices;
  const inventory = await loadRecordSessions(record);
  const connected = sessionChoices(inventory.sessions);
  const choices = connected.length ? connected : sessionChoices(inventory.sessions, true);
  sessionChoicesByServer.set(record.serverId, { choices, atMs: nowMs });
  return choices;
}

function forgetHomeSessionChoices(serverId: string): void {
  sessionChoicesByServer.delete(serverId);
}

export function HomeContinueSearch({
  query,
  onChange,
  inCard = false,
  testID = 'home-continue-search',
}: {
  query: string;
  onChange: (query: string) => void;
  /** Inside a computer's card: outlined on the card's own fill, scoped to that computer. */
  inCard?: boolean;
  testID?: string;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const background = useSurfaceBackground();
  const label = inCard ? t`Search this computer’s sessions` : t`Search sessions`;
  return (
    <View
      style={[
        styles.search,
        inCard
          ? {
              borderColor: theme.colors.border,
              borderWidth: StyleSheet.hairlineWidth,
              borderRadius: profile.chrome.control,
              minHeight: 40,
            }
          : {
              // The same fill as the sessions card around it.
              backgroundColor: background(theme.colors.surface),
              borderColor: theme.colors.border,
              borderRadius: profile.chrome.surface,
            },
      ]}>
      {inCard ? <SearchIcon size={16} color={theme.colors.textMuted} /> : null}
      <TextField
        testID={testID}
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={theme.colors.textMuted}
        value={query}
        onChangeText={onChange}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        underlineColorAndroid="transparent"
        style={[styles.searchInput, { color: theme.colors.text }]}
      />
      {query.length ? (
        <PressableScale
          testID={`${testID}-clear`}
          accessibilityRole="button"
          accessibilityLabel={t`Clear session search`}
          onPress={() => onChange('')}
          style={styles.searchClear}>
          <CloseIcon size={16} color={theme.colors.textMuted} />
        </PressableScale>
      ) : null}
    </View>
  );
}

/** Keep discovery active even when the empty section is omitted from the layout. */
export function useHomeRecentEntries({
  servers,
  hosts,
  reachabilityByServer,
  activeConnection,
  selectedServerId,
  connectionShortcutsElsewhere = false,
}: {
  servers: readonly GatewayRecord[];
  hosts: readonly SshHostRecord[];
  reachabilityByServer: Readonly<Record<string, ServerReachability | undefined>>;
  activeConnection?: ActiveServerConnection;
  selectedServerId?: string;
  connectionShortcutsElsewhere?: boolean;
}) {
  const entries = useHomeRecentsStore((state) => state.entries);
  const taskIndex = useServerTasksStore((state) => state.index);
  const hydrated = useHomeRecentsStore((state) => state.hydrated);
  const goneSessions = useGoneAgentSessions((state) => state.hidden);
  // The dock's conversations are rows before any read names them.
  const threads = useHomeThreads((state) => state.byServer);
  // Rows, not ages: a pass that only re-confirms the panes leaves this alone.
  const snapshots = useServerAgents(selectServerAgentsContent);
  const paneMode = useAppSettings((state) => state.serverCardPanes);
  const targetId = selectedServerId ?? activeConnection?.serverId;
  const agentSessions = useHomeAgentSessions((state) =>
    targetId ? state.byServer[targetId] : undefined
  );
  const appActive = useAppActive();
  const refreshFlight = useRef<Promise<void>>(Promise.resolve());
  // Coming back to the foreground asks the computers that were not answering.
  useEffect(() => {
    if (appActive) retryHomeRefresh();
  }, [appActive]);
  // Read at each tick, not reacted to: a probe landing must not restart the loop.
  const readReachability = useLatestReader(reachabilityByServer);
  // The computer the dock points at, as of the last run: a newly chosen one
  // is read now rather than when its last cadence comes round.
  const refreshTargetRef = useRef<string | undefined>(undefined);
  useFocusEffect(
    useCallback(() => {
      if (!appActive || !hydrated) return;
      if (refreshTargetRef.current !== targetId) {
        refreshTargetRef.current = targetId;
        if (targetId) forgetHomeRefresh(targetId);
      }
      let current = true;
      let pending = false;
      let again = false;
      const isCurrent = () => current && AppState.currentState === 'active';
      const refreshOne = async (record: GatewayRecord): Promise<boolean | undefined> => {
        // A socket snapshot may arrive while this fallback request is in flight.
        const isReadCurrent = () => isCurrent() && !freshHomeOverview(record.serverId);
        // The selected computer's listing does not need the Herdr session,
        // so it goes out beside that lookup rather than after it.
        const agentSessionsList =
          record.serverId === targetId
            ? readGatewayRecordJson(record, homeAgentSessionsListPath())
            : undefined;
        agentSessionsList?.catch(() => undefined);
        const choices = await homeSessionChoices(record);
        if (!isReadCurrent()) return undefined;
        const sessionId = resolveSessionId(
          choices,
          useServerSession.getState().byServer[record.serverId]
        );
        const recent = useHomeRecentsStore.getState();
        const results = await refreshHomeContinue({
          serverId: record.serverId,
          sessionId,
          entries: recent.entries,
          read: (path) => readGatewayRecordJson(record, path),
          isCurrent: isReadCurrent,
          recordPanes: useServerAgents.getState().record,
          observe: recent.observeSession,
          updateTitle: recent.updateTitle,
          repairAgent: recent.repairAgent,
          removeChildRecent: recent.remove,
          // The chosen gateway's own sessions, including ones this
          // device never opened; every other gateway keeps its recents.
          recordAgentSessions:
            record.serverId === targetId ? useHomeAgentSessions.getState().record : undefined,
          previousAgentSessions: useHomeAgentSessions.getState().byServer[record.serverId],
          confirmSessions: settleGoneSessions,
          servesSnapshot: snapshotServesAgents({
            capabilities: useServerCapabilities.getState().byServer[record.serverId],
          }),
          capabilities: useServerCapabilities.getState().byServer[record.serverId],
          agentSessionsList,
        });
        // The panes read failing while the list answered is the session the
        // cached choice names having gone: ask `/api/sessions` again next pass.
        if (results[0]?.status === 'rejected') forgetHomeSessionChoices(record.serverId);
        return results.some((result) => result.status === 'fulfilled');
      };
      const refresh = async (): Promise<void> => {
        if (!isCurrent()) return;
        if (pending) {
          again = true;
          return;
        }
        pending = true;
        // Drain older reads before starting another batch after a focus/target change.
        const flight = refreshFlight.current.then(async () => {
          if (!isCurrent()) return;
          const nowMs = Date.now();
          const sockets = useServerChannels.getState().sockets;
          // Only the computers that are due: an answering one on its cadence,
          // a failing one on its backoff -- unless it was down when it failed
          // and is answering again -- and one known to be down not at all.
          const reachability = readReachability();
          const due = servers.filter((server) => {
            if (publishHomeOverview(server.serverId)) return false;
            if (isDemoRecord(server) || reachability[server.serverId] === 'offline') return false;
            return homeRefreshDue(
              homeRefreshAttempt(server.serverId),
              nowMs,
              sockets[server.serverId] === 'open',
              reachability[server.serverId] === 'live'
            );
          });
          await refreshHomeGateways({
            records: due,
            selectedServerId: targetId,
            isCurrent,
            refresh: async (record) => {
              startHomeRefresh(record.serverId, nowMs);
              const ok = await refreshOne(record).then(
                (answered) => answered,
                () => false
              );
              if (ok === undefined) return;
              if (!ok) forgetHomeSessionChoices(record.serverId);
              endHomeRefresh(record.serverId, ok, readReachability()[record.serverId] === 'live');
            },
          });
        });
        refreshFlight.current = flight;
        return settleAfter(
          async () => {
            await flight;
          },
          () => {
            pending = false;
            if (again) {
              again = false;
              void refresh();
            }
          }
        );
      };
      void refresh();
      const timer = setInterval(() => {
        void refresh();
      }, HOME_CONTINUE_REFRESH_MS);
      const stopRetry = onHomeRefreshRetry(() => {
        void refresh();
      });
      const stopNetwork = onNetworkChange(() => retryHomeRefresh());
      return () => {
        current = false;
        clearInterval(timer);
        stopRetry();
        stopNetwork();
      };
    }, [servers, targetId, hydrated, appActive, readReachability])
  );
  const available = homeContinueEntries({
    serverIds: servers.map((server) => server.serverId),
    hostIds: hosts.map((host) => host.id),
    snapshots,
    recents: entries,
    reachabilityByServer,
    paneMode,
    gatewaySessions: agentSessions,
    goneSessions,
    threads: Object.values(threads),
    connectionShortcutsElsewhere,
  });
  return available.filter((entry) => {
    const target = entry.destination.type !== 'pane' ? entry.destination.target : undefined;
    return (
      target?.kind !== 'agent-session' ||
      !isAssignedBot(taskIndex[target.serverId]?.tasks, target.asid, target.agentId ?? 'opencode')
    );
  });
}

/** Shared Classic pane inventory, ranked by explicit visits without recording synthetic visits. */
export function HomeRecentSessions({
  servers,
  hosts,
  available,
  selectedServerId,
  compact = false,
  limit,
  linkStyle,
  selectedPaneId,
  selectedAsid,
  canReply,
  onReply,
  onOpen,
  query = '',
  pad = false,
  header,
  inCard = false,
  contentSearchScope,
  groupProjects = false,
}: {
  servers: readonly GatewayRecord[];
  hosts: readonly SshHostRecord[];
  available: readonly HomeContinueEntry[];
  selectedServerId?: string;
  compact?: boolean;
  /** Rows shown before the inline expansion toggle; defaults to five. */
  limit?: number;
  /** Overrides the `Sessions (N)` link's box, e.g. to inset it like the rows. */
  linkStyle?: StyleProp<ViewStyle>;
  selectedPaneId?: string;
  selectedAsid?: string;
  /** Whether Home's dock can talk to the row's conversation ("Reply from Home"). */
  canReply?: (entry: HomeContinueEntry) => boolean;
  /** "Reply from Home": the dock's next message goes to the row's conversation. */
  onReply?: (entry: HomeContinueEntry) => void;
  /** Runs the row's Home command; see `homeContinueCommand`. */
  onOpen: (command: HomeCommand) => void;
  query?: string;
  /** Pad keeps the large ordinal; a phone shrinks it so the title has the row. */
  pad?: boolean;
  /** Drawn above the rows. */
  header?: ReactNode;
  /**
   * Inside a computer's card: the rows stand on the card's fill and inset, and
   * the fold reads "All sessions (N)".
   */
  inCard?: boolean;
  /** The computers whose session content a search also asks (`session_search_v1` only). */
  contentSearchScope?: readonly string[];
  groupProjects?: boolean;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const background = useSurfaceBackground();
  const { fontScale } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const [listWidth, setListWidth] = useState(0);
  // What the meta line has across: the row less its padding, ordinal, gaps and arrow.
  const ordinalWidth = compact ? 0 : (pad ? 48 : 30) + 12;
  const metaChars = homeContinueMetaChars(
    listWidth - (inCard ? 0 : 24) - ordinalWidth - 12 - 16,
    theme.typography.caption.fontSize * fontScale
  );
  const discovery = useAgents((state) => state.index.servers);
  const collapsedLimit = limit ?? HOME_CONTINUE_INITIAL_LIMIT;
  const searching = query.trim().length > 0;
  const contentRecords = useContentSearchRecords(servers, contentSearchScope);
  const computerLabels = Object.fromEntries(
    servers.map((server) => [server.serverId, server.label])
  );
  const live = searchedHomeContinueEntries(
    available,
    query,
    expanded,
    collapsedLimit,
    discovery,
    Object.fromEntries(servers.map((server) => [server.serverId, server.label]))
  );
  // Rows re-sort as sessions report activity. While a finger is on the page
  // (Home's sort hold, as for its cards) or a row's menu is open they keep the
  // order the user is looking at, so a long-press cannot land on -- and a menu
  // cannot slide onto -- another session.
  const pageHeld = useHomeSortHold((state) => state.held);
  const [openMenus, setOpenMenus] = useState<readonly string[]>([]);
  const shownKeys = useFrozenValue(
    live.map((entry) => entry.key),
    pageHeld || openMenus.length > 0,
    null
  );
  const displayed = heldOrder(shownKeys, live, (entry) => entry.key);
  const markMenu = useCallback((key: string, open: boolean) => {
    setOpenMenus((keys) => [...keys.filter((menuKey) => menuKey !== key), ...(open ? [key] : [])]);
  }, []);
  return (
    <View testID="home-recent-sessions" style={styles.root}>
      {header}
      <View
        onLayout={(event) => setListWidth(event.nativeEvent.layout.width)}
        // The Pad rail has no Home page around it to report the finger.
        {...sortHoldTouches}
        style={[
          styles.list,
          {
            backgroundColor:
              available.length && !inCard ? background(theme.colors.surface) : 'transparent',
            borderRadius: profile.chrome.surface,
          },
        ]}>
        {groupProjects ? (
          <HomeSessionGroups
            entries={displayed}
            servers={servers}
            searching={searching}
            onOpen={onOpen}
            renderRow={(entry, index) => (
              <RecentSessionRow
                key={entry.key}
                entry={entry}
                number={index + 1}
                compact={compact}
                selectedServerId={selectedServerId}
                selectedPaneId={selectedPaneId}
                selectedAsid={selectedAsid}
                hasSeparator={index < displayed.length - 1}
                servers={servers}
                pad={pad}
                inCard={inCard}
                metaChars={metaChars}
                onOpen={() => onOpen(homeContinueCommand(entry.destination))}
                onReply={onReply && canReply?.(entry) ? () => onReply(entry) : undefined}
                onMenuChange={markMenu}
              />
            )}
          />
        ) : (
          displayed.map((entry, index) => (
            <RecentSessionRow
              key={entry.key}
              entry={entry}
              number={index + 1}
              compact={compact}
              selectedServerId={selectedServerId}
              selectedPaneId={selectedPaneId}
              selectedAsid={selectedAsid}
              hasSeparator={index < displayed.length - 1}
              servers={servers}
              pad={pad}
              inCard={inCard}
              metaChars={metaChars}
              onOpen={() => onOpen(homeContinueCommand(entry.destination))}
              onReply={onReply && canReply?.(entry) ? () => onReply(entry) : undefined}
              onMenuChange={markMenu}
            />
          ))
        )}
      </View>
      {!displayed.length && !(searching && contentRecords.length) ? (
        <Text
          testID="home-continue-no-matches"
          variant="bodySmall"
          color={theme.colors.textMuted}
          style={inCard ? styles.noMatchesInCard : styles.noMatches}>
          {t`No matching sessions`}
        </Text>
      ) : null}
      {searching && contentRecords.length ? (
        <SessionContentSearch
          testID={inCard ? 'home-computer-content-search' : 'home-content-search'}
          records={contentRecords}
          query={query}
          computerLabels={contentRecords.length > 1 ? computerLabels : undefined}
          titleMatches={displayed.length}
          surface={inCard ? 'ground' : 'card'}
          onOpenHit={(hit) => onOpen(openSearchHit(hit))}
        />
      ) : null}
      {!searching && shouldShowHomeContinueOverflow(available, collapsedLimit) ? (
        <HomeFoldLink
          testID="home-recent-sessions-more"
          expanded={expanded}
          label={inCard ? t`All sessions (${available.length})` : undefined}
          onCard={inCard}
          onPress={() => setExpanded(!expanded)}
          style={linkStyle}
        />
      ) : null}
    </View>
  );
}

/** The scoped computers that can search session content, as records. */
function useContentSearchRecords(
  servers: readonly GatewayRecord[],
  scope: readonly string[] | undefined
): GatewayRecord[] {
  // Joined into one string so a capability change elsewhere re-renders nothing.
  const capable = useServerCapabilities((state) =>
    (scope ?? [])
      .filter((serverId) => state.byServer[serverId]?.includes(SESSION_SEARCH_CAPABILITY))
      .join('\n')
  );
  const ids = capable ? capable.split('\n') : [];
  return servers.filter((server) => ids.includes(server.serverId) && !isDemoRecord(server));
}

/** Opens a hit's session, asking it to bring the matching row into view. */
function openSearchHit(hit: ServerSessionSearchHit): HomeCommand {
  useSessionReveal.getState().request({
    serverId: hit.serverId,
    asid: hit.asid,
    itemId: hit.itemId,
    messageId: hit.messageId,
  });
  return {
    type: 'open-agent',
    target: {
      kind: 'agent-session',
      serverId: hit.serverId,
      asid: hit.asid,
      agentId: hit.agentId,
      ...(hit.directory ? { directory: hit.directory } : {}),
    },
  };
}

/**
 * One computer's sessions inside its card: a search over them alone, then the
 * first few (the card's order: needs you, running, most recent) and a fold for
 * the rest. Nothing at all while the computer has no session to list.
 */
/**
 * Every session, virtualized: the Pad rail lists all of them, so rows off
 * screen are not mounted. Header and footer scroll with the list.
 */
export function HomeRecentSessionsList({
  servers,
  available,
  selectedServerId,
  selectedPaneId,
  selectedAsid,
  onOpen,
  header,
  footer,
  contentContainerStyle,
}: {
  servers: readonly GatewayRecord[];
  available: readonly HomeContinueEntry[];
  selectedServerId?: string;
  selectedPaneId?: string;
  selectedAsid?: string;
  onOpen: (command: HomeCommand) => void;
  header?: ReactElement;
  footer?: ReactElement;
  contentContainerStyle?: StyleProp<ViewStyle>;
}) {
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const background = useSurfaceBackground();
  const { fontScale } = useWindowDimensions();
  const [listWidth, setListWidth] = useState(0);
  const metaChars = homeContinueMetaChars(
    listWidth - 24 - 12 - 16,
    theme.typography.caption.fontSize * fontScale
  );
  const pageHeld = useHomeSortHold((state) => state.held);
  const [openMenus, setOpenMenus] = useState<readonly string[]>([]);
  const shownKeys = useFrozenValue(
    available.map((entry) => entry.key),
    pageHeld || openMenus.length > 0,
    null
  );
  const displayed = heldOrder(shownKeys, available, (entry) => entry.key);
  const markMenu = useCallback((key: string, open: boolean) => {
    setOpenMenus((keys) => [...keys.filter((menuKey) => menuKey !== key), ...(open ? [key] : [])]);
  }, []);
  const radius = profile.chrome.surface;
  const last = displayed.length - 1;
  const renderItem = ({ item, index }: LegendListRenderItemProps<HomeContinueEntry>) => (
    <View
      style={{
        backgroundColor: background(theme.colors.surface),
        borderTopLeftRadius: index === 0 ? radius : 0,
        borderTopRightRadius: index === 0 ? radius : 0,
        borderBottomLeftRadius: index === last ? radius : 0,
        borderBottomRightRadius: index === last ? radius : 0,
        overflow: 'hidden',
      }}>
      <RecentSessionRow
        entry={item}
        number={index + 1}
        compact
        selectedServerId={selectedServerId}
        selectedPaneId={selectedPaneId}
        selectedAsid={selectedAsid}
        hasSeparator={index < last}
        servers={servers}
        pad={false}
        inCard={false}
        metaChars={metaChars}
        onOpen={() => onOpen(homeContinueCommand(item.destination))}
        onMenuChange={markMenu}
      />
    </View>
  );
  return (
    <View
      testID="home-recent-sessions"
      style={styles.virtualRoot}
      onLayout={(event) => setListWidth(event.nativeEvent.layout.width)}
      {...sortHoldTouches}>
      <LegendList
        data={displayed}
        keyExtractor={(entry) => entry.key}
        renderItem={renderItem}
        estimatedItemSize={72}
        extraData={[selectedServerId, selectedPaneId, selectedAsid, metaChars, last]}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        contentContainerStyle={contentContainerStyle}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      />
    </View>
  );
}

export function HomeComputerSessions({
  serverId,
  entries,
  ...list
}: {
  serverId: string;
  /** This computer's rows, already in the card's order (`computerSessionEntries`). */
  entries: readonly HomeContinueEntry[];
} & Omit<
  ComponentProps<typeof HomeRecentSessions>,
  'available' | 'query' | 'inCard' | 'compact' | 'limit' | 'header' | 'contentSearchScope'
>) {
  const [query, setQuery] = useState('');
  if (!entries.length) return null;
  return (
    <View testID={`home-computer-sessions-${serverId}`} style={styles.computerSessions}>
      <HomeContinueSearch
        inCard
        testID={`home-computer-search-${serverId}`}
        query={query}
        onChange={setQuery}
      />
      <HomeRecentSessions
        {...list}
        available={entries}
        query={query}
        contentSearchScope={[serverId]}
        inCard
        compact
        limit={COMPUTER_SESSIONS_SHOWN}
      />
    </View>
  );
}

/**
 * A row's observation against the minute clock, with the newest "still the
 * same" its sources hold. Only this row re-renders when a pass re-confirms it.
 */
function useObservationNow(
  observation: HomeContinueObservation | undefined
): HomeContinueObservationView | undefined {
  const nowMs = useMinuteNow();
  const seen = observation?.seen;
  const panesAtMs = useServerAgents((state) =>
    seen?.panesOf ? state.byServer[seen.panesOf]?.checkedAtMs : undefined
  );
  const recentAtMs = useHomeRecentsStore((state) =>
    seen?.recentKey ? state.seenAtMs[seen.recentKey] : undefined
  );
  const listedAtMs = useHomeAgentSessions((state) =>
    seen?.listedBy ? state.seenAtMs[seen.listedBy] : undefined
  );
  if (!observation) return undefined;
  return homeContinueObservationNow(
    observation,
    Math.max(panesAtMs ?? 0, recentAtMs ?? 0, listedAtMs ?? 0),
    nowMs
  );
}

function RecentSessionRow({
  entry,
  number,
  hasSeparator,
  servers,
  compact,
  pad,
  inCard,
  metaChars,
  selectedServerId,
  selectedPaneId,
  selectedAsid,
  onOpen,
  onReply,
  onMenuChange,
}: {
  entry: HomeContinueEntry;
  number: number;
  hasSeparator: boolean;
  servers: readonly GatewayRecord[];
  compact: boolean;
  pad: boolean;
  inCard: boolean;
  metaChars: number;
  selectedServerId?: string;
  selectedPaneId?: string;
  selectedAsid?: string;
  onOpen: () => void;
  /** The menu's "Reply from Home", where the dock can talk to the row. */
  onReply?: () => void;
  /** The row's menu opened or closed; the list holds its order while one is open. */
  onMenuChange: (key: string, open: boolean) => void;
}) {
  const { t } = useLingui();
  const { _ } = useLinguiRuntime();
  const theme = useThemeTokens();
  const background = useSurfaceBackground();
  const [menu, setMenu] = useState<{
    record?: GatewayRecord;
    target?: HomeDeletableTarget;
    canDelete: boolean;
    title: string;
    computer: string;
    provider: string;
  } | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const menuOpen = menu !== null;
  useFocusEffect(
    useCallback(
      () => () => {
        setMenu(null);
        setMenuError(null);
      },
      []
    )
  );
  const rowKey = entry.key;
  // Also on unmount: a row deleted from its own menu must not hold the list.
  useEffect(() => {
    if (!menuOpen) return;
    onMenuChange(rowKey, true);
    return () => onMenuChange(rowKey, false);
  }, [menuOpen, rowKey, onMenuChange]);
  const target = homeContinueTarget(entry.destination);
  const selected =
    target?.kind === 'agent-session'
      ? target.serverId === selectedServerId && target.asid === selectedAsid
      : target?.kind === 'gateway-terminal'
        ? target.serverId === selectedServerId &&
          Boolean(selectedPaneId) &&
          target.paneId === selectedPaneId
        : entry.destination.type === 'pane' &&
          entry.destination.serverId === selectedServerId &&
          Boolean(selectedPaneId) &&
          entry.destination.paneId === selectedPaneId;
  const rowKind = homeContinueKind(entry.destination);
  const serverId =
    entry.destination.type === 'pane'
      ? entry.destination.serverId
      : target?.kind === 'ssh-host'
        ? undefined
        : target?.serverId;
  const computer = homeContinueComputerLabel(servers, serverId);
  const cwd =
    entry.destination.type === 'pane'
      ? entry.destination.cwd
      : target?.kind === 'agent-session'
        ? target.directory
        : undefined;
  // The agent's own name from the last discovery, so a DeepSeek session does
  // not say it is an OpenCode one.
  const mirroredAgents = useAgents((state) =>
    target?.kind === 'agent-session'
      ? state.index.servers[target.serverId]?.agents?.agents
      : undefined
  );
  const agentId = rowKind.kind === 'agent' ? rowKind.agentId : undefined;
  const agentName = agentId ? agentDisplayName(mirroredAgents, agentId) : '';
  const agentKind = agentId ? (findAgent(mirroredAgents, agentId)?.kind ?? agentId) : undefined;
  // A terminal an agent runs in is named by that agent.
  const paneAgentName = entry.agentLabel ? agentBrandName(entry.agentLabel) : undefined;
  const kind =
    rowKind.kind === 'agent'
      ? agentName
      : rowKind.kind === 'terminal'
        ? (paneAgentName ?? t`Terminal`)
        : t`SSH host`;
  const providerInk = agentKind ?? entry.agentLabel;
  const terminal = rowKind.kind === 'terminal';
  // A pane the gateway opened for a ledger task, still named after its launch
  // command, says the task's goal instead.
  const paneGoal = useServerTasksStore((state) => {
    if (entry.destination.type !== 'pane' || !isLaunchCommandTitle(entry.title)) return undefined;
    const task = paneLedgerTask(
      state.index[entry.destination.serverId]?.tasks,
      entry.destination.paneId
    );
    return task ? taskRowTitle(task) : undefined;
  });
  // A session a ledger task runs in says what the task says: its one-line
  // title, as on the card (the newest task, finished too, unless the session
  // was renamed since), and the task's state -- the session's own status lags
  // it (it read "Idle" under a working delegation, "Running" after it ended).
  const task = useServerTasksStore((state) =>
    target?.kind === 'agent-session'
      ? rowStatusTask(
          state.index[target.serverId]?.tasks,
          target.asid,
          entry.observation?.observedAtMs
        )
      : undefined
  );
  const taskTitle = useServerTasksStore((state) => {
    if (target?.kind !== 'agent-session') return undefined;
    const named = sessionLedgerTask(state.index[target.serverId]?.tasks, target.asid);
    return named ? sessionRowTitle(named, { asid: target.asid, title: entry.title }) : undefined;
  });
  const title = paneGoal
    ? paneGoal
    : taskTitle
      ? taskTitle
      : terminal
        ? terminalRowTitle({
            paneTitle: entry.title,
            cwd,
            hasAgent: Boolean(entry.agentLabel),
            agentName: paneAgentName,
          }) || kind
        : entry.title || kind;
  const path = terminal ? terminalRowPath(title, cwd) : cwd ? homePathLabel(cwd) : undefined;
  const observation = useObservationNow(entry.observation);
  const requests = useHomeAttention((state) => state.byTarget);
  const nowMs = useMinuteNow();
  const displayTask =
    task && target?.kind === 'agent-session'
      ? taskAttentionView({ task, serverId: target.serverId, requests, nowMs })
      : undefined;
  const taskState = displayTask?.state;
  const status = taskState ?? observation?.status;
  const sessionStatus =
    !taskState && observation?.kind === 'agent-session' && observation.status
      ? agentSessionStatusPresentation(observation.status)
      : undefined;
  const stateLabel = taskState
    ? _(taskStateWord[taskState])
    : status
      ? sessionStatus
        ? _(agentSessionStatusWord[sessionStatus.word])
        : _(agentStatusWord[status] ?? agentStatusWord.unknown)
      : undefined;
  const statusLabel =
    observation?.kind === 'gateway-agent' && observation.pendingUserInput
      ? [stateLabel, t`Needs your input`].filter(Boolean).join(META_SEPARATOR)
      : stateLabel;
  // The task's tone is the one its card and Needs you row wear.
  const statusTone = displayTask
    ? taskRowVisual(displayTask, { canComplete: false, acknowledged: false }).tone
    : sessionStatus
      ? sessionStatus.tone
      : agentStatusTone(observation?.status);
  const age = observation?.age;
  let seenLabel: string | undefined;
  if (age?.unit === 'now') seenLabel = t`Seen just now`;
  else if (age?.unit === 'minute') {
    // react-doctor-disable-next-line react-hooks-js/todo -- Lingui expands this macro before React Compiler runs.
    seenLabel = t`Seen ${age.value}m ago`;
  } else if (age?.unit === 'hour') {
    // react-doctor-disable-next-line react-hooks-js/todo -- Lingui expands this macro before React Compiler runs.
    seenLabel = t`Seen ${age.value}h ago`;
  } else if (age?.unit === 'day') {
    // react-doctor-disable-next-line react-hooks-js/todo -- Lingui expands this macro before React Compiler runs.
    seenLabel = t`Seen ${age.value}d ago`;
  }
  const meta = homeContinueMetaParts({
    kind,
    computer,
    path,
    status: statusLabel,
    seen: seenLabel,
    maxChars: metaChars,
  });
  const surface = selected ? theme.colors.primarySubtle : theme.colors.surface;
  const toggleMenu = () => {
    if (deletingRef.current) return;
    setMenuError(null);
    if (menu) {
      setMenu(null);
      return;
    }
    const capturedTarget = homeSessionDeleteTarget(entry);
    const record = servers.find((server) => server.serverId === capturedTarget?.serverId);
    const canDelete = Boolean(
      record &&
      (isDemoRecord(record) ||
        useServerCapabilities
          .getState()
          .byServer[record.serverId]?.includes(AGENT_SESSION_DELETE_SCOPED_CAPABILITY))
    );
    setMenu({
      target: capturedTarget,
      canDelete,
      title,
      computer: computer ?? t`Computer`,
      provider: agentName,
      record: record
        ? { ...record, sshTunnel: record.sshTunnel ? { ...record.sshTunnel } : undefined }
        : undefined,
    });
    if (!capturedTarget) {
      setMenuError(
        rowKind.kind === 'agent'
          ? t`Refresh Home to identify this session’s provider before deleting it.`
          : t`Close this terminal on its computer. Safe terminal closing from Home is not supported yet.`
      );
    } else if (!canDelete) {
      setMenuError(
        t`Update Gateway on this computer, then reconnect to enable deleting sessions from Home.`
      );
    }
  };
  const deleteSession = useStableHandler(() => {
    if (deletingRef.current) return;
    const captured = menu;
    if (!captured?.target || !captured.record || isDemoRecord(captured.record)) {
      setMenuError(
        t`Demo sessions cannot be deleted. Open a paired computer to manage its sessions.`
      );
      return;
    }
    const record = captured.record;
    if (
      !useGatewayConnectionStore
        .getState()
        .records.some((saved) => saved.serverId === record.serverId)
    ) {
      setMenuError(t`Pair this computer again before deleting its sessions.`);
      return;
    }
    deletingRef.current = true;
    setDeleting(true);
    setMenuError(null);
    void deleteHomeSession({
      target: captured.target,
      capabilities: useServerCapabilities.getState().byServer[record.serverId],
      remove: (path) => deleteGatewayRecordJson(record, path),
      forget: async (deleted) => {
        useGoneAgentSessions
          .getState()
          .markGone(deleted.serverId, deleted.asid, homeTargetAgentId(deleted));
        const snapshot = useHomeAgentSessions.getState().byServer[deleted.serverId];
        if (snapshot) {
          useHomeAgentSessions.getState().record({
            ...snapshot,
            sessions: snapshot.sessions.filter(
              (session) =>
                session.asid !== deleted.asid || session.agentId !== homeTargetAgentId(deleted)
            ),
          });
        }
        const recent = useHomeRecentsStore
          .getState()
          .entries.find(
            (entry) =>
              entry.target.kind === 'agent-session' &&
              entry.target.serverId === deleted.serverId &&
              entry.target.asid === deleted.asid
          );
        if (
          recent &&
          homeTargetAgentId(recent.target.kind === 'agent-session' ? recent.target : undefined) ===
            homeTargetAgentId(deleted)
        ) {
          await useHomeRecentsStore.getState().remove(deleted);
        }
        forgetHomeSessionChoices(deleted.serverId);
        retryHomeRefresh();
      },
    }).then(
      () => {
        deletingRef.current = false;
        setDeleting(false);
        setMenu(null);
      },
      (failure: unknown) => {
        deletingRef.current = false;
        setDeleting(false);
        setMenuError(sessionDeleteFailureMessage(failure));
      }
    );
  });
  const menuItems: AgentActionMenuItem[] = [];
  if (onReply) {
    menuItems.push({
      id: 'reply',
      label: t`Reply from Home`,
      Icon: MessageSendIcon,
      disabled: deleting,
      onPress: () => {
        setMenu(null);
        onReply();
      },
      testID: 'home-recent-reply',
    });
  }
  if (menu?.canDelete) {
    const { title, provider, computer } = menu;
    menuItems.push({
      id: 'delete',
      label: deleting ? t`Deleting session…` : t`Delete session`,
      Icon: DeleteIcon,
      tone: 'danger',
      disabled: deleting,
      confirm: {
        label: t`Confirm delete`,
        detail: t`“${title}” and its conversation history will be deleted in ${provider} on ${computer}. The service may also delete its subagent sessions. This cannot be undone.`,
        persist: true,
      },
      onPress: deleteSession,
      testID: 'home-recent-delete',
    });
  }
  menuItems.push({
    id: 'close-menu',
    label: t`Close menu`,
    Icon: CloseIcon,
    disabled: deleting,
    onPress: () => setMenu(null),
    testID: 'home-recent-close-menu',
  });
  return (
    <View>
      <PressableScale
        testID={`home-recent-open-${entry.key}`}
        accessibilityRole="button"
        accessibilityLabel={[title, ...meta.map((part) => part.text)].join(', ')}
        accessibilityHint={cwd}
        accessibilityState={{ selected }}
        onPress={() => {
          setMenu(null);
          onOpen();
        }}
        onLongPress={toggleMenu}
        accessibilityActions={[{ name: 'longpress', label: t`Actions` }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === 'longpress') toggleMenu();
        }}
        style={[
          styles.row,
          inCard && styles.cardRow,
          hasSeparator && {
            borderBottomColor: theme.colors.border,
            borderBottomWidth: StyleSheet.hairlineWidth,
          },
          {
            // In a card only a selected row takes a fill of its own.
            backgroundColor: inCard && !selected ? 'transparent' : background(surface),
          },
        ]}>
        <View style={styles.open}>
          {compact ? null : (
            <Text
              variant="heading"
              color={theme.colors.primary}
              style={pad ? styles.number : styles.phoneNumber}>
              {String(number).padStart(2, '0')}
            </Text>
          )}
          <View style={styles.copy}>
            <View style={styles.titleLine}>
              {agentKind ? (
                <View style={styles.titleMark}>
                  <AgentMark kind={agentKind} size={14} color={theme.colors.primary} />
                </View>
              ) : null}
              <Text
                variant="bodySmall"
                weight="semibold"
                numberOfLines={terminal || taskTitle ? 1 : 2}
                style={styles.title}>
                {title}
              </Text>
            </View>
            <Text
              testID="home-recent-meta"
              variant="caption"
              color={theme.colors.textMuted}
              numberOfLines={1}>
              {meta.map((part, index) => (
                <Fragment key={part.role}>
                  {index > 0 ? META_SEPARATOR : null}
                  {part.role === 'status' && status ? (
                    <Text variant="caption" color={theme.colors[statusTone]}>
                      {`\u25CF ${part.text}`}
                    </Text>
                  ) : part.role === 'kind' && providerInk ? (
                    <Text
                      variant="caption"
                      color={homeProviderTextColor(providerInk, theme.colors, surface)}>
                      {part.text}
                    </Text>
                  ) : part.role === 'path' ? (
                    <Text variant="caption" color={theme.colors.textSubtle}>
                      {part.text}
                    </Text>
                  ) : (
                    part.text
                  )}
                </Fragment>
              ))}
            </Text>
          </View>
          <ThemeIcon name="home.arrow" fallback={NextIcon} size={16} color={theme.colors.primary} />
        </View>
      </PressableScale>
      {menu ? (
        <AgentActionMenu
          testID="home-recent-actions"
          surface="ground"
          items={menuItems}
          error={menuError}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  search: {
    paddingHorizontal: 12,
    // borderWidth: StyleSheet.hairlineWidth,
    width: '100%',
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: 14, paddingVertical: 10, paddingHorizontal: 0 },
  searchClear: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  root: { minWidth: 0 },
  virtualRoot: { flex: 1, minWidth: 0, minHeight: 0 },
  computerSessions: { minWidth: 0, gap: 4, paddingTop: 4 },
  list: { minWidth: 0, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
  },
  cardRow: { paddingHorizontal: 0 },
  noMatches: { padding: 12 },
  noMatchesInCard: { paddingVertical: 12 },
  open: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    minHeight: 64,
  },
  number: { minWidth: 48, fontSize: 36, lineHeight: 44, letterSpacing: -1 },
  // The heading token's own size: on a phone the title keeps most of the row.
  phoneNumber: { minWidth: 30, letterSpacing: -0.5 },
  copy: { minWidth: 0, flex: 1, gap: 4 },
  titleLine: { minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  // Centred on the title's first line (bodySmall's 20pt line box).
  titleMark: { height: 20, justifyContent: 'center' },
  title: { minWidth: 0, flex: 1 },
});
