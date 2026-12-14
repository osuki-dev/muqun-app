import { useState } from 'react';
import { useLingui } from '@lingui/react/macro';
import { useThemeTokens, PressableScale, resolveFontStyle, Text, TextField } from '@osuki-dev/ui';
import { ScrollView, StyleSheet, View } from 'react-native';

import { AgentMark } from '@/components/agent-mark';
import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { appChrome } from '@/constants/appearance';
import { useFloatingSurfaceBackground, useSurfaceBackground } from '@/hooks/use-surface-background';
import { AppIcon, type AppIconName } from '@/icons/app-icon';
import {
  orderMentionSessions,
  type MentionAgent,
  type MentionComputer,
  type MentionSession,
} from '@/lib/composer-mentions';
import { FILE_MENTION_VISIBLE_ROWS, type FileMentionHit } from '@/lib/file-mentions';

const NO_AGENTS: readonly MentionAgent[] = [];
const NO_SESSIONS: readonly MentionSession[] = [];
const NO_COMPUTERS: readonly MentionComputer[] = [];

export const MENTION_PAGE_SIZE = 10;

/** Tall enough for five rows; past that the list scrolls rather than grows. */
const ROW_HEIGHT = 52;
const TABS_HEADER_HEIGHT = 40;
const SEARCH_BAR_HEIGHT = 42;
const PAGINATION_FOOTER_HEIGHT = 38;

type MentionTabId = 'agents' | 'sessions' | 'computers' | 'files';

interface FileMentionPanelProps {
  /** Which screen this is on: the terminal says workspace, OpenCode says project. */
  scope?: 'workspace' | 'project';
  hits: FileMentionHit[];
  /** What was typed after the `@`. Empty means this is the opening screen. */
  query: string;
  /** Short landscape workspaces cannot fit the full five-row tray above the IME. */
  visibleRows?: number;
  /** Room above the composer, including the panel's vertical padding. */
  maxHeight?: number;
  onSelect: (hit: FileMentionHit) => void;
  /**
   * The computers to offer above the files, already ranked (current first,
   * then reachable, then unreachable; `orderMentionComputers`).
   */
  computers?: readonly MentionComputer[];
  onSelectComputer?: (computer: MentionComputer) => void;
  agents?: readonly MentionAgent[];
  onSelectAgent?: (agent: MentionAgent) => void;
  sessions?: readonly MentionSession[];
  onSelectSession?: (session: MentionSession) => void;
  /** Server-paginated file search state for `Files` tab. */
  canSearchFiles?: boolean;
  hasMoreFiles?: boolean;
  fileSearchQuery?: string;
  onChangeFileSearchQuery?: (query: string) => void;
  filePage?: number;
  onChangeFilePage?: (page: number) => void;
}

/**
 * The gateway decides `kind` from the file name alone, so this is a five-way
 * map and not a lookup table that has to keep up with extensions.
 */
function iconForKind(kind: string): AppIconName {
  switch (kind) {
    case 'image':
      return 'photo';
    case 'markdown':
      return 'document';
    case 'pdf':
      return 'document-type';
    case 'binary':
      return 'binary-file';
    default:
      return 'source-file';
  }
}

export function FileMentionPanel({
  hits,
  visibleRows = FILE_MENTION_VISIBLE_ROWS,
  maxHeight,
  onSelect,
  computers = NO_COMPUTERS,
  onSelectComputer,
  agents = NO_AGENTS,
  onSelectAgent,
  sessions = NO_SESSIONS,
  onSelectSession,
  canSearchFiles = false,
  hasMoreFiles = false,
  fileSearchQuery = '',
  onChangeFileSearchQuery,
  filePage = 0,
  onChangeFilePage,
}: FileMentionPanelProps) {
  const { t } = useLingui();
  const profile = useAppearanceProfile();
  const theme = useThemeTokens();
  const floatingBackground = useFloatingSurfaceBackground();
  const surfaceBackground = useSurfaceBackground();
  const [selectedTab, setSelectedTab] = useState<MentionTabId>('agents');
  const [sessionSearch, setSessionSearch] = useState('');
  const [sessionPage, setSessionPage] = useState(0);
  const [localFilePage, setLocalFilePage] = useState(0);

  const filteredSessions = sessionSearch.trim()
    ? orderMentionSessions(sessions, sessionSearch)
    : sessions;
  const totalSessionPages = Math.max(1, Math.ceil(filteredSessions.length / MENTION_PAGE_SIZE));
  const clampedSessionPage = Math.min(sessionPage, totalSessionPages - 1);
  const pagedSessions = filteredSessions.slice(
    clampedSessionPage * MENTION_PAGE_SIZE,
    (clampedSessionPage + 1) * MENTION_PAGE_SIZE
  );

  // When server-side file pagination is wired (`onChangeFilePage`), `hits` is
  // already sliced to `MENTION_PAGE_SIZE`. Otherwise paginate `hits` locally.
  const serverPagedFiles = Boolean(onChangeFilePage);
  const totalLocalFilePages = Math.max(1, Math.ceil(hits.length / MENTION_PAGE_SIZE));
  const clampedLocalFilePage = Math.min(localFilePage, totalLocalFilePages - 1);
  const pagedHits = serverPagedFiles
    ? hits
    : hits.slice(
        clampedLocalFilePage * MENTION_PAGE_SIZE,
        (clampedLocalFilePage + 1) * MENTION_PAGE_SIZE
      );

  const hasFileTab =
    hits.length > 0 || (canSearchFiles && (Boolean(fileSearchQuery.trim()) || filePage > 0));

  const tabs: { id: MentionTabId; label: string; count: number; hasMore?: boolean }[] = [];
  if (agents.length > 0) {
    tabs.push({ id: 'agents', label: t`Agents`, count: agents.length });
  }
  if (sessions.length > 0) {
    tabs.push({
      id: 'sessions',
      label: t`Sessions`,
      count: sessionSearch.trim() ? filteredSessions.length : sessions.length,
    });
  }
  if (computers.length > 0) {
    tabs.push({ id: 'computers', label: t`Computers`, count: computers.length });
  }
  if (hasFileTab) {
    tabs.push({
      id: 'files',
      label: t`Files`,
      count: serverPagedFiles ? filePage * MENTION_PAGE_SIZE + hits.length : hits.length,
      hasMore: serverPagedFiles && hasMoreFiles,
    });
  }

  if (
    tabs.length === 0 ||
    (maxHeight !== undefined && maxHeight <= styles.panel.paddingVertical * 2)
  ) {
    return null;
  }

  const activeTab = tabs.some((tab) => tab.id === selectedTab) ? selectedTab : tabs[0]!.id;
  const showTabsBar = tabs.length > 1 || activeTab !== 'files' || Boolean(onChangeFileSearchQuery);
  const showSearchBar =
    activeTab === 'sessions' || (activeTab === 'files' && Boolean(onChangeFileSearchQuery));

  const pagination = (() => {
    if (activeTab === 'sessions' && filteredSessions.length > MENTION_PAGE_SIZE) {
      const start = clampedSessionPage * MENTION_PAGE_SIZE + 1;
      const end = Math.min(filteredSessions.length, (clampedSessionPage + 1) * MENTION_PAGE_SIZE);
      return {
        summary: `${start}–${end} / ${filteredSessions.length}`,
        hasPrev: clampedSessionPage > 0,
        hasNext: clampedSessionPage + 1 < totalSessionPages,
        onPrev: () => setSessionPage(Math.max(0, clampedSessionPage - 1)),
        onNext: () => setSessionPage(clampedSessionPage + 1),
      };
    }
    if (activeTab === 'files') {
      if (serverPagedFiles && (filePage > 0 || hasMoreFiles)) {
        const start = hits.length === 0 ? 0 : filePage * MENTION_PAGE_SIZE + 1;
        const end = filePage * MENTION_PAGE_SIZE + hits.length;
        const summary =
          hits.length === 0
            ? `${filePage + 1}`
            : hasMoreFiles
              ? `${start}–${end}+`
              : `${start}–${end}`;
        return {
          summary,
          hasPrev: filePage > 0,
          hasNext: hasMoreFiles,
          onPrev: () => onChangeFilePage?.(Math.max(0, filePage - 1)),
          onNext: () => onChangeFilePage?.(filePage + 1),
        };
      }
      if (!serverPagedFiles && hits.length > MENTION_PAGE_SIZE) {
        const start = clampedLocalFilePage * MENTION_PAGE_SIZE + 1;
        const end = Math.min(hits.length, (clampedLocalFilePage + 1) * MENTION_PAGE_SIZE);
        return {
          summary: `${start}–${end} / ${hits.length}`,
          hasPrev: clampedLocalFilePage > 0,
          hasNext: clampedLocalFilePage + 1 < totalLocalFilePages,
          onPrev: () => setLocalFilePage(Math.max(0, clampedLocalFilePage - 1)),
          onNext: () => setLocalFilePage(clampedLocalFilePage + 1),
        };
      }
    }
    return null;
  })();

  const chromeBudget =
    (showTabsBar ? TABS_HEADER_HEIGHT : 0) +
    (showSearchBar ? SEARCH_BAR_HEIGHT : 0) +
    (pagination ? PAGINATION_FOOTER_HEIGHT : 0);

  const searchFieldFont = resolveFontStyle(
    theme.fonts,
    theme.typeStyles.body.fontFamily,
    'regular'
  );
  const activeSearchValue = activeTab === 'sessions' ? sessionSearch : fileSearchQuery;
  const activeSearchPlaceholder = activeTab === 'sessions' ? t`Search sessions` : t`Search files`;
  const handleSearchChange = (next: string) => {
    if (activeTab === 'sessions') {
      setSessionSearch(next);
      setSessionPage(0);
    } else if (activeTab === 'files') {
      onChangeFileSearchQuery?.(next);
    }
  };

  return (
    <View
      accessibilityLabel={t`Mentions`}
      style={[
        styles.panel,
        { borderRadius: profile.chrome.popover },
        {
          backgroundColor: floatingBackground(theme.colors.surface),
        },
      ]}>
      {showTabsBar ? (
        <View style={[styles.tabsWrapper, { borderBottomColor: theme.colors.border }]}>
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="always"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.tabsRow}>
            {tabs.map((tab) => {
              const active = tab.id === activeTab;
              const badgeText = tab.hasMore ? `${tab.count}+` : String(tab.count);
              return (
                <PressableScale
                  key={tab.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`${tab.label} (${badgeText})`}
                  testID={`mention-tab-${tab.id}`}
                  onPress={() => setSelectedTab(tab.id)}
                  style={[
                    styles.tabPill,
                    { borderRadius: profile.chrome.control },
                    active && {
                      backgroundColor: surfaceBackground(theme.colors.primarySubtle),
                    },
                  ]}>
                  <Text
                    variant="caption"
                    weight={active ? 'semibold' : 'regular'}
                    color={active ? theme.colors.primary : theme.colors.textMuted}>
                    {tab.label}
                  </Text>
                  <View
                    style={[
                      styles.tabBadge,
                      {
                        backgroundColor: active
                          ? surfaceBackground(theme.colors.primarySubtle)
                          : theme.colors.border,
                      },
                    ]}>
                    <Text
                      variant="caption"
                      color={active ? theme.colors.primary : theme.colors.textMuted}>
                      {badgeText}
                    </Text>
                  </View>
                </PressableScale>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {showSearchBar ? (
        <View style={[styles.searchWrapper, { borderBottomColor: theme.colors.border }]}>
          <View
            style={[
              styles.searchField,
              {
                borderRadius: profile.chrome.control,
                backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
              },
            ]}>
            <AppIcon name="search" size={14} color={theme.colors.textMuted} />
            <TextField
              testID={`mention-search-${activeTab}`}
              accessibilityLabel={activeSearchPlaceholder}
              value={activeSearchValue}
              onChangeText={handleSearchChange}
              placeholder={activeSearchPlaceholder}
              placeholderTextColor={theme.colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.searchInput, searchFieldFont, { color: theme.colors.text }]}
            />
            {activeSearchValue.length > 0 ? (
              <PressableScale
                testID={`mention-search-${activeTab}-clear`}
                accessibilityRole="button"
                accessibilityLabel={t`Clear search`}
                hitSlop={8}
                onPress={() => handleSearchChange('')}
                style={styles.searchClear}>
                <AppIcon name="close" size={14} color={theme.colors.textMuted} />
              </PressableScale>
            ) : null}
          </View>
        </View>
      ) : null}

      <ScrollView
        // The keyboard stays up through the tap: dismissing it would scroll the
        // composer out from under the thumb between touch down and touch up.
        keyboardShouldPersistTaps="always"
        showsVerticalScrollIndicator={false}
        style={{
          maxHeight: Math.min(
            ROW_HEIGHT * visibleRows,
            maxHeight === undefined
              ? Infinity
              : Math.max(0, maxHeight - styles.panel.paddingVertical * 2 - chromeBudget)
          ),
        }}>
        {activeTab === 'agents'
          ? agents.map((agent) => (
              <AgentMentionRow key={agent.id} agent={agent} onSelect={onSelectAgent} />
            ))
          : null}
        {activeTab === 'sessions' ? (
          pagedSessions.length > 0 ? (
            pagedSessions.map((session) => (
              <SessionMentionRow key={session.asid} session={session} onSelect={onSelectSession} />
            ))
          ) : (
            <View style={styles.emptyRow} testID="mention-sessions-empty">
              <Text variant="caption" color={theme.colors.textMuted}>
                {t`No matching sessions`}
              </Text>
            </View>
          )
        ) : null}
        {activeTab === 'computers'
          ? computers.map((computer) => (
              <ComputerMentionRow
                key={computer.serverId}
                computer={computer}
                onSelect={onSelectComputer}
              />
            ))
          : null}
        {activeTab === 'files' ? (
          pagedHits.length > 0 ? (
            pagedHits.map((hit) => <FileMentionRow key={hit.path} hit={hit} onSelect={onSelect} />)
          ) : (
            <View style={styles.emptyRow} testID="mention-files-empty">
              <Text variant="caption" color={theme.colors.textMuted}>
                {t`No matching files`}
              </Text>
            </View>
          )
        ) : null}
      </ScrollView>

      {pagination ? (
        <View
          testID="mention-pagination-footer"
          style={[styles.paginationFooter, { borderTopColor: theme.colors.border }]}>
          <Text variant="caption" color={theme.colors.textMuted}>
            {pagination.summary}
          </Text>
          <View style={styles.paginationActions}>
            <PressableScale
              testID="mention-page-prev"
              accessibilityRole="button"
              accessibilityLabel={t`Previous page`}
              accessibilityState={{ disabled: !pagination.hasPrev }}
              disabled={!pagination.hasPrev}
              onPress={pagination.onPrev}
              style={[
                styles.paginationBtn,
                { borderRadius: profile.chrome.control },
                pagination.hasPrev && {
                  backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                },
              ]}>
              <AppIcon
                name="previous"
                size={13}
                color={pagination.hasPrev ? theme.colors.text : theme.colors.textDisabled}
              />
            </PressableScale>
            <PressableScale
              testID="mention-page-next"
              accessibilityRole="button"
              accessibilityLabel={t`Next page`}
              accessibilityState={{ disabled: !pagination.hasNext }}
              disabled={!pagination.hasNext}
              onPress={pagination.onNext}
              style={[
                styles.paginationBtn,
                { borderRadius: profile.chrome.control },
                pagination.hasNext && {
                  backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                },
              ]}>
              <AppIcon
                name="next"
                size={13}
                color={pagination.hasNext ? theme.colors.text : theme.colors.textDisabled}
              />
            </PressableScale>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * One computer in the Computers group. The dock's current target sits on the
 * accent's subtle fill and says so; an unreachable one is greyed, says why,
 * and cannot be picked.
 */
function ComputerMentionRow({
  computer,
  onSelect,
}: {
  computer: MentionComputer;
  onSelect?: (computer: MentionComputer) => void;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const surfaceBackground = useSurfaceBackground();
  const tone = computer.current
    ? theme.colors.primary
    : computer.reachable
      ? theme.colors.text
      : theme.colors.textDisabled;
  const caption = computer.current
    ? t`Current`
    : computer.revoked
      ? t`Link revoked · re-linking…`
      : computer.reachable
        ? null
        : t`Unreachable`;
  const label = t`Mention ${computer.name}`;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={caption ? `${label}, ${caption}` : label}
      accessibilityState={{ disabled: !computer.reachable }}
      testID={`computer-mention-${computer.serverId}`}
      disabled={!computer.reachable}
      onPress={() => onSelect?.(computer)}
      style={[
        styles.row,
        computer.current && {
          backgroundColor: surfaceBackground(theme.colors.primarySubtle),
          borderRadius: profile.chrome.control,
        },
      ]}>
      <AppIcon name="computer" size={18} color={tone} />
      <View style={styles.rowText}>
        <Text variant="bodySmall" color={tone} numberOfLines={1}>
          {computer.name}
        </Text>
        {caption ? (
          <Text variant="caption" color={theme.colors.textMuted} numberOfLines={1}>
            {caption}
          </Text>
        ) : null}
      </View>
    </PressableScale>
  );
}

function AgentMentionRow({
  agent,
  onSelect,
}: {
  agent: MentionAgent;
  onSelect?: (agent: MentionAgent) => void;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const pct = agent.remainingPercent;
  const quotaColor =
    pct != null
      ? pct <= 10
        ? theme.colors.danger
        : pct <= 25
          ? theme.colors.warning
          : theme.colors.primary
      : theme.colors.primary;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={t`Mention ${agent.name}`}
      testID={`agent-mention-${agent.id}`}
      onPress={() => onSelect?.(agent)}
      style={styles.row}>
      <AgentMark kind={agent.id} size={18} color={theme.colors.primary} />
      <View style={styles.agentTitleRow}>
        <Text variant="bodySmall" color={theme.colors.text} numberOfLines={1}>
          {agent.name}
        </Text>
        <Text variant="caption" color={theme.colors.textMuted} numberOfLines={1}>
          {`@${agent.id}`}
        </Text>
      </View>
      {pct != null ? (
        <View style={styles.quotaWrap}>
          <View style={[styles.quotaTrack, { backgroundColor: theme.colors.primarySubtle }]}>
            <View
              style={[
                styles.quotaFill,
                {
                  width: `${Math.max(4, Math.min(100, pct))}%`,
                  backgroundColor: quotaColor,
                },
              ]}
            />
          </View>
          <Text variant="caption" color={quotaColor} style={styles.quotaLabel}>
            {`${pct}%`}
          </Text>
        </View>
      ) : agent.creditsLabel ? (
        <Text variant="caption" color={theme.colors.textMuted}>
          {agent.creditsLabel}
        </Text>
      ) : null}
    </PressableScale>
  );
}

function SessionMentionRow({
  session,
  onSelect,
}: {
  session: MentionSession;
  onSelect?: (session: MentionSession) => void;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const folder = session.directory?.split(/[/\\]/).filter(Boolean).pop();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={t`Mention ${session.title}`}
      testID={`session-mention-${session.asid}`}
      onPress={() => onSelect?.(session)}
      style={styles.row}>
      <AgentMark kind={session.agentId} size={18} color={theme.colors.primary} />
      <View style={styles.rowText}>
        <Text variant="bodySmall" color={theme.colors.text} numberOfLines={1}>
          {session.title}
        </Text>
        {folder ? (
          <Text variant="caption" color={theme.colors.textMuted} numberOfLines={1}>
            {folder}
          </Text>
        ) : null}
      </View>
    </PressableScale>
  );
}

function FileMentionRow({
  hit,
  onSelect,
}: {
  hit: FileMentionHit;
  onSelect: (hit: FileMentionHit) => void;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const nested = hit.path !== hit.name;
  return (
    <PressableScale
      accessibilityLabel={t`Mention ${hit.path}`}
      testID={`file-mention-${hit.path}`}
      onPress={() => onSelect(hit)}
      style={styles.row}>
      <AppIcon name={iconForKind(hit.kind)} size={18} color={theme.colors.textMuted} />
      <View style={styles.rowText}>
        <Text variant="bodySmall" color={theme.colors.text} numberOfLines={1}>
          {hit.name}
        </Text>
        {nested ? (
          <Text variant="caption" color={theme.colors.textMuted} numberOfLines={1}>
            {hit.path}
          </Text>
        ) : null}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  panel: {
    width: '100%',
    marginBottom: 7,
    borderRadius: appChrome.radius.popover,
    borderCurve: 'continuous',
    overflow: 'hidden',
    paddingVertical: 4,
    boxShadow: appChrome.shadow.popover,
  },
  tabsWrapper: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 4,
    marginBottom: 2,
  },
  tabsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingTop: 2,
  },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  tabBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 6,
  },
  searchWrapper: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchField: {
    minHeight: 31,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 9,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    padding: 0,
    includeFontPadding: false,
  },
  searchClear: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyRow: {
    minHeight: ROW_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  paginationFooter: {
    minHeight: 34,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingTop: 3,
  },
  paginationActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  paginationBtn: {
    width: 26,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    minHeight: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  agentTitleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
  },
  quotaWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  quotaTrack: {
    width: 44,
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  quotaFill: {
    height: '100%',
    borderRadius: 2,
  },
  quotaLabel: {
    minWidth: 28,
    textAlign: 'right',
  },
});
