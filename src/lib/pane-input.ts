import { normalizeGatewayKeyName } from './key-vocabulary';
import type { TerminalKey } from './terminal-keys';

/**
 * Whether what the reader just produced is typed characters or a multi-line
 * paste, and how `send-text` delivers each to a `herdr-core` PTY.
 *
 * `POST .../send-text` accepts `mode: 'keys'` and `mode: 'paste'`:
 * - `mode: 'keys'` writes raw UTF-8 bytes directly to the PTY without bracketed
 *   paste markers, so spaces, shifted punctuation (`!`, `:`, `_`, `+`), Unicode,
 *   and Vim commands (`i`, `dd`, `:w`, ` e`) act immediately as typed input.
 * - `mode: 'paste'` wraps multi-line payloads (`\n` / `\r`) in bracketed-paste
 *   markers (`\x1b[200~...\x1b[201~`) so a multi-line composer message arrives
 *   as one paste rather than executing each line on its own.
 */

export type PaneTextMode = 'keys' | 'paste';

/** What the reader did to produce the characters. */
export type PaneInputSource =
  /** One press of the app's on-screen keyboard. */
  | 'virtual-key'
  /** One press of a terminal key-row chip whose cap is characters (`:w`, `gg`, `␣e`). */
  | 'terminal-key'
  /** Text typed or pasted into the composer and submitted. */
  | 'composer';

/** How the characters reach the pane. */
export type PaneInputDelivery = 'keystrokes' | 'paste';

export function paneInputDelivery(source: PaneInputSource): PaneInputDelivery {
  switch (source) {
    case 'virtual-key':
    case 'terminal-key':
      return 'keystrokes';
    case 'composer':
      return 'paste';
  }
}

/**
 * Choose the `send-text` mode for `text` from `source`.
 *
 * Single-line composer input and all virtual-keyboard / key-row character chips
 * travel as `mode: 'keys'` (raw UTF-8 bytes to the PTY); multi-line composer
 * input travels as `mode: 'paste'` so newlines stay inside one bracketed paste.
 */
export function paneTextMode(text: string, source: PaneInputSource): PaneTextMode {
  if (source === 'composer' && /[\r\n]/.test(text)) {
    return 'paste';
  }
  return 'keys';
}

/** C0 and C1, which is what Rust's `char::is_control` covers. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export function isSendableAsKeystrokes(text: string): boolean {
  if (text.length === 0) return false;
  return !CONTROL.test(text);
}

/**
 * Split literal characters into named Gateway key tokens (`' '` -> `'space'`),
 * appending `'enter'` when `submit` is requested.
 */
export function paneKeystrokes(text: string, options: { submit?: boolean } = {}): string[] {
  const keys = Array.from(text, (char) => (char === ' ' ? 'space' : char));
  return options.submit ? [...keys, 'enter'] : keys;
}

export type TerminalKeyDelivery =
  | { kind: 'keys'; keys: string[] }
  /** Literal characters written directly to the PTY (`mode: 'keys'` unless multi-line). */
  | { kind: 'text'; text: string; submit: boolean; mode: PaneTextMode };

/**
 * What one press of a key sends. Named keys and chords go through `send-keys`
 * (normalized so `' '` is always `'space'`); character actions (`:w`, `dd`,
 * `␣e`) go through `send-text` with `mode: 'keys'` so punctuation, spaces, and
 * Unicode write raw UTF-8 bytes directly to `herdr-core`'s PTY.
 */
export function terminalKeyDelivery(item: TerminalKey): TerminalKeyDelivery {
  if (item.text === undefined) {
    return { kind: 'keys', keys: (item.keys ?? [item.key]).map(normalizeGatewayKeyName) };
  }
  return {
    kind: 'text',
    text: item.text,
    submit: item.submit === true,
    mode: paneTextMode(item.text, 'terminal-key'),
  };
}
