import { asFiniteNumber, asRecord, asString } from './agent-protocol';
import { hasFleet } from './fleet-manifest';
import { hasFleetPeers } from './fleet-peers';
import type { GatewayRecord } from './gateway-storage';
import type { GATEWAY_TRANSPORT } from './gateway-transport';
import { normalizeCapabilities } from './server-capabilities';

/**
 * Capability advertised by Gateways implementing `/api/system/update`,
 * `/api/system/restart`, and remote admin settings.
 */
export const REMOTE_GATEWAY_UPDATE_CAPABILITY = 'remote_gateway_update_v1';

/** Copyable command shown when an older Gateway must be upgraded once manually. */
export const REMOTE_GATEWAY_MANUAL_UPGRADE_CMD = 'curl -fsSL https://muqun.dev/gateway.sh | sh';

/** Client-side cache window for per-server update inspection (`GET /api/system/update`). */
export const REMOTE_UPDATE_CACHE_TTL_MS = 10 * 60 * 1000;

/** Default request timeout for admin reads and control calls. */
const ADMIN_REQUEST_TIMEOUT_MS = 20_000;

/** Short probe timeout while polling `/api/meta` during a restart or update. */
const RECONNECT_PROBE_TIMEOUT_MS = 5_000;

export const DEFAULT_RESTART_POLL_INITIAL_DELAY_MS = 1_500;
export const DEFAULT_UPDATE_POLL_INITIAL_DELAY_MS = 2_500;
export const DEFAULT_RECONNECT_POLL_INTERVAL_MS = 2_000;
export const DEFAULT_RESTART_POLL_TIMEOUT_MS = 90_000;
export const DEFAULT_UPDATE_POLL_TIMEOUT_MS = 180_000;

export type RemoteUpdateChannel = 'stable' | 'preview';

export interface RemoteGatewayAdminEndpoint {
  serverId: string;
  url: string;
  token: string;
  deviceId?: string;
  transportKey?: string;
  transport?: typeof GATEWAY_TRANSPORT;
  sshTunnel?: boolean;
}

export interface RemoteGatewayMeta {
  version: string | null;
  label: string | null;
  serverId: string | null;
  generation: string | null;
  capabilities: string[];
  activeTasks: number | null;
  activePtySessions: number | null;
}

export interface RemoteUpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  channel: string;
  canSelfUpdate: boolean;
  canRestart: boolean;
  blockerReason: string | null;
  releaseUrl: string | null;
  checkError: string | null;
  activeTasks: number;
  activePtySessions: number;
}

export interface RemoteBusyConflict {
  message: string;
  activeTasks: number;
  activePtySessions: number;
}

export type RemoteGatewayOpResult =
  | {
      kind: 'accepted';
      status: string;
      currentVersion: string | null;
      targetVersion: string | null;
      channel: string | null;
    }
  | {
      kind: 'up_to_date';
      currentVersion: string | null;
      latestVersion: string | null;
      channel: string | null;
    }
  | {
      kind: 'busy';
      conflict: RemoteBusyConflict;
    }
  | {
      kind: 'blocked';
      reason: string;
      code: string | null;
    };

export interface RemoteFleetSettingsResult {
  supported: boolean;
  acceptDelegations: boolean | null;
}

export interface RemoteGatewayInspection {
  serverId: string;
  checkedAtMs: number;
  meta: RemoteGatewayMeta;
  supportsRemoteUpdate: boolean;
  upgradeRequired: boolean;
  update: RemoteUpdateStatus | null;
  fleetSettingsSupported: boolean;
  acceptDelegations: boolean | null;
  fleetSettingsError: string | null;
}

export type RemoteGatewayAdminErrorKind =
  | 'unsupported'
  | 'auth'
  | 'network'
  | 'server'
  | 'request'
  | 'timeout';

export class RemoteGatewayAdminError extends Error {
  constructor(
    readonly kind: RemoteGatewayAdminErrorKind,
    message: string,
    readonly status?: number,
    readonly code?: string
  ) {
    super(message);
    this.name = 'RemoteGatewayAdminError';
  }
}

export type RemoteAdminFetch = (
  endpoint: RemoteGatewayAdminEndpoint,
  path: string,
  init: {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH';
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
) => Promise<Response>;

export interface RemoteAdminRequestOptions {
  signal?: AbortSignal;
  transport?: RemoteAdminFetch;
  timeoutMs?: number;
}

export function hasRemoteGatewayUpdate(capabilities: readonly string[] | undefined): boolean {
  return capabilities?.includes(REMOTE_GATEWAY_UPDATE_CAPABILITY) ?? false;
}

export function hasRemoteFleetSettingsCapability(
  capabilities: readonly string[] | undefined
): boolean {
  return hasFleet(capabilities) || hasFleetPeers(capabilities);
}

/**
 * Convert a stored `GatewayRecord` into an endpoint for remote admin calls.
 *
 * SSH-tunnelled records are never contacted at their stored `url`; only an
 * active tunnel URL (differing from the stored host address) is eligible.
 */
export function adminEndpointFromRecord(
  record: Pick<
    GatewayRecord,
    'serverId' | 'url' | 'token' | 'deviceId' | 'transportKey' | 'transport' | 'sshTunnel'
  >,
  activeTunnelBaseUrl?: string | null
): RemoteGatewayAdminEndpoint | null {
  if (record.sshTunnel) {
    const active = activeTunnelBaseUrl?.trim() ?? '';
    if (!active || active === record.url) return null;
    return {
      serverId: record.serverId,
      url: active,
      token: record.token,
      ...(record.deviceId ? { deviceId: record.deviceId } : {}),
      ...(record.transportKey ? { transportKey: record.transportKey } : {}),
      ...(record.transport ? { transport: record.transport } : {}),
      sshTunnel: true,
    };
  }
  const url = record.url.trim();
  if (!url) return null;
  return {
    serverId: record.serverId,
    url,
    token: record.token,
    ...(record.deviceId ? { deviceId: record.deviceId } : {}),
    ...(record.transportKey ? { transportKey: record.transportKey } : {}),
    ...(record.transport ? { transport: record.transport } : {}),
  };
}

function trimmedString(value: unknown): string | null {
  const raw = asString(value)?.trim();
  return raw ? raw : null;
}

function nonNegativeInt(value: unknown): number | null {
  const num = asFiniteNumber(value);
  if (num === undefined || num < 0) return null;
  return Math.floor(num);
}

/** Parse `GET /api/meta`. */
export function parseRemoteGatewayMeta(value: unknown): RemoteGatewayMeta | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const version =
    trimmedString(rec.gatewayVersion) ??
    trimmedString(rec.gateway_version) ??
    trimmedString(rec.version);
  const label = trimmedString(rec.label);
  const serverId = trimmedString(rec.serverId) ?? trimmedString(rec.server_id);
  const generation =
    trimmedString(rec.generation) ?? trimmedString(rec.boot_id) ?? trimmedString(rec.bootId);
  const capabilities = normalizeCapabilities(rec.capabilities);
  const activeTasks = nonNegativeInt(rec.active_tasks) ?? nonNegativeInt(rec.activeTasks);
  const activePtySessions =
    nonNegativeInt(rec.active_pty_sessions) ?? nonNegativeInt(rec.activePtySessions);
  return {
    version,
    label,
    serverId,
    generation,
    capabilities,
    activeTasks,
    activePtySessions,
  };
}

/** Parse `GET /api/system/update`. */
export function parseRemoteUpdateStatus(value: unknown): RemoteUpdateStatus | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const currentVersion =
    trimmedString(rec.current_version) ?? trimmedString(rec.currentVersion) ?? '';
  if (!currentVersion) return null;
  return {
    currentVersion,
    latestVersion: trimmedString(rec.latest_version) ?? trimmedString(rec.latestVersion),
    updateAvailable: rec.update_available === true,
    channel: trimmedString(rec.channel) ?? 'stable',
    canSelfUpdate: rec.can_self_update === true,
    canRestart: rec.can_restart === true,
    blockerReason: trimmedString(rec.blocker_reason) ?? trimmedString(rec.blockerReason),
    releaseUrl: trimmedString(rec.release_url) ?? trimmedString(rec.releaseUrl),
    checkError: trimmedString(rec.check_error) ?? trimmedString(rec.checkError),
    activeTasks: nonNegativeInt(rec.active_tasks) ?? 0,
    activePtySessions: nonNegativeInt(rec.active_pty_sessions) ?? 0,
  };
}

function extractErrorFields(
  body: unknown,
  fallbackText?: string
): { code: string | null; message: string | null } {
  const rec = asRecord(body);
  const nestedError = asRecord(rec?.error);
  const code = trimmedString(rec?.error) ?? trimmedString(nestedError?.code);
  const message =
    trimmedString(rec?.blocker_reason) ??
    trimmedString(rec?.message) ??
    trimmedString(nestedError?.message) ??
    trimmedString(fallbackText);
  return { code, message };
}

/**
 * Map a non-2xx HTTP status + optional JSON body into a typed
 * `RemoteGatewayAdminError`.
 */
export function mapRemoteGatewayHttpError(
  status: number,
  body: unknown,
  fallbackText?: string
): RemoteGatewayAdminError {
  const { code, message } = extractErrorFields(body, fallbackText);
  const detail = message ?? `HTTP ${status}`;
  if (status === 401 || status === 403) {
    return new RemoteGatewayAdminError('auth', detail, status, code ?? undefined);
  }
  if (status === 404 || status === 405 || status === 501) {
    return new RemoteGatewayAdminError('unsupported', detail, status, code ?? undefined);
  }
  if (status >= 500) {
    return new RemoteGatewayAdminError('server', detail, status, code ?? undefined);
  }
  return new RemoteGatewayAdminError('request', detail, status, code ?? undefined);
}

/**
 * Parse the outcome of `POST /api/system/update` or `POST /api/system/restart`.
 *
 * Matches Gateway `system_routes.rs` and Desktop `parse_gateway_op_result`:
 * - `202` / `accepted: true` -> `{ kind: 'accepted', ... }`
 * - `200` / `accepted: false` -> `{ kind: 'up_to_date', ... }`
 * - `409` with `error: "busy"` and `can_confirm: true` -> `{ kind: 'busy', ... }`
 * - `400` or `409` otherwise -> `{ kind: 'blocked', ... }`
 * - all other non-2xx statuses throw `RemoteGatewayAdminError`.
 */
export function parseRemoteGatewayOpResult(
  status: number,
  body: unknown,
  fallbackText?: string
): RemoteGatewayOpResult {
  const rec = asRecord(body);
  if (status >= 200 && status < 300) {
    const accepted = typeof rec?.accepted === 'boolean' ? rec.accepted : status === 202;
    const currentVersion = trimmedString(rec?.current_version);
    const channel = trimmedString(rec?.channel);
    if (accepted) {
      return {
        kind: 'accepted',
        status: trimmedString(rec?.status) ?? 'accepted',
        currentVersion,
        targetVersion: trimmedString(rec?.target_version),
        channel,
      };
    }
    return {
      kind: 'up_to_date',
      currentVersion,
      latestVersion: trimmedString(rec?.latest_version),
      channel,
    };
  }

  if (status === 400 || status === 409) {
    const { code, message } = extractErrorFields(body, fallbackText);
    const canConfirm = rec?.can_confirm === true;
    const reason = message ?? `HTTP ${status}`;
    if (code === 'busy' && canConfirm) {
      return {
        kind: 'busy',
        conflict: {
          message: reason,
          activeTasks: nonNegativeInt(rec?.active_tasks) ?? 0,
          activePtySessions: nonNegativeInt(rec?.active_pty_sessions) ?? 0,
        },
      };
    }
    return { kind: 'blocked', reason, code };
  }

  throw mapRemoteGatewayHttpError(status, body, fallbackText);
}

/**
 * Determine whether the last inspected status already reports live workloads
 * that deserve an explicit user confirmation dialog before restarting/updating.
 */
export function preflightBusyConflict(
  update: RemoteUpdateStatus | null | undefined,
  meta?: RemoteGatewayMeta | null
): RemoteBusyConflict | null {
  const activeTasks = update?.activeTasks ?? meta?.activeTasks ?? 0;
  const activePtySessions = update?.activePtySessions ?? meta?.activePtySessions ?? 0;
  if (activeTasks <= 0 && activePtySessions <= 0) return null;
  return {
    message: `Gateway has ${activeTasks} active task(s) and ${activePtySessions} active terminal session(s).`,
    activeTasks,
    activePtySessions,
  };
}

/** Normalize any caught transport error into `RemoteGatewayAdminError`. */
export function normalizeAdminError(error: unknown): RemoteGatewayAdminError {
  if (error instanceof RemoteGatewayAdminError) return error;
  const status = asFiniteNumber((error as { status?: unknown } | null)?.status);
  const code = trimmedString((error as { code?: unknown } | null)?.code);
  const message =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : 'Could not reach this Gateway.';
  if (status !== undefined) {
    if (status === 401 || status === 403) {
      return new RemoteGatewayAdminError('auth', message, status, code ?? undefined);
    }
    if (status === 404 || status === 405 || status === 501) {
      return new RemoteGatewayAdminError('unsupported', message, status, code ?? undefined);
    }
    if (status >= 500) {
      return new RemoteGatewayAdminError('server', message, status, code ?? undefined);
    }
    return new RemoteGatewayAdminError('request', message, status, code ?? undefined);
  }
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'AbortError' || /timed?\s*out/i.test(message)) {
    return new RemoteGatewayAdminError('timeout', message);
  }
  return new RemoteGatewayAdminError('network', message);
}

/**
 * Default transport using the App's E2EE-capable per-record `gatewayEndpointFetch`.
 * Imported dynamically so unit tests running in Bun do not load RN native modules.
 */
async function defaultTransport(
  endpoint: RemoteGatewayAdminEndpoint,
  path: string,
  init: {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH';
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
): Promise<Response> {
  const { gatewayEndpointFetch } = await import('./gateway-client');
  const base = endpoint.url.replace(/\/$/, '');
  return gatewayEndpointFetch(
    endpoint as Parameters<typeof gatewayEndpointFetch>[0],
    `${base}${path}`,
    {
      method: init.method,
      headers: {
        Authorization: `Bearer ${endpoint.token}`,
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      ...(init.signal ? { signal: init.signal } : {}),
    },
    init.timeoutMs ?? ADMIN_REQUEST_TIMEOUT_MS
  );
}

async function readJsonAndText(response: Response): Promise<{ json: unknown; text: string }> {
  const text = await response.text().catch(() => '');
  if (!text) return { json: null, text: '' };
  try {
    return { json: JSON.parse(text) as unknown, text };
  } catch {
    return { json: null, text };
  }
}

async function sendRequest(
  endpoint: RemoteGatewayAdminEndpoint,
  path: string,
  init: {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH';
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
  },
  transport: RemoteAdminFetch = defaultTransport
): Promise<{ status: number; ok: boolean; json: unknown; text: string }> {
  let response: Response;
  try {
    response = await transport(endpoint, path, init);
  } catch (error) {
    throw normalizeAdminError(error);
  }
  const { json, text } = await readJsonAndText(response);
  return { status: response.status, ok: response.ok, json, text };
}

// ---------------------------------------------------------------------------
// 10-minute per-server inspection cache
// ---------------------------------------------------------------------------

interface CachedInspectionEntry {
  channel: string | null;
  cachedAtMs: number;
  inspection: RemoteGatewayInspection;
}

const inspectionCache = new Map<string, CachedInspectionEntry>();

export function getCachedGatewayInspection(
  serverId: string,
  channel?: string | null,
  nowMs: number = Date.now()
): RemoteGatewayInspection | null {
  const entry = inspectionCache.get(serverId);
  if (!entry) return null;
  if (nowMs - entry.cachedAtMs >= REMOTE_UPDATE_CACHE_TTL_MS) {
    inspectionCache.delete(serverId);
    return null;
  }
  const requestedChannel = channel?.trim() || null;
  if (requestedChannel && entry.channel && entry.channel !== requestedChannel) {
    return null;
  }
  if (requestedChannel && !entry.channel && entry.inspection.update?.channel !== requestedChannel) {
    return null;
  }
  return entry.inspection;
}

export function setCachedGatewayInspection(
  serverId: string,
  inspection: RemoteGatewayInspection,
  channel?: string | null,
  nowMs: number = Date.now()
): void {
  inspectionCache.set(serverId, {
    channel: channel?.trim() || inspection.update?.channel || null,
    cachedAtMs: nowMs,
    inspection,
  });
}

export function invalidateGatewayInspectionCache(serverId?: string): void {
  if (serverId === undefined) {
    inspectionCache.clear();
    return;
  }
  inspectionCache.delete(serverId);
}

// ---------------------------------------------------------------------------
// Endpoint operations
// ---------------------------------------------------------------------------

/** `GET /api/meta` against a specific `GatewayRecord`. */
export async function fetchRemoteGatewayMeta(
  endpoint: RemoteGatewayAdminEndpoint,
  options?: RemoteAdminRequestOptions
): Promise<RemoteGatewayMeta> {
  const res = await sendRequest(
    endpoint,
    '/api/meta',
    { method: 'GET', signal: options?.signal, timeoutMs: options?.timeoutMs },
    options?.transport
  );
  if (!res.ok) {
    throw mapRemoteGatewayHttpError(res.status, res.json, res.text);
  }
  const meta = parseRemoteGatewayMeta(res.json);
  if (!meta) {
    throw new RemoteGatewayAdminError('request', 'Invalid /api/meta response from Gateway.');
  }
  return meta;
}

/** `GET /api/system/update` (optional `?channel=stable|preview`). */
export async function fetchRemoteUpdateStatus(
  endpoint: RemoteGatewayAdminEndpoint,
  options?: RemoteAdminRequestOptions & { channel?: RemoteUpdateChannel | string }
): Promise<RemoteUpdateStatus> {
  const channel = options?.channel?.trim();
  const path = channel
    ? `/api/system/update?channel=${encodeURIComponent(channel)}`
    : '/api/system/update';
  const res = await sendRequest(
    endpoint,
    path,
    { method: 'GET', signal: options?.signal, timeoutMs: options?.timeoutMs },
    options?.transport
  );
  if (!res.ok) {
    throw mapRemoteGatewayHttpError(res.status, res.json, res.text);
  }
  const parsed = parseRemoteUpdateStatus(res.json);
  if (!parsed) {
    throw new RemoteGatewayAdminError(
      'request',
      'Invalid /api/system/update response from Gateway.'
    );
  }
  return parsed;
}

/**
 * `GET /api/fleet/settings` with graceful 404 fallback to `GET /api/peers`
 * when `fleet_peers` is advertised, or `{ supported: false, acceptDelegations: null }`
 * when the Gateway lacks fleet settings.
 */
export async function fetchRemoteFleetSettings(
  endpoint: RemoteGatewayAdminEndpoint,
  options?: RemoteAdminRequestOptions & { capabilities?: readonly string[] }
): Promise<RemoteFleetSettingsResult> {
  if (options?.capabilities && !hasRemoteFleetSettingsCapability(options.capabilities)) {
    return { supported: false, acceptDelegations: null };
  }
  const res = await sendRequest(
    endpoint,
    '/api/fleet/settings',
    { method: 'GET', signal: options?.signal, timeoutMs: options?.timeoutMs },
    options?.transport
  );
  if (res.ok) {
    const rec = asRecord(res.json);
    if (typeof rec?.accept_delegations === 'boolean') {
      return { supported: true, acceptDelegations: rec.accept_delegations };
    }
    return { supported: false, acceptDelegations: null };
  }
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    if (hasFleetPeers(options?.capabilities)) {
      const peersRes = await sendRequest(
        endpoint,
        '/api/peers',
        { method: 'GET', signal: options?.signal, timeoutMs: options?.timeoutMs },
        options?.transport
      );
      if (peersRes.ok) {
        const rec = asRecord(peersRes.json);
        if (typeof rec?.accept_delegations === 'boolean') {
          return { supported: true, acceptDelegations: rec.accept_delegations };
        }
      }
    }
    return { supported: false, acceptDelegations: null };
  }
  throw mapRemoteGatewayHttpError(res.status, res.json, res.text);
}

/** `PUT /api/fleet/settings` (`{ accept_delegations }`). */
export async function updateRemoteFleetSettings(
  endpoint: RemoteGatewayAdminEndpoint,
  acceptDelegations: boolean,
  options?: RemoteAdminRequestOptions
): Promise<boolean> {
  const res = await sendRequest(
    endpoint,
    '/api/fleet/settings',
    {
      method: 'PUT',
      body: { accept_delegations: acceptDelegations },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    },
    options?.transport
  );
  if (!res.ok) {
    throw mapRemoteGatewayHttpError(res.status, res.json, res.text);
  }
  const rec = asRecord(res.json);
  const confirmed =
    typeof rec?.accept_delegations === 'boolean' ? rec.accept_delegations : acceptDelegations;
  const cached = inspectionCache.get(endpoint.serverId);
  if (cached) {
    inspectionCache.set(endpoint.serverId, {
      ...cached,
      inspection: {
        ...cached.inspection,
        fleetSettingsSupported: true,
        acceptDelegations: confirmed,
        fleetSettingsError: null,
      },
    });
  }
  return confirmed;
}

/** `PATCH /api/meta` (`{ label }`) to update the remote Gateway's own label. */
export async function patchRemoteGatewayLabel(
  endpoint: RemoteGatewayAdminEndpoint,
  label: string,
  options?: RemoteAdminRequestOptions
): Promise<string> {
  const trimmed = label.trim();
  if (!trimmed) {
    throw new RemoteGatewayAdminError('request', 'Enter a computer name.');
  }
  const res = await sendRequest(
    endpoint,
    '/api/meta',
    {
      method: 'PATCH',
      body: { label: trimmed },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    },
    options?.transport
  );
  if (!res.ok) {
    throw mapRemoteGatewayHttpError(res.status, res.json, res.text);
  }
  const confirmed = trimmedString(asRecord(res.json)?.label) ?? trimmed;
  const cached = inspectionCache.get(endpoint.serverId);
  if (cached) {
    inspectionCache.set(endpoint.serverId, {
      ...cached,
      inspection: {
        ...cached.inspection,
        meta: { ...cached.inspection.meta, label: confirmed },
      },
    });
  }
  return confirmed;
}

/**
 * Inspect a remote Gateway's metadata, update readiness (gated on
 * `remote_gateway_update_v1`), and fleet delegation setting, using a 10-minute
 * per-server cache unless `force: true`.
 */
export async function inspectRemoteGateway(
  endpoint: RemoteGatewayAdminEndpoint,
  options?: RemoteAdminRequestOptions & {
    channel?: RemoteUpdateChannel | string;
    force?: boolean;
    nowMs?: () => number;
  }
): Promise<RemoteGatewayInspection> {
  const now = options?.nowMs ?? Date.now;
  const requestedChannel = options?.channel?.trim() || null;
  if (!options?.force) {
    const cached = getCachedGatewayInspection(endpoint.serverId, requestedChannel, now());
    if (cached) return cached;
  }

  const meta = await fetchRemoteGatewayMeta(endpoint, options);
  let supportsRemoteUpdate = hasRemoteGatewayUpdate(meta.capabilities);
  let upgradeRequired = !supportsRemoteUpdate;
  let update: RemoteUpdateStatus | null = null;

  if (supportsRemoteUpdate) {
    try {
      update = await fetchRemoteUpdateStatus(endpoint, {
        ...options,
        ...(requestedChannel ? { channel: requestedChannel } : {}),
      });
    } catch (error) {
      const normalized = normalizeAdminError(error);
      if (normalized.kind === 'unsupported') {
        supportsRemoteUpdate = false;
        upgradeRequired = true;
        update = null;
      } else {
        throw normalized;
      }
    }
  }

  let fleetSettingsSupported = false;
  let acceptDelegations: boolean | null = null;
  let fleetSettingsError: string | null = null;

  if (hasRemoteFleetSettingsCapability(meta.capabilities)) {
    try {
      const fleet = await fetchRemoteFleetSettings(endpoint, {
        ...options,
        capabilities: meta.capabilities,
      });
      fleetSettingsSupported = fleet.supported;
      acceptDelegations = fleet.acceptDelegations;
    } catch (error) {
      fleetSettingsError = normalizeAdminError(error).message;
    }
  }

  const checkedAtMs = now();
  const inspection: RemoteGatewayInspection = {
    serverId: endpoint.serverId,
    checkedAtMs,
    meta,
    supportsRemoteUpdate,
    upgradeRequired,
    update,
    fleetSettingsSupported,
    acceptDelegations,
    fleetSettingsError,
  };
  setCachedGatewayInspection(endpoint.serverId, inspection, requestedChannel, checkedAtMs);
  return inspection;
}

/** `POST /api/system/update` (gated on `remote_gateway_update_v1`). */
export async function triggerRemoteGatewayUpdate(
  endpoint: RemoteGatewayAdminEndpoint,
  options?: RemoteAdminRequestOptions & {
    capabilities?: readonly string[];
    channel?: RemoteUpdateChannel | string;
    confirmBusy?: boolean;
  }
): Promise<RemoteGatewayOpResult> {
  if (options?.capabilities && !hasRemoteGatewayUpdate(options.capabilities)) {
    throw new RemoteGatewayAdminError(
      'unsupported',
      'This Gateway needs a manual upgrade before supporting remote updates (remote_gateway_update_v1).'
    );
  }
  const channel = options?.channel?.trim();
  const body = {
    ...(channel ? { channel } : {}),
    confirm_busy: options?.confirmBusy === true,
  };
  const res = await sendRequest(
    endpoint,
    '/api/system/update',
    { method: 'POST', body, signal: options?.signal, timeoutMs: options?.timeoutMs },
    options?.transport
  );
  const result = parseRemoteGatewayOpResult(res.status, res.json, res.text);
  if (result.kind === 'accepted' || result.kind === 'up_to_date') {
    invalidateGatewayInspectionCache(endpoint.serverId);
  }
  return result;
}

/** `POST /api/system/restart` (gated on `remote_gateway_update_v1`). */
export async function triggerRemoteGatewayRestart(
  endpoint: RemoteGatewayAdminEndpoint,
  options?: RemoteAdminRequestOptions & {
    capabilities?: readonly string[];
    confirmBusy?: boolean;
  }
): Promise<RemoteGatewayOpResult> {
  if (options?.capabilities && !hasRemoteGatewayUpdate(options.capabilities)) {
    throw new RemoteGatewayAdminError(
      'unsupported',
      'This Gateway needs a manual upgrade before supporting remote restarts (remote_gateway_update_v1).'
    );
  }
  const res = await sendRequest(
    endpoint,
    '/api/system/restart',
    {
      method: 'POST',
      body: { confirm_busy: options?.confirmBusy === true },
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    },
    options?.transport
  );
  const result = parseRemoteGatewayOpResult(res.status, res.json, res.text);
  if (result.kind === 'accepted') {
    invalidateGatewayInspectionCache(endpoint.serverId);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Post-restart / post-update lifecycle state machine & reconnection poller
// ---------------------------------------------------------------------------

export type RemoteAdminAction = 'update' | 'restart';

export type RemoteGatewayLifecycleState =
  | { kind: 'idle' }
  | {
      kind: 'confirming_busy';
      action: RemoteAdminAction;
      channel?: string;
      conflict: RemoteBusyConflict;
    }
  | {
      kind: 'submitting';
      action: RemoteAdminAction;
    }
  | {
      kind: 'reconnecting';
      action: RemoteAdminAction;
      previousGeneration: string | null;
      previousVersion: string | null;
      targetVersion: string | null;
      sawOffline: boolean;
      attempts: number;
    }
  | {
      kind: 'completed';
      action: RemoteAdminAction;
      meta: RemoteGatewayMeta;
      versionChanged: boolean;
    }
  | {
      kind: 'failed';
      action: RemoteAdminAction;
      reason: string;
    };

export type RemoteGatewayLifecycleEvent =
  | {
      type: 'request_busy_confirm';
      action: RemoteAdminAction;
      channel?: string;
      conflict: RemoteBusyConflict;
    }
  | { type: 'dismiss_busy_confirm' }
  | { type: 'submit'; action: RemoteAdminAction }
  | {
      type: 'accepted';
      action: RemoteAdminAction;
      previousGeneration: string | null;
      previousVersion: string | null;
      targetVersion: string | null;
    }
  | { type: 'up_to_date' }
  | { type: 'poll_progress'; sawOffline: boolean; attempts: number }
  | {
      type: 'reconnected';
      action: RemoteAdminAction;
      meta: RemoteGatewayMeta;
      versionChanged: boolean;
    }
  | { type: 'failed'; action: RemoteAdminAction; reason: string }
  | { type: 'reset' };

export const INITIAL_REMOTE_LIFECYCLE: RemoteGatewayLifecycleState = { kind: 'idle' };

/** Pure state machine for remote update/restart confirmation, dispatch, and reconnect. */
export function reduceRemoteGatewayLifecycle(
  state: RemoteGatewayLifecycleState,
  event: RemoteGatewayLifecycleEvent
): RemoteGatewayLifecycleState {
  switch (event.type) {
    case 'request_busy_confirm':
      return {
        kind: 'confirming_busy',
        action: event.action,
        ...(event.channel ? { channel: event.channel } : {}),
        conflict: event.conflict,
      };
    case 'dismiss_busy_confirm':
      return state.kind === 'confirming_busy' ? INITIAL_REMOTE_LIFECYCLE : state;
    case 'submit':
      return { kind: 'submitting', action: event.action };
    case 'accepted':
      return {
        kind: 'reconnecting',
        action: event.action,
        previousGeneration: event.previousGeneration,
        previousVersion: event.previousVersion,
        targetVersion: event.targetVersion,
        sawOffline: false,
        attempts: 0,
      };
    case 'up_to_date':
    case 'reset':
      return INITIAL_REMOTE_LIFECYCLE;
    case 'poll_progress':
      if (state.kind !== 'reconnecting') return state;
      return {
        ...state,
        sawOffline: state.sawOffline || event.sawOffline,
        attempts: event.attempts,
      };
    case 'reconnected':
      return {
        kind: 'completed',
        action: event.action,
        meta: event.meta,
        versionChanged: event.versionChanged,
      };
    case 'failed':
      return {
        kind: 'failed',
        action: event.action,
        reason: event.reason,
      };
  }
}

/**
 * True once `/api/meta` proves a new Gateway process is serving:
 * - generation / boot_id changed from the pre-action generation, OR
 * - version changed from the pre-action version, OR
 * - no generation was reported before and the Gateway went offline before answering again.
 */
export function hasGatewayRestarted(input: {
  previousGeneration: string | null;
  previousVersion: string | null;
  sawOffline: boolean;
  meta: RemoteGatewayMeta;
}): boolean {
  if (input.previousGeneration && input.meta.generation) {
    return input.meta.generation !== input.previousGeneration;
  }
  if (input.previousVersion && input.meta.version && input.meta.version !== input.previousVersion) {
    return true;
  }
  return input.sawOffline;
}

export type PollGatewayReconnectResult =
  | {
      ok: true;
      meta: RemoteGatewayMeta;
      versionChanged: boolean;
      attempts: number;
    }
  | {
      ok: false;
      reason: 'aborted' | 'timeout' | 'auth';
      message: string;
      attempts: number;
    };

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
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
 * Poll `GET /api/meta` after `POST /api/system/update` or `POST /api/system/restart`
 * until the Gateway comes back online with a new generation/version.
 */
export async function pollGatewayReconnect(
  endpoint: RemoteGatewayAdminEndpoint,
  options: {
    action: RemoteAdminAction;
    previousGeneration: string | null;
    previousVersion: string | null;
    initialDelayMs?: number;
    intervalMs?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    transport?: RemoteAdminFetch;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    nowMs?: () => number;
    onProgress?: (progress: { sawOffline: boolean; attempts: number }) => void;
  }
): Promise<PollGatewayReconnectResult> {
  const now = options.nowMs ?? Date.now;
  const sleep = options.sleep ?? sleepWithSignal;
  const initialDelayMs =
    options.initialDelayMs ??
    (options.action === 'update'
      ? DEFAULT_UPDATE_POLL_INITIAL_DELAY_MS
      : DEFAULT_RESTART_POLL_INITIAL_DELAY_MS);
  const intervalMs = options.intervalMs ?? DEFAULT_RECONNECT_POLL_INTERVAL_MS;
  const timeoutMs =
    options.timeoutMs ??
    (options.action === 'update'
      ? DEFAULT_UPDATE_POLL_TIMEOUT_MS
      : DEFAULT_RESTART_POLL_TIMEOUT_MS);

  const deadline = now() + timeoutMs;
  let sawOffline = false;
  let attempts = 0;

  await sleep(initialDelayMs, options.signal);

  while (!options.signal?.aborted) {
    attempts += 1;
    try {
      const meta = await fetchRemoteGatewayMeta(endpoint, {
        signal: options.signal,
        transport: options.transport,
        timeoutMs: RECONNECT_PROBE_TIMEOUT_MS,
      });
      if (
        hasGatewayRestarted({
          previousGeneration: options.previousGeneration,
          previousVersion: options.previousVersion,
          sawOffline,
          meta,
        })
      ) {
        const versionChanged =
          Boolean(options.previousVersion) &&
          Boolean(meta.version) &&
          meta.version !== options.previousVersion;
        return { ok: true, meta, versionChanged, attempts };
      }
      options.onProgress?.({ sawOffline, attempts });
    } catch (error) {
      if (options.signal?.aborted) {
        return { ok: false, reason: 'aborted', message: 'Cancelled.', attempts };
      }
      const normalized = normalizeAdminError(error);
      if (normalized.kind === 'auth') {
        return { ok: false, reason: 'auth', message: normalized.message, attempts };
      }
      sawOffline = true;
      options.onProgress?.({ sawOffline, attempts });
    }

    if (now() >= deadline) {
      return {
        ok: false,
        reason: 'timeout',
        message: 'Timed out waiting for Gateway to come back online.',
        attempts,
      };
    }
    const remaining = Math.max(0, deadline - now());
    await sleep(Math.min(intervalMs, remaining), options.signal);
  }

  return { ok: false, reason: 'aborted', message: 'Cancelled.', attempts };
}
