const OPERATIONS = [
  'exec.run',
  'files.present',
  'files.transfer',
  'fleet.describe',
  'fleet.list',
  'git.sync',
  'hub.call_tool',
  'hub.search_tools',
  'skills.read',
  'tasks.cancel',
  'tasks.complete',
  'tasks.delegate',
  'tasks.read',
  'tasks.send',
  'tasks.wait',
] as const;
export type MuqunOperation = (typeof OPERATIONS)[number];

const PREFIXES = ['mcp__muqun__', 'mcp_muqun_', 'muqun__', 'muqun_', 'muqun.', 'muqun:'] as const;

/** Identify this MCP server exactly; tool visibility is never suppressed here. */
export function muqunOperation(name: string): MuqunOperation | undefined {
  const prefix = PREFIXES.find((value) => name.startsWith(value));
  if (!prefix) return undefined;
  const tool = name.slice(prefix.length);
  return OPERATIONS.find((operation) => tool === operation || tool === operation.replace('.', '_'));
}
