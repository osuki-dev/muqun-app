import { diffTotals } from './agent-diff-rows';
import type { TimelineItem, ToolGroupPart } from './agent-protocol';
import {
  classifyTool,
  diffFilesFromMetadata,
  editFilesFromMetadata,
  executeErrored,
  shellExitFromMetadata,
  shellTimedOutFromMetadata,
  toolInputRecord,
} from './agent-tool-output';
import { muqunToolPresentation } from './muqun-tool-presentation';

/**
 * How an item takes part in folding the agent's activity between messages.
 *
 * Decided only from what the item is -- its role, part type and tool name --
 * never from how its call is going. A call that streams, finishes, fails or
 * attaches a picture therefore never re-splits the list: a group keeps its key
 * while it grows.
 *
 * - `message`: the reader's or the agent's words; they end a group.
 * - `activity`: a tool call, a command, a change, a checklist, thinking.
 * - `standalone`: its own row, which also ends a group -- a question to the
 *   reader, a notice (compaction, model switch, ...).
 * - `invisible`: draws nothing in the timeline (approval and form records are
 *   drawn by the surfaces that own them), so it neither starts nor ends one.
 */
export type TimelineItemClass = 'message' | 'activity' | 'standalone' | 'invisible';

export function timelineItemClass(item: TimelineItem): TimelineItemClass {
  if (item.role === 'user') return 'message';
  switch (item.part.type) {
    case 'text':
      return 'message';
    case 'reasoning':
    case 'shell':
    case 'diff':
    case 'todo':
      return 'activity';
    case 'tool':
      return classifyTool(item.part.name) === 'question' ? 'standalone' : 'activity';
    case 'approval':
    case 'form':
      return 'invisible';
    case 'tool_group':
      return 'standalone';
    default:
      return 'standalone';
  }
}

/** What one item contributes to its group's folded line. Cached per item object. */
interface ItemFacts {
  /** A call (not thinking): what "N tool calls" counts. */
  call: boolean;
  failed: boolean;
  running: boolean;
  added: number;
  removed: number;
  start?: number;
  end?: number;
}

const factsCache = new WeakMap<TimelineItem, ItemFacts>();

function lineCount(text: unknown): number {
  return typeof text === 'string' && text ? text.split('\n').length : 0;
}

function editTotals(item: TimelineItem): { added: number; removed: number } {
  const part = item.part;
  if (part.type === 'diff') {
    let added = 0;
    let removed = 0;
    for (const line of part.diff.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) added++;
      else if (line.startsWith('-') && !line.startsWith('---')) removed++;
    }
    return { added, removed };
  }
  if (part.type !== 'tool' || part.state === 'failed' || part.error) {
    return { added: 0, removed: 0 };
  }
  const kind = classifyTool(part.name);
  if (kind === 'edit' || kind === 'patch') {
    const files =
      kind === 'patch'
        ? diffFilesFromMetadata(part.metadata)
        : editFilesFromMetadata(part.metadata);
    if (files.length > 0) {
      const totals = diffTotals(files);
      return { added: totals.additions, removed: totals.deletions };
    }
    if (kind === 'edit') {
      const input = toolInputRecord(part.input);
      return {
        added: lineCount(input?.newString ?? input?.new_string),
        removed: lineCount(input?.oldString ?? input?.old_string),
      };
    }
  }
  if (kind === 'write') {
    return { added: lineCount(toolInputRecord(part.input)?.content), removed: 0 };
  }
  return { added: 0, removed: 0 };
}

function factsOf(item: TimelineItem): ItemFacts {
  const cached = factsCache.get(item);
  if (cached) return cached;
  const part = item.part;
  const facts: ItemFacts = {
    call: false,
    failed: false,
    running: false,
    added: 0,
    removed: 0,
  };
  if (part.type === 'tool') {
    facts.call = true;
    const kind = classifyTool(part.name);
    facts.running =
      part.state === 'pending' || part.state === 'streaming' || part.state === 'running';
    const exit = shellExitFromMetadata(part.metadata);
    facts.failed =
      part.state === 'failed' ||
      Boolean(part.error) ||
      (kind === 'shell' &&
        ((exit !== undefined && exit !== 0) || shellTimedOutFromMetadata(part.metadata))) ||
      (kind === 'execute' && executeErrored(part.metadata)) ||
      muqunToolPresentation(part)?.status === 'failed';
    const start = part.time?.ran ?? part.time?.created;
    if (start !== undefined && part.time?.completed !== undefined) {
      facts.start = start;
      facts.end = part.time.completed;
    }
  } else if (part.type === 'shell') {
    facts.call = true;
    facts.running = part.status === 'running';
    facts.failed =
      part.status === 'timeout' || (!facts.running && part.exit !== undefined && part.exit !== 0);
  } else if (part.type === 'diff' || part.type === 'todo') {
    facts.call = true;
  }
  const totals = editTotals(item);
  facts.added = totals.added;
  facts.removed = totals.removed;
  factsCache.set(item, facts);
  return facts;
}

/** A folded group's line: the newest call, the count and what the calls came to. */
export interface ToolGroupSummary {
  /** Calls, not thoughts. */
  calls: number;
  /** Index of the newest activity item: what the folded line shows. */
  latest: number | undefined;
  /** The newest item is a call that ended badly. */
  latestFailed: boolean;
  failed: number;
  firstFailed: number | undefined;
  /** Index of the last call still under way. */
  running: number | undefined;
  added: number;
  removed: number;
  /** First start to last finish, only once no call is still running. */
  elapsedMs: number | undefined;
}

/**
 * Count a group's items for its folded line. Linear in the group with
 * per-item facts cached on the (immutable) item object, so a streamed update
 * of one call re-derives only that call.
 */
export function summarizeToolGroup(
  items: readonly TimelineItem[],
  includeThinking = true
): ToolGroupSummary {
  const summary: ToolGroupSummary = {
    calls: 0,
    latest: undefined,
    latestFailed: false,
    failed: 0,
    firstFailed: undefined,
    running: undefined,
    added: 0,
    removed: 0,
    elapsedMs: undefined,
  };
  let start: number | undefined;
  let end: number | undefined;
  items.forEach((item, index) => {
    if (timelineItemClass(item) !== 'activity') return;
    const facts = factsOf(item);
    if (facts.call || includeThinking) {
      summary.latest = index;
      summary.latestFailed = facts.failed;
    }
    if (!facts.call) return;
    summary.calls++;
    if (facts.failed) {
      summary.failed++;
      summary.firstFailed ??= index;
    }
    if (facts.running) summary.running = index;
    summary.added += facts.added;
    summary.removed += facts.removed;
    if (facts.start !== undefined && facts.end !== undefined) {
      start = start === undefined ? facts.start : Math.min(start, facts.start);
      end = end === undefined ? facts.end : Math.max(end, facts.end);
    }
  });
  if (summary.running === undefined && start !== undefined && end !== undefined && end >= start) {
    summary.elapsedMs = end - start;
  }
  return summary;
}

/** Summary derived directly from a server-aggregated `ToolGroupPart` in O(1). */
export function summarizeServerToolGroup(part: ToolGroupPart): ToolGroupSummary {
  return {
    calls: part.calls,
    latest: undefined,
    latestFailed: part.latest_failed === true,
    failed: part.failed,
    firstFailed: undefined,
    running: part.running ? 0 : undefined,
    added: part.added ?? 0,
    removed: part.removed ?? 0,
    elapsedMs: part.running ? undefined : part.duration_ms,
  };
}

/** The id the list's tool expansion intent knows a call by. */
export function expansionToolId(item: TimelineItem): string | undefined {
  if (item.part.type === 'tool') return item.part.id;
  if (item.part.type === 'shell') return item.part.shell_id;
  if (item.part.type === 'tool_group') return item.part.group_id;
  return undefined;
}
