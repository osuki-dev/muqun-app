/**
 * Cross-computer file lookup policy: which paired computers a session actually
 * worked on, OS path-family filtering, in-place path verification, and bounded
 * sequential probing before falling back to a manual computer choice.
 *
 * Untrusted assistant prose never authorizes a computer credential on its own:
 * touched computers come only from the session's own Muqun tool calls,
 * user-authored `@computer` mentions, and explicit session `computer_ids`,
 * always normalized against paired `GatewayRecord` identities.
 */

import { asRecord, type TimelineItem, type ToolPart } from './agent-protocol';
import { toolInputRecord } from './agent-tool-output';
import { mentionedComputers } from './composer-mentions';
import { muqunOperation, type MuqunOperation } from './internal-muqun-tools';
import { muqunToolPresentation } from './muqun-tool-presentation';

/** Coarse OS family inferred from a path shape or a fleet manifest's `os`. */
export type ComputerFamily = 'mac' | 'linux' | 'windows';

/** Minimal paired-computer identity needed for normalization (compatible with `GatewayRecord`). */
export interface PairedComputer {
  serverId: string;
  label: string;
}

/** How long one linked computer may take to confirm whether it has a file. */
export const FILE_PROBE_TIMEOUT_MS = 5_000;

/** Maximum automatic inline remote image probes per session scope. */
export const AUTO_REMOTE_IMAGES = 24;

/** Maximum byte size for an automatically loaded inline remote picture (25 MiB). */
export const AUTO_REMOTE_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

const SERVER_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

/** Operations that act on a specific target computer rather than listing the fleet. */
const WORK_OPERATIONS = new Set<MuqunOperation>([
  'exec.run',
  'files.present',
  'files.transfer',
  'git.sync',
  'tasks.cancel',
  'tasks.delegate',
  'tasks.read',
  'tasks.send',
  'tasks.wait',
]);

/** Raw timeline signals that can affect touched computers (stable across assistant text streaming). */
export interface TouchedComputerSignals {
  /** Ordered newest-first raw computer references (server IDs or machine labels). */
  refs: readonly string[];
  /** User-authored message texts that may contain `@computer` mentions (newest-first). */
  userTexts: readonly string[];
  /** Fleet-reported `{ id, label, os }` entries for OS-family and alias resolution. */
  fleetMachines: readonly { id: string; label: string; os?: string }[];
}

export interface TouchedComputersSnapshot {
  /** Deduplicated paired `serverId`s this session worked on, most recent first, excluding current. */
  serverIds: readonly string[];
  /** Known OS family per paired `serverId`, from the session's fleet calls. */
  families: ReadonlyMap<string, ComputerFamily>;
}

export function isValidServerId(value: unknown): value is string {
  return typeof value === 'string' && SERVER_ID_PATTERN.test(value);
}

/** Which OS family a path shape can belong to, or `null` when ambiguous. */
export function pathFamily(path: string): ComputerFamily | null {
  if (/^[a-zA-Z]:[\\/]/.test(path)) return 'windows';
  if (
    path.startsWith('/Users/') ||
    path.startsWith('/Volumes/') ||
    path.startsWith('/Applications/') ||
    path.startsWith('/Library/') ||
    path.startsWith('/System/')
  )
    return 'mac';
  if (path.startsWith('/home/') || path.startsWith('/root/') || path.startsWith('/snap/'))
    return 'linux';
  return null;
}

/** Normalize a fleet manifest `os` string into a coarse `ComputerFamily`. */
export function osFamily(os: string | undefined): ComputerFamily | null {
  if (!os) return null;
  switch (os.trim().toLowerCase()) {
    case 'macos':
    case 'darwin':
    case 'mac':
    case 'osx':
      return 'mac';
    case 'linux':
      return 'linux';
    case 'windows':
      return 'windows';
    default:
      return null;
  }
}

/** True when a path names a rooted location on a host (absolute, `~/`, or Windows drive). */
export function isRootedHostPath(path: string): boolean {
  return (
    (path.startsWith('/') && !path.startsWith('//')) ||
    path.startsWith('~/') ||
    pathFamily(path) === 'windows'
  );
}

/**
 * True when a remote gateway's resolved path stays in place for `reference`:
 * no `.` / `..` traversal step, rooted tail, and `resolved` ends with that tail.
 */
export function resolvesInPlace(reference: string, resolved: string): boolean {
  const tail = reference.startsWith('~') ? reference.slice(1) : reference;
  if (!tail.startsWith('/') || tail.startsWith('//')) return false;
  if (tail.split('/').some((segment) => segment === '.' || segment === '..')) return false;
  return resolved.endsWith(tail);
}

/** True when a host path has a recognized bitmap image extension suitable for inline remote loading. */
export function isRemoteImagePath(path: string): boolean {
  if (!isRootedHostPath(path) || path.startsWith('/api/')) return false;
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) return false;
  return /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|avif)$/i.test(path);
}

/** Flatten timeline items including lazily expanded or surfaced `tool_group` children. */
function flattenTimelineItems(
  items: readonly TimelineItem[],
  expandedGroups?: Readonly<Record<string, readonly TimelineItem[]>>
): TimelineItem[] {
  const out: TimelineItem[] = [];
  for (const item of items) {
    if (item.part.type === 'tool_group') {
      const groupKey = item.row_key ?? item.part.group_id ?? item.id;
      const children =
        expandedGroups?.[groupKey] ??
        expandedGroups?.[item.part.group_id] ??
        [item.part.single_item, ...(item.part.surfaced ?? []), item.part.latest].filter(
          (child): child is TimelineItem => child !== undefined
        );
      const seen = new Set<string>();
      for (const child of children) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        out.push(child);
      }
      continue;
    }
    out.push(item);
  }
  return out;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value.slice(0, 16)) {
    if (typeof entry === 'string' && entry.trim()) out.push(entry.trim());
  }
  return out;
}

function parseMaybeRecord(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 4) return null;
  if (typeof value === 'string') {
    if (value.length > 65_536) return null;
    try {
      return parseMaybeRecord(JSON.parse(value), depth + 1);
    } catch {
      return null;
    }
  }
  const rec = asRecord(value);
  if (!rec) return null;
  if (rec.your_task) return parseMaybeRecord(rec.your_task, depth + 1) ?? rec;
  if (rec.structuredContent) return parseMaybeRecord(rec.structuredContent, depth + 1) ?? rec;
  if (Array.isArray(rec.content)) {
    for (const block of rec.content.slice(0, 8)) {
      const text = asRecord(block)?.text;
      if (typeof text === 'string') {
        const parsed = parseMaybeRecord(text, depth + 1);
        if (parsed) return parsed;
      }
    }
  }
  return rec;
}

function extractToolComputerRefs(
  part: ToolPart,
  refs: string[],
  fleetMachines: { id: string; label: string; os?: string }[]
) {
  const presented = muqunToolPresentation(part);
  if (presented) {
    for (const machine of presented.machines) {
      fleetMachines.push({ id: machine.id, label: machine.label, os: machine.os });
    }
    // Gateway-recorded server IDs on any Muqun result are authoritative.
    if (presented.serverId) refs.push(presented.serverId);
    for (const file of presented.files) {
      if (file.mcpFile?.serverId) refs.push(file.mcpFile.serverId);
    }
    if (WORK_OPERATIONS.has(presented.operation)) {
      if (presented.machine) refs.push(presented.machine);
      const input = toolInputRecord(part.input) ?? toolInputRecord(part.input_partial);
      if (input) {
        if (typeof input.server_id === 'string' && input.server_id.trim())
          refs.push(input.server_id.trim());
        if (typeof input.machine === 'string' && input.machine.trim())
          refs.push(input.machine.trim());
        refs.push(...stringList(input.computer_ids));
      }
      const rawResult =
        parseMaybeRecord(part.output) ?? parseMaybeRecord({ content: part.content });
      if (rawResult) {
        refs.push(...stringList(rawResult.computer_ids));
        refs.push(...stringList(rawResult.mentions));
      }
    }
    return;
  }
  // Code Mode `execute` wrapper: inspect child Muqun tool calls recorded in metadata.
  const rawChildCalls = part.metadata.toolCalls ?? part.metadata.tool_calls;
  if (!Array.isArray(rawChildCalls)) return;
  for (let i = rawChildCalls.length - 1; i >= 0; i -= 1) {
    const child = asRecord(rawChildCalls[i]);
    if (!child) continue;
    const childName =
      typeof child.tool === 'string'
        ? child.tool
        : typeof child.name === 'string'
          ? child.name
          : typeof child.id === 'string'
            ? child.id
            : '';
    const op = childName ? muqunOperation(childName) : undefined;
    if (!op || !WORK_OPERATIONS.has(op)) continue;
    const input = toolInputRecord(child.input);
    if (!input) continue;
    if (typeof input.server_id === 'string' && input.server_id.trim())
      refs.push(input.server_id.trim());
    if (typeof input.machine === 'string' && input.machine.trim()) refs.push(input.machine.trim());
    refs.push(...stringList(input.computer_ids));
  }
}

/**
 * Extract raw session computer signals from timeline items (independent of paired
 * gateways so the transcript store can memoize it and avoid re-renders while
 * assistant text streams).
 */
export function extractTouchedComputerSignals(
  items: readonly TimelineItem[],
  expandedGroups?: Readonly<Record<string, readonly TimelineItem[]>>
): TouchedComputerSignals {
  const flat = flattenTimelineItems(items, expandedGroups);
  const refs: string[] = [];
  const userTexts: string[] = [];
  const fleetMachines: { id: string; label: string; os?: string }[] = [];
  const seenFleet = new Set<string>();
  for (let i = flat.length - 1; i >= 0; i -= 1) {
    const item = flat[i]!;
    if (item.part.type === 'tool') {
      const localFleet: { id: string; label: string; os?: string }[] = [];
      extractToolComputerRefs(item.part, refs, localFleet);
      for (const machine of localFleet) {
        const key = `${machine.id}\0${machine.label}\0${machine.os ?? ''}`;
        if (!seenFleet.has(key)) {
          seenFleet.add(key);
          fleetMachines.push(machine);
        }
      }
    } else if (item.role === 'user' && item.part.type === 'text' && item.part.text.includes('@')) {
      userTexts.push(item.part.text);
    }
  }
  return { refs, userTexts, fleetMachines };
}

export function sameTouchedComputerSignals(
  left: TouchedComputerSignals,
  right: TouchedComputerSignals
): boolean {
  if (
    left.refs.length !== right.refs.length ||
    left.userTexts.length !== right.userTexts.length ||
    left.fleetMachines.length !== right.fleetMachines.length
  )
    return false;
  for (let i = 0; i < left.refs.length; i += 1) {
    if (left.refs[i] !== right.refs[i]) return false;
  }
  for (let i = 0; i < left.userTexts.length; i += 1) {
    if (left.userTexts[i] !== right.userTexts[i]) return false;
  }
  for (let i = 0; i < left.fleetMachines.length; i += 1) {
    const a = left.fleetMachines[i]!;
    const b = right.fleetMachines[i]!;
    if (a.id !== b.id || a.label !== b.label || a.os !== b.os) return false;
  }
  return true;
}

/**
 * Resolve one candidate string (a `serverId` or machine label) to a paired
 * `GatewayRecord.serverId`. Ambiguous labels return `null`.
 */
export function resolvePairedComputerId(
  candidate: string | undefined,
  paired: readonly PairedComputer[],
  aliases?: ReadonlyMap<string, string | null>
): string | null {
  const trimmed = candidate?.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'self') return null;

  // 1. Exact paired serverId match.
  if (isValidServerId(trimmed)) {
    const exact = paired.find((record) => record.serverId === trimmed);
    if (exact) return exact.serverId;
  }

  // 2. Unambiguous fleet alias match (label -> paired serverId).
  if (aliases?.has(lower)) {
    const aliased = aliases.get(lower);
    if (aliased && paired.some((record) => record.serverId === aliased)) return aliased;
    if (aliased === null) return null;
  }

  // 3. Unambiguous case-insensitive paired label match.
  const matched = paired.filter((record) => record.label.trim().toLowerCase() === lower);
  return matched.length === 1 ? matched[0]!.serverId : null;
}

/**
 * Normalize raw `TouchedComputerSignals` against the device's currently paired
 * gateways, excluding `currentServerId`.
 */
export function resolveTouchedComputers(options: {
  signals: TouchedComputerSignals;
  paired: readonly PairedComputer[];
  currentServerId?: string | null;
  extraComputerIds?: readonly string[];
}): TouchedComputersSnapshot {
  const { signals, paired, currentServerId, extraComputerIds } = options;
  const pairedIds = new Set(paired.map((record) => record.serverId));

  // Build OS-family map and unambiguous label -> serverId alias map from fleet results.
  const families = new Map<string, ComputerFamily>();
  const aliases = new Map<string, string | null>();
  for (const machine of signals.fleetMachines) {
    const labelKey = machine.label.trim().toLowerCase();
    const matchedId = pairedIds.has(machine.id)
      ? machine.id
      : (() => {
          const byLabel = paired.filter((record) => record.label.trim().toLowerCase() === labelKey);
          return byLabel.length === 1 ? byLabel[0]!.serverId : null;
        })();
    if (!matchedId) continue;
    if (!families.has(matchedId)) {
      const fam = osFamily(machine.os);
      if (fam) families.set(matchedId, fam);
    }
    if (labelKey && labelKey !== 'self') {
      const existing = aliases.get(labelKey);
      if (existing === undefined) aliases.set(labelKey, matchedId);
      else if (existing !== matchedId) aliases.set(labelKey, null);
    }
  }

  const out: string[] = [];
  const push = (raw: string | undefined) => {
    const resolved = resolvePairedComputerId(raw, paired, aliases);
    if (!resolved || resolved === currentServerId || out.includes(resolved)) return;
    out.push(resolved);
  };

  for (const ref of signals.refs) push(ref);

  // User-authored `@computer` mentions (never assistant prose).
  const mentionNames = new Set<string>();
  for (const record of paired) {
    if (record.label.trim()) mentionNames.add(record.label.trim());
  }
  for (const machine of signals.fleetMachines) {
    if (machine.label.trim()) mentionNames.add(machine.label.trim());
  }
  const names = [...mentionNames];
  if (names.length > 0) {
    for (const userText of signals.userTexts) {
      for (const name of mentionedComputers(userText, names)) push(name);
    }
  }

  if (extraComputerIds) {
    for (const id of extraComputerIds) push(id);
  }

  return { serverIds: out, families };
}

/** Convenience wrapper that extracts and normalizes touched computers in one call. */
export function extractTouchedComputers(options: {
  items: readonly TimelineItem[];
  expandedGroups?: Readonly<Record<string, readonly TimelineItem[]>>;
  paired: readonly PairedComputer[];
  currentServerId?: string | null;
  extraComputerIds?: readonly string[];
}): TouchedComputersSnapshot {
  return resolveTouchedComputers({
    signals: extractTouchedComputerSignals(options.items, options.expandedGroups),
    paired: options.paired,
    currentServerId: options.currentServerId,
    extraComputerIds: options.extraComputerIds,
  });
}

/**
 * Partition paired remote computers into `touched` (asked automatically) and
 * `others` (asked only on explicit owner action), skipping computers whose
 * known OS family cannot hold `path`.
 */
export function filterCandidateComputers(
  path: string,
  touched: readonly string[],
  paired: readonly string[],
  families?: ReadonlyMap<string, ComputerFamily>
): { touched: string[]; others: string[] } {
  if (!isRootedHostPath(path)) return { touched: [], others: [] };
  const want = pathFamily(path);
  const pairedSet = new Set(paired);
  const fits = (id: string) => {
    if (!want || !families) return true;
    const known = families.get(id);
    return !known || known === want;
  };
  const touchedOut: string[] = [];
  for (const id of touched) {
    if (!pairedSet.has(id) || touchedOut.includes(id) || !fits(id)) continue;
    touchedOut.push(id);
  }
  const touchedSet = new Set(touchedOut);
  const othersOut: string[] = [];
  for (const id of paired) {
    if (touchedSet.has(id) || othersOut.includes(id) || !fits(id)) continue;
    othersOut.push(id);
  }
  return { touched: touchedOut, others: othersOut };
}

export interface ProbedComputerMatch<T> {
  serverId: string;
  asset: T;
}

export interface TouchedProbeResult<T> {
  /** Touched computers actually probed, in preference order. */
  probed: string[];
  /** Touched computers where the file was found and verified in place. */
  matches: ProbedComputerMatch<T>[];
  /** Remaining paired computers that were not probed automatically. */
  others: string[];
  /** True when at least one probed computer failed with a transient/timeout error. */
  retryable: boolean;
}

function isRetryableProbeError(error: unknown, timedOut: boolean): boolean {
  if (timedOut) return true;
  if (!(error instanceof Error)) return false;
  // Explicit 400/401/403/404/413/invalid-reference responses are settled, not transient.
  if (/\bHTTP (?:400|401|403|404|413)\b/i.test(error.message)) return false;
  if (/invalid file reference|identity did not match|pair this computer/i.test(error.message))
    return false;
  return true;
}

/**
 * Probe ONLY the paired computers in `touched` sequentially with a bounded
 * per-computer timeout, scope-cancellation checks, and in-place path validation.
 */
export async function probeTouchedComputers<T>(options: {
  path: string;
  touched: readonly string[];
  paired: readonly string[];
  families?: ReadonlyMap<string, ComputerFamily>;
  signal: AbortSignal;
  probe: (path: string, serverId: string, signal: AbortSignal) => Promise<T>;
  timeoutMs?: number;
  checkScope?: () => void;
  verifyResolvedPath?: (asset: T) => string | undefined;
}): Promise<TouchedProbeResult<T>> {
  const {
    path,
    touched,
    paired,
    families,
    signal,
    probe,
    timeoutMs = FILE_PROBE_TIMEOUT_MS,
    checkScope,
    verifyResolvedPath,
  } = options;
  checkScope?.();
  if (signal.aborted) throw new Error('Operation cancelled');

  const { touched: candidates, others } = filterCandidateComputers(path, touched, paired, families);
  if (candidates.length === 0) {
    return { probed: [], matches: [], others, retryable: false };
  }

  const matches: ProbedComputerMatch<T>[] = [];
  let retryable = false;
  for (const candidateId of candidates) {
    checkScope?.();
    if (signal.aborted) throw new Error('Operation cancelled');

    const probeController = new AbortController();
    let timedOut = false;
    const onAbort = () => probeController.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      probeController.abort();
    }, timeoutMs);

    try {
      const asset = await probe(path, candidateId, probeController.signal);
      checkScope?.();
      if (signal.aborted) throw new Error('Operation cancelled');
      const resolvedPath = verifyResolvedPath?.(asset);
      if (resolvedPath !== undefined && !resolvesInPlace(path, resolvedPath)) {
        continue;
      }
      matches.push({ serverId: candidateId, asset });
    } catch (error) {
      if (signal.aborted) throw new Error('Operation cancelled');
      checkScope?.();
      if (isRetryableProbeError(error, timedOut)) retryable = true;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  return { probed: candidates, matches, others, retryable };
}
