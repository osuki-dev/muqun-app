import { expect, test } from 'bun:test';
import { receiveDraft, acknowledgeDraft, draftWrite, editDraft } from '../session-draft';

const remote = (rev: number, text: string) => ({ rev, text, updated_ms: rev });

test('a remote draft restores locally, while offline edits survive refresh and conflict', () => {
  const initial = receiveDraft({ text: '' }, remote(1, 'phone draft'));
  expect(initial.text).toBe('phone draft');
  expect(draftWrite(initial)).toBeUndefined();
  const edited = editDraft(initial, 'local edit');
  expect(draftWrite(receiveDraft(edited, remote(1, 'phone draft')))).toEqual({
    base_rev: 1,
    text: 'local edit',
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
  expect(draftWrite(acknowledged)).toEqual({ base_rev: 2, text: 'second' });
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
