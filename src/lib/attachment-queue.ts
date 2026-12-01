import { planImageCompression } from './image-compression';
import type { MessageImageAsset } from './message-images';

/** The native picker's current selection window; not a message-total limit. */
export const MAX_ATTACHMENTS_PER_PICK = 9;

/**
 * The fallback file cap when the Gateway does not advertise its own. Current
 * Gateways budget the encrypted envelope separately from these plaintext bytes.
 */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * A video's own cap on a gateway that does not name one. A gateway that does
 * (`uploads.maxVideoBytes` in discovery, 64 MiB on a current one) is believed
 * instead; until it says, video is held to the same 25 MB as everything else
 * rather than sent to fail.
 */
export const MAX_VIDEO_UPLOAD_BYTES = 25 * 1024 * 1024;

/** `uploads` from discovery: what the gateway takes, in bytes, per type. */
export interface UploadLimits {
  maxBytes?: number;
  maxVideoBytes?: number;
  /** Present when the gateway takes chunked uploads; its caps then replace the single-shot ones. */
  chunked?: ChunkedUploadLimits;
}

/** `uploads.chunked` from discovery. */
export interface ChunkedUploadLimits {
  chunkBytes: number;
  /** Cap for any file except video. */
  maxBytes: number;
  maxVideoBytes: number;
}

/** The cap for a file of this type: the gateway's where it named one, else the app's own. */
export function maxUploadBytesFor(mime: string | undefined, limits?: UploadLimits): number {
  if (limits?.chunked) {
    return mime?.startsWith('video/') ? limits.chunked.maxVideoBytes : limits.chunked.maxBytes;
  }
  return mime?.startsWith('video/')
    ? (limits?.maxVideoBytes ?? MAX_VIDEO_UPLOAD_BYTES)
    : (limits?.maxBytes ?? MAX_UPLOAD_BYTES);
}

/** The cap a staged file is held to: the one it was staged against, else the type's own. */
export function attachmentLimitBytes(
  entry: Pick<PendingAttachment, 'mime' | 'limitBytes'>
): number {
  return entry.limitBytes ?? maxUploadBytesFor(entry.mime);
}

/** A cap as the reader is told it: whole megabytes. */
export function uploadLimitMb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

/**
 * The Gateway admits one large request per device. Keep a multi-file pick
 * queued locally instead of making its own uploads compete for that slot.
 */
export const MAX_CONCURRENT_UPLOADS = 1;

const TOO_LARGE_MESSAGE = 'File too large';

/** The actual prepared bytes exceed the captured destination's file cap. */
export class AttachmentTooLargeError extends Error {
  constructor(readonly limitBytes: number) {
    super(TOO_LARGE_MESSAGE);
    this.name = 'AttachmentTooLargeError';
  }
}

/** A local file could not be prepared or measured; expose no native path details. */
export class AttachmentPreparationError extends Error {
  constructor() {
    super('Attachment preparation failed');
    this.name = 'AttachmentPreparationError';
  }
}

/** A file chosen on the device, before it has been sent anywhere. */
export interface PickedFile {
  uri: string;
  name: string;
  mime: string;
  /** Not every picker reports one; absence skips the client-side size check. */
  size?: number;
  /**
   * Pixel dimensions as the picker reported them. They decide whether the file
   * is worth resizing before upload, and absence only costs the resize.
   */
  width?: number;
  height?: number;
}

/**
 * `pending` is queued rather than merely chosen: the file has been picked and
 * its upload has not started yet, which is only ever a wait for a free slot.
 */
export type AttachmentUploadStatus = 'pending' | 'uploading' | 'done' | 'error';

/**
 * One entry in the composer's attachment strip. `remotePath` is set once the
 * gateway has the file and is what actually gets sent with the message.
 */
export interface PendingAttachment {
  id: string;
  localUri: string;
  name: string;
  mime: string;
  size?: number;
  width?: number;
  height?: number;
  status: AttachmentUploadStatus;
  remotePath?: string;
  /** Authorized Gateway image asset, when restored from an already-uploaded queued prompt. */
  asset?: MessageImageAsset;
  error?: string;
  /**
   * The cap this file was staged against, the gateway's for its type. Absent
   * on a draft staged before the gateway named one; the type's own cap stands.
   */
  limitBytes?: number;
  /**
   * Why `status` is `error`: a file over the cap, which no retry will send,
   * or an upload that failed and may be retried. The strip says which and
   * offers retry only for the second.
   */
  failure?: 'too-large' | 'upload';
  /**
   * What the reader wrote about this file, and what the receiver may do with
   * it. Both are optional and absent for an ordinary composer attachment: they
   * exist so an agent reference -- an image sent as guidance rather than as
   * content -- is the same staged file with two more facts on it, rather than
   * a parallel queue with its own uploads, its own retries and its own strip.
   */
  caption?: string;
  use?: AttachmentUse;
  /** Recorded when the file is staged; see {@link AttachmentDestination}. */
  destination?: AttachmentDestination;
}

/** `reference-only` is the safe default: look at it, do not ship it. */
export type AttachmentUse = 'reference-only' | 'may-include';

/**
 * Where a file was staged to go.
 *
 * The composer binds an upload to the gateway record it was picked for, which
 * is enough for a message addressed to "the terminal in front of me". A task is
 * addressed to one agent in one pane, so it needs the pane and the connection
 * generation too -- otherwise a reconnect, or a switch to another pane, can
 * carry a staged file somewhere it was never meant for. That is the bug commit
 * `bd8288e` fixed, and this is the shape that keeps it fixed while the two
 * staging stacks converge (see `docs/collaboration-composer.md`).
 */
export type AttachmentDestination = {
  serverId: string;
  sessionId: string;
  sourcePaneId: string;
  commandId?: string;
  connectionGeneration: number;
};

/**
 * The placeholder both staging stacks pass for `connectionGeneration`.
 *
 * The field is reserved for a real per-connection counter that neither stack
 * has yet -- `use-agent-collaboration` passes a literal `0` for the same reason.
 * It is a named constant rather than a `0` written out twice because two
 * destinations describing the same place must compare equal, and the moment one
 * side invents its own placeholder they stop doing so.
 */
export const ATTACHMENT_CONNECTION_GENERATION = 0;

export function sameAttachmentDestination(
  a: AttachmentDestination,
  b: AttachmentDestination
): boolean {
  return (
    a.serverId === b.serverId &&
    a.sessionId === b.sessionId &&
    a.sourcePaneId === b.sourcePaneId &&
    a.commandId === b.commandId &&
    a.connectionGeneration === b.connectionGeneration
  );
}

/**
 * Every staged file still belongs where it was staged.
 *
 * Throws rather than filtering: a task assembled from a queue that has drifted
 * is not a smaller task, it is the wrong task. An unbound entry is refused for
 * the same reason -- silently treating "no destination recorded" as "any
 * destination will do" is exactly the hole this closes.
 */
export function assertAttachmentDestination(
  queue: readonly PendingAttachment[],
  active: AttachmentDestination
): void {
  for (const entry of queue) {
    if (!entry.destination || !sameAttachmentDestination(entry.destination, active))
      throw new Error('Reference destination changed');
  }
}

let attachmentCounter = 0;

/** Ids only need to be unique within one composer, not across sessions. */
export function nextAttachmentId(): string {
  attachmentCounter += 1;
  return `attachment-${Date.now().toString(36)}-${attachmentCounter}`;
}

export function isImageAttachment(mime: string): boolean {
  return mime.startsWith('image/');
}

/**
 * The composer's upload queue, as plain transitions over a list.
 *
 * Uploading starts when a file is picked rather than when the message is sent,
 * so by the time Send is tapped the paths usually already exist and the message
 * can go out at once. That only works if every entry carries its own state:
 * one photo failing has to leave the other eight alone, and a retry has to be
 * something the user can aim at a single tile.
 *
 * These are pure functions over the list because the ordering rules -- which
 * entry may start, when the queue counts as settled, whether the set of paths
 * is complete -- are the part worth testing, and they are much easier to test
 * without a running React tree around them.
 */

/**
 * Add picks to the queue as `pending`, which means queued rather than merely
 * chosen: the pump starts them immediately afterwards.
 *
 * A known-oversized pick is failed here, before any socket is opened, so the
 * user learns at selection instead of after streaming the file into a refusal.
 */
export function stageFiles(
  queue: PendingAttachment[],
  files: PickedFile[],
  /** Omitted by the composer, which binds at the record level instead. */
  destination?: AttachmentDestination,
  /** The gateway's caps, where its discovery named them. */
  limits?: UploadLimits
): PendingAttachment[] {
  if (files.length === 0) return queue;
  return [
    ...queue,
    ...files.map((file) => {
      const limitBytes = maxUploadBytesFor(file.mime, limits);
      // Compressible originals are admitted to the serial preparation slot.
      // The prepared file, including a codec fallback, is checked before upload.
      const tooLarge =
        file.size !== undefined && file.size > limitBytes && !planImageCompression(file);
      return {
        id: nextAttachmentId(),
        destination,
        localUri: file.uri,
        name: file.name,
        mime: file.mime,
        size: file.size,
        limitBytes,
        width: file.width,
        height: file.height,
        status: tooLarge ? ('error' as const) : ('pending' as const),
        error: tooLarge ? TOO_LARGE_MESSAGE : undefined,
        ...(tooLarge ? { failure: 'too-large' as const } : {}),
      };
    }),
  ];
}

/** A file already uploaded on the Gateway host (e.g. recalled from a queued prompt). */
export interface UploadedAttachment {
  remotePath: string;
  name: string;
  mime: string;
  /** Local or inline data URI when available; otherwise rendered from `asset` or `/api/uploads`. */
  localUri?: string;
  asset?: MessageImageAsset;
}

/**
 * Add files that are already uploaded on the Gateway host directly in `done`
 * state so they appear in the composer strip without re-uploading. Duplicates
 * sharing the same `remotePath` are skipped.
 */
export function stageUploadedFiles(
  queue: PendingAttachment[],
  files: readonly UploadedAttachment[],
  destination?: AttachmentDestination
): PendingAttachment[] {
  if (files.length === 0) return queue;
  const existing = new Set(queue.map((entry) => entry.remotePath).filter(Boolean));
  const added: PendingAttachment[] = [];
  for (const file of files) {
    if (!file.remotePath || existing.has(file.remotePath)) continue;
    existing.add(file.remotePath);
    added.push({
      id: nextAttachmentId(),
      destination,
      localUri: file.localUri ?? '',
      name: file.name,
      mime: file.mime,
      status: 'done',
      remotePath: file.remotePath,
      ...(file.asset ? { asset: file.asset } : {}),
    });
  }
  return added.length > 0 ? [...queue, ...added] : queue;
}

/**
 * The entries that may begin uploading now: queued ones, in the order they were
 * picked, up to whatever the concurrency limit leaves free. Counting what is
 * already in flight here rather than at the call site is what keeps a retry
 * tapped during a busy queue from opening a fourth socket.
 */
export function startableIds(
  queue: PendingAttachment[],
  maxConcurrent: number = MAX_CONCURRENT_UPLOADS
): string[] {
  const inFlight = queue.filter((entry) => entry.status === 'uploading').length;
  const free = maxConcurrent - inFlight;
  if (free <= 0) return [];
  const ids: string[] = [];
  for (const entry of queue) {
    if (ids.length === free) break;
    if (entry.status === 'pending') ids.push(entry.id);
  }
  return ids;
}

// Patching by id rather than by position means an entry removed mid-upload is
// simply not found, and its result is dropped instead of resurrecting it.
function patch(
  queue: PendingAttachment[],
  id: string,
  changes: Partial<PendingAttachment>
): PendingAttachment[] {
  return queue.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry));
}

export function markUploading(queue: PendingAttachment[], id: string): PendingAttachment[] {
  return patch(queue, id, { status: 'uploading', error: undefined });
}

/**
 * The gateway renames what it stores, so the uploaded name replaces the local
 * one when it has something to say; `remotePath` is what the message carries.
 */
export function markUploaded(
  queue: PendingAttachment[],
  id: string,
  uploaded: { path: string; name?: string }
): PendingAttachment[] {
  const entry = queue.find((item) => item.id === id);
  if (!entry) return queue;
  return patch(queue, id, {
    status: 'done',
    remotePath: uploaded.path,
    name: uploaded.name || entry.name,
    error: undefined,
  });
}

export function markFailed(
  queue: PendingAttachment[],
  id: string,
  message: string,
  failure: 'upload' | 'too-large' = 'upload'
): PendingAttachment[] {
  return patch(queue, id, { status: 'error', failure, error: message });
}

/**
 * Put a failed entry back in the queue. An oversized file is refused again
 * without a round trip, because nothing about it has changed; anything else is
 * worth another go, since most upload failures here are a phone that wandered
 * off the network for a moment.
 */
export function requeue(queue: PendingAttachment[], id: string): PendingAttachment[] {
  const entry = queue.find((item) => item.id === id);
  if (!entry || entry.status === 'uploading' || entry.status === 'done') return queue;
  if (
    entry.failure === 'too-large' ||
    (entry.size !== undefined &&
      entry.size > attachmentLimitBytes(entry) &&
      !planImageCompression({ ...entry, uri: entry.localUri }))
  ) {
    return patch(queue, id, { status: 'error', error: TOO_LARGE_MESSAGE, failure: 'too-large' });
  }
  return patch(queue, id, { status: 'pending', error: undefined, failure: undefined });
}

export function removeEntry(queue: PendingAttachment[], id: string): PendingAttachment[] {
  return queue.filter((entry) => entry.id !== id);
}

/**
 * Describe a staged file: what it is for, and whether the receiver may use it.
 *
 * Annotation is independent of the upload. A caption written while the bytes
 * are still going up must survive the reply that lands after it, so this only
 * ever touches the two fields it names and never the status or the path.
 */
export function annotateEntry(
  queue: PendingAttachment[],
  id: string,
  annotation: { caption?: string; use?: AttachmentUse }
): PendingAttachment[] {
  return queue.map((entry) => (entry.id === id ? { ...entry, ...annotation } : entry));
}

/** Still queued or in flight, which is what Send has to wait out. */
export function isBusy(queue: PendingAttachment[]): boolean {
  return queue.some((entry) => entry.status === 'pending' || entry.status === 'uploading');
}

export function hasFailures(queue: PendingAttachment[]): boolean {
  return queue.some((entry) => entry.status === 'error');
}

/**
 * Every uploaded path in strip order, which is the order they were picked in,
 * so the paths in the message match the tiles the user is looking at.
 *
 * `null` when anything failed: a message that quietly dropped one of four
 * photos is worse than one that was not sent, so the caller stops and says so.
 */
export function uploadedPaths(queue: PendingAttachment[]): string[] | null {
  if (hasFailures(queue)) return null;
  const paths: string[] = [];
  for (const entry of queue) {
    if (entry.status === 'done' && entry.remotePath) paths.push(entry.remotePath);
  }
  return paths;
}
