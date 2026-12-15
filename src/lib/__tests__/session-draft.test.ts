import { expect, test } from 'bun:test';
import { receiveDraft, acknowledgeDraft, draftWrite, editDraft } from '../session-draft';

const remote = (rev: number, text: string) => ({ rev, text, updated_ms: rev });

test('attachment-only changes restore, conflict, and survive a late save', () => {
  const file = { path: '/uploads/photo.png', name: 'photo.png', mime: 'image/png', size: 123 };
  const saved = { ...remote(1, ''), attachments: [file] };
  const restored = receiveDraft({ text: '' }, saved);
  expect(restored.attachments).toEqual([file]);
  const removed = editDraft(restored, '', []);
  expect(draftWrite(acknowledgeDraft(removed, saved))?.attachments).toEqual([]);
  const conflict = receiveDraft(removed, {
    ...remote(2, ''),
    attachments: [{ ...file, path: '/uploads/new.png' }],
  });
  expect(conflict.attachments).toEqual([]);
  expect(conflict.conflict?.attachments?.[0].path).toBe('/uploads/new.png');
  expect(draftWrite(conflict)).toBeUndefined();
  const unnormalized = editDraft({ text: '' }, '', [{ ...file, mime: 'image/*', size: 0 }]);
  const normalized = acknowledgeDraft(unnormalized, saved);
  expect(normalized.attachments).toEqual([file]);
  expect(draftWrite(normalized)).toBeUndefined();
});

test('a remote draft restores locally, while offline edits survive refresh and conflict', () => {
  const initial = receiveDraft({ text: '' }, remote(1, 'phone draft'));
  expect(initial.text).toBe('phone draft');
  expect(draftWrite(initial)).toBeUndefined();
  const edited = editDraft(initial, 'local edit');
  expect(draftWrite(receiveDraft(edited, remote(1, 'phone draft')))).toEqual({
    base_rev: 1,
    text: 'local edit',
    attachments: [],
  });
  const conflict = receiveDraft(edited, remote(2, 'desktop edit'));
  expect(conflict.text).toBe('local edit');
  expect(conflict.conflict?.text).toBe('desktop edit');
  expect(draftWrite(conflict)).toBeUndefined();
});

test('save acknowledgement never consumes newer typing, and a remote clear is a revision', () => {
  const base = remote(1, 'first');
  const typing = editDraft({ text: base.text, base }, 'second');
  const acknowledged = acknowledgeDraft(typing, remote(2, 'first'));
  expect(draftWrite(acknowledged)).toEqual({ base_rev: 2, text: 'second', attachments: [] });
  const cleared = receiveDraft({ text: base.text, base }, remote(3, ''));
  expect(cleared.text).toBe('');
  expect(receiveDraft(cleared, base)).toEqual(cleared);
  expect(draftWrite(cleared)).toBeUndefined();
});

test('a migrated local draft is retained when the shared draft already differs', () => {
  const old = receiveDraft({ text: 'unsynced' }, remote(8, 'other device'));
  expect(old.text).toBe('unsynced');
  expect(old.conflict?.rev).toBe(8);
  expect(draftWrite(old)).toBeUndefined();
});

test('clearing before the first remote read preserves the deliberate clear', () => {
  const typing = editDraft({ text: '' }, 'typed locally');
  const cleared = editDraft(typing, '');
  const conflict = receiveDraft(cleared, remote(1, 'remote draft'));
  expect(conflict.text).toBe('');
  expect(conflict.conflict?.text).toBe('remote draft');
  expect(draftWrite(conflict)).toBeUndefined();
});
