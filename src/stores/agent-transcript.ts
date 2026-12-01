import { createStore } from 'zustand/vanilla';
import type { AgentRunStatus, InboxItem, TimelineItem } from '@/lib/agent-protocol';
import { inboxTimelineRows } from '@/lib/agent-timeline-upsert';
import {
  INBOX_GROUP_KEY,
  reconcileShellParts,
  type TimelineRenderGroup,
} from '@/lib/agent-timeline-groups';
import { classifyTool } from '@/lib/agent-tool-output';
import { timelineItemClass } from '@/lib/agent-tool-groups';
import { splitDiagramMarkdown } from '@/lib/diagram-markdown';
import { withoutTaskPlumbing } from '@/lib/task-plumbing';

/** One canonical timeline per mounted workbench; rows are derived, never mirrored back. */
export function createAgentTranscriptStore() {
  return createStore<AgentTranscriptState>((set, get) => {
    const markdownRows = new WeakMap<TimelineItem, TimelineItem[]>();
    // A Gateway receipt owns a send after acknowledgement, including when
    // another client cancels it. Its old optimistic row must not reappear.
    const acknowledgedTemps = new Set<string>();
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
      grouping = get().grouping
    ) => {
      const previous = get();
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
      visible = visible.flatMap((item) => renderItems(item, item === streaming));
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
        const items = [first];
        let end = i + 1;
        const queuedDeck = i >= historyEnd;
        // A run of the agent's activity between two messages is one row, keyed
        // by what the item is and never by how its call is going.
        const fold = grouping && !queuedDeck && timelineItemClass(first) === 'activity';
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
        let key = queuedDeck ? INBOX_GROUP_KEY : `grp_${first.row_key ?? first.id}`;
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
        usedKeys.add(key);
        const prevItem =
          first.part.type === 'text' && preceding?.part.type === 'tool' ? preceding : undefined;
        const old = previous.rows[key];
        const same =
          old?.role === first.role &&
          old.prevItem === prevItem &&
          old.fold === (fold || undefined) &&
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
              ...(queuedDeck ? { queuedDeck: true as const } : {}),
            };
        keys.push(key);
        if (end === historyEnd) lastHistoryKey = key;
        // The text-echoes-tool check skips thinking, inside a fold row too.
        const lastDrawn = items.findLast((item) => item.part.type !== 'reasoning');
        if (lastDrawn) preceding = lastDrawn;
        i = end;
      }
      previousFoldKeys = foldKeyOf;
      const reasoningKey =
        config.status === 'busy' && last?.role === 'assistant' && last.part.type === 'reasoning'
          ? lastHistoryKey
          : undefined;
      const streamingKey =
        config.status === 'busy' && last?.role === 'assistant' && last.part.type === 'text'
          ? lastHistoryKey
          : undefined;
      const toolIds = new Set<string>();
      let backgroundTools = 0;
      let todos: AgentTranscriptState['todos'];
      for (const item of timeline) {
        if (item.part.type === 'todo' && item.part.items.length) todos = item.part.items;
        if (item.part.type !== 'tool') continue;
        toolIds.add(item.part.id);
        if (
          item.part.background &&
          item.part.state !== 'completed' &&
          item.part.state !== 'failed' &&
          classifyTool(item.part.name) !== 'shell'
        )
          backgroundTools++;
      }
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
      set({
        timeline,
        config,
        inbox,
        grouping,
        rows: nextRows,
        reasoningKey,
        streamingKey,
        backgroundTools,
        todos,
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
      reasoningKey: undefined,
      streamingKey: undefined,
      config: { windowStart: 0, status: undefined },
      inbox: [],
      flash: undefined,
      flashRow: (key) => set({ flash: { key, nonce: (get().flash?.nonce ?? 0) + 1 } }),
      grouping: true,
      openGroups: {},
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
