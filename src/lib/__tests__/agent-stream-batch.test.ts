import { describe, expect, test } from 'bun:test';
import { AGENT_STREAM_BATCH_MS, createAgentStreamBatch } from '../agent-stream-batch';
import {
  parseAgentDomainEvent,
  sortTimeline,
  type AgentDomainEvent,
  type TimelineItem,
} from '../agent-protocol';
import {
  agentPromptUsesOptimisticRow,
  filterUpsertItemsForGroupedTimeline,
  reconcileAgentSnapshotPending,
  upsertTimelineItems,
} from '../agent-timeline-upsert';

function item(id: string, seq: number, extra: Partial<TimelineItem> = {}): TimelineItem {
  return {
    id,
    message_id: id,
    ordinal: 0,
    role: 'assistant',
    part: { type: 'text', text: `revision ${seq}` },
    seq,
    updated_ms: seq,
    ...extra,
  };
}
function update(items: TimelineItem[], asid = 'session'): AgentDomainEvent {
  return {
    type: 'agent.timeline.upsert',
    asid,
    seq: Math.max(...items.map((row) => row.seq)),
    items,
  };
}

describe('stream presentation batches', () => {
  test('a ByPath attachment acknowledgement replaces the optimistic bubble and survives replay', () => {
    const pending = item('temp_photo', 1, {
      role: 'user',
      part: { type: 'text', text: 'Look at this' },
      attachments: ['/uploads/photo.webp'],
      row_key: 'temp_photo',
    });
    const confirmed = item('confirmed_photo', 2, {
      role: 'user',
      part: {
        type: 'text',
        text: 'Look at this\n\nAttached files (on this host):\n- /uploads/photo.webp',
      },
    });
    const result = upsertTimelineItems([pending], [confirmed]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('confirmed_photo');
    expect(result[0].row_key).toBe('temp_photo');
    expect(result[0].part).toEqual(pending.part);
    expect(result[0].attachments).toEqual(pending.attachments);
    expect(upsertTimelineItems(result, [confirmed])).toEqual(result);
    const different = {
      ...confirmed,
      part: {
        type: 'text' as const,
        text: 'Look at this\n\nAttached files (on this host):\n- /uploads/other.webp',
      },
    };
    expect(upsertTimelineItems([pending], [different])).toHaveLength(2);
  });
  test('OpenCode tail replay keeps both intentional sends exactly once', () => {
    const text = { type: 'text' as const, text: 'repeat' };
    const first = item('message_1', 8, { role: 'user', part: text });
    const pending = item('temp_usr_2', 21, { role: 'user', part: text });
    const second = item('message_2', 2, { role: 'user', part: text });
    let timeline = agentPromptUsesOptimisticRow('opencode') ? [first, pending] : [first];
    const live = createAgentStreamBatch((event) => {
      if (event.type === 'agent.timeline.upsert')
        timeline = upsertTimelineItems(timeline, event.items);
    });
    const deliver = (seq: number, rows: TimelineItem[]) => {
      // Older OpenCode Gateways refetched the latest messages, then broadcast
      // their one-based page positions beside the real event sequence.
      const event = parseAgentDomainEvent('agent.timeline.upsert', { asid: 's', seq, items: rows });
      if (!event) throw new Error('Expected timeline event');
      live.push(event);
      live.flush();
    };
    deliver(20, [{ ...first, seq: 1 }]);
    expect(timeline.map((row) => row.id)).toEqual([first.id]);
    deliver(22, [{ ...first, seq: 1 }, second]);
    deliver(22, [{ ...first, seq: 1 }, second]);
    expect(timeline.map((row) => row.id)).toEqual([first.id, second.id]);
  });

  test('200 revisions of two parts produce one update with the complete latest values', () => {
    const events: AgentDomainEvent[] = [];
    const batch = createAgentStreamBatch((event) => events.push(event));
    for (let seq = 1; seq <= 100; seq++) {
      batch.push(update([item('a', seq), item('b', seq)]));
    }
    expect(events).toHaveLength(0);
    batch.flush();
    expect(events).toEqual([update([item('a', 100), item('b', 100)])]);
  });

  test('completion and deletion flush pending text before their immediate delivery', () => {
    const events: AgentDomainEvent[] = [];
    const batch = createAgentStreamBatch((event) => events.push(event));
    const removed: AgentDomainEvent = {
      type: 'agent.timeline.removed',
      asid: 'session',
      seq: 3,
      ids: ['a'],
    };
    const idle: AgentDomainEvent = {
      type: 'agent.status.changed',
      asid: 'session',
      seq: 4,
      status: 'idle',
    };
    batch.push(update([item('a', 2)]));
    batch.push(removed);
    batch.push(idle);
    batch.flush();
    expect(events).toEqual([update([item('a', 2)]), removed, idle]);
  });

  test('different sessions never share a batch', () => {
    const events: AgentDomainEvent[] = [];
    const batch = createAgentStreamBatch((event) => events.push(event));
    batch.push(update([item('a', 1)], 'one'));
    batch.push(update([item('a', 2)], 'two'));
    batch.flush();
    expect(events).toEqual([update([item('a', 1)], 'one'), update([item('a', 2)], 'two')]);
  });

  test('a stale replay does not replace a newer buffered revision', () => {
    const events: AgentDomainEvent[] = [];
    const batch = createAgentStreamBatch((event) => events.push(event));
    batch.push(update([item('a', 9)]));
    batch.push(update([item('a', 5)]));
    batch.flush();
    expect(events).toEqual([update([item('a', 9)])]);
  });

  test('the final partial batch is delivered by the timer; leaving cancels delivery', async () => {
    const events: AgentDomainEvent[] = [];
    const batch = createAgentStreamBatch((event) => events.push(event));
    batch.push(update([item('a', 1)]));
    await new Promise((resolve) => setTimeout(resolve, AGENT_STREAM_BATCH_MS + 30));
    expect(events).toHaveLength(1);
    batch.push(update([item('a', 2)]));
    batch.cancel();
    await new Promise((resolve) => setTimeout(resolve, AGENT_STREAM_BATCH_MS + 30));
    expect(events).toHaveLength(1);
  });
});

describe('timeline revision merge', () => {
  test('upload-path optimistic images duplicate data-URI exports; attachment sends must not add them', () => {
    const optimistic = item('temp_photo', 1, {
      role: 'user',
      part: { type: 'text', text: 'Look at this' },
      attachments: ['/uploads/photo.png'],
    });
    const canonical = item('native_photo', 2, {
      role: 'user',
      part: optimistic.part,
      attachments: ['data:image/png;base64,QUFB'],
    });
    // Retain the exact matcher: widening it would claim unrelated real images.
    expect(upsertTimelineItems([optimistic], [canonical])).toHaveLength(2);
    const pendingTimeline = agentPromptUsesOptimisticRow('codex', optimistic.attachments)
      ? [optimistic]
      : [];
    expect(upsertTimelineItems(pendingTimeline, [canonical])).toEqual([canonical]);
    expect(agentPromptUsesOptimisticRow('codex')).toBe(true);
    expect(agentPromptUsesOptimisticRow('claude', [])).toBe(true);
    // Paths alone cannot establish attachment MIME; non-images use the same
    // explicit composer pending UI, not a guessed suffix classification.
    expect(agentPromptUsesOptimisticRow('codex', ['/uploads/file.bin'])).toBe(false);
  });

  test('same text, different images, identical repeats and incomplete exports retain every native ID', () => {
    const text = { type: 'text' as const, text: 'Look at this' };
    const originals = [
      item('native_1', 1, {
        role: 'user',
        part: text,
        attachments: ['data:image/png;base64,QUFB'],
      }),
      item('native_2', 2, {
        role: 'user',
        part: text,
        attachments: ['data:image/png;base64,QUFC'],
      }),
      item('native_3', 3, {
        role: 'user',
        part: text,
        attachments: ['data:image/png;base64,QUFB'],
      }),
      item('native_4', 4, {
        role: 'user',
        part: text,
        attachments: ['data:image/png;base64,QUFB', 'data:image/png;base64,QUFC'],
      }),
      item('native_partial', 5, {
        role: 'user',
        part: text,
        attachments: ['data:image/png;base64,QUFB'],
      }),
      item('native_no_export', 6, { role: 'user', part: text }),
    ];
    let timeline: TimelineItem[] = [];
    for (const native of originals) timeline = upsertTimelineItems(timeline, [native]);
    expect(timeline).toEqual(sortTimeline(originals));
    expect(upsertTimelineItems(timeline, originals)).toEqual(timeline);
    expect(timeline.every((row) => row.part === text)).toBe(true);
  });
  test('updating a part preserves history identities and does not mutate the previous snapshot', () => {
    const previous = [item('a', 1), item('b', 1)];
    const next = upsertTimelineItems(previous, [item('b', 2)]);
    expect(next[0]).toBe(previous[0]);
    expect(next[1].seq).toBe(2);
    expect(previous[1].seq).toBe(1);
  });

  test('catch-up revisions win over older buffered output', () => {
    const previous = [item('a', 9)];
    expect(upsertTimelineItems(previous, [item('a', 5)])).toBe(previous);
  });

  test('new rows and changed ordinals are sorted, repeated ids are not duplicated', () => {
    const previous = [item('b', 1), item('c', 1)];
    const next = upsertTimelineItems(previous, [item('a', 1), item('a', 2)]);
    expect(next.map((row) => row.id)).toEqual(['a', 'b', 'c']);
    expect(next[0].seq).toBe(2);
    const parts = [
      item('a', 1, { message_id: 'm', ordinal: 0 }),
      item('b', 1, { message_id: 'm', ordinal: 1 }),
    ];
    expect(
      upsertTimelineItems(parts, [item('a', 2, { message_id: 'm', ordinal: 2 })]).map(
        (row) => row.id
      )
    ).toEqual(['b', 'a']);
  });

  test('an optimistic acknowledgement keeps its visual identity and order', () => {
    const optimistic = item('temp_user', 0, {
      role: 'user',
      order: 'b',
      part: { type: 'text', text: 'hello' },
    });
    const acknowledged = item('z', 2, { role: 'user', part: { type: 'text', text: 'hello' } });
    const next = upsertTimelineItems([item('a', 1), optimistic, item('c', 1)], [acknowledged]);
    expect(next.map((row) => row.id)).toEqual(['a', 'z', 'c']);
    expect(next[1].row_key).toBe('temp_user');
    expect(next[1].order).toBe('b');
  });
});

test('a new-session snapshot cannot erase the first prompt or rewind arriving output', () => {
  const prompt = item('temp_usr_first', 1, {
    role: 'user',
    row_key: 'temp_usr_first',
    order: 'a',
    attachments: ['/uploads/original.png'],
    part: { type: 'text', text: 'Keep my original message' },
  });
  const emptySnapshot = upsertTimelineItems([prompt], []);
  expect(emptySnapshot).toEqual([prompt]);
  const answer = item('z', 8);
  const live = upsertTimelineItems(emptySnapshot, [answer]);
  const canonical = item('user-server-id', 2, {
    role: 'user',
    attachments: prompt.attachments,
    part: prompt.part,
  });
  const snapshot = [canonical, item('z', 3)];
  const confirmed = upsertTimelineItems(live, snapshot);
  expect(confirmed).toHaveLength(2);
  expect(confirmed[0]).toMatchObject({
    id: 'user-server-id',
    row_key: 'temp_usr_first',
    order: 'a',
    part: prompt.part,
    attachments: prompt.attachments,
  });
  expect(confirmed[1]).toEqual(answer);
  expect(upsertTimelineItems(confirmed, snapshot)).toEqual(confirmed);
});

describe('snapshot and local send races', () => {
  const pending = item('temp_usr_pending', 21, {
    role: 'user',
    part: { type: 'text', text: 'Repeat this request' },
    row_key: 'temp_usr_pending',
    order: 'msg_021',
  });

  test('snapshots cannot erase an unconfirmed send before or after ACK', () => {
    const previous = [item('deleted_history', 10), pending];
    const beforeAck = reconcileAgentSnapshotPending(previous, []);
    expect(beforeAck).toEqual([pending]);
    // An unrelated later event does not prove the user-message echo has arrived.
    const unrelated = item('later_output', 30);
    const afterAck = reconcileAgentSnapshotPending(beforeAck, [unrelated]);
    expect(afterAck.find((row) => row.id === pending.id)).toEqual(pending);
    expect(afterAck.find((row) => row.id === unrelated.id)).toEqual(unrelated);
    // Repeated snapshots can replace canonical history without erasing the send.
    expect(reconcileAgentSnapshotPending(afterAck, [])).toEqual([pending]);
  });

  test('a historical identical prompt cannot acknowledge a new send', () => {
    const older = { ...pending, id: 'historical', seq: 5, row_key: undefined };
    const result = reconcileAgentSnapshotPending([pending], [older]);
    expect(result.map((row) => row.id).sort()).toEqual(['historical', 'temp_usr_pending']);
  });

  test('a canonical snapshot acknowledgment retains the visible row identity', () => {
    const confirmed = { ...pending, id: 'confirmed', seq: 22, row_key: undefined };
    const result = reconcileAgentSnapshotPending([pending], [confirmed]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('confirmed');
    expect(result[0].row_key).toBe(pending.row_key);
    expect(result[0].order).toBe(pending.order);
  });

  test('rollback, deletion and explicit local removal cannot resurrect pending rows', () => {
    expect(reconcileAgentSnapshotPending([pending], [], true)).toEqual([]);
    expect(reconcileAgentSnapshotPending([], [])).toEqual([]);
    expect(reconcileAgentSnapshotPending([item('removed_canonical', 10)], [])).toEqual([]);
  });
});

describe('grouped timeline stream batching and covered-activity deduplication', () => {
  const groupRow = (
    firstId: string,
    lastId: string,
    calls: number,
    seq: number,
    messageId = 'msg_1'
  ): TimelineItem => ({
    id: `grp_${firstId}`,
    message_id: messageId,
    ordinal: 0,
    role: 'assistant',
    seq,
    updated_ms: seq,
    part: {
      type: 'tool_group',
      group_id: `grp_${firstId}`,
      first_item_id: firstId,
      last_item_id: lastId,
      sort_rank: 2,
      calls,
      thoughts: 0,
      item_count: calls,
      failed: 0,
      running: true,
    },
  });

  const rawTool = (id: string, seq: number, ordinal: number, name = 'read'): TimelineItem => ({
    id,
    message_id: 'msg_1',
    ordinal,
    role: 'assistant',
    seq,
    updated_ms: seq,
    part: {
      type: 'tool',
      id: `call_${id}`,
      name,
      input: {},
      content: [],
      metadata: {},
      state: 'completed',
    },
  });

  test('coalesces streaming groups by id alongside items and ignores stale group revisions', () => {
    const events: AgentDomainEvent[] = [];
    const batch = createAgentStreamBatch((event) => events.push(event));
    batch.push({
      type: 'agent.timeline.upsert',
      asid: 'ses_1',
      seq: 10,
      items: [rawTool('t1', 10, 0)],
      groups: [groupRow('t1', 't1', 1, 10)],
    });
    batch.push({
      type: 'agent.timeline.upsert',
      asid: 'ses_1',
      seq: 12,
      items: [rawTool('t2', 12, 1)],
      groups: [groupRow('t1', 't2', 2, 12)],
    });
    // Stale group revision seq=11 cannot overwrite seq=12.
    batch.push({
      type: 'agent.timeline.upsert',
      asid: 'ses_1',
      seq: 11,
      items: [],
      groups: [groupRow('t1', 't1', 1, 11)],
    });
    batch.flush();
    expect(events).toHaveLength(1);
    const flushed = events[0];
    if (flushed?.type !== 'agent.timeline.upsert') throw new Error('expected upsert');
    expect(flushed.seq).toBe(12);
    expect(flushed.groups).toHaveLength(1);
    expect(flushed.groups?.[0]?.part.type === 'tool_group' && flushed.groups[0].part.calls).toBe(2);
  });

  test('filters raw activity items when server groups arrive and removes raw items covered by a tool_group', () => {
    const t1 = rawTool('msg_1:t1', 1, 0);
    const t2 = rawTool('msg_1:t2', 2, 1);
    const question = rawTool('msg_1:ask', 3, 2, 'AskUserQuestion');
    const textReply = item('msg_1:text', 4, { message_id: 'msg_1', ordinal: 3 });
    const grp = groupRow('msg_1:t1', 'msg_1:t2', 2, 5);

    const filtered = filterUpsertItemsForGroupedTimeline([t1, t2, question, textReply], [grp]);
    expect(filtered.map((row) => row.id)).toEqual(['msg_1:ask', 'msg_1:text', 'grp_msg_1:t1']);

    // If a session previously held raw activity items [t1, t2] before grp_msg_1:t1 arrived,
    // upserting grp_msg_1:t1 replaces the covered raw activity span cleanly without duplicates.
    const deduplicated = upsertTimelineItems([t1, t2], filtered);
    expect(deduplicated.map((row) => row.id)).toEqual(['grp_msg_1:t1', 'msg_1:ask', 'msg_1:text']);
  });
});
