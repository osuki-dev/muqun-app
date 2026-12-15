import { normalizeAgentId, type AgentSessionInfo } from './agent-protocol';
import type { SessionNode } from './agent-session-tree';
import type { TaskView } from './task-ledger';

/** The newest assignment owns a reused session's current task relationship. */
export function sessionAssignment(
  tasks: readonly TaskView[] | undefined,
  asid: string,
  agentId: string
): TaskView | undefined {
  let newest: TaskView | undefined;
  for (const task of tasks ?? []) {
    if (
      task.binding.kind === 'agent_session' &&
      task.binding.asid === asid &&
      normalizeAgentId(task.binding.agentId) === normalizeAgentId(agentId) &&
      (!newest || task.updatedMs > newest.updatedMs)
    )
      newest = task;
  }
  return newest;
}

export function hasTaskChildren(
  tasks: readonly TaskView[] | undefined,
  session: AgentSessionInfo
): boolean {
  const parent = sessionAssignment(tasks, session.asid, session.agent_id);
  return Boolean(parent && tasks?.some((task) => task.parentTaskId === parent.taskId));
}

export function isAssignedBot(
  tasks: readonly TaskView[] | undefined,
  asid: string,
  agentId: string
): boolean {
  const task = sessionAssignment(tasks, asid, agentId);
  return Boolean(
    task?.parentTaskId &&
    tasks?.some(
      (parent) => parent.taskId === task.parentTaskId && parent.binding.kind === 'agent_session'
    )
  );
}

export type TaskSessionNode = SessionNode & { task?: TaskView };

/** Gateway task lineage can cross providers, unlike an adapter's native child list. */
export function withTaskSessionNodes(
  native: readonly SessionNode[],
  root: AgentSessionInfo | undefined,
  tasks: readonly TaskView[] | undefined
): TaskSessionNode[] {
  const nodes: TaskSessionNode[] = [...native];
  if (!root || !tasks) return nodes;
  const parent = sessionAssignment(tasks, root.asid, root.agent_id);
  if (!parent) return nodes;
  const pending = [{ task: parent, depth: 0 }];
  const seen = new Set<string>();
  for (let i = 0; i < pending.length; i++) {
    const entry = pending[i];
    if (!entry || seen.has(entry.task.taskId)) continue;
    const { task, depth } = entry;
    seen.add(task.taskId);
    const children = tasks.filter((child) => child.parentTaskId === task.taskId);
    const binding = task.binding;
    if (binding.kind !== 'agent_session') {
      for (const child of children) pending.push({ task: child, depth: depth + 1 });
      continue;
    }
    // A session reused by another task is no longer this assignment's Bot.
    if (sessionAssignment(tasks, binding.asid, binding.agentId)?.taskId !== task.taskId) continue;
    for (const child of children) pending.push({ task: child, depth: depth + 1 });
    const index = nodes.findIndex(
      (node) =>
        node.session.asid === binding.asid &&
        normalizeAgentId(node.session.agent_id) === normalizeAgentId(binding.agentId)
    );
    const known = index >= 0 ? nodes[index] : undefined;
    const session: AgentSessionInfo = known?.session ?? {
      asid: binding.asid,
      backend_session_id: binding.asid,
      agent_id: binding.agentId,
      title: task.title ?? task.label ?? task.goal.split('\n')[0] ?? '',
      model: null,
      status: 'unknown',
      updated_ms: task.updatedMs,
    };
    const node = {
      session,
      depth,
      hasChildren: Boolean(known?.hasChildren || children.length),
      task,
    };
    if (index >= 0) nodes[index] = node;
    else nodes.push(node);
  }
  return nodes;
}

/** Fetch ancestry omitted by the bounded recent-task page without inventing parents. */
export async function withTaskAncestors(
  recent: readonly TaskView[],
  read: (id: string) => Promise<TaskView | null>
): Promise<TaskView[]> {
  const tasks = new Map(recent.map((task) => [task.taskId, task]));
  const requested = new Set(tasks.keys());
  let budget = 100;
  while (budget > 0) {
    const missing = [
      ...new Set(
        [...tasks.values()].flatMap((task) =>
          task.parentTaskId && !requested.has(task.parentTaskId) ? [task.parentTaskId] : []
        )
      ),
    ].slice(0, Math.min(10, budget));
    if (!missing.length) break;
    missing.forEach((id) => requested.add(id));
    budget -= missing.length;
    const parents = await Promise.all(missing.map((id) => read(id).catch(() => null)));
    parents.forEach((task, index) => {
      if (task && task.taskId === missing[index]) tasks.set(task.taskId, task);
    });
  }
  return [...tasks.values()];
}
