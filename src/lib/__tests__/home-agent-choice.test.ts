import { describe, expect, test } from 'bun:test';

import {
  emptyAgentsMirror,
  mirrorDiscovery,
  parseAgentsMirrorIndex,
  serializeAgentsMirrorIndex,
  withMirroredDiscovery,
} from '../agent-discovery';
import { parseGatewayDiscovery } from '../agent-protocol';
import {
  gatewaySupportsTerminalAgents,
  homeAgentOptions,
  resolveHomeAgent,
} from '../home-agent-choice';

const mirrored = (agents: Record<string, unknown>[]) =>
  parseAgentsMirrorIndex(
    serializeAgentsMirrorIndex(
      withMirroredDiscovery(
        emptyAgentsMirror(),
        'srv',
        mirrorDiscovery(parseGatewayDiscovery({ planes: { agents: { agents } } }), 1)
      )
    )
  ).servers.srv;

describe('gatewaySupportsTerminalAgents', () => {
  test('waits for capabilities and reflects agent_spawn / task_ledger_pane removal in v0.14.1', () => {
    expect(gatewaySupportsTerminalAgents(undefined)).toBeUndefined();
    expect(gatewaySupportsTerminalAgents(null)).toBeUndefined();
    expect(gatewaySupportsTerminalAgents(['agent_sessions', 'task_ledger'])).toBe(false);
    expect(gatewaySupportsTerminalAgents(['agent_sessions', 'agent_spawn'])).toBe(true);
    expect(gatewaySupportsTerminalAgents(['agent_sessions', 'task_ledger_pane'])).toBe(true);
  });
});

describe('resolveHomeAgent stale terminal:<kind> upgrade migration', () => {
  const discovery = mirrored([
    {
      id: 'codex',
      name: 'Codex',
      kind: 'codex',
      status: 'connected',
      enabled: true,
      ledgerDelivery: ['session'],
    },
    {
      id: 'claude',
      name: 'Claude Code',
      kind: 'claude',
      status: 'connected',
      enabled: true,
      ledgerDelivery: ['session'],
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      kind: 'opencode',
      status: 'connected',
      enabled: true,
    },
  ]);

  test('preserves transient unconfirmed terminal choice before terminalCatalogKnown on capable/unknown hosts', () => {
    const options = homeAgentOptions(discovery, undefined);
    expect(resolveHomeAgent(options, 'terminal:codex', false, undefined)).toEqual({
      key: 'terminal:codex',
      kind: 'terminal',
      agentKind: 'codex',
      name: 'Codex',
      ready: true,
      confirmed: false,
    });
    expect(resolveHomeAgent(options, 'terminal:codex', false, true)).toEqual({
      key: 'terminal:codex',
      kind: 'terminal',
      agentKind: 'codex',
      name: 'Codex',
      ready: true,
      confirmed: false,
    });
  });

  test('upgrades terminal:<kind> to session:<kind> when terminalCatalogKnown has no terminal entry', () => {
    const options = homeAgentOptions(discovery, []);
    expect(resolveHomeAgent(options, 'terminal:codex', true, undefined)?.key).toBe('session:codex');
    expect(resolveHomeAgent(options, 'terminal:claude', true, true)?.key).toBe('session:claude');
  });

  test('upgrades immediately or falls back to default ready session when gateway drops agent_spawn', () => {
    const options = homeAgentOptions(discovery, undefined);
    expect(resolveHomeAgent(options, 'terminal:codex', false, false)?.key).toBe('session:codex');
    expect(resolveHomeAgent(options, 'terminal:claude', false, false)?.key).toBe('session:claude');
    expect(resolveHomeAgent(options, 'terminal:aider', false, false)?.key).toBe('session:codex');

    const codexDisabled = homeAgentOptions(
      mirrored([
        { id: 'codex', name: 'Codex', kind: 'codex', status: 'connected', enabled: false },
        { id: 'opencode', name: 'OpenCode', kind: 'opencode', status: 'connected', enabled: true },
      ]),
      []
    );
    expect(resolveHomeAgent(codexDisabled, 'terminal:codex', true, false)?.key).toBe(
      'session:opencode'
    );
  });

  test('retains unready terminal choice on legacy terminal-capable hosts when no session adapter matches', () => {
    const options = homeAgentOptions(discovery, []);
    expect(resolveHomeAgent(options, 'terminal:aider', true, true)).toEqual({
      key: 'terminal:aider',
      kind: 'terminal',
      agentKind: 'aider',
      name: 'aider',
      ready: false,
      confirmed: false,
    });
  });

  test('keeps confirmed terminal choice when legacy host catalog still offers it', () => {
    const options = homeAgentOptions(discovery, [
      { kind: 'codex', command: 'codex', available: true },
    ]);
    expect(resolveHomeAgent(options, 'terminal:codex', true, true)).toMatchObject({
      key: 'terminal:codex',
      kind: 'terminal',
      ready: true,
      confirmed: true,
    });
  });
});
