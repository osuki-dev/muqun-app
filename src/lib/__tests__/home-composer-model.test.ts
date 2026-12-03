import { describe, expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';

import { declaration, transpile } from '../../test-support/production-source';
import { parseModelRef } from '../agent-protocol';
import { recoverWith, settleAfter } from '../compiler-safe-control-flow';
import { agentIdQueryValue } from '../agent-discovery';
import {
  catalogModelRef,
  resolveNewSessionDefaults,
  unsupportedModelRefs,
} from '../agent-session-defaults';
import { goalTitle } from '../home-computer-cards';
import { homeSendModelGate, homeSessionParams, ledgerModelId } from '../home-composer';
import { homeThreadTargetFromTask } from '../home-thread';
import { ledgerTaskBody, parseTaskView, type LedgerTaskRequest } from '../task-ledger';

const MODELS = [
  {
    id: 'gpt-5.3-codex',
    name: 'GPT-5.3 Codex',
    provider_id: 'openai',
    enabled: true,
    variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }],
  },
  {
    id: 'gpt-5.4',
    name: 'GPT-5.4',
    provider_id: 'openai',
    enabled: true,
    variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }],
  },
  {
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    provider_id: 'claude',
    enabled: true,
    // Unselected ACP models omit `variants` until selected in a live session.
  },
];

const MODES = [
  {
    id: 'build',
    name: 'Build',
    model: { provider_id: 'openai', model_id: 'gpt-5.3-codex' },
  },
  {
    id: 'plan',
    name: 'Plan',
  },
];

describe('Home session model resolution and wire contract', () => {
  test('keeps an explicit model and effort pick across loading and empty pre-session catalogs', () => {
    const picked = {
      model: { provider_id: 'claude', model_id: 'claude-opus-4-6', variant: 'high' },
      mode: 'plan',
    };

    const beforeCatalog = homeSessionParams({
      picked,
      catalogDefaults: {},
      models: [],
      modes: [],
      agentId: 'claude',
      agentsDiscovered: true,
      catalogRemembers: true,
      catalogRead: false,
    });
    expect(beforeCatalog).toEqual({
      params: { model: picked.model, agentId: 'claude' },
      shown: { model: picked.model },
    });
    expect(
      homeSendModelGate({
        choosesModel: true,
        model: beforeCatalog.params.model,
        catalogRead: false,
        catalogFailed: true,
      })
    ).toBe('send');

    const coldCatalog = homeSessionParams({
      picked,
      catalogDefaults: {},
      models: [],
      modes: MODES,
      agentId: 'claude',
      agentsDiscovered: true,
      catalogRemembers: true,
      catalogRead: true,
    });
    expect(coldCatalog).toEqual({
      params: { mode: 'plan', model: picked.model, agentId: 'claude' },
      shown: { mode: 'plan', model: picked.model },
    });
  });

  test('preserves variant on unselected ACP catalog entries while stripping retired variants', () => {
    expect(
      catalogModelRef(
        { provider_id: 'claude', model_id: 'claude-opus-4-6', variant: 'high' },
        MODELS
      )
    ).toEqual({
      provider_id: 'claude',
      model_id: 'claude-opus-4-6',
      variant: 'high',
    });

    expect(
      catalogModelRef(
        { provider_id: 'openai', model_id: 'gpt-5.3-codex', variant: 'xhigh' },
        MODELS
      )
    ).toEqual({
      provider_id: 'openai',
      model_id: 'gpt-5.3-codex',
    });
  });

  test('ranks this-launch pick > host defaults > device memory > mode fallback when catalogRemembers', () => {
    const hostDefault = { provider_id: 'openai', model_id: 'gpt-5.4', variant: 'high' };
    const olderDevicePick = {
      model: { provider_id: 'claude', model_id: 'claude-opus-4-6', variant: 'high' },
    };

    // Host-remembered model is not clobbered by the default mode's static model or older device memory.
    const fromHost = homeSessionParams({
      picked: {},
      remembered: olderDevicePick,
      catalogDefaults: { model: hostDefault, mode: 'build' },
      models: MODELS,
      modes: MODES,
      agentId: 'opencode',
      agentsDiscovered: true,
      catalogRemembers: true,
      catalogRead: true,
    });
    expect(fromHost.params).toEqual({
      mode: 'build',
      model: hostDefault,
      agentId: 'opencode',
    });

    // When the host has no default model (or refused it), device memory stands ahead of list-order guesses.
    const refused = unsupportedModelRefs([
      {
        asid: 's1',
        backend_session_id: 's1',
        agent_id: 'opencode',
        title: 'failed',
        status: 'failed',
        updated_ms: 1,
        model: hostDefault,
        error: { name: 'ModelError', message: 'Model gpt-5.4 is not supported' },
      },
    ]);
    const fromDeviceFallback = homeSessionParams({
      picked: {},
      remembered: olderDevicePick,
      catalogDefaults: { model: hostDefault },
      refused,
      models: MODELS,
      modes: MODES,
      agentId: 'opencode',
      agentsDiscovered: true,
      catalogRemembers: true,
      catalogRead: true,
    });
    expect(fromDeviceFallback.params.model).toEqual(olderDevicePick.model);

    // Explicit Home pick in this launch also wins when opening the new-session workbench.
    const workbenchDefaults = resolveNewSessionDefaults({
      picked: {},
      thisLaunch: { model: { provider_id: 'openai', model_id: 'gpt-5.4', variant: 'xhigh' } },
      catalogRemembers: true,
      catalogDefaults: { model: hostDefault, mode: 'build' },
      models: MODELS,
      modes: MODES,
    });
    expect(workbenchDefaults.model).toEqual({
      provider_id: 'openai',
      model_id: 'gpt-5.4',
      variant: 'xhigh',
    });
  });

  test('retains an unscoped Home model pick in thisLaunch after defaultCwd arrives', () => {
    const kv = new Map<string, string>();
    const names = [
      'memoryKey',
      'openStore',
      'store',
      'parseChoice',
      'readServerMemory',
      'writeServerMemory',
      'prune',
      'mergeChoice',
      'rememberAgentChoice',
      'rememberAgentModel',
      'loadRememberedAgentDefaults',
      'choiceOf',
    ];
    const body = names.map((name) => declaration('src/lib/agent-model-memory.ts', name)).join('\n');
    const memory = runInNewContext(
      transpile(`
        const STORE_ID = 'test';
        const KEY_PREFIX = 'muqun.agent-model.v1:';
        const LAUNCHED_AT_MS = 1000;
        const MAX_WORKSPACES = 24;
        const EMPTY_MEMORY = { workspaces: {} };
        let revision = 0;
        const listeners = new Set();
        let storageInstance = null;
        ${body}
        ({ rememberAgentChoice, loadRememberedAgentDefaults })
      `),
      {
        createMMKV: () => ({
          getString: (k: string) => kv.get(k),
          set: (k: string, v: string) => kv.set(k, v),
        }),
        agentIdQueryValue,
        parseModelRef,
      }
    ) as {
      rememberAgentChoice: typeof import('../agent-model-memory').rememberAgentChoice;
      loadRememberedAgentDefaults: typeof import('../agent-model-memory').loadRememberedAgentDefaults;
    };

    const chosen = { provider_id: 'openai', model_id: 'gpt-5.4', variant: 'high' };
    const earlierRepoA = { provider_id: 'openai', model_id: 'gpt-5.3-codex', variant: 'low' };

    // Previous launch memory in /repo-a (`at < LAUNCHED_AT_MS`), then an unscoped pick on Home before defaultCwd resolves.
    memory.rememberAgentChoice('srv', '/repo-a', { model: earlierRepoA }, 500, 'codex');
    memory.rememberAgentChoice('srv', undefined, { model: chosen }, 1500, 'codex');

    expect(memory.loadRememberedAgentDefaults('srv', '/repo-b', 'codex').thisLaunch).toEqual({
      model: chosen,
    });

    // Once a scoped pick happens in /repo-a during this launch, it does not bleed into /repo-b's thisLaunch.
    memory.rememberAgentChoice('srv', '/repo-a', { model: earlierRepoA }, 2000, 'codex');
    expect(memory.loadRememberedAgentDefaults('srv', '/repo-a', 'codex').thisLaunch).toEqual({
      model: earlierRepoA,
    });
    expect(
      memory.loadRememberedAgentDefaults('srv', '/repo-b', 'codex').thisLaunch
    ).toBeUndefined();
  });

  test('openLedgerTask sends chosen model and variant in POST /api/tasks without mid-turn switch race on modern gateways', async () => {
    const source = declaration('src/components/home-composer-dock.tsx', 'openLedgerTask');
    const postedBodies: Record<string, string | string[]>[] = [];
    const switchedModels: unknown[] = [];

    const run = async (ledgerDelivery: boolean) => {
      const record = { serverId: 'mac', deviceId: 'phone' };
      const open = runInNewContext(transpile(`${source}\nopenLedgerTask`), {
        inFlightRef: { current: false },
        setError: () => {},
        sendTarget: async () => 'mac',
        sessionParams: {
          agentId: 'claude',
          mode: 'plan',
          model: { provider_id: 'claude', model_id: 'claude-opus-4-6', variant: 'high' },
        },
        folder: '~',
        ledgerDelivery,
        useGatewayConnectionStore: { getState: () => ({ record, records: [record] }) },
        sameComputer: (a: unknown, b: unknown) => a === b,
        stageDispatch: () => 'pending-1',
        mentionsIn: async () => ({ mentions: [], computerIds: [] }),
        sendHomeLedger: async (_serverId: string, request: LedgerTaskRequest) => {
          postedBodies.push(ledgerTaskBody(request));
          const task = parseTaskView({
            task_id: 't1',
            state: 'working',
            kind: 'delegation',
            goal: request.goal,
            binding: { kind: 'agent_session', agent_id: 'claude', asid: 'asid-1' },
            updated_ms: 1,
          })!;
          return { task, asid: 'asid-1' };
        },
        startedThread: () => {},
        markAgentUsed: () => {},
        markPromptedSession: () => {},
        switchAgentModel: async (_sid: string, _asid: string, model: unknown) => {
          switchedModels.push(model);
        },
        useHomeTaskCards: { getState: () => ({ settle: () => {} }) },
        ledgerModelId,
        homeThreadTargetFromTask,
        goalTitle,
        recoverWith,
        settleAfter,
        HOME_AGENT_SESSION_ID: 'herdr',
        t: (strings: TemplateStringsArray, ...values: unknown[]) =>
          strings.reduce((s, part, index) => s + part + (values[index] ?? ''), ''),
        console: { warn: () => {} },
      }) as (text: string, carried?: { delivery: 'session'; agentId?: string }) => Promise<boolean>;

      return open('Ship the fix', { delivery: 'session', agentId: 'claude' });
    };

    expect(await run(true)).toBe(true);
    expect(postedBodies).toEqual([
      {
        goal: 'Ship the fix',
        agent_id: 'claude',
        cwd: '~',
        mode: 'plan',
        model: 'claude/claude-opus-4-6',
        variant: 'high',
        delivery: 'session',
      },
    ]);
    // Modern gateways (`task_ledger_delivery`) apply variant before turn 1; no mid-turn /model race.
    expect(switchedModels).toEqual([]);

    // Legacy gateways without `task_ledger_delivery` still get the post-create variant fallback.
    expect(await run(false)).toBe(true);
    expect(switchedModels).toEqual([
      { provider_id: 'claude', model_id: 'claude-opus-4-6', variant: 'high' },
    ]);
  });
});
