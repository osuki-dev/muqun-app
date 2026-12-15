import {
  asBool,
  asFiniteNumber,
  asRecord,
  asString,
  sortTimeline,
  type AgentCatalog,
  type AgentSessionInfo,
  type AgentSessionSnapshot,
  type AgentVcsFilePatch,
  type AgentVcsFileSummary,
  type AgentVcsFiles,
  type ModelRef,
  type PermissionDecision,
  type TimelineItem,
  type VcsFilesMode,
} from './agent-protocol';

/**
 * Typed `vcs_git_ops_v1` client and ephemeral-session AI commit message
 * generator for the agent Changes sheet.
 *
 * Pure apart from the transport/driver functions handed in (the same seam as
 * `changes-api.ts`), so every wire payload, capability gate, diff bounding
 * rule, model-effort downshift, sanitizer edge case, and `finally` cleanup
 * guarantee is directly unit-tested without React Native or a live Gateway.
 */

export const VCS_GIT_OPS_CAPABILITY = 'vcs_git_ops_v1';
export const VCS_AI_COMMIT_CAPABILITY = 'vcs_ai_commit_v1';

export const VCS_COMMIT_MAX_DIFF_CHARS = 8_000;
export const VCS_COMMIT_MAX_PATCH_FILES = 6;
export const VCS_COMMIT_PATCH_TIMEOUT_MS = 4_000;
export const VCS_COMMIT_CATALOG_TIMEOUT_MS = 1_500;
export const VCS_COMMIT_POLL_INTERVAL_MS = 250;
export const VCS_COMMIT_TIMEOUT_MS = 60_000;

export type VcsSyncAction = 'fetch' | 'pull' | 'push';

export type VcsCommitPhase = 'generating' | 'committing' | 'pushing';

export function gatewaySupportsVcsGitOps(
  capabilities: readonly string[] | undefined | null
): boolean {
  return Array.isArray(capabilities) && capabilities.includes(VCS_GIT_OPS_CAPABILITY);
}

export function gatewaySupportsVcsAiCommit(
  capabilities: readonly string[] | undefined | null
): boolean {
  return Array.isArray(capabilities) && capabilities.includes(VCS_AI_COMMIT_CAPABILITY);
}

export class VcsGitOpsUnsupportedError extends Error {
  readonly code = 'vcs_git_ops_unsupported';

  constructor(operation = 'remote Git workbench operations') {
    super(`Upgrade Gateway for ${operation} (${VCS_GIT_OPS_CAPABILITY}).`);
    this.name = 'VcsGitOpsUnsupportedError';
  }
}

// ---------------------------------------------------------------------------
// Wire shapes & defensive parsers
// ---------------------------------------------------------------------------

export interface VcsWorktreeSummary {
  path: string;
  branch: string | null;
  isMain: boolean;
}

export interface VcsGitRepoOverview {
  isRepo: boolean;
  toplevel: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  detached: boolean;
  head: string | null;
  changedFiles: number;
  localBranches: string[];
  remoteUrl: string | null;
  remoteHost: string | null;
  worktrees: VcsWorktreeSummary[];
}

export const EMPTY_VCS_OVERVIEW: VcsGitRepoOverview = {
  isRepo: false,
  toplevel: null,
  branch: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  detached: false,
  head: null,
  changedFiles: 0,
  localBranches: [],
  remoteUrl: null,
  remoteHost: null,
  worktrees: [],
};

export interface VcsCommitEntry {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  timestampMs: number;
}

export interface VcsCommitsPage {
  items: VcsCommitEntry[];
  offset: number;
  nextOffset: number | null;
  hasMore: boolean;
}

export const EMPTY_VCS_COMMITS_PAGE: VcsCommitsPage = {
  items: [],
  offset: 0,
  nextOffset: null,
  hasMore: false,
};

function unwrapData(value: unknown): Record<string, unknown> | null {
  const rec = asRecord(value);
  if (!rec) return null;
  return asRecord(rec.data) ?? rec;
}

export function parseVcsGitOverview(value: unknown): VcsGitRepoOverview {
  const data = unwrapData(value);
  if (!data) return { ...EMPTY_VCS_OVERVIEW, localBranches: [], worktrees: [] };

  const isRepo = asBool(data.is_repo) ?? false;
  const repo = asRecord(data.repo);

  const localBranches: string[] = [];
  if (Array.isArray(data.local_branches)) {
    for (const entry of data.local_branches) {
      const branch = asString(entry);
      if (branch) localBranches.push(branch);
    }
  }

  const worktrees: VcsWorktreeSummary[] = [];
  if (Array.isArray(data.worktrees)) {
    for (const entry of data.worktrees) {
      const wt = asRecord(entry);
      if (!wt) continue;
      const path = asString(wt.path) ?? asString(wt.directory);
      if (!path) continue;
      worktrees.push({
        path,
        branch: asString(wt.branch) ?? null,
        isMain: asBool(wt.is_main) ?? asBool(wt.isMain) ?? false,
      });
    }
  }

  return {
    isRepo,
    toplevel: (repo ? asString(repo.toplevel) : undefined) ?? null,
    branch: (repo ? asString(repo.branch) : undefined) ?? null,
    upstream: (repo ? asString(repo.upstream) : undefined) ?? null,
    ahead: (repo ? asFiniteNumber(repo.ahead) : undefined) ?? 0,
    behind: (repo ? asFiniteNumber(repo.behind) : undefined) ?? 0,
    detached: (repo ? asBool(repo.detached) : undefined) ?? false,
    head: (repo ? asString(repo.head) : undefined) ?? null,
    changedFiles: Math.max(
      0,
      Math.trunc((repo ? asFiniteNumber(repo.changed_files) : undefined) ?? 0)
    ),
    localBranches,
    remoteUrl: asString(data.remote_url) ?? null,
    remoteHost: asString(data.remote_host) ?? null,
    worktrees,
  };
}

export function parseVcsCommitsPage(value: unknown): VcsCommitsPage {
  const data = unwrapData(value);
  if (!data) return { ...EMPTY_VCS_COMMITS_PAGE, items: [] };

  const items: VcsCommitEntry[] = [];
  if (Array.isArray(data.items)) {
    for (const entry of data.items) {
      const rec = asRecord(entry);
      if (!rec) continue;
      const hash = asString(rec.hash) ?? '';
      const shortHash = asString(rec.short_hash) ?? asString(rec.shortHash) ?? hash.slice(0, 7);
      const subject = asString(rec.subject) ?? '';
      if (!hash && !subject) continue;
      items.push({
        hash,
        shortHash,
        subject,
        author: asString(rec.author) ?? '',
        timestampMs: asFiniteNumber(rec.timestamp_ms) ?? asFiniteNumber(rec.timestampMs) ?? 0,
      });
    }
  }

  const offset = Math.max(0, Math.trunc(asFiniteNumber(data.offset) ?? 0));
  const rawNext = asFiniteNumber(data.next_offset) ?? asFiniteNumber(data.nextOffset);
  const nextOffset = rawNext === undefined ? null : Math.max(0, Math.trunc(rawNext));
  const hasMore = asBool(data.has_more) ?? asBool(data.hasMore) ?? false;

  return { items, offset, nextOffset, hasMore };
}

export function parseVcsSummaryMessage(
  value: unknown,
  fallback: string,
  keys: readonly string[] = ['summary']
): string {
  const data = unwrapData(value);
  if (!data) return fallback;
  for (const key of keys) {
    const text = asString(data[key]);
    if (text) return text;
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Route paths & typed client
// ---------------------------------------------------------------------------

function vcsRoute(asid: string, tail: string): string {
  return `/api/agent-sessions/${encodeURIComponent(asid)}/vcs/${tail}`;
}

export function vcsOverviewPath(asid: string): string {
  return vcsRoute(asid, 'overview');
}

export function vcsStagePath(asid: string): string {
  return vcsRoute(asid, 'stage');
}

export function vcsUnstagePath(asid: string): string {
  return vcsRoute(asid, 'unstage');
}

export function vcsCheckoutPath(asid: string): string {
  return vcsRoute(asid, 'checkout');
}

export function vcsCommitPath(asid: string): string {
  return vcsRoute(asid, 'commit');
}

export function vcsAiCommitPath(asid: string): string {
  return vcsRoute(asid, 'ai-commit');
}

export function vcsSyncPath(asid: string): string {
  return vcsRoute(asid, 'sync');
}

export function vcsCommitsPath(asid: string, offset = 0, limit = 10): string {
  const safeOffset = Math.max(0, Math.trunc(offset));
  const safeLimit = Math.min(50, Math.max(1, Math.trunc(limit)));
  const params = new URLSearchParams({
    offset: String(safeOffset),
    limit: String(safeLimit),
  });
  return `${vcsRoute(asid, 'commits')}?${params.toString()}`;
}

export interface VcsGitOpsTransport {
  readJson<T>(
    path: string,
    parse: (value: unknown) => T,
    fallback: T,
    init?: { signal?: AbortSignal }
  ): Promise<T>;
  writeJson(path: string, what: string, body?: unknown): Promise<unknown>;
}

export interface AgentVcsOpsClient {
  overview(asid: string, options?: { signal?: AbortSignal }): Promise<VcsGitRepoOverview>;
  stage(asid: string, input: { paths?: readonly string[]; all?: boolean }): Promise<void>;
  unstage(asid: string, input: { paths?: readonly string[]; all?: boolean }): Promise<void>;
  checkout(asid: string, input: { branch?: string; prNumber?: number }): Promise<string>;
  commit(asid: string, input: { message: string; stageAll: boolean }): Promise<string>;
  aiCommit?(
    asid: string,
    input: { stageAll: boolean; push: boolean; locale?: string }
  ): Promise<ExecuteAgentVcsCommitResult>;
  sync(asid: string, action: VcsSyncAction): Promise<string>;
  commits(
    asid: string,
    input?: { offset?: number; limit?: number; signal?: AbortSignal }
  ): Promise<VcsCommitsPage>;
}

export function createAgentVcsOpsClient(
  transport: VcsGitOpsTransport,
  options?: { capabilities?: readonly string[] | null }
): AgentVcsOpsClient {
  const ensureSupported = (operation: string) => {
    if (options && 'capabilities' in options && !gatewaySupportsVcsGitOps(options.capabilities)) {
      throw new VcsGitOpsUnsupportedError(operation);
    }
  };

  return {
    async overview(asid, readOptions) {
      ensureSupported('remote Git workbench operations');
      if (!asid) return { ...EMPTY_VCS_OVERVIEW, localBranches: [], worktrees: [] };
      return transport.readJson(
        vcsOverviewPath(asid),
        parseVcsGitOverview,
        { ...EMPTY_VCS_OVERVIEW, localBranches: [], worktrees: [] },
        readOptions?.signal ? { signal: readOptions.signal } : undefined
      );
    },

    async stage(asid, input) {
      ensureSupported('git stage/unstage');
      await transport.writeJson(vcsStagePath(asid), 'Failed to stage changes', {
        paths: [...(input.paths ?? [])],
        all: input.all === true,
      });
    },

    async unstage(asid, input) {
      ensureSupported('git stage/unstage');
      await transport.writeJson(vcsUnstagePath(asid), 'Failed to unstage changes', {
        paths: [...(input.paths ?? [])],
        all: input.all === true,
      });
    },

    async checkout(asid, input) {
      ensureSupported('remote branch checkout');
      const data = await transport.writeJson(vcsCheckoutPath(asid), 'Failed to switch branch', {
        branch: input.branch ?? null,
        pr_number: input.prNumber ?? null,
      });
      return parseVcsSummaryMessage(data, 'Switched branch', ['summary', 'branch']);
    },

    async commit(asid, input) {
      ensureSupported('remote git commit');
      const data = await transport.writeJson(vcsCommitPath(asid), 'Failed to commit changes', {
        message: input.message,
        stage_all: input.stageAll,
      });
      return parseVcsSummaryMessage(data, 'Committed changes', ['summary']);
    },

    ...(gatewaySupportsVcsAiCommit(options?.capabilities)
      ? {
          async aiCommit(
            asid: string,
            input: { stageAll: boolean; push: boolean; locale?: string }
          ): Promise<ExecuteAgentVcsCommitResult> {
            ensureSupported('remote git commit');
            const raw = await transport.writeJson(
              vcsAiCommitPath(asid),
              'Failed to generate AI commit',
              {
                stage_all: input.stageAll,
                push: input.push,
                ...(input.locale ? { locale: input.locale } : {}),
              }
            );
            const data = unwrapData(raw) ?? {};
            const message = asString(data.message) ?? '';
            const summary =
              asString(data.summary) ??
              parseVcsSummaryMessage(raw, 'Committed changes', ['summary']);
            const pushError = asString(data.push_error) ?? undefined;
            const pushed = asBool(data.pushed) ?? (input.push && !pushError);
            const committed = asBool(data.committed) ?? true;
            return {
              committed,
              pushed,
              generated: true,
              message,
              summary,
              ...(pushError ? { pushError } : {}),
            };
          },
        }
      : {}),

    async sync(asid, action) {
      ensureSupported('remote git sync');
      if (action !== 'fetch' && action !== 'pull' && action !== 'push') {
        throw new Error(`Invalid sync action: ${String(action)}`);
      }
      const data = await transport.writeJson(vcsSyncPath(asid), `Failed to ${action}`, { action });
      return parseVcsSummaryMessage(data, 'Synced', ['summary']);
    },

    async commits(asid, input) {
      ensureSupported('commit history');
      if (!asid) return { ...EMPTY_VCS_COMMITS_PAGE, items: [] };
      const offset = input?.offset ?? 0;
      const limit = input?.limit ?? 10;
      return transport.readJson(
        vcsCommitsPath(asid, offset, limit),
        parseVcsCommitsPage,
        { ...EMPTY_VCS_COMMITS_PAGE, items: [], offset: Math.max(0, Math.trunc(offset)) },
        input?.signal ? { signal: input.signal } : undefined
      );
    },
  };
}

// ---------------------------------------------------------------------------
// Diff bounding, model effort downshift, prompt & sanitizer (Desktop parity)
// ---------------------------------------------------------------------------

/**
 * Whether committing should pass `stage_all: true`.
 *
 * Matches Desktop (`git_panel.rs`): when the user has staged a subset of
 * changes, commit only what is staged (`stage_all: false`). When nothing is
 * staged yet (or the listing has no staged entries), stage all working-tree
 * changes automatically.
 */
export function shouldStageAllForCommit(
  files: readonly { staged?: boolean; unstaged?: boolean }[]
): boolean {
  let stagedCount = 0;
  let unstagedCount = 0;
  for (const file of files) {
    if (file.staged) stagedCount += 1;
    if (file.unstaged) unstagedCount += 1;
  }
  if (stagedCount === 0) return true;
  const stagedSubset = stagedCount < files.length || unstagedCount > 0;
  return !stagedSubset;
}

const LOW_SIGNAL_FILENAMES = new Set([
  'cargo.lock',
  'bun.lock',
  'bun.lockb',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'podfile.lock',
  'composer.lock',
  'gemfile.lock',
  'poetry.lock',
  'uv.lock',
]);

const LOW_SIGNAL_SUFFIXES = ['.min.js', '.min.css', '.map', '.snap', '.pb.go', '.g.dart'];

export function isLowSignalDiffPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  const lower = normalized.toLowerCase();
  const slash = lower.lastIndexOf('/');
  const fileName = slash >= 0 ? lower.slice(slash + 1) : lower;

  if (LOW_SIGNAL_FILENAMES.has(fileName)) return true;
  if (LOW_SIGNAL_SUFFIXES.some((suffix) => lower.endsWith(suffix))) return true;
  return (
    lower.startsWith('generated/') ||
    lower.includes('/generated/') ||
    lower.startsWith('__generated__/') ||
    lower.includes('/__generated__/')
  );
}

/**
 * Truncate by Unicode scalar values (matching Rust's `char_indices().nth(max_chars)`),
 * appending `\n...[diff truncated]` only when the input exceeds `maxChars`.
 */
export function truncateDiffChars(
  text: string,
  maxChars: number = VCS_COMMIT_MAX_DIFF_CHARS
): string {
  if (maxChars <= 0) return text.length > 0 ? '\n...[diff truncated]' : '';
  let count = 0;
  for (let index = 0; index < text.length;) {
    if (count === maxChars) {
      return `${text.slice(0, index)}\n...[diff truncated]`;
    }
    const code = text.codePointAt(index)!;
    index += code > 0xffff ? 2 : 1;
    count += 1;
  }
  return text;
}

function countUnicodeChars(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length;) {
    const code = text.codePointAt(index)!;
    index += code > 0xffff ? 2 : 1;
    count += 1;
  }
  return count;
}

function stripCatalogPrefix(id: string): string {
  const idx = id.lastIndexOf('/');
  return idx >= 0 ? id.slice(idx + 1) : id;
}

/**
 * Prepare the model passed to `createAgentSession` for the ephemeral commit
 * session (matching Desktop's `prepare_commit_create_model`).
 *
 * For Cursor bracketed effort models (`foo[effort=high,...]`), downshift to
 * `effort=low` when the catalog confirms that sibling model is enabled. Always
 * omit `variant` on create; reasoning effort variant is switched separately.
 */
export function prepareCommitCreateModel(
  model: ModelRef | undefined,
  catalog: AgentCatalog | null | undefined
): ModelRef | undefined {
  if (!model) return undefined;
  let modelId = model.model_id;

  if (model.model_id.includes('[')) {
    let candidateId = model.model_id;
    for (const heavy of ['effort=xhigh', 'effort=max', 'effort=high', 'effort=medium']) {
      if (candidateId.includes(heavy)) {
        candidateId = candidateId.replace(heavy, 'effort=low');
        break;
      }
    }
    if (
      candidateId !== model.model_id &&
      catalog?.models.some(
        (cm) =>
          cm.enabled &&
          (!model.provider_id || cm.provider_id === model.provider_id) &&
          cm.id === candidateId
      )
    ) {
      modelId = candidateId;
    }
  }

  return {
    provider_id: model.provider_id,
    model_id: modelId,
  };
}

/**
 * Downshift reasoning effort variant for the ephemeral commit session
 * (matching Desktop's `select_fast_commit_effort_model`).
 *
 * Prefers `"none"` -> `"minimal"` -> `"low"` from the catalog's variants for
 * the model (or catalog default model). Returns `undefined` for Cursor
 * bracketed models or when the catalog lists variants without a fast option.
 */
export function selectFastCommitEffortModel(
  base: ModelRef | undefined,
  catalog: AgentCatalog | null | undefined
): ModelRef | undefined {
  if (!base) return undefined;
  if (base.model_id.includes('[')) return undefined;

  if (catalog) {
    const findVariants = (target: ModelRef) => {
      const targetBare = stripCatalogPrefix(target.model_id);
      const match = catalog.models.find(
        (m) =>
          m.enabled &&
          (!target.provider_id || m.provider_id === target.provider_id) &&
          (m.id === target.model_id || stripCatalogPrefix(m.id) === targetBare)
      );
      return match?.variants && match.variants.length > 0 ? match.variants : undefined;
    };

    const defaultModel = catalog.defaults.model;
    const variants =
      findVariants(base) ??
      (defaultModel && (!base.provider_id || defaultModel.provider_id === base.provider_id)
        ? findVariants(defaultModel)
        : undefined);

    if (variants) {
      for (const preferred of ['none', 'minimal', 'low']) {
        const found = variants.find(
          (v) => v.reasoning_effort?.toLowerCase() === preferred || v.id.toLowerCase() === preferred
        );
        if (found) {
          return {
            provider_id: base.provider_id,
            model_id: base.model_id,
            variant: found.id,
          };
        }
      }
      return undefined;
    }
  }

  return {
    provider_id: base.provider_id,
    model_id: base.model_id,
    variant: 'low',
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

/**
 * Assemble a bounded, source-focused diff summary for the commit prompt
 * (matching Desktop's `gather_hub_commit_diff_context`).
 */
export async function buildCommitDiffContext(
  files: readonly AgentVcsFileSummary[],
  loadPatch: (path: string) => Promise<string | null>,
  stageAll: boolean,
  options?: {
    maxDiffChars?: number;
    maxPatchFiles?: number;
    patchTimeoutMs?: number;
  }
): Promise<string | null> {
  const maxDiffChars = options?.maxDiffChars ?? VCS_COMMIT_MAX_DIFF_CHARS;
  const maxPatchFiles = options?.maxPatchFiles ?? VCS_COMMIT_MAX_PATCH_FILES;
  const patchTimeoutMs = options?.patchTimeoutMs ?? VCS_COMMIT_PATCH_TIMEOUT_MS;

  const targetFiles = files.filter((file) => stageAll || file.staged === true);
  if (targetFiles.length === 0) return null;

  let out = 'Changed files:\n';
  for (const file of targetFiles) {
    const tag = file.status && file.status.length > 0 ? file.status : file.staged ? 'M' : '?';
    out += `- [${tag}] ${file.path}`;
    if (file.additions !== null && file.deletions !== null) {
      out += ` (+${file.additions}/-${file.deletions})`;
    }
    if (file.binary) {
      out += ' (binary)';
    }
    out += '\n';
  }

  out += '\nPatches:\n';
  const nonBinary = targetFiles.filter((file) => !file.binary);
  const hasHighSignal = nonBinary.some((file) => !isLowSignalDiffPath(file.path));
  const patchTargets = nonBinary
    .filter((file) => !hasHighSignal || !isLowSignalDiffPath(file.path))
    .slice(0, maxPatchFiles);

  const patches = await Promise.all(
    patchTargets.map(async (file) => ({
      path: file.path,
      patch: await withTimeout(loadPatch(file.path), patchTimeoutMs),
    }))
  );

  for (const item of patches) {
    if (countUnicodeChars(out) >= maxDiffChars) break;
    if (item.patch && item.patch.trim().length > 0) {
      out += `--- file: ${item.path} ---\n${item.patch}`;
      if (!item.patch.endsWith('\n')) {
        out += '\n';
      }
    }
  }

  return truncateDiffChars(out, maxDiffChars);
}

/**
 * Build the commit message prompt matching Desktop's `build_commit_message_prompt`.
 */
export function buildCommitMessagePrompt(options: {
  recentSubjects: readonly string[];
  diffContext: string;
  stageAll: boolean;
  locale?: string;
}): string {
  const { recentSubjects, diffContext, stageAll, locale } = options;
  let prompt =
    'Generate a concise, accurate Git commit message for the changes below, matching the style and conventions of the recent commits in this repository.\n\n';
  prompt +=
    'IMPORTANT: Do NOT run any shell commands, do NOT call any tools, do NOT modify any files, and do NOT wrap your response in markdown code fences (```) or quotes. Output ONLY the raw commit message text (a single-line subject <= 72 chars, plus an optional blank line and short bullet body only if multiple distinct changes require it).\n\n';
  prompt += stageAll
    ? 'Scope: all current working-tree changes.\n'
    : 'Scope: staged changes only.\n';

  const trimmedSubjects = recentSubjects.map((s) => s.trim()).filter((s) => s.length > 0);
  if (trimmedSubjects.length > 0) {
    prompt += '\nRecent commits in this repository:\n';
    for (const subject of trimmedSubjects) {
      prompt += `- ${subject}\n`;
    }
  } else {
    const normalizedLocale = locale?.toLowerCase() ?? '';
    const fallbackLang =
      normalizedLocale === 'zh-cn' || normalizedLocale === 'zh-hans'
        ? 'Chinese (Simplified) or English'
        : normalizedLocale === 'zh-tw' || normalizedLocale === 'zh-hant'
          ? 'Chinese (Traditional) or English'
          : 'English';
    prompt += `\nNo recent commits exist yet; write the message in concise ${fallbackLang}.\n`;
  }

  prompt += '\nChanges:\n';
  prompt += diffContext;
  return prompt;
}

/**
 * Extract the last non-empty assistant text message from a session timeline
 * (matching Desktop's `extract_assistant_commit_text`).
 */
export function extractAssistantCommitText(timeline: readonly TimelineItem[]): string | null {
  const ordered = sortTimeline(timeline.filter((item) => item.role === 'assistant'));
  const groups: { messageId: string; text: string }[] = [];

  for (const item of ordered) {
    if (item.part.type !== 'text') continue;
    const last = groups[groups.length - 1];
    if (last && last.messageId === item.message_id) {
      last.text += item.part.text;
    } else {
      groups.push({ messageId: item.message_id, text: item.part.text });
    }
  }

  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const text = groups[index]!.text;
    if (text.trim().length > 0) return text;
  }
  return null;
}

/**
 * Strip markdown code fences, matching outer quotes/backticks, and extra
 * whitespace from an agent's commit message reply, rejecting empty messages
 * (matching Desktop's `sanitize_commit_message`).
 */
export function sanitizeCommitMessage(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let text = normalized.trim();

  // Strip outer markdown code fences (e.g. ```gitcommit\n...\n``` or ```...```).
  if (text.startsWith('```')) {
    const afterOpen = text.slice(3);
    const firstNl = afterOpen.indexOf('\n');
    if (firstNl >= 0) {
      const body = afterOpen.slice(firstNl + 1).trimEnd();
      if (body.endsWith('```')) {
        text = body.slice(0, -3).trim();
      }
    } else if (afterOpen.endsWith('```')) {
      text = afterOpen.slice(0, -3).trim();
    }
  }

  // Strip matching outer quotes/backticks on a single-line response.
  if (!text.includes('\n') && text.length >= 2) {
    for (const delim of ['"', "'", '`'] as const) {
      if (text.startsWith(delim) && text.endsWith(delim)) {
        text = text.slice(1, -1).trim();
        break;
      }
    }
  }

  const cleaned = text.trim();
  if (!cleaned) {
    throw new Error('Agent returned an empty commit message');
  }
  return cleaned;
}

// ---------------------------------------------------------------------------
// Ephemeral-session AI commit message generation & execution
// ---------------------------------------------------------------------------

export interface EphemeralCommitDriver {
  vcsOps: AgentVcsOpsClient;
  getFiles(asid: string, mode: VcsFilesMode): Promise<AgentVcsFiles | null>;
  getFilePatch(asid: string, path: string, mode: VcsFilesMode): Promise<AgentVcsFilePatch>;
  getCatalog(options: {
    directory?: string;
    agentId?: string;
    asid?: string;
  }): Promise<AgentCatalog>;
  createSession(params: {
    agentId?: string;
    directory?: string;
    model?: ModelRef;
    ephemeral?: boolean;
  }): Promise<AgentSessionInfo>;
  switchModel(asid: string, model: ModelRef): Promise<void>;
  sendPrompt(asid: string, text: string): Promise<void>;
  getSnapshot(asid: string): Promise<AgentSessionSnapshot>;
  replyPermission(asid: string, permissionId: string, decision: PermissionDecision): Promise<void>;
  deleteSession(asid: string): Promise<void>;
}

export interface GenerateCommitMessageParams {
  asid: string;
  agentId?: string;
  directory?: string;
  model?: ModelRef;
  stageAll: boolean;
  locale?: string;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  timeoutMs?: number;
  catalogTimeoutMs?: number;
  maxDiffChars?: number;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Generate a repository-convention commit message in a hidden ephemeral agent
 * session on the same agent/directory, downshifting reasoning effort and
 * ALWAYS deleting the temporary session in a `finally` block.
 */
export async function generateCommitMessageInEphemeralSession(
  params: GenerateCommitMessageParams,
  driver: EphemeralCommitDriver
): Promise<string> {
  const {
    asid,
    agentId,
    directory,
    model,
    stageAll,
    locale,
    signal,
    pollIntervalMs = VCS_COMMIT_POLL_INTERVAL_MS,
    timeoutMs = VCS_COMMIT_TIMEOUT_MS,
    catalogTimeoutMs = VCS_COMMIT_CATALOG_TIMEOUT_MS,
    maxDiffChars = VCS_COMMIT_MAX_DIFF_CHARS,
  } = params;

  if (signal?.aborted) {
    throw new Error('Commit message generation was cancelled');
  }

  // Step A: Concurrently gather recent commit subjects, bounded diff context, and catalog.
  const [commitsPage, filesResult, catalog] = await Promise.all([
    driver.vcsOps.commits(asid, { offset: 0, limit: 5, signal }).catch(() => null),
    driver.getFiles(asid, 'working'),
    withTimeout(
      driver.getCatalog({
        ...(directory ? { directory } : {}),
        ...(agentId ? { agentId } : {}),
        asid,
      }),
      catalogTimeoutMs
    ),
  ]);

  if (signal?.aborted) {
    throw new Error('Commit message generation was cancelled');
  }

  if (!filesResult) {
    throw new Error('Could not read changed files for commit message generation');
  }

  const diffContext = await buildCommitDiffContext(
    filesResult.files,
    async (path) => {
      try {
        const res = await driver.getFilePatch(asid, path, 'working');
        return res.patch;
      } catch {
        return null;
      }
    },
    stageAll,
    { maxDiffChars }
  );

  if (!diffContext) {
    throw new Error('No changes to commit');
  }

  const recentSubjects = (commitsPage?.items ?? [])
    .map((item) => item.subject.trim())
    .filter((subject) => subject.length > 0);

  const prompt = buildCommitMessagePrompt({
    recentSubjects,
    diffContext,
    stageAll,
    locale,
  });

  // Step B: Spawn ephemeral session, downshift reasoning effort, collect reply, ALWAYS delete.
  const createModel = prepareCommitCreateModel(model, catalog);
  let tempSession: AgentSessionInfo;
  try {
    tempSession = await driver.createSession({
      ...(agentId ? { agentId } : {}),
      ...(directory ? { directory } : {}),
      ...(createModel ? { model: createModel } : {}),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to start commit message session: ${detail}`);
  }

  const tempAsid = tempSession.asid;

  try {
    const fastModel = selectFastCommitEffortModel(
      createModel ?? tempSession.model ?? undefined,
      catalog
    );
    if (fastModel) {
      await driver.switchModel(tempAsid, fastModel).catch(() => {});
    }

    await driver.sendPrompt(tempAsid, prompt);

    const deadline = Date.now() + timeoutMs;
    let sawActive = false;
    let idleEmptyPolls = 0;

    while (true) {
      if (signal?.aborted) {
        throw new Error('Commit message generation was cancelled');
      }

      let snapshot: AgentSessionSnapshot | null = null;
      try {
        snapshot = await driver.getSnapshot(tempAsid);
      } catch {
        // Transient snapshot poll failure: keep polling until deadline.
      }

      if (snapshot) {
        for (const perm of snapshot.permissions) {
          await driver.replyPermission(tempAsid, perm.id, 'deny').catch(() => {});
        }

        const assistantText = extractAssistantCommitText(snapshot.timeline);
        const status = snapshot.info?.status;

        if (status === 'busy' || status === 'retry') {
          sawActive = true;
          idleEmptyPolls = 0;
        } else if (status === 'idle') {
          if (assistantText !== null) {
            return sanitizeCommitMessage(assistantText);
          }
          if (snapshot.info?.deleted) {
            throw new Error('Commit message session ended unexpectedly');
          }
          if (sawActive) {
            idleEmptyPolls += 1;
            if (idleEmptyPolls >= 4) {
              throw new Error('Agent finished without returning a commit message');
            }
          }
        } else if (status === 'failed') {
          if (assistantText !== null) {
            try {
              return sanitizeCommitMessage(assistantText);
            } catch {
              // Fall through to surface the failure reason.
            }
          }
          const detail = snapshot.info?.error?.message?.trim() || 'agent failed';
          throw new Error(`Commit message generation failed: ${detail}`);
        } else if (status === 'interrupted') {
          throw new Error('Commit message generation was interrupted');
        } else if (snapshot.info?.deleted) {
          if (assistantText !== null) {
            return sanitizeCommitMessage(assistantText);
          }
          throw new Error('Commit message session ended unexpectedly');
        }
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('Timed out waiting for commit message generation');
      }

      await abortableSleep(Math.min(pollIntervalMs, remaining), signal);
    }
  } finally {
    await driver.deleteSession(tempAsid).catch(() => {});
  }
}

export interface ExecuteAgentVcsCommitParams extends GenerateCommitMessageParams {
  /** Optional user-typed commit message; when blank, AI generates one in an ephemeral session. */
  message?: string;
  push: boolean;
  onPhase?: (phase: VcsCommitPhase) => void;
}

export interface ExecuteAgentVcsCommitResult {
  committed: boolean;
  pushed: boolean;
  generated: boolean;
  message: string;
  summary: string;
  pushError?: string;
}

/**
 * Commit (and optionally push) changes for an agent session.
 *
 * - Non-empty typed message -> commit directly.
 * - Blank message -> generate convention-matching message in an ephemeral session.
 * - Never retries an ambiguous commit or push failure automatically.
 * - If commit succeeds and push fails, returns `committed: true, pushed: false, pushError`
 *   so callers refresh the working tree while surfacing the push failure clearly.
 */
export async function executeAgentVcsCommit(
  params: ExecuteAgentVcsCommitParams,
  driver: EphemeralCommitDriver
): Promise<ExecuteAgentVcsCommitResult> {
  const typed = params.message?.trim() ?? '';
  let commitMessage = typed;
  let generated = false;

  if (!commitMessage) {
    generated = true;
    params.onPhase?.('generating');
    if (typeof driver.vcsOps.aiCommit === 'function') {
      if (params.signal?.aborted) {
        throw new Error('Commit message generation was cancelled');
      }
      return driver.vcsOps.aiCommit(params.asid, {
        stageAll: params.stageAll,
        push: params.push,
        ...(params.locale ? { locale: params.locale } : {}),
      });
    }
    commitMessage = await generateCommitMessageInEphemeralSession(params, driver);
  }

  params.onPhase?.('committing');
  const commitSummary = await driver.vcsOps.commit(params.asid, {
    message: commitMessage,
    stageAll: params.stageAll,
  });

  if (!params.push) {
    return {
      committed: true,
      pushed: false,
      generated,
      message: commitMessage,
      summary: commitSummary,
    };
  }

  params.onPhase?.('pushing');
  try {
    await driver.vcsOps.sync(params.asid, 'push');
    return {
      committed: true,
      pushed: true,
      generated,
      message: commitMessage,
      summary: commitSummary,
    };
  } catch (err) {
    const pushError = err instanceof Error ? err.message : String(err);
    return {
      committed: true,
      pushed: false,
      generated,
      message: commitMessage,
      summary: commitSummary,
      pushError,
    };
  }
}
