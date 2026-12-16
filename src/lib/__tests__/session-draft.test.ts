import { expect, test } from 'bun:test';
import {
  receiveDraft,
  acknowledgeDraft,
  draftWrite,
  editDraft,
  restoreDraft,
} from '../session-draft';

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
  expect(conflict.recovery?.attachments?.[0].path).toBe('/uploads/new.png');
  expect(draftWrite(conflict)?.base_rev).toBe(conflict.base?.rev);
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
  expect(conflict.recovery?.text).toBe('desktop edit');
  expect(draftWrite(conflict)?.base_rev).toBe(conflict.base?.rev);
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
  expect(old.text).toBe('other device');
  expect(old.recovery?.text).toBe('unsynced');
  expect(draftWrite(old)).toBeUndefined();
});

test('clearing before the first remote read preserves the deliberate clear', () => {
  const typing = editDraft({ text: '' }, 'typed locally');
  const cleared = editDraft(typing, '');
  const conflict = receiveDraft(cleared, remote(1, 'remote draft'));
  expect(conflict.text).toBe('');
  expect(conflict.recovery?.text).toBe('remote draft');
  expect(draftWrite(conflict)?.base_rev).toBe(conflict.base?.rev);
});

test('a newer remote clear wins over an old offline edit, with reversible recovery', () => {
  const local = editDraft(receiveDraft({ text: '' }, remote(1, 'base')), 'offline', [], 100);
  const cleared = receiveDraft(local, { ...remote(2, ''), updated_ms: 200 });
  expect(cleared.text).toBe('');
  expect(draftWrite(cleared)).toBeUndefined();
  expect(cleared.recovery?.text).toBe('offline');
  const restored = restoreDraft(cleared, 300);
  expect(draftWrite(restored)).toEqual({ base_rev: 2, text: 'offline', attachments: [] });
  expect(restoreDraft(restored, 400).text).toBe('');
});

test('typing during a read keeps the caret content despite a remote clock ahead', () => {
  const local = editDraft({ text: 'base', base: remote(1, 'base') }, 'still typing', [], 100);
  const updated = receiveDraft(local, { ...remote(2, 'elsewhere'), updated_ms: 10000 }, true);
  expect(updated.text).toBe('still typing');
  expect(updated.recovery?.text).toBe('elsewhere');
  expect(draftWrite(updated)?.base_rev).toBe(2);
  expect(acknowledgeDraft(updated, remote(1, 'stale'))).toEqual(updated);
});
