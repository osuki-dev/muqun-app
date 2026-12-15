import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import {
  chooseDraft,
  readDraft,
  subscribeDraft,
  syncDraft,
  writeDraft,
  readDraftUploads,
  writeDraftUploads,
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
      attachments: {
        read: () => readDraftUploads(scope),
        write: (files: import('@/lib/attachment-queue').PendingAttachment[]) =>
          writeDraftUploads(scope, files),
        subscribe: (receive: () => void) => subscribeDraft(scope, receive),
      },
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
    }, 15_000);
    const activity = AppState.addEventListener('change', (state) => {
      void syncDraft(scope, state !== 'active');
    });
    return () => {
      clearInterval(timer);
      activity.remove();
      void syncDraft(scope, true);
    };
  }, [scope, visible]);
  return { memory, entry, choose: (version: 'local' | 'remote') => chooseDraft(scope, version) };
}
