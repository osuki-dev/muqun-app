import { expect, test } from 'bun:test';
import {
  hasTaskChildren,
  isAssignedBot,
  withTaskSessionNodes,
  withTaskAncestors,
} from '../agent-task-sessions';
import type { AgentSessionInfo } from '../agent-protocol';
import type { TaskView } from '../task-ledger';

const lead: AgentSessionInfo = {
  asid: 'lead',
  backend_session_id: 'lead',
  agent_id: 'codex',
  title: 'Lead',
  model: null,
  status: 'idle',
  updated_ms: 1,
};
function task(taskId: string, asid: string, agentId: string, parentTaskId?: string): TaskView {
  return {
    taskId,
    kind: 'delegation',
    state: 'working',
    goal: taskId,
    updatedMs: 1,
    binding: { kind: 'agent_session', asid, agentId },
    parentTaskId,
  };
}

test('a cross-provider Bot belongs to its Lead without native parent metadata', () => {
  const tasks = [task('root', 'lead', 'codex'), task('bot', 'worker', 'opencode', 'root')];
  tasks[1]!.state = 'done';
  expect(hasTaskChildren(tasks, lead)).toBe(true);
  expect(isAssignedBot(tasks, 'worker', 'opencode')).toBe(true);
  expect(isAssignedBot(tasks, 'worker', 'codex')).toBe(false);
  const nodes = withTaskSessionNodes(
    [{ session: lead, depth: 0, hasChildren: false }],
    lead,
    tasks
  );
  expect(nodes.map((node) => [node.session.asid, node.depth, node.task?.state])).toEqual([
    ['lead', 0, 'working'],
    ['worker', 1, 'done'],
  ]);
  // Task completion is distinct from the unknown native session status.
  expect(nodes[1]!.session.status).toBe('unknown');
});

test('a reused session is not hidden under its old assignment, and orphans remain reachable', () => {
  const tasks = [task('root', 'lead', 'codex'), task('old', 'worker', 'opencode', 'root')];
  const newer = { ...task('new', 'worker', 'opencode'), updatedMs: 2 };
  tasks.push(newer, task('orphan', 'orphan-session', 'opencode', 'missing'));
  expect(isAssignedBot(tasks, 'worker', 'opencode')).toBe(false);
  expect(isAssignedBot(tasks, 'orphan-session', 'opencode')).toBe(false);
  expect(withTaskSessionNodes([], lead, tasks).map((node) => node.session.asid)).toEqual(['lead']);
});

test('native descendants and ledger assignments merge without duplicate sessions or cycles', () => {
  const worker = { ...lead, asid: 'worker', agent_id: 'opencode', title: 'Native title' };
  const tasks = [
    task('root', 'lead', 'codex', 'nested'),
    task('bot', 'worker', 'opencode', 'root'),
    task('nested', 'child', 'claude', 'bot'),
  ];
  const nodes = withTaskSessionNodes(
    [
      { session: lead, depth: 0, hasChildren: true },
      { session: worker, depth: 1, hasChildren: false },
    ],
    lead,
    tasks
  );
  expect(nodes.map((node) => node.session.asid)).toEqual(['lead', 'worker', 'child']);
  expect(nodes[1]!.session.title).toBe('Native title');
  expect(nodes[2]!.depth).toBe(2);
});

test('an old Lead outside the recent page still owns its newer Bots', async () => {
  const recent = [task('bot', 'worker', 'opencode', 'root')];
  const calls: string[] = [];
  const tasks = await withTaskAncestors(recent, async (id) => {
    calls.push(id);
    return task('root', 'lead', 'codex', 'bot');
  });
  expect(calls).toEqual(['root']);
  expect(isAssignedBot(tasks, 'worker', 'opencode')).toBe(true);
  expect(hasTaskChildren(tasks, lead)).toBe(true);
  expect(withTaskSessionNodes([], lead, tasks).map((node) => node.session.asid)).toEqual([
    'lead',
    'worker',
  ]);
  const unavailable = await withTaskAncestors(recent, async () => {
    throw new Error('offline');
  });
  expect(unavailable).toEqual(recent);
  expect(isAssignedBot(unavailable, 'worker', 'opencode')).toBe(false);
});
