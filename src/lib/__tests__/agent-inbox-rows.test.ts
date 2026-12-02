import { describe, expect, test } from 'bun:test';
import {
  inboxItemAttachments,
  inboxItemRecallAttachments,
  parseInboxItem,
  stripLeadingImagePlaceholders,
  type TimelineItem,
} from '../agent-protocol';
import { agentPromptUsesOptimisticRow, inboxTimelineRows } from '../agent-timeline-upsert';
import { createAgentTranscriptStore, resolveQueueActiveIndex } from '@/stores/agent-transcript';

const UPLOAD = '/home/me/.local/share/muqun-gateway/uploads/photo-1.png';

const inbox = (id: string, payload: unknown, delivery = 'queue', type = 'user') =>
  parseInboxItem({ id, sessionID: 'ses', type, payload, delivery })!;

describe('inboxItemAttachments', () => {
  test('a newer Gateway resolves files like a transcript row; the rest are named chips', () => {
    const original = '/api/agent-images/ai_0a/original';
    const item = parseInboxItem({
      id: 'inbox_1',
      sessionID: 'thr',
      type: 'user',
      delivery: 'queue',
      payload: {
        text: 'Look at this',
        files: [
          { uri: `file://${UPLOAD}`, name: 'x.png', mime: 'image/png' },
          { uri: 'file:///home/me/.local/share/muqun-gateway/uploads/y.png', name: 'y.png' },
        ],
      },
      attachments: [original, 'file:///home/me/.local/share/muqun-gateway/uploads/y.png'],
      image_assets: [
        {
          src: original,
          asset_id: 'ai_0a',
          url: original,
          mime: 'image/png',
          thumbnail_url: '/api/agent-images/ai_0a/thumbnail',
        },
      ],
    })!;
    expect(item.attachments).toHaveLength(2);
    expect(item.image_assets?.[0].thumbnail_url).toBe('/api/agent-images/ai_0a/thumbnail');
    const files = inboxItemAttachments(item);
    expect(files.map(({ uri, name, image }) => ({ uri, name, image }))).toEqual([
      { uri: original, name: 'x.png', image: true },
      {
        uri: 'file:///home/me/.local/share/muqun-gateway/uploads/y.png',
        name: 'y.png',
        image: false,
      },
    ]);
    expect(files[0].asset?.asset_id).toBe('ai_0a');
    const [row] = inboxTimelineRows([item], []);
    expect(row.attachments).toEqual(item.attachments!);
    expect(row.image_assets).toBe(item.image_assets!);
    expect(row.attachment_files).toEqual([
      { name: 'x.png', image: true },
      { name: 'y.png', image: false },
    ]);
  });

  test('reads OpenCode stored files: upload path first, inline image bytes as fallback', () => {
    const item = inbox('msg_1', {
      text: 'look',
      files: [
        {
          data: 'iVBORw0KGgo=',
          mime: 'image/png',
          source: { type: 'uri', uri: `file://${UPLOAD}` },
        },
        { data: 'R0lGODlh', mime: 'image/gif', source: { type: 'inline' }, name: 'pasted.gif' },
        {
          data: 'JVBERi0=',
          mime: 'application/pdf',
          source: { type: 'uri', uri: 'file:///srv/report%20final.pdf' },
          name: 'report final.pdf',
        },
      ],
    });
    expect(inboxItemAttachments(item)).toEqual([
      { uri: UPLOAD, name: 'photo-1.png', mime: 'image/png', image: true },
      { uri: 'data:image/gif;base64,R0lGODlh', name: 'pasted.gif', mime: 'image/gif', image: true },
      {
        uri: '/srv/report final.pdf',
        name: 'report final.pdf',
        mime: 'application/pdf',
        image: false,
      },
    ]);
  });

  test('reads the Gateway queue input shape and skips unusable entries', () => {
    const item = inbox('q_1', {
      text: '',
      files: [
        { uri: `file://${UPLOAD}`, name: 'photo-1.png' },
        { uri: '/outside/notes.txt', name: 'notes.txt', mime: 'text/plain' },
        { name: 'no-source.png' },
        'junk',
        null,
      ],
    });
    expect(inboxItemAttachments(item)).toEqual([
      { uri: UPLOAD, name: 'photo-1.png', image: true },
      { uri: '/outside/notes.txt', name: 'notes.txt', mime: 'text/plain', image: false },
    ]);
    expect(inboxItemAttachments(inbox('q_2', 'plain text'))).toEqual([]);
    expect(inboxItemAttachments(inbox('q_3', { text: 'x', files: 'nope' }))).toEqual([]);
  });

  test('inboxItemRecallAttachments prefers host upload paths over rewritten API URLs and keeps assets', () => {
    const original = '/api/agent-images/ai_0a/original';
    const item = parseInboxItem({
      id: 'inbox_recall',
      sessionID: 'thr',
      type: 'user',
      delivery: 'queue',
      payload: {
        text: '[Image #1] [Image #2] Check both files',
        files: [
          {
            uri: 'file:///home/me/.local/share/muqun-gateway/uploads/spec.pdf',
            name: 'spec.pdf',
            mime: 'application/pdf',
          },
          { uri: `file://${UPLOAD}`, name: 'shot.png', mime: 'image/png' },
        ],
      },
      attachments: ['file:///home/me/.local/share/muqun-gateway/uploads/spec.pdf', original],
      image_assets: [
        {
          src: original,
          asset_id: 'ai_0a',
          url: original,
          mime: 'image/png',
          thumbnail_url: '/api/agent-images/ai_0a/thumbnail',
        },
      ],
    })!;
    expect(inboxItemRecallAttachments(item)).toEqual([
      {
        remotePath: '/home/me/.local/share/muqun-gateway/uploads/spec.pdf',
        name: 'spec.pdf',
        mime: 'application/pdf',
      },
      {
        remotePath: UPLOAD,
        name: 'shot.png',
        mime: 'image/png',
        asset: item.image_assets![0],
      },
    ]);
    expect(stripLeadingImagePlaceholders('[Image #1] [Image #2] Check both files')).toBe(
      'Check both files'
    );
    expect(stripLeadingImagePlaceholders('[Image #1]')).toBe('');
  });
});

describe('inboxTimelineRows', () => {
  const temp = (text: string): TimelineItem => ({
    id: `temp_usr_${text}`,
    message_id: 'm',
    ordinal: 0,
    seq: 1,
    updated_ms: 1,
    role: 'user',
    part: { type: 'text', text },
  });

  test('a queued send never draws an optimistic row of its own', () => {
    expect(agentPromptUsesOptimisticRow('codex', undefined, 'queue')).toBe(false);
    expect(agentPromptUsesOptimisticRow('codex', ['/x.png'], 'steer')).toBe(false);
    expect(agentPromptUsesOptimisticRow('codex', [], 'steer')).toBe(true);
  });

  test('rows carry the inbox id and files, skip non-prompts and keep identity', () => {
    const queued = inbox('msg_a', { text: 'later', files: [{ uri: `file://${UPLOAD}` }] });
    const items = [queued, inbox('msg_b', { text: '' }, 'steer', 'compaction')];
    const rows = inboxTimelineRows(items, []);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'inbox_msg_a',
      row_key: 'inbox_msg_a',
      role: 'user',
      queued: true,
      attachments: [UPLOAD],
      inbox: { id: 'msg_a', delivery: 'queue' },
    });
    expect(inboxTimelineRows(items, [])[0]).toBe(rows[0]);
  });

  test('an optimistic steer row with the same text is drawn once, one twin per row', () => {
    const items = [
      inbox('msg_1', { text: 'same' }, 'steer'),
      inbox('msg_2', { text: 'same' }, 'steer'),
      inbox('msg_3', { text: 'same', files: [{ uri: UPLOAD }] }, 'steer'),
    ];
    const rows = inboxTimelineRows(items, [temp('same')]);
    expect(rows.map((row) => row.inbox?.id)).toEqual(['msg_1', 'msg_2', 'msg_3']);
    expect(rows[0]).toMatchObject({ id: temp('same').id, queued: true });
  });

  test('a steer queued by the Gateway during compaction displays its receipt once', () => {
    const store = createAgentTranscriptStore();
    store.getState().setTimeline([temp('waiting')]);
    store.getState().setInbox([inbox('compact_queue', { text: 'waiting' }, 'queue')]);
    const rows = Object.values(store.getState().rows).flatMap((group) => group.items);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      queued: true,
      inbox: { id: 'compact_queue', delivery: 'queue' },
    });
    store.getState().setInbox([]);
    expect(store.getState().keys).toEqual([]);
    store.getState().setTimeline([temp('waiting')]);
    expect(store.getState().keys).toEqual([]);
  });

  test('the transcript folds queued prompts into one deck row after history and keeps streaming on history', () => {
    const store = createAgentTranscriptStore();
    const answer: TimelineItem = {
      id: 'answer',
      message_id: 'answer',
      ordinal: 0,
      seq: 1,
      updated_ms: 1,
      role: 'assistant',
      part: { type: 'text', text: 'working' },
    };
    store.getState().setTimeline([answer]);
    store.getState().configure({ windowStart: 0, status: 'busy' });
    const q1 = inbox('msg_1', { text: 'first follow-up' });
    const q2 = inbox('msg_2', { text: 'second follow-up' }, 'steer');
    const q3 = inbox('msg_3', { text: 'latest follow-up' });
    store.getState().setInbox([q1, q2, q3]);
    expect(store.getState().keys).toEqual(['grp_answer', 'grp_inbox']);
    expect(store.getState().rows.grp_inbox?.queuedDeck).toBe(true);
    expect(store.getState().rows.grp_inbox?.items).toHaveLength(3);
    expect(store.getState().streamingKey).toBe('grp_answer');

    // Defaults to the latest queued item, then cycles through the stack on tap.
    const items = () => store.getState().rows.grp_inbox?.items ?? [];
    expect(resolveQueueActiveIndex(items(), store.getState().queueActiveId)).toBe(2);
    store.getState().cycleQueueActive();
    expect(resolveQueueActiveIndex(items(), store.getState().queueActiveId)).toBe(0);
    store.getState().cycleQueueActive();
    expect(resolveQueueActiveIndex(items(), store.getState().queueActiveId)).toBe(1);

    // Cancelling the active middle item clamps smoothly to the remaining card at that slot.
    store.getState().toggleQueueExpanded();
    expect(store.getState().queueExpanded).toBe(true);
    store.getState().setInbox([q1, q3]);
    expect(resolveQueueActiveIndex(items(), store.getState().queueActiveId)).toBe(1);
    expect(store.getState().queueExpanded).toBe(true);

    // Dropping from multiple items down to one collapses the multi-item expansion,
    // and emptying the queue resets deck state cleanly.
    store.getState().setInbox([q3]);
    expect(store.getState().keys).toEqual(['grp_answer', 'grp_inbox']);
    expect(store.getState().queueExpanded).toBe(false);
    store.getState().setInbox([]);
    expect(store.getState().keys).toEqual(['grp_answer']);
    expect(store.getState().queueActiveId).toBeUndefined();
  });
});
