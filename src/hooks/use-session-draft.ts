import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import {
  chooseDraft,
  readDraft,
  subscribeDraft,
  syncDraft,
  writeDraft,
} from '@/stores/session-drafts';

export function useSessionDraft(serverId: string, agentId: string, asid: string, visible: boolean) {
  const scope = useMemo(() => ({ serverId, agentId, asid }), [serverId, agentId, asid]);
  const subscribe = useMemo(() => (notify: () => void) => subscribeDraft(scope, notify), [scope]);
  const snapshot = useMemo(() => () => readDraft(scope), [scope]);
  const entry = useSyncExternalStore(subscribe, snapshot);
  const memory = useMemo(
    () => ({
      read: () => readDraft(scope).text,
      write: (text: string) => writeDraft(scope, text),
      subscribe: (receive: (text: string) => void) =>
        subscribeDraft(scope, () => receive(readDraft(scope).text)),
    }),
    [scope]
  );
  useEffect(() => {
    if (!visible) return;
    void syncDraft(scope);
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void syncDraft(scope);
    }, 5000);
    const activity = AppState.addEventListener('change', () => {
      void syncDraft(scope);
    });
    return () => {
      clearInterval(timer);
      activity.remove();
      void syncDraft(scope);
    };
  }, [scope, visible]);
  return { memory, entry, choose: (version: 'local' | 'remote') => chooseDraft(scope, version) };
}
