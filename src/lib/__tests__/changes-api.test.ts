import { describe, expect, test } from 'bun:test';

import {
  gatewaySupportsPaneVcsFiles,
  parseAgentVcsDiff,
  parseAgentVcsFiles,
  type AgentVcsFiles,
  type VcsRepoState,
} from '../agent-protocol';
import {
  buildChangeTree,
  changeTreeRows,
  groupChanges,
  groupedChangeTreeRows,
} from '../change-tree';
import {
  discardListedChanges,
  agentChangesApi,
  listingFromGitStatus,
  paneChangesApi,
  repoLine,
  type AgentChangesClient,
  type PaneChangesClient,
} from '../changes-api';
import { DIFF_CONTEXT_LINES, FILE_PATCH_MAX_LINES, gitStatusFromResponse } from '../git-diff';

type Call = [string, ...unknown[]];

const FILES: AgentVcsFiles = {
  files: [
    { path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1, binary: false },
    { path: 'notes.txt', status: 'untracked', additions: 1, deletions: 0, binary: false },
  ],
  mode: 'working',
  base: 'origin/main',
  truncated: false,
  vcs: 'git',
};

const REPO: VcsRepoState = {
  branch: 'feat/multi-harness',
  head: 'c7733357aa',
  detached: false,
  upstream: 'origin/feat/multi-harness',
  ahead: 2,
  behind: 0,
};

function agentClient(files: AgentVcsFiles | null, calls: Call[]): AgentChangesClient {
  return {
    files: async (...args) => {
      calls.push(['files', ...args]);
      return files;
    },
    file: async (...args) => {
      calls.push(['file', ...args]);
      return {
        path: args[2].path,
        status: 'unchanged',
        additions: 0,
        deletions: 0,
        binary: false,
        patch: '',
        truncated: false,
      };
    },
    discard: async (...args) => {
      calls.push(['discard', ...args]);
      return { path: args[2], action: 'restored' };
    },
    diff: async (...args) => {
      calls.push(['diff', ...args]);
      return {
        files: [{ path: 'src/a.ts', patch: '@@ -1 +1 @@\n-a\n+b\n', additions: 1, deletions: 1 }],
      };
    },
  };
}

function paneClient(files: AgentVcsFiles | null, calls: Call[]): PaneChangesClient {
  return {
    files: async (...args) => {
      calls.push(['files', ...args]);
      return files;
    },
    file: async (...args) => {
      calls.push(['file', ...args]);
      return {
        path: args[2].path,
        status: 'modified',
        additions: 1,
        deletions: 0,
        binary: false,
        patch: '@@ -1 +1,2 @@\n a\n+b\n',
        truncated: true,
      };
    },
    discard: async (...args) => {
      calls.push(['discard', ...args]);
      return { path: args[2], action: 'deleted' };
    },
    status: async (...args) => {
      calls.push(['status', args[0], args[1]]);
      return gitStatusFromResponse({
        session_id: 's',
        pane_id: '%1',
        repo: { toplevel: '/r', branch: 'main', head: 'abc' },
        truncated: false,
        files: [
          {
            path: 'plugins/platform/minigame/src/adapters/drizzle/player-repo-drizzle.ts',
            old_path: null,
            status: 'modified',
            staged: true,
            unstaged: true,
            binary: false,
            added: 4,
            removed: 2,
          },
          {
            path: 'README.md',
            status: 'untracked',
            staged: false,
            unstaged: true,
            binary: false,
            added: 1,
            removed: 0,
          },
        ],
      });
    },
    diff: async (...args) => {
      calls.push(['diff', args[0], args[1], args[2], args[3]]);
      return {
        path: args[2],
        binary: false,
        from: 0,
        end: 3,
        totalLines: 3,
        truncated: false,
        patch: '',
      };
    },
  };
}

describe('agentChangesApi', () => {
  test('lists through …/vcs/files, fetches one patch, and discards, all for this session', async () => {
    const calls: Call[] = [];
    const api = agentChangesApi(
      { sessionId: 'herdr', asid: 'ses_1', filesApi: true },
      agentClient(FILES, calls)
    );
    const listing = await api.listing('working');
    expect(listing.source).toBe('lazy');
    expect(listing.base).toBe('origin/main');
    expect(listing.changes.map((change) => [change.path, change.status])).toEqual([
      ['src/a.ts', 'modified'],
      ['notes.txt', 'untracked'],
    ]);
    const patch = await api.file({ mode: 'branch', path: 'src/a.ts', context: 10 });
    expect(patch.unchanged).toBe(true);
    await api.discard?.('notes.txt');
    expect(calls).toEqual([
      ['files', 'herdr', 'ses_1', 'working'],
      ['file', 'herdr', 'ses_1', { mode: 'branch', path: 'src/a.ts', context: 10 }],
      ['discard', 'herdr', 'ses_1', 'notes.txt'],
    ]);
  });

  test('falls back to …/vcs/diff when the route gives no answer, and offers no discard without the capability', async () => {
    const calls: Call[] = [];
    const withCapability = agentChangesApi(
      { sessionId: 's', asid: 'a', filesApi: true },
      agentClient(null, calls)
    );
    const listing = await withCapability.listing('working');
    expect(listing.source).toBe('eager');
    expect(listing.patches.get('src/a.ts')).toContain('+b');
    expect(calls.map((call) => call[0])).toEqual(['files', 'diff']);

    const older = agentChangesApi(
      { sessionId: 's', asid: 'a', filesApi: false },
      agentClient(FILES, calls)
    );
    calls.length = 0;
    await older.listing('working');
    expect(calls.map((call) => call[0])).toEqual(['diff']);
    expect(older.discard).toBeUndefined();
  });
});

describe('paneChangesApi', () => {
  test('other checkouts use only selected read routes even when pane_vcs_files exists', async () => {
    const calls: Call[] = [];
    const client = paneClient(FILES, calls);
    const status = client.status;
    client.status = async (...args) => {
      calls.push(['selected-status', ...args]);
      return status(...args);
    };
    const api = paneChangesApi(
      { sessionId: 's', paneId: '%1', vcsFiles: true, worktree: '/linked checkout' },
      client
    );
    expect(api.discard).toBeUndefined();
    const listing = await api.listing('working');
    expect(listing.source).toBe('paged');
    expect(calls[0]).toEqual(['selected-status', 's', '%1', undefined, '/linked checkout']);
    await api.page?.(listing.changes[0], 40);
    expect(calls.at(-1)?.[4]).toMatchObject({ worktree: '/linked checkout', from: 40 });
    expect(calls.some((call) => call[0] === 'files')).toBe(false);
    expect((await api.listing('branch')).reason).toBe('no_default_branch');
    await expect(api.file({ mode: 'working', path: 'src/a.ts', context: 3 })).rejects.toThrow(
      'read-only'
    );
  });
  test('a refused selected checkout never falls back to the pane checkout', async () => {
    const calls: Call[] = [];
    const api = paneChangesApi(
      { sessionId: 's', paneId: '%1', vcsFiles: true, worktree: '/removed' },
      {
        ...paneClient(FILES, calls),
        status: async () => {
          throw new Error('HTTP 403 invalid_worktree');
        },
      }
    );
    await expect(api.listing('working')).rejects.toThrow('invalid_worktree');
    expect(calls).toEqual([]);
  });
  test('lists through the pane …/vcs/files, fetches one patch, and discards, all for this pane', async () => {
    const calls: Call[] = [];
    const api = paneChangesApi(
      { sessionId: 'default', paneId: '%3', vcsFiles: true },
      paneClient({ ...FILES, repo: REPO }, calls)
    );
    const listing = await api.listing('branch');
    expect(listing.repo).toEqual(REPO);
    expect(listing.source).toBe('lazy');
    const patch = await api.file({ mode: 'working', path: 'src/a.ts', context: 3 });
    expect(patch).toEqual({ patch: '@@ -1 +1,2 @@\n a\n+b\n', truncated: true, unchanged: false });
    expect(await api.discard?.('notes.txt')).toEqual({ path: 'notes.txt', action: 'deleted' });
    expect(calls).toEqual([
      ['files', 'default', '%3', 'branch'],
      ['file', 'default', '%3', { mode: 'working', path: 'src/a.ts', context: 3 }],
      ['discard', 'default', '%3', 'notes.txt'],
    ]);
  });

  test('without pane_vcs_files, git/status is the listing and git/diff pages each patch', async () => {
    const calls: Call[] = [];
    const api = paneChangesApi(
      { sessionId: 'default', paneId: '%3', vcsFiles: false },
      paneClient(FILES, calls)
    );
    expect(api.discard).toBeUndefined();
    const listing = await api.listing('working');
    expect(listing.source).toBe('paged');
    expect(listing.changes).toHaveLength(2);
    await api.page?.(listing.changes[0], 400);
    expect(calls).toEqual([
      ['status', 'default', '%3'],
      [
        'diff',
        'default',
        '%3',
        'plugins/platform/minigame/src/adapters/drizzle/player-repo-drizzle.ts',
        { from: 400, lines: FILE_PATCH_MAX_LINES, context: DIFF_CONTEXT_LINES, oldPath: null },
      ],
    ]);
  });

  test('a gateway whose …/vcs/files gives no answer falls back to git/status', async () => {
    const calls: Call[] = [];
    const api = paneChangesApi(
      { sessionId: 's', paneId: '%1', vcsFiles: true },
      paneClient(null, calls)
    );
    expect((await api.listing('working')).source).toBe('paged');
    expect(calls.map((call) => call[0])).toEqual(['files', 'status']);
    // `git/status` has no base to compare with: the sheet goes back to working.
    expect((await api.listing('branch')).reason).toBe('no_default_branch');
  });
});

describe('a pane that is gone', () => {
  test('is an answer the sheet shows, not a fallback to git/status', async () => {
    const calls: Call[] = [];
    const api = paneChangesApi(
      { sessionId: 's', paneId: '%9', vcsFiles: true },
      paneClient({ files: [], mode: 'working', truncated: false, reason: 'unknown_pane' }, calls)
    );
    const listing = await api.listing('working');
    expect(listing.reason).toBe('unknown_pane');
    expect(listing.changes).toEqual([]);
    expect(calls.map((call) => call[0])).toEqual(['files']);
  });
});

describe('listingFromGitStatus', () => {
  test("maps the pane's status list into the same tree the agent sheet draws", () => {
    const status = gitStatusFromResponse({
      repo: { toplevel: '/r', branch: 'main', head: 'abc' },
      truncated: true,
      files: [
        { path: 'src/lib/a.ts', status: 'modified', added: 1, removed: 1 },
        { path: 'src/lib/b.ts', status: 'added', added: 3, removed: 0 },
        { path: 'README.md', status: 'untracked', added: 2, removed: 0 },
      ],
    });
    const listing = listingFromGitStatus(status);
    expect(listing.source).toBe('paged');
    expect(listing.truncated).toBe(true);
    expect(listing.reason).toBeUndefined();
    const rows = changeTreeRows({
      tree: buildChangeTree(listing.changes),
      collapsed: new Set(),
      expanded: new Set(),
      pages: new Map(),
    });
    expect(rows.map((row) => [row.type, 'name' in row ? row.name : row.key])).toEqual([
      ['dir', 'src/lib'],
      ['treeFile', 'a.ts'],
      ['treeFile', 'b.ts'],
      ['treeFile', 'README.md'],
    ]);
  });

  test('groups the way git status reports, and keys every row once', () => {
    const listing = listingFromGitStatus(
      gitStatusFromResponse({
        repo: { toplevel: '/r', branch: 'main', head: 'abc' },
        truncated: false,
        files: [
          { path: 'src/lib/a.ts', status: 'modified', staged: false, unstaged: true, added: 1 },
          { path: 'src/lib/b.ts', status: 'added', staged: true, unstaged: false, added: 3 },
          { path: 'src/lib/c.ts', status: 'modified', staged: true, unstaged: true, added: 2 },
          { path: 'README.md', status: 'untracked', staged: false, unstaged: true, added: 2 },
          { path: 'merge.txt', status: 'conflicted', staged: false, unstaged: true },
        ],
      })
    );
    const groups = groupChanges(listing.changes, true);
    // Conflicts first, untracked last; a partly staged file is still unstaged work.
    expect(groups.map((group) => [group.id, group.files.map((file) => file.path)])).toEqual([
      ['conflicts', ['merge.txt']],
      ['staged', ['src/lib/b.ts']],
      ['unstaged', ['src/lib/a.ts', 'src/lib/c.ts']],
      ['untracked', ['README.md']],
    ]);
    const input = { collapsed: new Set<string>(), expanded: new Set<string>(), pages: new Map() };
    const rows = groupedChangeTreeRows(
      groups.map((group) => ({ group, tree: buildChangeTree(group.files) })),
      input
    );
    expect(rows.map((row) => row.type)).toEqual([
      'group',
      'treeFile',
      'group',
      'dir',
      'treeFile',
      'group',
      'dir',
      'treeFile',
      'treeFile',
      'group',
      'treeFile',
    ]);
    // `src/lib` sits in two groups: two rows, two keys, one path to collapse.
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    expect(rows.filter((row) => row.type === 'dir').map((row) => row.path)).toEqual([
      'src/lib',
      'src/lib',
    ]);
    // A listing without index state has no staged/unstaged split.
    expect(groupChanges(listing.changes, false).map((group) => group.id)).toEqual([
      'conflicts',
      'changed',
      'untracked',
    ]);
    // One group draws no heading at all.
    const one = groupChanges(listing.changes.slice(0, 1), true);
    const plain = groupedChangeTreeRows(
      one.map((group) => ({ group, tree: buildChangeTree(group.files) })),
      input
    );
    expect(plain.map((row) => row.type)).toEqual(['dir', 'treeFile']);
  });

  test('a pane outside a checkout is "not a git repository", not "no changes"', () => {
    const listing = listingFromGitStatus(
      gitStatusFromResponse({ repo: null, truncated: false, files: [] })
    );
    expect(listing.reason).toBe('not_a_repository');
  });
});

describe('gatewaySupportsPaneVcsFiles', () => {
  test('is the capability, and nothing else', () => {
    expect(gatewaySupportsPaneVcsFiles(['git_diff', 'pane_vcs_files'])).toBe(true);
    expect(gatewaySupportsPaneVcsFiles(['agent_vcs_files', 'git_diff'])).toBe(false);
    expect(gatewaySupportsPaneVcsFiles(undefined)).toBe(false);
  });
});

describe('the repository line', () => {
  test('…/vcs/files carries `repo` when the gateway has it, and nothing when it does not', () => {
    const withRepo = parseAgentVcsFiles({
      files: [],
      mode: 'working',
      truncated: false,
      repo: {
        branch: 'main',
        head: 'abc1234def',
        detached: false,
        upstream: 'origin/main',
        ahead: 3,
        behind: 1,
      },
    });
    expect(withRepo?.repo).toEqual({
      branch: 'main',
      head: 'abc1234def',
      detached: false,
      upstream: 'origin/main',
      ahead: 3,
      behind: 1,
    });
    expect(parseAgentVcsFiles({ files: [], mode: 'working' })?.repo).toBeUndefined();
    expect(parseAgentVcsFiles({ files: [], repo: null })?.repo).toBeUndefined();
    // An agent's eager route reads the same object when it is there.
    expect(parseAgentVcsDiff({ files: [], repo: { branch: 'x', head: 'h' } }).repo?.branch).toBe(
      'x'
    );
    expect(parseAgentVcsDiff([]).repo).toBeUndefined();
  });

  test('an agent listing passes `repo` through, and an old gateway has none', async () => {
    const calls: Call[] = [];
    const lazy = agentChangesApi(
      { sessionId: 's', asid: 'a', filesApi: true },
      agentClient({ ...FILES, repo: REPO }, calls)
    );
    expect((await lazy.listing('working')).repo).toEqual(REPO);
    const old = agentChangesApi(
      { sessionId: 's', asid: 'a', filesApi: true },
      agentClient(FILES, calls)
    );
    expect((await old.listing('working')).repo).toBeUndefined();
    const eager = agentChangesApi(
      { sessionId: 's', asid: 'a', filesApi: false },
      agentClient(FILES, calls)
    );
    expect((await eager.listing('working')).repo).toBeUndefined();
    // No second request for an agent session: there is no git/status to ask.
    expect(calls.map((call) => call[0])).toEqual(['files', 'files', 'diff']);
  });

  test('a pane whose …/vcs/files lacks `repo` reads it from git/status, once', async () => {
    const calls: Call[] = [];
    const api = paneChangesApi(
      { sessionId: 's', paneId: '%1', vcsFiles: true },
      paneClient(FILES, calls)
    );
    const listing = await api.listing('working');
    expect(listing.source).toBe('lazy');
    expect(listing.repo).toEqual({
      branch: 'main',
      head: 'abc',
      detached: false,
      upstream: null,
      ahead: null,
      behind: null,
    });
    expect(calls.map((call) => call[0])).toEqual(['files', 'status']);
  });

  test('the git/status fallback is no branch line when it fails, and not asked outside a repository', async () => {
    const calls: Call[] = [];
    const failing: PaneChangesClient = {
      ...paneClient(FILES, calls),
      status: async () => {
        calls.push(['status']);
        throw new Error('HTTP 500');
      },
    };
    const api = paneChangesApi({ sessionId: 's', paneId: '%1', vcsFiles: true }, failing);
    const listing = await api.listing('working');
    expect(listing.repo).toBeUndefined();
    expect(listing.changes).toHaveLength(2);

    calls.length = 0;
    const outside = paneChangesApi(
      { sessionId: 's', paneId: '%1', vcsFiles: true },
      paneClient(
        { files: [], mode: 'working', truncated: false, reason: 'not_a_repository' },
        calls
      )
    );
    expect((await outside.listing('working')).repo).toBeUndefined();
    expect(calls.map((call) => call[0])).toEqual(['files']);
  });

  test("an old pane gateway's git/status listing carries the branch itself", () => {
    const listing = listingFromGitStatus(
      gitStatusFromResponse({
        repo: {
          toplevel: '/r',
          branch: 'dev',
          head: 'abc',
          upstream: 'origin/dev',
          ahead: 0,
          behind: 4,
        },
        truncated: false,
        files: [],
      })
    );
    expect(listing.repo?.branch).toBe('dev');
    expect(repoLine(listing.repo)).toMatchObject({ kind: 'branch', sync: '↓4', upstream: null });
  });

  test('says the branch, ahead and behind without zeros, and an upstream only when unusual', () => {
    expect(repoLine(REPO)).toEqual({
      kind: 'branch',
      branch: 'feat/multi-harness',
      sync: '↑2',
      upstream: null,
      ahead: 2,
      behind: 0,
    });
    expect(repoLine({ ...REPO, ahead: 2, behind: 1 })).toMatchObject({ sync: '↑2 ↓1' });
    // No upstream: `0` from `…/vcs/files`, `null` from `…/git/status`, both nothing.
    expect(
      repoLine(
        parseAgentVcsFiles({
          files: [],
          repo: {
            branch: 'feat/vcs-files-branch',
            head: '052c045',
            detached: false,
            upstream: null,
            ahead: 0,
            behind: 0,
          },
        })?.repo
      )
    ).toEqual({
      kind: 'branch',
      branch: 'feat/vcs-files-branch',
      sync: null,
      upstream: null,
      ahead: 0,
      behind: 0,
    });
    expect(repoLine({ ...REPO, ahead: null, behind: null, upstream: null })).toMatchObject({
      sync: null,
      upstream: null,
    });
    expect(repoLine({ ...REPO, upstream: 'fork/feat/multi-harness' })).toMatchObject({
      upstream: 'fork/feat/multi-harness',
    });
    expect(repoLine({ ...REPO, upstream: 'origin/main' })).toMatchObject({
      upstream: 'origin/main',
    });
  });

  test('a detached HEAD names its commit, an unborn branch says so, and nothing is no line', () => {
    expect(
      repoLine({ ...REPO, branch: null, detached: true, head: 'abc1234def567', upstream: null })
    ).toEqual({ kind: 'detached', head: 'abc1234' });
    expect(repoLine({ ...REPO, head: null, upstream: null, ahead: null, behind: null })).toEqual({
      kind: 'unborn',
      branch: 'feat/multi-harness',
    });
    // The gateway's unborn answer names no branch at all.
    const unborn = parseAgentVcsFiles({
      files: [],
      repo: { branch: null, head: null, detached: false, upstream: null, ahead: 0, behind: 0 },
    })?.repo;
    expect(repoLine(unborn)).toEqual({ kind: 'unborn', branch: null });
    expect(repoLine(undefined)).toBeNull();
  });
});

test('discard all visits only confirmed paths once and stops after an ambiguous failure', async () => {
  const calls: string[] = [];
  const changes = [
    { path: 'tracked' },
    { path: 'tracked' },
    { path: 'new-file' },
    { path: 'later' },
  ];
  await expect(
    discardListedChanges(changes, async (path) => {
      calls.push(path);
      if (path === 'new-file') throw new Error('connection lost');
    })
  ).rejects.toThrow('connection lost');
  expect(calls).toEqual(['tracked', 'new-file']);
  calls.length = 0;
  await discardListedChanges(changes, async (path) => {
    calls.push(path);
  });
  expect(calls).toEqual(['tracked', 'new-file', 'later']);
});
