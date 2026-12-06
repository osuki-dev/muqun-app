import { afterEach, describe, expect, test } from 'bun:test';

import type { GatewayRecord } from '../gateway-storage';
import {
  adminEndpointFromRecord,
  fetchRemoteFleetSettings,
  getCachedGatewayInspection,
  hasGatewayRestarted,
  hasRemoteGatewayUpdate,
  INITIAL_REMOTE_LIFECYCLE,
  inspectRemoteGateway,
  invalidateGatewayInspectionCache,
  mapRemoteGatewayHttpError,
  normalizeAdminError,
  parseRemoteGatewayMeta,
  parseRemoteGatewayOpResult,
  parseRemoteUpdateStatus,
  patchRemoteGatewayLabel,
  pollGatewayReconnect,
  preflightBusyConflict,
  reduceRemoteGatewayLifecycle,
  REMOTE_GATEWAY_UPDATE_CAPABILITY,
  REMOTE_UPDATE_CACHE_TTL_MS,
  RemoteGatewayAdminError,
  triggerRemoteGatewayRestart,
  triggerRemoteGatewayUpdate,
  updateRemoteFleetSettings,
  type RemoteAdminFetch,
  type RemoteGatewayAdminEndpoint,
} from '../remote-gateway-admin';

const ENDPOINT: RemoteGatewayAdminEndpoint = {
  serverId: 'mini-server',
  url: 'https://mini.example',
  token: 'tok-mini',
  deviceId: 'dev-app-1',
  transportKey: 'sealed-key-mini',
  transport: 'muqun-aes-256-gcm-v1',
};

async function catchRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

afterEach(() => {
  invalidateGatewayInspectionCache();
});

describe('wire parsers & endpoint fences', () => {
  test('parseRemoteGatewayMeta reads camelCase/snake_case version, generation/boot_id, capabilities, and busy counts', () => {
    const meta = parseRemoteGatewayMeta({
      ok: true,
      gatewayVersion: '0.14.2',
      serverId: 'mini-server',
      label: 'Mac mini',
      generation: 'gen-42',
      capabilities: ['remote_gateway_update_v1', 'fleet', 'fleet_peers'],
      active_tasks: 2,
      active_pty_sessions: 1,
    });
    expect(meta).toEqual({
      version: '0.14.2',
      label: 'Mac mini',
      serverId: 'mini-server',
      generation: 'gen-42',
      capabilities: ['remote_gateway_update_v1', 'fleet', 'fleet_peers'],
      activeTasks: 2,
      activePtySessions: 1,
    });

    const bootIdMeta = parseRemoteGatewayMeta({
      version: '0.14.3',
      server_id: 'box-2',
      boot_id: 'boot-99',
      capabilities: [],
    });
    expect(bootIdMeta?.version).toBe('0.14.3');
    expect(bootIdMeta?.serverId).toBe('box-2');
    expect(bootIdMeta?.generation).toBe('boot-99');
    expect(bootIdMeta?.activeTasks).toBeNull();
    expect(bootIdMeta?.activePtySessions).toBeNull();

    expect(parseRemoteGatewayMeta(null)).toBeNull();
    expect(parseRemoteGatewayMeta('invalid')).toBeNull();
  });

  test('parseRemoteUpdateStatus matches GET /api/system/update wire shape', () => {
    const status = parseRemoteUpdateStatus({
      current_version: '0.14.2',
      latest_version: '0.14.3',
      update_available: true,
      channel: 'preview',
      can_self_update: true,
      can_restart: true,
      blocker_reason: null,
      release_url: 'https://muqun.dev/releases/v0.14.3',
      check_error: null,
      active_tasks: 1,
      active_pty_sessions: 3,
    });
    expect(status).toEqual({
      currentVersion: '0.14.2',
      latestVersion: '0.14.3',
      updateAvailable: true,
      channel: 'preview',
      canSelfUpdate: true,
      canRestart: true,
      blockerReason: null,
      releaseUrl: 'https://muqun.dev/releases/v0.14.3',
      checkError: null,
      activeTasks: 1,
      activePtySessions: 3,
    });
    expect(parseRemoteUpdateStatus({ update_available: true })).toBeNull();
  });

  test('adminEndpointFromRecord preserves E2EE credentials and blocks un-tunnelled SSH records', () => {
    const direct: GatewayRecord = {
      serverId: 'srv-1',
      label: 'Studio',
      url: 'https://studio.example',
      token: 'tok-1',
      deviceId: 'dev-1',
      transportKey: 'key-1',
      transport: 'muqun-aes-256-gcm-v1',
      pairedAt: 1,
    };
    expect(adminEndpointFromRecord(direct)).toEqual({
      serverId: 'srv-1',
      url: 'https://studio.example',
      token: 'tok-1',
      deviceId: 'dev-1',
      transportKey: 'key-1',
      transport: 'muqun-aes-256-gcm-v1',
    });

    const tunnelled: GatewayRecord = {
      ...direct,
      url: 'http://127.0.0.1:23847',
      sshTunnel: { hostId: 'host-1', remoteHost: '127.0.0.1', remotePort: 23847 },
    };
    expect(adminEndpointFromRecord(tunnelled, null)).toBeNull();
    expect(adminEndpointFromRecord(tunnelled, 'http://127.0.0.1:23847')).toBeNull();
    expect(adminEndpointFromRecord(tunnelled, 'http://127.0.0.1:45678')).toMatchObject({
      serverId: 'srv-1',
      url: 'http://127.0.0.1:45678',
      token: 'tok-1',
      transportKey: 'key-1',
      sshTunnel: true,
    });
  });
});

describe('capability gating, caching, and graceful degradation', () => {
  test('inspectRemoteGateway reads modern endpoints and caches for 10 minutes per serverId', async () => {
    const calls: string[] = [];
    const transport: RemoteAdminFetch = async (_endpoint, path, init) => {
      calls.push(`${init.method} ${path}`);
      if (path === '/api/meta') {
        return Response.json({
          ok: true,
          gatewayVersion: '0.14.2',
          serverId: 'mini-server',
          label: 'Mac mini',
          generation: 'gen-1',
          capabilities: [REMOTE_GATEWAY_UPDATE_CAPABILITY, 'fleet', 'fleet_peers'],
        });
      }
      if (path === '/api/system/update') {
        return Response.json({
          current_version: '0.14.2',
          latest_version: '0.14.3',
          update_available: true,
          channel: 'stable',
          can_self_update: true,
          can_restart: true,
          blocker_reason: null,
          release_url: 'https://muqun.dev/releases/v0.14.3',
          check_error: null,
          active_tasks: 1,
          active_pty_sessions: 2,
        });
      }
      if (path === '/api/system/update?channel=preview') {
        return Response.json({
          current_version: '0.14.2',
          latest_version: '0.15.0-rc.1',
          update_available: true,
          channel: 'preview',
          can_self_update: true,
          can_restart: true,
          blocker_reason: null,
          release_url: null,
          check_error: null,
          active_tasks: 0,
          active_pty_sessions: 0,
        });
      }
      if (path === '/api/fleet/settings') {
        return Response.json({ accept_delegations: true });
      }
      return Response.json({ error: { code: 'not_found' } }, { status: 404 });
    };

    let clock = 1_000;
    const first = await inspectRemoteGateway(ENDPOINT, { transport, nowMs: () => clock });
    expect(first.supportsRemoteUpdate).toBe(true);
    expect(first.upgradeRequired).toBe(false);
    expect(first.update?.latestVersion).toBe('0.14.3');
    expect(first.update?.activeTasks).toBe(1);
    expect(first.update?.activePtySessions).toBe(2);
    expect(first.fleetSettingsSupported).toBe(true);
    expect(first.acceptDelegations).toBe(true);
    expect(calls).toEqual(['GET /api/meta', 'GET /api/system/update', 'GET /api/fleet/settings']);

    // Within 10-minute cache window: zero additional requests.
    clock += REMOTE_UPDATE_CACHE_TTL_MS - 1;
    const cached = await inspectRemoteGateway(ENDPOINT, { transport, nowMs: () => clock });
    expect(cached).toBe(first);
    expect(calls).toHaveLength(3);

    // Switching channel bypasses the cached stable result.
    const preview = await inspectRemoteGateway(ENDPOINT, {
      channel: 'preview',
      transport,
      nowMs: () => clock,
    });
    expect(preview.update?.channel).toBe('preview');
    expect(preview.update?.latestVersion).toBe('0.15.0-rc.1');
    expect(calls).toContain('GET /api/system/update?channel=preview');

    // Past 10-minute TTL: cache expires and re-fetches.
    clock += REMOTE_UPDATE_CACHE_TTL_MS + 1;
    expect(getCachedGatewayInspection(ENDPOINT.serverId, 'preview', clock)).toBeNull();
    const refreshed = await inspectRemoteGateway(ENDPOINT, {
      channel: 'preview',
      transport,
      nowMs: () => clock,
    });
    expect(refreshed.checkedAtMs).toBe(clock);
  });

  test('older Gateway without remote_gateway_update_v1 skips update endpoint and falls back for fleet settings', async () => {
    const calls: string[] = [];
    const transport: RemoteAdminFetch = async (_endpoint, path, init) => {
      calls.push(`${init.method} ${path}`);
      if (path === '/api/meta') {
        return Response.json({
          ok: true,
          gatewayVersion: '0.13.9',
          serverId: 'legacy-box',
          label: 'Legacy Box',
          capabilities: ['fleet_peers'],
        });
      }
      if (path === '/api/fleet/settings') {
        return Response.json({}, { status: 404 });
      }
      if (path === '/api/peers') {
        return Response.json({ accept_delegations: false, peers: [] });
      }
      return Response.json({}, { status: 404 });
    };

    const inspection = await inspectRemoteGateway(
      { ...ENDPOINT, serverId: 'legacy-box' },
      { transport }
    );
    expect(inspection.supportsRemoteUpdate).toBe(false);
    expect(inspection.upgradeRequired).toBe(true);
    expect(inspection.update).toBeNull();
    expect(inspection.fleetSettingsSupported).toBe(true);
    expect(inspection.acceptDelegations).toBe(false);
    expect(calls).not.toContain('GET /api/system/update');

    // Mutation helpers gate on capability before touching the wire.
    expect(hasRemoteGatewayUpdate(inspection.meta.capabilities)).toBe(false);
    const updateErr = await catchRejection(
      triggerRemoteGatewayUpdate(ENDPOINT, {
        capabilities: inspection.meta.capabilities,
        transport,
      })
    );
    expect(updateErr instanceof RemoteGatewayAdminError).toBe(true);
    expect((updateErr as RemoteGatewayAdminError).kind).toBe('unsupported');

    const restartErr = await catchRejection(
      triggerRemoteGatewayRestart(ENDPOINT, {
        capabilities: inspection.meta.capabilities,
        transport,
      })
    );
    expect(restartErr instanceof RemoteGatewayAdminError).toBe(true);
    expect((restartErr as RemoteGatewayAdminError).kind).toBe('unsupported');
  });

  test('fetchRemoteFleetSettings degrades gracefully on 404 when fleet_peers is absent', async () => {
    const transport: RemoteAdminFetch = async () => Response.json({}, { status: 404 });
    const result = await fetchRemoteFleetSettings(ENDPOINT, {
      capabilities: ['fleet'],
      transport,
    });
    expect(result).toEqual({ supported: false, acceptDelegations: null });

    const skipped = await fetchRemoteFleetSettings(ENDPOINT, {
      capabilities: [],
      transport: async () => {
        throw new Error('should not be called');
      },
    });
    expect(skipped).toEqual({ supported: false, acceptDelegations: null });
  });
});

describe('busy conflict confirmation, error mapping, and mutations', () => {
  test('parseRemoteGatewayOpResult maps 202, 200 up_to_date, 409 busy, 409/400 blocked, and HTTP errors', () => {
    expect(
      parseRemoteGatewayOpResult(202, {
        accepted: true,
        status: 'updating',
        current_version: '0.14.1',
        target_version: '0.14.2',
        channel: 'stable',
      })
    ).toEqual({
      kind: 'accepted',
      status: 'updating',
      currentVersion: '0.14.1',
      targetVersion: '0.14.2',
      channel: 'stable',
    });

    expect(
      parseRemoteGatewayOpResult(200, {
        accepted: false,
        status: 'up_to_date',
        current_version: '0.14.2',
        latest_version: '0.14.2',
        channel: 'stable',
      })
    ).toEqual({
      kind: 'up_to_date',
      currentVersion: '0.14.2',
      latestVersion: '0.14.2',
      channel: 'stable',
    });

    expect(
      parseRemoteGatewayOpResult(409, {
        error: 'busy',
        message: 'Gateway has active workloads',
        active_tasks: 2,
        active_pty_sessions: 3,
        can_confirm: true,
      })
    ).toEqual({
      kind: 'busy',
      conflict: {
        message: 'Gateway has active workloads',
        activeTasks: 2,
        activePtySessions: 3,
      },
    });

    expect(
      parseRemoteGatewayOpResult(409, {
        error: 'operation_in_progress',
        message: 'another system update or restart is already in progress',
        can_confirm: false,
      })
    ).toEqual({
      kind: 'blocked',
      reason: 'another system update or restart is already in progress',
      code: 'operation_in_progress',
    });

    expect(
      parseRemoteGatewayOpResult(400, {
        can_confirm: false,
        blocker_reason: 'Managed launchd service missing',
      })
    ).toEqual({
      kind: 'blocked',
      reason: 'Managed launchd service missing',
      code: null,
    });

    let caughtAuth: unknown = null;
    try {
      parseRemoteGatewayOpResult(403, { error: { code: 'invalid_token', message: 'Forbidden' } });
    } catch (error) {
      caughtAuth = error;
    }
    expect(caughtAuth instanceof RemoteGatewayAdminError).toBe(true);
    expect((caughtAuth as RemoteGatewayAdminError).kind).toBe('auth');
  });

  test('update busy 409 -> confirmed retry, PATCH /api/meta label, and PUT /api/fleet/settings', async () => {
    const requests: { method: string; path: string; body: unknown }[] = [];
    const transport: RemoteAdminFetch = async (_endpoint, path, init) => {
      requests.push({ method: init.method, path, body: init.body });
      if (init.method === 'POST' && path === '/api/system/update') {
        const confirm = (init.body as { confirm_busy?: boolean } | undefined)?.confirm_busy;
        if (!confirm) {
          return Response.json(
            {
              error: 'busy',
              message: 'Gateway has active workloads',
              active_tasks: 2,
              active_pty_sessions: 1,
              can_confirm: true,
            },
            { status: 409 }
          );
        }
        return Response.json(
          {
            accepted: true,
            status: 'updating',
            current_version: '0.14.1',
            target_version: '0.14.2',
            channel: 'stable',
          },
          { status: 202 }
        );
      }
      if (init.method === 'PATCH' && path === '/api/meta') {
        return Response.json({ label: 'Studio Mac' });
      }
      if (init.method === 'PUT' && path === '/api/fleet/settings') {
        return Response.json({ accept_delegations: false });
      }
      return Response.json({}, { status: 404 });
    };

    const busy = await triggerRemoteGatewayUpdate(ENDPOINT, {
      capabilities: [REMOTE_GATEWAY_UPDATE_CAPABILITY],
      channel: 'stable',
      confirmBusy: false,
      transport,
    });
    expect(busy).toEqual({
      kind: 'busy',
      conflict: {
        message: 'Gateway has active workloads',
        activeTasks: 2,
        activePtySessions: 1,
      },
    });

    const accepted = await triggerRemoteGatewayUpdate(ENDPOINT, {
      capabilities: [REMOTE_GATEWAY_UPDATE_CAPABILITY],
      channel: 'stable',
      confirmBusy: true,
      transport,
    });
    expect(accepted).toEqual({
      kind: 'accepted',
      status: 'updating',
      currentVersion: '0.14.1',
      targetVersion: '0.14.2',
      channel: 'stable',
    });

    const renamed = await patchRemoteGatewayLabel(ENDPOINT, '  Studio Mac  ', { transport });
    expect(renamed).toBe('Studio Mac');
    const emptyLabelErr = await catchRejection(
      patchRemoteGatewayLabel(ENDPOINT, '   ', { transport })
    );
    expect(emptyLabelErr instanceof RemoteGatewayAdminError).toBe(true);
    expect((emptyLabelErr as RemoteGatewayAdminError).kind).toBe('request');

    const deleg = await updateRemoteFleetSettings(ENDPOINT, false, { transport });
    expect(deleg).toBe(false);

    expect(requests).toEqual([
      {
        method: 'POST',
        path: '/api/system/update',
        body: { channel: 'stable', confirm_busy: false },
      },
      {
        method: 'POST',
        path: '/api/system/update',
        body: { channel: 'stable', confirm_busy: true },
      },
      {
        method: 'PATCH',
        path: '/api/meta',
        body: { label: 'Studio Mac' },
      },
      {
        method: 'PUT',
        path: '/api/fleet/settings',
        body: { accept_delegations: false },
      },
    ]);
  });

  test('error mapping classifies auth, unsupported, server, timeout, and network failures', () => {
    expect(mapRemoteGatewayHttpError(401, { error: { code: 'invalid_token' } }).kind).toBe('auth');
    expect(mapRemoteGatewayHttpError(404, null).kind).toBe('unsupported');
    expect(mapRemoteGatewayHttpError(503, { message: 'restarting' }).kind).toBe('server');
    expect(mapRemoteGatewayHttpError(422, { message: 'bad' }).kind).toBe('request');

    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    expect(normalizeAdminError(abortErr).kind).toBe('timeout');
    expect(normalizeAdminError({ status: 403, message: 'Refused' }).kind).toBe('auth');
    expect(normalizeAdminError(new Error('ECONNREFUSED')).kind).toBe('network');
  });

  test('preflightBusyConflict flags active tasks or terminal sessions', () => {
    expect(
      preflightBusyConflict({
        currentVersion: '0.14.2',
        latestVersion: '0.14.3',
        updateAvailable: true,
        channel: 'stable',
        canSelfUpdate: true,
        canRestart: true,
        blockerReason: null,
        releaseUrl: null,
        checkError: null,
        activeTasks: 0,
        activePtySessions: 0,
      })
    ).toBeNull();

    expect(
      preflightBusyConflict({
        currentVersion: '0.14.2',
        latestVersion: '0.14.3',
        updateAvailable: true,
        channel: 'stable',
        canSelfUpdate: true,
        canRestart: true,
        blockerReason: null,
        releaseUrl: null,
        checkError: null,
        activeTasks: 1,
        activePtySessions: 2,
      })
    ).toMatchObject({ activeTasks: 1, activePtySessions: 2 });
  });
});

describe('lifecycle state machine & post-restart/update generation polling', () => {
  test('reduceRemoteGatewayLifecycle transitions through busy confirmation, reconnect, and completion', () => {
    let state = INITIAL_REMOTE_LIFECYCLE;
    state = reduceRemoteGatewayLifecycle(state, {
      type: 'request_busy_confirm',
      action: 'update',
      channel: 'stable',
      conflict: { message: 'Busy', activeTasks: 1, activePtySessions: 2 },
    });
    expect(state.kind).toBe('confirming_busy');

    state = reduceRemoteGatewayLifecycle(state, { type: 'dismiss_busy_confirm' });
    expect(state).toEqual(INITIAL_REMOTE_LIFECYCLE);

    state = reduceRemoteGatewayLifecycle(state, { type: 'submit', action: 'update' });
    expect(state).toEqual({ kind: 'submitting', action: 'update' });

    state = reduceRemoteGatewayLifecycle(state, {
      type: 'accepted',
      action: 'update',
      previousGeneration: 'gen-1',
      previousVersion: '0.14.1',
      targetVersion: '0.14.2',
    });
    expect(state).toMatchObject({
      kind: 'reconnecting',
      action: 'update',
      sawOffline: false,
      attempts: 0,
    });

    state = reduceRemoteGatewayLifecycle(state, {
      type: 'poll_progress',
      sawOffline: true,
      attempts: 2,
    });
    expect(state).toMatchObject({ kind: 'reconnecting', sawOffline: true, attempts: 2 });

    // sawOffline stays sticky once observed.
    state = reduceRemoteGatewayLifecycle(state, {
      type: 'poll_progress',
      sawOffline: false,
      attempts: 3,
    });
    expect(state).toMatchObject({ kind: 'reconnecting', sawOffline: true, attempts: 3 });

    state = reduceRemoteGatewayLifecycle(state, {
      type: 'reconnected',
      action: 'update',
      meta: {
        version: '0.14.2',
        label: 'Mac mini',
        serverId: 'mini-server',
        generation: 'gen-2',
        capabilities: [REMOTE_GATEWAY_UPDATE_CAPABILITY],
        activeTasks: 0,
        activePtySessions: 0,
      },
      versionChanged: true,
    });
    expect(state).toMatchObject({ kind: 'completed', versionChanged: true });
  });

  test('hasGatewayRestarted requires generation change when generation is present, else version change or offline bounce', () => {
    const baseMeta = {
      version: '0.14.2',
      label: 'Box',
      serverId: 'box',
      generation: 'gen-1',
      capabilities: [],
      activeTasks: null,
      activePtySessions: null,
    };
    expect(
      hasGatewayRestarted({
        previousGeneration: 'gen-1',
        previousVersion: '0.14.2',
        sawOffline: true,
        meta: baseMeta,
      })
    ).toBe(false);
    expect(
      hasGatewayRestarted({
        previousGeneration: 'gen-1',
        previousVersion: '0.14.2',
        sawOffline: false,
        meta: { ...baseMeta, generation: 'gen-2' },
      })
    ).toBe(true);
    expect(
      hasGatewayRestarted({
        previousGeneration: null,
        previousVersion: '0.14.1',
        sawOffline: false,
        meta: { ...baseMeta, generation: null, version: '0.14.2' },
      })
    ).toBe(true);
    expect(
      hasGatewayRestarted({
        previousGeneration: null,
        previousVersion: '0.14.2',
        sawOffline: true,
        meta: { ...baseMeta, generation: null, version: '0.14.2' },
      })
    ).toBe(true);
  });

  test('pollGatewayReconnect waits through old generation and downtime until new generation responds', async () => {
    let step = 0;
    let clock = 0;
    const progress: { sawOffline: boolean; attempts: number }[] = [];
    const transport: RemoteAdminFetch = async () => {
      step += 1;
      if (step === 1) {
        // Still the old process before shutdown.
        return Response.json({ gatewayVersion: '0.14.1', generation: 'gen-1', capabilities: [] });
      }
      if (step === 2) {
        // Process restarting: connection refused.
        throw new Error('ECONNREFUSED');
      }
      if (step === 3) {
        // Reverse proxy 502 while coming back.
        return Response.json({ message: 'Bad Gateway' }, { status: 502 });
      }
      // Back online with new generation & version!
      return Response.json({
        gatewayVersion: '0.14.2',
        generation: 'gen-2',
        label: 'Mac mini',
        capabilities: [REMOTE_GATEWAY_UPDATE_CAPABILITY],
      });
    };

    const result = await pollGatewayReconnect(ENDPOINT, {
      action: 'update',
      previousGeneration: 'gen-1',
      previousVersion: '0.14.1',
      initialDelayMs: 100,
      intervalMs: 100,
      timeoutMs: 10_000,
      transport,
      nowMs: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      onProgress: (p) => progress.push(p),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.meta.generation).toBe('gen-2');
      expect(result.meta.version).toBe('0.14.2');
      expect(result.versionChanged).toBe(true);
      expect(result.attempts).toBe(4);
    }
    expect(progress).toEqual([
      { sawOffline: false, attempts: 1 },
      { sawOffline: true, attempts: 2 },
      { sawOffline: true, attempts: 3 },
    ]);
  });

  test('pollGatewayReconnect stops immediately on 401/403 auth refusal, timeout, and abort', async () => {
    const authRes = await pollGatewayReconnect(ENDPOINT, {
      action: 'restart',
      previousGeneration: 'gen-1',
      previousVersion: '0.14.2',
      initialDelayMs: 0,
      intervalMs: 10,
      timeoutMs: 1_000,
      transport: async () => Response.json({ message: 'Unauthorized' }, { status: 401 }),
      sleep: async () => {},
    });
    expect(authRes).toMatchObject({ ok: false, reason: 'auth', attempts: 1 });

    let clock = 0;
    const timeoutRes = await pollGatewayReconnect(ENDPOINT, {
      action: 'restart',
      previousGeneration: 'gen-1',
      previousVersion: '0.14.2',
      initialDelayMs: 100,
      intervalMs: 500,
      timeoutMs: 1_000,
      transport: async () =>
        Response.json({ gatewayVersion: '0.14.2', generation: 'gen-1', capabilities: [] }),
      nowMs: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) {
      expect(timeoutRes.reason).toBe('timeout');
    }

    const controller = new AbortController();
    controller.abort();
    const abortedRes = await pollGatewayReconnect(ENDPOINT, {
      action: 'restart',
      previousGeneration: 'gen-1',
      previousVersion: '0.14.2',
      signal: controller.signal,
      transport: async () => {
        throw new Error('should not fetch when aborted');
      },
    });
    expect(abortedRes).toMatchObject({ ok: false, reason: 'aborted', attempts: 0 });
  });
});
