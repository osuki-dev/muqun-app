import { describe, expect, test } from 'bun:test';
import { createAgentTranscriptStore } from '../agent-transcript';
import { parseInboxItem, type TimelineItem, type ToolCallState } from '@/lib/agent-protocol';
import { upsertTimelineItems } from '@/lib/agent-timeline-upsert';
import { summarizeToolGroup } from '@/lib/agent-tool-groups';

let ordinal = 0;
const item = (id: string, extra: Partial<TimelineItem> = {}): TimelineItem => ({
  id,
  message_id: id,
  role: 'assistant',
  ordinal: ordinal++,
  order: id,
  seq: 1,
  updated_ms: 1,
  part: { type: 'text', text: id },
  ...extra,
});

const call = (
  id: string,
  state: ToolCallState = 'completed',
  extra: Partial<Extract<TimelineItem['part'], { type: 'tool' }>> = {}
): TimelineItem =>
  item(id, {
    part: {
      type: 'tool',
      id: `call-${id}`,
      name: 'read',
      input: { filePath: `/src/${id}.ts` },
      content: [],
      metadata: {},
      state,
      ...extra,
    },
  });

const keysOf = (store: ReturnType<typeof createAgentTranscriptStore>) => store.getState().keys;

describe('folding tool calls between messages', () => {
  test('only words and questions end a run; a call changing state never re-splits or re-keys it', () => {
    const store = createAgentTranscriptStore();
    store.getState().configure({ windowStart: 0, status: 'busy' });
    store.getState().setTimeline([item('a0-text'), call('a1', 'running')]);
    expect(keysOf(store)).toEqual(['grp_a0-text', 'grp_a1']);
    const keys = keysOf(store);

    // Streaming, finishing and failing calls, image reads, and thinking between them, stay in one row.
    const imageAsset = {
      src: '/tmp/photo.jpg',
      asset_id: 'ast_1',
      url: '/api/assets/ast_1',
      mime: 'image/jpeg',
    };
    const imageRead = item('a4z-image', {
      image_assets: [imageAsset],
      part: {
        type: 'tool',
        id: 'call-a4z-image',
        name: 'read',
        input: { filePath: '/tmp/photo.jpg' },
        content: [{ type: 'file', uri: 'file:///tmp/photo.jpg', mime: 'image/jpeg' }],
        image_assets: [imageAsset],
        metadata: {},
        state: 'completed',
      },
    });
    store.getState().setTimeline((timeline) =>
      upsertTimelineItems(timeline, [
        call('a1', 'completed'),
        item('a2-thought', { part: { type: 'reasoning', text: 'hm' } }),
        call('a3', 'failed'),
        item('a4-shell', {
          part: { type: 'shell', shell_id: 's', command: 'ls', status: 'running' },
        }),
        imageRead,
      ])
    );
    expect(keysOf(store)).toBe(keys);
    expect(store.getState().rows['grp_a1'].items.map((it) => it.id)).toEqual([
      'a1',
      'a2-thought',
      'a3',
      'a4-shell',
      'a4z-image',
    ]);
    expect(store.getState().rows['grp_a1'].fold).toBe(true);
    expect(store.getState().openGroups['grp_a1']).toBeUndefined();
    expect(store.getState().reasoningKey).toBeUndefined();

    // The agent's words seal it; the next calls start a new run.
    store
      .getState()
      .setTimeline((timeline) =>
        upsertTimelineItems(timeline, [item('a5-text'), call('a6'), call('a7')])
      );
    expect(keysOf(store)).toEqual(['grp_a0-text', 'grp_a1', 'grp_a5-text', 'grp_a6']);

    // A question to the reader and a notice are rows of their own and end a run.
    store.getState().setTimeline((timeline) =>
      upsertTimelineItems(timeline, [
        item('a8-ask', {
          part: {
            type: 'tool',
            id: 'ask',
            name: 'AskUserQuestion',
            input: {},
            content: [],
            metadata: {},
            state: 'running',
          },
        }),
        call('a9'),
        item('b0-status', { part: { type: 'status', text: 'compacted' } }),
        call('b1'),
      ])
    );
    expect(keysOf(store).slice(4)).toEqual(['grp_a8-ask', 'grp_a9', 'grp_b0-status', 'grp_b1']);
  });

  test('an untouched group keeps its row object while a later one streams', () => {
    const store = createAgentTranscriptStore();
    store.getState().configure({ windowStart: 0, status: 'busy' });
    store.getState().setTimeline([call('a1'), call('a2'), item('a3-text'), call('a4', 'running')]);
    const sealed = store.getState().rows['grp_a1'];
    store
      .getState()
      .setTimeline((timeline) => upsertTimelineItems(timeline, [call('a4', 'completed')]));
    expect(store.getState().rows['grp_a1']).toBe(sealed);
    expect(store.getState().rows['grp_a4']).toBeDefined();
  });

  test('a run extended upwards by an older page keeps its key and open state', () => {
    const store = createAgentTranscriptStore();
    const timeline = [item('a0-text'), call('a1'), call('a2'), call('a3'), item('a4-text')];
    store.getState().setTimeline(timeline, 2);
    expect(keysOf(store)).toEqual(['grp_a2', 'grp_a4-text']);
    store.getState().toggleGroup('grp_a2');
    store.getState().configure({ windowStart: 0, status: 'idle' });
    expect(keysOf(store)).toEqual(['grp_a0-text', 'grp_a2', 'grp_a4-text']);
    expect(store.getState().rows['grp_a2'].items.map((it) => it.id)).toEqual(['a1', 'a2', 'a3']);
    expect(store.getState().openGroups['grp_a2']).toBe(true);
  });

  test('the reader opens and closes a group without rebuilding rows', () => {
    const store = createAgentTranscriptStore();
    store.getState().setTimeline([call('a1'), call('a2')]);
    const rows = store.getState().rows;
    store.getState().toggleGroup('grp_a1');
    expect(store.getState().openGroups['grp_a1']).toBe(true);
    expect(store.getState().rows).toBe(rows);
    store.getState().setTimeline((timeline) => upsertTimelineItems(timeline, [call('a3')]));
    expect(store.getState().openGroups['grp_a1']).toBe(true);
    store.getState().toggleGroup('grp_a1');
    expect(store.getState().openGroups['grp_a1']).toBe(false);
    store.getState().revealInGroup('grp_a1', 'a2');
    expect(store.getState().openGroups['grp_a1']).toBe(true);
    expect(store.getState().reveal).toEqual({ key: 'grp_a1', itemId: 'a2' });
  });

  test('grouping off gives every call its own row again', () => {
    const store = createAgentTranscriptStore();
    store.getState().setTimeline([call('a1'), call('a2'), item('a3-text')]);
    expect(keysOf(store)).toEqual(['grp_a1', 'grp_a3-text']);
    store.getState().setGrouping(false);
    expect(keysOf(store)).toEqual(['grp_a1', 'grp_a2', 'grp_a3-text']);
    expect(store.getState().rows['grp_a1'].fold).toBeUndefined();
  });

  test('a prompt still in the inbox ends the run before it', () => {
    const store = createAgentTranscriptStore();
    store.getState().setTimeline([call('a1'), call('a2')]);
    store.getState().setInbox([
      parseInboxItem({
        id: 'msg_q',
        sessionID: 'ses',
        type: 'user',
        payload: { text: 'next' },
        delivery: 'queue',
      })!,
    ]);
    const keys = keysOf(store);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe('grp_a1');
    expect(store.getState().rows['grp_a1'].items).toHaveLength(2);
    expect(store.getState().rows[keys[1]].role).toBe('user');
  });
});

describe('a folded group line', () => {
  test('counts calls, failures, edits and elapsed time, and waits for running calls', () => {
    const edit = item('e', {
      part: {
        type: 'tool',
        id: 'edit',
        name: 'edit',
        input: { filePath: '/a.ts', oldString: 'a\nb', newString: 'a\nb\nc' },
        content: [],
        metadata: {},
        state: 'completed',
        time: { ran: 1_000, completed: 2_000 },
      },
    });
    const failedShell = item('s', {
      part: {
        type: 'tool',
        id: 'sh',
        name: 'bash',
        input: { command: 'pnpm test' },
        content: [],
        metadata: { exit: 1 },
        state: 'completed',
        time: { ran: 2_500, completed: 7_000 },
      },
    });
    const thought = item('t', { part: { type: 'reasoning', text: 'next' } });
    const settled = summarizeToolGroup([edit, failedShell, thought]);
    expect(settled.calls).toBe(2);
    expect(settled.failed).toBe(1);
    expect(settled.firstFailed).toBe(1);
    expect(settled.added).toBe(3);
    expect(settled.removed).toBe(2);
    expect(settled.elapsedMs).toBe(6_000);
    expect(settled.latest).toBe(2);
    expect(summarizeToolGroup([edit, failedShell, thought], false).latest).toBe(1);

    const live = summarizeToolGroup([edit, call('r', 'running')]);
    expect(live.running).toBe(1);
    expect(live.elapsedMs).toBeUndefined();
  });

  test('folds image tool calls inside the group and does not count a failed edit as lines changed', () => {
    const picture = call('p', 'completed', {
      content: [{ type: 'file', uri: 'file:///shot.png', mime: 'image/png' }],
    });
    const failedEdit = item('f', {
      part: {
        type: 'tool',
        id: 'fe',
        name: 'edit',
        input: { filePath: '/a.ts', oldString: 'a', newString: 'b' },
        content: [],
        metadata: {},
        state: 'failed',
        error: { name: 'ToolError', message: 'no match' },
      },
    });
    const summary = summarizeToolGroup([call('a'), picture, failedEdit]);
    expect(summary.calls).toBe(3);
    expect('media' in summary).toBe(false);
    expect(summary.added).toBe(0);
    expect(summary.failed).toBe(1);
    expect(summary.latestFailed).toBe(true);
  });
});
