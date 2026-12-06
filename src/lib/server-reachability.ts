/**
 * Whether a server on the home screen is actually answering right now.
 *
 * This exists because the list used to draw a green dot from
 * `!isServerAgentsStale(...)` -- "the mirrored agent snapshot is under five
 * minutes old" -- and presented it as connectivity. A machine that had been
 * powered off two minutes ago still read as online, which is the one thing a
 * status light must never do.
 *
 * So connectivity is modelled separately from the mirror, and the two say
 * different things on purpose: the mirror says *what a server was running when
 * we last looked*, this says *whether it is answering now*. Neither is allowed
 * to stand in for the other.
 */

import type { PairingFault } from './pairing-faults';

/**
 * Three states, not two. "We asked and got nothing" and "we never asked" are
 * different facts about the world, and collapsing them into one grey dot is how
 * a list ends up implying that an idle machine is down.
 */
export type ServerReachability = 'live' | 'offline' | 'unknown';

/**
 * What a computer's row says, which is one step richer than what the rest of
 * the app decides with.
 *
 * - `reconnecting` -- the selected computer's live channel dropped and a
 *   reconnect is under way. Logically `unknown`; saying so is the difference
 *   between "nothing is happening" and "the app is on it".
 * - `unauthorized` -- the gateway answered and refused this device's pairing.
 *   Logically `offline` (nothing can be sent there), but the remedy is pairing
 *   again, not waiting, so it is never shown as a network problem.
 * - `repair` -- the gateway requires encrypted transport and this device's
 *   record has no key for it (paired before encryption was turned on). Also
 *   logically `offline`, and also remedied by pairing again; said apart from
 *   `unauthorized` because the reader did nothing to lose the pairing.
 */
export type ConnectionStatus = ServerReachability | 'reconnecting' | 'unauthorized' | 'repair';

/** Pairing again is the remedy for this status, and the screen should offer it. */
export function statusNeedsPairing(status: ConnectionStatus): status is 'repair' | 'unauthorized' {
  return status === 'repair' || status === 'unauthorized';
}

/** The terminal event stream: up, or down with a retry scheduled. Absent when not wanted. */
export type StreamChannelPhase = 'open' | 'retrying';

/** The live channels held to one computer, as `stores/server-channels` reports them. */
export type ServerChannels = {
  /** The agent event socket (`GatewaySocketState`). */
  socket?: string;
  stream?: StreamChannelPhase;
};

/** The connection state for the one gateway currently owned by a workspace. */
export type ActiveServerConnection = {
  serverId: string;
  phase: 'connecting' | 'connected' | 'reconnecting' | 'offline';
};

/**
 * The gateway's own phase, as the status light should read it.
 *
 * A workspace whose terminal backend (`herdr-core`, Herdr) is down reports `offline`,
 * yet the gateway answered to say so: the machine is up and only the backend
 * is missing. The light is about the gateway, so that reads as connected --
 * the same call the in-workspace notice makes -- rather than "Offline, not
 * answering" beside a screen that is quoting the gateway's own reply.
 */
export function gatewayConnectionPhase(
  phase: ActiveServerConnection['phase'],
  backendUnavailable?: boolean
): ActiveServerConnection['phase'] {
  return backendUnavailable ? 'connected' : phase;
}

/** The result of one probe, held in memory for the life of the launch. */
export type ReachabilityProbe = {
  serverId: string;
  ok: boolean;
  checkedAtMs: number;
  /**
   * The `/health` body this probe already paid for, when it was one the
   * prewarm may build on.
   *
   * The dot only needs `response.ok`, but the body arrives with it, and the
   * workspace prewarm's first request used to be a second `/health` to the same
   * gateway a few hundred milliseconds later. Carrying it here is what makes
   * that second round trip unnecessary (`lib/workspace-snapshot`).
   *
   * Null has one meaning and it is not "no answer": it means *nothing here is
   * safe to warm from* -- the probe failed, the body was unreadable, or it
   * failed `assertSupportedHerdr`. The warm then asks for health itself and
   * gets the real error. Typed loosely on purpose so this module, which is pure
   * and dependency-free, does not have to import the transport's response
   * types; `stores/server-reachability` is where the shape is established.
   */
  health?: unknown;
  /**
   * The gateway answered 401/403: it no longer accepts this device's pairing.
   * Kept until a later probe says otherwise -- a revoked pairing does not
   * expire back into a working one.
   */
  unauthorized?: boolean;
  /**
   * The HTTP status *this* probe heard; `null` when it got no answer. Unlike
   * `unauthorized`, never carried over from an earlier probe.
   */
  status?: number | null;
  /**
   * A newer probe of this server is in flight. A stale answer keeps speaking
   * until it lands rather than dropping to `unknown` for the length of the
   * round trip: anything that re-rendered the row while the probe was past
   * {@link REACHABILITY_FRESH_MS} -- a theme change re-skins every screen --
   * otherwise flashed `NOT CONNECTED` for a second and then went back to
   * `ONLINE` (iOS pass, finding 6).
   */
  rechecking?: boolean;
};

/**
 * How long a probe is allowed to speak for the present.
 *
 * Short on purpose: this drives a light labelled `ONLINE`, and the promise that
 * word makes is about now, not about the last minute. Anything older reverts to
 * `unknown` -- the app stops claiming, rather than starts guessing.
 */
export const REACHABILITY_FRESH_MS = 45 * 1000;

/**
 * Long enough that leaving the screen and coming back does not re-probe, short
 * enough that a machine going down while the list is open is noticed.
 */
export const REACHABILITY_RECHECK_MS = 30 * 1000;

/** A gateway that has not answered within this is treated as not answering. */
export const REACHABILITY_TIMEOUT_MS = 4000;

/**
 * How many servers the home screen is willing to ask about at once.
 *
 * The list used to ask exactly one -- the configured record -- and say
 * `NOT CONNECTED` about every other card. That was truthful, but it made the
 * common case wrong: someone with three machines saw one status light and two
 * shrugs, on a screen whose entire job is to say which machines are up.
 *
 * So the fan-out is bounded rather than forbidden. The reason it was forbidden
 * has not gone away -- each record carries its own pairing token, and a list
 * that probed everything would put every token on the wire on every launch --
 * but the mitigation that matters is a ceiling plus an ordering, not a limit of
 * one. Four is `MAX_WARM_SERVERS` (`lib/server-warm-cache.ts`), and for the same
 * reason: this exists to make the machines someone actually uses answer for
 * themselves, not to hold an opinion about every machine they have ever paired.
 *
 * Each token still goes only to the server that issued it. What the ceiling buys
 * is that a long-lived install with twenty paired records does not quietly become
 * a device that contacts twenty hosts every time the app is opened.
 */
export const MAX_PROBED_SERVERS = 4;

/**
 * Which servers get asked, in which order, out of the ones that *can* be asked.
 *
 * Eligibility is the caller's to decide and is deliberately not re-derived here:
 * the demo record, and any record reached through an SSH tunnel, are excluded
 * before this is called, because a tunnelled record's stored address belongs to
 * the SSH host rather than the gateway (`stores/server-reachability.ts`). This
 * function only answers "of the ones we may ask, which four".
 *
 * The configured server leads whenever it is eligible. It is the one the app is
 * already pointed at, the one whose workspace is warmed, and the one whose
 * answer the reader is most likely waiting on -- so it must not lose its place
 * to a machine that happens to have been opened more recently.
 *
 * After that, most recently viewed first. A server never opened on this device
 * has no mark and sorts last, keeping its position in the record list so the
 * order is stable rather than arbitrary; a fresh install with four records
 * therefore probes them top-down, which is the order they are drawn in.
 */
export function serversToProbe<T extends { serverId: string }>(
  eligible: readonly T[],
  lastViewedByServer: Readonly<Record<string, number>>,
  configuredServerId?: string,
  limit: number = MAX_PROBED_SERVERS
): T[] {
  if (limit <= 0) return [];
  const rank = (record: T, index: number) => {
    if (record.serverId === configuredServerId) return { tier: 0, at: 0, index };
    const at = lastViewedByServer[record.serverId];
    return typeof at === 'number' && Number.isFinite(at)
      ? { tier: 1, at, index }
      : { tier: 2, at: 0, index };
  };
  return eligible
    .map((record, index) => ({ record, ...rank(record, index) }))
    .sort((a, b) => a.tier - b.tier || b.at - a.at || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.record);
}

export function reachabilityFromProbe(
  probe: ReachabilityProbe | undefined,
  nowMs: number = Date.now(),
  /** Whether a stale answer may stand in while its re-check is in flight. */
  holdWhileRechecking = true
): ServerReachability {
  if (!probe) return 'unknown';
  const stale = nowMs - probe.checkedAtMs > REACHABILITY_FRESH_MS;
  if (stale && !(holdWhileRechecking && probe.rechecking)) return 'unknown';
  return probe.ok ? 'live' : 'offline';
}

/** A failed check cannot erase authenticated contact received while it was in flight. */
export function settleReachabilityProbe(
  previous: ReachabilityProbe | undefined,
  answer: ReachabilityProbe,
  startedAtMs: number
): ReachabilityProbe {
  if (
    !answer.ok &&
    !answer.unauthorized &&
    previous?.ok &&
    previous.serverId === answer.serverId &&
    previous.checkedAtMs >= startedAtMs
  ) {
    return { ...previous, rechecking: false };
  }
  return answer;
}

/**
 * Resolve the status for one server using the strongest scoped evidence.
 *
 * A connected workspace is immediate positive evidence for its own server.
 * An offline channel is weaker than a fresh health probe: the channel may be
 * stale after a restart while the gateway is already answering again. Other
 * servers, and transitional workspace states, continue to use the same
 * freshness-bounded probe as Home.
 */
export function resolveServerReachability(
  serverId: string,
  probe: ReachabilityProbe | undefined,
  activeConnection?: ActiveServerConnection,
  nowMs: number = Date.now(),
  channels?: ServerChannels
): ServerReachability {
  return reachabilityOfStatus(
    resolveConnectionStatus({ serverId, probe, activeConnection, channels, nowMs })
  );
}

/**
 * The status for one computer, from every piece of evidence the app holds.
 *
 * In order of strength:
 *
 * 1. A live channel -- the agent socket past its handshake, the terminal
 *    stream up, or the workspace's own connection -- is `live`. The gateway is
 *    talking to us right now; no probe can know better.
 * 2. A fault held against the pairing (`stores/pairing-faults`): `repair` or
 *    `unauthorized`. Remembered from a refusal the gateway gave, cleared only
 *    by pairing again or by the gateway accepting the token once more -- so
 *    it outranks a probe, which is not even sent while it stands.
 * 3. A fresh probe that answered is `live`.
 * 4. A refusal of the pairing, from the socket or the probe, is
 *    `unauthorized`.
 * 5. A fresh probe that failed, or the workspace's channel giving up, is
 *    `offline`.
 * 6. For the selected computer only, a channel that is mid-reconnect is
 *    `reconnecting`: the app is trying, and saying "Not connected" beside a
 *    session it is about to resume would be the wrong word.
 * 7. Otherwise `unknown` -- nobody asked recently, which is not "down".
 */
export function resolveConnectionStatus(input: {
  serverId: string;
  probe: ReachabilityProbe | undefined;
  activeConnection?: ActiveServerConnection;
  channels?: ServerChannels;
  /** What is held against this computer's pairing, if anything. */
  fault?: PairingFault;
  /** The computer the app is pointed at; only it is ever `reconnecting`. */
  selected?: boolean;
  nowMs?: number;
}): ConnectionStatus {
  const { serverId, probe, channels, fault, selected = false, nowMs = Date.now() } = input;
  const active =
    input.activeConnection?.serverId === serverId ? input.activeConnection.phase : undefined;
  if (channels?.socket === 'open' || channels?.stream === 'open' || active === 'connected') {
    return 'live';
  }
  if (fault) return fault;
  const probed = reachabilityFromProbe(probe, nowMs);
  if (probed === 'live') return 'live';
  if (channels?.socket === 'unauthorized' || probe?.unauthorized) return 'unauthorized';
  if (probed === 'offline' || active === 'offline') return 'offline';
  if (
    selected &&
    (channels?.socket === 'connecting' ||
      channels?.socket === 'backoff' ||
      channels?.stream === 'retrying' ||
      active === 'reconnecting')
  ) {
    return 'reconnecting';
  }
  return 'unknown';
}

/** A gateway refusing this device's pairing, rather than failing to answer. */
export function statusRefusesPairing(status: number | null | undefined): boolean {
  return status === 401 || status === 403;
}

/**
 * Whether a probe says the computer is down. One that answered and refused
 * the token it was asked with (401/403) is not: it is there, and that token
 * may be one a re-pair has replaced since.
 */
export function probeSaysDown(
  probe: Pick<ReachabilityProbe, 'ok' | 'unauthorized'> | undefined
): boolean {
  return probe?.ok === false && probe.unauthorized !== true;
}

/**
 * What one forced probe says about this device's pairing, for the socket's
 * authorization check. Only an answer the probe just produced counts: a
 * probe that timed out keeps an earlier 401 in `unauthorized`, and that must
 * not stand down a socket now.
 */
export function authorizationFromProbe(
  checkedAtBeforeMs: number | undefined,
  probe: ReachabilityProbe | undefined
): 'authorized' | 'unauthorized' | 'unknown' {
  if (!probe || probe.checkedAtMs === checkedAtBeforeMs) return 'unknown';
  if (probe.ok) return 'authorized';
  return statusRefusesPairing(probe.status) ? 'unauthorized' : 'unknown';
}

/**
 * Whether Home lists this computer. Home shows the computers that are up;
 * offline ones are managed in Settings › Computers.
 *
 * A failed answer keeps hiding the computer after it goes stale (the status
 * reads `unknown` then), so it does not reappear between re-checks; one never
 * asked, or last heard answering, stays listed until a probe says it is down.
 * A `kept` computer -- the selected one, the deck's front -- is always listed.
 */
export function homeListsComputer(
  status: ConnectionStatus,
  lastProbeDown: boolean,
  kept: boolean
): boolean {
  if (kept) return true;
  if (status === 'offline') return false;
  return status !== 'unknown' || !lastProbeDown;
}

/** What the rest of the app decides with: a row's richer word, folded back. */
export function reachabilityOfStatus(status: ConnectionStatus): ServerReachability {
  if (status === 'reconnecting') return 'unknown';
  if (statusNeedsPairing(status)) return 'offline';
  return status;
}

/**
 * How often Home re-reads freshness while it is on screen. Without a tick a
 * probe's 45 s window ran out only when something else re-rendered the list,
 * and a selected computer was never asked again until the next focus.
 */
export const REACHABILITY_TICK_MS = 15 * 1000;

/**
 * What the probe has to say to the workspace prewarm.
 *
 * Two separate answers, from the one round trip the dot already made:
 *
 * - `warm` -- whether running the prewarm at all is worth a request. A server
 *   that *just* failed to answer has nothing to warm from, and firing six more
 *   requests at it is six more four-second timeouts for a screen the reader is
 *   looking at now. "We never asked" and "we asked a while ago" are not that:
 *   they are absence of evidence, and the warm goes ahead exactly as it did
 *   before.
 * - `health` -- the `/health` body the warm would otherwise have asked for
 *   itself, when there is one worth reusing.
 *
 * Freshness is `REACHABILITY_FRESH_MS`, the same window the dot is allowed to
 * speak for. Past it the probe stops being evidence for the light, and it must
 * stop being evidence for the warm on the same tick: a health body that no
 * longer backs a green dot cannot be the one the prewarm builds a snapshot on.
 */
export function prewarmGate(
  probe: ReachabilityProbe | undefined,
  nowMs: number = Date.now()
): { warm: boolean; health: unknown } {
  // Strictly fresh: a held answer is good enough for a light, not for a warm.
  const state = reachabilityFromProbe(probe, nowMs, false);
  if (state === 'offline') return { warm: false, health: null };
  if (state === 'unknown') return { warm: true, health: null };
  return { warm: true, health: probe?.health ?? null };
}

/** Whether a fresh enough answer is already on hand. */
export function needsReachabilityProbe(
  probe: ReachabilityProbe | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!probe) return true;
  return nowMs - probe.checkedAtMs >= REACHABILITY_RECHECK_MS;
}

// The words that travel with the dot used to be written here. They moved to
// `src/i18n/labels.ts` when the app learned a second language: this module
// decides *which* state a server is in, and the view layer decides what that
// state is called. The rule they carried has not changed -- colour alone is
// never a status, and the two greys ("asked, no answer" and "never asked") are
// told apart by the words and by the dot being hollow, never by hue.

/**
 * Whether what the mirror remembers is still worth colouring in.
 *
 * A stale snapshot was already dimmed; this adds the other half of the same
 * rule. If the machine is known not to be answering, nothing it last reported
 * is current either, so its agents drop to neutral rather than sitting there in
 * green. `unknown` deliberately does not: not having asked is not evidence.
 */
export function agentStatusesAreCurrent(
  reachability: ServerReachability,
  snapshotIsStale: boolean
): boolean {
  return !snapshotIsStale && reachability !== 'offline';
}
