import { describe, expect, test } from 'bun:test';
import type { TimelineItem, ToolPart } from '../agent-protocol';
import {
  extractTouchedComputers,
  filterCandidateComputers,
  isRemoteImagePath,
  isRootedHostPath,
  pathFamily,
  probeTouchedComputers,
  resolvesInPlace,
  sameTouchedComputerSignals,
  extractTouchedComputerSignals,
  type PairedComputer,
} from '../touched-computers';

const PAIRED: PairedComputer[] = [
  { serverId: 'srv-linux', label: 'desk' },
  { serverId: 'srv-mac', label: 'mini' },
  { serverId: 'srv-win', label: 'gaming' },
  { serverId: 'srv-spare', label: 'spare' },
];

function toolItem(
  id: string,
  name: string,
  input: Record<string, unknown>,
  output?: unknown,
  extra: Partial<ToolPart> = {}
): TimelineItem {
  return {
    id,
    message_id: `msg_${id}`,
    role: 'assistant',
    ordinal: 0,
    seq: 1,
    updated_ms: 1000,
    part: {
      type: 'tool',
      id: `call_${id}`,
      name,
      input,
      output,
      content: [],
      metadata: {},
      state: 'completed',
      ...extra,
    },
  };
}

function textItem(id: string, role: 'user' | 'assistant', text: string): TimelineItem {
  return {
    id,
    message_id: `msg_${id}`,
    role,
    ordinal: 0,
    seq: 1,
    updated_ms: 1000,
    part: { type: 'text', text },
  };
}

describe('extractTouchedComputers', () => {
  test('extracts paired serverIds in most-recent-first order from Muqun tools and user mentions, excluding current', () => {
    const items: TimelineItem[] = [
      textItem('u1', 'user', 'Compare @gaming with @desk and @unknown'),
      toolItem(
        't1',
        'mcp__muqun__fleet_list',
        {},
        {
          machines: [
            { machineId: 'srv-linux', label: 'desk', os: 'linux', online: true },
            { machineId: 'srv-mac', label: 'mini', os: 'macos', online: true },
            { machineId: 'srv-win', label: 'gaming', os: 'windows', online: true },
            { machineId: 'srv-spare', label: 'spare', os: 'linux', online: true },
          ],
        }
      ),
      toolItem(
        't2',
        'mcp__muqun__exec_run',
        { machine: 'mini', command: 'ls' },
        { task_id: 'task1', state: 'done', server_id: 'srv-mac' }
      ),
      toolItem(
        't3',
        'mcp__muqun__git_sync',
        { direction: 'push', machine: 'desk', local_cwd: '~/a', remote_cwd: '~/b' },
        { state: 'done', server_id: 'srv-linux' }
      ),
      toolItem(
        't4',
        'mcp__muqun__tasks_delegate',
        { machine: 'gaming', goal: 'run tests' },
        {
          task_id: 'task2',
          state: 'working',
          binding: { peer_name: 'gaming', peer_server_id: 'srv-win' },
        }
      ),
      toolItem(
        't5',
        'mcp__muqun__files_present',
        { machine: 'mini', path: '/Users/ryu/shot.png' },
        {
          state: 'done',
          server_id: 'srv-mac',
          files: [
            {
              id: 'f1',
              path: '/Users/ryu/shot.png',
              name: 'shot.png',
              mime: 'image/png',
              kind: 'image',
              size: 120,
              modified_unix_ms: 0,
              previewable: true,
            },
          ],
        }
      ),
    ];

    const result = extractTouchedComputers({
      items,
      paired: PAIRED,
      currentServerId: 'srv-linux',
    });

    // Most recent first: mini (files.present) -> gaming (tasks.delegate); desk excluded (current); spare never touched!
    expect(result.serverIds).toEqual(['srv-mac', 'srv-win']);
    expect(result.families.get('srv-mac')).toBe('mac');
    expect(result.families.get('srv-win')).toBe('windows');
    expect(result.families.get('srv-spare')).toBe('linux');
  });

  test('ignores assistant prose @mentions, unpaired machines, and ambiguous labels', () => {
    const duplicateLabels: PairedComputer[] = [
      { serverId: 'srv-1', label: 'work' },
      { serverId: 'srv-2', label: 'work' },
      { serverId: 'srv-mac', label: 'mini' },
    ];
    const items: TimelineItem[] = [
      textItem('a1', 'assistant', 'Try checking @mini or @work for the file.'),
      toolItem(
        't1',
        'mcp__muqun__files_transfer',
        { direction: 'pull', machine: 'work', local_path: '/a', remote_path: '/b' },
        { state: 'done' }
      ),
      toolItem(
        't2',
        'mcp__muqun__exec_run',
        { machine: 'unpaired-box', command: 'echo hi' },
        { state: 'done', server_id: 'srv-unpaired' }
      ),
    ];

    const result = extractTouchedComputers({
      items,
      paired: duplicateLabels,
      currentServerId: 'srv-linux',
    });

    expect(result.serverIds).toEqual([]);
  });

  test('reads tool_group children (surfaced and expandedGroups) and Code Mode execute child calls', () => {
    const innerTool = toolItem(
      'inner',
      'mcp_muqun_files_transfer',
      { direction: 'pull', machine: 'mini', local_path: '/a', remote_path: '/b' },
      { state: 'done' }
    );
    const codeMode = toolItem(
      'cm',
      'execute',
      { code: 'await tools.muqun_exec_run({ machine: "gaming", command: "dir" })' },
      'ok',
      {
        metadata: {
          toolCalls: [
            {
              tool: 'muqun_exec_run',
              status: 'completed',
              input: { machine: 'gaming', command: 'dir' },
            },
          ],
        },
      }
    );
    const groupItem: TimelineItem = {
      id: 'grp1',
      message_id: 'msg_grp1',
      role: 'assistant',
      ordinal: 0,
      seq: 1,
      updated_ms: 1000,
      part: {
        type: 'tool_group',
        group_id: 'g1',
        first_item_id: 'inner',
        last_item_id: 'inner',
        calls: 1,
        thoughts: 0,
        item_count: 1,
        failed: 0,
      },
    };

    const result = extractTouchedComputers({
      items: [codeMode, groupItem],
      expandedGroups: { g1: [innerTool] },
      paired: PAIRED,
      currentServerId: 'srv-linux',
    });

    expect(result.serverIds).toEqual(['srv-mac', 'srv-win']);
  });

  test('signal comparison stays stable when assistant prose streams', () => {
    const tool = toolItem(
      't1',
      'mcp__muqun__exec_run',
      { machine: 'mini', command: 'ls' },
      { state: 'done', server_id: 'srv-mac' }
    );
    const s1 = extractTouchedComputerSignals([tool, textItem('a1', 'assistant', 'Working')]);
    const s2 = extractTouchedComputerSignals([
      tool,
      textItem('a1', 'assistant', 'Working on @spare now...'),
    ]);
    expect(sameTouchedComputerSignals(s1, s2)).toBe(true);
  });
});

describe('path family filtering, in-place verification, and remote image guards', () => {
  test('filters candidates by known OS family and refuses relative paths', () => {
    const families = new Map([
      ['srv-mac', 'mac' as const],
      ['srv-linux', 'linux' as const],
      ['srv-win', 'windows' as const],
    ]);
    expect(pathFamily('/Users/ryu/shot.png')).toBe('mac');
    expect(pathFamily('/home/ryu/shot.png')).toBe('linux');
    expect(pathFamily('C:\\Users\\ryu\\shot.png')).toBe('windows');
    expect(pathFamily('/tmp/shared.txt')).toBeNull();

    expect(
      filterCandidateComputers(
        '/Users/ryu/notes.md',
        ['srv-linux', 'srv-mac'],
        ['srv-linux', 'srv-mac', 'srv-win', 'srv-spare'],
        families
      )
    ).toEqual({
      touched: ['srv-mac'],
      others: ['srv-spare'],
    });

    expect(isRootedHostPath('relative/notes.md')).toBe(false);
    expect(isRootedHostPath('//evil/share')).toBe(false);
    expect(
      filterCandidateComputers('relative/notes.md', ['srv-mac'], ['srv-mac', 'srv-spare'], families)
    ).toEqual({ touched: [], others: [] });
  });

  test('resolvesInPlace blocks symlink escapes and traversal while allowing home and /private canonicalization', () => {
    expect(resolvesInPlace('/Users/ryu/shot.png', '/Users/ryu/shot.png')).toBe(true);
    expect(resolvesInPlace('~/Pictures/shot.png', '/Users/ryu/Pictures/shot.png')).toBe(true);
    expect(resolvesInPlace('/tmp/shot.png', '/private/tmp/shot.png')).toBe(true);
    expect(resolvesInPlace('/Users/ryu/shot.png', '/etc/passwd')).toBe(false);
    expect(resolvesInPlace('/Users/ryu/../etc/passwd', '/etc/passwd')).toBe(false);
    expect(resolvesInPlace('//evil/shot.png', '//evil/shot.png')).toBe(false);
  });

  test('isRemoteImagePath allows rooted image extensions and rejects non-images, /api, and traversal', () => {
    expect(isRemoteImagePath('/Users/ryu/shot.png')).toBe(true);
    expect(isRemoteImagePath('~/out/chart.WEBP')).toBe(true);
    expect(isRemoteImagePath('/Users/ryu/notes.md')).toBe(false);
    expect(isRemoteImagePath('/api/agent-images/abc/original')).toBe(false);
    expect(isRemoteImagePath('relative/shot.png')).toBe(false);
    expect(isRemoteImagePath('/Users/ryu/../secret.png')).toBe(false);
    expect(isRemoteImagePath('//evil/shot.png')).toBe(false);
  });
});

describe('probeTouchedComputers', () => {
  test('probes ONLY touched paired computers sequentially and separates untouched paired computers', async () => {
    const probed: string[] = [];
    const result = await probeTouchedComputers({
      path: '/tmp/report.txt',
      touched: ['srv-mac', 'srv-win', 'srv-unpaired'],
      paired: ['srv-mac', 'srv-win', 'srv-spare'],
      signal: new AbortController().signal,
      probe: async (path, serverId) => {
        probed.push(serverId);
        if (serverId === 'srv-mac') throw new Error('File unavailable (HTTP 404)');
        return { path, serverId };
      },
      verifyResolvedPath: (asset) => asset.path,
    });

    expect(probed).toEqual(['srv-mac', 'srv-win']);
    expect(result.probed).toEqual(['srv-mac', 'srv-win']);
    expect(result.matches).toEqual([
      { serverId: 'srv-win', asset: { path: '/tmp/report.txt', serverId: 'srv-win' } },
    ]);
    expect(result.others).toEqual(['srv-spare']);
    expect(result.retryable).toBe(false);
  });

  test('bounds hung probes with timeout and rejects symlink escapes outside reference path', async () => {
    const probed: string[] = [];
    const result = await probeTouchedComputers({
      path: '/Users/ryu/shot.png',
      touched: ['srv-slow', 'srv-escape', 'srv-good'],
      paired: ['srv-slow', 'srv-escape', 'srv-good'],
      signal: new AbortController().signal,
      timeoutMs: 25,
      probe: async (_path, serverId, probeSignal) => {
        probed.push(serverId);
        if (serverId === 'srv-slow') {
          return await new Promise<{ path: string }>((_resolve, reject) => {
            probeSignal.addEventListener('abort', () => reject(new Error('aborted')), {
              once: true,
            });
          });
        }
        if (serverId === 'srv-escape') return { path: '/etc/passwd' };
        return { path: '/Users/ryu/shot.png' };
      },
      verifyResolvedPath: (asset) => asset.path,
    });

    expect(probed).toEqual(['srv-slow', 'srv-escape', 'srv-good']);
    expect(result.retryable).toBe(true);
    expect(result.matches).toEqual([
      { serverId: 'srv-good', asset: { path: '/Users/ryu/shot.png' } },
    ]);
  });

  test('honors caller abort and scope cancellation immediately', async () => {
    const controller = new AbortController();
    let scope = 'a';
    await expect(
      probeTouchedComputers({
        path: '/tmp/report.txt',
        touched: ['srv-mac', 'srv-win'],
        paired: ['srv-mac', 'srv-win'],
        signal: controller.signal,
        checkScope: () => {
          if (scope !== 'a') throw new Error('Operation cancelled');
        },
        probe: async () => {
          scope = 'b';
          return { path: '/tmp/report.txt' };
        },
      })
    ).rejects.toThrow('Operation cancelled');

    controller.abort();
    await expect(
      probeTouchedComputers({
        path: '/tmp/report.txt',
        touched: ['srv-mac'],
        paired: ['srv-mac'],
        signal: controller.signal,
        probe: async () => ({ path: '/tmp/report.txt' }),
      })
    ).rejects.toThrow('Operation cancelled');
  });
});
