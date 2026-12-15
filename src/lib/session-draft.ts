/** Revision-aware reconciliation, independent of storage and transport. */
export type SharedDraft = { rev: number; text: string; updated_ms: number };
export type LocalDraft = {
  text: string;
  edited?: boolean;
  base?: SharedDraft;
  conflict?: SharedDraft;
};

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
  return { rev: data.rev!, text: data.text, updated_ms: data.updated_ms! };
}

export function receiveDraft(local: LocalDraft, remote: SharedDraft): LocalDraft {
  if (local.base && remote.rev < local.base.rev) return local;
  if (local.text === remote.text || (!local.edited && local.text === (local.base?.text ?? '')))
    return { text: remote.text, base: remote };
  if (remote.rev === (local.base?.rev ?? 0) || remote.text === local.base?.text)
    return { text: local.text, edited: local.edited, base: remote };
  return { ...local, conflict: remote };
}

/** An accepted save updates the baseline, not text typed after it was sent. */
export function acknowledgeDraft(local: LocalDraft, saved: SharedDraft): LocalDraft {
  if (local.base && saved.rev < local.base.rev) return local;
  return { text: local.text, edited: local.text !== saved.text, base: saved };
}

export function editDraft(local: LocalDraft, text: string): LocalDraft {
  return { ...local, text, edited: text !== local.text || local.edited };
}

export function draftWrite(local: LocalDraft): { base_rev: number; text: string } | undefined {
  if (local.conflict || (!local.edited && local.text === (local.base?.text ?? ''))) return;
  return { base_rev: local.base?.rev ?? 0, text: local.text };
}
