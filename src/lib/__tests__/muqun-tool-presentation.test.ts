import { describe, expect, test } from 'bun:test';
import type { TimelineItem, ToolPart } from '../agent-protocol';
import { muqunToolPresentation } from '../muqun-tool-presentation';
import { withoutTaskPlumbing } from '../task-plumbing';
import { executeToolCalls } from '../agent-tool-output';
import { sessionActivity } from '../stage-overlay';
import { muqunOperation } from '../internal-muqun-tools';

function call(name: string, output: unknown, extra: Partial<ToolPart> = {}): ToolPart {
  return {
    type: 'tool',
    id: 'call',
    name: `muqun:${name}`,
    input: {},
    output,
    content: [],
    metadata: {},
    state: 'completed',
    ...extra,
  };
}

describe('Muqun MCP result snapshots', () => {
  test('qualified operation identities support provider encodings without claiming other tools', () => {
    for (const operation of [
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
    ] as const) {
      for (const prefix of [
        'muqun:',
        'muqun_',
        'muqun__',
        'muqun.',
        'mcp_muqun_',
        'mcp__muqun__',
      ]) {
        expect(muqunOperation(`${prefix}${operation}`)).toBe(operation);
        expect(muqunOperation(`${prefix}${operation.replace('.', '_')}`)).toBe(operation);
      }
      for (const name of [
        operation,
        `other:${operation}`,
        `mcp_other_${operation}`,
        `mcp__other__${operation}`,
      ]) {
        expect(muqunOperation(name)).toBeUndefined();
      }
    }
    for (const name of [
      'muqun:exec.runner',
      'muqun_exec_run_extra',
      'mcp_muqun_exec_run_extra',
      'mcp__muqun__tasks.waiting',
      'other_muqun_exec_run',
    ]) {
      expect(muqunOperation(name)).toBeUndefined();
    }
  });

  test('provider-qualified MCP lifecycle rows survive transcript and activity projection', () => {
    for (const name of [
      'muqun:exec.run',
      'muqun_exec_run',
      'muqun__exec.run',
      'muqun.exec.run',
      'mcp_muqun_exec_run',
      'mcp__muqun__exec.run',
      'mcp__muqun__exec_run',
    ]) {
      for (const state of ['running', 'completed', 'failed'] as const) {
        const part = call(
          'exec.run',
          { state: state === 'running' ? 'working' : state === 'failed' ? 'failed' : 'done' },
          { name, state, input: { command: 'bun run build' } }
        );
        const item: TimelineItem = {
          id: 'item',
          message_id: 'message',
          role: 'assistant',
          ordinal: 0,
          seq: 1,
          updated_ms: 1000,
          part,
        };
        expect(withoutTaskPlumbing(item)).toBe(item);
        expect(sessionActivity([item])?.atMs).toBe(1000);
        expect(muqunToolPresentation(part)?.status).toBe(
          state === 'running' ? 'calling' : state === 'failed' ? 'failed' : 'done'
        );
      }
    }
  });

  test('Code Mode retains Muqun child calls and wrapper output, including failures', () => {
    const metadata = {
      toolCalls: [
        { tool: 'muqun_exec_run', status: 'running', input: { command: 'bun run build' } },
        { tool: 'muqun_tasks_wait', status: 'error', input: { task_id: 't1' } },
        { tool: 'other_task', status: 'completed' },
      ],
    };
    const part = call('exec.run', 'Build failed', {
      name: 'execute',
      input: { code: 'return await tools.muqun_exec_run({command:"bun run build"});' },
      metadata,
    });
    const item: TimelineItem = {
      id: 'wrapper',
      message_id: 'message',
      role: 'assistant',
      ordinal: 0,
      seq: 1,
      updated_ms: 1000,
      part,
    };
    expect(withoutTaskPlumbing(item)).toBe(item);
    expect(executeToolCalls(metadata).map(({ name, status }) => ({ name, status }))).toEqual([
      { name: 'muqun_exec_run', status: 'running' },
      { name: 'muqun_tasks_wait', status: 'error' },
      { name: 'other_task', status: 'completed' },
    ]);
  });

  test.each([
    ['exec.run', { task_id: 't1', state: 'working', stdout_tail: 'building' }, 'started'],
    [
      'tasks.delegate',
      { task_id: 't1', state: 'working', goal: 'Build', binding: { peer_name: 'mini' } },
      'started',
    ],
    ['tasks.wait', { task_id: 't1', state: 'working', stdout_tail: 'building' }, 'working'],
    [
      'tasks.read',
      { your_task: { task_id: 't1', state: 'waiting', summary: 'Needs approval' } },
      'waiting',
    ],
    ['tasks.cancel', { task_id: 't1', state: 'cancelled', exit_code: 130 }, 'cancelled'],
    ['tasks.complete', { task_id: 't1', state: 'done', summary: 'Built' }, 'done'],
    ['fleet.list', { machines: [{ machineId: 'm1', label: 'mini', online: true }] }, 'returned'],
    [
      'fleet.describe',
      {
        machineId: 'm1',
        label: 'mini',
        gatewayVersion: '4.0.0',
        agents: [{ id: 'codex', version: '1.0' }],
      },
      'returned',
    ],
  ] as const)('%s uses its returned state, not invocation completion', (name, result, status) => {
    const presented = muqunToolPresentation(
      call(name, { content: [{ type: 'text', text: JSON.stringify(result) }] })
    );
    expect(presented?.status).toBe(status);
  });

  test('MCP error envelopes and command failures remain failures', () => {
    expect(
      muqunToolPresentation(
        call('exec.run', { isError: true, content: [{ type: 'text', text: 'Permission denied' }] })
      )?.error
    ).toBe('Permission denied');
    expect(
      muqunToolPresentation(call('exec.run', { task_id: 't1', state: 'done', exit_code: 1 }))
        ?.status
    ).toBe('failed');
    expect(
      muqunToolPresentation(
        call('exec.run', { error: 'unauthorized', message: 'Link this computer again' })
      )?.error
    ).toBe('Link this computer again');
  });

  test('only an unfinished invocation is live', () => {
    expect(muqunToolPresentation(call('exec.run', undefined, { state: 'running' }))?.status).toBe(
      'calling'
    );
    expect(
      muqunToolPresentation(call('tasks.read', { task_id: 't1', state: 'idle_unconfirmed' }))
        ?.status
    ).toBe('unconfirmed');
    expect(
      muqunToolPresentation(call('tasks.complete', { task_id: 't1', state: 'waiting' }))?.status
    ).toBe('waiting');
  });

  test('decodes output once without repeating arguments or a command-shaped summary', () => {
    const result = muqunToolPresentation(
      call(
        'exec.run',
        JSON.stringify({ task_id: 't1', state: 'done', stdout_tail: 'one\ntwo', exit_code: 0 }),
        { input: { command: 'printf output', machine: 'mini', cwd: '~/Work' } }
      )
    );
    expect(result?.output).toBe('one\ntwo');
    expect(result?.command).toBe('printf output');
    expect(result?.machine).toBe('mini');
    expect(
      muqunToolPresentation(
        call('tasks.read', { task_id: 't1', kind: 'command', goal: 'pwd', summary: 'pwd' })
      )?.output
    ).toBeUndefined();
  });

  test('supports own-task absence and timeline pages without fabricating completion', () => {
    expect(
      muqunToolPresentation(
        call('tasks.read', { structuredContent: { your_task: null, note: 'No task assigned' } })
      )?.status
    ).toBe('unassigned');
    const page = muqunToolPresentation(
      call('tasks.read', {
        task_id: 't1',
        items: [{ role: 'assistant', type: 'text', text: 'Built' }],
        cursor: 7,
      })
    );
    expect(page?.status).toBe('returned');
    expect(page?.timelineCount).toBe(1);
    expect(page?.output).toBe('Built');
  });

  test('same-name computers keep distinct IDs and unknown reachability', () => {
    const result = muqunToolPresentation(
      call('fleet.list', {
        machines: [
          { machineId: 'm1', label: 'mini', online: true },
          { machineId: 'm2', label: 'mini', online: null },
        ],
      })
    );
    expect(result?.machines.map((machine) => machine.id)).toEqual(['m1', 'm2']);
    expect(result?.machines[1]?.online).toBeUndefined();
    expect(
      muqunToolPresentation(
        call('fleet.list', {
          machines: [{ machineId: 'm1', label: 'mini', online: false, state: 'unauthorized' }],
        })
      )?.machines[0]?.unauthorized
    ).toBe(true);
  });

  test('unrecognized, malformed, oversized and deeply nested replies remain unknown', () => {
    for (const output of [
      'not JSON',
      'x'.repeat(70_000),
      { task_id: 't1', state: 'future_state' },
      { result: { result: { result: { result: { result: { result: { state: 'done' } } } } } } },
    ]) {
      expect(muqunToolPresentation(call('exec.run', output))?.status).toBe('unknown');
    }
    expect(muqunToolPresentation(call('exec.run', {}, { name: 'other:exec.run' }))).toBeNull();
    for (const name of ['mcp__muqun__exec_run', 'mcp_muqun_exec_run', 'muqun_exec_run']) {
      expect(muqunToolPresentation(call('exec.run', { state: 'done' }, { name }))?.status).toBe(
        'done'
      );
    }
  });

  test('presents resident command names and the v0.14.1 peer, hub, skill and task-send operations', () => {
    const resident = muqunToolPresentation(
      call(
        'exec.run',
        { task_id: 't-web', state: 'working', stdout_tail: 'Local: http://localhost:3000' },
        {
          name: 'mcp_muqun_exec_run',
          input: { cwd: '~/app', command: 'bun run dev', name: 'web', machine: 'mini' },
        }
      )
    );
    expect(resident).toMatchObject({
      operation: 'exec.run',
      status: 'started',
      machine: 'mini',
      target: 'web',
      command: 'bun run dev',
      output: 'Local: http://localhost:3000',
    });

    const residentFallback = muqunToolPresentation(
      call('exec.run', undefined, {
        name: 'mcp_muqun_exec_run',
        state: 'streaming',
        input: { name: 'web' },
      })
    );
    expect(residentFallback?.command).toBe('web');
    expect(residentFallback?.target).toBeUndefined();

    expect(
      muqunToolPresentation(
        call('tasks.wait', { task_id: 't-web', state: 'working' }, { input: { name: 'web' } })
      )?.target
    ).toBe('web');
    expect(
      muqunToolPresentation(
        call('tasks.cancel', { task_id: 't-web', state: 'cancelled' }, { input: { name: 'web' } })
      )?.target
    ).toBe('web');

    const transfer = muqunToolPresentation(
      call(
        'files.transfer',
        {
          state: 'done',
          direction: 'pull',
          machine: 'mini',
          local_path: '/Users/ryu/build.ipa',
          remote_path: '~/artifacts/build.ipa',
        },
        { name: 'mcp_muqun_files_transfer' }
      )
    );
    expect(transfer).toMatchObject({
      operation: 'files.transfer',
      status: 'done',
      machine: 'mini',
      goal: '~/artifacts/build.ipa → /Users/ryu/build.ipa',
    });

    const sync = muqunToolPresentation(
      call(
        'git.sync',
        {
          state: 'done',
          direction: 'push',
          machine: 'mini',
          head_sha: 'c5bf12e799998888',
          branch: 'main',
        },
        {
          name: 'mcp_muqun_git_sync',
          input: {
            direction: 'push',
            machine: 'mini',
            local_cwd: '~/Work/app',
            remote_cwd: '~/app',
          },
        }
      )
    );
    expect(sync).toMatchObject({
      operation: 'git.sync',
      status: 'done',
      machine: 'mini',
      cwd: '~/Work/app',
      goal: '~/Work/app → ~/app',
      output: 'main @ c5bf12e79999',
    });

    const search = muqunToolPresentation(
      call(
        'hub.search_tools',
        {
          servers: [{ id: 'github', healthy: true }],
          tools: [{ server: 'github', name: 'list_prs', description: 'List PRs' }],
          total_matches: 1,
        },
        { name: 'mcp_muqun_hub_search_tools', input: { query: 'pull request' } }
      )
    );
    expect(search).toMatchObject({
      operation: 'hub.search_tools',
      status: 'returned',
      target: 'pull request',
      output: 'github/list_prs',
    });

    const hubOk = muqunToolPresentation(
      call(
        'hub.call_tool',
        {
          server: 'github',
          tool: 'list_prs',
          isError: false,
          result: { content: [{ type: 'text', text: '#42 Ready for review' }] },
        },
        { name: 'mcp_muqun_hub_call_tool', input: { server: 'github', tool: 'list_prs' } }
      )
    );
    expect(hubOk).toMatchObject({
      operation: 'hub.call_tool',
      status: 'returned',
      target: 'github/list_prs',
      output: '#42 Ready for review',
    });

    const hubFailed = muqunToolPresentation(
      call(
        'hub.call_tool',
        {
          server: 'github',
          tool: 'list_prs',
          isError: true,
          result: { isError: true, content: [{ type: 'text', text: 'API rate limit exceeded' }] },
        },
        { name: 'mcp_muqun_hub_call_tool', input: { server: 'github', tool: 'list_prs' } }
      )
    );
    expect(hubFailed).toMatchObject({
      operation: 'hub.call_tool',
      status: 'failed',
      target: 'github/list_prs',
      error: 'API rate limit exceeded',
    });

    const skill = muqunToolPresentation(
      call(
        'skills.read',
        {
          uri: 'skill://muqun/fleet-and-exec/SKILL.md',
          name: 'fleet-and-exec',
          title: 'Muqun Fleet Discovery & Command Execution',
          content: '# Playbook',
        },
        { name: 'mcp_muqun_skills_read', input: { name: 'fleet-and-exec' } }
      )
    );
    expect(skill).toMatchObject({
      operation: 'skills.read',
      status: 'returned',
      target: 'fleet-and-exec',
      output: 'Muqun Fleet Discovery & Command Execution',
    });

    const sent = muqunToolPresentation(
      call(
        'tasks.send',
        {
          task_id: 't-worker',
          state: 'working',
          goal: 'Initial review',
          binding: { peer_name: 'mini' },
        },
        {
          name: 'mcp_muqun_tasks_send',
          input: { task_id: 't-worker', message: 'Re-check the Android storage numbers' },
        }
      )
    );
    expect(sent).toMatchObject({
      operation: 'tasks.send',
      status: 'working',
      machine: 'mini',
      taskId: 't-worker',
      goal: 'Re-check the Android storage numbers',
    });
  });
});
