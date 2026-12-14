import { expect, test } from 'bun:test';
import {
  buildSessionMentionToken,
  orderMentionAgents,
  orderMentionSessions,
  parseSessionHandoffLink,
  resolveComposerHandoff,
  shortenHandoffPath,
  splitHandoffContext,
  summarizeMentionAgentQuota,
  taskMentions,
  type MentionAgent,
  type MentionComputer,
  type MentionSession,
} from '../composer-mentions';

const offered: MentionComputer[] = [
  { serverId: 'local-id', name: 'local', current: true, reachable: true },
  { serverId: 'remote-id', name: 'mini', current: false, reachable: true },
];

test('computer references resolve by identity even when the peer was renamed', () => {
  expect(
    taskMentions('@local inspect @mini', offered, [{ serverId: 'remote-id', name: 'studio' }])
  ).toEqual(['self', 'studio']);
});

test('a replacement computer with the same name cannot inherit a reference', () => {
  expect(
    taskMentions('@mini inspect', offered, [{ serverId: 'replacement', name: 'mini' }])
  ).toBeNull();
});

test('a missing peer refuses the whole request instead of dropping one reference', () => {
  expect(taskMentions('@local inspect @mini', offered, [])).toBeNull();
});

test('ambiguous displayed names and legacy wire names cannot pick a destination', () => {
  const peers = [{ serverId: 'remote-id', name: 'mini' }];
  expect(
    taskMentions('@mini inspect', [...offered, { ...offered[1]!, serverId: 'other' }], peers)
  ).toBeNull();
  expect(
    taskMentions('@mini inspect', offered, [...peers, { serverId: 'other', name: 'MINI' }])
  ).toBeNull();
  expect(
    taskMentions('@mini inspect', offered, [{ serverId: 'remote-id', name: 'self' }])
  ).toBeNull();
});

test('too many named computers cannot be silently truncated', () => {
  const computers = Array.from({ length: 9 }, (_, index) => ({
    serverId: `id-${index}`,
    name: `computer-${index}`,
    reachable: true,
    current: false,
  }));
  expect(
    taskMentions(computers.map(({ name }) => `@${name}`).join(' '), computers, computers)
  ).toBeNull();
});

test('file mentions and ordinary text need no computer resolution', () => {
  expect(taskMentions('Read @src/mini.ts', offered, [])).toEqual([]);
  expect(taskMentions('inspect the project', offered, [])).toEqual([]);
});

test('agent and session mentions order same-directory first and resolve handoff targets cleanly', () => {
  const agents: MentionAgent[] = [
    { id: 'codex', name: 'Codex', current: false },
    { id: 'claude', name: 'Claude Code', current: true },
  ];
  expect(orderMentionAgents(agents, '').map((a) => a.id)).toEqual(['codex']);
  expect(orderMentionAgents(agents, 'clau').map((a) => a.id)).toEqual(['claude']);

  const taken = new Set<string>();
  const t1 = buildSessionMentionToken('Fix auth flow', 'asid-111111', taken);
  taken.add(t1.toLowerCase());
  const t2 = buildSessionMentionToken('Fix auth flow', 'asid-222222', taken);
  expect(t1).toBe('Fix-auth-flow');
  expect(t2).toBe('Fix-auth-flow-asid22');

  const sessions: MentionSession[] = [
    {
      asid: 'asid-older-same',
      token: t1,
      title: 'Fix auth flow',
      agentId: 'codex',
      directory: '/work/repo',
      sameDirectory: true,
      updatedMs: 10,
    },
    {
      asid: 'asid-newer-other',
      token: t2,
      title: 'Fix auth flow',
      agentId: 'claude',
      directory: '/work/other',
      sameDirectory: false,
      updatedMs: 500,
    },
  ];
  expect(orderMentionSessions(sessions, '').map((s) => s.asid)).toEqual([
    'asid-older-same',
    'asid-newer-other',
  ]);

  expect(resolveComposerHandoff('@codex implement rotation lock', agents, sessions)).toEqual({
    kind: 'agent',
    agentId: 'codex',
    text: 'implement rotation lock',
  });
  expect(resolveComposerHandoff(`@${t1} add unit tests`, agents, sessions)).toEqual({
    kind: 'session',
    asid: 'asid-older-same',
    text: 'add unit tests',
  });
  expect(resolveComposerHandoff('@codex', agents, sessions)).toEqual({
    kind: 'agent',
    agentId: 'codex',
    text: 'Continue working from the previous session context.',
  });
});

test('parseSessionHandoffLink extracts summary and target session id', () => {
  const parsed = parseSessionHandoffLink(
    'Session handoff',
    'Switched to **@codex**: implement rotation lock\n\n[Open session](muqun-session://ses-99)'
  );
  expect(parsed).toEqual({
    summary: 'Switched to **@codex**: implement rotation lock',
    targetAsid: 'ses-99',
  });
});

test('summarizeMentionAgentQuota filters unavailable or exhausted agents and reports min remaining percent or credits', () => {
  expect(summarizeMentionAgentQuota(undefined)).toEqual({
    usable: true,
    remainingPercent: null,
    creditsLabel: null,
  });
  expect(
    summarizeMentionAgentQuota({
      status: 'unavailable',
      ordinary_usage_allowed: null,
      limits: [],
    })
  ).toEqual({
    usable: false,
    remainingPercent: null,
    creditsLabel: null,
  });
  expect(
    summarizeMentionAgentQuota({
      status: 'available',
      ordinary_usage_allowed: true,
      limits: [
        {
          windows: [
            { unit: 'percent', remaining: 82, used: 18 },
            { unit: 'percent', remaining: null, used: 65 },
          ],
        },
      ],
    })
  ).toEqual({
    usable: true,
    remainingPercent: 35,
    creditsLabel: null,
  });
  expect(
    summarizeMentionAgentQuota({
      status: 'available',
      ordinary_usage_allowed: true,
      limits: [
        {
          windows: [],
          credits: { unlimited: false, balance: '42.50', currency: 'CNY' },
        },
      ],
    })
  ).toEqual({
    usable: true,
    remainingPercent: null,
    creditsLabel: '¥42.50',
  });
  expect(
    summarizeMentionAgentQuota({
      status: 'available',
      ordinary_usage_allowed: true,
      limits: [{ windows: [{ unit: 'percent', remaining: 0, used: 100 }] }],
    }).usable
  ).toBe(false);
});

test('orderMentionSessions preserves full inventory past 30 items for tab pagination and search', () => {
  const many: MentionSession[] = Array.from({ length: 45 }, (_, idx) => ({
    asid: `asid-${idx + 1}`,
    token: `task-${idx + 1}`,
    title: `Feature work ${idx + 1}`,
    agentId: idx % 2 === 0 ? 'codex' : 'claude',
    sameDirectory: idx < 5,
    updatedMs: 1000 - idx,
  }));
  const all = orderMentionSessions(many, '');
  expect(all).toHaveLength(45);
  expect(all[0]?.asid).toBe('asid-1');
  expect(all[44]?.asid).toBe('asid-45');

  const searched = orderMentionSessions(many, 'Feature work 42');
  expect(searched).toHaveLength(1);
  expect(searched[0]?.asid).toBe('asid-42');
});

test('splitHandoffContext parses both legacy inline files and enriched diff stats', () => {
  const legacy =
    '去验证一下这个最新的改动？ 只是验证\n\n<handoff_context>\n' +
    'Source session: 系统账务插件 [2ec5faa7-6528-4dad-afa8-96c757388a11] (agent: claude)\n' +
    'Working directory: /home/ryu/Work/osuki\n' +
    'Referenced files: /home/ryu/Work/osuki/.git/fizzyx/cards/982.md, /home/ryu/Work/osuki/.git/fizzyx/worktrees/feature-982-erp-close/plugins/aftersale/usecase.ts\n' +
    'Recent conversation:\n' +
    '- User: 检查售后关闭逻辑\n' +
    '- Assistant: 已更新并发单测\n' +
    '  补充第二行说明\n' +
    '</handoff_context>';

  const parsedLegacy = splitHandoffContext(legacy);
  expect(parsedLegacy).not.toBeNull();
  expect(parsedLegacy?.userText).toBe('去验证一下这个最新的改动？ 只是验证');
  expect(parsedLegacy?.context.sourceTitle).toBe('系统账务插件');
  expect(parsedLegacy?.context.sourceAsid).toBe('2ec5faa7-6528-4dad-afa8-96c757388a11');
  expect(parsedLegacy?.context.sourceAgentId).toBe('claude');
  expect(parsedLegacy?.context.referencedFiles).toHaveLength(2);
  expect(parsedLegacy?.context.turns).toEqual([
    { role: 'user', text: '检查售后关闭逻辑' },
    { role: 'assistant', text: '已更新并发单测\n补充第二行说明' },
  ]);
  expect(
    shortenHandoffPath(
      parsedLegacy!.context.referencedFiles[1]!,
      parsedLegacy!.context.workingDirectory
    )
  ).toEqual({
    basename: 'usecase.ts',
    dir: 'feature-982-erp-close/plugins/aftersale',
  });

  const enriched =
    'Please verify rotation\n\n<handoff_context>\n' +
    'Source session: Auth service [ses-1] (agent: codex)\n' +
    'Working directory: /work/repo\n' +
    'Git branch: feat/auth\n' +
    'Changed files:\n' +
    '- src/rotation.rs (+24 -8)\n' +
    '- src/config.rs (modified)\n' +
    'Referenced files:\n' +
    '- docs/spec.md\n' +
    'Recent conversation:\n' +
    '- User: Lock token refresh\n' +
    '</handoff_context>';

  const parsedEnriched = splitHandoffContext(enriched);
  expect(parsedEnriched?.userText).toBe('Please verify rotation');
  expect(parsedEnriched?.context.gitBranch).toBe('feat/auth');
  expect(parsedEnriched?.context.changedFiles).toEqual([
    { path: 'src/rotation.rs', additions: 24, deletions: 8 },
    { path: 'src/config.rs' },
  ]);
  expect(parsedEnriched?.context.referencedFiles).toEqual(['docs/spec.md']);
});
