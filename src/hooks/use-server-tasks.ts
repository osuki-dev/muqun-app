import { withTaskAncestors } from '@/lib/agent-task-sessions';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useLingui } from '@lingui/react/macro';

import { demoTasks, DEMO_SERVER_ID, isDemoActive, isDemoRecord } from '@/lib/demo-gateway';
import { configuredGatewayServerId } from '@/lib/gateway-client';
import type { GatewayRecord } from '@/lib/gateway-storage';
import { WS_EVENTS_CAPABILITY, type GatewaySocketState } from '@/lib/gateway-socket';
import { gatewaySocketFor } from '@/lib/gateway-socket-runtime';
import { applyListAnswer, isTaskChannelLive } from '@/lib/server-tasks-state';
import {
  cancelTask,
  completeTask,
  deleteTask,
  fetchTaskDefaultCwd,
  fetchTaskView,
  fetchTaskList,
  TASK_DEFAULTS_CAPABILITY,
  TASK_WS_SUBSCRIPTION_CAPABILITY,
  type TaskEndpoint,
  type TaskView,
} from '@/lib/task-ledger';
import { peerServerIdOf } from '@/lib/fleet-peers';
import { useFleetPeers } from '@/stores/fleet-peers';
import { useGatewayConnectionStore } from '@/stores/gateway-connection';
import { useServerCapabilities } from '@/stores/server-capabilities';
import { dismissTaskNotices } from '@/stores/in-app-notifications';
import { useServerTasksStore } from '@/stores/server-tasks';

const NO_TASKS: TaskView[] = [];

/** How a computer's ledger is reached from here, if at all. */
export function taskRouteFor(
  serverId: string
): { kind: 'shared' } | { kind: 'endpoint'; endpoint: TaskEndpoint } | null {
  if (configuredGatewayServerId() === serverId) return { kind: 'shared' };
  const record = useGatewayConnectionStore
    .getState()
    .records.find((entry) => entry.serverId === serverId);
  if (!record || record.sshTunnel || isDemoRecord(record)) return null;
  return { kind: 'endpoint', endpoint: recordEndpoint(record) };
}

/**
 * A task on `serverId` as this phone can see it: from its ledger here, else
 * read; null when that computer is not paired here or does not know the task.
 */
export async function resolveTask(serverId: string, taskId: string): Promise<TaskView | null> {
  const known = useServerTasksStore
    .getState()
    .index[serverId]?.tasks.find((task) => task.taskId === taskId);
  if (known) return known;
  if (isDemoActive() && serverId === DEMO_SERVER_ID) {
    return demoTasks().find((task) => task.taskId === taskId) ?? null;
  }
  const route = taskRouteFor(serverId);
  if (!route) return null;
  return fetchTaskView(taskId, route.kind === 'endpoint' ? route.endpoint : undefined);
}

/** The server id of the computer a mirror runs on, as this phone knows it. */
export function peerServerId(binding: { peerId: string; peerServerId?: string }): string {
  return peerServerIdOf(useFleetPeers.getState().byServer, binding);
}

/** A paired computer's own address and credentials, for a direct request. */
export function recordEndpoint(record: GatewayRecord): TaskEndpoint {
  return {
    url: record.url,
    token: record.token,
    ...(record.deviceId ? { deviceId: record.deviceId } : {}),
    ...(record.transportKey ? { transportKey: record.transportKey } : {}),
    ...(record.transport ? { transport: record.transport } : {}),
  };
}
const noSubscription = () => () => {};

export type ServerTasks = {
  tasks: TaskView[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Whether changes arrive by themselves; false means "updates when you reopen". */
  live: boolean;
};

/**
 * A paired computer's task ledger: fetched on mount and whenever the app
 * returns to the foreground, and kept current by `task.updated` frames while
 * the gateway's socket is open.
 *
 * The HTTP refresh is never skipped for the socket's sake. A gateway without
 * `ws_events`, the demo, or a socket closed in the background all still get a
 * list that is true as of the moment the sheet opened (review focus 1).
 */
/** A list read this recently is what a socket subscribing now would read again. */
const TASK_LIST_FRESH_MS = 2_000;

async function fetchTasksWithAncestors(endpoint?: TaskEndpoint): Promise<TaskView[] | null> {
  const recent = await fetchTaskList({ limit: 100, ...(endpoint ? { endpoint } : {}) });
  return recent ? withTaskAncestors(recent, (id) => fetchTaskView(id, endpoint)) : recent;
}

export function useServerTasks(serverId: string | null): ServerTasks {
  const tasks = useServerTasksStore((state) =>
    serverId ? (state.index[serverId]?.tasks ?? NO_TASKS) : NO_TASKS
  );
  const replace = useServerTasksStore((state) => state.replace);
  const upsert = useServerTasksStore((state) => state.upsert);
  const remove = useServerTasksStore((state) => state.remove);
  const setDefaultCwd = useServerTasksStore((state) => state.setDefaultCwd);
  const wsEvents = useServerCapabilities((state) =>
    serverId ? state.byServer[serverId]?.includes(WS_EVENTS_CAPABILITY) === true : false
  );
  // Task frames alone, without every session's traffic, where the gateway can.
  const tasksOnly = useServerCapabilities((state) =>
    serverId ? state.byServer[serverId]?.includes(TASK_WS_SUBSCRIPTION_CAPABILITY) === true : false
  );
  // Where its next task runs, on a gateway that says so.
  const reportsDefaults = useServerCapabilities((state) =>
    serverId ? state.byServer[serverId]?.includes(TASK_DEFAULTS_CAPABILITY) === true : false
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** A slower answer for an earlier request must not overwrite a newer one. */
  const requestRef = useRef(0);
  /** When the list was last read back, so a socket subscribing right after mount does not read it again. */
  const readAtRef = useRef(0);

  const refresh = useCallback(async () => {
    if (isDemoActive() && serverId === DEMO_SERVER_ID) {
      replace(serverId, demoTasks(), Date.now());
      setError(null);
      setLoading(false);
      return;
    }
    // The selected computer is asked through the shared client; any other one
    // through its own stored address, so its tasks are filed under its own id.
    // A computer reached only through an SSH tunnel is not asked from here.
    const route = serverId ? taskRouteFor(serverId) : null;
    if (!serverId || !route) {
      setLoading(false);
      return;
    }
    const request = ++requestRef.current;
    const requestedAtMs = Date.now();
    setLoading(true);
    const endpoint = route.kind === 'endpoint' ? route.endpoint : undefined;
    // The default folder too: only a task-only socket hears `defaults`
    // frames, and the selected computer's socket may carry its sessions as
    // well. A failed read leaves what was last said.
    if (reportsDefaults) {
      void fetchTaskDefaultCwd(endpoint).then((cwd) => {
        if (cwd && request === requestRef.current) setDefaultCwd(serverId, cwd);
      });
    }
    try {
      const list = await fetchTasksWithAncestors(endpoint);
      if (request !== requestRef.current) return;
      readAtRef.current = Date.now();
      // A failed read keeps the list already held and says so.
      applyListAnswer(list, {
        replace: (tasks) => replace(serverId, tasks, requestedAtMs),
        ok: () => setError(null),
        fail: () => setError('unavailable'),
      });
    } catch (failure) {
      if (request !== requestRef.current) return;
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    if (request === requestRef.current) setLoading(false);
  }, [serverId, replace, setDefaultCwd, reportsDefaults]);

  useEffect(() => {
    void refresh();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refresh();
    });
    return () => {
      subscription.remove();
      // Discard an answer that lands after this effect is gone.
      requestRef.current += 1;
    };
  }, [refresh]);

  const demo = isDemoActive();
  // One socket per computer: the selected one's is the workbench's own, and
  // any other is the same class opened against the stored record, carrying
  // task frames only (nothing else listens to it).
  const socket =
    serverId && wsEvents && !demo && taskRouteFor(serverId) ? gatewaySocketFor(serverId) : null;

  useEffect(() => {
    if (!socket || !serverId) return;
    return socket.watchTasks(
      {
        // Task state does not resolve forms: async questions can remain open
        // while the agent works. Only the form's own resolution clears it.
        onTaskUpdated: (task) => {
          upsert(serverId, task);
          void withTaskAncestors([task], (id) => resolveTask(serverId, id)).then((tasks) => {
            for (const parent of tasks.slice(1)) upsert(serverId, parent);
          });
        },
        // Deleted here or on another device: the row goes.
        onTaskDeleted: (taskId) => remove(serverId, taskId),
        // After every (re)connect: whatever changed while it was down. Not
        // after the first connect on the heels of the mount read, which
        // asked the same list a moment ago.
        onSubscribed: () => {
          if (Date.now() - readAtRef.current > TASK_LIST_FRESH_MS) void refresh();
        },
        // The gateway dropped frames for this socket; a task may have changed
        // in them, and the frame that said so is gone.
        onResync: () => void refresh(),
        onDefaults: (cwd) => setDefaultCwd(serverId, cwd),
      },
      { tasksOnly }
    );
  }, [socket, serverId, upsert, remove, refresh, tasksOnly, setDefaultCwd]);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!socket) return noSubscription();
      const off = socket.onStateChange(onChange);
      return () => {
        off();
      };
    },
    [socket]
  );
  const socketState = useSyncExternalStore<GatewaySocketState | null>(
    subscribe,
    () => socket?.state ?? null
  );

  return {
    tasks,
    loading,
    error,
    refresh,
    live: isTaskChannelLive({ wsEvents, demo, socketState }),
  };
}

/**
 * Cancel an open task or confirm a paused one done: the row shows the outcome
 * at once and goes back if the gateway refuses (the caller says why).
 */
export function useTaskAction(
  serverId: string | null
): (task: TaskView, action: 'cancel' | 'complete') => Promise<void> {
  const { t } = useLingui();
  const upsert = useServerTasksStore((state) => state.upsert);
  const replace = useServerTasksStore((state) => state.replace);
  return useCallback(
    async (task: TaskView, action: 'cancel' | 'complete') => {
      if (!serverId) return;
      // A computer this device cannot reach directly (a tunnel no longer
      // selected) is not asked through the shared client, which is another one.
      const route = taskRouteFor(serverId);
      if (!route) throw new Error(t`Computer unavailable.`);
      const endpoint = route.kind === 'endpoint' ? route.endpoint : undefined;
      // At the task's own time: a newer frame from the gateway still wins, and
      // putting the old view back on failure replaces only this guess. Settled
      // now, so an old task does not leave Home before the gateway answers.
      upsert(serverId, {
        ...task,
        state: action === 'cancel' ? 'cancelled' : 'done',
        settledAtMs: Date.now(),
      });
      const call = action === 'cancel' ? cancelTask : completeTask;
      return call(task.taskId, endpoint).then(
        (answer) => {
          if (answer) {
            upsert(serverId, answer);
            return;
          }
          // The gateway no longer knows the task: read the list again.
          // If that read fails too, the guess is taken back.
          const requestedAtMs = Date.now();
          void fetchTaskList({ limit: 100, ...(endpoint ? { endpoint } : {}) }).then(
            async (list) => {
              if (list)
                replace(
                  serverId,
                  await withTaskAncestors(list, (id) => fetchTaskView(id, endpoint)),
                  requestedAtMs
                );
              else upsert(serverId, task);
            }
          );
        },
        (failure: unknown) => {
          upsert(serverId, task);
          throw failure;
        }
      );
    },
    [serverId, upsert, replace, t]
  );
}

/**
 * Delete an ended task: the row goes once the gateway has removed it, never
 * before; a refusal throws for the caller to say in the gateway's words.
 */
export function useTaskDelete(serverId: string | null): (task: TaskView) => Promise<void> {
  const { t } = useLingui();
  const remove = useServerTasksStore((state) => state.remove);
  return useCallback(
    async (task: TaskView) => {
      if (!serverId) return;
      const route = taskRouteFor(serverId);
      if (!route) throw new Error(t`Computer unavailable.`);
      await deleteTask(task.taskId, route.kind === 'endpoint' ? route.endpoint : undefined);
      remove(serverId, task.taskId);
      dismissTaskNotices(task);
    },
    [serverId, remove, t]
  );
}
