import { describe, expect, test } from 'bun:test';

import {
  buildComputerCards,
  buildTaskTree,
  dismissedKey,
  hiddenTaskKey,
  groupTaskTree,
  PENDING_CLOCK_SKEW_MS,
  PENDING_DISPATCH_TTL_MS,
  pendingUnconfirmed,
  boundSessionState,
  pendingShown,
  pendingWorking,
  type BoundSessionState,
  type PendingDispatch,
  taskResultLine,
  taskRollup,
  taskSubscriptionServerIds,
  taskRowVisual,
  taskRowTitle,
  taskRowDestination,
  sessionRowTitle,
} from '../home-computer-cards';
import type { ServerTasksIndex } from '../server-tasks-state';
import {
  MAX_SERVER_AGENTS,
  SERVER_AGENTS_STALE_AFTER_MS,
  type ServerAgentsSnapshot,
} from '../server-agents';
import type { TaskState, TaskView } from '../task-ledger';

function task(
  taskId: string,
  state: TaskState,
  updatedMs: number,
  extra: Partial<TaskView> = {}
): TaskView {
  return {
    taskId,
    state,
    kind: 'delegation',
    goal: `goal ${taskId}`,
    binding: { kind: 'none' },
    updatedMs,
    ...extra,
  };
}

/** The phone's clock in these tests: every task below finished "just now". */
const NOW = 100;

function index(byServer: Record<string, TaskView[]>): ServerTasksIndex {
  return Object.fromEntries(
    Object.entries(byServer).map(([serverId, tasks]) => [serverId, { tasks, fetchedAt: 1 }])
  );
}

describe('taskSubscriptionServerIds', () => {
  const servers = [
    { serverId: 'a' },
    { serverId: 'b' },
    { serverId: 'c', sshTunnel: { hostId: 'h' } },
    { serverId: 'd' },
    { serverId: 'e' },
    { serverId: 'f' },
  ];

  test('every reachable ledger is followed, the selected computer first', () => {
    expect(taskSubscriptionServerIds({ servers, selectedId: 'e', hasLedger: () => true })).toEqual([
      'e',
      'a',
      'b',
      'd',
      'f',
    ]);
  });

  test('only computers with a ledger; a tunnelled one only when it is selected', () => {
    expect(taskSubscriptionServerIds({ servers, hasLedger: (id) => id !== 'a' })).toEqual([
      'b',
      'd',
      'e',
      'f',
    ]);
    expect(taskSubscriptionServerIds({ servers, selectedId: 'c', hasLedger: () => true })).toEqual([
      'c',
      'a',
      'b',
      'd',
      'e',
      'f',
    ]);
  });

  test("one Home's check says is down is not followed, unless it is the selected one", () => {
    const isOffline = (id: string) => id === 'b' || id === 'e';
    expect(
      taskSubscriptionServerIds({ servers, selectedId: 'e', hasLedger: () => true, isOffline })
    ).toEqual(['e', 'a', 'd', 'f']);
  });

  test('the demo is never subscribed', () => {
    expect(
      taskSubscriptionServerIds({
        servers: [{ serverId: 'demo' }, { serverId: 'a' }],
        selectedId: 'demo',
        hasLedger: () => true,
        isDemo: (id) => id === 'demo',
      })
    ).toEqual(['a']);
  });
});

describe('buildTaskTree', () => {
  test('children nest one level under their parent, newest first', () => {
    const tree = buildTaskTree([
      task('root', 'working', 1),
      task('c1', 'working', 5, { parentTaskId: 'root' }),
      task('c2', 'waiting', 7, { parentTaskId: 'root' }),
      task('other', 'done', 3),
    ]);
    expect(tree.map((row) => row.task.taskId)).toEqual(['other', 'root']);
    expect(tree[1]!.children.map((child) => child.taskId)).toEqual(['c2', 'c1']);
  });

  test('a grandchild sits one level under the root, beside its parent', () => {
    const tree = buildTaskTree([
      task('root', 'working', 1),
      task('child', 'working', 2, { parentTaskId: 'root' }),
      task('grand', 'working', 3, { parentTaskId: 'child' }),
    ]);
    expect(tree.map((row) => [row.task.taskId, row.children.map((c) => c.taskId)])).toEqual([
      ['root', ['grand', 'child']],
    ]);
  });

  test('a parent cycle does not hang and keeps every task', () => {
    const tree = buildTaskTree([
      task('a', 'working', 1, { parentTaskId: 'b' }),
      task('b', 'working', 2, { parentTaskId: 'a' }),
    ]);
    expect(
      tree
        .flatMap((row) => [row.task, ...row.children])
        .map((t) => t.taskId)
        .sort()
    ).toEqual(['a', 'b']);
  });

  test('a child whose parent was not read stands as a root', () => {
    const tree = buildTaskTree([task('orphan', 'working', 2, { parentTaskId: 'gone' })]);
    expect(tree).toEqual([
      { task: task('orphan', 'working', 2, { parentTaskId: 'gone' }), children: [] },
    ]);
  });
});

describe('roll-up, result and title', () => {
  test('the gateway count, or nothing without children', () => {
    expect(
      taskRollup(
        task('r', 'working', 1, { children: { total: 2, active: 1, waiting: 1, failed: 0 } })
      )
    ).toEqual({ total: 2, waiting: 1 });
    expect(
      taskRollup(
        task('r', 'working', 1, { children: { total: 0, active: 0, waiting: 0, failed: 0 } })
      )
    ).toBeNull();
    expect(taskRollup(task('r', 'working', 1))).toBeNull();
  });

  test('the last line of the summary, else the exit code', () => {
    expect(taskResultLine(task('t', 'done', 1, { summary: 'compiled\n\nall green \n' }))).toEqual({
      kind: 'summary',
      text: 'all green',
    });
    // An older gateway's summary keeps the marker: its words are the summary.
    expect(
      taskResultLine(
        task('t', 'waiting', 1, { summary: 'Checked.\n`MUQUN_TASK_BLOCKED: need the API key`' })
      )
    ).toEqual({ kind: 'summary', text: 'need the API key' });
    expect(taskResultLine(task('t', 'failed', 1, { exitCode: 2 }))).toEqual({
      kind: 'exit',
      code: 2,
    });
    expect(taskResultLine(task('t', 'cancelled', 1))).toBeNull();
  });

  // label, gateway title, goal -> the one line a row is named by
  test.each<[string | undefined, string | undefined, string, string]>([
    ['fix test', 'Fix the test', 'Fix it.', 'fix test'],
    [undefined, 'Fix the test', 'Fix it.', 'Fix the test'],
    [undefined, undefined, 'line one\nline two', 'line one'],
    [undefined, undefined, 'Fix v1.2 of the parser. Then run it.', 'Fix v1.2 of the parser'],
    [undefined, undefined, 'Why? Because.', 'Why?'],
    [undefined, undefined, '修好登录页。然后跑测试', '修好登录页'],
    [
      undefined,
      undefined,
      'Read the configuration file under the project root and summarise every option',
      'Read the configuration file under the project root and…',
    ],
    [
      undefined,
      undefined,
      'In /srv/work/checkouts/project-alpha/packages/mobile-app/agent-worktrees/feature run: bun test',
      'In /srv/work/checkouts/project-alpha/packages/mobile-app/ag…',
    ],
  ])('%p / %p / %p', (label, title, goal, shown) => {
    expect(
      taskRowTitle(
        task('t', 'done', 1, { goal, ...(label ? { label } : {}), ...(title ? { title } : {}) })
      )
    ).toBe(shown);
  });
});

describe('buildComputerCards', () => {
  test('removing an assignment from Home retains its history and hides later activity only there', () => {
    const removed = task('assignment', 'working', NOW, {
      binding: { kind: 'agent_session', agentId: 'codex', asid: 'retained-session' },
    });
    const child = task('child', 'working', NOW, { parentTaskId: removed.taskId });
    const grandchild = task('grandchild', 'waiting', NOW, { parentTaskId: child.taskId });
    const next = task('new-assignment', 'working', NOW);
    const ledger = index({ coding: [removed, child, grandchild, next], other: [removed] });
    const input = {
      servers: [{ serverId: 'coding' }, { serverId: 'other' }],
      index: ledger,
      reachability: () => undefined,
      dismissed: new Set<string>(),
      hidden: new Set([hiddenTaskKey('coding', removed.taskId)]),
      nowMs: NOW,
    };
    expect(
      buildComputerCards(input).map((card) => [
        card.serverId,
        card.now.map((row) => row.task.taskId),
      ])
    ).toEqual([
      ['coding', [next.taskId]],
      ['other', [removed.taskId]],
    ]);
    expect(buildTaskTree(ledger.coding!.tasks)).toHaveLength(2);
    expect(ledger.coding!.tasks).toEqual([removed, child, grandchild, next]);
    expect(taskRowDestination(removed)).toEqual({
      kind: 'session',
      agentId: 'codex',
      asid: 'retained-session',
    });
    for (const state of ['done', 'failed', 'working'] as const) {
      expect(
        buildComputerCards({
          ...input,
          index: index({ coding: [{ ...removed, state, reopenCount: 1 }] }),
        }).map((card) => [card.serverId, card.now, card.finished])
      ).toEqual([
        ['coding', [], []],
        ['other', [], []],
      ]);
    }
  });

  test('Gateway-confirmed pane closures stay on Home as finished work', () => {
    const closed = [
      'the pane closed',
      'the pane closed: notes.md does not exist',
      'pane closed',
    ].map((summary, position) =>
      task(`closed-${position}`, 'failed', NOW, {
        summary,
        origin: 'device',
        binding: { kind: 'pane', sessionId: 'coding', paneId: `gone-${position}` },
      })
    );
    const origin = task('origin', 'done', NOW, {
      binding: { kind: 'agent_session', agentId: 'codex', asid: 'sending-session' },
    });
    const ledger = index({ coding: [...closed, origin] });
    const cards = buildComputerCards({
      servers: [{ serverId: 'coding' }],
      index: ledger,
      reachability: () => 'live',
      dismissed: new Set(),
      pending: [{ id: 'send', serverId: 'coding', goal: closed[0]!.goal, atMs: NOW }],
      nowMs: NOW,
      limits: { now: 5, finished: 5 },
    });
    // A closed pane's task is finished work with its saved summary, not a
    // row that vanished; the send that became it is settled by it.
    expect(cards[0]!.finished).toEqual(closed);
    expect(cards[0]!.pending).toEqual([]);
    expect(ledger.coding!.tasks).toEqual([...closed, origin]);
    expect(taskRowDestination(origin)).toEqual({
      kind: 'session',
      agentId: 'codex',
      asid: 'sending-session',
    });
    expect(buildTaskTree(ledger.coding!.tasks)).toHaveLength(4);
  });

  test('only a fresh complete inventory for the task session proves a pane gone', () => {
    const bound = task('bound', 'working', NOW - 1, {
      receivedAtMs: NOW - 1,
      binding: { kind: 'pane', sessionId: 'routing', paneId: 'terminal' },
    });
    const complete: ServerAgentsSnapshot = {
      serverId: 'coding',
      sessionId: 'routing',
      checkedAtMs: NOW,
      agents: [],
    };
    const listedPane = {
      id: 'terminal',
      paneId: 'terminal',
      name: 'Codex',
      status: 'unknown' as const,
      hasAgent: true,
    };
    const cases: [string, ServerAgentsSnapshot | undefined, boolean][] = [
      ['confirmed gone', complete, false],
      ['live pane', { ...complete, agents: [listedPane] }, true],
      ['loading inventory', undefined, true],
      ['legacy session scope', { ...complete, sessionId: undefined }, true],
      ['another session', { ...complete, sessionId: 'other' }, true],
      ['another computer', { ...complete, serverId: 'other' }, true],
      [
        'stale inventory',
        { ...complete, checkedAtMs: NOW - SERVER_AGENTS_STALE_AFTER_MS - 1 },
        true,
      ],
      ['before the task', { ...complete, checkedAtMs: NOW - 2 }, true],
      [
        'capped inventory',
        {
          ...complete,
          agents: Array.from({ length: MAX_SERVER_AGENTS }, (_, i) => ({
            ...listedPane,
            paneId: `other-${i}`,
          })),
        },
        true,
      ],
      [
        'partial legacy rows',
        { ...complete, agents: [{ ...listedPane, paneId: undefined }] },
        true,
      ],
    ];
    for (const [name, snapshot, shown] of cases) {
      const cards = buildComputerCards({
        servers: [{ serverId: 'coding' }],
        index: index({ coding: [bound] }),
        panesByServer: snapshot ? { coding: snapshot } : {},
        reachability: () => undefined,
        dismissed: new Set(),
        nowMs: NOW,
      });
      expect({
        name,
        shown: cards.some((card) => card.now.some((row) => row.task === bound)),
      }).toEqual({ name, shown });
    }
  });

  test('a closed parent remains while its child is open; completed results stay only in history', () => {
    const root = task('root', 'working', NOW - 1, {
      binding: { kind: 'pane', sessionId: 'routing', paneId: 'gone' },
    });
    const child = task('child', 'working', NOW - 1, {
      parentTaskId: root.taskId,
      binding: { kind: 'agent_session', agentId: 'codex', asid: 'child-session' },
    });
    const finished = task('finished', 'done', NOW - 1, {
      kind: 'command',
      summary: 'saved command output',
      binding: { kind: 'pane', sessionId: 'routing', paneId: 'gone-too' },
    });
    const ledger = index({ coding: [root, child, finished] });
    const cards = buildComputerCards({
      servers: [{ serverId: 'coding' }],
      index: ledger,
      panesByServer: {
        coding: { serverId: 'coding', sessionId: 'routing', checkedAtMs: NOW, agents: [] },
      },
      reachability: () => 'live',
      dismissed: new Set(),
      nowMs: NOW,
    });
    // The root's pane is gone, so it reads as done; it stays in Now only
    // because the work it started is still open, and that child is under it.
    expect(cards[0]!.now.map((row) => row.task)).toEqual([
      { ...root, state: 'done', settledAtMs: NOW },
    ]);
    expect(cards[0]!.now[0]!.children).toEqual([child]);
    expect(cards[0]!.finished).toEqual([]);
    expect(ledger.coding!.tasks).toEqual([root, child, finished]);
    expect(taskRowDestination(finished)).toEqual({ kind: 'result' });
  });

  test.each(['queued', 'working', 'waiting', 'done', 'failed', 'cancelled'] as const)(
    'remote exec %s stays in its originating conversation, not the receiving card',
    (state) => {
      const parent = task('parent', 'working', NOW, {
        origin: 'device',
        binding: { kind: 'agent_session', agentId: 'opencode', asid: 'origin-session' },
      });
      const mirror = task('mirror', state, NOW, {
        kind: 'command',
        origin: 'agent',
        parentTaskId: parent.taskId,
        binding: { kind: 'peer', peerId: 'mini', remoteTaskId: 'command' },
      });
      const remote = task('command', state, NOW, {
        kind: 'command',
        origin: 'peer',
        binding: { kind: 'pane', paneId: 'scratch', sessionId: 'default' },
      });
      const ledger = index({ source: [parent, mirror], mini: [remote] });
      const cards = buildComputerCards({
        servers: [{ serverId: 'source' }, { serverId: 'mini' }],
        index: ledger,
        reachability: () => 'live',
        dismissed: new Set(),
        nowMs: NOW,
      });
      expect(cards.map((card) => card.serverId)).toEqual(['source', 'mini']);
      expect(cards[1]!.now).toEqual([]);
      expect(cards[1]!.finished).toEqual([]);
      expect(cards[0]!.now[0]!.task).toEqual(parent);
      expect(buildTaskTree(ledger.source!.tasks)[0]!.children).toEqual([mirror]);
      expect(ledger.mini!.tasks).toEqual([remote]);
    }
  );

  test('completed tasks leave Home without hiding unfinished work or deleting history', () => {
    const completed = Array.from({ length: 21 }, (_, i) =>
      task(`command-${i}`, 'done', NOW + i, { kind: 'command' })
    );
    const running = task('running', 'working', NOW - 1);
    const ledger = index({ mini: [...completed, running] });
    const input = {
      servers: [{ serverId: 'mini' }],
      index: ledger,
      reachability: () => 'live' as const,
      dismissed: new Set<string>(),
      nowMs: NOW,
      limits: { now: 20, finished: 20 },
    };
    const [card] = buildComputerCards(input);
    expect(card!.now.map((row) => row.task.taskId)).toEqual(['running']);
    expect(card!.nowTotal).toBe(1);
    expect(card!.finished).toEqual([]);
    expect(groupTaskTree(buildTaskTree(ledger.mini!.tasks)).finished).toContain(completed[0]!);
    expect(ledger.mini!.tasks).toHaveLength(22);
    const [settled] = buildComputerCards({
      ...input,
      index: index({ mini: [...completed, { ...running, state: 'done' }] }),
    });
    expect(settled!.now).toEqual([]);
    expect(settled!.finished).toEqual([]);
    const [reopened] = buildComputerCards({
      ...input,
      index: index({ mini: [{ ...running, reopenCount: 1 }] }),
    });
    expect(reopened!.now[0]!.task.taskId).toBe('running');
  });

  const servers = [
    { serverId: 'idle' },
    { serverId: 'busy' },
    { serverId: 'asks' },
    { serverId: 'off' },
  ];

  test('empty or reconnecting ledgers never remove paired computer destinations', () => {
    const paired = [{ serverId: 'osk' }, { serverId: 'mini' }];
    for (const miniStatus of ['live', 'offline', 'live'] as const) {
      const cards = buildComputerCards({
        servers: paired,
        index: {},
        reachability: (id) => (id === 'mini' ? miniStatus : 'live'),
        dismissed: new Set(),
        nowMs: NOW,
      });
      expect(cards.map((card) => card.serverId)).toEqual(['osk', 'mini']);
      expect(cards[1]!.activity).toBe(miniStatus === 'offline' ? 'offline' : 'idle');
      expect(cards.every((card) => card.now.length === 0 && card.finished.length === 0)).toBe(true);
    }
  });

  test('sorted needs-you, working, paused, idle; offline stays selectable last', () => {
    const cards = buildComputerCards({
      requests: {
        request: {
          target: {
            kind: 'agent-session',
            serverId: 'asks',
            asid: 'session',
            sessionId: 'session',
            directory: '/work',
          },
          requestIds: ['request'],
          observedAt: NOW,
        },
      },
      servers: [...servers, { serverId: 'paused' }],
      index: index({
        idle: [task('d', 'done', 1)],
        busy: [task('w', 'working', 2)],
        asks: [
          task('r', 'working', 3),
          task('c', 'waiting', 4, {
            parentTaskId: 'r',
            binding: { kind: 'agent_session', agentId: 'agent', asid: 'session' },
          }),
        ],
        off: [task('w2', 'working', 5)],
        paused: [task('p', 'idle_unconfirmed', 6)],
      }),
      reachability: (id) => (id === 'off' ? 'offline' : 'live'),
      dismissed: new Set(),
      nowMs: NOW,
    });
    expect(cards.map((card) => [card.serverId, card.activity])).toEqual([
      ['asks', 'needs-you'],
      ['busy', 'working'],
      ['paused', 'paused'],
      ['idle', 'idle'],
      ['off', 'offline'],
    ]);
    expect(cards[0]!.now[0]!.children.map((child) => child.taskId)).toEqual(['c']);
  });

  test('a card whose ledger is not followed sorts as idle, not by its old rows', () => {
    const cards = buildComputerCards({
      servers,
      index: index({
        busy: [task('w', 'working', 2)],
        asks: [task('c', 'waiting', 4)],
      }),
      reachability: () => 'live',
      dismissed: new Set(),
      nowMs: NOW,
      followed: new Set(['busy']),
    });
    expect(cards.map((card) => [card.serverId, card.activity])).toEqual([
      ['busy', 'working'],
      ['idle', 'idle'],
      ['asks', 'idle'],
      ['off', 'idle'],
    ]);
  });

  test('now holds open roots by urgency (working, starting, paused), capped; finished leaves out acknowledged tasks', () => {
    const tasks = [
      task('w1', 'working', 10),
      task('w2', 'queued', 9),
      task('w3', 'dispatching', 8),
      task('w4', 'working', 7),
      task('idle', 'idle_unconfirmed', 6),
      task('f1', 'done', 5),
      task('f2', 'failed', 4),
      task('f3', 'cancelled', 3),
    ];
    const [card] = buildComputerCards({
      servers: [{ serverId: 'a' }, { serverId: 'b' }],
      index: index({ a: tasks }),
      reachability: () => 'live',
      dismissed: new Set([dismissedKey('a', { taskId: 'f1' })]),
      nowMs: NOW,
    });
    // Empty b remains a selectable computer; the task row limits still apply.
    expect(card!.now.map((row) => row.task.taskId)).toEqual(['w1', 'w4', 'w2', 'w3', 'idle']);
    expect(card!.nowTotal).toBe(5);
    expect(card!.finished.map((done) => done.taskId)).toEqual(['f2', 'f3']);
  });

  test('a sent goal shows until a task with that goal arrives', () => {
    const pending = [{ id: 'p', serverId: 'a', goal: 'goal x', atMs: 1 }];
    const waiting = buildComputerCards({
      servers: [{ serverId: 'a' }],
      index: {},
      reachability: () => 'live',
      dismissed: new Set(),
      nowMs: NOW,
      pending,
    });
    expect(waiting[0]!.pending).toEqual(pending);
    expect(waiting[0]!.activity).toBe('working');
    const arrived = buildComputerCards({
      servers: [{ serverId: 'a' }],
      index: index({ a: [task('x', 'working', 2)] }),
      reachability: () => 'live',
      dismissed: new Set(),
      nowMs: NOW,
      pending,
    });
    expect(arrived[0]!.pending).toEqual([]);
    // A send that failed keeps its row, but the computer is not busy with it.
    const failed = buildComputerCards({
      servers: [{ serverId: 'a' }],
      index: {},
      reachability: () => 'live',
      dismissed: new Set(),
      nowMs: NOW,
      pending: [{ ...pending[0]!, failed: true as const }],
    });
    expect(failed[0]!.pending).toHaveLength(1);
    expect(failed[0]!.activity).not.toBe('working');
    // A goal sent straight to its session stands for it until that session's
    // task appears, whatever goal text the task carries.
    const bound = { ...pending[0]!, asid: 'as-1' };
    const sessionTask = task('y', 'working', 2, {
      goal: 'renamed by the agent',
      binding: { kind: 'agent_session', agentId: 'a', asid: 'as-1' },
    });
    const boundCards = (tasks: TaskView[]) =>
      buildComputerCards({
        servers: [{ serverId: 'a' }],
        index: tasks.length ? index({ a: tasks }) : {},
        reachability: () => 'live',
        dismissed: new Set(),
        nowMs: NOW,
        pending: [bound],
      })[0]!;
    expect(boundCards([]).activity).toBe('working');
    expect(boundCards([sessionTask]).pending).toEqual([]);
  });
});

describe('work that outlives its root', () => {
  test('a finished root with a working child stays in Now and the card is working', () => {
    const [card] = buildComputerCards({
      servers: [{ serverId: 'a' }],
      index: index({
        a: [task('root', 'done', 5), task('child', 'working', 6, { parentTaskId: 'root' })],
      }),
      reachability: () => 'live',
      dismissed: new Set(),
      nowMs: NOW,
    });
    expect(card!.activity).toBe('working');
    expect(card!.now.map((row) => [row.task.taskId, row.children.map((c) => c.taskId)])).toEqual([
      ['root', ['child']],
    ]);
    expect(card!.finished).toEqual([]);
  });

  test('the gateway count keeps a finished root open for children beyond the page', () => {
    const [card] = buildComputerCards({
      servers: [{ serverId: 'a' }],
      index: index({
        a: [task('root', 'done', 5, { children: { total: 1, active: 0, waiting: 1, failed: 0 } })],
      }),
      reachability: () => 'live',
      dismissed: new Set(),
      nowMs: NOW,
    });
    expect(card!.now.map((row) => row.task.taskId)).toEqual(['root']);
    expect(card!.finished).toEqual([]);
    expect(card!.activity).toBe('paused');
  });

  test('an open child known only from the count makes the card working', () => {
    const [card] = buildComputerCards({
      servers: [{ serverId: 'a' }],
      index: index({
        a: [task('root', 'done', 5, { children: { total: 1, active: 1, waiting: 0, failed: 0 } })],
      }),
      reachability: () => 'live',
      dismissed: new Set(),
      nowMs: NOW,
    });
    expect(card!.activity).toBe('working');
  });
});

describe('the Sent row', () => {
  test("a bound row waits for the agent's first reply, then follows the session's run", () => {
    const said = (status: string, roles: string[]) => ({
      info: { status },
      timeline: roles.map((role) => ({ role })),
    });
    const cases: [ReturnType<typeof said>, BoundSessionState][] = [
      [said('busy', ['user']), 'waiting'],
      [said('busy', ['user', 'assistant']), 'working'],
      [said('idle', ['user', 'assistant']), 'done'],
      [said('failed', ['user', 'assistant']), 'failed'],
    ];
    expect(cases.map(([snapshot]) => boundSessionState(snapshot))).toEqual(
      cases.map(([, state]) => state)
    );
  });

  test('unconfirmed sends remain visible while successfully answered sends leave Home', () => {
    const at = 1_000;
    const later = at + PENDING_DISPATCH_TTL_MS;
    const sent = { id: 's', serverId: 'a', goal: 'g', atMs: at };
    expect(pendingUnconfirmed(sent, at + 1)).toBe(false);
    expect(pendingUnconfirmed(sent, later)).toBe(true);
    expect(pendingUnconfirmed({ ...sent, asid: 'as-1' }, later)).toBe(false);
    expect(pendingUnconfirmed({ ...sent, failed: true }, later)).toBe(false);
    const cases: [PendingDispatch, number, shown: boolean, working: boolean][] = [
      [sent, at + 1, true, true],
      // Still shown, as delivery not confirmed; no longer work.
      [sent, later, true, false],
      // A failed send holds its draft: shown, never work.
      [{ ...sent, failed: true }, later, true, false],
      // Sent to its session and no task yet: shown ("no reply yet"), no longer work.
      [{ ...sent, asid: 'as-1' }, at + 1, true, true],
      [{ ...sent, asid: 'as-1' }, later, true, false],
      // The agent replied: the row follows its session's run, however long.
      [{ ...sent, asid: 'as-1', reply: { state: 'working', atMs: at } }, later, true, true],
      [{ ...sent, asid: 'as-1', reply: { state: 'done', atMs: at } }, later, false, false],
    ];
    expect(
      cases.map(([item, now]) => [pendingShown(item, now), pendingWorking(item, now)])
    ).toEqual(cases.map(([, , shown, working]) => [shown, working]));
  });

  const pending = [{ id: 'p', serverId: 'a', goal: 'goal x', atMs: 100 }];
  const cardFor = (tasks: TaskView[]) =>
    buildComputerCards({
      servers: [{ serverId: 'a' }],
      index: index({ a: tasks }),
      reachability: () => 'live',
      dismissed: new Set(),
      nowMs: NOW,
      pending,
    })[0]!;

  test('an older task with the same goal does not settle it', () => {
    expect(cardFor([task('x', 'failed', 100 - PENDING_CLOCK_SKEW_MS - 1)]).pending).toEqual(
      pending
    );
  });

  test('a computer clock a little behind the phone still settles it', () => {
    expect(cardFor([task('x', 'working', 100 - 30_000, { origin: 'device' })]).pending).toEqual([]);
  });

  test('a task from elsewhere does not settle it; a device task does', () => {
    expect(cardFor([task('x', 'working', 150, { origin: 'mcp' })]).pending).toEqual(pending);
    expect(cardFor([task('x', 'working', 150, { origin: 'device' })]).pending).toEqual([]);
  });
});

describe('groupTaskTree', () => {
  test('a root goes where its most urgent work is', () => {
    const groups = groupTaskTree(
      buildTaskTree([
        task('asks', 'working', 1),
        task('asks-child', 'waiting', 2, { parentTaskId: 'asks' }),
        task('busy', 'done', 3),
        task('busy-child', 'working', 4, { parentTaskId: 'busy' }),
        task('over', 'done', 5),
      ])
    );
    expect(groups.attention.map((t) => t.taskId)).toEqual(['asks']);
    expect(groups.active.map((t) => t.taskId)).toEqual(['busy']);
    expect(groups.finished.map((t) => t.taskId)).toEqual(['over']);
  });
});

describe('taskRowVisual: two rules no other row pins', () => {
  const states: TaskState[] = [
    'queued',
    'dispatching',
    'working',
    'waiting',
    'idle_unconfirmed',
    'done',
    'failed',
    'cancelled',
  ];
  const visualOf = (state: TaskState) =>
    taskRowVisual(task('t', state, 1), { canComplete: false, acknowledged: false });

  test('only working spins', () => {
    expect(states.filter((state) => visualOf(state).spins)).toEqual(['working']);
  });

  test('remembered work keeps progress and actions without live animation', () => {
    const input = task('t', 'working', 1, { progress: 'Still checking' });
    const live = taskRowVisual(input, { canComplete: true, acknowledged: false });
    const cached = taskRowVisual(input, {
      canComplete: true,
      acknowledged: false,
      statusCurrent: false,
    });
    expect(live.spins).toBe(true);
    expect(cached).toMatchObject({
      spins: false,
      line: live.line,
      clock: live.clock,
      actions: live.actions,
      tone: live.tone,
    });
  });

  test('remembered waiting state keeps its actions without a fresh arrival pulse', () => {
    const input = task('t', 'waiting', 1);
    const live = taskRowVisual(input, { canComplete: false, acknowledged: false });
    const cached = taskRowVisual(input, {
      canComplete: false,
      acknowledged: false,
      statusCurrent: false,
    });
    expect(live.needsYou).toBe(true);
    expect(cached.needsYou).toBeUndefined();
    expect(cached.line).toEqual(live.line);
    expect(cached.actions).toEqual(live.actions);
  });

  test('an idle agent is never shown as done (idle is not done)', () => {
    const idle = visualOf('idle_unconfirmed');
    expect(idle.tone).toBe('textMuted');
  });
});

describe('taskRowVisual: the rules the state table carries', () => {
  const pane = { kind: 'pane', sessionId: 's', paneId: 'p1', agentId: 'codex' } as const;
  const open = (state: TaskState, extra: Partial<TaskView> = {}) =>
    task('t', state, 1, { binding: pane, ...extra });
  const plain = { canComplete: false, acknowledged: false };
  test.each([
    [
      'a progress line with no words falls back to the agent',
      open('working', { progress: '──────' }),
      plain,
      { line: { kind: 'agent' }, clock: 'elapsed', actions: ['open', 'cancel'] },
    ],
    [
      'needs you: the warning tone and an arrival pulse, no edge, and Mark done where the gateway takes it',
      open('waiting', { summary: 'Allow edit?' }),
      { ...plain, canComplete: true },
      {
        line: { kind: 'waiting', text: 'Allow edit?' },
        tone: 'warning',
        needsYou: true,
        actions: ['open', 'cancel', 'markDone'],
      },
    ],
    [
      'paused: the hint is the last line, without a marker run into it, and no fill',
      open('idle_unconfirmed', { summary: 'tests pass\nHello. How can I help?MUQUN_TASK_DONE: x' }),
      plain,
      { line: { kind: 'paused', text: 'Hello. How can I help?' } },
    ],
    [
      'an acknowledged task loses Acknowledge',
      open('done', { summary: 'PONG' }),
      { ...plain, acknowledged: true },
      { line: { kind: 'result', text: 'PONG' }, clock: 'ago', actions: ['open'] },
    ],
    [
      'a failed pane task still opens its pane, with its error',
      open('failed', { summary: 'the pane closed' }),
      plain,
      { line: { kind: 'error', text: 'the pane closed' }, actions: ['open', 'acknowledge'] },
    ],
    [
      'a failed task with only an exit code still opens its computer',
      task('t', 'failed', 1, { exitCode: 2 }),
      plain,
      { line: { kind: 'exit', code: 2 }, actions: ['open', 'acknowledge'] },
    ],
    [
      'a working mirror whose computer went quiet says so, and still takes Mark done',
      task('t', 'working', 1, {
        binding: { kind: 'peer', peerId: 'srv-cedar', remoteTaskId: 'r' },
        progress: 'running tests',
        peerReachable: false,
        peerLastSeenMs: 40,
      }),
      { ...plain, canComplete: true },
      { line: { kind: 'unreachable', lastSeenMs: 40 }, actions: ['open', 'cancel', 'markDone'] },
    ],
    [
      'a dispatching mirror whose computer never answered takes Mark done',
      task('t', 'dispatching', 1, {
        binding: { kind: 'peer', peerId: 'srv-cedar', remoteTaskId: '' },
        peerReachable: false,
      }),
      { ...plain, canComplete: true },
      { line: { kind: 'unreachable' }, actions: ['open', 'cancel', 'markDone'] },
    ],
    [
      'a failed mirror is worded from its reason, never its summary',
      task('t', 'failed', 1, {
        binding: { kind: 'peer', peerId: 'srv-cedar', remoteTaskId: 'r' },
        summary: 'peer_unlinked: cedar was unlinked',
        reason: 'peer_unlinked',
      }),
      plain,
      { line: { kind: 'mirrorFailed', reason: 'peer_unlinked' } },
    ],
    [
      "a refused create (no reason, no task over there) gets the general line, not the gateway's text",
      task('t', 'failed', 1, {
        binding: { kind: 'peer', peerId: 'srv-cedar', remoteTaskId: '' },
        summary: 'cedar does not take work from other computers',
      }),
      plain,
      { line: { kind: 'mirrorFailed', reason: '' } },
    ],
    [
      "a mirror whose task over there failed shows that task's own summary",
      task('t', 'failed', 1, {
        binding: { kind: 'peer', peerId: 'srv-cedar', remoteTaskId: 'r' },
        summary: 'tests failed: 3',
      }),
      plain,
      { line: { kind: 'error', text: 'tests failed: 3' } },
    ],
    [
      "a reachable mirror shows its computer's own progress",
      task('t', 'working', 1, {
        binding: { kind: 'peer', peerId: 'srv-cedar', remoteTaskId: 'r' },
        progress: 'running tests',
        peerReachable: true,
      }),
      plain,
      { line: { kind: 'progress', text: 'running tests' } },
    ],
  ] as const)('%s', (_name, input, opts, expected) => {
    expect(taskRowVisual(input, opts)).toMatchObject(expected);
  });
});

describe('sessionRowTitle', () => {
  const named = { asid: 'ses-1', title: 'Renamed later' };
  // task title as the ledger kept it, task state, session title -> row title
  test.each<[string, Partial<TaskView>, TaskState, { asid: string; title?: string }, string]>([
    [
      'an ended task named after the session yields to a rename',
      { title: 'Old name' },
      'done',
      named,
      'Renamed later',
    ],
    [
      'an open task follows the session on the gateway',
      { title: 'Old name' },
      'working',
      named,
      'Old name',
    ],
    [
      'a label is the task’s own name',
      { title: 'Old name', label: 'Fix test' },
      'done',
      named,
      'Fix test',
    ],
    [
      'a title from the goal is not the session’s name',
      { title: 'goal t' },
      'done',
      named,
      'goal t',
    ],
    [
      'an untitled session keeps the task’s title',
      { title: 'Old name' },
      'done',
      { asid: 'ses-1', title: 'ses-1' },
      'Old name',
    ],
  ])('%s', (_name, extra, state, session, expected) => {
    expect(sessionRowTitle(task('t', state, 1, extra), session)).toBe(expected);
  });
});
