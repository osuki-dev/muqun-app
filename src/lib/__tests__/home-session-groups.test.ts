import { expect, test } from 'bun:test';
import { groupHomeSessions } from '../home-session-groups';
import type { HomeContinueEntry } from '../home-continue';

const session = (serverId: string, asid: string, directory: string): HomeContinueEntry => ({
  key: JSON.stringify([serverId, asid]),
  title: asid,
  atMs: 1,
  destination: {
    type: 'agent-session',
    target: {
      kind: 'agent-session',
      serverId,
      sessionId: 'workspace',
      asid,
      agentId: 'codex',
      directory,
    },
  },
});

test('projects use Gateway roots without merging same paths on different computers or duplicating sessions', () => {
  const first = session('a', 'root', '/work/project/src');
  const second = session('a', 'other', '/work/project');
  const remote = session('b', 'root', '/work/project');
  const groups = groupHomeSessions([first, second, first, remote], {
    a: {
      serverId: 'a',
      sessionId: 'workspace',
      observedAtMs: 1,
      sessions: [
        {
          asid: 'root',
          agentId: 'codex',
          title: 'Root',
          directory: '/work/project/src',
          projectRoot: '/work/project',
          branch: 'main',
          status: 'busy',
          updatedMs: 1,
        },
      ],
    },
  });
  expect(
    groups.map((group) => [
      group.serverId,
      group.directory,
      group.entries.map((entry) => entry.title),
    ])
  ).toEqual([
    ['a', '/work/project', ['root', 'other']],
    ['b', '/work/project', ['root']],
  ]);
  expect(groups[0]?.branch).toBe('main');
});
