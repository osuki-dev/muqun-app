import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, StyleSheet, ScrollView, type ScrollViewInstance } from 'react-native';
import { useThemeTokens, Text, TextField } from '@osuki-dev/ui';
import { PressableScale } from '@/components/pressable-scale';
import { useLingui } from '@lingui/react/macro';
import {
  NextIcon,
  ReplyIcon,
  RepositoryIcon,
  BranchIcon,
  ForkIcon,
  MoreIcon,
  EditIcon,
  DeleteIcon,
} from '@/icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import Animated from 'react-native-reanimated';

import { AgentActionMenu, type AgentActionMenuItem } from '@/components/agent-action-menu';
import { AgentUnreadDot } from '@/components/agent-unread-dot';
import { SettingsSegmented } from '@/components/settings-segmented';
import {
  SheetScene,
  SheetSceneField,
  SheetSceneFooter,
  SheetSceneGroupHeading,
  SheetSceneGroupRule,
  SheetSceneQuietAction,
  SheetSceneRow,
  SheetSceneSearch,
  SHEET_LADDER,
  sheetSceneStyles,
  useSheetSceneInputStyle,
} from '@/components/sheet-scene';
import { appChrome } from '@/constants/appearance';
import {
  DURATION,
  fadeIn,
  fadeInDown,
  fadeOutDown,
  listLayout,
  riseIn,
  STAGGER,
} from '@/lib/motion';
import {
  formatModelName,
  hasRealSessionTitle,
  isSessionUnread,
  sessionTitleOr,
  workspaceDisplayName,
  type AgentProject,
  type AgentSessionInfo,
  type ModelInfo,
  type ModelRef,
} from '@/lib/agent-session';
import { AGENT_TYPE } from '@/constants/agent-type';
import type { AgentSessionAction } from '@/lib/agent-runtime-controls';
import { ListLoadMoreFooter } from '@/components/list-load-more-footer';
import { flattenSessionTree } from '@/lib/agent-session-tree';
import { SessionContentSearch } from '@/components/session-content-results';
import type { GatewayRecord } from '@/lib/gateway-storage';
import type { ServerSessionSearchHit } from '@/lib/session-search';

const STAGGERED_ROWS = 8;

/** Every workspace the sessions fall into, plus the catch-all. */
const ALL_WORKSPACES = 'all';

/**
 * The workspace the reader is in, whichever one that is.
 *
 * A literal id would be wrong for the one case this segment exists for: a
 * directory OpenCode files under its catch-all project has the catch-all's id,
 * which is shared with every other loose directory on the host -- so filtering
 * by it listed sessions from all of them and the segment was named after
 * whichever project happened to sort first. The current workspace is a
 * *directory*, and this value says "that one" rather than naming it.
 */
const CURRENT_WORKSPACE = 'current';

/**
 * Every agent session on this host, as a native form sheet route.
 *
 * Presentational: the route above it reads the list and the handlers out of
 * `stores/agent-sheet-bridge.ts` and hands them down. The shape is
 * `sheet-scene.tsx`'s -- one ground, no cards, the left rule for the session
 * you are in, subagents indented under their root.
 */
export interface AgentSessionsSheetProps {
  sessions: readonly AgentSessionInfo[];
  activeAsid?: string;
  knownProjects?: readonly AgentProject[];
  activeDirectory?: string;
  /** The project the active directory belongs to, when it belongs to a named one. */
  activeProject?: AgentProject;
  /** Every model the host publishes, for naming the one each session runs. */
  models?: readonly ModelInfo[];
  onSelectSession: (asid: string) => void;
  onCreateNewSession?: () => void;
  /** A new name for one session. The workbench owns the call and the rollback. */
  onRenameSession?: (asid: string, title: string) => void;
  /**
   * Delete one session, after the confirmation this sheet asks for. Answers
   * with the refusal to show under the row, or null once it is gone.
   */
  onDeleteSession?: (asid: string) => Promise<string | null>;
  onForkSession?: (session: AgentSessionInfo) => void;
  canRestoreDraft?: (session: AgentSessionInfo) => boolean;
  onRestoreDraft?: (session: AgentSessionInfo) => void;
  canMutateSession?: (action: AgentSessionAction, session: AgentSessionInfo) => boolean;
  /**
   * Open the worktree sheet on one session.
   *
   * The row makes its session the open one first, and that ordering is the
   * whole of the contract: the worktree sheet moves whatever session the
   * workbench has open, so opening it from a row that is *not* open would
   * list one session's project and move a different session into it.
   *
   * It was a condition before -- the item was offered only on the row that was
   * already current -- and the device showed why that is the wrong shape: a
   * menu whose contents depend on a comparison the reader cannot see is a menu
   * that is sometimes mysteriously missing the thing they came for. Selecting
   * first is the same guarantee with nothing hidden.
   */
  onMoveSession?: (asid: string) => void;
  /**
   * Whether one session's agent can be moved into a worktree. A session whose
   * agent reports `worktrees: false` is not offered the move; without this,
   * every row is.
   */
  canMoveSession?: (session: AgentSessionInfo) => boolean;
  /** Open the project sheet, where the reader switches project or opens a path. */
  onOpenProjects?: () => void;
  onClose: () => void;
  limited?: boolean;
  remoteSearch?: boolean;
  preserveOrder?: boolean;
  loading?: boolean;
  loadFailed?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  onSearchQueryChange?: (query: string) => void;
  onDirectoryFilterChange?: (directory: string | undefined) => void;
  /**
   * The computer whose session content a search also asks, when it has
   * `session_search_v1`, scoped to the sheet's agent.
   */
  contentSearch?: { record: GatewayRecord; agentId?: string };
  onOpenSearchHit?: (hit: ServerSessionSearchHit) => void;
}

export const AgentSessionsSheet = memo(function AgentSessionsSheet({
  sessions,
  activeAsid,
  knownProjects,
  activeDirectory,
  activeProject,
  models,
  onSelectSession,
  onRenameSession,
  canRestoreDraft,
  onRestoreDraft,
  onDeleteSession,
  onForkSession,
  canMutateSession,
  onMoveSession,
  canMoveSession,
  onOpenProjects,
  onClose,
  limited = false,
  remoteSearch = false,
  preserveOrder = false,
  loading = false,
  loadFailed = false,
  hasMore = false,
  onLoadMore,
  onSearchQueryChange,
  onDirectoryFilterChange,
  contentSearch,
  onOpenSearchHit,
}: AgentSessionsSheetProps) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const insets = useSafeAreaInsets();
  const [searchQuery, setSearchQuery] = useState('');
  /**
   * Which workspace is being listed. It opens on the reader's own, because
   * that is what the sheet is reached from and what `/sessions` promises.
   */
  const [workspaceFilter, setWorkspaceFilter] = useState<string>(
    activeDirectory ? CURRENT_WORKSPACE : ALL_WORKSPACES
  );

  const { rootSessions, subagentMap } = useMemo(() => {
    const roots: AgentSessionInfo[] = [];
    const subs = new Map<string, AgentSessionInfo[]>();
    // One session is one row. The listing and the stream both answer with the
    // same session sometimes, and two rows reading "Untitled session · build"
    // side by side are indistinguishable from two real sessions.
    const seen = new Set<string>();
    for (const session of sessions) {
      if (seen.has(session.asid)) continue;
      seen.add(session.asid);
      if (session.parent_id) {
        const list = subs.get(session.parent_id) ?? [];
        list.push(session);
        subs.set(session.parent_id, list);
      } else {
        roots.push(session);
      }
    }
    if (!preserveOrder) roots.sort((a, b) => (b.updated_ms || 0) - (a.updated_ms || 0));
    const childrenByParent = Object.fromEntries(subs);
    const descendants = new Map(
      roots.map((root) => [
        root.asid,
        flattenSessionTree(root, childrenByParent, root.agent_id)
          .slice(1)
          .map((node) => node.session),
      ])
    );
    return { rootSessions: roots, subagentMap: descendants };
  }, [sessions, preserveOrder]);

  const projects = useMemo(() => {
    const map = new Map<string, { id: string; name: string; canonical?: string }>();
    for (const project of knownProjects ?? []) {
      map.set(project.id, {
        id: project.id,
        name: project.name || project.canonical,
        canonical: project.canonical,
      });
    }
    for (const session of sessions) {
      if (session.project_id && !map.has(session.project_id)) {
        const name = session.directory
          ? (session.directory.split('/').filter(Boolean).pop() ?? session.project_id)
          : session.project_id;
        map.set(session.project_id, { id: session.project_id, name, canonical: session.directory });
      }
    }
    return Array.from(map.values());
  }, [knownProjects, sessions]);

  const projectNameOf = (session: AgentSessionInfo): string | undefined => {
    if (session.project_id) {
      const match = projects.find((project) => project.id === session.project_id);
      if (match) return match.name;
    }
    if (session.directory) {
      const match = projects.find(
        (project) =>
          project.canonical === session.directory ||
          (project.canonical && session.directory?.startsWith(project.canonical))
      );
      if (match) return match.name;
      return session.directory.split('/').filter(Boolean).pop();
    }
    return undefined;
  };

  const filteredRoots = useMemo(() => {
    let list = rootSessions;
    if (workspaceFilter === CURRENT_WORKSPACE && activeDirectory) {
      // The directory, not the project id: the catch-all project is shared by
      // every loose directory on the host.
      list = list.filter(
        (root) =>
          root.directory === activeDirectory ||
          (root.directory?.startsWith(`${activeDirectory}/`) ?? false)
      );
    } else if (workspaceFilter !== ALL_WORKSPACES && workspaceFilter !== CURRENT_WORKSPACE) {
      const target = projects.find((project) => project.id === workspaceFilter);
      list = list.filter((root) => {
        if (root.project_id && root.project_id === workspaceFilter) return true;
        if (target?.canonical && root.directory) {
          return root.directory === target.canonical || root.directory.startsWith(target.canonical);
        }
        return root.directory === workspaceFilter;
      });
    }
    const q = searchQuery.trim().toLowerCase();
    if (!q || remoteSearch) return list;
    return list.filter((root) => {
      const hit =
        root.title?.toLowerCase().includes(q) ||
        root.mode?.toLowerCase().includes(q) ||
        root.directory?.toLowerCase().includes(q) ||
        root.asid.toLowerCase().includes(q);
      if (hit) return true;
      return (subagentMap.get(root.asid) ?? []).some(
        (sub) =>
          sub.title?.toLowerCase().includes(q) ||
          sub.mode?.toLowerCase().includes(q) ||
          sub.asid.toLowerCase().includes(q)
      );
    });
  }, [
    rootSessions,
    subagentMap,
    searchQuery,
    workspaceFilter,
    activeDirectory,
    projects,
    remoteSearch,
  ]);

  const searchingContent = contentSearch !== undefined && searchQuery.trim().length > 0;
  const contentRecord = contentSearch?.record;
  const contentRecords = useMemo(() => (contentRecord ? [contentRecord] : []), [contentRecord]);

  const [nowMs] = useState(() => Date.now());
  const formatTime = (ms?: number) => {
    if (!ms) return '';
    const minutes = Math.round((nowMs - ms) / 60000);
    if (minutes < 1) return t`just now`;
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h`;
    return `${Math.round(hours / 24)}d`;
  };

  /**
   * Two segments at most -- Android's segmented control is a two-state pill --
   * and the first of them is the workspace the reader is actually in.
   *
   * It used to be whichever project sorted first in the catalogue, which on a
   * host with several is simply a different workspace's name over this
   * workspace's sessions.
   */
  const currentWorkspaceName = workspaceDisplayName(
    activeProject,
    activeDirectory,
    t`This project`
  );
  // Named `displayWorkspaceName` because Lingui names a placeholder after its
  // variable, and this is the message the header used to carry: the same id
  // keeps the translations that already exist.
  const displayWorkspaceName = currentWorkspaceName;
  const switchProjectLabel = t`Switch project: ${displayWorkspaceName}`;
  const segments = useMemo(() => {
    const options: { label: string; value: string }[] = [];
    // Named for what it filters to, not for the project: "app | All projects"
    // read as two unrelated things, and a reader who did not already know that
    // `app` was a project name had no way to tell what the first segment did.
    // The project's name is in the caption above, where a name belongs.
    if (activeDirectory) options.push({ label: t`This project`, value: CURRENT_WORKSPACE });
    options.push({ label: t`All projects`, value: ALL_WORKSPACES });
    return options;
  }, [activeDirectory, t]);

  /**
   * The model a session runs, named the way the reader chose it.
   *
   * The row used to print `model_id` -- `openai/gpt-oss-120b:free` in a caption
   * next to a human-written title. The catalogue's own name is the one on the
   * chip and in the model sheet; `formatModelName` is the fallback for a model
   * this host no longer publishes.
   */
  const modelNameOf = (model?: ModelRef | null): string => {
    if (!model?.model_id) return '';
    const listed = models?.find(
      (entry) =>
        entry.id === model.model_id &&
        (!model.provider_id || entry.provider_id === model.provider_id)
    );
    return listed?.name || formatModelName(model, '');
  };

  /**
   * What a screen reader hears, when the dot is saying something the title is
   * not. A mark that only exists as six points of colour is not a mark.
   */
  const rowLabel = (session: AgentSessionInfo): string => {
    const title = sessionTitleOr(session, t`Untitled session`);
    return isSessionUnread(session) ? t`${title} — finished while you were away` : title;
  };

  /**
   * The row the reader has opened the actions on, and the one they are
   * renaming. One at a time: two open menus on one list is two questions.
   */
  const [menuAsid, setMenuAsid] = useState<string | null>(null);
  const [renameAsid, setRenameAsid] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  /** The delete waiting on the gateway, and the last one it refused. */
  const [deletingAsid, setDeletingAsid] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<{ asid: string; message: string } | null>(null);
  const scrollerRef = useRef<ScrollViewInstance>(null);
  /** Where each root's block sits, so a rename field can be brought up. */
  const rowOffsets = useRef<Record<string, number>>({});
  const inputStyle = useSheetSceneInputStyle();

  /**
   * Where a root's block sits in the scroller.
   *
   * Written through a callback rather than into the ref from the row's own
   * `onLayout` closure: everything inside the list's `map` is render scope, and
   * a ref touched there is the thing `react/refs` is about -- the same shape
   * the composer's chip measuring already uses.
   */
  const measureRow = useCallback((asid: string, y: number) => {
    rowOffsets.current[asid] = y;
  }, []);

  const openMenu = useCallback((asid: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setRenameAsid(null);
    setDeleteError(null);
    setMenuAsid((current) => (current === asid ? null : asid));
  }, []);

  const startRename = useCallback((session: AgentSessionInfo) => {
    setMenuAsid(null);
    setRenameDraft(hasRealSessionTitle(session) ? session.title : '');
    setRenameAsid(session.asid);
  }, []);

  /**
   * The field the reader is typing in, where the keyboard is not.
   *
   * The scroller grows by the keyboard's height at its end
   * (`SheetSceneFooter` -> `KeyboardInset`), so there is somewhere to scroll
   * to; this is what does the scrolling. A row near the bottom of a form sheet
   * is exactly where the keyboard lands, and a field under the keys is a field
   * the reader cannot see what they are typing into.
   *
   * In an effect rather than in `startRename`, because the field has to exist
   * before it can be brought up -- and because a ref read in a handler built
   * during render is the thing `react/refs` stops.
   */
  useEffect(() => {
    if (!renameAsid) return;
    const offset = rowOffsets.current[renameAsid];
    if (offset === undefined) return;
    const timer = setTimeout(() => {
      scrollerRef.current?.scrollTo({
        y: Math.max(0, offset - RENAME_REVEAL_MARGIN),
        animated: true,
      });
    }, DURATION.short);
    return () => clearTimeout(timer);
  }, [renameAsid]);

  const submitRename = useCallback(
    (asid: string) => {
      const next = renameDraft.trim();
      setRenameAsid(null);
      if (next) onRenameSession?.(asid, next);
    },
    [renameDraft, onRenameSession]
  );

  const menuItems = (session: AgentSessionInfo): AgentActionMenuItem[] => {
    const title = sessionTitleOr(session, t`Untitled session`);
    const items: AgentActionMenuItem[] = [];
    if (onRestoreDraft && canRestoreDraft?.(session))
      items.push({
        id: 'restore-draft',
        label: t`Restore previous draft`,
        Icon: EditIcon,
        onPress: () => {
          setMenuAsid(null);
          onRestoreDraft(session);
        },
      });
    if (onRenameSession && (canMutateSession?.('rename', session) ?? true))
      items.push({
        id: 'rename',
        label: t`Rename`,
        Icon: EditIcon,
        onPress: () => startRename(session),
        testID: `agent-session-rename-${session.asid}`,
      });
    // Bound out of the field rather than asserted: there is no `!` on anything
    // that came off the wire in this surface.
    const parent = session.parent_id;
    if (parent) {
      items.push({
        id: 'parent',
        label: t`Open parent`,
        Icon: ReplyIcon,
        onPress: () => {
          setMenuAsid(null);
          onSelectSession(parent);
          onClose();
        },
        testID: `agent-session-open-parent-${session.asid}`,
      });
    }
    if (onForkSession && canMutateSession?.('fork', session)) {
      items.push({
        id: 'fork',
        label: t`Fork session`,
        Icon: ForkIcon,
        onPress: () => {
          setMenuAsid(null);
          onForkSession(session);
          onClose();
        },
        testID: `agent-session-fork-${session.asid}`,
      });
    }
    if (onMoveSession && (canMoveSession?.(session) ?? true)) {
      items.push({
        id: 'worktree',
        // No trailing ellipsis. It is the desktop convention for "this opens
        // something that asks for more", and in a reader's monospace face the
        // glyph takes a whole cell, so the label grew a gap and three dots that
        // the two items beside it do not have.
        label: t`Move to worktree`,
        Icon: BranchIcon,
        onPress: () => {
          setMenuAsid(null);
          // Selected first, then the sheet: the worktree sheet reads and moves
          // the *open* session, so this is what makes the row it was opened
          // from and the session it moves the same one.
          if (session.asid !== activeAsid) onSelectSession(session.asid);
          onMoveSession(session.asid);
        },
        testID: `agent-session-worktree-${session.asid}`,
      });
    }
    if (onDeleteSession && (canMutateSession?.('delete', session) ?? true))
      items.push({
        id: 'delete',
        label: deletingAsid === session.asid ? t`Deleting session…` : t`Delete`,
        Icon: DeleteIcon,
        tone: 'danger',
        disabled: deletingAsid !== null,
        // The one destructive thing on this sheet, asked in the row. A row that
        // deletes on one tap is a row that deletes by accident, and what goes
        // with it is not only this session: OpenCode removes its children too.
        confirm: {
          label: t`Tap again to delete`,
          detail: t`Delete “${title}”?`,
        },
        // The menu stays open on the row until the gateway answers, so a
        // refusal is said where the reader asked, and the row stays.
        onPress: () => {
          const asid = session.asid;
          setDeleteError(null);
          setDeletingAsid(asid);
          void onDeleteSession(asid).then((refusal) => {
            setDeletingAsid(null);
            if (refusal === null) setMenuAsid(null);
            else setDeleteError({ asid, message: refusal });
          });
        },
        testID: `agent-session-delete-${session.asid}`,
      });
    return items;
  };

  /** The actions affordance, for a reader who cannot long-press. */
  const overflowButton = (session: AgentSessionInfo) =>
    menuItems(session).length ? (
      <PressableScale
        testID={`agent-session-actions-${session.asid}`}
        accessibilityRole="button"
        accessibilityState={{ expanded: menuAsid === session.asid }}
        accessibilityLabel={t`Actions for ${sessionTitleOr(session, t`Untitled session`)}`}
        hitSlop={10}
        onPress={() => openMenu(session.asid)}
        style={styles.overflow}>
        <MoreIcon size={16} color={theme.colors.textMuted} />
      </PressableScale>
    ) : null;

  /** The menu, or the rename field that replaced it, under the row it belongs to. */
  const rowTrailing = (session: AgentSessionInfo) => {
    if (renameAsid === session.asid) {
      return (
        <Animated.View
          entering={fadeInDown('dropdown')}
          exiting={fadeOutDown('micro')}
          style={styles.rename}>
          <SheetSceneField label={t`Session name`}>
            <TextField
              testID={`agent-session-rename-input-${session.asid}`}
              accessibilityLabel={t`Session name`}
              value={renameDraft}
              onChangeText={setRenameDraft}
              autoFocus
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={() => submitRename(session.asid)}
              placeholder={t`Untitled session`}
              placeholderTextColor={theme.colors.textSubtle}
              style={inputStyle}
            />
          </SheetSceneField>
          <View style={styles.renameActions}>
            <SheetSceneQuietAction
              testID={`agent-session-rename-cancel-${session.asid}`}
              label={t`Cancel`}
              onPress={() => setRenameAsid(null)}
            />
            <PressableScale
              testID={`agent-session-rename-save-${session.asid}`}
              accessibilityRole="button"
              accessibilityLabel={t`Save the new name`}
              onPress={() => submitRename(session.asid)}
              style={[styles.renameSave, { backgroundColor: theme.colors.primary }]}>
              <Text variant="caption" weight="bold" color={theme.colors.onPrimary}>
                {t`Save`}
              </Text>
            </PressableScale>
          </View>
        </Animated.View>
      );
    }
    if (menuAsid === session.asid) {
      return (
        <AgentActionMenu
          testID={`agent-session-menu-${session.asid}`}
          surface="ground"
          items={menuItems(session)}
          error={deleteError?.asid === session.asid ? deleteError.message : null}
        />
      );
    }
    return null;
  };

  return (
    <SheetScene
      testID="agent-sessions-sheet"
      title={t`Sessions`}
      caption={preserveOrder ? undefined : t`${sessions.length} on this host`}
      header={
        <>
          {/* Where the reader is, and the way to somewhere else. This sheet is
              the one thing the header's dropdown opens, so it is also the one
              place projects are reached from. */}
          {onOpenProjects ? (
            <SheetSceneRow
              testID="agent-sessions-project"
              title={currentWorkspaceName}
              caption={activeDirectory ?? t`Switch project`}
              captionKind={activeDirectory ? 'path' : 'text'}
              leading={<RepositoryIcon size={17} color={theme.colors.primary} />}
              meta={<NextIcon size={16} color={theme.colors.textMuted} />}
              accessibilityLabel={switchProjectLabel}
              onPress={onOpenProjects}
            />
          ) : null}
          <SheetSceneSearch
            testID="agent-sessions-search"
            accessibilityLabel={t`Search sessions`}
            placeholder={t`Search sessions`}
            value={searchQuery}
            onChangeText={(query) => {
              setSearchQuery(query);
              onSearchQueryChange?.(query);
            }}
          />
          {segments.length > 1 ? (
            <SettingsSegmented
              testID="agent-sessions-project-filter"
              options={segments}
              value={workspaceFilter}
              onChange={(filter) => {
                setWorkspaceFilter(filter);
                onDirectoryFilterChange?.(
                  filter === CURRENT_WORKSPACE ? activeDirectory : undefined
                );
              }}
            />
          ) : null}
        </>
      }>
      <ScrollView
        nestedScrollEnabled
        ref={scrollerRef}
        style={sheetSceneStyles.scroller}
        contentContainerStyle={sheetSceneStyles.scrollerContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        {filteredRoots.length === 0 && !loading && !loadFailed && !searchingContent ? (
          <View style={styles.empty}>
            <Text variant="caption" color={theme.colors.textMuted} style={styles.emptyText}>
              {searchQuery
                ? t`No sessions match “${searchQuery}”.`
                : t`No sessions in this project yet. Start one from the + button.`}
            </Text>
          </View>
        ) : (
          filteredRoots.map((root, index) => {
            const subs = subagentMap.get(root.asid) ?? [];
            const projectName = projectNameOf(root);
            const rowAt = index;
            return (
              <Animated.View
                key={root.asid}
                onLayout={(event) => measureRow(root.asid, event.nativeEvent.layout.y)}
                entering={rowAt < STAGGERED_ROWS ? riseIn(rowAt * STAGGER.row) : fadeIn('short')}
                layout={listLayout('short')}>
                {index > 0 ? <SheetSceneGroupRule /> : null}
                {index === 0 ? <SheetSceneGroupHeading title={t`Recent`} first /> : null}
                <SheetSceneRow
                  testID={`agent-session-row-${root.asid}`}
                  title={sessionTitleOr(root, t`Untitled session`)}
                  caption={[root.mode || 'build', modelNameOf(root.model), projectName]
                    .filter(Boolean)
                    .join(' · ')}
                  selected={root.asid === activeAsid}
                  accessibilityLabel={rowLabel(root)}
                  crossfadeTitle
                  onPress={() => {
                    onSelectSession(root.asid);
                    onClose();
                  }}
                  onLongPress={menuItems(root).length ? () => openMenu(root.asid) : undefined}
                  meta={
                    <View style={styles.meta}>
                      {isSessionUnread(root) ? (
                        <AgentUnreadDot testID={`agent-session-unread-${root.asid}`} />
                      ) : null}
                      <Text variant="caption" color={theme.colors.textMuted}>
                        {formatTime(root.updated_ms)}
                      </Text>
                      {overflowButton(root)}
                    </View>
                  }
                  trailing={rowTrailing(root)}
                />
                {subs.map((sub) => (
                  <SheetSceneRow
                    key={sub.asid}
                    testID={`agent-subagent-row-${sub.asid}`}
                    title={sessionTitleOr(sub, t`Untitled session`)}
                    caption={sub.mode || 'subagent'}
                    selected={sub.asid === activeAsid}
                    style={styles.subagentRow}
                    accessibilityLabel={rowLabel(sub)}
                    crossfadeTitle
                    leading={<ForkIcon size={13} color={theme.colors.textSubtle} />}
                    onPress={() => {
                      onSelectSession(sub.asid);
                      onClose();
                    }}
                    onLongPress={menuItems(sub).length ? () => openMenu(sub.asid) : undefined}
                    meta={
                      <View style={styles.meta}>
                        {isSessionUnread(sub) ? (
                          <AgentUnreadDot testID={`agent-session-unread-${sub.asid}`} />
                        ) : null}
                        {overflowButton(sub)}
                      </View>
                    }
                    trailing={rowTrailing(sub)}
                  />
                ))}
              </Animated.View>
            );
          })
        )}
        {searchingContent && contentSearch && onOpenSearchHit ? (
          <SessionContentSearch
            testID="agent-sessions-content-search"
            records={contentRecords}
            query={searchQuery}
            agentId={contentSearch.agentId}
            directory={workspaceFilter === CURRENT_WORKSPACE ? activeDirectory : undefined}
            titleMatches={filteredRoots.length}
            onOpenHit={(hit) => {
              onOpenSearchHit(hit);
              onClose();
            }}
          />
        ) : null}
        {limited ? (
          <Text variant="caption" color={theme.colors.textMuted}>
            {t`Only recent sessions are available with this connection. Search covers the loaded list.`}
          </Text>
        ) : null}
        {loadFailed ? (
          <Text variant="caption" color={theme.colors.danger}>
            {t`Could not load sessions`}
          </Text>
        ) : null}
        <ListLoadMoreFooter
          hasMore={hasMore || loading || loadFailed}
          loading={loading}
          onLoadMore={onLoadMore}
          buttonLabel={loadFailed ? t`Retry` : undefined}
          testID="agent-sessions-load-more"
        />
        <SheetSceneFooter bottomInset={insets.bottom} />
      </ScrollView>
    </SheetScene>
  );
});

/** How much of the list stays visible above a rename field brought into view. */
const RENAME_REVEAL_MARGIN = 12;

const styles = StyleSheet.create({
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  overflow: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  rename: { paddingBottom: SHEET_LADDER.gap },
  renameActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: SHEET_LADDER.gap,
  },
  renameSave: {
    paddingHorizontal: SHEET_LADDER.snug,
    paddingVertical: SHEET_LADDER.gap,
    borderRadius: appChrome.radius.control,
    borderCurve: 'continuous',
  },
  empty: { paddingVertical: 40, alignItems: 'center', justifyContent: 'center' },
  emptyText: { textAlign: 'center', maxWidth: 260, lineHeight: AGENT_TYPE.mono.lineHeight },
  // Subagents belong to the root above them, so they start one step in -- the
  // only indent in the sheet, and it is what makes the tree readable.
  subagentRow: { paddingLeft: SHEET_LADDER.section },
});
