import { createMMKV } from 'react-native-mmkv';
import {
  gatewayEndpointFetch,
  isGatewayEncryptionDisabled,
  withRecordBaseUrl,
} from '@/lib/gateway-client';
import { useGatewayConnectionStore } from './gateway-connection';
import { useServerCapabilities } from './server-capabilities';
import {
  acknowledgeDraft,
  draftWrite,
  editDraft,
  parseSharedDraft,
  receiveDraft,
  type LocalDraft,
} from '@/lib/session-draft';

export type DraftScope = { serverId: string; agentId: string; asid: string };
export type DraftEntry = LocalDraft & {
  status?: 'saving' | 'saved' | 'offline' | 'local' | 'conflict';
};
const entries = new Map<string, DraftEntry>();
const listeners = new Map<string, Set<() => void>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const flights = new Map<string, Promise<void>>();
const SAVE_DELAY_MS = 1500;
let storage: ReturnType<typeof createMMKV> | undefined;
function store() {
  if (!storage) {
    try {
      storage = createMMKV({ id: 'muqun.session-drafts' });
    } catch {
      /* Older binaries keep memory until upgraded. */
    }
  }
  return storage;
}
export function draftKey(scope: DraftScope): string {
  return JSON.stringify([scope.serverId, scope.agentId, scope.asid]);
}
export function readDraft(scope: DraftScope): DraftEntry {
  const key = draftKey(scope);
  let entry = entries.get(key);
  if (!entry) {
    try {
      const raw = store()?.getString(key);
      const saved = raw ? JSON.parse(raw) : undefined;
      if (saved && typeof saved.text === 'string')
        entry = {
          text: saved.text,
          edited: saved.edited === true,
          base: saved.base ? parseSharedDraft(saved.base) : undefined,
          conflict: saved.conflict ? parseSharedDraft(saved.conflict) : undefined,
        };
    } catch {
      /* Keep the persisted value untouched if an old format cannot be read. */
    }
    entry ??= { text: '' };
    entries.set(key, entry);
  }
  return entry;
}
function put(scope: DraftScope, entry: DraftEntry) {
  const key = draftKey(scope);
  entries.set(key, entry);
  const serialized = JSON.stringify({
    text: entry.text,
    edited: entry.edited,
    base: entry.base,
    conflict: entry.conflict,
  });
  const storage = store();
  if (storage?.getString(key) !== serialized) storage?.set(key, serialized);
  for (const notify of listeners.get(key) ?? []) notify();
}
export function subscribeDraft(scope: DraftScope, listener: () => void) {
  const key = draftKey(scope);
  const set = listeners.get(key) ?? new Set<() => void>();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(key);
  };
}
export function writeDraft(scope: DraftScope, text: string) {
  const previous = readDraft(scope);
  if (previous.text === text) return;
  put(scope, { ...editDraft(previous, text), status: previous.conflict ? 'conflict' : 'saving' });
  scheduleSave(scope);
}
function scheduleSave(scope: DraftScope) {
  const key = draftKey(scope);
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      void syncDraft(scope);
    }, SAVE_DELAY_MS)
  );
}
export function chooseDraft(scope: DraftScope, version: 'local' | 'remote') {
  const entry = readDraft(scope);
  if (!entry.conflict) return;
  put(scope, {
    text: version === 'remote' ? entry.conflict.text : entry.text,
    base: entry.conflict,
  });
  void syncDraft(scope, true);
}

export function syncDraft(scope: DraftScope, flush = false): Promise<void> {
  const key = draftKey(scope);
  // Background reads must not bypass the typing debounce.
  if (timers.has(key)) {
    if (!flush) return Promise.resolve();
    clearTimeout(timers.get(key));
    timers.delete(key);
  }
  const existing = flights.get(key);
  if (existing) return existing;
  const record = useGatewayConnectionStore
    .getState()
    .records.find((r) => r.serverId === scope.serverId);
  const supported = useServerCapabilities
    .getState()
    .byServer[scope.serverId]?.includes('agent_session_drafts_v1');
  if (!record || !supported || !scope.asid || scope.asid.startsWith('new:')) {
    put(scope, {
      ...readDraft(scope),
      status:
        !scope.asid || scope.asid.startsWith('new:') ? 'saved' : !record ? 'offline' : 'local',
    });
    return Promise.resolve();
  }
  const target = {
    ...record,
    transport: isGatewayEncryptionDisabled() ? undefined : record.transport,
  };
  const path = `/api/agents/${encodeURIComponent(scope.agentId)}/sessions/${encodeURIComponent(scope.asid)}/draft`;
  const request = (patch?: { base_rev: number; text: string }) =>
    withRecordBaseUrl(target, async (baseUrl) => {
      const response = await gatewayEndpointFetch(
        { ...target, url: baseUrl },
        baseUrl + path,
        {
          method: patch ? 'PUT' : 'GET',
          headers: {
            Authorization: `Bearer ${target.token}`,
            ...(patch ? { 'Content-Type': 'application/json' } : {}),
          },
          body: patch ? JSON.stringify(patch) : undefined,
        },
        15_000
      );
      if (!response.ok && response.status !== 409) throw new Error('Draft sync unavailable');
      const json = await response.json();
      return { draft: parseSharedDraft(json?.data ?? json), accepted: response.status !== 409 };
    });
  let synced = false;
  const run = (async () => {
    try {
      const remote = await request();
      let entry = receiveDraft(readDraft(scope), remote.draft);
      put(scope, { ...entry, status: entry.conflict ? 'conflict' : 'saved' });
      // One save per pass. New typing waits for its own debounce instead of
      // keeping an immediate PUT loop alive on a slow connection.
      if (!timers.has(key)) {
        const patch = draftWrite(readDraft(scope));
        if (patch) {
          put(scope, { ...readDraft(scope), status: 'saving' });
          const answer = await request(patch);
          entry = answer.accepted
            ? acknowledgeDraft(readDraft(scope), answer.draft)
            : receiveDraft(readDraft(scope), answer.draft);
          put(scope, { ...entry, status: entry.conflict ? 'conflict' : 'saved' });
        }
      }
      synced = true;
    } catch {
      put(scope, { ...readDraft(scope), status: 'offline' });
    }
  })().finally(() => {
    flights.delete(key);
    if (synced && draftWrite(readDraft(scope)) && !timers.has(key)) scheduleSave(scope);
  });
  flights.set(key, run);
  return run;
}
