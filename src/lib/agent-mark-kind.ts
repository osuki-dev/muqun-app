/** Agent kinds this build ships brand art for. Anything else gets the generic glyph. */
export type AgentMarkKind =
  | 'opencode'
  | 'deepseek'
  | 't3'
  | 'copilot'
  | 'codex'
  | 'pi'
  | 'fx'
  | 'qoder'
  | 'grok'
  | 'claude'
  | 'antigravity';

const MARK_KINDS: ReadonlySet<string> = new Set<AgentMarkKind>([
  'opencode',
  'deepseek',
  't3',
  'copilot',
  'codex',
  'pi',
  'fx',
  'qoder',
  'grok',
  'claude',
  'antigravity',
]);

export function agentMarkKind(kind: string): AgentMarkKind | null {
  if (kind === 'qodercli' || kind === 'qoder-cli') return 'qoder';
  if (kind === 'claude-code') return 'claude';
  if (kind === 'agy') return 'antigravity';
  if (kind === 'grok-build' || kind === 'cursor') return 'grok';
  return MARK_KINDS.has(kind) ? (kind as AgentMarkKind) : null;
}
