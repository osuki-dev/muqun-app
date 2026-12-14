import { describe, expect, test } from 'bun:test';

import type { HomeContinueEntry } from '@/lib/home-continue';
import {
  applyHomeThreadEvent,
  homeThreadTitle,
  homeThreadLiveFromSnapshot,
  homeThreadKey,
  EMPTY_HOME_THREAD_LIVE,
  homeThreadEnded,
  homeThreadPaneAnswers,
  homeThreadPanePolls,
  homeThreadResolved,
  homeThreadSendPlan,
  homeThreadState,
  homeThreadTargetFromEntry,
  homeThreadTargetFromTask,
  homeThreadTask,
  parseHomeThreads,
  type HomeThreadPane,
  type HomeThreadSession,
  type HomeThreadTarget,
} from '@/lib/home-thread';
import type { ServerAgentsSnapshot } from '@/lib/server-agents';
import type { TaskView } from '@/lib/task-ledger';

const SESSION: HomeThreadSession = {
  kind: 'session',
  serverId: 'a',
  sessionId: 'herdr',
  asid: 'ses_1',
  agentId: 'opencode',
  title: 'Review',
  setAtMs: 100,
};
const PANE: HomeThreadPane = {
  kind: 'pane',
  serverId: 'a',
  sessionId: 'herdr',
  paneId: 'p1',
  instanceId: 'inst-1',
  title: 'Codex',
  setAtMs: 100,
};
const NO_FEATURES = { inbox: false, steering: false };

test('reply configuration follows snapshots and session updates, including cleared model values', () => {
  const info = {
    asid: SESSION.asid,
    backend_session_id: 'backend-1',
    agent_id: 'codex',
    title: 'Review',
    status: 'idle' as const,
    directory: '/workspace/project',
    mode: 'plan',
    model: { model_id: 'session-model', provider_id: 'provider' },
    updated_ms: 1,
  };
  const live = homeThreadLiveFromSnapshot({
    info,
    timeline: [],
    permissions: [],
    forms: [],
    inbox: [],
    seq: 1,
  });
  expect(live.configuration).toEqual({
    asid: SESSION.asid,
    agent_id: 'codex',
    directory: '/workspace/project',
    mode: 'plan',
    model: info.model,
  });
  const updated = applyHomeThreadEvent(live, {
    type: 'agent.session.updated',
    asid: SESSION.asid,
    seq: 2,
    info: { ...info, model: null, mode: undefined, directory: '/workspace/other', updated_ms: 2 },
  });
  expect(updated.configuration?.model).toBeNull();
  expect(updated.configuration?.mode).toBeUndefined();
  expect(updated.configuration?.directory).toBe('/workspace/other');
  const suggested = applyHomeThreadEvent(updated, {
    type: 'agent.session.updated',
    asid: SESSION.asid,
    seq: 3,
    info: { ...info, prompt_suggestion: 'Verify tests pass', updated_ms: 3 },
  });
  expect(suggested.promptSuggestion).toBe('Verify tests pass');
  const clearedSuggestion = applyHomeThreadEvent(suggested, {
    type: 'agent.session.updated',
    asid: SESSION.asid,
    seq: 4,
    info: { ...info, updated_ms: 4 },
  });
  expect(clearedSuggestion.promptSuggestion).toBeUndefined();
  expect('promptSuggestion' in clearedSuggestion).toBe(false);
  expect(
    homeThreadLiveFromSnapshot({
      info: null,
      timeline: [],
      permissions: [],
      forms: [],
      inbox: [],
      seq: 5,
    }).configuration
  ).toBeUndefined();
});

test('reply titles follow newer metadata without changing the recipient or crossing owners', () => {
  const row = {
    asid: SESSION.asid,
    agentId: 'opencode',
    title: 'Renamed',
    status: 'idle' as const,
    directory: '',
    updatedMs: 200,
  };
  const listing = { serverId: 'a', sessionId: 'herdr', observedAtMs: 210, sessions: [row] };
  const old = { title: 'Old live title', titleUpdatedMs: 100 };
  expect(homeThreadTitle(SESSION, old, listing)).toBe('Renamed');
  expect(homeThreadTitle(SESSION, { title: 'Newest', titleUpdatedMs: 300 }, listing)).toBe(
    'Newest'
  );
  expect(homeThreadTitle(SESSION, old, { ...listing, serverId: 'other' })).toBe('Old live title');
  expect(
    homeThreadTitle(SESSION, old, { ...listing, sessions: [{ ...row, agentId: 'codex' }] })
  ).toBe('Old live title');
  expect(
    homeThreadTitle({ ...SESSION, agentId: undefined }, old, {
      ...listing,
      sessions: [row, { ...row, agentId: 'codex' }],
    })
  ).toBe('Old live title');
  expect(homeThreadKey(SESSION)).not.toBe(homeThreadKey({ ...SESSION, agentId: 'codex' }));
  expect(SESSION.title).toBe('Review');
  expect(SESSION.asid).toBe('ses_1');
});

function task(overrides: Partial<TaskView>): TaskView {
  return {
    taskId: 't1',
    state: 'working',
    kind: 'delegation',
    goal: 'Do it',
    binding: { kind: 'none' },
    updatedMs: 1,
    ...overrides,
  };
}

describe('what Send does', () => {
  test('running delivery omits default override, preserves explicit choice, and rejects unsupported modes', () => {
    const input = {
      target: SESSION,
      live: { status: 'busy' as const },
      features: { inbox: true, steering: true },
    };
    expect(homeThreadSendPlan(input)).toEqual({
      kind: 'session',
      sessionId: SESSION.sessionId,
      asid: SESSION.asid,
    });
    expect(homeThreadSendPlan({ ...input, delivery: 'queue' })).toMatchObject({
      kind: 'session',
      delivery: 'queue',
    });
    expect(homeThreadSendPlan({ ...input, delivery: 'steer' })).toMatchObject({
      kind: 'session',
      delivery: 'steer',
    });
    expect(homeThreadSendPlan({ ...input, features: { inbox: true, steering: false } })).toEqual({
      kind: 'session',
      sessionId: SESSION.sessionId,
      asid: SESSION.asid,
    });
    expect(
      homeThreadSendPlan({
        ...input,
        delivery: 'queue',
        features: { inbox: false, steering: true },
      })
    ).toEqual({ kind: 'busy' });
    expect(
      homeThreadSendPlan({
        ...input,
        delivery: 'steer',
        features: { inbox: true, steering: false },
      })
    ).toEqual({ kind: 'busy' });
    expect(homeThreadSendPlan({ ...input, live: { status: 'idle' }, delivery: 'queue' })).toEqual({
      kind: 'session',
      sessionId: SESSION.sessionId,
      asid: SESSION.asid,
    });
  });
  test('no target creates, as Home always did', () => {
    expect(homeThreadSendPlan({ target: undefined, features: NO_FEATURES })).toEqual({
      kind: 'create',
    });
  });

  test('an idle session takes a plain follow-up prompt', () => {
    expect(
      homeThreadSendPlan({ target: SESSION, live: { status: 'idle' }, features: NO_FEATURES })
    ).toEqual({ kind: 'session', sessionId: 'herdr', asid: 'ses_1' });
  });

  test('a running session follows native delivery where the agent accepts follow-ups, refused where it cannot', () => {
    expect(
      homeThreadSendPlan({
        target: SESSION,
        live: { status: 'busy' },
        features: { inbox: false, steering: true },
      })
    ).toEqual({ kind: 'session', sessionId: SESSION.sessionId, asid: SESSION.asid });
    expect(
      homeThreadSendPlan({ target: SESSION, live: { status: 'busy' }, features: NO_FEATURES })
    ).toEqual({ kind: 'busy' });
  });

  test('a session that lives in a terminal is continued there unless its agent takes input from here', () => {
    for (const [terminalInput, kind] of [
      [false, 'terminal'],
      [true, 'session'],
    ] as const) {
      expect(
        homeThreadSendPlan({
          target: SESSION,
          live: { status: 'idle', interaction: 'terminal' },
          features: { ...NO_FEATURES, terminalInput },
        }).kind
      ).toBe(kind);
    }
  });

  test('pills changed since targeting are switched on the session; unchanged ones are not', () => {
    const target = {
      ...SESSION,
      pills: { mode: 'build', model: { provider_id: 'p', model_id: 'm1' } },
    };
    expect(
      homeThreadSendPlan({
        target,
        features: NO_FEATURES,
        pills: { mode: 'plan', model: { provider_id: 'p', model_id: 'm1' } },
      })
    ).toEqual({ kind: 'session', sessionId: 'herdr', asid: 'ses_1', switchMode: 'plan' });
    expect(
      homeThreadSendPlan({ target: SESSION, features: NO_FEATURES, pills: { mode: 'plan' } })
    ).toEqual({ kind: 'session', sessionId: 'herdr', asid: 'ses_1' });
  });

  test('a pane goes to its agent; a task without a binding yet is still starting', () => {
    expect(homeThreadSendPlan({ target: PANE, features: NO_FEATURES })).toEqual({
      kind: 'pane',
      sessionId: 'herdr',
      paneId: 'p1',
    });
    const pending: HomeThreadTarget = {
      kind: 'task',
      serverId: 'a',
      taskId: 't1',
      title: 'x',
      setAtMs: 1,
    };
    expect(homeThreadSendPlan({ target: pending, task: task({}), features: NO_FEATURES })).toEqual({
      kind: 'starting',
    });
    expect(
      homeThreadSendPlan({
        target: pending,
        task: task({ binding: { kind: 'agent_session', agentId: 'opencode', asid: 'ses_9' } }),
        features: NO_FEATURES,
      })
    ).toEqual({ kind: 'session', sessionId: 'herdr', asid: 'ses_9' });
    expect(
      homeThreadSendPlan({
        target: pending,
        task: task({ binding: { kind: 'peer', peerId: 'x', remoteTaskId: '' } }),
        features: NO_FEATURES,
      })
    ).toEqual({ kind: 'elsewhere' });
  });
});

describe('targets', () => {
  test('a card for an agent session or an agent pane is a conversation; a shell is not', () => {
    const entry = (destination: HomeContinueEntry['destination'], agentLabel?: string) =>
      ({
        key: 'k',
        title: 'T',
        atMs: 1,
        destination,
        ...(agentLabel ? { agentLabel } : {}),
      }) as HomeContinueEntry;
    expect(
      homeThreadTargetFromEntry(
        entry({
          type: 'agent-session',
          target: {
            kind: 'agent-session',
            serverId: 'a',
            sessionId: 'herdr',
            directory: '/w',
            asid: 's',
          },
        }),
        5
      )
    ).toMatchObject({ kind: 'session', serverId: 'a', asid: 's', directory: '/w', setAtMs: 5 });
    expect(homeThreadTargetFromEntry(entry({ type: 'pane', serverId: 'a', paneId: 'p' }), 5)).toBe(
      null
    );
    const panes: ServerAgentsSnapshot = {
      serverId: 'a',
      sessionId: 'herdr',
      checkedAtMs: 1,
      agents: [
        { id: 'x', name: 'codex', status: 'idle', hasAgent: true, paneId: 'p', instanceId: 'i' },
      ],
    };
    expect(
      homeThreadTargetFromEntry(entry({ type: 'pane', serverId: 'a', paneId: 'p' }), 5, () => panes)
    ).toMatchObject({ kind: 'pane', paneId: 'p', sessionId: 'herdr', instanceId: 'i' });
    expect(
      homeThreadTargetFromEntry(
        entry({ type: 'recent', target: { kind: 'ssh-host', hostId: 'h' } }),
        5
      )
    ).toBe(null);
  });

  test('a task becomes the session or pane it is bound to, keeping its id', () => {
    const pending = homeThreadTargetFromTask('a', task({}), 'Goal', 1);
    expect(pending).toMatchObject({ kind: 'task', taskId: 't1' });
    const bound = homeThreadResolved(
      { ...pending, lastSent: 'hi' },
      task({ binding: { kind: 'pane', sessionId: 'herdr', paneId: 'p2', agentId: 'codex' } })
    );
    expect(bound).toMatchObject({ kind: 'pane', paneId: 'p2', taskId: 't1', lastSent: 'hi' });
    expect(homeThreadResolved(SESSION, task({}))).toBe(SESSION);
  });

  test('a target finds its task by id, else by the session or pane it runs in', () => {
    const tasks = [
      task({
        taskId: 'old',
        updatedMs: 1,
        binding: { kind: 'agent_session', agentId: 'o', asid: 'ses_1' },
      }),
      task({
        taskId: 'new',
        updatedMs: 2,
        binding: { kind: 'agent_session', agentId: 'o', asid: 'ses_1' },
      }),
    ];
    expect(homeThreadTask(SESSION, tasks)?.taskId).toBe('new');
    expect(homeThreadTask({ ...SESSION, taskId: 'old' }, tasks)?.taskId).toBe('old');
    expect(homeThreadTask(PANE, tasks)).toBeUndefined();
  });

  test('persisted targets are read back and malformed ones dropped', () => {
    const stored = JSON.stringify({
      a: SESSION,
      b: { ...PANE, serverId: 'b' },
      c: { kind: 'session' },
      d: SESSION,
    });
    expect(Object.keys(parseHomeThreads(stored))).toEqual(['a', 'b']);
    expect(parseHomeThreads('not json')).toEqual({});
  });
});

describe('when a conversation has ended', () => {
  test('gone, not found or its agent removed ends a session; idle and done do not', () => {
    expect(homeThreadEnded(SESSION, { goneSession: true })).toBe(true);
    expect(homeThreadEnded(SESSION, { notFound: true })).toBe(true);
    expect(homeThreadEnded(SESSION, { agentIds: ['codex'] })).toBe(true);
    expect(homeThreadEnded(SESSION, { agentIds: ['opencode'] })).toBe(false);
    expect(homeThreadEnded(SESSION, { task: task({ state: 'done' }) })).toBe(false);
    // A cancelled task leaves its session to talk to; only an unbound task ends with it.
    expect(homeThreadEnded(SESSION, { task: task({ state: 'cancelled' }) })).toBe(false);
    expect(
      homeThreadEnded(
        { kind: 'task', serverId: 'a', taskId: 't1', title: 'x', setAtMs: 1 },
        { task: task({ state: 'cancelled' }) }
      )
    ).toBe(true);
    expect(homeThreadEnded({ ...SESSION, agentId: 'Codex' }, { agentIds: ['codex'] })).toBe(false);
  });

  test('a pane ends when a newer mirror lacks its agent or shows another instance', () => {
    const mirror = (
      agents: ServerAgentsSnapshot['agents'],
      checkedAtMs = 200
    ): ServerAgentsSnapshot => ({
      serverId: 'a',
      sessionId: 'herdr',
      checkedAtMs,
      agents,
    });
    const row = { id: 'x', name: 'codex', status: 'idle' as const, hasAgent: true, paneId: 'p1' };
    expect(homeThreadEnded(PANE, { panes: mirror([{ ...row, instanceId: 'inst-1' }]) })).toBe(
      false
    );
    expect(homeThreadEnded(PANE, { panes: mirror([{ ...row, instanceId: 'inst-2' }]) })).toBe(true);
    expect(homeThreadEnded(PANE, { panes: mirror([{ ...row, hasAgent: false }]) })).toBe(true);
    expect(homeThreadEnded(PANE, { panes: mirror([]) })).toBe(true);
    // A mirror from before the target was set says nothing about it.
    expect(homeThreadEnded(PANE, { panes: mirror([], 50) })).toBe(false);
  });
});

describe('the live strip', () => {
  test('requests come and go with their events', () => {
    const request = {
      id: 'perm',
      asid: 's',
      action: 'bash',
      resources: [],
      save: [],
      prompt: 'run tests',
      options: [],
    };
    let live = applyHomeThreadEvent(EMPTY_HOME_THREAD_LIVE, {
      type: 'agent.permission.pending',
      asid: 's',
      seq: 1,
      request,
    });
    expect(homeThreadState({ live })).toBe('needs-you');
    live = applyHomeThreadEvent(live, {
      type: 'agent.permission.resolved',
      asid: 's',
      seq: 2,
      request_id: 'perm',
    });
    expect(live.permissions).toEqual([]);
  });

  test('timeline upserts keep the newest activity, never an older one', () => {
    const upsert = (live: typeof EMPTY_HOME_THREAD_LIVE, updatedMs: number, text: string) =>
      applyHomeThreadEvent(live, {
        type: 'agent.timeline.upsert',
        asid: 's',
        seq: updatedMs,
        items: [
          {
            id: `i${updatedMs}`,
            message_id: 'm',
            role: 'assistant',
            ordinal: 0,
            part: { type: 'text', text },
            seq: updatedMs,
            updated_ms: updatedMs,
          },
        ],
      });
    const live = upsert(EMPTY_HOME_THREAD_LIVE, 20, 'Fixing the parser.');
    expect(live.activity).toEqual({ text: 'Fixing the parser.', atMs: 20 });
    expect(upsert(live, 10, 'Reading.')).toBe(live);
    expect(upsert(live, 30, 'Tests pass.').activity).toEqual({ text: 'Tests pass.', atMs: 30 });
  });

  test('idle is never reported as done; a running task is working', () => {
    expect(homeThreadState({ live: { ...EMPTY_HOME_THREAD_LIVE, status: 'idle' } })).toBe('idle');
    expect(homeThreadState({ live: { ...EMPTY_HOME_THREAD_LIVE, status: 'busy' } })).toBe(
      'working'
    );
    expect(homeThreadState({ task: { state: 'done' } })).toBe('idle');
    expect(homeThreadState({ task: { state: 'working' } })).toBe('working');
    expect(homeThreadState({ task: { state: 'waiting' } })).toBe('needs-you');
    expect(homeThreadState({ pane: { status: 'blocked' } })).toBe('needs-you');
    expect(homeThreadState({ unbound: true })).toBe('starting');
  });
});

describe('a pane after a send', () => {
  const sent = { lastSent: 'Now reply PONG', sentAtMs: 1_000 };

  test('the pane prompt is matched by its beginning, wrapped or cut', () => {
    expect(homeThreadPaneAnswers('now reply  pong', 'Now reply PONG')).toBe(true);
    expect(
      homeThreadPaneAnswers(
        'Explain the stage renderer in d',
        'Explain the stage renderer in detail'
      )
    ).toBe(true);
    expect(homeThreadPaneAnswers('Reply PING', 'Now reply PONG')).toBe(false);
    expect(homeThreadPaneAnswers(undefined, 'Now reply PONG')).toBe(false);
  });

  test('a pane is read again until its reply shows and its agent is done, within the window', () => {
    const target = { ...PANE, ...sent };
    const at = { target, nowMs: 5_000 };
    expect(homeThreadPanePolls({ ...at, answered: false, working: false })).toBe(true);
    expect(homeThreadPanePolls({ ...at, answered: true, working: true })).toBe(true);
    expect(homeThreadPanePolls({ ...at, answered: true, working: false })).toBe(false);
    expect(
      homeThreadPanePolls({ ...at, nowMs: 1_000 + 10 * 60_000, answered: false, working: true })
    ).toBe(false);
    expect(
      homeThreadPanePolls({ target: PANE, nowMs: 5_000, answered: false, working: true })
    ).toBe(false);
    expect(
      homeThreadPanePolls({
        ...at,
        target: { ...SESSION, ...sent },
        answered: false,
        working: true,
      })
    ).toBe(false);
  });

  test("the pane's own screen at work counts as working", () => {
    expect(homeThreadState({ pane: { status: 'idle', busy: true } })).toBe('working');
  });
});
