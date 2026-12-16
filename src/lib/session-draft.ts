/** Revision-aware reconciliation, independent of storage and transport. */
export type DraftAttachment = { path: string; name: string; mime: string; size: number };
export type SharedDraft = {
  rev: number;
  text: string;
  updated_ms: number;
  attachments?: DraftAttachment[];
};
export type LocalDraft = {
  text: string;
  attachments?: DraftAttachment[];
  edited?: boolean;
  editedAtMs?: number;
  recovery?: { text: string; attachments?: DraftAttachment[] };
  base?: SharedDraft;
  conflict?: SharedDraft;
};

export function parseDraftAttachments(value: unknown): DraftAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) throw new Error('Unreadable draft attachments');
  return value.map((file) => {
    if (
      !file ||
      typeof file.path !== 'string' ||
      typeof file.name !== 'string' ||
      typeof file.mime !== 'string' ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0
    )
      throw new Error('Unreadable draft attachment');
    return { path: file.path, name: file.name, mime: file.mime, size: file.size };
  });
}
export function sameDraft(
  a: Pick<LocalDraft, 'text' | 'attachments'>,
  b: Pick<LocalDraft, 'text' | 'attachments'>
): boolean {
  return (
    a.text === b.text && JSON.stringify(a.attachments ?? []) === JSON.stringify(b.attachments ?? [])
  );
}

export function parseSharedDraft(value: unknown): SharedDraft {
  const data = value as Partial<SharedDraft> | null;
  if (
    !data ||
    !Number.isSafeInteger(data.rev) ||
    data.rev! < 0 ||
    typeof data.text !== 'string' ||
    !Number.isSafeInteger(data.updated_ms) ||
    data.updated_ms! < 0
  )
    throw new Error('Unreadable shared draft');
  return {
    rev: data.rev!,
    text: data.text,
    updated_ms: data.updated_ms!,
    attachments: parseDraftAttachments(data.attachments),
  };
}

export function receiveDraft(local: LocalDraft, remote: SharedDraft, editing = false): LocalDraft {
  if (local.base && remote.rev < local.base.rev) return local;
  if (sameDraft(local, remote) || (!local.edited && sameDraft(local, local.base ?? { text: '' })))
    return {
      ...local,
      text: remote.text,
      attachments: remote.attachments,
      base: remote,
      edited: false,
      conflict: undefined,
    };
  if (remote.rev === (local.base?.rev ?? 0) || (local.base && sameDraft(remote, local.base)))
    return { ...local, base: remote, conflict: undefined };
  // The active editor keeps its caret and pending keystrokes. Otherwise the
  // latest edit wins; the displaced content stays recoverable on this device.
  const keepLocal = editing || (local.editedAtMs ?? 0) > remote.updated_ms;
  return keepLocal
    ? {
        ...local,
        base: remote,
        conflict: undefined,
        edited: true,
        recovery: { text: remote.text, attachments: remote.attachments },
      }
    : {
        text: remote.text,
        attachments: remote.attachments,
        base: remote,
        recovery: { text: local.text, attachments: local.attachments },
      };
}

/** An accepted save updates the baseline, not text typed after it was sent. */
export function acknowledgeDraft(local: LocalDraft, saved: SharedDraft): LocalDraft {
  if (
    (local.base && saved.rev < local.base.rev) ||
    (local.conflict && saved.rev < local.conflict.rev)
  )
    return local;
  const attachments = local.attachments?.map((file) => {
    const normalized = saved.attachments?.find((other) => other.path === file.path);
    return normalized ? { ...file, mime: normalized.mime, size: normalized.size } : file;
  });
  const next = { ...local, attachments };
  return { ...next, edited: !sameDraft(next, saved), base: saved, conflict: undefined };
}

export function editDraft(
  local: LocalDraft,
  text: string,
  attachments = local.attachments,
  editedAtMs = Date.now()
): LocalDraft {
  const next = { ...local, text, attachments };
  return { ...next, edited: !sameDraft(next, local) || local.edited, editedAtMs };
}

export function draftWrite(
  local: LocalDraft
): { base_rev: number; text: string; attachments: DraftAttachment[] } | undefined {
  if (local.conflict || (!local.edited && sameDraft(local, local.base ?? { text: '' }))) return;
  return { base_rev: local.base?.rev ?? 0, text: local.text, attachments: local.attachments ?? [] };
}

/** Explicit recovery swaps versions, so restoring can itself be undone. */
export function restoreDraft(local: LocalDraft, editedAtMs = Date.now()): LocalDraft {
  if (!local.recovery) return local;
  return {
    ...editDraft(local, local.recovery.text, local.recovery.attachments ?? [], editedAtMs),
    conflict: undefined,
    recovery: { text: local.text, attachments: local.attachments },
  };
}
