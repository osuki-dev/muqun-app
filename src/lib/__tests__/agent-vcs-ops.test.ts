import { describe, expect, test } from 'bun:test';

import {
  EMPTY_CATALOG,
  parseAgentVcsFiles,
  type AgentCatalog,
  type AgentSessionSnapshot,
  type AgentVcsFileSummary,
  type ModelRef,
  type TimelineItem,
} from '../agent-protocol';
import {
  VCS_GIT_OPS_CAPABILITY,
  VCS_AI_COMMIT_CAPABILITY,
  VcsGitOpsUnsupportedError,
  buildCommitDiffContext,
  buildCommitMessagePrompt,
  createAgentVcsOpsClient,
  executeAgentVcsCommit,
  extractAssistantCommitText,
  gatewaySupportsVcsGitOps,
  generateCommitMessageInEphemeralSession,
  isLowSignalDiffPath,
  parseVcsCommitsPage,
  parseVcsGitOverview,
  prepareCommitCreateModel,
  sanitizeCommitMessage,
  selectFastCommitEffortModel,
  shouldStageAllForCommit,
  truncateDiffChars,
  type EphemeralCommitDriver,
  type VcsCommitPhase,
  type VcsGitOpsTransport,
} from '../agent-vcs-ops';

type RecordedCall = {
  kind: 'read' | 'write';
  path: string;
  body?: unknown;
};

function makeTransport(
  responses: Record<string, unknown> = {},
  calls: RecordedCall[] = []
): VcsGitOpsTransport {
  return {
    async readJson(path, parse, fallback) {
      calls.push({ kind: 'read', path });
      if (path in responses) {
        return parse(responses[path]);
      }
      return fallback;
    },
    async writeJson(path, _what, body) {
      calls.push({ kind: 'write', path, body });
      if (path in responses) {
        const value = responses[path];
        if (value instanceof Error) throw value;
        return value;
      }
      return { ok: true };
    },
  };
}

function makeCatalog(overrides: Partial<AgentCatalog> = {}): AgentCatalog {
  return {
    ...EMPTY_CATALOG,
    ...overrides,
  };
}

function makeTextItem(
  id: string,
  messageId: string,
  ordinal: number,
  text: string,
  role: TimelineItem['role'] = 'assistant'
): TimelineItem {
  return {
    id,
    message_id: messageId,
    role,
    ordinal,
    part: { type: 'text', text },
    seq: ordinal,
    updated_ms: 1_700_000_000_000 + ordinal,
  };
}

describe('vcs_git_ops_v1 capability gate', () => {
  test('detects vcs_git_ops_v1 explicitly and rejects older gateways before network calls', async () => {
    expect(gatewaySupportsVcsGitOps([VCS_GIT_OPS_CAPABILITY])).toBe(true);
    expect(gatewaySupportsVcsGitOps(['agent_sessions', 'agent_vcs_files'])).toBe(false);
    expect(gatewaySupportsVcsGitOps(undefined)).toBe(false);
    expect(gatewaySupportsVcsGitOps(null)).toBe(false);

    const calls: RecordedCall[] = [];
    const client = createAgentVcsOpsClient(makeTransport({}, calls), {
      capabilities: ['agent_sessions', 'agent_vcs_files'],
    });

    const overviewErr = await client.overview('asid_1').catch((err: unknown) => err);
    expect(overviewErr instanceof VcsGitOpsUnsupportedError).toBe(true);
    await expect(client.stage('asid_1', { all: true })).rejects.toThrow(/vcs_git_ops_v1/);
    await expect(client.unstage('asid_1', { all: true })).rejects.toThrow(/vcs_git_ops_v1/);
    await expect(client.checkout('asid_1', { branch: 'main' })).rejects.toThrow(/vcs_git_ops_v1/);
    await expect(client.commit('asid_1', { message: 'test', stageAll: true })).rejects.toThrow(
      /vcs_git_ops_v1/
    );
    await expect(client.sync('asid_1', 'fetch')).rejects.toThrow(/vcs_git_ops_v1/);
    await expect(client.commits('asid_1')).rejects.toThrow(/vcs_git_ops_v1/);
    expect(calls).toHaveLength(0);
  });
});

describe('vcs_git_ops_v1 wire payloads and parsers', () => {
  test('encodes asid and sends exact request payloads for all 7 endpoints', async () => {
    const asid = 'agent/1 ?+';
    const enc = encodeURIComponent(asid);
    const calls: RecordedCall[] = [];
    const transport = makeTransport(
      {
        [`/api/agent-sessions/${enc}/vcs/overview`]: {
          is_repo: true,
          repo: {
            toplevel: '/repo/muqun',
            branch: 'feat/git-ops',
            upstream: 'origin/feat/git-ops',
            ahead: 2,
            behind: 1,
            detached: false,
            head: 'abc1234def',
            changed_files: 3,
          },
          local_branches: ['feat/git-ops', 'main'],
          remote_url: 'https://github.com/osuki-dev/muqun',
          remote_host: 'github',
          worktrees: [{ path: '/repo/muqun', branch: 'feat/git-ops', is_main: true }],
        },
        [`/api/agent-sessions/${enc}/vcs/checkout`]: {
          ok: true,
          branch: 'main',
        },
        [`/api/agent-sessions/${enc}/vcs/commit`]: {
          ok: true,
          summary: '[feat/git-ops abc1234] feat: add git ops',
        },
        [`/api/agent-sessions/${enc}/vcs/sync`]: {
          ok: true,
          action: 'push',
          summary: 'Everything up-to-date',
        },
        [`/api/agent-sessions/${enc}/vcs/commits?offset=0&limit=50`]: {
          items: [
            {
              hash: 'abcdef1234567890',
              short_hash: 'abcdef1',
              subject: 'feat(app): add git commit drawer',
              author: 'Ryu',
              timestamp_ms: 1700000000000,
            },
          ],
          offset: 0,
          next_offset: 1,
          has_more: true,
        },
      },
      calls
    );

    const client = createAgentVcsOpsClient(transport, {
      capabilities: ['agent_vcs_files', VCS_GIT_OPS_CAPABILITY],
    });

    const overview = await client.overview(asid);
    expect(overview).toEqual({
      isRepo: true,
      toplevel: '/repo/muqun',
      branch: 'feat/git-ops',
      upstream: 'origin/feat/git-ops',
      ahead: 2,
      behind: 1,
      detached: false,
      head: 'abc1234def',
      changedFiles: 3,
      localBranches: ['feat/git-ops', 'main'],
      remoteUrl: 'https://github.com/osuki-dev/muqun',
      remoteHost: 'github',
      worktrees: [{ path: '/repo/muqun', branch: 'feat/git-ops', isMain: true }],
    });

    await client.stage(asid, { paths: ['src/a.ts'], all: false });
    await client.unstage(asid, { all: true });
    expect(await client.checkout(asid, { branch: 'main' })).toBe('main');
    expect(await client.commit(asid, { message: 'feat: add git ops', stageAll: true })).toBe(
      '[feat/git-ops abc1234] feat: add git ops'
    );
    expect(await client.sync(asid, 'push')).toBe('Everything up-to-date');

    // Limit > 50 is clamped to 50; negative offset clamped to 0.
    const page = await client.commits(asid, { offset: -5, limit: 200 });
    expect(page).toEqual({
      items: [
        {
          hash: 'abcdef1234567890',
          shortHash: 'abcdef1',
          subject: 'feat(app): add git commit drawer',
          author: 'Ryu',
          timestampMs: 1700000000000,
        },
      ],
      offset: 0,
      nextOffset: 1,
      hasMore: true,
    });

    expect(calls).toEqual([
      { kind: 'read', path: `/api/agent-sessions/${enc}/vcs/overview` },
      {
        kind: 'write',
        path: `/api/agent-sessions/${enc}/vcs/stage`,
        body: { paths: ['src/a.ts'], all: false },
      },
      {
        kind: 'write',
        path: `/api/agent-sessions/${enc}/vcs/unstage`,
        body: { paths: [], all: true },
      },
      {
        kind: 'write',
        path: `/api/agent-sessions/${enc}/vcs/checkout`,
        body: { branch: 'main', pr_number: null },
      },
      {
        kind: 'write',
        path: `/api/agent-sessions/${enc}/vcs/commit`,
        body: { message: 'feat: add git ops', stage_all: true },
      },
      {
        kind: 'write',
        path: `/api/agent-sessions/${enc}/vcs/sync`,
        body: { action: 'push' },
      },
      { kind: 'read', path: `/api/agent-sessions/${enc}/vcs/commits?offset=0&limit=50` },
    ]);
  });

  test('parsers handle non-repo and malformed inputs defensively', () => {
    expect(parseVcsGitOverview(null)).toMatchObject({ isRepo: false, localBranches: [] });
    expect(parseVcsGitOverview({ data: { is_repo: false, local_branches: ['x', 42] } })).toEqual({
      isRepo: false,
      toplevel: null,
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      detached: false,
      head: null,
      changedFiles: 0,
      localBranches: ['x'],
      remoteUrl: null,
      remoteHost: null,
      worktrees: [],
    });
    expect(parseVcsCommitsPage(undefined)).toEqual({
      items: [],
      offset: 0,
      nextOffset: null,
      hasMore: false,
    });
  });

  test('parseAgentVcsFiles preserves staged and unstaged flags when present', () => {
    const parsed = parseAgentVcsFiles({
      mode: 'working',
      files: [
        {
          path: 'a.ts',
          status: 'modified',
          staged: true,
          unstaged: false,
          additions: 2,
          deletions: 1,
        },
        {
          path: 'b.ts',
          status: 'untracked',
          staged: false,
          unstaged: true,
          additions: 5,
          deletions: 0,
        },
      ],
    });
    expect(parsed?.files).toEqual([
      {
        path: 'a.ts',
        status: 'modified',
        staged: true,
        unstaged: false,
        additions: 2,
        deletions: 1,
        binary: false,
      },
      {
        path: 'b.ts',
        status: 'untracked',
        staged: false,
        unstaged: true,
        additions: 5,
        deletions: 0,
        binary: false,
      },
    ]);
  });
});

describe('sanitizeCommitMessage', () => {
  test('strips markdown code fences, outer quotes/backticks, and normalizes newlines', () => {
    expect(sanitizeCommitMessage('  feat: add stage controls  ')).toBe('feat: add stage controls');
    expect(sanitizeCommitMessage('```gitcommit\nfeat(vcs): add push button\n```')).toBe(
      'feat(vcs): add push button'
    );
    expect(
      sanitizeCommitMessage('```\r\nfix: handle unborn head\r\n\r\n- guard empty rev-parse\r\n```')
    ).toBe('fix: handle unborn head\n\n- guard empty rev-parse');
    expect(sanitizeCommitMessage('```chore: bump lockfile```')).toBe('chore: bump lockfile');
    expect(sanitizeCommitMessage('"fix(git): quote stripping"')).toBe('fix(git): quote stripping');
    expect(sanitizeCommitMessage("'fix(git): single quote'")).toBe('fix(git): single quote');
    expect(sanitizeCommitMessage('`fix(git): backticks`')).toBe('fix(git): backticks');
  });

  test('keeps multi-line quoted text intact and rejects empty replies', () => {
    expect(sanitizeCommitMessage('"subject"\n\nbody line')).toBe('"subject"\n\nbody line');
    for (const empty of ['', '   ', '\n\t\n', '```\n\n```', '""', "''", '``']) {
      expect(() => sanitizeCommitMessage(empty)).toThrow(/empty commit message/i);
    }
  });
});

describe('buildCommitDiffContext and buildCommitMessagePrompt', () => {
  test('shouldStageAllForCommit respects partial staging', () => {
    expect(shouldStageAllForCommit([{ staged: false, unstaged: true }])).toBe(true);
    expect(
      shouldStageAllForCommit([
        { staged: true, unstaged: false },
        { staged: false, unstaged: true },
      ])
    ).toBe(false);
    expect(shouldStageAllForCommit([{ staged: true, unstaged: true }])).toBe(false);
    expect(
      shouldStageAllForCommit([
        { staged: true, unstaged: false },
        { staged: true, unstaged: false },
      ])
    ).toBe(true);
  });

  test('bounds diff context, skips low-signal files when source files exist, and truncates safely', async () => {
    expect(isLowSignalDiffPath('bun.lock')).toBe(true);
    expect(isLowSignalDiffPath('packages/app/Cargo.lock')).toBe(true);
    expect(isLowSignalDiffPath('dist/bundle.min.js')).toBe(true);
    expect(isLowSignalDiffPath('src/generated/schema.ts')).toBe(true);
    expect(isLowSignalDiffPath('src/lib/agent-vcs-ops.ts')).toBe(false);

    const files: AgentVcsFileSummary[] = [
      {
        path: 'bun.lock',
        status: 'modified',
        staged: true,
        unstaged: false,
        additions: 400,
        deletions: 200,
        binary: false,
      },
      {
        path: 'src/lib/a.ts',
        status: 'modified',
        staged: true,
        unstaged: false,
        additions: 3,
        deletions: 1,
        binary: false,
      },
      {
        path: 'logo.png',
        status: 'added',
        staged: true,
        unstaged: false,
        additions: 0,
        deletions: 0,
        binary: true,
      },
      {
        path: 'src/lib/unstaged.ts',
        status: 'modified',
        staged: false,
        unstaged: true,
        additions: 1,
        deletions: 0,
        binary: false,
      },
    ];

    const loadedPaths: string[] = [];
    const stagedOnly = await buildCommitDiffContext(
      files,
      async (path) => {
        loadedPaths.push(path);
        return `@@ -1 +1 @@\n-old\n+${'x'.repeat(200)}\n`;
      },
      false,
      { maxDiffChars: 180 }
    );

    expect(stagedOnly).not.toBeNull();
    // Only staged non-binary high-signal source file had its patch fetched (bun.lock skipped, logo.png binary, unstaged.ts excluded).
    expect(loadedPaths).toEqual(['src/lib/a.ts']);
    expect(stagedOnly).toContain('[modified] src/lib/a.ts (+3/-1)');
    expect(stagedOnly).toContain('[added] logo.png (+0/-0) (binary)');
    expect(stagedOnly).not.toContain('unstaged.ts');
    expect(stagedOnly?.endsWith('\n...[diff truncated]')).toBe(true);

    // When only staged=false files exist and stageAll=false, returns null.
    expect(await buildCommitDiffContext([files[3]!], async () => '@@', false)).toBeNull();

    // Unicode surrogate pair truncation never splits a code point.
    expect(truncateDiffChars('😀😁😂', 2)).toBe('😀😁\n...[diff truncated]');
  });

  test('builds prompt with recent commits or locale fallback', () => {
    const withHistory = buildCommitMessagePrompt({
      recentSubjects: ['feat(vcs): add overview route', 'fix: handle unborn head'],
      diffContext: 'Changed files:\n- [modified] src/a.ts',
      stageAll: false,
      locale: 'en',
    });
    expect(withHistory).toContain('Do NOT run any shell commands');
    expect(withHistory).toContain('Scope: staged changes only.');
    expect(withHistory).toContain('- feat(vcs): add overview route');
    expect(withHistory).toContain('- fix: handle unborn head');
    expect(withHistory).toContain('Changed files:\n- [modified] src/a.ts');

    const zhCn = buildCommitMessagePrompt({
      recentSubjects: [],
      diffContext: 'Changed files:\n- [added] README.md',
      stageAll: true,
      locale: 'zh-CN',
    });
    expect(zhCn).toContain('Scope: all current working-tree changes.');
    expect(zhCn).toContain('Chinese (Simplified) or English');

    const zhTw = buildCommitMessagePrompt({
      recentSubjects: [],
      diffContext: 'Changed files:\n- [added] README.md',
      stageAll: true,
      locale: 'zh-TW',
    });
    expect(zhTw).toContain('Chinese (Traditional) or English');
  });
});

describe('reasoning effort downshift model selection', () => {
  const catalog = makeCatalog({
    models: [
      {
        id: 'openai/gpt-5.3-codex',
        name: 'GPT-5.3 Codex',
        provider_id: 'openai',
        enabled: true,
        variants: [
          { id: 'low', reasoning_effort: 'low' },
          { id: 'minimal', reasoning_effort: 'minimal' },
          { id: 'high', reasoning_effort: 'high' },
        ],
      },
      {
        id: 'anthropic/claude-opus-4',
        name: 'Claude Opus 4',
        provider_id: 'anthropic',
        enabled: true,
        variants: [
          { id: 'medium', reasoning_effort: 'medium' },
          { id: 'max', reasoning_effort: 'max' },
        ],
      },
      {
        id: 'composer[effort=high,fast=false]',
        name: 'Composer High',
        provider_id: 'cursor',
        enabled: true,
      },
      {
        id: 'composer[effort=low,fast=false]',
        name: 'Composer Low',
        provider_id: 'cursor',
        enabled: true,
      },
    ],
  });

  test('downshifts reasoning variant to minimal/low when catalog offers it', () => {
    const heavy: ModelRef = {
      provider_id: 'openai',
      model_id: 'gpt-5.3-codex',
      variant: 'high',
    };
    const createModel = prepareCommitCreateModel(heavy, catalog);
    expect(createModel).toEqual({ provider_id: 'openai', model_id: 'gpt-5.3-codex' });

    const fast = selectFastCommitEffortModel(createModel, catalog);
    expect(fast).toEqual({
      provider_id: 'openai',
      model_id: 'gpt-5.3-codex',
      variant: 'minimal',
    });
  });

  test('returns undefined when catalog variants have no none/minimal/low option', () => {
    const opus: ModelRef = { provider_id: 'anthropic', model_id: 'claude-opus-4', variant: 'max' };
    expect(selectFastCommitEffortModel(opus, catalog)).toBeUndefined();
  });

  test('falls back to low when catalog is absent', () => {
    const model: ModelRef = { provider_id: 'openai', model_id: 'gpt-5' };
    expect(selectFastCommitEffortModel(model, null)).toEqual({
      provider_id: 'openai',
      model_id: 'gpt-5',
      variant: 'low',
    });
  });

  test('downshifts Cursor bracketed effort model on create and skips variant switch', () => {
    const cursorHeavy: ModelRef = {
      provider_id: 'cursor',
      model_id: 'composer[effort=high,fast=false]',
    };
    const created = prepareCommitCreateModel(cursorHeavy, catalog);
    expect(created).toEqual({
      provider_id: 'cursor',
      model_id: 'composer[effort=low,fast=false]',
    });
    expect(selectFastCommitEffortModel(created, catalog)).toBeUndefined();
  });
});

describe('ephemeral AI commit message generation and cleanup', () => {
  function makeDriver(overrides: Partial<EphemeralCommitDriver> = {}) {
    const log: string[] = [];
    const commitsCalled: { asid: string; message: string; stageAll: boolean }[] = [];
    const syncsCalled: { asid: string; action: string }[] = [];
    const switchedModels: ModelRef[] = [];
    const deniedPermissions: string[] = [];
    const deletedSessions: string[] = [];
    let snapshotCalls = 0;

    const vcsOps = createAgentVcsOpsClient(
      {
        async readJson(path, parse) {
          log.push(`read:${path}`);
          if (path.includes('/vcs/commits')) {
            return parse({
              items: [
                {
                  hash: '1111111',
                  short_hash: '1111111',
                  subject: 'feat: existing style',
                  author: 'A',
                  timestamp_ms: 1,
                },
              ],
              offset: 0,
              next_offset: null,
              has_more: false,
            });
          }
          return parse({});
        },
        async writeJson(path, _what, body) {
          log.push(`write:${path}`);
          if (path.endsWith('/vcs/commit')) {
            const b = body as { message: string; stage_all: boolean };
            commitsCalled.push({ asid: path, message: b.message, stageAll: b.stage_all });
            return { ok: true, summary: '[main 1234567] committed' };
          }
          if (path.endsWith('/vcs/sync')) {
            const b = body as { action: string };
            syncsCalled.push({ asid: path, action: b.action });
            return { ok: true, summary: 'Pushed to origin/main' };
          }
          return { ok: true };
        },
      },
      { capabilities: [VCS_GIT_OPS_CAPABILITY] }
    );

    const driver: EphemeralCommitDriver = {
      vcsOps,
      async getFiles() {
        return {
          mode: 'working',
          truncated: false,
          files: [
            {
              path: 'src/app.ts',
              status: 'modified',
              staged: false,
              unstaged: true,
              additions: 4,
              deletions: 1,
              binary: false,
            },
          ],
        };
      },
      async getFilePatch(_asid, path) {
        return {
          path,
          status: 'modified',
          additions: 4,
          deletions: 1,
          binary: false,
          patch: '@@ -1 +1 @@\n-a\n+b\n',
          truncated: false,
        };
      },
      async getCatalog() {
        return makeCatalog({
          models: [
            {
              id: 'gpt-5',
              name: 'GPT-5',
              provider_id: 'openai',
              enabled: true,
              variants: [
                { id: 'low', reasoning_effort: 'low' },
                { id: 'high', reasoning_effort: 'high' },
              ],
            },
          ],
        });
      },
      async createSession(params) {
        log.push(`create:${params.agentId ?? ''}:${params.directory ?? ''}`);
        return {
          asid: 'temp_ephemeral_1',
          backend_session_id: 'backend_temp_1',
          agent_id: params.agentId ?? 'codex',
          title: 'temp',
          status: 'idle',
          directory: params.directory ?? '/repo',
          model: params.model ?? null,
          updated_ms: 1_700_000_000_000,
        };
      },
      async switchModel(_asid, model) {
        switchedModels.push(model);
      },
      async sendPrompt(_asid, text) {
        log.push(`prompt:${text.slice(0, 20)}`);
      },
      async getSnapshot(asid): Promise<AgentSessionSnapshot> {
        snapshotCalls += 1;
        if (snapshotCalls === 1) {
          return {
            info: {
              asid,
              backend_session_id: 'backend_temp_1',
              agent_id: 'codex',
              title: 'temp',
              model: null,
              status: 'busy',
              updated_ms: 1_700_000_000_001,
            },
            timeline: [],
            permissions: [
              {
                id: 'perm_1',
                asid,
                action: 'shell',
                resources: ['git status'],
                save: [],
                prompt: 'Run git status?',
                options: [],
              },
            ],
            forms: [],
            inbox: [],
            seq: 1,
          };
        }
        return {
          info: {
            asid,
            backend_session_id: 'backend_temp_1',
            agent_id: 'codex',
            title: 'temp',
            model: null,
            status: 'idle',
            updated_ms: 1_700_000_000_002,
          },
          timeline: [
            makeTextItem('t1', 'm1', 0, '```gitcommit\nfeat: '),
            makeTextItem('t2', 'm1', 1, 'add one-click commit\n```'),
          ],
          permissions: [],
          forms: [],
          inbox: [],
          seq: 2,
        };
      },
      async replyPermission(_asid, permissionId, decision) {
        deniedPermissions.push(`${permissionId}:${decision}`);
      },
      async deleteSession(asid) {
        deletedSessions.push(asid);
      },
      ...overrides,
    };

    return {
      driver,
      log,
      commitsCalled,
      syncsCalled,
      switchedModels,
      deniedPermissions,
      deletedSessions,
    };
  }

  test('extractAssistantCommitText concatenates parts of the last non-empty assistant message', () => {
    const timeline: TimelineItem[] = [
      makeTextItem('u1', 'm0', 0, 'user prompt', 'user'),
      makeTextItem('a1', 'm1', 0, 'first draft'),
      makeTextItem('a2', 'm2', 1, 'part B'),
      makeTextItem('a3', 'm2', 0, 'part A '),
    ];
    expect(extractAssistantCommitText(timeline)).toBe('part A part B');
  });

  test('typed message commits directly without spawning an ephemeral session', async () => {
    let created = false;
    const { driver, commitsCalled, syncsCalled, deletedSessions } = makeDriver({
      async createSession() {
        created = true;
        throw new Error('should not be called');
      },
    });
    const phases: VcsCommitPhase[] = [];

    const result = await executeAgentVcsCommit(
      {
        asid: 'ses_main',
        message: '  docs: update readme  ',
        stageAll: true,
        push: false,
        onPhase: (p) => phases.push(p),
      },
      driver
    );

    expect(created).toBe(false);
    expect(deletedSessions).toEqual([]);
    expect(phases).toEqual(['committing']);
    expect(commitsCalled).toEqual([
      {
        asid: '/api/agent-sessions/ses_main/vcs/commit',
        message: 'docs: update readme',
        stageAll: true,
      },
    ]);
    expect(syncsCalled).toEqual([]);
    expect(result).toEqual({
      committed: true,
      pushed: false,
      generated: false,
      message: 'docs: update readme',
      summary: '[main 1234567] committed',
    });
  });

  test('blank message generates via ephemeral session, denies permissions, deletes session, commits and pushes', async () => {
    const {
      driver,
      commitsCalled,
      syncsCalled,
      switchedModels,
      deniedPermissions,
      deletedSessions,
    } = makeDriver();
    const phases: VcsCommitPhase[] = [];

    const result = await executeAgentVcsCommit(
      {
        asid: 'ses_main',
        agentId: 'codex',
        directory: '/repo',
        model: { provider_id: 'openai', model_id: 'gpt-5', variant: 'high' },
        message: '   ',
        stageAll: true,
        push: true,
        pollIntervalMs: 1,
        timeoutMs: 1_000,
        onPhase: (p) => phases.push(p),
      },
      driver
    );

    expect(phases).toEqual(['generating', 'committing', 'pushing']);
    expect(switchedModels).toEqual([{ provider_id: 'openai', model_id: 'gpt-5', variant: 'low' }]);
    expect(deniedPermissions).toEqual(['perm_1:deny']);
    expect(deletedSessions).toEqual(['temp_ephemeral_1']);
    expect(commitsCalled).toEqual([
      {
        asid: '/api/agent-sessions/ses_main/vcs/commit',
        message: 'feat: add one-click commit',
        stageAll: true,
      },
    ]);
    expect(syncsCalled).toEqual([
      { asid: '/api/agent-sessions/ses_main/vcs/sync', action: 'push' },
    ]);
    expect(result).toEqual({
      committed: true,
      pushed: true,
      generated: true,
      message: 'feat: add one-click commit',
      summary: '[main 1234567] committed',
    });
  });

  test('always deletes ephemeral session when prompt sending, generation, or sanitization fails', async () => {
    // 1. sendPrompt throws
    const case1 = makeDriver({
      async sendPrompt() {
        throw new Error('network down');
      },
    });
    await expect(
      generateCommitMessageInEphemeralSession(
        { asid: 'ses_1', stageAll: true, pollIntervalMs: 1, timeoutMs: 500 },
        case1.driver
      )
    ).rejects.toThrow('network down');
    expect(case1.deletedSessions).toEqual(['temp_ephemeral_1']);

    // 2. agent session enters failed state
    const case2 = makeDriver({
      async getSnapshot(asid) {
        return {
          info: {
            asid,
            backend_session_id: 'backend_temp_1',
            agent_id: 'codex',
            title: 'temp',
            model: null,
            status: 'failed',
            error: { name: 'err', message: 'rate limited' },
            updated_ms: 1_700_000_000_001,
          },
          timeline: [],
          permissions: [],
          forms: [],
          inbox: [],
          seq: 1,
        };
      },
    });
    await expect(
      executeAgentVcsCommit(
        { asid: 'ses_1', stageAll: true, push: false, pollIntervalMs: 1, timeoutMs: 500 },
        case2.driver
      )
    ).rejects.toThrow(/rate limited/);
    expect(case2.deletedSessions).toEqual(['temp_ephemeral_1']);
    expect(case2.commitsCalled).toEqual([]);

    // 3. deleteSession throwing does not mask the original error
    const case3 = makeDriver({
      async sendPrompt() {
        throw new Error('prompt rejected');
      },
      async deleteSession(asid) {
        case3.deletedSessions.push(asid);
        throw new Error('delete failed');
      },
    });
    await expect(
      generateCommitMessageInEphemeralSession(
        { asid: 'ses_1', stageAll: true, pollIntervalMs: 1, timeoutMs: 500 },
        case3.driver
      )
    ).rejects.toThrow('prompt rejected');
    expect(case3.deletedSessions).toEqual(['temp_ephemeral_1']);
  });

  test('returns early without spawning an ephemeral session when no changes exist', async () => {
    let created = false;
    const { driver } = makeDriver({
      async getFiles() {
        return { mode: 'working', truncated: false, files: [] };
      },
      async createSession() {
        created = true;
        throw new Error('should not spawn');
      },
    });

    await expect(
      generateCommitMessageInEphemeralSession({ asid: 'ses_1', stageAll: true }, driver)
    ).rejects.toThrow(/No changes to commit/);
    expect(created).toBe(false);
  });

  test('reports commit success with pushError without retrying when push fails after commit', async () => {
    let commitAttempts = 0;
    let pushAttempts = 0;
    const base = makeDriver();
    const vcsOps = createAgentVcsOpsClient(
      {
        async readJson(_path, _parse, fallback) {
          return fallback;
        },
        async writeJson(path) {
          if (path.endsWith('/vcs/commit')) {
            commitAttempts += 1;
            return { ok: true, summary: '[main 9999999] fix: bug' };
          }
          if (path.endsWith('/vcs/sync')) {
            pushAttempts += 1;
            throw new Error('non-fast-forward rejected');
          }
          return { ok: true };
        },
      },
      { capabilities: [VCS_GIT_OPS_CAPABILITY] }
    );

    const result = await executeAgentVcsCommit(
      { asid: 'ses_1', message: 'fix: bug', stageAll: true, push: true },
      { ...base.driver, vcsOps }
    );

    expect(commitAttempts).toBe(1);
    expect(pushAttempts).toBe(1);
    expect(result).toEqual({
      committed: true,
      pushed: false,
      generated: false,
      message: 'fix: bug',
      summary: '[main 9999999] fix: bug',
      pushError: 'non-fast-forward rejected',
    });
  });

  test('delegates blank-message AI commit to server vcs/ai-commit without creating a client session when vcs_ai_commit_v1 is advertised', async () => {
    const base = makeDriver({
      async createSession() {
        throw new Error('must not create client-side session when vcs_ai_commit_v1 is advertised');
      },
    });
    const calls: { path: string; body: unknown }[] = [];
    const vcsOps = createAgentVcsOpsClient(
      {
        async readJson() {
          throw new Error('must not fetch client-side diffs');
        },
        async writeJson(path, _what, body) {
          calls.push({ path, body });
          return {
            data: {
              ok: true,
              committed: true,
              pushed: true,
              message: 'feat(vcs): server-side invisible ai commit',
              summary: '[main abcdef0] feat(vcs): server-side invisible ai commit',
            },
          };
        },
      },
      { capabilities: [VCS_GIT_OPS_CAPABILITY, VCS_AI_COMMIT_CAPABILITY] }
    );

    const result = await executeAgentVcsCommit(
      {
        asid: 'ses_1',
        message: '   ',
        stageAll: true,
        push: true,
        locale: 'zh-CN',
      },
      { ...base.driver, vcsOps }
    );

    expect(calls).toEqual([
      {
        path: '/api/agent-sessions/ses_1/vcs/ai-commit',
        body: { stage_all: true, push: true, locale: 'zh-CN' },
      },
    ]);
    expect(result).toEqual({
      committed: true,
      pushed: true,
      generated: true,
      message: 'feat(vcs): server-side invisible ai commit',
      summary: '[main abcdef0] feat(vcs): server-side invisible ai commit',
    });
  });
});
