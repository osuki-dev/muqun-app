import { agentRequestErrorDetail } from '@/lib/agent-request-error';
import { encodeTerminalKey, splitKeyChord } from '@/lib/ssh-key-bytes';

/**
 * What one terminal backend says it can deliver to a pane, from
 * `planes.terminal.backends[].keyboard` in `GET /api/discovery`.
 *
 * Absent (`undefined` wherever it is passed) means an SSH pane or a gateway
 * older than the field. Gateway terminal panes run on `herdr-core` (a real
 * PTY), so `paneVocabulary` promotes their keyboard capability to the full
 * extended PTY vocabulary while `sendPaneKeys` translates extended chords into
 * raw PTY bytes whenever an older Gateway advertises `extended: false`.
 */
export interface KeyboardVocabulary {
  version: number;
  /** Named keys deliverable on their own, in the app's spelling (`esc`, `pageup`, `f1`). */
  bases: string[];
  /** Modifiers that may prefix a key, spelled `ctrl`, `alt`, `shift`. */
  modifiers: string[];
  /** Modifier + special-key chords reach the pane through an extended-key protocol. */
  extended: boolean;
}

export const HERDR_CORE_BASES: readonly string[] = [
  'enter',
  'esc',
  'tab',
  'backspace',
  'space',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'insert',
  'delete',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
];

export const HERDR_CORE_VOCABULARY: KeyboardVocabulary = {
  version: 1,
  bases: [...HERDR_CORE_BASES],
  modifiers: ['ctrl', 'alt', 'shift'],
  extended: true,
};

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/** `keyboard` off the wire, or `undefined` for anything this build cannot read. */
export function parseKeyboardVocabulary(value: unknown): KeyboardVocabulary | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const rec = value as Record<string, unknown>;
  if (!isStringArray(rec.bases) || !isStringArray(rec.modifiers)) return undefined;
  return {
    version: typeof rec.version === 'number' ? rec.version : 1,
    bases: rec.bases.map((base) => base.toLowerCase()),
    modifiers: rec.modifiers.map((modifier) => modifier.toLowerCase()),
    extended: rec.extended === true,
  };
}

/** One non-control scalar character used as a key name is that character. */
function isPrintableChar(base: string): boolean {
  const scalars = Array.from(base);
  if (scalars.length !== 1) return false;
  const code = scalars[0]!.codePointAt(0) ?? 0;
  return code >= 0x20 && (code < 0x7f || code > 0x9f);
}

const BASE_ALIASES: Readonly<Record<string, string>> = {
  ' ': 'space',
  escape: 'esc',
  return: 'enter',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
};

/**
 * Canonical spelling for Gateway `send-keys`: space is always spelled `space`
 * (`space`, `ctrl+space`, `alt+space`, `shift+space`), and modifier aliases
 * normalize to `ctrl+alt+shift+<base>`.
 */
export function normalizeGatewayKeyName(raw: string): string {
  const parsed = splitKeyChord(raw);
  if (!parsed) return raw === ' ' ? 'space' : raw.trim();
  const { mods } = parsed;
  const lowerBase = parsed.base.toLowerCase();
  const aliased = BASE_ALIASES[lowerBase];
  const base = aliased
    ? aliased
    : HERDR_CORE_BASES.includes(lowerBase)
      ? lowerBase
      : mods.has('ctrl')
        ? lowerBase
        : parsed.base;
  return [
    mods.has('ctrl') ? 'ctrl' : '',
    mods.has('alt') ? 'alt' : '',
    mods.has('shift') ? 'shift' : '',
    base,
  ]
    .filter(Boolean)
    .join('+');
}

/** The chords every terminal has had bytes for since the VT100. */
const CLASSIC_CTRL_BASES = new Set(['[', ']', '\\', 'space']);
const CLASSIC_HERDR_CORE_CHARS = /^[a-z0-9`[\],=\-.';/\\]$/;

/**
 * Keys accepted directly by older `herdr-core` Gateways (`extended: false`) on
 * `/send-keys`. Anything outside this subset travels via `/send-text`
 * (`mode: 'keys'`) as standard xterm / CSI-u PTY bytes when `extended` is not
 * `true`.
 */
export function isClassicHerdrCoreKey(key: string): boolean {
  const parsed = splitKeyChord(key);
  if (!parsed) return false;
  const { mods } = parsed;
  const base = (BASE_ALIASES[parsed.base.toLowerCase()] ?? parsed.base).toLowerCase();
  if (mods.size === 0) {
    return HERDR_CORE_BASES.includes(base) || CLASSIC_HERDR_CORE_CHARS.test(base);
  }
  if (mods.size === 1 && mods.has('shift') && base === 'tab') return true;
  if (mods.size === 1 && mods.has('ctrl')) {
    return (base.length === 1 && base >= 'a' && base <= 'z') || CLASSIC_CTRL_BASES.has(base);
  }
  return false;
}

/**
 * Whether `key` can reach a pane whose backend advertises `vocabulary`.
 *
 * Without a vocabulary (an SSH pane), the classic SSH byte encoder decides.
 * With a vocabulary, known named keys and printable characters are accepted,
 * and modified chords follow `vocabulary.extended` beyond the classic VT100 set.
 */
export function allowChord(key: string, vocabulary: KeyboardVocabulary | undefined): boolean {
  if (vocabulary === undefined) return encodeTerminalKey(key) !== null;
  const parsed = splitKeyChord(key);
  if (!parsed) return false;
  const { mods } = parsed;
  const lower = parsed.base.toLowerCase();
  const base = BASE_ALIASES[lower] ?? lower;
  if (!base) return false;
  if ([...mods].some((mod) => !vocabulary.modifiers.includes(mod))) return false;
  const known = vocabulary.bases.includes(base) || isPrintableChar(parsed.base);
  if (mods.size === 0) return known;
  const classic =
    (mods.size === 1 &&
      mods.has('ctrl') &&
      ((base.length === 1 && base >= 'a' && base <= 'z') || CLASSIC_CTRL_BASES.has(base))) ||
    (mods.size === 1 && mods.has('shift') && base === 'tab');
  if (classic) return true;
  return known && vocabulary.extended;
}

/**
 * The effective keyboard vocabulary for a Gateway (`herdr-core`) terminal pane.
 *
 * Every `herdr-core` pane is backed by a real PTY, and `sendPaneKeys` encodes
 * extended chords into raw PTY bytes whenever an older Gateway advertises
 * `extended: false`, so every named key and modifier chord is deliverable.
 */
export function paneVocabulary(
  vocabulary: KeyboardVocabulary | undefined,
  _paneExtended?: boolean
): KeyboardVocabulary {
  if (!vocabulary) return HERDR_CORE_VOCABULARY;
  return {
    version: vocabulary.version,
    bases: Array.from(new Set([...HERDR_CORE_BASES, ...vocabulary.bases])),
    modifiers: Array.from(new Set(['ctrl', 'alt', 'shift', ...vocabulary.modifiers])),
    extended: true,
  };
}

/**
 * The armed modifiers that the pane cannot combine with special keys right
 * now, spelled for the hint (`Ctrl`, `Ctrl+Alt`), or `null` when nothing armed
 * is held back.
 */
export function heldBackModifiers(
  modifiers: { ctrl: boolean; alt: boolean; shift: boolean },
  vocabulary: KeyboardVocabulary | undefined
): string | null {
  if (!vocabulary || vocabulary.extended) return null;
  if (!modifiers.ctrl && !modifiers.alt) return null;
  const names = [
    modifiers.ctrl ? 'Ctrl' : '',
    modifiers.alt ? 'Alt' : '',
    modifiers.shift ? 'Shift' : '',
  ].filter(Boolean);
  return names.join('+');
}

/** The slice of a terminal plane this needs, so a mirror and a live answer both fit. */
type TerminalBackends = {
  activeBackend?: string;
  backends: { sessionId: string; keyboard?: KeyboardVocabulary }[];
};

/**
 * The vocabulary for a pane in `sessionId`: its own backend's, else the active
 * backend's, else none (an older gateway, or a server never asked).
 */
export function vocabularyForSession(
  terminal: TerminalBackends | null | undefined,
  sessionId: string | undefined
): KeyboardVocabulary | undefined {
  if (!terminal) return undefined;
  const own = sessionId
    ? terminal.backends.find((backend) => backend.sessionId === sessionId)
    : undefined;
  const backend =
    own ?? terminal.backends.find((backend) => backend.sessionId === terminal.activeBackend);
  return backend?.keyboard;
}

const MODIFIER_GLYPHS: Record<string, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧' };
const BASE_GLYPHS: Record<string, string> = {
  enter: '↵',
  tab: '⇥',
  backspace: '⌫',
  space: '␣',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  esc: 'Esc',
  home: 'Home',
  end: 'End',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  insert: 'Ins',
  delete: 'Del',
};

/** A chord drawn the way a menu writes it: `ctrl+enter` is `⌃↵`, `alt+f5` is `⌥F5`. */
export function chordGlyph(key: string): string {
  const parsed = splitKeyChord(key);
  if (!parsed) return key.toUpperCase();
  const base = (BASE_ALIASES[parsed.base.toLowerCase()] ?? parsed.base).toLowerCase();
  const mods = (['ctrl', 'alt', 'shift'] as const)
    .filter((mod) => parsed.mods.has(mod))
    .map((mod) => MODIFIER_GLYPHS[mod])
    .join('');
  return `${mods}${BASE_GLYPHS[base] ?? parsed.base.toUpperCase()}`;
}

/**
 * The gateway refused a chord its pane cannot take: `400 key_unsupported`.
 * The request helper throws `HTTP <status>: <body>` with the body's
 * `{ error: { code, message } }` left in the text.
 */
export function isKeyUnsupportedError(err: unknown): boolean {
  const { status, code } = agentRequestErrorDetail(err);
  return status === 400 && code === 'key_unsupported';
}

/** How a pane answered one key: a refusal carries the gateway's own words when it gave any. */
export type KeyOutcome = 'sent' | 'failed' | { unsupported: string | null };

/**
 * A key request's failure, as a `KeyOutcome`, preserving any detail returned
 * alongside `400 key_unsupported`.
 */
export function keyFailureOutcome(err: unknown): KeyOutcome {
  if (!isKeyUnsupportedError(err)) return 'failed';
  return { unsupported: agentRequestErrorDetail(err).message ?? null };
}
