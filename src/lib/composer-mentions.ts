/**
 * The `@` mentions a composer draft holds, as plain text: a computer is the
 * word `@name`, a file the path the sheet inserted. Everything here reads the
 * draft; nothing stores the mentions apart from it, so what is drawn, what is
 * deleted and what is sent all agree with what the reader sees.
 */

export type MentionKind = 'agent' | 'session' | 'computer' | 'file';

/** Text the draft may hold as one mention: `@name` for a computer, the inserted path for a file. */
export interface MentionToken {
  text: string;
  kind: MentionKind;
}

export interface MentionRange {
  start: number;
  end: number;
  kind: MentionKind;
}

const SPACE = /\s/;

function standsAlone(text: string, start: number, end: number): boolean {
  const before = start === 0 ? '' : (text[start - 1] ?? '');
  const after = end >= text.length ? '' : (text[end] ?? '');
  return (!before || SPACE.test(before)) && (!after || SPACE.test(after));
}

/**
 * Every occurrence of a token standing as its own word (start/whitespace
 * before, end/whitespace after); the longest token wins an overlap; sorted.
 */
export function mentionRanges(text: string, tokens: readonly MentionToken[]): MentionRange[] {
  if (!text) return [];
  const byLength = [
    ...new Map(tokens.filter((token) => token.text).map((token) => [token.text, token])).values(),
  ].sort((a, b) => b.text.length - a.text.length);
  const taken: MentionRange[] = [];
  for (const token of byLength) {
    let from = 0;
    for (;;) {
      const start = text.indexOf(token.text, from);
      if (start < 0) break;
      const end = start + token.text.length;
      from = start + 1;
      if (!standsAlone(text, start, end)) continue;
      if (taken.some((range) => start < range.end && end > range.start)) continue;
      taken.push({ start, end, kind: token.kind });
    }
  }
  return taken.sort((a, b) => a.start - b.start);
}

/**
 * When `next` is `prev` with one character removed by a backspace with the
 * caret (collapsed, at `caret` in `prev`) exactly at a mention's end, the
 * draft without the whole token and the caret where it began; otherwise
 * null. The caret decides, not the diff: in a run of repeated letters
 * (`@moo`) the diff cannot tell which one went.
 */
export function deleteMentionAtomically(
  prev: string,
  next: string,
  ranges: readonly MentionRange[],
  caret: number
): { text: string; caret: number } | null {
  if (!ranges.length || next.length !== prev.length - 1) return null;
  const range = ranges.find((candidate) => candidate.end === caret);
  if (!range) return null;
  // The edit has to be exactly that character going.
  if (prev.slice(0, caret - 1) + prev.slice(caret) !== next) return null;
  return { text: prev.slice(0, range.start) + prev.slice(range.end), caret: range.start };
}

export interface MentionComputer {
  serverId: string;
  name: string;
  reachable: boolean;
  /** The computer this composer already sends to. */
  current: boolean;
  /** The other computer revoked the link; the reconciler is linking it again. */
  revoked?: boolean;
}

/**
 * Current first, then reachable, then unreachable; each group in the given
 * order; filtered by a case-insensitive name prefix.
 */
export function orderMentionComputers(
  computers: readonly MentionComputer[],
  query: string
): MentionComputer[] {
  const wanted = query.trim().toLowerCase();
  const rank = (computer: MentionComputer) => (computer.current ? 0 : computer.reachable ? 1 : 2);
  return computers
    .filter((computer) => computer.name.toLowerCase().startsWith(wanted))
    .map((computer, order) => ({ computer, order }))
    .sort((a, b) => rank(a.computer) - rank(b.computer) || a.order - b.order)
    .map(({ computer }) => computer);
}

/** As many computers as one task may name; the gateway refuses more. */
export const MAX_TASK_MENTIONS = 8;

/**
 * The `mentions` a task may carry: the computers the draft names, as the
 * target computer itself calls them -- each linked peer by the name its own
 * `GET /api/peers` lists, the target as `self` -- capped at
 * `MAX_TASK_MENTIONS`. Refuse incomplete or ambiguous resolution instead of
 * silently dropping part of the user's requested scope.
 */
export function taskMentions(
  text: string,
  offered: readonly MentionComputer[],
  peers: readonly { serverId: string; name: string }[]
): string[] | null {
  const named = mentionedComputers(
    text,
    offered.map((computer) => computer.name)
  );
  const mentions: string[] = [];
  if (named.length > MAX_TASK_MENTIONS) return null;
  for (const name of named) {
    const candidates = offered.filter((candidate) => candidate.name === name);
    if (candidates.length !== 1) return null;
    const computer = candidates[0]!;
    const linked = peers.filter((peer) => peer.serverId === computer.serverId);
    if (!computer.current && linked.length !== 1) return null;
    const mention = computer.current ? 'self' : linked[0]!.name;
    // The legacy wire contract resolves by name. Never let that final hop
    // select a different identity from the one the composer offered.
    if (
      !computer.current &&
      (mention.toLowerCase() === 'self' ||
        peers.filter((peer) => peer.name.toLowerCase() === mention.toLowerCase()).length !== 1)
    )
      return null;
    if (mention && !mentions.includes(mention)) mentions.push(mention);
  }
  return mentions;
}

/** The computer names the draft mentions (`@name` as its own word), in draft order, each once. */
export function mentionedComputers(text: string, names: readonly string[]): string[] {
  const ranges = mentionRanges(
    text,
    names.map((name) => ({ text: `@${name}`, kind: 'computer' as const }))
  );
  return [...new Set(ranges.map((range) => text.slice(range.start + 1, range.end)))];
}

export interface MentionAgent {
  id: string;
  name: string;
  current?: boolean;
  remainingPercent?: number | null;
  creditsLabel?: string | null;
}

export interface MentionQuotaWindowLike {
  unit: string;
  remaining: number | null;
  used: number | null;
}

export interface MentionQuotaBucketLike {
  windows: readonly MentionQuotaWindowLike[];
  individual_limit?: {
    remaining_percent: number | null;
  } | null;
  credits?: {
    unlimited: boolean | null;
    balance?: string | null;
    currency?: string;
  } | null;
}

export interface MentionAccountLimitsLike {
  status: 'available' | 'unavailable';
  ordinary_usage_allowed: boolean | null;
  limits: readonly MentionQuotaBucketLike[];
}

export function summarizeMentionAgentQuota(limits: MentionAccountLimitsLike | null | undefined): {
  usable: boolean;
  remainingPercent: number | null;
  creditsLabel: string | null;
} {
  if (!limits) {
    return { usable: true, remainingPercent: null, creditsLabel: null };
  }
  if (limits.status !== 'available') {
    return { usable: false, remainingPercent: null, creditsLabel: null };
  }
  if (limits.ordinary_usage_allowed === false) {
    return { usable: false, remainingPercent: 0, creditsLabel: null };
  }
  let minPct: number | null = null;
  const observe = (pct: number) => {
    if (!Number.isFinite(pct)) return;
    const clamped = Math.max(0, Math.min(100, pct));
    minPct = minPct === null ? clamped : Math.min(minPct, clamped);
  };
  let creditsLabel: string | null = null;
  for (const bucket of limits.limits) {
    if (bucket.individual_limit?.remaining_percent != null) {
      observe(bucket.individual_limit.remaining_percent);
    }
    for (const win of bucket.windows) {
      if (win.unit.toLowerCase() === 'percent') {
        if (win.remaining != null) {
          observe(win.remaining);
        } else if (win.used != null) {
          observe(100 - win.used);
        }
      }
    }
    if (!creditsLabel && bucket.credits) {
      if (bucket.credits.unlimited === true) {
        creditsLabel = '∞';
      } else if (bucket.credits.balance) {
        const cur = (bucket.credits.currency ?? '').toUpperCase();
        creditsLabel =
          cur === 'CNY'
            ? `¥${bucket.credits.balance}`
            : cur === 'USD'
              ? `$${bucket.credits.balance}`
              : cur
                ? `${bucket.credits.balance} ${cur}`
                : bucket.credits.balance;
      }
    }
  }
  if (minPct !== null && minPct <= 0) {
    return { usable: false, remainingPercent: 0, creditsLabel };
  }
  return {
    usable: true,
    remainingPercent: minPct !== null ? Math.round(minPct) : null,
    creditsLabel,
  };
}

export interface MentionSession {
  asid: string;
  /** Whitespace-free token inserted after `@` (e.g. `Fix-auth-flow`). */
  token: string;
  title: string;
  agentId: string;
  directory?: string;
  sameDirectory?: boolean;
  updatedMs?: number;
}

export function buildSessionMentionToken(
  title: string | undefined,
  asid: string,
  taken: ReadonlySet<string>
): string {
  const normalized = (title ?? '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[@/\\]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  const shortId = asid.replace(/[^A-Za-z0-9]/g, '').slice(0, 6) || 'ses';
  const base = normalized && normalized !== asid ? normalized : `session-${shortId}`;
  if (!taken.has(base.toLowerCase())) return base;
  return `${base}-${shortId}`;
}

export function orderMentionAgents(agents: readonly MentionAgent[], query: string): MentionAgent[] {
  const wanted = query.trim().toLowerCase();
  return agents.filter((agent) => {
    if (agent.current && !wanted) return false;
    return (
      !wanted ||
      agent.id.toLowerCase().includes(wanted) ||
      agent.name.toLowerCase().includes(wanted)
    );
  });
}

export function orderMentionSessions(
  sessions: readonly MentionSession[],
  query: string
): MentionSession[] {
  const wanted = query.trim().toLowerCase();
  return [...sessions]
    .filter((session) => {
      if (!wanted) return true;
      return (
        session.title.toLowerCase().includes(wanted) ||
        session.token.toLowerCase().includes(wanted) ||
        session.agentId.toLowerCase().includes(wanted) ||
        (session.directory?.toLowerCase().includes(wanted) ?? false) ||
        session.asid.toLowerCase().startsWith(wanted)
      );
    })
    .sort(
      (a, b) =>
        Number(Boolean(b.sameDirectory)) - Number(Boolean(a.sameDirectory)) ||
        (b.updatedMs ?? 0) - (a.updatedMs ?? 0)
    );
}

export type ResolvedComposerHandoff =
  | { kind: 'agent'; agentId: string; text: string }
  | { kind: 'session'; asid: string; text: string };

const DEFAULT_HANDOFF_TEXT = 'Continue working from the previous session context.';

function stripRangeClean(text: string, start: number, end: number): string {
  const before = text.slice(0, start).trimEnd();
  const after = text.slice(end).trimStart();
  if (!before && !after) return '';
  if (!before) return after;
  if (!after) return before;
  return `${before} ${after}`;
}

/**
 * Inspect a submitted draft for an `@session` or `@agent` handoff mention.
 */
export function resolveComposerHandoff(
  text: string,
  agents: readonly MentionAgent[],
  sessions: readonly MentionSession[]
): ResolvedComposerHandoff | null {
  if (!text.includes('@')) return null;
  const sessionByToken = new Map<string, MentionSession>();
  const tokens: MentionToken[] = [];
  for (const session of sessions) {
    const word = `@${session.token}`;
    sessionByToken.set(word, session);
    tokens.push({ text: word, kind: 'session' });
  }
  const agentByToken = new Map<string, MentionAgent>();
  for (const agent of agents) {
    if (agent.current) continue;
    const word = `@${agent.id}`;
    agentByToken.set(word, agent);
    tokens.push({ text: word, kind: 'agent' });
  }
  const ranges = mentionRanges(text, tokens);
  for (const range of ranges) {
    const matched = text.slice(range.start, range.end);
    if (range.kind === 'session') {
      const target = sessionByToken.get(matched);
      if (target) {
        const cleaned = stripRangeClean(text, range.start, range.end);
        return {
          kind: 'session',
          asid: target.asid,
          text: cleaned || DEFAULT_HANDOFF_TEXT,
        };
      }
    } else if (range.kind === 'agent') {
      const target = agentByToken.get(matched);
      if (target) {
        const cleaned = stripRangeClean(text, range.start, range.end);
        return {
          kind: 'agent',
          agentId: target.id,
          text: cleaned || DEFAULT_HANDOFF_TEXT,
        };
      }
    }
  }
  return null;
}

const SESSION_HANDOFF_LINK_PREFIX = 'muqun-session://';

export function parseSessionHandoffLink(
  description: string | undefined,
  text: string | undefined
): { summary: string; targetAsid: string } | null {
  if (!text) return null;
  if (description !== 'Session handoff' && !text.includes(SESSION_HANDOFF_LINK_PREFIX)) {
    return null;
  }
  const idx = text.indexOf(SESSION_HANDOFF_LINK_PREFIX);
  if (idx < 0) return null;
  const after = text.slice(idx + SESSION_HANDOFF_LINK_PREFIX.length);
  const match = after.match(/^[^\s)]+/);
  const targetAsid = match?.[0]?.trim() ?? '';
  if (!targetAsid) return null;
  const summary = text
    .slice(0, idx)
    .replace(/\[Open session\]\($/, '')
    .replace(/\s*·\s*$/, '')
    .trim();
  return { summary, targetAsid };
}

export interface HandoffFileChange {
  path: string;
  additions?: number;
  deletions?: number;
}

export interface HandoffTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface ParsedHandoffContext {
  sourceTitle: string;
  sourceAsid?: string;
  sourceAgentId?: string;
  workingDirectory?: string;
  gitBranch?: string;
  changedFiles: HandoffFileChange[];
  referencedFiles: string[];
  turns: HandoffTurn[];
}

export interface SplitHandoffMessage {
  userText: string;
  context: ParsedHandoffContext;
}

const HANDOFF_OPEN_TAG = '<handoff_context>';
const HANDOFF_CLOSE_TAG = '</handoff_context>';

function parseSourceSessionHeader(raw: string): {
  title: string;
  asid?: string;
  agentId?: string;
} {
  let rest = raw.trim();
  let agentId: string | undefined;
  const agentAt = rest.lastIndexOf('(agent:');
  if (agentAt >= 0) {
    const after = rest.slice(agentAt + '(agent:'.length);
    const close = after.indexOf(')');
    if (close >= 0) {
      const parsedAgent = after.slice(0, close).trim();
      if (parsedAgent && parsedAgent !== 'unknown') agentId = parsedAgent;
      rest = rest.slice(0, agentAt).trim();
    }
  }
  const openBracket = rest.lastIndexOf('[');
  if (openBracket >= 0) {
    const closeRel = rest.slice(openBracket + 1).indexOf(']');
    if (closeRel >= 0) {
      const asid = rest.slice(openBracket + 1, openBracket + 1 + closeRel).trim();
      const title = rest.slice(0, openBracket).trim();
      if (asid) {
        return {
          title: title || asid,
          asid,
          ...(agentId ? { agentId } : {}),
        };
      }
    }
  }
  const fallback = rest.trim();
  return {
    title: fallback,
    ...(fallback && !fallback.includes(' ') ? { asid: fallback } : {}),
    ...(agentId ? { agentId } : {}),
  };
}

function parseChangedFileBullet(raw: string): HandoffFileChange | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.endsWith('(modified)')) {
    const path = trimmed.slice(0, -'(modified)'.length).trim();
    return path ? { path } : null;
  }
  const statMatch = /^(.*?)\s+\(\+(\d+)\s+-(\d+)\)$/.exec(trimmed);
  if (statMatch) {
    const path = statMatch[1]?.trim() ?? '';
    if (path) {
      return {
        path,
        additions: Number(statMatch[2]),
        deletions: Number(statMatch[3]),
      };
    }
  }
  return { path: trimmed };
}

/**
 * Split a delivered user prompt into the user's typed text and structured
 * `<handoff_context>` metadata (source session, workspace/branch, file changes
 * with `+add / -del` stats, referenced files, and recent conversation turns).
 * Handles both multi-line bullet lists and legacy inline `Referenced files: a, b`.
 */
export function splitHandoffContext(text: string): SplitHandoffMessage | null {
  const start = text.indexOf(HANDOFF_OPEN_TAG);
  if (start < 0) return null;
  const closeRel = text.slice(start).indexOf(HANDOFF_CLOSE_TAG);
  if (closeRel < 0) return null;
  const inner = text.slice(start + HANDOFF_OPEN_TAG.length, start + closeRel);
  const before = text.slice(0, start).trim();
  const after = text.slice(start + closeRel + HANDOFF_CLOSE_TAG.length).trim();
  const userText = before && after ? `${before}\n\n${after}` : before || after;

  const context: ParsedHandoffContext = {
    sourceTitle: '',
    changedFiles: [],
    referencedFiles: [],
    turns: [],
  };
  let section: 'header' | 'changed' | 'referenced' | 'conversation' = 'header';

  for (const rawLine of inner.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('Source session:')) {
      const parsed = parseSourceSessionHeader(trimmed.slice('Source session:'.length));
      context.sourceTitle = parsed.title;
      if (parsed.asid) context.sourceAsid = parsed.asid;
      if (parsed.agentId) context.sourceAgentId = parsed.agentId;
      section = 'header';
      continue;
    }
    if (trimmed.startsWith('Working directory:')) {
      const wd = trimmed.slice('Working directory:'.length).trim();
      if (wd) context.workingDirectory = wd;
      section = 'header';
      continue;
    }
    if (trimmed.startsWith('Git branch:')) {
      const branch = trimmed.slice('Git branch:'.length).trim();
      if (branch) context.gitBranch = branch;
      section = 'header';
      continue;
    }
    if (trimmed.startsWith('Changed files:')) {
      section = 'changed';
      const inline = trimmed.slice('Changed files:'.length).trim();
      if (inline) {
        for (const item of inline.split(',')) {
          const parsed = parseChangedFileBullet(item);
          if (parsed) context.changedFiles.push(parsed);
        }
      }
      continue;
    }
    if (trimmed.startsWith('Referenced files:')) {
      section = 'referenced';
      const inline = trimmed.slice('Referenced files:'.length).trim();
      if (inline) {
        for (const item of inline.split(',')) {
          const p = item.trim();
          if (p && !context.referencedFiles.includes(p)) context.referencedFiles.push(p);
        }
      }
      continue;
    }
    if (trimmed === 'Recent conversation:') {
      section = 'conversation';
      continue;
    }

    if (section === 'changed' && trimmed.startsWith('- ')) {
      const parsed = parseChangedFileBullet(trimmed.slice(2));
      if (parsed) context.changedFiles.push(parsed);
    } else if (section === 'referenced' && trimmed.startsWith('- ')) {
      const p = trimmed.slice(2).trim();
      if (p && !context.referencedFiles.includes(p)) context.referencedFiles.push(p);
    } else if (section === 'conversation') {
      if (trimmed.startsWith('- User:')) {
        context.turns.push({ role: 'user', text: trimmed.slice('- User:'.length).trim() });
      } else if (trimmed.startsWith('- Assistant:')) {
        context.turns.push({
          role: 'assistant',
          text: trimmed.slice('- Assistant:'.length).trim(),
        });
      } else if (rawLine.startsWith('  ') && context.turns.length > 0) {
        const last = context.turns[context.turns.length - 1]!;
        last.text = last.text ? `${last.text}\n${trimmed}` : trimmed;
      }
    }
  }

  return { userText, context };
}

export function shortenHandoffPath(
  path: string,
  workingDirectory?: string
): { basename: string; dir?: string } {
  let rel = path.trim();
  const wd = workingDirectory?.trim().replace(/[/\\]+$/, '');
  if (wd && rel.startsWith(wd)) {
    rel = rel.slice(wd.length).replace(/^[/\\]+/, '');
  }
  if (rel.startsWith('.git/fizzyx/worktrees/')) {
    rel = rel.slice('.git/fizzyx/worktrees/'.length);
  }
  const parts = rel.split(/[/\\]/).filter(Boolean);
  const basename = parts[parts.length - 1] ?? rel;
  const dir = parts.length > 1 ? parts.slice(0, -1).join('/') : undefined;
  return { basename, ...(dir ? { dir } : {}) };
}
