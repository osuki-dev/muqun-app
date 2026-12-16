import { HOME_AGENT_SESSION_ID } from './home-composer';
import { useGoneAgentSessions } from '@/stores/gone-agent-sessions';
import { useHomeAgentSessions } from '@/stores/home-agent-sessions';
import { useHomeRecentsStore } from '@/stores/home-recents';
import { useHomeSummary } from '@/stores/home-summary';
import { useServerAgents } from '@/stores/server-agents';
import { useServerSession } from '@/stores/server-session';
import { hasRealSessionTitle } from './agent-protocol';
import type { AgentSessionListing } from './gone-agent-sessions';
import { HOME_CONTINUE_GATEWAY_SESSION_LIMIT } from './home-continue';
import { HOME_OVERVIEW_MAX_SESSIONS } from './home-overview';
import { homeTargetAgentId } from './home-recents';

/**
 * A listing settles the sessions a read answered 404 for: one it carries is
 * back, and one it omits with authority is gone -- its recent with it
 * (`lib/gone-agent-sessions`).
 */
export function settleGoneSessions(listing: AgentSessionListing) {
  const gone = useGoneAgentSessions.getState().resolve(listing);
  const recents = useHomeRecentsStore.getState();
  for (const session of gone) {
    const entry = recents.entries.find(
      ({ target }) =>
        target.kind === 'agent-session' &&
        target.serverId === session.serverId &&
        target.asid === session.asid &&
        (!session.agentId || homeTargetAgentId(target) === session.agentId)
    );
    if (entry) void recents.remove(entry.target);
  }
}

/** A dead collector or missing source immediately restores direct discovery. */
export function freshHomeOverview(serverId: string, nowMs = Date.now()) {
  const { live, overviews } = useHomeSummary.getState();
  const summary = overviews[serverId];
  return live[serverId] && summary?.overview && nowMs - (summary.overviewAtMs ?? 0) < 75_000
    ? summary.overview
    : undefined;
}

export function publishHomeOverview(serverId: string) {
  const overview = freshHomeOverview(serverId);
  if (!overview) return false;
  const preferred = useServerSession.getState().byServer[serverId];
  const workspace =
    overview.workspaces.find((row) => row.sessionId === preferred) ??
    (preferred && overview.unavailableWorkspaces?.includes(preferred)
      ? undefined
      : overview.workspaces[0]);
  // Re-reading the cache is not a new observation; do not wake selectors or
  // rewrite recent-session timestamps on every Home refresh tick.
  const observedAtMs = useHomeSummary.getState().overviews[serverId]?.overviewAtMs;
  if (!observedAtMs) return false;
  if (workspace || !overview.unavailableWorkspaces?.length)
    void useServerAgents.getState().record({
      serverId,
      sessionId: workspace?.sessionId ?? preferred ?? HOME_AGENT_SESSION_ID,
      checkedAtMs: observedAtMs,
      agents: workspace?.agents ?? [],
    });
  useHomeAgentSessions.getState().record({
    serverId,
    sessionId: workspace?.sessionId ?? preferred ?? HOME_AGENT_SESSION_ID,
    observedAtMs,
    // As `gatewayAgentSessions`: an older session running in a terminal pane stays.
    sessions: [
      ...overview.sessions,
      ...(useHomeAgentSessions.getState().byServer[serverId]?.sessions ?? [])
        .filter((row) => overview.unavailableProviders?.includes(row.agentId))
        .map((row) => (row.status === 'unknown' ? row : { ...row, status: 'unknown' as const })),
    ].filter((row, index) => index < HOME_CONTINUE_GATEWAY_SESSION_LIMIT || row.terminal),
  });
  // An unavailable provider has no rows here, so nothing of its is settled.
  settleGoneSessions({
    serverId,
    observedAtMs,
    seen: overview.sessions,
    complete: overview.sessions.length < HOME_OVERVIEW_MAX_SESSIONS,
    searched: [],
  });
  const recent = useHomeRecentsStore.getState();
  for (const entry of recent.entries) {
    const { target } = entry;
    if (target.kind !== 'agent-session' || target.serverId !== serverId) continue;
    if (
      overview.childSessions?.some(
        (child) => child.asid === target.asid && child.agentId === homeTargetAgentId(target)
      )
    ) {
      void recent.remove(target);
      continue;
    }
    if (target.agentId && overview.unavailableProviders?.includes(target.agentId)) {
      void recent.observeSession(target, { status: 'unknown', observedAtMs });
      continue;
    }
    const matches = overview.sessions.filter(
      (row) => row.asid === target.asid && (!target.agentId || row.agentId === target.agentId)
    );
    if (matches.length !== 1) continue;
    const session = matches[0]!;
    if (hasRealSessionTitle({ title: session.title }) && entry.title !== session.title)
      void recent.updateTitle(target, session.title);
    void recent.observeSession(target, { status: session.status, observedAtMs });
    if (target.agentId !== session.agentId) void recent.repairAgent(target, session.agentId);
  }
  return true;
}
