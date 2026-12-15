import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Directory, File, Paths } from 'expo-file-system';
import { DeliveryOwnership } from '@/lib/bound-delivery';
import type { GatewayRecord } from '@/lib/gateway-storage';
import { useLatestReader } from '@/hooks/use-render-refs';
import { useAgents } from '@/stores/agents';
import { useGatewayConnectionStore } from '@/stores/gateway-connection';
import { useVoiceInput } from '@/stores/voice-input';

import {
  isBusy,
  markFailed,
  markUploaded,
  markUploading,
  removeEntry,
  requeue,
  stageFiles,
  stageUploadedFiles,
  startableIds,
  uploadedPaths,
  attachmentLimitBytes,
  AttachmentTooLargeError,
  type AttachmentDestination,
  type UploadedAttachment,
} from '@/lib/attachment-queue';
import {
  preparePickedAttachment,
  describeUploadFailure,
  type PendingAttachment,
  type PickedFile,
} from '@/lib/attachments';
import { uploadAttachment } from '@/lib/gateway-client';

export interface AttachmentMemory {
  read: () => PendingAttachment[];
  write: (files: PendingAttachment[]) => void;
  subscribe: (receive: () => void) => () => void;
}

/** A retained draft can outlive selection, but never revocation or repointing. */
function sameUploadRecord(current: GatewayRecord, captured: GatewayRecord): boolean {
  return (
    current.serverId === captured.serverId &&
    current.url === captured.url &&
    current.token === captured.token &&
    current.deviceId === captured.deviceId &&
    current.transport === captured.transport &&
    current.transportKey === captured.transportKey &&
    current.sshTunnel?.hostId === captured.sshTunnel?.hostId &&
    current.sshTunnel?.remoteHost === captured.sshTunnel?.remoteHost &&
    current.sshTunnel?.remotePort === captured.sshTunnel?.remotePort
  );
}

export interface AttachmentUploads {
  attachments: PendingAttachment[];
  /** Stage files and start uploading them straight away. */
  addFiles: (files: PickedFile[]) => void;
  /** Restore files already uploaded on the Gateway without re-uploading them. */
  addUploadedFiles: (files: readonly UploadedAttachment[]) => void;
  capturePicker: () => {
    addFiles: (files: PickedFile[]) => void;
    isCurrent: () => boolean;
  };
  /** Re-send one file that failed, from its own tile. */
  retryUpload: (id: string) => void;
  removeAttachment: (id: string) => void;
  clearAttachments: (acceptedIds?: readonly string[]) => void;
  /** Something is still queued or in flight, which Send has to wait out. */
  uploading: boolean;
  /**
   * Settle: resolve once nothing is queued or in flight, with every uploaded
   * path in strip order, or `null` if any staged file ended in error.
   */
  awaitUploads: () => Promise<string[] | null>;
}

/**
 * Owns the composer's staged attachments and their uploads.
 *
 * Picking is what starts the transfer. By the time Send is tapped the files are
 * usually already on the gateway, so the message goes out immediately instead
 * of holding the send button while several photos climb a home uplink -- which
 * is what the previous upload-on-send arrangement did.
 *
 * The ref is the store and the state is its render mirror. The upload pool
 * reads and writes entries between awaits, and a ref synchronised by an effect
 * would still be showing the previous pass by the time it did.
 */
export function useAttachmentUploads(
  record: GatewayRecord | null,
  /**
   * Where these files are being staged for, recorded on each entry.
   *
   * Nothing in the ordinary send path asserts it -- a composer message goes to
   * whatever terminal is in front of the reader, which is why this stack binds
   * at the record level and clears the queue when the record changes. It is
   * recorded so the stricter caller can check it: a task addressed to an
   * assistant is addressed to one pane on one connection, and
   * `assertAttachmentDestination` is what refuses a queue that has since drifted.
   *
   * Omitting it leaves entries unbound, and an unbound entry is refused by that
   * check rather than treated as bindable anywhere.
   */
  destination?: () => AttachmentDestination | undefined,
  /**
   * Leaving the screen (`blur`) or a change of the selected computer
   * (`switch`) clears the staged files, except while this says to hold them:
   * Home's dock keeps them while a failed send still holds them, over the
   * setup guide it opened itself, and across the switch a failed row's retry
   * makes to its own computer and back.
   */
  holdStaged?: (reason: 'blur' | 'switch') => boolean,
  memory?: AttachmentMemory
): AttachmentUploads {
  // The caps the computer named in discovery, so a staged file is held to
  // what this gateway takes rather than to the app's own number.
  const limits = useAgents((state) =>
    record ? state.index.servers[record.serverId]?.uploads : undefined
  );
  const readLimits = useLatestReader(limits);
  const [attachments, setAttachments] = useState<PendingAttachment[]>(() => memory?.read() ?? []);
  const attachmentsRef = useRef<PendingAttachment[]>(attachments);
  const mountedRef = useRef(true);
  const [ownership] = useState(() => new DeliveryOwnership());
  const destinations = useRef(
    new Map<string, { record: GatewayRecord; isCurrent: () => boolean }>()
  );
  // Sends parked until the queue drains. They are resolved by whichever upload
  // finishes last, so Send never polls.
  const waitingRef = useRef<(() => void)[]>([]);

  const releaseWaiters = useCallback(() => {
    const waiting = waitingRef.current;
    if (waiting.length === 0) return;
    waitingRef.current = [];
    for (const resume of waiting) resume();
  }, []);

  const commit = useCallback(
    (next: PendingAttachment[]) => {
      attachmentsRef.current = next;
      if (mountedRef.current) setAttachments(next);
      memory?.write(next);
      if (!isBusy(next)) releaseWaiters();
    },
    [releaseWaiters, memory]
  );

  // The pump and an upload call each other, so each reaches the other through a
  // ref rather than through a dependency cycle neither could be declared in.
  const pumpRef = useRef<() => void>(() => {});

  const runUpload = useCallback(
    async (id: string) => {
      const entry = attachmentsRef.current.find((item) => item.id === id);
      const destination = destinations.current.get(id);
      if (!entry || !destination || !destination.isCurrent()) return;
      const isCurrent = () =>
        destination.isCurrent() && destinations.current.get(id) === destination;
      commit(markUploading(attachmentsRef.current, id));
      try {
        // Compression sits here rather than at picking so it costs one file at
        // a time, inside the slot the upload pool already handed out: a
        // nine-photo pick re-encodes one at a time instead of decoding nine
        // camera frames at once, and the strip is showing "uploading" while it
        // happens rather than freezing on the picker's return.
        const source = await preparePickedAttachment(
          {
            uri: entry.localUri,
            name: entry.name,
            mime: entry.mime,
            size: entry.size,
            width: entry.width,
            height: entry.height,
          },
          attachmentLimitBytes(entry)
        );
        if (!isCurrent()) return;
        const uploaded = await uploadAttachment(
          destination.record,
          source.uri,
          source.name,
          source.mime,
          isCurrent,
          readLimits()
        );
        if (isCurrent()) commit(markUploaded(attachmentsRef.current, id, uploaded));
      } catch (failure) {
        if (isCurrent())
          commit(
            markFailed(
              attachmentsRef.current,
              id,
              describeUploadFailure(failure),
              failure instanceof AttachmentTooLargeError ? 'too-large' : 'upload'
            )
          );
      }
      // A finished upload frees a slot, so whatever is still queued moves up.
      pumpRef.current();
    },
    [commit, readLimits]
  );

  const pump = useCallback(() => {
    for (const id of startableIds(attachmentsRef.current)) void runUpload(id);
  }, [runUpload]);

  useEffect(() => {
    pumpRef.current = pump;
  }, [pump]);

  useEffect(() => {
    mountedRef.current = true;
    const ownedDestinations = destinations.current;
    return () => {
      mountedRef.current = false;
      ownership.invalidate();
      ownedDestinations.clear();
      // The screen is gone and nothing will resolve these otherwise, so a send
      // that was waiting on the queue is let go rather than left hanging.
      releaseWaiters();
    };
  }, [releaseWaiters, ownership]);

  const capturePicker = useCallback(() => {
    const currentRecord = record;
    const ownsUploads = ownership.capture(() => mountedRef.current);
    // The same computer, not the same object: the store re-reads its records
    // (a resume, a rename) without the connection having changed.
    const isCurrent = () => mountedRef.current;
    const captured = currentRecord
      ? {
          ...currentRecord,
          sshTunnel: currentRecord.sshTunnel ? { ...currentRecord.sshTunnel } : undefined,
        }
      : null;
    return {
      isCurrent,
      addFiles: (files: PickedFile[]) => {
        if (!captured || files.length === 0) {
          console.warn('[attachments] nothing to add', { files: files.length, record: !!captured });
          return;
        }
        // Uploads go to the computer the pick started on; never stage them
        // under a different one.
        if (useGatewayConnectionStore.getState().record?.serverId !== captured.serverId) {
          console.warn('[attachments] computer changed during the pick; dropped');
          return;
        }
        if (!mountedRef.current) {
          console.warn('[attachments] composer gone before the pick landed', files.length);
          return;
        }
        console.warn('[attachments] staging', files.length);
        const previous = attachmentsRef.current;
        const next = stageFiles(previous, files, destination?.(), limits);
        if (memory) {
          const directory = new Directory(Paths.document, 'composer-drafts');
          directory.create({ intermediates: true, idempotent: true });
          for (const entry of next.slice(previous.length)) {
            try {
              const file = new File(
                directory,
                `${encodeURIComponent(entry.id)}-${encodeURIComponent(entry.name)}`
              );
              new File(entry.localUri).copy(file);
              entry.localUri = file.uri;
            } catch {
              entry.status = 'error';
              entry.failure = 'upload';
              entry.error = 'Could not keep this file. Please pick it again.';
            }
          }
        }
        for (const entry of next.slice(previous.length))
          // A retry may temporarily select another computer while explicitly
          // retaining this draft. Its uploads still own this captured endpoint;
          // ordinary switches invalidate ownership through clearAttachments.
          destinations.current.set(entry.id, {
            record: captured,
            isCurrent: ownsUploads,
          });
        commit(next);
        pump();
      },
    };
  }, [record, ownership, commit, pump, destination, limits, memory]);
  const addFiles = useCallback(
    (files: PickedFile[]) => capturePicker().addFiles(files),
    [capturePicker]
  );

  const restoredMemory = useRef<AttachmentMemory | undefined>(undefined);
  useEffect(() => {
    if (!memory || !record) return;
    const restore = () => {
      const saved = memory.read();
      if (JSON.stringify(saved) === JSON.stringify(attachmentsRef.current)) return;
      const next = saved.map((file) =>
        file.status === 'uploading' && !destinations.current.has(file.id)
          ? { ...file, status: 'pending' as const }
          : file
      );
      const ids = new Set(next.map((file) => file.id));
      for (const id of destinations.current.keys())
        if (!ids.has(id)) destinations.current.delete(id);
      attachmentsRef.current = next;
      setAttachments(next);
      for (const file of next)
        if (!file.remotePath && !destinations.current.has(file.id))
          destinations.current.set(file.id, {
            record,
            isCurrent: ownership.capture(() => mountedRef.current),
          });
      pump();
    };
    // Initial pending uploads also need ownership after a process restart.
    if (restoredMemory.current !== memory) {
      ownership.invalidate();
      destinations.current.clear();
      restoredMemory.current = memory;
      attachmentsRef.current = memory
        .read()
        .map((file) =>
          file.status === 'uploading' ? { ...file, status: 'pending' as const } : file
        );
      for (const file of attachmentsRef.current)
        if (!file.remotePath)
          destinations.current.set(file.id, {
            record,
            isCurrent: ownership.capture(() => mountedRef.current),
          });
      commit(attachmentsRef.current);
    }
    restore();
    pump();
    return memory.subscribe(restore);
  }, [memory, record, ownership, pump, commit]);

  const addUploadedFiles = useCallback(
    (files: readonly UploadedAttachment[]) => {
      if (!record || files.length === 0 || !mountedRef.current) return;
      if (useGatewayConnectionStore.getState().record?.serverId !== record.serverId) return;
      const previous = attachmentsRef.current;
      const next = stageUploadedFiles(previous, files, destination?.());
      if (next === previous) return;
      const captured = {
        ...record,
        sshTunnel: record.sshTunnel ? { ...record.sshTunnel } : undefined,
      };
      const ownsUploads = ownership.capture(() => mountedRef.current);
      for (const entry of next.slice(previous.length)) {
        destinations.current.set(entry.id, {
          record: captured,
          isCurrent: ownsUploads,
        });
      }
      commit(next);
    },
    [record, ownership, commit, destination]
  );

  const retryUpload = useCallback(
    (id: string) => {
      commit(requeue(attachmentsRef.current, id));
      pump();
    },
    [commit, pump]
  );

  const removeAttachment = useCallback(
    (id: string) => {
      // Prevent transmission after compression and discard late replies. A
      // request already sent cannot be recalled or safely retried here.
      destinations.current.delete(id);
      commit(removeEntry(attachmentsRef.current, id));
      pump();
    },
    [commit, pump]
  );

  const clearAttachments = useCallback(
    (acceptedIds?: readonly string[]) => {
      if (acceptedIds) {
        const ids = new Set(acceptedIds);
        for (const id of ids) destinations.current.delete(id);
        commit((memory?.read() ?? attachmentsRef.current).filter((file) => !ids.has(file.id)));
      } else {
        ownership.invalidate();
        destinations.current.clear();
        commit([]);
      }
    },
    [commit, ownership, memory]
  );

  useFocusEffect(
    useCallback(
      () => () => {
        // Dictation temporarily covers the same composer; it is not a new destination.
        if (memory || useVoiceInput.getState().request || holdStaged?.('blur')) return;
        if (attachmentsRef.current.length) console.warn('[attachments] cleared on blur');
        clearAttachments();
      },
      [clearAttachments, holdStaged, memory]
    )
  );
  useEffect(
    () =>
      useGatewayConnectionStore.subscribe((next, previous) => {
        const revoked = [...destinations.current.values()].some(
          (destination) =>
            !next.records.some((record) => sameUploadRecord(record, destination.record))
        );
        // A re-read of the same computer (a resume, a rename) is not a switch.
        const switched =
          next.record !== previous.record &&
          !(next.record && previous.record && sameUploadRecord(next.record, previous.record));
        if (revoked || (switched && !memory && !holdStaged?.('switch'))) {
          if (attachmentsRef.current.length)
            console.warn('[attachments] cleared on switch', { revoked, switched });
          clearAttachments();
        }
      }),
    [clearAttachments, holdStaged, memory]
  );

  const awaitUploads = useCallback(
    () =>
      new Promise<string[] | null>((resolve) => {
        const settle = () => resolve(uploadedPaths(attachmentsRef.current));
        if (!isBusy(attachmentsRef.current)) {
          settle();
          return;
        }
        waitingRef.current.push(settle);
      }),
    []
  );

  return {
    attachments,
    addFiles,
    addUploadedFiles,
    capturePicker,
    retryUpload,
    removeAttachment,
    clearAttachments,
    uploading: isBusy(attachments),
    awaitUploads,
  };
}
