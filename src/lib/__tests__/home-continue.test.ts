import { expect, test } from 'bun:test';
import {
  homeContinueEntries,
  homeContinueCommand,
  homeContinueObservationNow,
  type HomeContinueEntry,
} from '../home-continue';
import { homeServerModel } from '../home-server-model';
import type { HomeRecentEntry } from '../home-recents';
import type { ServerAgentsIndex } from '../server-agents';

const snapshots: ServerAgentsIndex = {
  a: {
    serverId: 'a',
    sessionId: 'routing',
    checkedAtMs: 1,
    agents: [
      { id: 'agent', paneId: 'p1', name: 'Current agent title', hasAgent: true, status: 'idle' },
      { id: 'p2', paneId: 'p2', name: 'Shell', hasAgent: false, status: 'idle' },
    ],
  },
};
const history: HomeRecentEntry = {
  key: 'old',
  title: 'Old name',
  atMs: 20,
  target: { kind: 'gateway-terminal', serverId: 'a', sessionId: 'routing', paneId: 'p2' },
};
const input = {
  serverIds: ['a'],
  hostIds: [],
  snapshots,
  recents: [],
  reachabilityByServer: { a: 'unknown' as const },
  paneMode: 'all' as const,
};

/** What the first row's meta line says about its observation at `nowMs`. */
function shownAt(rows: HomeContinueEntry[], nowMs: number, confirmedAtMs = 0) {
  const observation = rows[0]?.observation;
  return observation && homeContinueObservationNow(observation, confirmedAtMs, nowMs);
}

test('first Home visit lists the agent panes Classic shows, never a plain terminal', () => {
  const rows = homeContinueEntries(input);
  const classic = homeServerModel({
    serverId: 'a',
    snapshot: snapshots.a,
    reachability: 'unknown',
    paneMode: 'all',
    nowMs: 100,
  });
  expect(rows.map((row) => row.key)).toEqual(
    classic.rows
      .filter((row) => row.agent.hasAgent)
      .map((row) => JSON.stringify([row.key, 'routing']))
  );
  expect(rows.map((row) => row.title)).toEqual(['Current agent title']);
  expect(rows[0].destination).toEqual({
    type: 'pane',
    serverId: 'a',
    paneId: 'p1',
    sessionId: 'routing',
    cwd: undefined,
  });
  expect(shownAt(rows, 100)).toEqual({
    kind: 'gateway-agent',
    status: 'idle',
    age: { unit: 'now', value: 0 },
    stale: false,
  });
});

test('Terminal metadata uses the structured gateway agent label and never guesses from a title', () => {
  const rows = homeContinueEntries({
    ...input,
    snapshots: {
      a: {
        ...snapshots.a,
        agents: [
          {
            id: 'known',
            paneId: 'known-pane',
            name: 'Release notes',
            agentLabel: 'Claude Code',
            hasAgent: true,
            status: 'idle',
          },
          {
            id: 'unknown',
            paneId: 'unknown-pane',
            name: 'Codex-looking title',
            hasAgent: true,
            status: 'idle',
          },
        ],
      },
    },
  });

  expect(rows.find((row) => row.title === 'Release notes')?.agentLabel).toBe('Claude Code');
  expect(rows.find((row) => row.title === 'Codex-looking title')?.agentLabel).toBeUndefined();
});

test('OpenCode recents show only current Gateway observations and keep honest age', () => {
  const recent: HomeRecentEntry = {
    key: 'opencode',
    title: 'Build release',
    atMs: 20,
    target: {
      kind: 'agent-session',
      serverId: 'a',
      sessionId: 'routing',
      directory: '/workspace',
      asid: 'root',
    },
    sessionObservation: { status: 'busy', observedAtMs: 10_000 },
  };
  const rows = homeContinueEntries({ ...input, snapshots: {}, recents: [recent] });
  expect(shownAt(rows, 70_000)).toEqual({
    kind: 'agent-session',
    status: 'busy',
    age: { unit: 'now', value: 0 },
    stale: false,
  });

  expect(
    homeContinueEntries({
      ...input,
      snapshots: {},
      recents: [recent],
      reachabilityByServer: { a: 'offline' },
    })
  ).toEqual([]);

  const stale = shownAt(rows, 400_001);
  expect(stale).toMatchObject({
    kind: 'agent-session',
    age: { unit: 'minute', value: 6 },
    stale: true,
  });
  expect(stale?.status).toBeUndefined();
  // A pass that found the same status again keeps it current without a rebuild.
  expect(shownAt(rows, 400_001, 390_000)).toMatchObject({ status: 'busy', stale: false });
});

test('authoritative deletion wins over pane history', () => {
  expect(
    homeContinueEntries({
      ...input,
      snapshots: { a: { ...snapshots.a, agents: [] } },
      recents: [history],
    })
  ).toEqual([]);
});

test('one server cannot supply another server panes', () => {
  expect(
    homeContinueEntries({ ...input, snapshots: { a: { ...snapshots.a, serverId: 'b' } } })
  ).toEqual([]);
});

test('Continue hides every gateway-owned entry while its gateway is offline', () => {
  const blocked = {
    ...input,
    snapshots: {
      a: {
        ...snapshots.a,
        agents: [
          {
            id: 'agent',
            paneId: 'p1',
            name: 'Needs approval',
            hasAgent: true,
            status: 'blocked' as const,
          },
        ],
      },
    },
  };

  expect(shownAt(homeContinueEntries(blocked), 100)?.status).toBe('blocked');
  expect(homeContinueEntries({ ...blocked, reachabilityByServer: { a: 'offline' } })).toEqual([]);
  expect(shownAt(homeContinueEntries(blocked), 1_000_000)?.status).toBeUndefined();
});

test('plain panes and history-only entries never receive agent status', () => {
  const paneRows = homeContinueEntries(input);
  expect(paneRows[1]?.observation).toBeUndefined();
  expect(
    homeContinueEntries({ ...input, snapshots: {}, recents: [history] })[0]?.observation
  ).toBeUndefined();
});

const T = 1_700_000_000_000;
function gatewayAgent(asid: string, updatedMs: number) {
  return {
    asid,
    agentId: 'opencode',
    title: `${asid} task`,
    directory: '/w',
    status: 'idle' as const,
    updatedMs,
  };
}
const rankingInput = {
  ...input,
  snapshots: { a: { ...snapshots.a, sessionId: 'routing', checkedAtMs: T } },
  gatewaySessions: {
    serverId: 'a',
    sessionId: 'routing',
    observedAtMs: T,
    sessions: [gatewayAgent('newer', T + 1_000), gatewayAgent('older', T - 1_000)],
  },
};

test('a terminal with neither a visit nor activity ranks last', () => {
  const rows = homeContinueEntries(rankingInput);
  expect(rows.at(-1)?.atMs).toBe(0);
  expect(rows.slice(0, 2).map((row) => row.title)).toEqual(['newer task', 'older task']);
});

test('a pane snapshot keeps its routing session through the Home navigation command', () => {
  const rows = homeContinueEntries({
    ...input,
    snapshots: { a: { ...snapshots.a!, sessionId: 'other-routing-session' } },
  });
  expect(homeContinueCommand(rows[0]!.destination)).toEqual({
    type: 'resume-server',
    target: {
      kind: 'gateway-terminal',
      serverId: 'a',
      sessionId: 'other-routing-session',
      paneId: 'p1',
    },
  });
});

test('terminal and SSH recents are never session rows, whatever the backend', () => {
  const rows = homeContinueEntries({
    ...input,
    hostIds: ['host'],
    recents: [
      history,
      { key: 'ssh', title: 'Box', atMs: 30, target: { kind: 'ssh-host', hostId: 'host' } },
      {
        key: 'kept',
        title: 'Kept terminal',
        atMs: 40,
        target: { kind: 'gateway-terminal', serverId: 'a', sessionId: 'herdr-core', paneId: 't7' },
      },
    ],
  });
  expect(rows.map((row) => row.title)).toEqual(['Current agent title']);
});
