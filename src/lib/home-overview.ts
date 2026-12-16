import type { GatewayAgentSession } from './home-continue';
import { asRecord } from './record';
import type { ServerAgent } from './server-agents';

export const HOME_OVERVIEW_CAPABILITY = 'home_overview_v1';
/** The gateway's cap on the sessions one overview carries; fewer is the whole listing. */
export const HOME_OVERVIEW_MAX_SESSIONS = 50;
export type HomeOverview = {
  unavailableProviders?: string[];
  unavailableWorkspaces?: string[];
  workspaces: { sessionId: string; agents: ServerAgent[] }[];
  sessions: GatewayAgentSession[];
  childSessions?: { asid: string; agentId: string; parentId: string }[];
};
const id = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  !/[\u0000-\u001f]/.test(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096;
const optionalText = (value: unknown) => value === undefined || text(value);

/** Validate the Gateway's ready-to-display projection; do not sort or infer identities. */
export function parseHomeOverview(value: unknown): HomeOverview | null {
  const row = asRecord(value);
  if (
    !row ||
    !Array.isArray(row.workspaces) ||
    row.workspaces.length > 16 ||
    !Array.isArray(row.sessions) ||
    row.sessions.length > HOME_OVERVIEW_MAX_SESSIONS
  )
    return null;
  for (const key of ['unavailableProviders', 'unavailableWorkspaces']) {
    const values = row[key];
    if (
      values !== undefined &&
      (!Array.isArray(values) ||
        values.length > 16 ||
        !values.every(id) ||
        new Set(values).size !== values.length)
    )
      return null;
  }
  const workspaceIds = new Set<string>();
  for (const value of row.workspaces) {
    const workspace = asRecord(value);
    if (
      !workspace ||
      !id(workspace.sessionId) ||
      workspaceIds.has(workspace.sessionId) ||
      !Array.isArray(workspace.agents) ||
      workspace.agents.length > 100
    )
      return null;
    workspaceIds.add(workspace.sessionId);
    const ids = new Set<string>();
    for (const value of workspace.agents) {
      const agent = asRecord(value);
      if (
        !agent ||
        !id(agent.id) ||
        !id(agent.paneId) ||
        ids.has(agent.paneId) ||
        !text(agent.name) ||
        typeof agent.hasAgent !== 'boolean' ||
        !['working', 'blocked', 'idle', 'done', 'unknown'].includes(String(agent.status))
      )
        return null;
      if (
        ![agent.instanceId, agent.agentLabel, agent.cwd].every(optionalText) ||
        (agent.shellPid !== undefined &&
          (!Number.isSafeInteger(agent.shellPid) || Number(agent.shellPid) <= 0)) ||
        (agent.pendingUserInput !== undefined && typeof agent.pendingUserInput !== 'boolean')
      )
        return null;
      ids.add(agent.paneId);
    }
  }
  const identities = new Set<string>();
  if (row.childSessions !== undefined) {
    if (!Array.isArray(row.childSessions) || row.childSessions.length > 800) return null;
    for (const value of row.childSessions) {
      const child = asRecord(value);
      if (
        !child ||
        !id(child.asid) ||
        !id(child.agentId) ||
        !id(child.parentId) ||
        child.asid === child.parentId
      )
        return null;
    }
  }
  for (const value of row.sessions) {
    const session = asRecord(value);
    if (
      !session ||
      !id(session.asid) ||
      !id(session.agentId) ||
      !text(session.title) ||
      !text(session.directory) ||
      !optionalText(session.projectRoot) ||
      !optionalText(session.branch) ||
      (session.childCount !== undefined &&
        (!Number.isSafeInteger(session.childCount) || Number(session.childCount) < 0)) ||
      !Number.isSafeInteger(session.updatedMs) ||
      Number(session.updatedMs) < 0 ||
      !['idle', 'busy', 'retry', 'failed', 'interrupted', 'unknown'].includes(
        String(session.status)
      )
    )
      return null;
    if (session.terminal !== undefined) {
      const terminal = asRecord(session.terminal);
      if (
        !terminal ||
        !id(terminal.sessionId) ||
        !id(terminal.paneId) ||
        !optionalText(terminal.instanceId)
      )
        return null;
    }
    const key = JSON.stringify([session.agentId, session.asid]);
    if (identities.has(key)) return null;
    identities.add(key);
  }
  return row as HomeOverview;
}
