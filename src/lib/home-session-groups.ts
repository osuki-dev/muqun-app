import {
  homeContinueServerId,
  homeContinueTarget,
  type GatewayAgentSessionsSnapshot,
  type HomeContinueEntry,
} from './home-continue';

export type HomeSessionGroup = {
  key: string;
  serverId?: string;
  directory: string;
  branch?: string;
  entries: HomeContinueEntry[];
};

/** Scope folders to their computer, preserving the existing attention/visit order. */
export function groupHomeSessions(
  entries: readonly HomeContinueEntry[],
  snapshots: Readonly<Record<string, GatewayAgentSessionsSnapshot>>
): HomeSessionGroup[] {
  const groups = new Map<string, HomeSessionGroup>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    const serverId = homeContinueServerId(entry);
    const target = homeContinueTarget(entry.destination);
    const session =
      target?.kind === 'agent-session'
        ? snapshots[target.serverId]?.sessions.find(
            (row) => row.asid === target.asid && (!target.agentId || row.agentId === target.agentId)
          )
        : undefined;
    const directory =
      session?.projectRoot ??
      (entry.destination.type === 'pane'
        ? entry.destination.cwd
        : target?.kind === 'agent-session'
          ? target.directory
          : undefined) ??
      '';
    const normalized = directory.replace(/\/+$/, '') || directory;
    const key = JSON.stringify([serverId ?? '', normalized]);
    const group = groups.get(key);
    if (group) group.entries.push(entry);
    else
      groups.set(key, {
        key,
        serverId,
        directory: normalized,
        branch: session?.branch,
        entries: [entry],
      });
  }
  return [...groups.values()];
}
