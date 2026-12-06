import { parseHomeFrame, type HomeFrame, type HomeSource } from './home-summary';
/**
 * The frames of the gateway's event WebSocket (`GET /api/ws`), sealed and not.
 *
 * The app half of `agents/ws_routes.rs` (`FrameCodec`) and
 * `transport::derive_ws_server_key` / `derive_ws_client_key` in muqun-gateway;
 * the two must agree byte for byte:
 *
 *  - keys: HKDF-SHA256(device key, salt "muqun-transport-v1"), 32 bytes, info
 *    "muqun-transport-v1/ws/{connectionId}/{requestNonce}" for server frames
 *    and "muqun-transport-v1/ws-client/{connectionId}/{requestNonce}" for the
 *    client's. `requestNonce` is the upgrade envelope's nonce as sent.
 *  - nonce: the frame's seq, big-endian in the low eight of twelve bytes (the
 *    SSE record's layout). Each direction counts its own seq from 0.
 *  - AAD: "{requestAad}\n{connectionId}\n{seq}".
 *  - wire: `{"seq":0,"cid":"…","c":"…"}` for the first server frame (the id is
 *    needed to derive the key that opens it), `{"seq":n,"c":"…"}` after.
 *
 * Pure -- the cipher arrives through {@link SocketFrameCrypto} -- so the
 * sequencing and failure rules run under bun without a native module.
 */
import { parseAgentDomainEvent, type AgentDomainEvent } from './agent-protocol';
import { streamRecordNonce } from './sse-record';
import { parseTaskView, type TaskView } from './task-ledger';

export const AGENT_SOCKET_PATH = '/api/ws';
/** The frame vocabulary this build speaks; `hello` must name the same. */
export const AGENT_SOCKET_PROTOCOL = 1;

const HKDF_SALT = 'muqun-transport-v1';

/** What quick-crypto provides in the app and node provides in the tests. */
export interface SocketFrameCrypto {
  /** HKDF-SHA256, 32-byte output. */
  hkdf(material: Uint8Array, salt: string, info: string): Uint8Array;
  /** AES-256-GCM over UTF-8 text; base64url (no padding) ciphertext with the tag appended. */
  seal(key: Uint8Array, nonce: Uint8Array, aad: string, plaintext: string): string;
  /** The inverse of `seal`. Must throw on authentication failure. */
  open(key: Uint8Array, nonce: Uint8Array, aad: string, ciphertext: string): string;
}

/** A frame the socket cannot carry on from. The connection is closed and reopened. */
export class AgentSocketProtocolError extends Error {
  override name = 'AgentSocketProtocolError';
}

export interface AgentSocketKeys {
  server: Uint8Array;
  client: Uint8Array;
}

export function deriveAgentSocketKeys(
  crypto: SocketFrameCrypto,
  material: Uint8Array,
  connectionId: string,
  requestNonce: string
): AgentSocketKeys {
  return {
    server: crypto.hkdf(material, HKDF_SALT, `${HKDF_SALT}/ws/${connectionId}/${requestNonce}`),
    client: crypto.hkdf(
      material,
      HKDF_SALT,
      `${HKDF_SALT}/ws-client/${connectionId}/${requestNonce}`
    ),
  };
}

export function agentSocketFrameAad(requestAad: string, connectionId: string, seq: number): string {
  return `${requestAad}\n${connectionId}\n${seq}`;
}

/** Turns wire text into plaintext frames and back, for one connection. */
export interface AgentSocketCodec {
  /** The plaintext of one server message. Throws when the connection is poisoned. */
  openServer(wire: string): string;
  /** The wire text of one client frame. Throws before the connection id is known. */
  sealClient(plaintext: string): string;
  /** The id the first sealed frame named; null on a plaintext connection. */
  readonly connectionId: string | null;
}

/** A device paired without a transport key: every frame is its own plaintext. */
export class PlainAgentSocketCodec implements AgentSocketCodec {
  readonly connectionId = null;
  openServer(wire: string): string {
    return wire;
  }
  sealClient(plaintext: string): string {
    return plaintext;
  }
}

interface SealedWireFrame {
  seq: number;
  cid?: string;
  c: string;
}

function parseSealedWire(wire: string): SealedWireFrame {
  let value: unknown;
  try {
    value = JSON.parse(wire);
  } catch {
    throw new AgentSocketProtocolError('The server sent an unreadable socket frame.');
  }
  const frame = value as Partial<SealedWireFrame> | null;
  if (
    !frame ||
    typeof frame !== 'object' ||
    typeof frame.seq !== 'number' ||
    !Number.isSafeInteger(frame.seq) ||
    frame.seq < 0 ||
    typeof frame.c !== 'string' ||
    (frame.cid !== undefined && typeof frame.cid !== 'string')
  ) {
    // Includes a plaintext frame on a sealed connection: fail closed.
    throw new AgentSocketProtocolError('The server sent a socket frame that is not sealed.');
  }
  return frame as SealedWireFrame;
}

/**
 * One encrypted connection's two directions.
 *
 * Every rule fails closed by throwing, and a throw poisons the connection: a
 * gap is indistinguishable from deletion, and a repeat from replay.
 */
export class SealedAgentSocketCodec implements AgentSocketCodec {
  private readonly crypto: SocketFrameCrypto;
  private readonly material: Uint8Array;
  private readonly requestAad: string;
  private readonly requestNonce: string;
  private keys: AgentSocketKeys | null = null;
  private cid: string | null = null;
  private nextServerSeq = 0;
  private nextClientSeq = 0;

  constructor(options: {
    crypto: SocketFrameCrypto;
    /** The device transport key material. */
    material: Uint8Array;
    /** The AAD the upgrade was sealed under: "GET /api/ws". */
    requestAad: string;
    /** The upgrade envelope's nonce, exactly as transmitted (base64url). */
    requestNonce: string;
  }) {
    this.crypto = options.crypto;
    this.material = options.material;
    this.requestAad = options.requestAad;
    this.requestNonce = options.requestNonce;
  }

  get connectionId(): string | null {
    return this.cid;
  }

  openServer(wire: string): string {
    const frame = parseSealedWire(wire);
    if (frame.seq !== this.nextServerSeq) {
      throw new AgentSocketProtocolError('The event socket lost its place.');
    }
    if (this.keys === null) {
      // The first frame names the connection; the key that opens it derives
      // from that name, so a frame spliced from another connection fails.
      if (!frame.cid) {
        throw new AgentSocketProtocolError('The first socket frame did not name its connection.');
      }
      this.cid = frame.cid;
      this.keys = deriveAgentSocketKeys(this.crypto, this.material, frame.cid, this.requestNonce);
    }
    let plaintext: string;
    try {
      plaintext = this.crypto.open(
        this.keys.server,
        streamRecordNonce(frame.seq),
        agentSocketFrameAad(this.requestAad, this.cid as string, frame.seq),
        frame.c
      );
    } catch {
      throw new AgentSocketProtocolError('A socket frame failed authentication.');
    }
    this.nextServerSeq = frame.seq + 1;
    return plaintext;
  }

  sealClient(plaintext: string): string {
    if (this.keys === null || this.cid === null) {
      throw new AgentSocketProtocolError('The socket cannot send before the server said hello.');
    }
    const seq = this.nextClientSeq;
    const c = this.crypto.seal(
      this.keys.client,
      streamRecordNonce(seq),
      agentSocketFrameAad(this.requestAad, this.cid, seq),
      plaintext
    );
    this.nextClientSeq = seq + 1;
    return JSON.stringify({ seq, c });
  }
}

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

export type AgentSocketServerFrame =
  | HomeFrame
  | {
      t: 'history_response';
      requestId: string;
      sourceId: string;
      asid: string;
      status: number;
      body: unknown;
    }
  | { t: 'subscribed'; home: true }
  | { t: 'hello'; connectionId: string; protocol: number; generation?: string }
  | { t: 'subscribed'; asid: string }
  | { t: 'subscribed'; all: true }
  /** `subscribe_tasks` is in effect: task frames only from here on. */
  | { t: 'subscribed'; tasks: true }
  /** `event` already parsed; null when this build has no branch for it. */
  | { t: 'event'; asid: string; seq: number; event: AgentDomainEvent | null }
  /**
   * `task.updated`, which the gateway sends on no session: as an `event` frame
   * with no `asid` under `subscribe_all`, as a `task` frame under `subscribe_tasks`.
   */
  | { t: 'task'; seq: number; task: TaskView }
  /** `task.deleted` (`task_ledger_delete`), carried the same two ways as `task.updated`. */
  | { t: 'task_deleted'; seq: number; taskId: string }
  /**
   * `asid` "" means every session. `tasks` with an empty `asid` is the task
   * channel alone falling behind: refresh the task list, not every timeline.
   */
  | { t: 'resync'; asid: string; tasks?: true }
  /**
   * Under `subscribe_tasks`: the folder a task this device opens without a
   * `cwd` runs in (`~` for the home directory), `null` when the gateway
   * cannot say. Sent after `subscribed`, after a task resync, and when a task
   * the device opened changes it (Gateway Task 20).
   */
  | { t: 'defaults'; defaultCwd: string | null }
  | { t: 'pong' }
  | { t: 'error'; code: string };

export type AgentSocketClientFrame =
  | {
      t: 'history_request';
      request: {
        request_id: string;
        asid: string;
        operation: 'snapshot' | 'earlier' | 'delta' | 'window' | 'page' | 'group';
        cursor?: string;
        refresh?: boolean;
        after?: number;
        limit?: number;
        retained?: boolean;
        if_seq?: number;
        grouped?: boolean;
        group_id?: string;
      };
    }
  | { t: 'resync_home_overview'; source_id: string }
  | {
      t: 'subscribe_home';
      home: { sources: readonly HomeSource[]; overview?: boolean; overview_sections?: boolean };
    }
  | { t: 'unsubscribe_home' }
  | { t: 'subscribe'; asid: string }
  | { t: 'unsubscribe'; asid: string }
  | { t: 'subscribe_all' }
  | { t: 'subscribe_tasks' }
  | { t: 'ping' };

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** `task.updated` or `task.deleted`; null for any other task-channel event. */
function taskFrame(name: string | null, seq: number, data: unknown): AgentSocketServerFrame | null {
  if (name === 'task.deleted') {
    const taskId = str((data as { task_id?: unknown } | null)?.task_id);
    return taskId ? { t: 'task_deleted', seq, taskId } : null;
  }
  if (name !== 'task.updated') return null;
  const task = parseTaskView(data);
  return task ? { t: 'task', seq, task } : null;
}

/**
 * One plaintext server frame, or null for a frame this build does not know --
 * the vocabulary may grow; an older App ignores what it cannot read. A frame
 * that is not JSON at all is a broken connection and throws.
 */
export function parseAgentSocketFrame(plaintext: string): AgentSocketServerFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(plaintext);
  } catch {
    throw new AgentSocketProtocolError('The server sent an unreadable socket frame.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  switch (rec.t) {
    case 'home':
    case 'home_overview':
    case 'home_status': {
      const frame = parseHomeFrame(rec);
      if (!frame) throw new AgentSocketProtocolError('Invalid Home summary frame.');
      return frame;
    }
    case 'history_response': {
      if (
        !str(rec.request_id) ||
        !str(rec.source_id) ||
        !str(rec.asid) ||
        !Number.isInteger(rec.status)
      )
        throw new AgentSocketProtocolError('Invalid history response.');
      return {
        t: 'history_response',
        requestId: rec.request_id as string,
        sourceId: rec.source_id as string,
        asid: rec.asid as string,
        status: rec.status as number,
        body: rec.body,
      };
    }
    case 'hello': {
      const connectionId = str(rec.connection_id);
      if (!connectionId || typeof rec.protocol !== 'number') return null;
      // The gateway process's run, absent before gateways named one.
      const generation = str(rec.generation);
      return {
        t: 'hello',
        connectionId,
        protocol: rec.protocol,
        ...(generation ? { generation } : {}),
      };
    }
    case 'subscribed': {
      if (rec.home === true) return { t: 'subscribed', home: true };
      if (rec.all === true) return { t: 'subscribed', all: true };
      if (rec.tasks === true) return { t: 'subscribed', tasks: true };
      const asid = str(rec.asid);
      return asid ? { t: 'subscribed', asid } : null;
    }
    case 'event': {
      const asid = str(rec.asid);
      const name = str(rec.event);
      if (name === null) return null;
      const seq = typeof rec.seq === 'number' && Number.isFinite(rec.seq) ? rec.seq : 0;
      // Not about a session. The events this build reads there are a task's.
      if (asid === null) return taskFrame(name, seq, rec.data);
      // `data` is the SSE `data:` payload embedded as JSON; the parser the SSE
      // path uses takes it from here unchanged.
      return { t: 'event', asid, seq, event: parseAgentDomainEvent(name, rec.data) };
    }
    case 'task': {
      const seq = typeof rec.seq === 'number' && Number.isFinite(rec.seq) ? rec.seq : 0;
      return taskFrame(str(rec.event), seq, rec.data);
    }
    case 'resync': {
      const asid = str(rec.asid);
      if (asid === null) return null;
      return rec.tasks === true && !asid
        ? { t: 'resync', asid, tasks: true }
        : { t: 'resync', asid };
    }
    case 'defaults':
      return { t: 'defaults', defaultCwd: str(rec.default_cwd) || null };
    case 'pong':
      return { t: 'pong' };
    case 'error': {
      return { t: 'error', code: str(rec.code) ?? 'unknown' };
    }
    default:
      return null;
  }
}

export function serializeAgentSocketFrame(frame: AgentSocketClientFrame): string {
  return JSON.stringify(frame);
}
