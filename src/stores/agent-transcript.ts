import { createStore } from 'zustand/vanilla';
import {
  partRank,
  timelineOrderKey,
  type AgentRunStatus,
  type InboxItem,
  type TimelineItem,
  type ToolGroupPart,
} from '@/lib/agent-protocol';
import { inboxTimelineRows, upsertTimelineItems } from '@/lib/agent-timeline-upsert';
import {
  INBOX_GROUP_KEY,
  reconcileShellParts,
  type TimelineRenderGroup,
} from '@/lib/agent-timeline-groups';
import { classifyTool } from '@/lib/agent-tool-output';
import { timelineItemClass } from '@/lib/agent-tool-groups';
import { splitDiagramMarkdown } from '@/lib/diagram-markdown';
import { withoutTaskPlumbing } from '@/lib/task-plumbing';
import {
  extractTouchedComputerSignals,
  sameTouchedComputerSignals,
  type TouchedComputerSignals,
} from '@/lib/touched-computers';

const EMPTY_ITEMS: readonly TimelineItem[] = Object.freeze([]);
const EMPTY_EXPANDED: Readonly<Record<string, readonly TimelineItem[]>> = Object.freeze({});
const EMPTY_LOADING: Readonly<Record<string, boolean>> = Object.freeze({});
const EMPTY_TOUCHED_SIGNALS: TouchedComputerSignals = Object.freeze({
  refs: Object.freeze([]),
  userTexts: Object.freeze([]),
  fleetMachines: Object.freeze([]),
});

function compareTimelinePosition(a: TimelineItem, b: TimelineItem): number {
  const ka = timelineOrderKey(a);
  const kb = timelineOrderKey(b);
  if (ka !== kb) return ka < kb ? -1 : 1;
  if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
  return partRank(a.part) - partRank(b.part);
}

function isBoundaryItem(item: TimelineItem): boolean {
  if (item.part.type === 'tool_group') return false;
  if (
    item.part.type === 'text' &&
    !item.part.text.trim() &&
    !item.attachments?.length &&
    !item.image_assets?.length
  )
    return false;
  if (item.part.type === 'shell') {
    const mirrorId = `shell_${item.part.shell_id}`;
    if (item.id === mirrorId && item.message_id === mirrorId) return false;
  }
  const kind = timelineItemClass(item);
  return kind !== 'activity' && kind !== 'invisible';
}

/** One canonical timeline per mounted workbench; rows are derived, never mirrored back. */
export function createAgentTranscriptStore() {
  return createStore<AgentTranscriptState>((set, get) => {
    const markdownRows = new WeakMap<TimelineItem, TimelineItem[]>();
    // A Gateway receipt owns a send after acknowledgement, including when
    // another client cancels it. Its old optimistic row must not reappear.
    const acknowledgedTemps = new Set<string>();
    const pendingExpanded = new Map<string, TimelineItem[]>();
    let streamedTodos: AgentTranscriptState['todos'];
    /** The rows one drawn item becomes: each diagram virtualized on its own. */
    const splitRows = (item: TimelineItem): TimelineItem[] => {
      if (item.role !== 'assistant' || item.part.type !== 'text') return [item];
      // A reply part with nothing in it draws nothing, and as a row of its own
      // it split one stretch of thinking into a Thought block per part.
      if (!item.part.text.trim() && !item.attachments?.length && !item.image_assets?.length)
        return [];
      const parts = splitDiagramMarkdown(item.part.text);
      // Virtualize each diagram in the existing list, never nest another list
      // inside a message. Keep the canonical timeline intact for sync/copy.
      return parts.length > 1 && parts.some((part) => part.source !== undefined)
        ? parts
            .filter((part) => part.markdown.trim().length > 0)
            .map((part, index, visibleParts) => ({
              ...item,
              // A message's footer follows its final fragment, not every diagram.
              generation: index === visibleParts.length - 1 ? item.generation : undefined,
              row_key:
                part.start === 0
                  ? (item.row_key ?? item.id)
                  : `${item.row_key ?? item.id}:markdown:${part.start}`,
              part: { type: 'text' as const, text: part.markdown },
            }))
        : [item];
    };
    /**
     * The gateway's task plumbing (a synthetic part, its completion request,
     * the agent's marker line) is never drawn. See `task-plumbing.ts`.
     *
     * `streaming`: the part still arriving. While its last line could still
     * become a marker it is drawn without that line, uncached; otherwise it
     * is the same cached rows it settles to.
     */
    const renderItems = (canonical: TimelineItem, streaming: boolean): TimelineItem[] => {
      if (streaming) {
        const held = withoutTaskPlumbing(canonical, true);
        if (shownText(held) !== shownText(withoutTaskPlumbing(canonical)))
          return held ? splitRows(held) : [];
      }
      const cached = markdownRows.get(canonical);
      if (cached) return cached;
      const item = withoutTaskPlumbing(canonical);
      const rows = item ? splitRows(item) : [];
      markdownRows.set(canonical, rows);
      return rows;
    };
    /** Which fold row each item sat in last time, so a row keeps its key as it grows upwards. */
    let previousFoldKeys = new Map<string, string>();
    const rebuild = (
      timeline: TimelineItem[],
      config = get().config,
      inbox = get().inbox,
      grouping = get().grouping,
      expandedGroups = get().expandedGroups,
      loadingGroups = get().loadingGroups
    ) => {
      const previous = get();
      if (timeline.length === 0) {
        expandedGroups = EMPTY_EXPANDED;
        loadingGroups = EMPTY_LOADING;
        pendingExpanded.clear();
        streamedTodos = undefined;
      }
      const inboxRows = inbox.length ? inboxTimelineRows(inbox, timeline) : [];
      const timelineIds = new Set(timeline.map((item) => item.id));
      for (const id of acknowledgedTemps) {
        if (!timelineIds.has(id)) acknowledgedTemps.delete(id);
      }
      for (const item of inboxRows) {
        if (item.id.startsWith('temp_')) acknowledgedTemps.add(item.id);
      }
      const reconciled = reconcileShellParts(
        timeline.filter((item) => !acknowledgedTemps.has(item.id))
      );
      // windowStart indexes the canonical timeline, not the deduplicated list.
      // Shell copies can occupy the entire newest page; keep a real page visible
      // instead of slicing beyond the end after those copies are removed.
      const start = Math.max(0, Math.min(config.windowStart, timeline.length));
      let visible = reconciled;
      if (start > 0) {
        const windowIds = new Set(timeline.slice(start).map((item) => item.id));
        const anchor = reconciled.findIndex((item) => windowIds.has(item.id));
        const pageSize = Math.max(1, timeline.length - start);
        const fallbackStart = Math.max(0, reconciled.length - pageSize);
        // A newly appended user row can be the only surviving member of a
        // canonical window whose shell echoes were deduplicated. Keep the
        // fallback history page in that partially surviving case too, or send
        // collapses a long transcript to only the new prompt until refresh.
        const visibleStart = anchor >= 0 ? Math.min(anchor, fallbackStart) : fallbackStart;
        visible = reconciled.slice(visibleStart);
      }
      const streaming = config.status === 'busy' ? visible.at(-1) : undefined;
      visible = visible.flatMap((item) => {
        if (item.part.type === 'tool_group' && !grouping) {
          const unfolded =
            expandedGroups[item.part.group_id] ??
            (item.part.single_item ? [item.part.single_item] : undefined);
          if (unfolded) return unfolded.flatMap((inner) => renderItems(inner, false));
        }
        return renderItems(item, item === streaming);
      });
      const last = visible.at(-1);
      const historyEnd = visible.length;
      let lastHistoryKey: string | undefined;
      // Prompts still waiting in the inbox follow the history, whatever page
      // of it is shown: they are what the reader sent last.
      if (inboxRows.length) visible = [...visible, ...inboxRows];
      const nextRows: Record<string, TimelineRenderGroup> = {};
      const keys: string[] = [];
      const usedKeys = new Set<string>();
      const foldKeyOf = new Map<string, string>();
      let preceding: TimelineItem | undefined;
      for (let i = 0; i < visible.length;) {
        const first = visible[i];
        const queuedDeck = i >= historyEnd;
        const serverGroup: ToolGroupPart | undefined =
          !queuedDeck && first.part.type === 'tool_group' ? first.part : undefined;
        let items: TimelineItem[];
        let end = i + 1;
        let fold = false;
        let key: string;
        if (serverGroup) {
          key = first.row_key ?? serverGroup.group_id ?? first.id;
          fold = true;
          const expanded = expandedGroups[key];
          items = expanded
            ? (expanded as TimelineItem[])
            : serverGroup.single_item
              ? [serverGroup.single_item]
              : ((serverGroup.surfaced ?? EMPTY_ITEMS) as TimelineItem[]);
        } else {
          items = [first];
          // A run of the agent's activity between two messages is one row, keyed
          // by what the item is and never by how its call is going.
          fold = grouping && !queuedDeck && timelineItemClass(first) === 'activity';
          if (queuedDeck) {
            while (end < visible.length) items.push(visible[end++]);
          } else if (fold) {
            while (end < historyEnd) {
              const kind = timelineItemClass(visible[end]);
              if (kind !== 'activity' && kind !== 'invisible') break;
              items.push(visible[end++]);
            }
          } else {
            // User attachments belong to their bubble. Only consecutive reasoning
            // needs merging on the assistant side; tools/text are virtual rows.
            while (
              end < historyEnd &&
              visible[end].message_id === first.message_id &&
              (first.role === 'user' ||
                (first.part.type === 'reasoning' && visible[end].part.type === 'reasoning'))
            )
              items.push(visible[end++]);
          }
          key = queuedDeck ? INBOX_GROUP_KEY : `grp_${first.row_key ?? first.id}`;
          if (fold) {
            // An older page that lands inside a run extends it upwards; the row
            // keeps the key it was measured and opened under.
            for (const item of items) {
              const carried = previousFoldKeys.get(item.id);
              if (carried && !usedKeys.has(carried)) {
                key = carried;
                break;
              }
            }
            for (const item of items) foldKeyOf.set(item.id, key);
          }
        }
        usedKeys.add(key);
        const prevItem =
          first.part.type === 'text' && preceding?.part.type === 'tool' ? preceding : undefined;
        const old = previous.rows[key];
        const same =
          old?.role === first.role &&
          old.prevItem === prevItem &&
          old.fold === (fold || undefined) &&
          old.toolGroup === serverGroup &&
          old.queuedDeck === (queuedDeck || undefined) &&
          old.items.length === items.length &&
          old.items.every((item, at) => item === items[at]);
        nextRows[key] = same
          ? old
          : {
              key,
              role: first.role,
              items,
              prevItem,
              ...(fold ? { fold: true as const } : {}),
              ...(serverGroup ? { toolGroup: serverGroup } : {}),
              ...(queuedDeck ? { queuedDeck: true as const } : {}),
            };
        keys.push(key);
        if (end === historyEnd) lastHistoryKey = key;
        // The text-echoes-tool check skips thinking, inside a fold row too.
        const lastDrawn = serverGroup
          ? [...items, serverGroup.latest, serverGroup.single_item].findLast(
              (item): item is TimelineItem => item !== undefined && item.part.type !== 'reasoning'
            )
          : items.findLast((item) => item.part.type !== 'reasoning');
        if (lastDrawn) preceding = lastDrawn;
        i = end;
      }
      previousFoldKeys = foldKeyOf;
      const lastLiveReasoning =
        last?.role === 'assistant' &&
        (last.part.type === 'reasoning' ||
          (last.part.type === 'tool_group' &&
            (last.part.single_item?.part.type === 'reasoning' ||
              (last.part.calls === 0 &&
                last.part.thoughts > 0 &&
                last.part.latest?.part.type === 'reasoning'))));
      const reasoningKey =
        config.status === 'busy' && lastLiveReasoning ? lastHistoryKey : undefined;
      const streamingKey =
        config.status === 'busy' && last?.role === 'assistant' && last.part.type === 'text'
          ? lastHistoryKey
          : undefined;
      const toolIds = new Set<string>();
      let backgroundTools = 0;
      let todos: AgentTranscriptState['todos'];
      const observeTimelineItem = (candidate: TimelineItem) => {
        if (candidate.part.type === 'todo' && candidate.part.items.length)
          todos = candidate.part.items;
        if (candidate.part.type !== 'tool') return;
        toolIds.add(candidate.part.id);
        if (
          candidate.part.background &&
          candidate.part.state !== 'completed' &&
          candidate.part.state !== 'failed' &&
          classifyTool(candidate.part.name) !== 'shell'
        )
          backgroundTools++;
      };
      for (const item of timeline) {
        if (item.part.type === 'tool_group') {
          const inner =
            expandedGroups[item.part.group_id] ??
            [item.part.single_item, ...(item.part.surfaced ?? []), item.part.latest].filter(
              (entry): entry is TimelineItem => entry !== undefined
            );
          const seenInner = new Set<string>();
          for (const child of inner) {
            if (seenInner.has(child.id)) continue;
            seenInner.add(child.id);
            observeTimelineItem(child);
          }
          continue;
        }
        observeTimelineItem(item);
      }
      if (!todos && streamedTodos) todos = streamedTodos;
      const previousInboxItems = previous.rows[INBOX_GROUP_KEY]?.items ?? [];
      let queueExpanded = previous.queueExpanded;
      let queueActiveId = previous.queueActiveId;
      if (inboxRows.length === 0) {
        queueExpanded = false;
        queueActiveId = undefined;
      } else {
        if (previousInboxItems.length > 1 && inboxRows.length === 1) {
          queueExpanded = false;
        }
        if (
          queueActiveId !== undefined &&
          !inboxRows.some((item) => queueItemKey(item) === queueActiveId)
        ) {
          const oldIndex = previousInboxItems.findIndex(
            (item) => queueItemKey(item) === queueActiveId
          );
          if (oldIndex >= 0 && inboxRows.length > 1) {
            const clamped = Math.min(oldIndex, inboxRows.length - 1);
            queueActiveId =
              clamped === inboxRows.length - 1 ? undefined : queueItemKey(inboxRows[clamped]);
          } else {
            queueActiveId = undefined;
          }
        }
      }
      const nextTouchedSignals = extractTouchedComputerSignals(timeline, expandedGroups);
      const touchedComputerSignals = sameTouchedComputerSignals(
        nextTouchedSignals,
        previous.touchedComputerSignals
      )
        ? previous.touchedComputerSignals
        : nextTouchedSignals;
      set({
        timeline,
        config,
        inbox,
        grouping,
        expandedGroups,
        loadingGroups,
        rows: nextRows,
        reasoningKey,
        streamingKey,
        backgroundTools,
        todos,
        touchedComputerSignals,
        queueExpanded,
        queueActiveId,
        keys:
          keys.length === previous.keys.length && keys.every((key, i) => key === previous.keys[i])
            ? previous.keys
            : keys,
        toolIds:
          toolIds.size === previous.toolIds.size &&
          [...toolIds].every((id) => previous.toolIds.has(id))
            ? previous.toolIds
            : toolIds,
      });
    };
    return {
      timeline: [],
      rows: {},
      keys: [],
      toolIds: new Set(),
      backgroundTools: 0,
      todos: undefined,
      touchedComputerSignals: EMPTY_TOUCHED_SIGNALS,
      reasoningKey: undefined,
      streamingKey: undefined,
      config: { windowStart: 0, status: undefined },
      inbox: [],
      flash: undefined,
      flashRow: (key) => set({ flash: { key, nonce: (get().flash?.nonce ?? 0) + 1 } }),
      grouping: true,
      openGroups: {},
      expandedGroups: EMPTY_EXPANDED,
      loadingGroups: EMPTY_LOADING,
      reveal: undefined,
      queueExpanded: false,
      queueActiveId: undefined,
      setGrouping: (grouping) => {
        if (grouping !== get().grouping)
          rebuild(get().timeline, get().config, get().inbox, grouping);
      },
      toggleGroup: (key) => {
        const openGroups = { ...get().openGroups, [key]: !get().openGroups[key] };
        set({ openGroups, reveal: get().reveal?.key === key ? undefined : get().reveal });
      },
      revealInGroup: (key, itemId) =>
        set({ openGroups: { ...get().openGroups, [key]: true }, reveal: { key, itemId } }),
      clearReveal: () => {
        if (get().reveal) set({ reveal: undefined });
      },
      setGroupLoading: (key, loading) => {
        const current = get().loadingGroups;
        if (Boolean(current[key]) === loading) return;
        if (!loading && !get().expandedGroups[key]) pendingExpanded.delete(key);
        if (loading) {
          set({ loadingGroups: { ...current, [key]: true } });
        } else {
          const { [key]: _removed, ...rest } = current;
          set({ loadingGroups: Object.keys(rest).length === 0 ? EMPTY_LOADING : rest });
        }
      },
      setGroupItems: (key, items) => {
        const buffered = pendingExpanded.get(key);
        pendingExpanded.delete(key);
        const merged = buffered?.length ? upsertTimelineItems(items, buffered) : [...items];
        const nextExpanded = { ...get().expandedGroups, [key]: merged };
        const currentLoading = get().loadingGroups;
        let nextLoading = currentLoading;
        if (currentLoading[key]) {
          const { [key]: _done, ...rest } = currentLoading;
          nextLoading = Object.keys(rest).length === 0 ? EMPTY_LOADING : rest;
        }
        rebuild(
          get().timeline,
          get().config,
          get().inbox,
          get().grouping,
          nextExpanded,
          nextLoading
        );
      },
      upsertExpandedItems: (items, groups) => {
        let todoUpdated = false;
        for (const item of items) {
          if (item.part.type === 'todo' && item.part.items.length) {
            streamedTodos = item.part.items;
            todoUpdated = true;
          }
        }
        const activity = items.filter((item) => timelineItemClass(item) === 'activity');
        const state = get();
        const expandedKeys = Object.keys(state.expandedGroups);
        const loadingKeys = Object.keys(state.loadingGroups);
        if (activity.length === 0 || (expandedKeys.length === 0 && loadingKeys.length === 0)) {
          if (todoUpdated && streamedTodos !== state.todos) {
            set({ todos: streamedTodos });
          }
          return;
        }
        const effectiveTimeline =
          groups && groups.length > 0
            ? upsertTimelineItems(state.timeline, groups)
            : state.timeline;
        const segments: {
          key: string;
          groupItem: TimelineItem;
          groupPart: ToolGroupPart;
          nextBoundary: TimelineItem | undefined;
        }[] = [];
        for (let i = 0; i < effectiveTimeline.length; i++) {
          const candidate = effectiveTimeline[i]!;
          if (candidate.part.type !== 'tool_group') continue;
          const key = candidate.row_key ?? candidate.part.group_id ?? candidate.id;
          if (!state.expandedGroups[key] && !state.loadingGroups[key]) continue;
          let nextBoundary: TimelineItem | undefined;
          for (let j = i + 1; j < effectiveTimeline.length; j++) {
            if (isBoundaryItem(effectiveTimeline[j]!)) {
              nextBoundary = effectiveTimeline[j]!;
              break;
            }
          }
          segments.push({ key, groupItem: candidate, groupPart: candidate.part, nextBoundary });
        }
        let nextExpanded: Record<string, readonly TimelineItem[]> | undefined;
        for (const { key, groupItem, groupPart, nextBoundary } of segments) {
          const existingExpanded = state.expandedGroups[key];
          const existingIds = new Set(
            (existingExpanded ?? pendingExpanded.get(key) ?? []).map((entry) => entry.id)
          );
          const matching = activity.filter((item) => {
            if (existingIds.has(item.id)) return true;
            if (
              groupPart.first_item_id === item.id ||
              groupPart.last_item_id === item.id ||
              groupPart.latest?.id === item.id ||
              groupPart.single_item?.id === item.id ||
              groupPart.surfaced?.some((surfaced) => surfaced.id === item.id)
            )
              return true;
            return (
              compareTimelinePosition(item, groupItem) >= 0 &&
              (!nextBoundary || compareTimelinePosition(item, nextBoundary) < 0)
            );
          });
          if (matching.length === 0) continue;
          if (existingExpanded) {
            const updated = upsertTimelineItems(existingExpanded, matching);
            if (updated !== existingExpanded) {
              nextExpanded ??= { ...state.expandedGroups };
              nextExpanded[key] = updated;
            }
          } else if (state.loadingGroups[key]) {
            pendingExpanded.set(key, upsertTimelineItems(pendingExpanded.get(key) ?? [], matching));
          }
        }
        // Handle any expanded group key not yet in timeline (e.g. direct store test)
        for (const key of expandedKeys) {
          if (segments.some((seg) => seg.key === key)) continue;
          const existingExpanded = state.expandedGroups[key];
          if (!existingExpanded) continue;
          const existingIds = new Set(existingExpanded.map((entry) => entry.id));
          const matching = activity.filter(
            (item) => existingIds.has(item.id) || `grp_${item.id}` === key
          );
          if (matching.length === 0) continue;
          const updated = upsertTimelineItems(existingExpanded, matching);
          if (updated !== existingExpanded) {
            nextExpanded ??= { ...state.expandedGroups };
            nextExpanded[key] = updated;
          }
        }
        if (nextExpanded) {
          rebuild(
            state.timeline,
            state.config,
            state.inbox,
            state.grouping,
            nextExpanded,
            state.loadingGroups
          );
        } else if (todoUpdated && streamedTodos !== state.todos) {
          set({ todos: streamedTodos });
        }
      },
      resetGroups: () => {
        pendingExpanded.clear();
        streamedTodos = undefined;
        const state = get();
        if (
          Object.keys(state.openGroups).length === 0 &&
          state.expandedGroups === EMPTY_EXPANDED &&
          state.loadingGroups === EMPTY_LOADING &&
          state.reveal === undefined
        )
          return;
        set({
          openGroups: {},
          expandedGroups: EMPTY_EXPANDED,
          loadingGroups: EMPTY_LOADING,
          reveal: undefined,
        });
      },
      toggleQueueExpanded: () => set({ queueExpanded: !get().queueExpanded }),
      cycleQueueActive: () => {
        const items = get().rows[INBOX_GROUP_KEY]?.items;
        if (!items || items.length < 2) return;
        const current = resolveQueueActiveIndex(items, get().queueActiveId);
        const next = (current + 1) % items.length;
        set({ queueActiveId: next === items.length - 1 ? undefined : queueItemKey(items[next]) });
      },
      selectQueueActive: (id, collapse = false) => {
        const items = get().rows[INBOX_GROUP_KEY]?.items;
        if (!items || items.length === 0) return;
        const index = items.findIndex((item) => queueItemKey(item) === id);
        if (index < 0) return;
        set({
          queueActiveId: index === items.length - 1 ? undefined : id,
          ...(collapse ? { queueExpanded: false } : {}),
        });
      },
      setTimeline: (update, windowStart) => {
        const current = get().timeline;
        const next = typeof update === 'function' ? update(current) : update;
        const config = get().config;
        if (next !== current || (windowStart !== undefined && windowStart !== config.windowStart))
          rebuild(next, windowStart === undefined ? config : { ...config, windowStart });
      },
      setInbox: (inbox) => {
        if (inbox !== get().inbox) rebuild(get().timeline, get().config, inbox);
      },
      configure: (config) => {
        const current = get().config;
        if (current.windowStart !== config.windowStart || current.status !== config.status)
          rebuild(get().timeline, config);
      },
    };
  });
}

/** Stable identity of a queued row inside `grp_inbox`. */
export function queueItemKey(item: TimelineItem): string {
  return item.inbox?.id ?? item.id;
}

/** Active card index in the queued deck; defaults to the latest queued item. */
export function resolveQueueActiveIndex(
  items: readonly TimelineItem[],
  activeId: string | undefined
): number {
  if (items.length === 0) return 0;
  if (activeId !== undefined) {
    const found = items.findIndex((item) => queueItemKey(item) === activeId);
    if (found >= 0) return found;
  }
  return items.length - 1;
}

interface TranscriptConfig {
  windowStart: number;
  status: AgentRunStatus | undefined;
}
export interface AgentTranscriptState {
  timeline: TimelineItem[];
  rows: Record<string, TimelineRenderGroup>;
  keys: string[];
  reasoningKey: string | undefined;
  /** Only the live text row uses progressive native Markdown measurement. */
  streamingKey: string | undefined;
  config: TranscriptConfig;
  /** The session's inbox; its prompts are drawn after the history (`inboxTimelineRows`). */
  inbox: readonly InboxItem[];
  /** Fold each run of activity between messages into one row (the reader's setting). */
  grouping: boolean;
  /**
   * The reader's open/closed choice per fold row, by row key. Absent is the
   * default, closed. Held here rather than in the row so it survives the list
   * recycling the row's view, and so a group stays open while it grows.
   */
  openGroups: Readonly<Record<string, boolean>>;
  /** Lazily loaded inner `TimelineItem[]` for opened server `tool_group` rows. */
  expandedGroups: Readonly<Record<string, readonly TimelineItem[]>>;
  /** In-flight lazy fetches per `tool_group` key. */
  loadingGroups: Readonly<Record<string, boolean>>;
  /** A call to open and bring into view inside an opened group (a failure badge). */
  reveal: { key: string; itemId: string } | undefined;
  /** Whether the queued-prompt deck at the tail of the transcript is unfolded. */
  queueExpanded: boolean;
  /** Selected card id in the folded queued-prompt deck (`undefined` tracks latest). */
  queueActiveId: string | undefined;
  setGrouping: (grouping: boolean) => void;
  toggleGroup: (key: string) => void;
  revealInGroup: (key: string, itemId: string) => void;
  clearReveal: () => void;
  setGroupItems: (key: string, items: readonly TimelineItem[]) => void;
  setGroupLoading: (key: string, loading: boolean) => void;
  upsertExpandedItems: (items: readonly TimelineItem[], groups?: readonly TimelineItem[]) => void;
  resetGroups: () => void;
  toggleQueueExpanded: () => void;
  cycleQueueActive: () => void;
  selectQueueActive: (id: string, collapse?: boolean) => void;
  toolIds: ReadonlySet<string>;
  /**
   * The row a search hit opened on, briefly marked. Only that row's selector
   * changes, so marking it re-renders one row and never the list.
   */
  flash: { key: string; nonce: number } | undefined;
  flashRow: (key: string) => void;
  backgroundTools: number;
  todos: Extract<TimelineItem['part'], { type: 'todo' }>['items'] | undefined;
  /** Raw computer references from Muqun tool calls and user `@computer` mentions; stable across assistant streaming. */
  touchedComputerSignals: TouchedComputerSignals;
  setTimeline: (
    update: TimelineItem[] | ((previous: TimelineItem[]) => TimelineItem[]),
    windowStart?: number
  ) => void;
  setInbox: (inbox: readonly InboxItem[]) => void;
  configure: (config: TranscriptConfig) => void;
}
export type AgentTranscriptStore = ReturnType<typeof createAgentTranscriptStore>;

function shownText(item: TimelineItem | null): string | null {
  return item?.part.type === 'text' ? item.part.text : null;
}
