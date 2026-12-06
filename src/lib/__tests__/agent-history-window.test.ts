import { expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { declaration, transpile } from '../../test-support/production-source';
import {
  parseAgentSessionSnapshot,
  parseAgentTimelineGroup,
  parseEarlierTimelinePage,
  parseRunStatus,
  parseTimelineItems,
  sortTimeline,
} from '../agent-protocol';
import type {
  getAgentSessionSnapshot,
  getAgentTimelineDelta,
  getAgentTimelineGroup,
  loadEarlierAgentTimeline,
} from '../agent-session';

function fixture(
  capabilities = ['agent_history_window_v1', 'agent_history_ws_v1'],
  pending: {
    serverId?: () => string;
    beforeResponse?: () => Promise<void>;
    beforeBody?: () => Promise<void>;
  } = {}
) {
  const requests: { operation: string; options: unknown }[] = [];
  const responses: { status: number; body: unknown }[] = [];
  const observations: { sourceId: string | undefined; capabilities: unknown }[] = [];
  const read = runInNewContext(
    transpile(
      declaration('src/lib/agent-session.ts', 'getAgentSessionSnapshot') +
        '\n' +
        declaration('src/lib/agent-session.ts', 'observeEnvelopeCapabilities') +
        '\n' +
        declaration('src/lib/agent-session.ts', 'loadEarlierAgentTimeline') +
        '\n({ snapshot: getAgentSessionSnapshot, earlier: loadEarlierAgentTimeline })'
    ),
    {
      URLSearchParams,
      usesOfflineDemo: () => false,
      configuredGatewayServerId: pending.serverId ?? (() => 'computer'),
      useServerCapabilities: {
        getState: () => ({
          byServer: { computer: capabilities },
          observe: (sourceId: string | undefined, capabilities: unknown) =>
            observations.push({ sourceId, capabilities }),
        }),
      },
      agentSnapshotRefreshQuery: (refresh: boolean) => (refresh ? '?refresh=true' : ''),
      socketHistory: async (_asid: string, operation: string, options?: unknown) => {
        requests.push({ operation, options });
        const reply = responses.shift();
        if (!reply) throw new Error('Unexpected read');
        await pending.beforeResponse?.();
        return {
          ok: reply.status === 200,
          status: reply.status,
          json: async () => {
            await pending.beforeBody?.();
            return reply.body;
          },
          text: async () => {
            await pending.beforeBody?.();
            return JSON.stringify(reply.body);
          },
        };
      },
      sessionRoute: () => '/legacy',
      asRecord: (value: unknown) => value,
      parseAgentSessionSnapshot,
      parseEarlierTimelinePage,
      envelopeData: (value: { data: unknown }) => value.data,
      readApiError: (text: string) => JSON.parse(text),
    }
  ) as { snapshot: typeof getAgentSessionSnapshot; earlier: typeof loadEarlierAgentTimeline };
  return { ...read, requests, responses, observations };
}

test('new snapshots carry a reader boundary, older Gateways retain their existing contract', async () => {
  const f = fixture();
  f.responses.push({ status: 200, body: { data: { timeline: [], history_cursor: 'first' } } });
  expect((await f.snapshot('terminal', 'session')).history_cursor).toBe('first');
  expect(f.requests[0]).toEqual({ operation: 'window', options: { refresh: undefined } });
  f.responses.push({ status: 200, body: { data: { timeline: [], history_cursor: 'older' } } });
  await f.snapshot('terminal', 'session', { historyCursor: 'older' });
  expect(f.requests[1].options).toMatchObject({ cursor: 'older' });
  const legacy = fixture(['agent_history_ws_v1']);
  legacy.responses.push({ status: 200, body: { data: { timeline: [] } } });
  expect((await legacy.snapshot('terminal', 'session')).history_cursor).toBeUndefined();
  expect(legacy.requests[0].operation).toBe('snapshot');
});

test('expired snapshot boundaries recover once with an explicit window reset', async () => {
  const f = fixture();
  f.responses.push(
    { status: 409, body: { code: 'history_cursor_lost' } },
    { status: 200, body: { data: { timeline: [], history_cursor: 'new' } } }
  );
  const result = await f.snapshot('terminal', 'session', { historyCursor: 'expired' });
  expect(result.history_reset).toBe(true);
  expect(result.history_cursor).toBe('new');
  expect(f.requests.map((r) => r.options)).toEqual([
    { cursor: 'expired', refresh: undefined },
    { refresh: undefined },
  ]);
  f.responses.push({ status: 409, body: { code: 'history_cursor_lost' } });
  await expect(f.snapshot('terminal', 'session')).rejects.toThrow('Failed to get agent session');
});

for (const boundary of ['beforeResponse', 'beforeBody'] as const) {
  test(`cursor recovery cannot move to another computer while awaiting ${boundary}`, async () => {
    let selectedServerId = 'computer';
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const f = fixture(undefined, {
      serverId: () => selectedServerId,
      [boundary]: async () => {
        entered.resolve();
        await release.promise;
      },
    });
    f.responses.push(
      { status: 409, body: { code: 'history_cursor_lost' } },
      { status: 200, body: { data: { timeline: [], history_cursor: 'other-computer' } } }
    );
    const snapshot = f.snapshot('terminal', 'session', { historyCursor: 'expired' });
    await entered.promise;
    selectedServerId = 'other-computer';
    release.resolve();
    await expect(snapshot).rejects.toThrow('The selected computer changed');
    expect(f.requests).toHaveLength(1);
    expect(f.responses).toHaveLength(1);
  });
}

test('snapshot capabilities stay with their source and a delayed body cannot cross computers', async () => {
  let selectedServerId = 'computer';
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const f = fixture(undefined, {
    serverId: () => selectedServerId,
    beforeBody: async () => {
      entered.resolve();
      await release.promise;
    },
  });
  const body = { capabilities: ['agent_history_window_v1'], data: { timeline: [] } };
  f.responses.push({ status: 200, body });
  const snapshot = f.snapshot('terminal', 'session');
  await entered.promise;
  selectedServerId = 'other-computer';
  release.resolve();
  await expect(snapshot).rejects.toThrow('The selected computer changed');
  expect(f.observations).toEqual([]);

  selectedServerId = 'computer';
  f.responses.push({ status: 200, body });
  await f.snapshot('terminal', 'session');
  expect(f.observations).toEqual([{ sourceId: 'computer', capabilities: body.capabilities }]);
});

test('page requests are scoped to the reader and lost cursors are never reported as exhausted', async () => {
  const f = fixture();
  f.responses.push({
    status: 200,
    body: { data: { items: [], exhausted: false, history_cursor: 'next' } },
  });
  expect(await f.earlier('terminal', 'session', 'current')).toEqual({
    items: [],
    exhausted: false,
    history_cursor: 'next',
  });
  expect(f.requests[0]).toEqual({ operation: 'page', options: { cursor: 'current' } });
  f.responses.push({ status: 409, body: { code: 'history_cursor_lost' } });
  expect(await f.earlier('terminal', 'session', 'expired')).toEqual({
    items: [],
    exhausted: false,
    cursorLost: true,
  });
  expect(await f.earlier('terminal', 'session', null)).toEqual({
    items: [],
    exhausted: true,
    history_cursor: null,
  });
  expect(f.requests).toHaveLength(2);
});

test('oversized snapshot reads can use HTTP without replaying a stateful history page', async () => {
  class HistoryInterruptedError extends Error {
    constructor() {
      super('History interrupted');
    }
  }
  let interrupted = false;
  let connected = true;
  const sent: string[] = [];
  const read = runInNewContext(
    transpile(declaration('src/lib/agent-session.ts', 'socketHistory') + '\nsocketHistory'),
    {
      HistoryInterruptedError,
      configuredGatewayServerId: () => 'computer',
      useServerCapabilities: {
        getState: () => ({ byServer: { computer: ['agent_history_ws_v1'] } }),
      },
      gatewaySocketFor: () => ({
        connected,
        requestHistory: async (_source: string, _asid: string, operation: string) => {
          sent.push(operation);
          if (interrupted) throw new HistoryInterruptedError();
          return { status: 413, body: { error: 'too_large' } };
        },
      }),
    }
  );
  expect(await read('session', 'snapshot')).toBeNull();
  expect(await read('session', 'window')).toBeNull();
  expect((await read('session', 'page', { cursor: 'boundary' })).status).toBe(413);
  expect((await read('session', 'earlier')).status).toBe(413);
  expect(sent).toEqual(['snapshot', 'window', 'page', 'earlier']);

  interrupted = true;
  expect(await read('session', 'window')).toBeNull();
  await expect(read('session', 'page', { cursor: 'anchor' })).rejects.toThrow(
    'History interrupted'
  );
  interrupted = false;
  connected = false;
  sent.length = 0;
  expect(await read('session', 'window')).toBeNull();
  expect(await read('session', 'snapshot')).toBeNull();
  expect((await read('session', 'page', { cursor: 'boundary' })).status).toBe(413);
  expect(sent).toEqual(['page']);
});

test('retained misses and stale conditional replies recover with a full current window', async () => {
  const f = fixture(['agent_history_window_v1', 'agent_history_window_options_v1']);
  const data = {
    info: { asid: 's' },
    seq: 7,
    history_cursor: 'anchor',
    permissions: [],
    forms: [],
    inbox: [],
  };
  f.responses.push(
    { status: 404, body: { code: 'not_retained' } },
    { status: 200, body: { data: { ...data, timeline: [] } } }
  );
  const cold = await f.snapshot('t', 's', { retained: true, limit: 40 });
  expect(cold.history_retained).toBeUndefined();
  expect(f.requests.map((r) => r.options)).toEqual([
    { refresh: undefined, limit: 40, retained: true },
    { refresh: undefined, limit: 40 },
  ]);
  const options = { ifSeq: 7, historyCursor: 'anchor', limit: 40 };
  f.responses.push({ status: 200, body: { data: { ...data, unchanged: true } } });
  const valid = await f.snapshot('t', 's', options);
  expect(valid.history_unchanged).toBe(true);
  expect(valid.info?.asid).toBe('s');
  expect(f.requests.at(-1)?.options).toMatchObject({ if_seq: 7, cursor: 'anchor' });
  f.responses.push(
    { status: 200, body: { data: { ...data, unchanged: true, history_cursor: 'other' } } },
    { status: 200, body: { data: { ...data, seq: 8 } } }
  );
  const recovered = await f.snapshot('t', 's', options);
  expect(recovered.history_unchanged).toBeUndefined();
  expect(recovered.seq).toBe(8);
  expect(f.requests.at(-1)?.options).toEqual({ refresh: undefined, cursor: 'anchor', limit: 40 });
});

test('grouped window, page, delta and lazy group reads negotiate agent_timeline_groups_v1 over WS and HTTP', async () => {
  const wsCalls: { operation: string; options: unknown }[] = [];
  const httpCalls: { url: string; method: string; body?: string }[] = [];
  let wsAnswer: { status: number; body: unknown } | null = null;
  let httpAnswer: { status: number; body: unknown } = { status: 200, body: { data: {} } };
  let capabilities = ['agent_history_window_v1', 'agent_history_ws_v1', 'agent_timeline_groups_v1'];

  const client = runInNewContext(
    transpile(
      declaration('src/lib/agent-session.ts', 'getAgentSessionSnapshot') +
        '\n' +
        declaration('src/lib/agent-session.ts', 'observeEnvelopeCapabilities') +
        '\n' +
        declaration('src/lib/agent-session.ts', 'loadEarlierAgentTimeline') +
        '\n' +
        declaration('src/lib/agent-session.ts', 'getAgentTimelineDelta') +
        '\n' +
        declaration('src/lib/agent-session.ts', 'getAgentTimelineGroup') +
        '\n({ snapshot: getAgentSessionSnapshot, earlier: loadEarlierAgentTimeline, delta: getAgentTimelineDelta, group: getAgentTimelineGroup })'
    ),
    {
      URLSearchParams,
      usesOfflineDemo: () => false,
      isGatewayConfigured: () => true,
      configuredGatewayServerId: () => 'computer',
      useServerCapabilities: {
        getState: () => ({
          byServer: { computer: capabilities },
          observe: () => {},
        }),
      },
      agentSnapshotRefreshQuery: (refresh: boolean) => (refresh ? '?refresh=true' : ''),
      socketHistory: async (_asid: string, operation: string, options?: unknown) => {
        wsCalls.push({ operation, options });
        if (!wsAnswer) return null;
        const reply = wsAnswer;
        return {
          ok: reply.status === 200,
          status: reply.status,
          json: async () => reply.body,
          text: async () => JSON.stringify(reply.body),
        };
      },
      gatewayUrl: (path: string) => `https://gw.test${path}`,
      gatewayAuthHeaders: () => ({ Authorization: 'Bearer tok' }),
      jsonHeaders: () => ({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' }),
      gatewayFetch: async (url: string, init: { method: string; body?: string }) => {
        httpCalls.push({ url, method: init.method, body: init.body });
        const reply = httpAnswer;
        return {
          ok: reply.status === 200,
          status: reply.status,
          json: async () => reply.body,
          text: async () => JSON.stringify(reply.body),
        };
      },
      sessionRoute: (asid: string, suffix = '') => `/api/agent-sessions/${asid}${suffix}`,
      asRecord: (value: unknown) => value,
      parseAgentSessionSnapshot,
      parseEarlierTimelinePage,
      parseAgentTimelineGroup,
      parseTimelineItems,
      sortTimeline,
      parseRunStatus,
      envelopeData: (value: { data: unknown }) => value.data,
      readApiError: (text: string) => JSON.parse(text),
    }
  ) as {
    snapshot: typeof getAgentSessionSnapshot;
    earlier: typeof loadEarlierAgentTimeline;
    delta: typeof getAgentTimelineDelta;
    group: typeof getAgentTimelineGroup;
  };

  // 1. Over WS with agent_timeline_groups_v1 enabled: passes grouped: true on window, page, delta, and group_id on group.
  wsAnswer = { status: 200, body: { data: { timeline: [], history_cursor: 'cur_1' } } };
  await client.snapshot('term', 'ses/1');
  expect(wsCalls.at(-1)).toEqual({
    operation: 'window',
    options: { refresh: undefined, grouped: true },
  });

  wsAnswer = {
    status: 200,
    body: { data: { items: [], exhausted: false, history_cursor: 'cur_0' } },
  };
  await client.earlier('term', 'ses/1', 'cur_1');
  expect(wsCalls.at(-1)).toEqual({
    operation: 'page',
    options: { cursor: 'cur_1', grouped: true },
  });

  wsAnswer = { status: 200, body: { data: { items: [], latest_seq: 9 } } };
  await client.delta('term', 'ses/1', 4);
  expect(wsCalls.at(-1)).toEqual({
    operation: 'delta',
    options: { after: 4, grouped: true },
  });

  wsAnswer = {
    status: 200,
    body: {
      data: {
        group_id: 'grp_m1:0',
        items: [
          { id: 'm1:0', message_id: 'm1', ordinal: 0, part: { type: 'reasoning', text: 'ok' } },
        ],
      },
    },
  };
  const groupWs = await client.group('term', 'ses/1', 'grp_m1:0');
  expect(wsCalls.at(-1)).toEqual({
    operation: 'group',
    options: { group_id: 'grp_m1:0' },
  });
  expect(groupWs.items.map((item) => item.id)).toEqual(['m1:0']);
  expect(httpCalls).toHaveLength(0);

  // 2. Over HTTP fallback (socket unavailable or 413): passes grouped=1 / grouped: true and URL-encodes groupId.
  wsAnswer = null;
  httpAnswer = { status: 200, body: { data: { timeline: [], history_cursor: 'cur_1' } } };
  await client.snapshot('term', 'ses/1');
  expect(httpCalls.at(-1)).toEqual({
    url: 'https://gw.test/api/agent-sessions/ses%2F1/timeline/window?grouped=1',
    method: 'GET',
    body: undefined,
  });

  // Explicit grouped: false omits grouped even on an agent_timeline_groups_v1 Gateway.
  await client.snapshot('term', 'ses/1', { grouped: false });
  expect(httpCalls.at(-1)?.url).toBe('https://gw.test/api/agent-sessions/ses%2F1/timeline/window');

  httpAnswer = {
    status: 200,
    body: { data: { items: [], exhausted: true, history_cursor: null } },
  };
  await client.earlier('term', 'ses/1', 'cur_1');
  expect(httpCalls.at(-1)).toEqual({
    url: 'https://gw.test/api/agent-sessions/ses%2F1/timeline/page',
    method: 'POST',
    body: JSON.stringify({ cursor: 'cur_1', grouped: true }),
  });

  httpAnswer = { status: 200, body: { data: { items: [], latest_seq: 9 } } };
  await client.delta('term', 'ses/1', 4);
  expect(httpCalls.at(-1)?.url).toBe(
    'https://gw.test/api/agent-sessions/ses%2F1/timeline?after=4&grouped=1'
  );

  httpAnswer = {
    status: 200,
    body: {
      data: {
        group_id: 'grp_m1:0',
        items: [
          { id: 'm1:0', message_id: 'm1', ordinal: 0, part: { type: 'reasoning', text: 'ok' } },
        ],
      },
    },
  };
  const groupHttp = await client.group('term', 'ses/1', 'grp_m1:0');
  expect(httpCalls.at(-1)).toEqual({
    url: 'https://gw.test/api/agent-sessions/ses%2F1/timeline/groups/grp_m1%3A0',
    method: 'GET',
    body: undefined,
  });
  expect(groupHttp.group_id).toBe('grp_m1:0');

  // 3. Legacy Gateway without agent_timeline_groups_v1 omits grouped on window, page, and delta.
  capabilities = ['agent_history_window_v1'];
  httpCalls.length = 0;
  httpAnswer = { status: 200, body: { data: { timeline: [], history_cursor: 'cur_1' } } };
  await client.snapshot('term', 'ses_legacy');
  httpAnswer = {
    status: 200,
    body: { data: { items: [], exhausted: true, history_cursor: null } },
  };
  await client.earlier('term', 'ses_legacy', 'cur_1');
  httpAnswer = { status: 200, body: { data: { items: [], latest_seq: 5 } } };
  await client.delta('term', 'ses_legacy', 2);
  expect(httpCalls).toEqual([
    {
      url: 'https://gw.test/api/agent-sessions/ses_legacy/timeline/window',
      method: 'GET',
      body: undefined,
    },
    {
      url: 'https://gw.test/api/agent-sessions/ses_legacy/timeline/page',
      method: 'POST',
      body: JSON.stringify({ cursor: 'cur_1' }),
    },
    {
      url: 'https://gw.test/api/agent-sessions/ses_legacy/timeline?after=2',
      method: 'GET',
      body: undefined,
    },
  ]);
});

test('socketHistory treats group detail reads as idempotent HTTP fallbacks on 413, disconnect, or missing group capability', async () => {
  class HistoryInterruptedError extends Error {
    constructor() {
      super('History interrupted');
    }
  }
  let status = 413;
  let connected = true;
  let interrupted = false;
  let capabilities = ['agent_history_ws_v1', 'agent_timeline_groups_v1'];
  const sent: { operation: string; options: unknown }[] = [];
  const read = runInNewContext(
    transpile(declaration('src/lib/agent-session.ts', 'socketHistory') + '\nsocketHistory'),
    {
      HistoryInterruptedError,
      configuredGatewayServerId: () => 'computer',
      useServerCapabilities: {
        getState: () => ({ byServer: { computer: capabilities } }),
      },
      gatewaySocketFor: () => ({
        connected,
        requestHistory: async (
          _source: string,
          _asid: string,
          operation: string,
          options: unknown
        ) => {
          sent.push({ operation, options });
          if (interrupted) throw new HistoryInterruptedError();
          return { status, body: { data: { group_id: 'grp_1', items: [] } } };
        },
      }),
    }
  );

  // Oversized 413 falls back to null so HTTP serves the large group payload.
  expect(await read('ses_1', 'group', { group_id: 'grp_1' })).toBeNull();
  expect(sent).toEqual([{ operation: 'group', options: { group_id: 'grp_1' } }]);

  // Interrupted socket falls back cleanly.
  interrupted = true;
  expect(await read('ses_1', 'group', { group_id: 'grp_1' })).toBeNull();
  interrupted = false;

  // Disconnected socket skips WS without sending.
  connected = false;
  sent.length = 0;
  expect(await read('ses_1', 'group', { group_id: 'grp_1' })).toBeNull();
  expect(sent).toHaveLength(0);

  // Connected 200 succeeds, while missing agent_timeline_groups_v1 refuses WS group operation.
  connected = true;
  status = 200;
  expect((await read('ses_1', 'group', { group_id: 'grp_1' }))?.ok).toBe(true);
  capabilities = ['agent_history_ws_v1'];
  expect(await read('ses_1', 'group', { group_id: 'grp_1' })).toBeNull();
});
