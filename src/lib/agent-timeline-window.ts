import type { TimelineItem } from './agent-protocol';
import { drawnRowKey } from './agent-timeline-upsert';
import { timelineItemClass } from './agent-tool-groups';

/**
 * Hard raw-item ceiling for a single client-side window step so a pathological
 * multi-thousand-call tool loop stays bounded during layout.
 */
const MAX_WINDOW_RAW_ITEMS = 800;

export function effectiveWindowClass(item: TimelineItem) {
  if (
    item.part.type === 'text' &&
    !item.part.text.trim() &&
    !item.attachments?.length &&
    !item.image_assets?.length
  ) {
    return 'invisible' as const;
  }
  if (item.part.type === 'shell') {
    const mirrorId = `shell_${item.part.shell_id}`;
    if (item.id === mirrorId && item.message_id === mirrorId) {
      return 'invisible' as const;
    }
  }
  if (item.part.type === 'tool_group') {
    return 'standalone' as const;
  }
  return timelineItemClass(item);
}

/**
 * Start index of the newest `pageBlocks` visible rows inside `items[0..endIndex)`.
 *
 * When `grouping` is enabled, a contiguous run of `'activity'` items (tool
 * calls, reasoning, diffs, shells, todos) between two messages folds into a
 * single visible row on screen, so counting raw items collapsed an entire
 * 40-call turn into one row and left the screen blank. Walking by visible
 * blocks keeps the full activity run intact and includes surrounding turns.
 */
function blockWindowStartBefore(
  items: readonly TimelineItem[],
  endIndex: number,
  pageBlocks: number,
  grouping: boolean
): number {
  const end = Math.max(0, Math.min(endIndex, items.length));
  if (pageBlocks <= 0 || end === 0) return end;
  if (!grouping) return Math.max(0, end - pageBlocks);

  let blocks = 0;
  let inActivity = false;
  let rawCount = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (rawCount >= MAX_WINDOW_RAW_ITEMS) return i + 1;
    const kind = effectiveWindowClass(items[i]);
    if (kind === 'invisible') {
      if (blocks >= pageBlocks && !inActivity) return i + 1;
      rawCount++;
      continue;
    }
    if (kind === 'activity') {
      if (inActivity) {
        rawCount++;
        continue;
      }
      if (blocks >= pageBlocks) return i + 1;
      blocks++;
      inActivity = true;
      rawCount++;
      continue;
    }
    inActivity = false;
    if (blocks >= pageBlocks) return i + 1;
    blocks++;
    rawCount++;
  }
  return 0;
}

export function newestWindowStart(
  items: readonly TimelineItem[],
  pageBlocks: number,
  grouping = true
): number {
  return blockWindowStartBefore(items, items.length, pageBlocks, grouping);
}

export function earlierWindowStart(
  items: readonly TimelineItem[],
  currentStart: number,
  pageBlocks: number,
  grouping = true
): number {
  return blockWindowStartBefore(items, currentStart, pageBlocks, grouping);
}

/**
 * Keeps a silent snapshot correction anchored to the first canonical row that
 * was visible before the replacement. A missing anchor falls back to the
 * newest history page counted in visible rows.
 *
 * The anchor is the row as drawn, not its id: a replacement can re-id a row
 * it carries the key of (`carryDrawnRowKeys`), and the reader's page must
 * not jump to the newest one over that.
 */
export function windowStartForSnapshot(
  previous: readonly TimelineItem[],
  previousWindowStart: number,
  next: readonly TimelineItem[],
  pageSize: number,
  grouping = true
): number {
  const anchor = previous[previousWindowStart];
  const anchorKey = anchor ? drawnRowKey(anchor) : undefined;
  const anchorIndex = anchorKey ? next.findIndex((item) => drawnRowKey(item) === anchorKey) : -1;
  return anchorIndex >= 0 ? anchorIndex : newestWindowStart(next, pageSize, grouping);
}
