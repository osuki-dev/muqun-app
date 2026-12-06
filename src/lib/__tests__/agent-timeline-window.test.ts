import { describe, expect, test } from 'bun:test';
import {
  earlierWindowStart,
  newestWindowStart,
  windowStartForSnapshot,
} from '../agent-timeline-window';
import type { TimelineItem } from '@/lib/agent-protocol';

const item = (id: string, extra: Partial<TimelineItem> = {}): TimelineItem => ({
  id,
  message_id: 'message',
  role: 'assistant',
  ordinal: 0,
  seq: 1,
  updated_ms: 1,
  part: { type: 'text', text: id },
  ...extra,
});

const tool = (id: string, name = 'edit'): TimelineItem =>
  item(id, {
    part: {
      type: 'tool',
      id: `call-${id}`,
      name,
      input: {},
      content: [],
      metadata: {},
      state: 'completed',
    },
  });

const thought = (id: string): TimelineItem =>
  item(id, {
    part: { type: 'reasoning', text: 'thinking' },
  });

describe('windowStartForSnapshot', () => {
  test('moves the window with its existing top-row anchor', () => {
    expect(
      windowStartForSnapshot(
        [item('first'), item('anchor'), item('last')],
        1,
        [item('new-first'), item('anchor'), item('last')],
        40
      )
    ).toBe(1);
  });

  test('follows an anchor the replacement re-ids but still draws under its key', () => {
    expect(
      windowStartForSnapshot(
        [item('first'), item('anchor'), item('last')],
        1,
        [item('new-first'), { ...item('re-id'), row_key: 'anchor' }, item('last')],
        40
      )
    ).toBe(1);
  });

  test('falls back to the newest page when the anchor is absent', () => {
    expect(
      windowStartForSnapshot(
        [item('first'), item('missing')],
        1,
        Array.from({ length: 50 }, (_, index) => item(String(index))),
        40
      )
    ).toBe(10);
  });

  test('falls back to the newest page when the previous window is empty', () => {
    expect(
      windowStartForSnapshot(
        [],
        0,
        Array.from({ length: 50 }, (_, index) => item(String(index))),
        40
      )
    ).toBe(10);
  });

  test('counts a folded tool and reasoning run as a single visible row and never splits it', () => {
    const timeline: TimelineItem[] = [];
    for (let turn = 0; turn < 5; turn++) {
      timeline.push(item(`prompt-${turn}`, { role: 'user' }));
      for (let i = 0; i < 41; i++) {
        timeline.push(i % 4 === 0 ? thought(`r-${turn}-${i}`) : tool(`t-${turn}-${i}`));
      }
      if (turn < 4) {
        timeline.push(item(`reply-${turn}`));
      }
    }
    // 5 turns total = 4 * 3 + 2 = 14 visible rows (across 214 raw items).
    // A 40-block initial window keeps the entire 214-item transcript visible.
    expect(newestWindowStart(timeline, 40, true)).toBe(0);

    // Asking for 5 visible blocks includes turn 4 (prompt + 41-item activity = 2)
    // plus turn 3 (prompt + 41-item activity + reply = 3), starting at prompt-3.
    const start5 = newestWindowStart(timeline, 5, true);
    expect(timeline[start5]?.id).toBe('prompt-3');

    // Asking for 4 visible blocks stops at the start of turn 3's activity run
    // without cutting its 41 tool/reasoning items in half.
    const start4 = newestWindowStart(timeline, 4, true);
    expect(timeline[start4]?.id).toBe('r-3-0');

    // Stepping earlier by 3 visible blocks from start5 lands cleanly on prompt-2.
    const prev = earlierWindowStart(timeline, start5, 3, true);
    expect(timeline[prev]?.id).toBe('prompt-2');

    // With grouping disabled, raw item counts apply as before.
    expect(newestWindowStart(timeline, 40, false)).toBe(timeline.length - 40);
  });

  test('treats question tools as standalone boundaries and skips shell mirrors', () => {
    const timeline: TimelineItem[] = [
      item('prompt', { role: 'user' }),
      tool('read-1', 'read'),
      tool('ask-1', 'AskUserQuestion'),
      tool('edit-1', 'edit'),
      item('shell_sh1', {
        message_id: 'shell_sh1',
        part: { type: 'shell', shell_id: 'sh1', command: 'ls', status: 'exited' },
      }),
    ];
    // 4 visible blocks: prompt, read-1, ask-1, edit-1 (shell_sh1 mirror is invisible).
    expect(newestWindowStart(timeline, 2, true)).toBe(2);
    expect(timeline[2]?.id).toBe('ask-1');
  });

  test('sizes a 150-call server tool_group as 1 visible block and never starves earlier turns on pull-down', () => {
    const timeline: TimelineItem[] = [];
    for (let turn = 0; turn < 20; turn++) {
      timeline.push(item(`prompt-${turn}`, { message_id: `u-${turn}`, role: 'user' }));
      timeline.push(
        item(`grp_t-${turn}-0`, {
          message_id: `a-${turn}`,
          part: {
            type: 'tool_group',
            group_id: `grp_t-${turn}-0`,
            first_item_id: `t-${turn}-0`,
            last_item_id: `t-${turn}-149`,
            sort_rank: 0,
            calls: 150,
            thoughts: 25,
            item_count: 175,
            failed: 0,
          },
        })
      );
      timeline.push(item(`reply-${turn}`, { message_id: `a-${turn}`, ordinal: 1 }));
    }
    // 20 turns * 3 visible blocks (prompt + 150-call tool_group + reply) = 60 visible blocks.
    // Initial 40-block window starts at index 20 (turn 6's reply), keeping 13+ full turns visible.
    const start40 = newestWindowStart(timeline, 40, true);
    expect(start40).toBe(20);
    expect(timeline[start40]?.id).toBe('reply-6');

    // Pulling down by 40 visible blocks reaches index 0 (all earlier turns) in a single step.
    expect(earlierWindowStart(timeline, start40, 40, true)).toBe(0);
    // Stepping earlier by 6 visible blocks lands cleanly 2 full turns earlier.
    const prev6 = earlierWindowStart(timeline, start40, 6, true);
    expect(prev6).toBe(14);
    expect(timeline[prev6]?.id).toBe('reply-4');
  });
});
