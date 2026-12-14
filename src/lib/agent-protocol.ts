/**
 * The agent wire contract, as types and as tolerant parsers.
 *
 * Deliberately free of any React Native import so it can be unit tested
 * directly: `agent-session.ts` owns the fetching and re-exports everything
 * here, but nothing here knows what a fetch is.
 *
 * Two rules hold for every function in this file.
 *
 * **Everything takes `unknown`.** The gateway is a program on someone else's
 * machine, running a version this build has never seen; a field that is a
 * string today is a number in the next release, and the phone must show
 * whatever it can of the rest rather than a red screen.
 *
 * **Nothing throws, and nothing asserts.** No `!`, no `as` onto a shape that
 * was not checked. A row that cannot be understood comes back `null` and is
 * dropped by the caller, which is the only honest thing to do with it.
 *
 * The field names are the gateway's own (snake_case), with the two documented
 * exceptions carried verbatim: a tool call's `metadata` and `content` are
 * OpenCode's payloads and stay camelCase.
 */

import { parseAgentSessionRuntime, type AgentSessionRuntime } from './agent-session-runtime';
import { parseLedgerDelivery, type LedgerDelivery } from './task-ledger';
import { parseKeyboardVocabulary, type KeyboardVocabulary } from './key-vocabulary';
import {
  normalizeHostPathSource,
  parseMessageImageAssets,
  type MessageImageAsset,
} from './message-images';
import { messageImageForSource } from './gateway-image-previews';
import { stripTaskInstruction } from './task-plumbing';
import { asFiniteNumber, asRecord, asString } from './record';
import type { UploadLimits, UploadedAttachment } from './attachment-queue';
import { gatewayUploadName, splitUploadedAttachmentSuffix } from './uploaded-attachments';

export { asFiniteNumber, asRecord, asString } from './record';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export function asBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') out.push(entry);
  }
  return out;
}

/** The first of `keys` that holds a non-empty string. */
function pickString(rec: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Shared value objects
// ---------------------------------------------------------------------------

/** An error as every agent payload spells it. `status` is an HTTP-ish code. */
export interface AgentErrorInfo {
  name: string;
  message: string;
  status?: number;
}

export function parseAgentError(value: unknown): AgentErrorInfo | undefined {
  const rec = asRecord(value);
  if (!rec) {
    // A bare string is not the documented shape, but a gateway that sends one
    // is still saying something the reader should see.
    const bare = asString(value);
    return bare ? { name: 'unknown', message: bare } : undefined;
  }
  const message = pickString(rec, ['message', 'error', 'detail']) ?? '';
  const name = pickString(rec, ['name', 'code']) ?? 'unknown';
  if (!message && name === 'unknown') return undefined;
  const status = asFiniteNumber(rec.status);
  return status === undefined ? { name, message } : { name, message, status };
}

export interface ModelRef {
  provider_id: string;
  model_id: string;
  /** Optional and omitted, never null — the contract is explicit about it. */
  variant?: string;
}

export function parseModelRef(value: unknown): ModelRef | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const providerId = pickString(rec, ['provider_id', 'providerID', 'provider']);
  const modelId = pickString(rec, ['model_id', 'modelID', 'model']);
  if (!providerId || !modelId) return null;
  const variant = pickString(rec, ['variant']);
  return variant
    ? { provider_id: providerId, model_id: modelId, variant }
    : {
        provider_id: providerId,
        model_id: modelId,
      };
}

export interface TokensUsage {
  input: number;
  output: number;
  reasoning?: number;
  cache_read?: number;
  cache_write?: number;
}

export function parseTokensUsage(value: unknown): TokensUsage | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const cache = asRecord(rec.cache);
  const input = asFiniteNumber(rec.input);
  const output = asFiniteNumber(rec.output);
  const reasoning = asFiniteNumber(rec.reasoning);
  // `…/context` nests the two cache counters; `AgentSessionInfo` flattens them.
  const cacheRead = asFiniteNumber(rec.cache_read) ?? asFiniteNumber(cache?.read);
  const cacheWrite = asFiniteNumber(rec.cache_write) ?? asFiniteNumber(cache?.write);
  if ([input, output, reasoning, cacheRead, cacheWrite].every((count) => count === undefined))
    return undefined;
  const usage: TokensUsage = { input: input ?? 0, output: output ?? 0 };
  if (reasoning !== undefined) usage.reasoning = reasoning;
  if (cacheRead !== undefined) usage.cache_read = cacheRead;
  if (cacheWrite !== undefined) usage.cache_write = cacheWrite;
  return usage;
}

export interface ContextLimit {
  context?: number;
  output?: number;
  input?: number;
}

export function parseContextLimit(value: unknown): ContextLimit | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const limit: ContextLimit = {};
  const context = asFiniteNumber(rec.context);
  const output = asFiniteNumber(rec.output);
  const input = asFiniteNumber(rec.input);
  if (context !== undefined) limit.context = context;
  if (output !== undefined) limit.output = output;
  if (input !== undefined) limit.input = input;
  return context === undefined && output === undefined && input === undefined ? undefined : limit;
}

// ---------------------------------------------------------------------------
// Session info
// ---------------------------------------------------------------------------

/**
 * The run state of one agent session, in the gateway's own vocabulary.
 *
 * `busy`/`idle` come from `session.execution.*`; `failed` carries an error;
 * `interrupted` is what an abort produces; `retry` is a scheduled retry, which
 * may also carry the error that caused it. `unknown` is the honest answer when
 * the engine has not said, and it is never rendered as idle.
 */
export type AgentRunStatus = 'busy' | 'idle' | 'failed' | 'interrupted' | 'retry' | 'unknown';

const RUN_STATUSES: readonly AgentRunStatus[] = [
  'busy',
  'idle',
  'failed',
  'interrupted',
  'retry',
  'unknown',
];

/**
 * Status, with the older spellings this app used to send accepted on the way
 * in so a session that was cached before the rename still reads.
 */
export function parseRunStatus(value: unknown): AgentRunStatus {
  const raw = asString(value)?.toLowerCase();
  if (!raw) return 'unknown';
  if ((RUN_STATUSES as readonly string[]).includes(raw)) return raw as AgentRunStatus;
  if (raw === 'running' || raw === 'working') return 'busy';
  if (raw === 'error' || raw === 'failure') return 'failed';
  if (raw === 'paused' || raw === 'aborted' || raw === 'terminated') return 'interrupted';
  return 'unknown';
}

/** Whether the agent loop is doing something right now. */
export function isBusyStatus(status: AgentRunStatus | undefined): boolean {
  return status === 'busy' || status === 'retry';
}

export interface AgentSessionRevert {
  message_id?: string;
  part_id?: string;
  snapshot?: string;
  /**
   * The file changes the rollback would undo, when OpenCode worked them out.
   *
   * `POST …/revert/stage {files: true}` asks for them, and they arrive as
   * `FileDiff.Info[]` -- the same shape `…/vcs/diff` answers with, so the
   * confirmation draws them with the components that already exist. It was
   * parsed as a list of paths, which is not what any version of this route has
   * ever sent; a list of strings is still read, because a parser that throws
   * away what it does not recognise is how a preview ends up empty.
   */
  files?: FileDiffItem[];
}

/**
 * A staged rollback: the boundary, and what undoing it would change.
 *
 * `null` when there is nothing staged, which is what `agent.revert.changed`
 * says on `committed` and `cleared`.
 */
export function parseAgentSessionRevert(value: unknown): AgentSessionRevert | null {
  const rec = asRecord(value);
  if (!rec) return null;
  // The stage route wraps it; the session's own `info.revert` does not.
  const body = asRecord(rec.revert) ?? rec;
  const staged: AgentSessionRevert = {};
  const messageId = pickString(body, ['message_id', 'messageID']);
  if (messageId) staged.message_id = messageId;
  const partId = pickString(body, ['part_id', 'partID']);
  if (partId) staged.part_id = partId;
  const snapshot = pickString(body, ['snapshot']);
  if (snapshot) staged.snapshot = snapshot;
  const files = parseRevertFiles(body.files);
  if (files.length > 0) staged.files = files;
  // A boundary with no message id is not a boundary. `files` alone cannot say
  // what a rollback would roll back to.
  return staged.message_id ? staged : null;
}

/** `FileDiff.Info[]`, or a bare list of paths from a gateway that sent one. */
function parseRevertFiles(value: unknown): FileDiffItem[] {
  if (!Array.isArray(value)) return [];
  const out: FileDiffItem[] = [];
  for (const entry of value) {
    const path = asString(entry);
    if (path) {
      out.push({ path, patch: '', additions: 0, deletions: 0 });
      continue;
    }
    const item = parseFileDiffItem(entry);
    if (item) out.push(item);
  }
  return out;
}

export interface AgentSessionFork {
  session_id?: string;
  boundary_type?: string;
  message_id?: string;
}

export interface AgentSessionInfo {
  asid: string;
  backend_session_id: string;
  /**
   * The agent that owns this session -- `opencode`, `deepseek`, ... A gateway
   * older than multi-agent sends nothing here, and one that has just learned
   * the field may send an empty string; both are the single OpenCode agent
   * that was the only one there ever was, so both read as `DEFAULT_AGENT_ID`.
   */
  agent_id: string;
  title: string;
  /** The persona inside the agent -- OpenCode's `build`, `plan`, ... */
  mode?: string;
  /**
   * `null` when OpenCode has not said which model this session runs on. The
   * gateway does not invent one, and neither does the app: a picker showing a
   * model the session is not using is worse than a picker showing nothing.
   */
  model: ModelRef | null;
  status: AgentRunStatus;
  /** Which runtime observed this session and accepts interaction. */
  runtime?: AgentSessionRuntime;
  directory?: string;
  cost?: number;
  tokens?: TokensUsage;
  context_usage?: AgentContextUsage;
  git_info?: { sha?: string; branch?: string; origin_url?: string };
  agent_name?: string;
  agent_role?: string;
  limit?: ContextLimit;
  parent_id?: string;
  project_id?: string;
  /** How the last run ended, when OpenCode reported it. */
  outcome?: string;
  error?: AgentErrorInfo;
  /** Set while a rollback is staged; clearing it is redo. */
  revert?: AgentSessionRevert;
  fork?: AgentSessionFork;
  time_idle?: number;
  time_viewed?: number;
  /** Predicted next-step user prompt (`agent_prompt_suggestions_v1`), cleared on send. */
  prompt_suggestion?: string;
  deleted?: boolean;
  updated_ms: number;
}

export function parseAgentSessionInfo(value: unknown): AgentSessionInfo | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const asid = pickString(rec, ['asid', 'id', 'session_id', 'sessionID']);
  if (!asid) return null;

  const info: AgentSessionInfo = {
    asid,
    backend_session_id: pickString(rec, ['backend_session_id']) ?? asid,
    agent_id: normalizeAgentId(rec.agent_id),
    title: asString(rec.title) ?? '',
    model: parseModelRef(rec.model),
    status: parseRunStatus(rec.status),
    updated_ms: asFiniteNumber(rec.updated_ms) ?? 0,
  };

  const runtime = parseAgentSessionRuntime(rec.runtime);
  if (runtime) info.runtime = runtime;

  const mode = pickString(rec, ['mode']);
  if (mode) info.mode = mode;
  const directory = pickString(rec, ['directory']);
  if (directory) info.directory = directory;
  const cost = asFiniteNumber(rec.cost);
  if (cost !== undefined) info.cost = cost;
  const tokens = parseTokensUsage(rec.tokens);
  if (tokens) info.tokens = tokens;
  if (asRecord(rec.context_usage)) info.context_usage = parseAgentContextUsage(rec.context_usage);
  const git = asRecord(rec.git_info);
  if (git) {
    const sha = pickString(git, ['sha']);
    const branch = pickString(git, ['branch']);
    const origin = pickString(git, ['origin_url']);
    info.git_info = {
      ...(sha ? { sha } : {}),
      ...(branch ? { branch } : {}),
      ...(origin ? { origin_url: origin } : {}),
    };
  }
  const agentName = pickString(rec, ['agent_name']);
  if (agentName) info.agent_name = agentName;
  const agentRole = pickString(rec, ['agent_role']);
  if (agentRole) info.agent_role = agentRole;
  const limit = parseContextLimit(rec.limit);
  if (limit) info.limit = limit;
  const parentId = pickString(rec, ['parent_id', 'parentID']);
  if (parentId) info.parent_id = parentId;
  const projectId = pickString(rec, ['project_id', 'projectID']);
  if (projectId) info.project_id = projectId;
  const outcome = pickString(rec, ['outcome']);
  if (outcome) info.outcome = outcome;
  const error = parseAgentError(rec.error);
  if (error) info.error = error;

  const revert = parseAgentSessionRevert(rec.revert);
  if (revert) info.revert = revert;

  const fork = asRecord(rec.fork);
  if (fork) {
    const forked: AgentSessionFork = {};
    const sessionId = pickString(fork, ['session_id', 'sessionID']);
    if (sessionId) forked.session_id = sessionId;
    const boundary = pickString(fork, ['boundary_type', 'boundaryType']);
    if (boundary) forked.boundary_type = boundary;
    const messageId = pickString(fork, ['message_id', 'messageID']);
    if (messageId) forked.message_id = messageId;
    info.fork = forked;
  }

  const timeIdle = asFiniteNumber(rec.time_idle);
  if (timeIdle !== undefined) info.time_idle = timeIdle;
  const timeViewed = asFiniteNumber(rec.time_viewed);
  if (timeViewed !== undefined) info.time_viewed = timeViewed;
  const promptSuggestion = pickString(rec, ['prompt_suggestion', 'promptSuggestion'])?.trim();
  if (promptSuggestion) info.prompt_suggestion = promptSuggestion;
  if (rec.deleted === true) info.deleted = true;

  return info;
}

/**
 * Fold an authoritative `AgentSessionInfo` (`agent.session.updated` or snapshot)
 * into a retained session record, clearing `prompt_suggestion` when omitted on
 * the wire while preserving `revert` (cleared only by `agent.revert.changed`).
 */
export function mergeAgentSessionUpdate(
  previous: AgentSessionInfo,
  incoming: AgentSessionInfo
): AgentSessionInfo {
  const merged: AgentSessionInfo = { ...previous, ...incoming };
  if (incoming.prompt_suggestion === undefined && 'prompt_suggestion' in merged) {
    delete merged.prompt_suggestion;
  }
  return merged;
}

export function parseAgentSessionList(value: unknown): AgentSessionInfo[] {
  const list = Array.isArray(value)
    ? value
    : Array.isArray(asRecord(value)?.sessions)
      ? (asRecord(value)?.sessions as unknown[])
      : [];
  const out: AgentSessionInfo[] = [];
  for (const entry of list) {
    const info = parseAgentSessionInfo(entry);
    if (info) out.push(info);
  }
  return out;
}

/** Unread is `time_idle > time_viewed`, and only when both are known. */
export function isSessionUnread(info: AgentSessionInfo): boolean {
  if (info.time_idle === undefined) return false;
  return info.time_idle > (info.time_viewed ?? 0);
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export type PermissionDecision = 'allow' | 'allow_always' | 'deny';

export function parsePermissionDecision(value: unknown): PermissionDecision | undefined {
  const raw = asString(value)?.toLowerCase();
  if (raw === 'allow' || raw === 'once') return 'allow';
  if (raw === 'allow_always' || raw === 'always') return 'allow_always';
  if (raw === 'deny' || raw === 'reject') return 'deny';
  return undefined;
}

export interface PermissionOption {
  index: number;
  label: string;
  decision: PermissionDecision;
}

export interface PermissionRequest {
  id: string;
  asid: string;
  action: string;
  resources: string[];
  /** What an "always" would whitelist project-wide; shown next to the option. */
  save: string[];
  prompt: string;
  tool?: string;
  source_message_id?: string;
  /** Matches a tool row's `part.id`, so the card attaches to the exact call. */
  source_tool_call_id?: string;
  metadata?: Record<string, unknown>;
  message?: string;
  options: PermissionOption[];
}

/**
 * The three answers a permission always has, for a request that arrived
 * without an `options[]` of its own.
 *
 * Decisions, not labels: the wording is the card's, through a macro, because a
 * pure module cannot hold one and an English string baked in here would render
 * in English in all eight languages.
 */
export const DEFAULT_PERMISSION_DECISIONS: readonly PermissionDecision[] = Object.freeze([
  'allow',
  'allow_always',
  'deny',
]);

export function parsePermissionRequest(value: unknown): PermissionRequest | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ['id', 'request_id', 'requestID']);
  if (!id) return null;

  const options: PermissionOption[] = [];
  if (Array.isArray(rec.options)) {
    for (const entry of rec.options) {
      const optionRec = asRecord(entry);
      if (!optionRec) continue;
      const label = pickString(optionRec, ['label', 'title', 'name']);
      const decision = parsePermissionDecision(optionRec.decision);
      if (!label || !decision) continue;
      options.push({
        index: asFiniteNumber(optionRec.index) ?? options.length,
        label,
        decision,
      });
    }
  }

  const request: PermissionRequest = {
    id,
    asid: pickString(rec, ['asid', 'session_id', 'sessionID']) ?? '',
    action: asString(rec.action) ?? '',
    resources: asStringArray(rec.resources),
    save: asStringArray(rec.save),
    prompt: asString(rec.prompt) ?? '',
    // Empty means "the engine offered no menu of its own", which is the card's
    // cue to draw the three every permission has in the reader's language.
    options,
  };

  const tool = pickString(rec, ['tool']);
  if (tool) request.tool = tool;
  const sourceMessageId = pickString(rec, ['source_message_id', 'sourceMessageID']);
  if (sourceMessageId) request.source_message_id = sourceMessageId;
  const sourceToolCallId = pickString(rec, ['source_tool_call_id', 'sourceToolCallID']);
  if (sourceToolCallId) request.source_tool_call_id = sourceToolCallId;
  const metadata = asRecord(rec.metadata);
  if (metadata) request.metadata = metadata;
  const message = pickString(rec, ['message']);
  if (message) request.message = message;

  return request;
}

/**
 * What an `allow_always` left behind.
 *
 * A project's list, not a session's: the session names the project and the
 * gateway reads it off OpenCode on every call. `action` and `resource` are the
 * pair the permission prompt showed as `save`, which is why they are shown
 * back in the same order.
 */
export interface SavedPermission {
  id: string;
  project_id?: string;
  action: string;
  resource: string;
}

export function parseSavedPermission(value: unknown): SavedPermission | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ['id']);
  if (!id) return null;
  const projectId = pickString(rec, ['project_id', 'projectID']);
  return {
    id,
    ...(projectId ? { project_id: projectId } : {}),
    action: pickString(rec, ['action']) ?? '',
    resource: pickString(rec, ['resource']) ?? '',
  };
}

export function parseSavedPermissions(value: unknown): SavedPermission[] {
  const list = Array.isArray(value) ? value : (asRecord(value)?.items as unknown[] | undefined);
  if (!Array.isArray(list)) return [];
  const out: SavedPermission[] = [];
  for (const entry of list) {
    const item = parseSavedPermission(entry);
    if (item) out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

export interface FormOption {
  value: string;
  label: string;
  description?: string;
}

export type FormConditionOp = 'eq' | 'neq';

/** A field is hidden unless every one of these holds against the answers. */
export interface FormCondition {
  key: string;
  op: FormConditionOp;
  value: unknown;
}

export type FormFieldFormat = 'email' | 'uri' | 'date' | 'date-time';

interface FormFieldBase {
  key: string;
  title: string;
  description?: string;
  required?: boolean;
  when: FormCondition[];
}

export type FormField =
  | (FormFieldBase & {
      type: 'string';
      placeholder?: string;
      default?: string;
      options?: FormOption[];
      format?: FormFieldFormat;
      min_length?: number;
      max_length?: number;
      pattern?: string;
      /** A value outside `options` is allowed. */
      custom?: boolean;
    })
  | (FormFieldBase & { type: 'number'; min?: number; max?: number; default?: number })
  | (FormFieldBase & { type: 'boolean'; default?: boolean })
  | (FormFieldBase & { type: 'multiselect'; options: FormOption[]; default?: string[] })
  | (FormFieldBase & { type: 'external'; url: string })
  | (FormFieldBase & { type: 'unknown'; raw_type: string });

export interface FormRequest {
  /** An optional answer while the agent continues working. Absent means blocking. */
  nonblocking?: boolean;
  id: string;
  asid: string;
  title: string;
  fields: FormField[];
}

function parseFormOptions(value: unknown): FormOption[] {
  if (!Array.isArray(value)) return [];
  const out: FormOption[] = [];
  for (const entry of value) {
    const rec = asRecord(entry);
    if (!rec) {
      const bare = asString(entry);
      if (bare) out.push({ value: bare, label: bare });
      continue;
    }
    const optionValue = asString(rec.value) ?? asString(rec.id);
    if (optionValue === undefined) continue;
    const description = pickString(rec, ['description']);
    out.push({
      value: optionValue,
      label: pickString(rec, ['label', 'title', 'name']) ?? optionValue,
      ...(description ? { description } : {}),
    });
  }
  return out;
}

function parseFormConditions(value: unknown): FormCondition[] {
  if (!Array.isArray(value)) return [];
  const out: FormCondition[] = [];
  for (const entry of value) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const key = asString(rec.key);
    if (!key) continue;
    out.push({ key, op: asString(rec.op) === 'neq' ? 'neq' : 'eq', value: rec.value });
  }
  return out;
}

const FORM_FORMATS: readonly FormFieldFormat[] = ['email', 'uri', 'date', 'date-time'];

export function parseFormField(value: unknown): FormField | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const key = asString(rec.key);
  if (!key) return null;
  const rawType = asString(rec.type) ?? 'unknown';
  const description = pickString(rec, ['description']);
  const base: FormFieldBase = {
    key,
    title: asString(rec.title) ?? key,
    ...(description ? { description } : {}),
    ...(rec.required === true ? { required: true } : {}),
    when: parseFormConditions(rec.when),
  };

  switch (rawType) {
    case 'string': {
      const field: Extract<FormField, { type: 'string' }> = { ...base, type: 'string' };
      const placeholder = pickString(rec, ['placeholder']);
      if (placeholder) field.placeholder = placeholder;
      const fallback = asString(rec.default);
      if (fallback !== undefined) field.default = fallback;
      const options = parseFormOptions(rec.options);
      if (options.length > 0) field.options = options;
      const format = asString(rec.format);
      if (format && (FORM_FORMATS as readonly string[]).includes(format)) {
        field.format = format as FormFieldFormat;
      }
      const minLength = asFiniteNumber(rec.min_length);
      if (minLength !== undefined) field.min_length = minLength;
      const maxLength = asFiniteNumber(rec.max_length);
      if (maxLength !== undefined) field.max_length = maxLength;
      const pattern = pickString(rec, ['pattern']);
      if (pattern) field.pattern = pattern;
      if (rec.custom === true) field.custom = true;
      return field;
    }
    case 'number': {
      const field: Extract<FormField, { type: 'number' }> = { ...base, type: 'number' };
      const min = asFiniteNumber(rec.min);
      if (min !== undefined) field.min = min;
      const max = asFiniteNumber(rec.max);
      if (max !== undefined) field.max = max;
      const fallback = asFiniteNumber(rec.default);
      if (fallback !== undefined) field.default = fallback;
      return field;
    }
    case 'boolean': {
      const field: Extract<FormField, { type: 'boolean' }> = { ...base, type: 'boolean' };
      const fallback = asBool(rec.default);
      if (fallback !== undefined) field.default = fallback;
      return field;
    }
    case 'multiselect': {
      const field: Extract<FormField, { type: 'multiselect' }> = {
        ...base,
        type: 'multiselect',
        options: parseFormOptions(rec.options),
      };
      const fallback = asStringArray(rec.default);
      if (fallback.length > 0) field.default = fallback;
      return field;
    }
    case 'external': {
      const url = asString(rec.url);
      // An external field with no link is a button that goes nowhere; it is
      // more useful as the unknown field it effectively is.
      if (url) return { ...base, type: 'external', url };
      return { ...base, type: 'unknown', raw_type: rawType };
    }
    default:
      return { ...base, type: 'unknown', raw_type: rawType };
  }
}

export function parseFormRequest(value: unknown): FormRequest | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ['id', 'form_id', 'formID']);
  if (!id) return null;
  const fields: FormField[] = [];
  if (Array.isArray(rec.fields)) {
    for (const entry of rec.fields) {
      const field = parseFormField(entry);
      if (field) fields.push(field);
    }
  }
  return {
    id,
    asid: pickString(rec, ['asid', 'session_id', 'sessionID']) ?? '',
    title: asString(rec.title) ?? '',
    ...(rec.nonblocking === true ? { nonblocking: true } : {}),
    fields,
  };
}

/** Whether every `when` condition on a field holds against the answers so far. */
export function isFormFieldVisible(
  field: FormField,
  answers: Readonly<Record<string, unknown>>
): boolean {
  for (const condition of field.when) {
    const actual = answers[condition.key];
    const matches = actual === condition.value;
    if (condition.op === 'eq' ? !matches : matches) return false;
  }
  return true;
}

/**
 * Why an answer is not acceptable, or `null`.
 *
 * Returns a machine-readable reason rather than a sentence, because the
 * sentence is the caller's to translate.
 */
export type FormFieldViolation =
  | { reason: 'required' }
  | { reason: 'min_length'; limit: number }
  | { reason: 'max_length'; limit: number }
  | { reason: 'pattern'; pattern: string }
  | { reason: 'format'; format: FormFieldFormat }
  | { reason: 'min'; limit: number }
  | { reason: 'max'; limit: number };

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_SHAPE = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}/;

function matchesFormat(format: FormFieldFormat, text: string): boolean {
  switch (format) {
    case 'email':
      return EMAIL_SHAPE.test(text);
    case 'uri':
      // `URL` is not available in every runtime this ships to, and a scheme
      // followed by something is the part a form needs to insist on.
      return (
        /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+$/.test(text) || /^[a-zA-Z][a-zA-Z0-9+.-]*:\S+$/.test(text)
      );
    case 'date':
      return DATE_SHAPE.test(text);
    case 'date-time':
      return DATE_TIME_SHAPE.test(text);
  }
}

export function validateFormField(field: FormField, value: unknown): FormFieldViolation | null {
  if (field.type === 'external' || field.type === 'unknown') return null;

  const empty =
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0);
  if (empty) return field.required ? { reason: 'required' } : null;

  if (field.type === 'string') {
    const text = typeof value === 'string' ? value : String(value);
    if (field.min_length !== undefined && text.length < field.min_length) {
      return { reason: 'min_length', limit: field.min_length };
    }
    if (field.max_length !== undefined && text.length > field.max_length) {
      return { reason: 'max_length', limit: field.max_length };
    }
    if (field.pattern) {
      // A pattern the engine sent is untrusted input; an invalid one must not
      // take the composer down with it.
      try {
        if (!new RegExp(field.pattern).test(text)) {
          return { reason: 'pattern', pattern: field.pattern };
        }
      } catch {
        // An unparseable pattern cannot reject anything.
      }
    }
    if (field.format && !matchesFormat(field.format, text)) {
      return { reason: 'format', format: field.format };
    }
    return null;
  }

  if (field.type === 'number') {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric)) return field.required ? { reason: 'required' } : null;
    if (field.min !== undefined && numeric < field.min) return { reason: 'min', limit: field.min };
    if (field.max !== undefined && numeric > field.max) return { reason: 'max', limit: field.max };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Timeline parts
// ---------------------------------------------------------------------------

export interface TodoItem {
  text: string;
  done: boolean;
}

/** OpenCode's own tool lifecycle. `status` is the previous release's name. */
export type ToolCallState = 'pending' | 'streaming' | 'running' | 'completed' | 'failed';

const TOOL_STATES: readonly ToolCallState[] = [
  'pending',
  'streaming',
  'running',
  'completed',
  'failed',
];

export function parseToolState(value: unknown): ToolCallState {
  const raw = asString(value)?.toLowerCase();
  if (raw && (TOOL_STATES as readonly string[]).includes(raw)) return raw as ToolCallState;
  if (raw === 'error') return 'failed';
  if (raw === 'success' || raw === 'done' || raw === 'ok') return 'completed';
  return 'running';
}

export interface ToolTiming {
  created?: number;
  ran?: number;
  completed?: number;
}

/** One entry of `Tool.Content[]`, forwarded verbatim by the gateway. */
export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'file'; uri: string; mime?: string; name?: string };

function parseToolContent(value: unknown): ToolContent[] {
  if (!Array.isArray(value)) return [];
  const out: ToolContent[] = [];
  for (const entry of value) {
    const rec = asRecord(entry);
    if (!rec) {
      const bare = asString(entry);
      if (bare) out.push({ type: 'text', text: bare });
      continue;
    }
    if (rec.type === 'file') {
      const uri = pickString(rec, ['uri', 'url', 'path']);
      if (!uri) continue;
      const mime = pickString(rec, ['mime', 'mimeType', 'media_type']);
      const name = pickString(rec, ['name', 'filename']);
      out.push({ type: 'file', uri, ...(mime ? { mime } : {}), ...(name ? { name } : {}) });
      continue;
    }
    const text = asString(rec.text);
    if (text !== undefined) out.push({ type: 'text', text });
  }
  return out;
}

export interface ToolPart {
  type: 'tool';
  id: string;
  name: string;
  /** Derived by the gateway; absent for a tool it does not recognise. */
  title?: string;
  input: unknown;
  /**
   * The input so far, while `state` is `streaming`.
   *
   * `session.tool.input.delta` carries the arguments in as text, and the
   * gateway concatenates them onto this field rather than dropping them: it is
   * the only thing a pending card has to say what the call will be. Not JSON
   * yet -- it is whatever prefix has arrived -- so nothing may `JSON.parse` it
   * and expect an answer.
   */
  input_partial?: string;
  output?: unknown;
  content: ToolContent[];
  /** Client carry-through of the timeline envelope's typed image metadata. */
  image_assets?: MessageImageAsset[];
  image_attachments?: string[];
  /** OpenCode's own metadata, verbatim and camelCase. */
  metadata: Record<string, unknown>;
  state: ToolCallState;
  error?: AgentErrorInfo;
  /** The subagent's session, available from its first progress event. */
  child_session_id?: string;
  /** Set when the tool was detached by `POST …/background`. */
  background?: boolean;
  /** The result the reader is seeing is clipped. */
  truncated?: boolean;
  time?: ToolTiming;
}

export type CompactionStatus = 'running' | 'completed' | 'failed';
export type CompactionReason = 'auto' | 'manual';

export function parseCompactionReason(value: unknown): CompactionReason {
  return asString(value) === 'manual' ? 'manual' : 'auto';
}

export function parseCompactionStatus(value: unknown): CompactionStatus | 'started' {
  const raw = asString(value);
  if (raw === 'started') return 'started';
  if (raw === 'completed' || raw === 'failed') return raw;
  return 'running';
}

export type ShellStatus = 'running' | 'exited' | 'timeout' | 'killed';

export function parseShellStatus(value: unknown): ShellStatus {
  const raw = asString(value);
  if (raw === 'exited' || raw === 'timeout' || raw === 'killed') return raw;
  return 'running';
}

export interface ToolGroupPart {
  type: 'tool_group';
  group_id: string;
  first_item_id: string;
  last_item_id: string;
  sort_rank?: number;
  calls: number;
  thoughts: number;
  item_count: number;
  failed: number;
  first_failed_id?: string;
  latest_failed?: boolean;
  running?: boolean;
  added?: number;
  removed?: number;
  duration_ms?: number;
  latest?: TimelineItem;
  single_item?: TimelineItem;
  surfaced?: TimelineItem[];
}

export const AGENT_TIMELINE_GROUPS_CAPABILITY = 'agent_timeline_groups_v1';

export function gatewaySupportsTimelineGroups(
  capabilities: readonly string[] | undefined | null
): boolean {
  return Array.isArray(capabilities) && capabilities.includes(AGENT_TIMELINE_GROUPS_CAPABILITY);
}

export type AgentPart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string; duration_ms?: number }
  | ToolPart
  | ToolGroupPart
  | {
      type: 'compaction';
      status: CompactionStatus;
      reason: CompactionReason;
      summary?: string;
      recent?: string;
      tokens?: TokensUsage;
      cost?: number;
      error?: AgentErrorInfo;
    }
  | { type: 'skill'; skill: string; name?: string; text?: string }
  | {
      type: 'shell';
      shell_id: string;
      command: string;
      status: ShellStatus;
      exit?: number;
      output?: string;
      truncated?: boolean;
    }
  | { type: 'model_switched'; model: ModelRef | null; previous: ModelRef | null }
  | { type: 'agent_switched'; mode: string; previous?: string }
  | { type: 'synthetic'; text?: string; description?: string }
  | { type: 'system'; text?: string; description?: string }
  | { type: 'location_switched'; directory: string; previous?: string }
  | { type: 'todo'; items: TodoItem[] }
  | { type: 'diff'; file: string; diff: string }
  | { type: 'approval'; request: PermissionRequest }
  | { type: 'form'; request: FormRequest }
  | { type: 'status'; text: string }
  /**
   * A part kind this build has never heard of.
   *
   * OpenCode grows part types, and a row whose part was dropped took the whole
   * `TimelineItem` with it -- so a newer engine's output had *holes* in it,
   * silently, with the surrounding turn reading as if nothing had happened
   * there. A named placeholder is the honest answer: the reader can see that
   * something was said and that this app cannot say what.
   */
  | { type: 'unsupported'; raw_type: string };

/** The part kinds that are one quiet line rather than a block of content. */
export type AgentNoticePartType =
  | 'model_switched'
  | 'agent_switched'
  | 'location_switched'
  | 'skill'
  | 'synthetic'
  | 'system';

const NOTICE_PART_TYPES: readonly AgentNoticePartType[] = [
  'model_switched',
  'agent_switched',
  'location_switched',
  'skill',
  'synthetic',
  'system',
];

export function isNoticePart(
  part: AgentPart
): part is Extract<AgentPart, { type: AgentNoticePartType }> {
  return (NOTICE_PART_TYPES as readonly string[]).includes(part.type);
}

function parseTodoItems(value: unknown): TodoItem[] {
  if (!Array.isArray(value)) return [];
  const out: TodoItem[] = [];
  for (const entry of value) {
    const rec = asRecord(entry);
    if (!rec) {
      const bare = asString(entry);
      if (bare) out.push({ text: bare, done: false });
      continue;
    }
    const text = pickString(rec, ['text', 'content', 'title']);
    if (!text) continue;
    out.push({
      text,
      done: rec.done === true || asString(rec.status) === 'completed',
    });
  }
  return out;
}

function parseToolTiming(value: unknown): ToolTiming | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const timing: ToolTiming = {};
  const created = asFiniteNumber(rec.created);
  if (created !== undefined) timing.created = created;
  const ran = asFiniteNumber(rec.ran);
  if (ran !== undefined) timing.ran = ran;
  const completed = asFiniteNumber(rec.completed);
  if (completed !== undefined) timing.completed = completed;
  return timing.created === undefined && timing.ran === undefined && timing.completed === undefined
    ? undefined
    : timing;
}

/** Elapsed tool time from timestamps, or the provider’s reported duration. */
export function toolDurationMs(
  time: ToolTiming | undefined,
  metadata?: Record<string, unknown>
): number | undefined {
  const reported = asFiniteNumber(metadata?.durationMs);
  if (!time || time.ran === undefined || time.completed === undefined)
    return reported !== undefined && reported >= 0 ? reported : undefined;
  const elapsed = time.completed - time.ran;
  return elapsed >= 0 ? elapsed : undefined;
}

function parseToolPart(rec: Record<string, unknown>): ToolPart | null {
  const id = pickString(rec, ['id', 'tool_call_id', 'callID', 'call_id']);
  const name = pickString(rec, ['name', 'tool']);
  if (!name) return null;
  const metadata = asRecord(rec.metadata) ?? {};
  const part: ToolPart = {
    type: 'tool',
    id: id ?? name,
    name,
    input: rec.input,
    content: parseToolContent(rec.content),
    metadata,
    // `status` carries the same value under the name the previous release
    // used, so either spelling settles it.
    state: parseToolState(rec.state ?? rec.status),
  };
  const title = pickString(rec, ['title']);
  if (title) part.title = title;
  const inputPartial = pickString(rec, ['input_partial', 'inputPartial']);
  if (inputPartial) part.input_partial = inputPartial;
  if (rec.output !== undefined) part.output = rec.output;
  const error = parseAgentError(rec.error);
  if (error) {
    part.error = error;
    part.state = 'failed';
  }
  const childSessionId =
    pickString(rec, ['child_session_id', 'childSessionID']) ??
    pickString(metadata, ['sessionID', 'session_id']);
  if (childSessionId) part.child_session_id = childSessionId;
  // A shell detached through `POST …/background` comes back with its stable
  // `shellID` in metadata. OpenCode 2.0.1 does not also emit a background flag,
  // so that explicit handle is the durable signal; ordinary foreground shell
  // calls carry only exit/status metadata and must not be labelled Background.
  const shellId = pickString(metadata, ['shellID', 'shell_id']);
  if (
    rec.background === true ||
    metadata.background === true ||
    ((name === 'shell' || name === 'bash') && shellId !== undefined)
  )
    part.background = true;
  if (rec.truncated === true || metadata.truncated === true) part.truncated = true;
  const time = parseToolTiming(rec.time);
  if (time) part.time = time;
  return part;
}

function parseToolGroupPart(rec: Record<string, unknown>, depth: number): ToolGroupPart | null {
  if (depth > 0) return null;
  const groupId = pickString(rec, ['group_id', 'id']);
  const firstItemId = pickString(rec, ['first_item_id']);
  const lastItemId = pickString(rec, ['last_item_id']) ?? firstItemId;
  const rawCalls = asFiniteNumber(rec.calls);
  const rawThoughts = asFiniteNumber(rec.thoughts);
  const rawItemCount = asFiniteNumber(rec.item_count);
  if (
    !groupId ||
    !firstItemId ||
    !lastItemId ||
    rawCalls === undefined ||
    rawThoughts === undefined ||
    rawItemCount === undefined
  )
    return null;
  const calls = Math.max(0, Math.floor(rawCalls));
  const thoughts = Math.max(0, Math.floor(rawThoughts));
  const itemCount = Math.max(calls + thoughts, Math.floor(rawItemCount));
  const failed = Math.max(0, Math.floor(asFiniteNumber(rec.failed) ?? 0));
  const part: ToolGroupPart = {
    type: 'tool_group',
    group_id: groupId,
    first_item_id: firstItemId,
    last_item_id: lastItemId,
    calls,
    thoughts,
    item_count: itemCount,
    failed,
  };
  const sortRank = asFiniteNumber(rec.sort_rank);
  if (sortRank !== undefined) part.sort_rank = sortRank;
  const firstFailedId = pickString(rec, ['first_failed_id']);
  if (firstFailedId) part.first_failed_id = firstFailedId;
  const latestFailed = asBool(rec.latest_failed);
  if (latestFailed !== undefined) part.latest_failed = latestFailed;
  const running = asBool(rec.running);
  if (running !== undefined) part.running = running;
  const added = asFiniteNumber(rec.added);
  if (added !== undefined) part.added = added;
  const removed = asFiniteNumber(rec.removed);
  if (removed !== undefined) part.removed = removed;
  const durationMs = asFiniteNumber(rec.duration_ms);
  if (durationMs !== undefined) part.duration_ms = durationMs;
  const latest =
    rec.latest !== undefined
      ? (parseTimelineItemAtDepth(rec.latest, depth + 1) ?? undefined)
      : undefined;
  if (latest) part.latest = latest;
  const singleItem =
    rec.single_item !== undefined
      ? (parseTimelineItemAtDepth(rec.single_item, depth + 1) ?? undefined)
      : undefined;
  if (singleItem) part.single_item = singleItem;
  if (Array.isArray(rec.surfaced)) {
    const surfaced: TimelineItem[] = [];
    for (const entry of rec.surfaced) {
      const item = parseTimelineItemAtDepth(entry, depth + 1);
      if (item) surfaced.push(item);
    }
    if (surfaced.length > 0) part.surfaced = surfaced;
  }
  return part;
}

function parseAgentPartAtDepth(value: unknown, depth: number): AgentPart | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const type = asString(rec.type);
  if (!type) return null;

  switch (type) {
    case 'text':
      return { type: 'text', text: asString(rec.text) ?? '' };
    case 'reasoning': {
      const durationMs = asFiniteNumber(rec.duration_ms);
      return {
        type: 'reasoning',
        text: asString(rec.text) ?? '',
        ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
      };
    }
    case 'tool':
      return parseToolPart(rec);
    case 'tool_group':
      return parseToolGroupPart(rec, depth);
    case 'compaction': {
      const status = parseCompactionStatus(rec.status);
      const summary = asString(rec.summary);
      const recent = asString(rec.recent);
      const tokens = parseTokensUsage(rec.tokens);
      const cost = asFiniteNumber(rec.cost);
      const error = parseAgentError(rec.error);
      return {
        type: 'compaction',
        // `started` is an event-only state; a timeline row for it is running.
        status: status === 'started' ? 'running' : status,
        reason: parseCompactionReason(rec.reason),
        ...(summary ? { summary } : {}),
        ...(recent ? { recent } : {}),
        ...(tokens ? { tokens } : {}),
        ...(cost !== undefined ? { cost } : {}),
        ...(error ? { error } : {}),
      };
    }
    case 'skill': {
      const skill = pickString(rec, ['skill', 'skillID', 'skill_id', 'id']);
      if (!skill) return null;
      const name = pickString(rec, ['name']);
      const text = asString(rec.text);
      return {
        type: 'skill',
        skill,
        ...(name ? { name } : {}),
        ...(text ? { text } : {}),
      };
    }
    case 'shell': {
      const shellId = pickString(rec, ['shell_id', 'shellID', 'id']);
      if (!shellId) return null;
      const exit = asFiniteNumber(rec.exit);
      const output = asString(rec.output);
      return {
        type: 'shell',
        shell_id: shellId,
        command: asString(rec.command) ?? '',
        status: parseShellStatus(rec.status),
        ...(exit !== undefined ? { exit } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(rec.truncated === true ? { truncated: true } : {}),
      };
    }
    case 'model_switched':
      return {
        type: 'model_switched',
        model: parseModelRef(rec.model),
        previous: parseModelRef(rec.previous),
      };
    case 'agent_switched': {
      const mode = pickString(rec, ['mode']);
      if (!mode) return null;
      const previous = pickString(rec, ['previous']);
      return { type: 'agent_switched', mode, ...(previous ? { previous } : {}) };
    }
    case 'synthetic':
    case 'system': {
      const text = asString(rec.text);
      const description = asString(rec.description);
      return {
        type,
        ...(text ? { text } : {}),
        ...(description ? { description } : {}),
      };
    }
    case 'location_switched': {
      const directory = pickString(rec, ['directory']);
      if (!directory) return null;
      const previous = pickString(rec, ['previous']);
      return { type: 'location_switched', directory, ...(previous ? { previous } : {}) };
    }
    case 'todo':
    case 'todos':
      return { type: 'todo', items: parseTodoItems(rec.items ?? rec.todos) };
    case 'diff':
      return {
        type: 'diff',
        file: asString(rec.file) ?? '',
        diff: asString(rec.diff) ?? '',
      };
    case 'approval': {
      const request = parsePermissionRequest(rec.request);
      return request ? { type: 'approval', request } : null;
    }
    case 'form': {
      const request = parseFormRequest(rec.request);
      return request ? { type: 'form', request } : null;
    }
    case 'status':
      return { type: 'status', text: asString(rec.text) ?? '' };
    default:
      // A kind this build does not know. Not a malformed payload -- those
      // still come back `null` above, because a `tool` with no name or an
      // `approval` with no request is broken rather than new.
      return { type: 'unsupported', raw_type: type };
  }
}

export function parseAgentPart(value: unknown): AgentPart | null {
  return parseAgentPartAtDepth(value, 0);
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

export type TimelineRole = 'user' | 'assistant' | 'system';

export function parseTimelineRole(value: unknown): TimelineRole {
  const raw = asString(value);
  return raw === 'user' || raw === 'system' ? raw : 'assistant';
}

/** Normalized upstream generation throughput for one completed assistant message. */
export interface MessageGeneration {
  scope: 'message';
  tokens_per_second: number;
}

export function parseMessageGeneration(value: unknown): MessageGeneration | undefined {
  const rec = asRecord(value);
  if (rec?.scope !== 'message') return undefined;
  const tokensPerSecond = asFiniteNumber(rec.tokens_per_second);
  if (tokensPerSecond === undefined || tokensPerSecond <= 0) return undefined;
  return { scope: 'message', tokens_per_second: tokensPerSecond };
}

export interface TimelineItem {
  id: string;
  message_id: string;
  role: TimelineRole;
  /** The part's position within its message; the second sort key. */
  ordinal: number;
  part: AgentPart;
  seq: number;
  updated_ms: number;
  /** The Gateway's normalized per-message metric, never session totals or client timing. */
  generation?: MessageGeneration;
  attachments?: string[];
  /**
   * The images a text part's markdown embeds by host path, each resolved by
   * the gateway to the asset URL that serves it. See `message-images.ts`.
   */
  image_assets?: MessageImageAsset[];
  /** Client-side only: an optimistic row that has not been acknowledged. */
  queued?: boolean;
  /** Client-side only: the inbox item a queued row stands for, and its delivery. */
  inbox?: { id: string; delivery: 'steer' | 'queue' };
  /**
   * Client-side only, beside `attachments` on a queued row: each file's name,
   * and whether it is drawn as an image. Anything else is a named file chip.
   */
  attachment_files?: { name: string; image: boolean }[];
  /**
   * Client-side only: where this row sorts, when its id cannot say.
   *
   * The engine's message ids sort by creation, so `message_id` is the order --
   * except for a row the engine has never seen. An optimistic user row carries
   * a locally made id, and `msg_1758…` sorts *after* the engine's `msg_019…`,
   * which is how the reply to a message came to render above the message. The
   * row is given a key that keeps it where it was typed instead, and keeps it
   * when the real row replaces it, so nothing re-sorts under the reader when
   * the acknowledgement lands.
   */
  order?: string;
  /**
   * Client-side only: the identity the list keys this row by.
   *
   * `id` is the engine's, and the engine's id for a row the reader has already
   * seen on screen is not the id that row was drawn under. An optimistic user
   * message is created as `temp_usr_…`, and the acknowledgement that replaces
   * it carries the real id -- so the key changed underneath a row that had not
   * visibly changed at all, and Legend List, which caches a row's measured
   * height against its key, threw that measurement away and remounted the row
   * mid-send. The docs are explicit about it: "an optimistic message must keep
   * the same key when the server id arrives, or the row loses its measured
   * height and any recycled state".
   *
   * So the optimistic row is given a key, and the acknowledged row inherits it
   * the same way it inherits `order`. Rows the reader never saw optimistically
   * -- everything the engine sends unprompted -- leave this unset and are keyed
   * by `id`.
   */
  row_key?: string;
}

function parseTimelineItemAtDepth(value: unknown, depth: number): TimelineItem | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = asString(rec.id);
  if (!id) return null;
  const part = parseAgentPartAtDepth(rec.part, depth);
  if (!part) return null;
  const role = parseTimelineRole(rec.role);
  const generation = role === 'assistant' ? parseMessageGeneration(rec.generation) : undefined;
  const suffix =
    role === 'user' && part.type === 'text' ? splitUploadedAttachmentSuffix(part.text) : null;
  const attachments = asStringArray(rec.attachments);
  for (const path of suffix?.attachments ?? []) {
    if (!attachments.some((existing) => gatewayUploadName(existing) === gatewayUploadName(path)))
      attachments.push(path);
  }
  const displayPart =
    suffix?.attachments.length && part.type === 'text' ? { ...part, text: suffix.text } : part;
  const imageAssets = parseMessageImageAssets(rec.image_assets);
  return {
    id,
    message_id: asString(rec.message_id) ?? id,
    role,
    ordinal: asFiniteNumber(rec.ordinal) ?? 0,
    part:
      part.type === 'tool' && imageAssets.length > 0
        ? {
            ...part,
            image_assets: imageAssets,
            ...(attachments.length ? { image_attachments: attachments } : {}),
          }
        : displayPart,
    seq: asFiniteNumber(rec.seq) ?? 0,
    updated_ms: asFiniteNumber(rec.updated_ms) ?? 0,
    ...(generation ? { generation } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(imageAssets.length > 0 ? { image_assets: imageAssets } : {}),
  };
}

export function parseTimelineItem(value: unknown): TimelineItem | null {
  return parseTimelineItemAtDepth(value, 0);
}

export interface AgentTimelineGroup {
  group_id: string;
  items: TimelineItem[];
}

export function parseAgentTimelineGroup(
  value: unknown,
  fallbackGroupId = ''
): AgentTimelineGroup | null {
  const rec = asRecord(value);
  if (!rec || !Array.isArray(rec.items)) return null;
  const groupId = pickString(rec, ['group_id', 'id']) ?? fallbackGroupId;
  if (!groupId) return null;
  return {
    group_id: groupId,
    items: sortTimeline(parseTimelineItems(rec.items)),
  };
}

export function parseTimelineItems(value: unknown): TimelineItem[] {
  if (!Array.isArray(value)) return [];
  const out: TimelineItem[] = [];
  for (const entry of value) {
    const item = parseTimelineItem(entry);
    if (item) out.push(item);
  }
  return out;
}

/** A filtered page may be empty without reaching the beginning of history. */
export function parseEarlierTimelinePage(value: unknown): {
  history_cursor?: string | null;
  items: TimelineItem[];
  exhausted: boolean;
} {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.items) || typeof record.exhausted !== 'boolean') {
    throw new Error('Invalid earlier history page');
  }
  return {
    items: parseTimelineItems(record.items),
    exhausted: record.exhausted,
    ...(record.history_cursor === null || typeof record.history_cursor === 'string'
      ? { history_cursor: record.history_cursor }
      : {}),
  };
}

/** Where a row sorts: its own key when it has one, its message id otherwise. */
export function timelineOrderKey(item: TimelineItem): string {
  return item.order ?? item.message_id;
}

/**
 * A key that sorts after every *message* in hand and before anything made
 * later.
 *
 * `~` is above every character the engine's ids use, and its ids are of one
 * fixed length, so no id made after this one can fall between the two: an id
 * that differs from the last one differs before the suffix is reached. An
 * empty timeline has nothing to sort after, and the empty key puts the first
 * row of a session first.
 *
 * A `shell` row is not a message and is skipped. It is keyed by the shell's
 * own id -- `sh_…`, from a different id space -- which sorts after every
 * `msg_…` there will ever be, so anchoring a new message after one would put
 * it after every reply as well, which is the bug this key exists to fix.
 */
export function orderKeyAfter(items: readonly TimelineItem[]): string {
  let max = '';
  let fallback = '';
  for (const item of items) {
    const key = timelineOrderKey(item);
    if (key > fallback) fallback = key;
    if (item.part.type === 'shell') continue;
    if (key > max) max = key;
  }
  const anchor = max || fallback;
  return anchor ? `${anchor}~` : '';
}

/**
 * Sibling rank within the same `(message_id, ordinal)`, matching Gateway's
 * `kind_rank`: reasoning (0) -> text (1) -> tool (2) -> other (3). A
 * `tool_group` inherits its first item's `sort_rank` so a group starting with
 * reasoning at `ordinal: 0` sorts strictly before assistant text at `ordinal: 0`.
 */
export function partRank(part: AgentPart): number {
  switch (part.type) {
    case 'reasoning':
      return 0;
    case 'text':
      return 1;
    case 'tool':
      return 2;
    case 'tool_group':
      return part.sort_rank ?? 2;
    default:
      return 3;
  }
}

/**
 * The timeline's own order: `(order key, ordinal, part rank)`, with message ids
 * sorting by creation.
 *
 * Stable, and applied to a copy: sorting the array a render is reading from is
 * how a list gets a row in two places at once. Keys that sort equal keep the
 * order they arrived in, which is what makes a streaming append look like an
 * append rather than a shuffle.
 */
export function sortTimeline(items: readonly TimelineItem[]): TimelineItem[] {
  return items
    .map((item, index) => ({
      item,
      index,
      key: timelineOrderKey(item),
      rank: partRank(item.part),
    }))
    .sort((a, b) => {
      if (a.key !== b.key) return a.key < b.key ? -1 : 1;
      if (a.item.ordinal !== b.item.ordinal) return a.item.ordinal - b.item.ordinal;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

export interface InboxItem {
  id: string;
  sessionID: string;
  timeCreated?: number;
  type: 'user' | 'synthetic' | 'compaction' | 'move' | 'unknown';
  payload: unknown;
  delivery: 'steer' | 'queue';
  /** The files' sources, as a transcript user row carries them (newer Gateway). */
  attachments?: string[];
  /** The images among `attachments`, resolved to Gateway assets. */
  image_assets?: MessageImageAsset[];
}

const INBOX_TYPES: readonly InboxItem['type'][] = ['user', 'synthetic', 'compaction', 'move'];

export function parseInboxItem(value: unknown): InboxItem | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ['id']);
  if (!id) return null;
  const rawType = asString(rec.type) ?? '';
  const timeCreated = asFiniteNumber(rec.timeCreated ?? rec.time_created);
  const attachments = asStringArray(rec.attachments);
  const imageAssets = parseMessageImageAssets(rec.image_assets);
  return {
    id,
    sessionID: pickString(rec, ['sessionID', 'session_id', 'asid']) ?? '',
    ...(timeCreated !== undefined ? { timeCreated } : {}),
    type: (INBOX_TYPES as readonly string[]).includes(rawType)
      ? (rawType as InboxItem['type'])
      : 'unknown',
    payload: rec.payload,
    delivery: asString(rec.delivery) === 'queue' ? 'queue' : 'steer',
    ...(attachments.length ? { attachments } : {}),
    ...(imageAssets.length ? { image_assets: imageAssets } : {}),
  };
}

export function parseInboxItems(value: unknown): InboxItem[] {
  const list = Array.isArray(value) ? value : (asRecord(value)?.items as unknown[] | undefined);
  if (!Array.isArray(list)) return [];
  const out: InboxItem[] = [];
  for (const entry of list) {
    const item = parseInboxItem(entry);
    if (item) out.push(item);
  }
  return out;
}

/** The one line an inbox item shows: the prompt text it is carrying. */
/** A queued prompt's text, without the completion request an older gateway appends. */
export function inboxItemText(item: InboxItem): string {
  return stripTaskInstruction(inboxPayloadText(item));
}

function inboxPayloadText(item: InboxItem): string {
  const payload = asRecord(item.payload);
  if (!payload) return asString(item.payload) ?? '';
  const direct = pickString(payload, ['text', 'prompt', 'message', 'content']);
  if (direct) return direct;
  if (Array.isArray(payload.parts)) {
    for (const entry of payload.parts) {
      const rec = asRecord(entry);
      const text = rec ? asString(rec.text) : undefined;
      if (text) return text;
    }
  }
  return '';
}

/** One file a queued prompt carries, in a form the transcript can draw. */
export interface InboxAttachment {
  /** The source: a Gateway path, a host path (`file://` removed) or an image `data:` URI. */
  uri: string;
  name: string;
  mime?: string;
  /** The Gateway asset that serves it, when it is an authorized image. */
  asset?: MessageImageAsset;
  /** Whether it is drawn as an image; anything else is a file chip. */
  image: boolean;
}

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|heic|heif)$/i;
const UPLOADS_SEGMENT = '/muqun-gateway/uploads/';

/**
 * The files of a queued prompt.
 *
 * A newer Gateway sends each item the two fields a transcript user row has,
 * `attachments` and `image_assets`; those are drawn exactly as a delivered
 * message's are, and an entry with no usable asset is a file chip -- never a
 * guess at a URL. `payload.files` (`{uri, name?, mime?}`, or OpenCode's stored
 * `{data, mime, source: {uri}}`) then only names the files.
 *
 * An older Gateway sends `payload.files` alone. Its fallback: an upload path
 * (`file://` removed) loads through `/api/uploads` like a sent attachment,
 * inline image bytes become a `data:` URI, and anything else is a chip.
 */
export function inboxItemAttachments(item: InboxItem): InboxAttachment[] {
  const payload = asRecord(item.payload);
  const files = (payload && Array.isArray(payload.files) ? payload.files : []).map((entry) => {
    const rec = asRecord(entry) ?? {};
    const source = asRecord(rec.source);
    const raw = pickString(rec, ['uri', 'url', 'path']) ?? (source && asString(source.uri));
    const path = raw ? hostPathFromUri(raw) : undefined;
    return {
      path,
      name: asString(rec.name) || path?.split('/').filter(Boolean).pop(),
      mime: asString(rec.mime),
      data: asString(rec.data),
    };
  });
  if (item.attachments?.length) {
    return item.attachments.map((uri, index) => {
      const file = files[index];
      const asset = messageImageForSource(item.image_assets, uri);
      return {
        uri,
        name: file?.name || uri.split('/').filter(Boolean).pop() || 'attachment',
        ...(file?.mime ? { mime: file.mime } : {}),
        ...(asset ? { asset } : {}),
        image: Boolean(asset),
      };
    });
  }
  const out: InboxAttachment[] = [];
  for (const { path, name = 'attachment', mime, data } of files) {
    const typed = mime
      ? mime.startsWith('image/')
      : IMAGE_NAME.test(name) || IMAGE_NAME.test(path ?? '');
    const uploaded = Boolean(path?.includes(UPLOADS_SEGMENT));
    const inline = typed && mime && data ? `data:${mime};base64,${data}` : undefined;
    const uri = uploaded ? path : (inline ?? path);
    if (!uri) continue;
    out.push({
      uri,
      name,
      ...(mime ? { mime } : {}),
      image: typed && (uploaded || Boolean(inline)),
    });
  }
  return out;
}

function hostPathFromUri(uri: string): string {
  if (!/^(?:file|sandbox):/i.test(uri)) return uri;
  return normalizeHostPathSource(uri) ?? uri;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
};

function imageMimeFromPath(nameOrPath: string): string | undefined {
  const match = nameOrPath.match(/\.([a-z0-9]+)$/i);
  return match ? IMAGE_MIME_BY_EXT[match[1].toLowerCase()] : undefined;
}

/**
 * Strip Codex/Cursor/ACP-style leading `[Image #N]` prefixes when a queued
 * prompt is recalled with its attachments so the composer draft stays clean.
 */
export function stripLeadingImagePlaceholders(text: string): string {
  return text
    .trimStart()
    .replace(/^(?:\[Image #\d+\]\s*)+/i, '')
    .trim();
}

/**
 * Extract already-uploaded host attachment descriptors from a queued inbox item
 * so editing recalls both text and files without re-uploading.
 *
 * Prefers host paths from `payload.files` over rewritten `/api/agent-images/...`
 * display URLs in `item.attachments`, while carrying any matching `image_assets`
 * entry so the composer strip can render its thumbnail immediately.
 */
export function inboxItemRecallAttachments(item: InboxItem): UploadedAttachment[] {
  const payload = asRecord(item.payload);
  const payloadFiles = (payload && Array.isArray(payload.files) ? payload.files : []).map(
    (entry) => {
      const rec = asRecord(entry) ?? {};
      const source = asRecord(rec.source);
      const raw = pickString(rec, ['uri', 'url', 'path']) ?? (source && asString(source.uri));
      const path = raw ? hostPathFromUri(raw) : undefined;
      return {
        raw,
        path,
        name: asString(rec.name) || path?.split('/').filter(Boolean).pop(),
        mime: asString(rec.mime),
        data: asString(rec.data),
      };
    }
  );
  const topAttachments = item.attachments ?? [];
  const count = Math.max(payloadFiles.length, topAttachments.length);
  const out: UploadedAttachment[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < count; i++) {
    const file = payloadFiles[i];
    const topUri = topAttachments[i];
    const rawPath =
      file?.path ??
      (topUri && !topUri.startsWith('/api/') && !/^data:/i.test(topUri)
        ? hostPathFromUri(topUri)
        : undefined);
    if (!rawPath || seen.has(rawPath)) continue;
    seen.add(rawPath);
    const asset =
      (topUri ? messageImageForSource(item.image_assets, topUri) : undefined) ??
      (file?.raw ? messageImageForSource(item.image_assets, file.raw) : undefined) ??
      messageImageForSource(item.image_assets, rawPath);
    const name = file?.name || rawPath.split('/').filter(Boolean).pop() || 'attachment';
    const mime =
      file?.mime ||
      asset?.mime ||
      imageMimeFromPath(name) ||
      imageMimeFromPath(rawPath) ||
      'application/octet-stream';
    const localUri =
      file?.data && mime.startsWith('image/') ? `data:${mime};base64,${file.data}` : undefined;
    out.push({
      remotePath: rawPath,
      name,
      mime,
      ...(localUri ? { localUri } : {}),
      ...(asset ? { asset } : {}),
    });
  }
  return out;
}

export interface AgentSessionSnapshot {
  /** Absent on older Gateways; null means an empty history window. */
  history_cursor?: string | null;
  history_reset?: boolean;
  /** Metadata-only reply to a read naming an exact window and sequence. */
  history_unchanged?: true;
  /** Retained first paint, awaiting native reconciliation. */
  history_retained?: true;
  info: AgentSessionInfo | null;
  timeline: TimelineItem[];
  permissions: PermissionRequest[];
  forms: FormRequest[];
  inbox: InboxItem[];
  seq: number;
}

export function parseAgentSessionSnapshot(value: unknown): AgentSessionSnapshot {
  const rec = asRecord(value) ?? {};
  const permissions: PermissionRequest[] = [];
  if (Array.isArray(rec.permissions)) {
    for (const entry of rec.permissions) {
      const request = parsePermissionRequest(entry);
      if (request) permissions.push(request);
    }
  }
  const forms: FormRequest[] = [];
  if (Array.isArray(rec.forms)) {
    for (const entry of rec.forms) {
      const request = parseFormRequest(entry);
      if (request) forms.push(request);
    }
  }
  return {
    ...(rec.history_cursor === null || typeof rec.history_cursor === 'string'
      ? { history_cursor: rec.history_cursor }
      : {}),
    info: parseAgentSessionInfo(rec.info),
    timeline: sortTimeline(parseTimelineItems(rec.timeline)),
    permissions,
    forms,
    inbox: parseInboxItems(rec.inbox),
    seq: asFiniteNumber(rec.seq) ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Context, shells, engine, diff
// ---------------------------------------------------------------------------

/** What `GET …/context` answers: everything still in the model's context. */
export interface AgentContextUsage {
  messages?: number;
  tokens: TokensUsage | null;
  total_tokens?: number;
  limit?: ContextLimit;
}

export function parseAgentContextUsage(value: unknown): AgentContextUsage {
  const rec = asRecord(value) ?? {};
  const messages = asFiniteNumber(rec.messages);
  const total = asFiniteNumber(rec.total_tokens);
  const limit = parseContextLimit(rec.limit);
  return {
    ...(messages !== undefined && messages >= 0 ? { messages } : {}),
    tokens: parseTokensUsage(rec.tokens) ?? null,
    ...(total !== undefined && total >= 0 ? { total_tokens: total } : {}),
    ...(limit ? { limit } : {}),
  };
}

/** OpenCode v2 TokenUsage.total: all five counters are disjoint, including cache writes. */
export function contextTokenTotal(tokens: TokensUsage | null | undefined): number {
  if (!tokens) return 0;
  return (
    tokens.input +
    tokens.output +
    (tokens.reasoning ?? 0) +
    (tokens.cache_read ?? 0) +
    (tokens.cache_write ?? 0)
  );
}

/** 0…1, or `null` when there is no limit to measure against. */
export function contextFillRatio(
  tokens: TokensUsage | null | undefined,
  limit: number | undefined,
  reportedTotal?: number
): number | null {
  if ((!tokens && reportedTotal === undefined) || !limit || limit <= 0) return null;
  const used = reportedTotal ?? contextTokenTotal(tokens);
  if (used <= 0) return 0;
  return Math.min(1, used / limit);
}

/** Current context and cumulative spend are distinct measurements, for every provider. */
export function agentUsageSummary(
  context: AgentContextUsage | null | undefined,
  tokens: TokensUsage | undefined,
  contextLimit?: number
): { source: 'context' | 'session'; total: number; ratio: number | null } | null {
  const validCount = (value: number) => Number.isFinite(value) && value >= 0;
  const measuredTotal = (usage: TokensUsage | null | undefined): number | null => {
    if (!usage) return null;
    const counts = [
      usage.input,
      usage.output,
      usage.reasoning ?? 0,
      usage.cache_read ?? 0,
      usage.cache_write ?? 0,
    ];
    const total = counts.reduce((sum, count) => sum + count, 0);
    return counts.every(validCount) && validCount(total) ? total : null;
  };
  const reported = context?.total_tokens;
  const current =
    reported !== undefined && validCount(reported) ? reported : measuredTotal(context?.tokens);
  if (current !== null) {
    const limit = context?.limit?.context ?? contextLimit;
    return {
      source: 'context',
      total: current,
      ratio:
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(1, current / limit)
          : null,
    };
  }
  const spent = measuredTotal(tokens);
  return spent !== null && spent > 0 ? { source: 'session', total: spent, ratio: null } : null;
}

export interface ShellInfo {
  id: string;
  status: ShellStatus;
  command: string;
  cwd?: string;
  shell?: string;
  file?: string;
  pid?: number;
  exit?: number;
  metadata: Record<string, unknown>;
  time?: Record<string, unknown>;
}

export function parseShellInfo(value: unknown): ShellInfo | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ['id']);
  if (!id) return null;
  const info: ShellInfo = {
    id,
    status: parseShellStatus(rec.status),
    command: asString(rec.command) ?? '',
    metadata: asRecord(rec.metadata) ?? {},
  };
  const cwd = pickString(rec, ['cwd']);
  if (cwd) info.cwd = cwd;
  const shell = pickString(rec, ['shell']);
  if (shell) info.shell = shell;
  const file = pickString(rec, ['file']);
  if (file) info.file = file;
  const pid = asFiniteNumber(rec.pid);
  if (pid !== undefined) info.pid = pid;
  const exit = asFiniteNumber(rec.exit);
  if (exit !== undefined) info.exit = exit;
  const time = asRecord(rec.time);
  if (time) info.time = time;
  return info;
}

export function parseShellList(value: unknown): ShellInfo[] {
  const list = Array.isArray(value) ? value : (asRecord(value)?.shells as unknown[] | undefined);
  if (!Array.isArray(list)) return [];
  const out: ShellInfo[] = [];
  for (const entry of list) {
    const info = parseShellInfo(entry);
    if (info) out.push(info);
  }
  return out;
}

/** One page of a background shell's output, addressed by an opaque cursor. */
export interface ShellOutputPage {
  output: string;
  cursor: number;
  size: number;
  truncated: boolean;
}

export function parseShellOutputPage(value: unknown): ShellOutputPage {
  const rec = asRecord(value) ?? {};
  return {
    output: asString(rec.output) ?? '',
    cursor: asFiniteNumber(rec.cursor) ?? 0,
    size: asFiniteNumber(rec.size) ?? 0,
    truncated: rec.truncated === true,
  };
}

// ---------------------------------------------------------------------------
// Worktrees
// ---------------------------------------------------------------------------

/**
 * One checkout in a project's inventory, as `GET /api/agent-worktrees` lists it.
 *
 * The project's own root is in that list too, and it is the entry **without a
 * `strategy`**: OpenCode did not create it, so it is not a worktree and the
 * remove route refuses it. Everything OpenCode manages carries one (`"git"` on
 * 2.0.1), which is the whole of the difference the sheet draws between "this
 * project" and a row it may offer to remove.
 */
export interface WorktreeDirectory {
  directory: string;
  strategy?: string;
}

export function parseWorktreeDirectory(value: unknown): WorktreeDirectory | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const directory = pickString(rec, ['directory', 'path']);
  if (!directory) return null;
  const strategy = pickString(rec, ['strategy']);
  return { directory, ...(strategy ? { strategy } : {}) };
}

export function parseWorktreeList(value: unknown): WorktreeDirectory[] {
  const rec = asRecord(value);
  const list = Array.isArray(value)
    ? value
    : Array.isArray(rec?.items)
      ? rec.items
      : Array.isArray(rec?.worktrees)
        ? rec.worktrees
        : null;
  if (!list) return [];
  const out: WorktreeDirectory[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const parsed = parseWorktreeDirectory(entry);
    // The inventory is a set of directories, and a directory listed twice is
    // one row and not two: the second would be a row the selection rule could
    // light with no way for the reader to tell which of the pair it lit.
    if (parsed && !seen.has(parsed.directory)) {
      seen.add(parsed.directory);
      out.push(parsed);
    }
  }
  return out;
}

/** Whether OpenCode manages this checkout, and therefore whether it can be removed. */
export function isManagedWorktree(entry: WorktreeDirectory | undefined | null): boolean {
  return typeof entry?.strategy === 'string' && entry.strategy.length > 0;
}

/**
 * The directory `POST /api/agent-worktrees` created.
 *
 * The reply is `Worktree.Info` under a `worktree` key; the bare object is
 * accepted too, because a parser that understands only one of the two shapes
 * turns an envelope change into a create that silently did nothing.
 */
export function parseCreatedWorktree(value: unknown): string | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  return parseWorktreeDirectory(rec.worktree)?.directory ?? parseWorktreeDirectory(rec)?.directory;
}

/** A path with no trailing separator, so `/repo/` and `/repo` are one directory. */
function normalizeDirectory(directory: string | undefined | null): string {
  const raw = (directory ?? '').trim();
  if (raw.length <= 1) return raw;
  return raw.replace(/\/+$/, '');
}

/** The last segment of a path: what a worktree is called, on a row and in the pill. */
export function worktreeDisplayName(directory: string | undefined | null): string {
  const normalized = normalizeDirectory(directory);
  if (!normalized) return '';
  const cut = normalized.lastIndexOf('/');
  return cut >= 0 ? normalized.slice(cut + 1) || normalized : normalized;
}

/** Whether two paths name the same directory, trailing separator and all. */
export function sameDirectory(a: string | undefined | null, b: string | undefined | null): boolean {
  const left = normalizeDirectory(a);
  const right = normalizeDirectory(b);
  return left.length > 0 && left === right;
}

/**
 * The worktree a session sits in, by name, or `undefined` for the project itself.
 *
 * Two answers, in this order, because the inventory is the truth and it is not
 * always loaded. An entry in `entries` decides it outright -- the project root
 * is in that list and carries no `strategy`, so a session in it is *not* in a
 * worktree however far its path is from anything else. With no list, a
 * directory that is not the project's canonical one is a worktree, which is
 * what the header pill can say before the sheet has ever been opened.
 *
 * The name rather than a boolean: every caller that wants to know whether it is
 * in one also wants to say which, and a helper answering `true` makes the
 * second question a second basename call at the call site.
 */
export function sessionWorktreeName(
  directory: string | undefined | null,
  projectDirectory: string | undefined | null,
  entries: readonly WorktreeDirectory[] = []
): string | undefined {
  const here = normalizeDirectory(directory);
  if (!here) return undefined;
  const listed = entries.find((entry) => sameDirectory(entry.directory, here));
  if (listed) return isManagedWorktree(listed) ? worktreeDisplayName(here) : undefined;
  const project = normalizeDirectory(projectDirectory);
  if (!project || project === here) return undefined;
  return worktreeDisplayName(here);
}

/**
 * Whether a refusal is the one a second attempt can get past.
 *
 * OpenCode refuses to remove a worktree with local changes in it, and says so
 * with `forceRequired: true` inside a `502 agent_engine_error` -- not with a
 * status of its own, so the status is no help. The flag arrives as text,
 * because `writeJson` throws the gateway's body as an `Error` message rather
 * than a parsed object, and it is the only thing separating "ask the reader
 * whether they meant it" from "this failed and the answer is no".
 *
 * The backslashes come off before the test, and that is the whole reason this
 * is not a one-line regex. OpenCode's refusal is a JSON document, which the
 * gateway puts inside a *message string*, which is then encoded as JSON again
 * -- so the flag reaches the device already escaped twice, as
 * `\\"forceRequired\\":true` rather than `"forceRequired":true`, and a pattern
 * written for the second one does not match the first. The device found that:
 * the sheet printed the whole 502 body on the row instead of asking "Remove
 * anyway?", on the one refusal the reader is supposed to be able to answer.
 * Stripping the escapes matches at any depth of nesting, and this is a boolean
 * probe rather than a parse -- nothing is read back out of the flattened text.
 */
export function isWorktreeForceRequired(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (value instanceof Error) return isWorktreeForceRequired(value.message);
  if (typeof value === 'string') {
    return /["']?force_?required["']?\s*[:=]\s*true/i.test(value.replace(/\\/g, ''));
  }
  const rec = asRecord(value);
  if (!rec) return false;
  if (rec.forceRequired === true || rec.force_required === true) return true;
  return (
    isWorktreeForceRequired(rec.error) ||
    isWorktreeForceRequired(rec.data) ||
    isWorktreeForceRequired(rec.message)
  );
}

// ---------------------------------------------------------------------------
// A workspace that is not there any more
// ---------------------------------------------------------------------------

/**
 * The gateway's answer when the folder a read names is gone from the host.
 *
 * A session outlives its directory: a worktree is removed, a throwaway clone
 * is deleted, and every directory-scoped read afterwards is about a path that
 * no longer exists. OpenCode answers those with a `500`, which the gateway
 * relayed as a `502` -- the same shape it uses for "the engine is offline", so
 * the app read it as a passing fault and went on asking, once per entry and
 * once per focus. The gateway now answers
 * `404 {"error":{"code":"workspace_missing","message":...,"directory":...}}`
 * for every directory-scoped read, which is a fact rather than a fault: the
 * app says it once and stops asking until the directory changes.
 */
export interface WorkspaceMissing {
  code: 'workspace_missing';
  /** The gateway's own sentence, kept for a log rather than for the screen. */
  message: string;
  /** The folder that is gone. The screen names this, not `message`. */
  directory: string;
}

/**
 * Read a `workspace_missing` refusal out of whatever the body turned out to be.
 *
 * Tolerant in the three directions the envelope varies: the refusal may be the
 * body (`{"error":{...}}`), or inside the gateway's `data`, or -- for a caller
 * that already unwrapped it -- the error object itself. Anything else is
 * `null`, which is every other refusal, and every other refusal stays quiet.
 *
 * A refusal with no `directory` is not one of these: the whole point of the
 * answer is the path it names, and a notice that cannot say which folder is
 * gone is worse than the silence it replaces.
 */
export function parseWorkspaceMissing(value: unknown): WorkspaceMissing | null {
  const rec = asRecord(value);
  if (!rec) return null;
  for (const nested of [rec.error, rec.data]) {
    const found = asRecord(nested) ? parseWorkspaceMissing(nested) : null;
    if (found) return found;
  }
  if (asString(rec.code) !== 'workspace_missing') return null;
  const directory = pickString(rec, ['directory', 'path']);
  if (!directory) return null;
  return {
    code: 'workspace_missing',
    message: pickString(rec, ['message']) ?? '',
    directory,
  };
}

/**
 * The worktree inventory, and the refusal when the folder it named is gone.
 *
 * The list alone cannot carry this: an empty array is "this project has no
 * worktrees", which is an ordinary answer with a sentence of its own.
 */
export interface AgentWorktreeListing {
  entries: WorktreeDirectory[];
  missing?: WorkspaceMissing;
}

export interface AgentStatusInfo {
  available: boolean;
  origin: 'adopted' | 'spawned' | 'none';
  installation?: 'installed' | 'not_found' | 'unknown';
  url?: string;
  version?: string;
  stream_connected: boolean;
  autostart: boolean;
  /** Which agent answered, on a gateway that drives more than one. */
  agent_id?: string;
  /** The agent's kind (`opencode`, `deepseek`); today the same as `agent_id`. */
  kind?: string;
}

export function parseAgentStatusInfo(value: unknown): AgentStatusInfo {
  const rec = asRecord(value) ?? {};
  const origin = asString(rec.origin);
  const installation = asString(rec.installation);
  const url = pickString(rec, ['url']);
  const version = pickString(rec, ['version']);
  const agentId = pickString(rec, ['agent_id']);
  const kind = pickString(rec, ['kind']);
  return {
    available: rec.available === true,
    origin: origin === 'adopted' || origin === 'spawned' ? origin : 'none',
    ...(installation === 'installed' || installation === 'not_found' || installation === 'unknown'
      ? { installation }
      : {}),
    ...(url ? { url } : {}),
    ...(version ? { version } : {}),
    stream_connected: rec.stream_connected === true,
    autostart: rec.autostart !== false,
    ...(agentId ? { agent_id: agentId } : {}),
    ...(kind ? { kind } : {}),
  };
}

// ---------------------------------------------------------------------------
// Agents discovery
// ---------------------------------------------------------------------------

/**
 * The agent every gateway had before it could name one.
 *
 * Every field, key and target that gained an agent dimension reads a missing
 * value as this, so a device upgraded under a reader keeps every cache entry,
 * remembered model and Home target it had.
 */
export const DEFAULT_AGENT_ID = 'opencode';

/** An agent id as the wire spells it, or the default for nothing at all. */
export function normalizeAgentId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : '';
  return id ? id : DEFAULT_AGENT_ID;
}

/**
 * An agent's `status` in discovery, spelled snake_case on the wire. `unknown`
 * is this app's own word for a status it has never heard of.
 */
export type AgentAvailability =
  | 'connected'
  | 'reachable'
  | 'offline'
  | 'disabled'
  | 'not_installed'
  | 'unconfigured'
  /** The gateway cannot speak to this agent's server (e.g. a protocol version mismatch); see `reason`. */
  | 'unsupported'
  | 'unknown';

const AGENT_AVAILABILITIES: readonly AgentAvailability[] = [
  'connected',
  'reachable',
  'offline',
  'disabled',
  'not_installed',
  'unconfigured',
  'unsupported',
];

export function parseAgentAvailability(value: unknown): AgentAvailability {
  const status = asString(value);
  return AGENT_AVAILABILITIES.find((known) => known === status) ?? 'unknown';
}

/**
 * What an agent can do, as the gateway's `AgentFeatures` (camelCase on the
 * wire, like the whole discovery document). Every flag is the gateway's to
 * state; legacy flags it does not send read `true` -- see `parseAgentFeatures`.
 */
export interface AgentFeatures {
  streaming: boolean;
  reasoningEffort: boolean;
  modelSelection: boolean;
  toolApprovals: boolean;
  worktrees: boolean;
  revert: boolean;
  /**
   * `POST …/revert/stage`: a rollback that can be previewed before it is
   * applied. An agent with `revert` and without this only has the one-step
   * `POST …/revert`, which the app asks the reader to confirm first.
   */
  stagedRevert: boolean;
  inbox: boolean;
  /** `POST …/compact`, and the compaction pill above the composer. */
  compaction: boolean;
  /** Background shells and the tray that lists them. */
  backgroundShells: boolean;
  /** Modes (`build`, `plan`, …): the mode sheet and `/agents`. */
  modes: boolean;
  /** Slash-invocable skills from the catalog. */
  skills: boolean;
  /** The host's own slash commands, offered for completion in the composer. */
  slashCommands: boolean;
  /** Files and images attached to a prompt. */
  attachments: boolean;
  /** Older remote timeline pages; unlike legacy controls, requires explicit opt-in. */
  timelineEarlier: boolean;
  /** Optional account quota inspection; requires explicit provider opt-in. */
  accountLimits: boolean;
  /** Concise predicted next-step user prompts (`agent_prompt_suggestions_v1`). */
  promptSuggestions: boolean;
  /** Every other key the gateway sent, untouched, for a reader that knows one. */
  extra: Record<string, unknown>;
}

/** The flags this app reads; everything else is kept as an `extra`. */
const AGENT_FEATURE_KEYS = [
  'streaming',
  'reasoningEffort',
  'modelSelection',
  'toolApprovals',
  'worktrees',
  'revert',
  'stagedRevert',
  'inbox',
  'compaction',
  'backgroundShells',
  'modes',
  'skills',
  'slashCommands',
  'attachments',
  'timelineEarlier',
  'accountLimits',
  'promptSuggestions',
] as const;

/**
 * Legacy controls on, which is what the app assumed before it could ask: a
 * gateway without discovery drives the one agent every surface here was built
 * on, and silence must not take a control away. New remote history is opt-in.
 */
export const LEGACY_AGENT_FEATURES: Readonly<AgentFeatures> = Object.freeze({
  streaming: true,
  reasoningEffort: true,
  modelSelection: true,
  toolApprovals: true,
  worktrees: true,
  revert: true,
  stagedRevert: true,
  inbox: true,
  compaction: true,
  backgroundShells: true,
  modes: true,
  skills: true,
  slashCommands: true,
  attachments: true,
  timelineEarlier: false,
  accountLimits: false,
  promptSuggestions: false,
  extra: Object.freeze({}) as Record<string, unknown>,
});

/**
 * What to assume of an agent whose features nobody has stated: legacy controls.
 *
 * No agent kind is special here. The gateway states each agent's features in
 * discovery; this is only the answer for a gateway that has no discovery at
 * all, where the one agent it drives is the one this app was built on.
 */
export function defaultAgentFeatures(): AgentFeatures {
  return { ...LEGACY_AGENT_FEATURES, extra: {} };
}

/** A flag by name, when the gateway sent one. */
function pickBool(rec: Record<string, unknown>, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === 'boolean') return value;
  }
  return undefined;
}

/**
 * `features` of one agent, as the gateway stated them.
 *
 * A legacy flag the gateway did not send reads `true`: an older gateway predates the
 * flag, and taking a control away because nobody mentioned it would break the
 * agent those gateways drive. Whatever a flag leaves open, the screen still
 * narrows by what the agent's catalog lists -- no modes, no mode button.
 * `timelineEarlier` instead defaults off until the provider explicitly opts in.
 */
export function parseAgentFeatures(value: unknown): AgentFeatures {
  const defaults = defaultAgentFeatures();
  const rec = asRecord(value);
  if (!rec) return defaults;
  // A parsed object handed back in (the mirror re-reads its own writes)
  // carries its extras under `extra` already; they are kept there, not nested.
  const extra: Record<string, unknown> = { ...asRecord(rec.extra) };
  const named = new Set<string>([...AGENT_FEATURE_KEYS, 'extra']);
  for (const [key, entry] of Object.entries(rec)) {
    if (!named.has(key)) extra[key] = entry;
  }
  const flag = (key: (typeof AGENT_FEATURE_KEYS)[number]) => pickBool(rec, [key]) ?? defaults[key];
  return {
    streaming: flag('streaming'),
    reasoningEffort: flag('reasoningEffort'),
    modelSelection: flag('modelSelection'),
    toolApprovals: flag('toolApprovals'),
    worktrees: flag('worktrees'),
    revert: flag('revert'),
    stagedRevert: flag('stagedRevert'),
    inbox: flag('inbox'),
    compaction: flag('compaction'),
    backgroundShells: flag('backgroundShells'),
    modes: flag('modes'),
    skills: flag('skills'),
    slashCommands: flag('slashCommands'),
    attachments: flag('attachments'),
    timelineEarlier: flag('timelineEarlier'),
    accountLimits: flag('accountLimits'),
    promptSuggestions: flag('promptSuggestions'),
    extra,
  };
}

/**
 * The agent's own "approve everything" control, as discovery states it in
 * `features.autoApprove`.
 *
 * `session`: switchable on a live session through the agent's own protocol
 * (`POST …/auto-approve`). `launch`: a process flag or environment of the
 * agent, so a running session cannot be switched. `none`: the agent answers
 * each request and has no such mode. `unknown`: a gateway that predates the
 * flag, which can switch nothing either.
 */
export interface NativeAutoApprove {
  scope: 'session' | 'launch' | 'none' | 'unknown';
  /** The agent's own name for the control: a mode id, flag or setting. */
  native?: string;
}

export function nativeAutoApprove(features: Pick<AgentFeatures, 'extra'>): NativeAutoApprove {
  const rec = asRecord(features.extra.autoApprove);
  const scope = asString(rec?.scope);
  if (scope !== 'session' && scope !== 'launch' && scope !== 'none') return { scope: 'unknown' };
  const found: NativeAutoApprove = { scope };
  const native = asString(rec?.native);
  if (native) found.native = native;
  return found;
}

/** `GET`/`POST …/auto-approve`: whether the session runs in the agent's own bypass mode. */
export interface AutoApproveState {
  /** `null` where the agent has no session-scoped control. */
  enabled: boolean | null;
  native: string | null;
}

export function parseAutoApproveState(value: unknown): AutoApproveState {
  const rec = asRecord(value);
  return {
    enabled: typeof rec?.enabled === 'boolean' ? rec.enabled : null,
    native: asString(rec?.native) ?? null,
  };
}

/** One model an agent lists in discovery. */
export interface AgentModelSummary {
  id: string;
  name: string;
  providerId: string;
  supportsReasoning: boolean;
  reasoningEffortTiers: string[];
}

/** One mode an agent lists in discovery. */
export interface AgentModeSummary {
  id: string;
  name: string;
  description?: string;
}

/**
 * Whether the host wants an agent's native-session form listed by default:
 * `auto` (shown when installed) or `hidden` (kept under More agents). A
 * terminal-pane form of the same agent is never affected.
 */
export type AgentVisibility = 'auto' | 'hidden';

/** Where a new-session picker lists an agent; computed by the gateway. */
export type AgentPickerPlacement = 'default' | 'more';

/** Any value other than `hidden` is `auto`; absent stays absent (an older gateway). */
export function parseAgentVisibility(value: unknown): AgentVisibility | undefined {
  if (typeof value !== 'string') return undefined;
  return value === 'hidden' ? 'hidden' : 'auto';
}

export function parseAgentPickerPlacement(value: unknown): AgentPickerPlacement | undefined {
  return value === 'default' || value === 'more' ? value : undefined;
}

/** One agent, as `AgentDiscoveryInfo` on the gateway. */
export interface AgentInfo {
  id: string;
  kind: string;
  name: string;
  status: AgentAvailability;
  enabled: boolean;
  /** Why the gateway reports this status, in its own words; sent for `unsupported`. */
  reason?: string;
  /** Only a paired device is told these; an unauthenticated read has neither. */
  endpoint?: string;
  version?: string;
  models: AgentModelSummary[];
  modes: AgentModeSummary[];
  features: AgentFeatures;
  /**
   * The ledger deliveries this agent offers: `ledgerDelivery` on a discovery
   * entry, like the rest of that document; `ledger_delivery` on a terminal
   * catalog entry. Absent on an older gateway.
   */
  ledgerDelivery?: LedgerDelivery[];
  /**
   * The host's listing choice and the picker group it implies. Absent on an
   * older gateway, where `agentPickerPlacement` derives the group locally.
   * TODO(feat/agent-visibility): reconcile names with the gateway's
   * docs/agent-api.md once that branch lands.
   */
  visibility?: AgentVisibility;
  picker?: AgentPickerPlacement;
}

/** The agents plane, as `AgentPlaneDiscovery` on the gateway. */
export interface AgentsDiscovery {
  supported: boolean;
  /** In the gateway's own order, which is its preference order. */
  agents: AgentInfo[];
  multiAgent: boolean;
  catalogAggregation: boolean;
  sessionRouting: boolean;
}

function parseAgentModelSummary(value: unknown): AgentModelSummary | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ['id']);
  if (!id) return null;
  return {
    id,
    name: pickString(rec, ['name']) ?? id,
    providerId: pickString(rec, ['providerId']) ?? '',
    supportsReasoning: pickBool(rec, ['supportsReasoning']) ?? false,
    reasoningEffortTiers: asStringArray(rec.reasoningEffortTiers),
  };
}

function parseAgentModeSummary(value: unknown): AgentModeSummary | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ['id']);
  if (!id) return null;
  const description = pickString(rec, ['description']);
  return { id, name: pickString(rec, ['name']) ?? id, ...(description ? { description } : {}) };
}

export function parseAgentInfo(value: unknown): AgentInfo | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ['id']);
  if (!id) return null;
  const reason = pickString(rec, ['reason'])?.trim();
  const kind = pickString(rec, ['kind']) ?? id;
  const endpoint = pickString(rec, ['endpoint']);
  const version = pickString(rec, ['version']);
  const models: AgentModelSummary[] = [];
  if (Array.isArray(rec.models)) {
    for (const entry of rec.models) {
      const model = parseAgentModelSummary(entry);
      if (model) models.push(model);
    }
  }
  const modes: AgentModeSummary[] = [];
  if (Array.isArray(rec.modes)) {
    for (const entry of rec.modes) {
      const mode = parseAgentModeSummary(entry);
      if (mode) modes.push(mode);
    }
  }
  const ledgerDelivery = parseLedgerDelivery(rec.ledgerDelivery ?? rec.ledger_delivery);
  const visibility = parseAgentVisibility(rec.visibility);
  const picker = parseAgentPickerPlacement(rec.picker);
  return {
    id,
    kind,
    name: pickString(rec, ['name']) ?? id,
    status: parseAgentAvailability(rec.status),
    ...(reason ? { reason } : {}),
    // A gateway that does not say is a gateway whose agent is in the list
    // because it is configured; only an explicit `false` disables it.
    enabled: rec.enabled !== false,
    ...(endpoint ? { endpoint } : {}),
    ...(version ? { version } : {}),
    models,
    modes,
    features: parseAgentFeatures(rec.features),
    ...(ledgerDelivery ? { ledgerDelivery } : {}),
    ...(visibility ? { visibility } : {}),
    ...(picker ? { picker } : {}),
  };
}

/**
 * The agents plane, from any of the shapes it is handed in.
 *
 * `GET /api/discovery` answers `{ok, planes: {terminal, agents, ssh}}` with no
 * content envelope; a caller may also hand this the whole answer wrapped in
 * one, the `planes` object, or the plane itself. `null` when nothing in the
 * value is an agents plane.
 */
export function parseAgentsDiscovery(value: unknown): AgentsDiscovery | null {
  let rec = asRecord(value);
  if (!rec) return null;
  const data = asRecord(rec.data);
  if (data && !('planes' in rec) && !Array.isArray(rec.agents)) rec = data;
  const planes = asRecord(rec.planes);
  if (planes) rec = asRecord(planes.agents) ?? {};
  else if (!Array.isArray(rec.agents)) {
    // The `planes` object itself, or the whole answer with `planes` unwrapped.
    const nested = asRecord(rec.agents);
    if (nested && Array.isArray(nested.agents)) rec = nested;
  }
  if (!Array.isArray(rec.agents)) return null;

  const agents: AgentInfo[] = [];
  const seen = new Set<string>();
  for (const entry of rec.agents) {
    const info = parseAgentInfo(entry);
    if (!info || seen.has(info.id)) continue;
    seen.add(info.id);
    agents.push(info);
  }
  const features = asRecord(rec.features) ?? {};
  return {
    supported: rec.supported === true || agents.some((agent) => agent.status === 'connected'),
    agents,
    multiAgent: pickBool(features, ['multiAgent']) ?? agents.length > 1,
    catalogAggregation: pickBool(features, ['catalogAggregation']) ?? false,
    sessionRouting: pickBool(features, ['sessionRouting']) ?? false,
  };
}

/** One terminal backend, as `TerminalBackendDiscoveryInfo`, without its version. */
export interface TerminalBackendSummary {
  sessionId: string;
  label: string;
  kind: string;
  connected: boolean;
  capabilities: string[];
  /** The keys this backend can deliver; absent from a gateway that predates it. */
  keyboard?: KeyboardVocabulary;
  /**
   * `features.pagedHistory`: whether a pull for earlier output can be served
   * for this backend. Absent means the gateway did not say -- unknown, not no.
   */
  pagedHistory?: boolean;
}

/** The terminal plane, as `TerminalPlaneDiscovery`, reduced to what Home projects. */
export interface TerminalDiscovery {
  supported: boolean;
  mode: string;
  activeBackend?: string;
  backends: TerminalBackendSummary[];
  degradedReason?: string;
}

/** The SSH plane, as `SshPlaneDiscovery`: what the phone's own transport may carry. */
export interface SshDiscovery {
  supported: boolean;
  tunnelSupported: boolean;
  pushTokenSupported: boolean;
}

/** The event WebSocket, as discovery's `transports.websocket` states it. */
export interface WebSocketTransportDiscovery {
  /** An absolute path on the gateway, `/api/ws` today. */
  path: string;
  /** The frame protocol version the gateway speaks, when it says. */
  protocol?: number;
}

/** The MCP endpoint, as discovery's `transports.mcp` states it. */
export interface McpTransportDiscovery {
  /** An absolute path on the gateway. */
  path: string;
  loopbackOnly: boolean;
  /** The helper a pane runs to obtain its token, when the gateway names one. */
  tokenHelper?: string;
}

/** The App-facing transports beyond plain HTTP, keyed by name. */
export interface TransportsDiscovery {
  websocket?: WebSocketTransportDiscovery;
  mcp?: McpTransportDiscovery;
}

/** Every plane of one `GET /api/discovery` answer this app reads. */
export interface GatewayDiscovery {
  /** The target computer's OS, reported by Gateway; never the phone's OS. */
  platform?: string;
  agents: AgentsDiscovery | null;
  terminal: TerminalDiscovery | null;
  ssh: SshDiscovery | null;
  /** Absent on a gateway that predates `transports`. */
  transports?: TransportsDiscovery;
  /** What `POST /api/uploads` takes, in bytes; absent on a gateway that does not say. */
  uploads?: UploadLimits;
}

/**
 * `uploads` from discovery: `{ maxBytes, maxVideoBytes }`, each a positive
 * whole number of bytes. A number that is not one is left out, and the
 * app's own cap stands for that type.
 */
export function parseUploadLimits(value: unknown): UploadLimits | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const bytes = (entry: unknown) =>
    typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0 ? entry : undefined;
  const maxBytes = bytes(rec.maxBytes);
  const maxVideoBytes = bytes(rec.maxVideoBytes);
  const chunkedRec = asRecord(rec.chunked);
  const chunkBytes = bytes(chunkedRec?.chunkBytes);
  const chunkedMax = bytes(chunkedRec?.maxBytes);
  const chunkedVideo = bytes(chunkedRec?.maxVideoBytes);
  const chunked =
    chunkBytes !== undefined && chunkedMax !== undefined && chunkedVideo !== undefined
      ? { chunkBytes, maxBytes: chunkedMax, maxVideoBytes: chunkedVideo }
      : undefined;
  if (maxBytes === undefined && maxVideoBytes === undefined && !chunked) return undefined;
  return {
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    ...(maxVideoBytes !== undefined ? { maxVideoBytes } : {}),
    ...(chunked ? { chunked } : {}),
  };
}

/**
 * A path the app will put after the gateway's own origin: absolute, and
 * nothing that could name another host (`//host`) or carry a scheme.
 */
function isGatewayPath(value: unknown): value is string {
  return typeof value === 'string' && /^\/(?!\/)\S*$/.test(value);
}

/**
 * `transports` from discovery. A key this build does not know, or a value it
 * cannot use, is left out, and the reader falls back to its own default.
 */
export function parseTransportsDiscovery(value: unknown): TransportsDiscovery | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const transports: TransportsDiscovery = {};
  const websocket = asRecord(rec.websocket);
  if (websocket && isGatewayPath(websocket.path)) {
    const protocol = websocket.protocol;
    transports.websocket = {
      path: websocket.path,
      ...(typeof protocol === 'number' && Number.isInteger(protocol) ? { protocol } : {}),
    };
  }
  const mcp = asRecord(rec.mcp);
  if (mcp && isGatewayPath(mcp.path)) {
    // The wire spells it snake_case; the app's own mirror stores camelCase.
    const tokenHelper = pickString(mcp, ['token_helper', 'tokenHelper']);
    transports.mcp = {
      path: mcp.path,
      loopbackOnly: pickBool(mcp, ['loopback_only', 'loopbackOnly']) ?? true,
      ...(tokenHelper ? { tokenHelper } : {}),
    };
  }
  return transports;
}

/** One terminal backend of the terminal plane or of the fleet manifest. */
export function parseTerminalBackendSummary(value: unknown): TerminalBackendSummary | null {
  const backend = asRecord(value);
  if (!backend) return null;
  const sessionId = pickString(backend, ['sessionId']);
  if (!sessionId) return null;
  const keyboard = parseKeyboardVocabulary(backend.keyboard);
  const backendFeatures = asRecord(backend.features);
  const pagedHistory = backendFeatures ? pickBool(backendFeatures, ['pagedHistory']) : undefined;
  return {
    sessionId,
    label: pickString(backend, ['label']) ?? sessionId,
    kind: pickString(backend, ['kind']) ?? '',
    connected: backend.connected === true,
    capabilities: asStringArray(backend.capabilities),
    ...(keyboard ? { keyboard } : {}),
    ...(pagedHistory !== undefined ? { pagedHistory } : {}),
  };
}

export function parseTerminalDiscovery(value: unknown): TerminalDiscovery | null {
  const rec = asRecord(value);
  if (!rec || !Array.isArray(rec.backends)) return null;
  const backends: TerminalBackendSummary[] = [];
  for (const entry of rec.backends) {
    const backend = parseTerminalBackendSummary(entry);
    if (backend) backends.push(backend);
  }
  const activeBackend = pickString(rec, ['activeBackend']);
  const degradedReason = pickString(rec, ['degradedReason']);
  return {
    supported: rec.supported === true,
    mode: pickString(rec, ['mode']) ?? '',
    ...(activeBackend ? { activeBackend } : {}),
    backends,
    ...(degradedReason ? { degradedReason } : {}),
  };
}

export function parseSshDiscovery(value: unknown): SshDiscovery | null {
  const rec = asRecord(value);
  if (!rec) return null;
  return {
    supported: rec.supported === true,
    tunnelSupported: pickBool(rec, ['tunnelSupported']) ?? false,
    pushTokenSupported: pickBool(rec, ['pushTokenSupported']) ?? false,
  };
}

/**
 * The whole discovery answer. `planes` may be at the top level (the route's
 * own shape) or under `data` (a caller that unwrapped nothing and one that
 * did both land here). A value with no `planes` at all answers `null` for
 * every plane rather than `null` outright, so a reader can still ask.
 */
export function parseGatewayDiscovery(value: unknown): GatewayDiscovery {
  let rec = asRecord(value) ?? {};
  if (!('planes' in rec)) {
    const data = asRecord(rec.data);
    if (data && 'planes' in data) rec = data;
  }
  const planes = asRecord(rec.planes) ?? {};
  const transports = parseTransportsDiscovery(rec.transports);
  const uploads = parseUploadLimits(rec.uploads);
  const platform = asString(rec.platform);
  return {
    ...(platform ? { platform } : {}),
    agents: parseAgentsDiscovery(rec),
    terminal: parseTerminalDiscovery(planes.terminal),
    ssh: parseSshDiscovery(planes.ssh),
    ...(transports ? { transports } : {}),
    ...(uploads ? { uploads } : {}),
  };
}

/** One file's unified patch, as `…/vcs/diff` and `edit`'s metadata both give it. */
export interface FileDiffItem {
  path: string;
  patch: string;
  additions: number;
  deletions: number;
  /**
   * What OpenCode says happened to the file, when it says anything.
   *
   * `FileDiff.Info` carries a `status` -- added, modified, deleted -- and it was
   * parsed away, so every row was classified by reading the patch header
   * instead and a modified file with a full-file patch read as "Added". Kept as
   * the wire string; `agent-diff-rows.ts` is where it becomes a status.
   */
  status?: string;
}

export function parseFileDiffItem(value: unknown): FileDiffItem | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const path = pickString(rec, ['path', 'file', 'filename', 'filePath', 'file_path']);
  if (!path) return null;
  const status = pickString(rec, ['status', 'change', 'change_type', 'changeType']);
  return {
    path,
    patch: asString(rec.patch) ?? asString(rec.diff) ?? '',
    additions: asFiniteNumber(rec.additions) ?? asFiniteNumber(rec.added) ?? 0,
    deletions: asFiniteNumber(rec.deletions) ?? asFiniteNumber(rec.removed) ?? 0,
    ...(status ? { status } : {}),
  };
}

export function parseFileDiffItems(value: unknown): FileDiffItem[] {
  const list = Array.isArray(value)
    ? value
    : ((asRecord(value)?.diff ?? asRecord(value)?.files) as unknown[] | undefined);
  if (!Array.isArray(list)) return [];
  const out: FileDiffItem[] = [];
  for (const entry of list) {
    const item = parseFileDiffItem(entry);
    if (item) out.push(item);
  }
  return out;
}

/**
 * What `…/vcs/diff` answered: the files, and why there were none.
 *
 * A bare list cannot tell "nothing has changed" from "this folder is not a
 * repository" from "this folder is gone", and the three want three different
 * sentences on the screen -- the last of them wants the badge loads stopped as
 * well. The gateway says which: a non-git folder is
 * `200 {"files":[],"vcs":null,"reason":"not_a_repository"}` and a missing one
 * is the `404` above. So `reason` is carried, never inferred from emptiness.
 */
/**
 * Where the repository stands: its branch, the commit it is on, and how far it
 * is from its upstream. Carried by `…/vcs/files` (agent and pane routes alike)
 * on a gateway that has it, and absent outside a repository.
 *
 * `head` is `null` on an unborn branch -- a repository with no commits yet,
 * where the gateway also answers `branch: null` -- and `branch` is `null` when
 * `HEAD` is detached. With no upstream, `ahead` and `behind` are `0` here and
 * `null` from `…/git/status`; the line treats both as nothing to say.
 */
export interface VcsRepoState {
  branch: string | null;
  head: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
}

/** A count, or `null` when the gateway gave none. */
function repoCountOf(value: unknown): number | null {
  const count = asFiniteNumber(value);
  return count === undefined ? null : Math.max(0, Math.round(count));
}

/** The optional `repo` object of a `…/vcs/files` (or `…/vcs/diff`) answer. */
export function parseVcsRepoState(value: unknown): VcsRepoState | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const branch = asString(rec.branch) || null;
  const head = asString(rec.head) || null;
  const detached = asBool(rec.detached) ?? false;
  return {
    branch,
    head,
    detached,
    upstream: asString(rec.upstream) || null,
    ahead: repoCountOf(rec.ahead),
    behind: repoCountOf(rec.behind),
  };
}

export interface AgentVcsDiff {
  files: FileDiffItem[];
  /** Where the repository stands, when the gateway says. */
  repo?: VcsRepoState;
  /**
   * `'git'` when the directory is inside a working tree, `null` when it is not.
   *
   * Absent from an older gateway's answer, and absent from a read that never
   * got one; both are `undefined` rather than `null`, because "not a
   * repository" is a claim about the host and neither of those is evidence
   * for it.
   */
  vcs?: 'git' | null;
  reason?: 'not_a_repository' | 'workspace_missing';
  /** The refusal itself, when `reason` is `workspace_missing`. */
  missing?: WorkspaceMissing;
}

/**
 * The `200` shape, old and new.
 *
 * The route answered a bare array until gateway `d53e8d0` and answers
 * `{files, vcs, reason}` after it, and a phone talks to whichever gateway the
 * host is running -- so both are read, and the old one is taken at its word:
 * an array is a repository's answer, which is what the app assumed for as long
 * as that was the only shape.
 *
 * `reason` is only believed about an answer that is actually empty: a body
 * carrying both files and a reason not to have any is a contradiction, and the
 * files are the half of it that can be shown.
 */
export function parseAgentVcsDiff(value: unknown): AgentVcsDiff {
  // Some OpenCode versions include a file entry whose status changed but whose
  // returned patch is empty. It cannot produce a file row with anything to
  // inspect, so the Changes sheet should match a patch result and omit it.
  // Keep entries with stats or a binary patch: those are real changes even
  // when there are no textual hunks.
  const files = parseFileDiffItems(value).filter(
    (file) => file.patch.trim().length > 0 || file.additions > 0 || file.deletions > 0
  );
  const rec = Array.isArray(value) ? null : asRecord(value);
  const vcs: 'git' | null = !rec || !('vcs' in rec) || asString(rec.vcs) === 'git' ? 'git' : null;
  const repo = rec ? parseVcsRepoState(rec.repo) : undefined;
  if (files.length > 0) return { files, vcs, ...(repo ? { repo } : {}) };
  return rec && asString(rec.reason) === 'not_a_repository'
    ? { files, vcs, reason: 'not_a_repository' }
    : { files, vcs, ...(repo ? { repo } : {}) };
}

/** Which comparison `…/vcs/diff` is asked for; OpenCode requires one. */
export type VcsDiffMode = 'working' | 'branch' | 'committed';

export const VCS_DIFF_MODES: readonly VcsDiffMode[] = ['working', 'branch', 'committed'];

export function parseVcsDiffMode(value: unknown): VcsDiffMode {
  const raw = asString(value);
  return raw === 'branch' || raw === 'committed' ? raw : 'working';
}

/**
 * The gateway can list changed files without their patches, read one file's
 * patch at a chosen context, and discard one file's changes:
 * `…/vcs/files`, `…/vcs/file` and `POST …/vcs/discard`. A gateway without it
 * has only `…/vcs/diff`, which answers every patch at once.
 */
export const AGENT_VCS_FILES_CAPABILITY = 'agent_vcs_files';

export function gatewaySupportsVcsFiles(
  capabilities: readonly string[] | undefined | null
): boolean {
  return Array.isArray(capabilities) && capabilities.includes(AGENT_VCS_FILES_CAPABILITY);
}

/**
 * The same three routes for a terminal pane's directory:
 * `…/panes/{pid}/vcs/files`, `…/vcs/file` and `POST …/vcs/discard`, with the
 * agent routes' bodies and refusals (`404 unknown_pane` where those say
 * `workspace_missing`). Without it, the pane has `…/git/status` and
 * `…/git/diff`.
 */
export const PANE_VCS_FILES_CAPABILITY = 'pane_vcs_files';

export function gatewaySupportsPaneVcsFiles(
  capabilities: readonly string[] | undefined | null
): boolean {
  return Array.isArray(capabilities) && capabilities.includes(PANE_VCS_FILES_CAPABILITY);
}

/** The two comparisons `…/vcs/files` answers: uncommitted, or against the branch's base. */
export type VcsFilesMode = 'working' | 'branch';

/** One changed file from `…/vcs/files`: a summary, never a patch. */
export interface AgentVcsFileSummary {
  path: string;
  /** Where a rename or copy came from. */
  oldPath?: string;
  /**
   * The wire word (`added`, `typechange`, `conflicted`, and `unchanged` from
   * `…/vcs/file`); `agent-diff-rows.ts` maps it, and an unknown one is
   * `modified`.
   */
  status?: string;
  /** Whether the file has staged changes in the index (when reported by `vcs/files`). */
  staged?: boolean;
  /** Whether the file has unstaged changes in the working tree (when reported by `vcs/files`). */
  unstaged?: boolean;
  /** `null` when the gateway would not count, e.g. an untracked file too large to read. */
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

/** What `GET …/vcs/files` answered. */
export interface AgentVcsFiles {
  files: AgentVcsFileSummary[];
  mode: VcsFilesMode;
  /** The ref `branch` compares against; absent when there is none to offer. */
  base?: string;
  /** The gateway cut the list at its cap. */
  truncated: boolean;
  vcs?: 'git' | null;
  /**
   * `no_default_branch`: `mode=branch` was asked of a repository with nothing
   * to compare against. `unknown_pane`: the pane route's `404` -- the
   * terminal pane is gone.
   */
  reason?: 'not_a_repository' | 'no_default_branch' | 'workspace_missing' | 'unknown_pane';
  missing?: WorkspaceMissing;
  /** Where the repository stands; absent outside one, and from an older gateway. */
  repo?: VcsRepoState;
}

/** A count, `null` when the gateway said `null`, and zero when it said nothing. */
function countOf(value: unknown): number | null {
  return value === null ? null : (asFiniteNumber(value) ?? 0);
}

function parseVcsFileSummary(value: unknown): AgentVcsFileSummary | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const path = asString(rec.path);
  if (!path) return null;
  const oldPath = asString(rec.old_path) ?? asString(rec.oldPath);
  const status = asString(rec.status);
  const staged = asBool(rec.staged);
  const unstaged = asBool(rec.unstaged);
  return {
    path,
    ...(oldPath ? { oldPath } : {}),
    ...(status ? { status } : {}),
    ...(staged !== undefined ? { staged } : {}),
    ...(unstaged !== undefined ? { unstaged } : {}),
    additions: countOf(rec.additions),
    deletions: countOf(rec.deletions),
    binary: asBool(rec.binary) ?? false,
  };
}

/**
 * The `200` body of `…/vcs/files`, or `null` for anything that is not one.
 *
 * `null` is what sends the sheet back to `…/vcs/diff`: a gateway that
 * advertised the capability and then answered something else is better read
 * through the route every gateway has than shown as an empty list.
 */
export function parseAgentVcsFiles(value: unknown): AgentVcsFiles | null {
  const rec = asRecord(value);
  if (!rec || !Array.isArray(rec.files)) return null;
  const files: AgentVcsFileSummary[] = [];
  for (const entry of rec.files) {
    const file = parseVcsFileSummary(entry);
    if (file) files.push(file);
  }
  const base = asString(rec.base);
  const vcs: 'git' | null = !('vcs' in rec) || asString(rec.vcs) === 'git' ? 'git' : null;
  const reason = asString(rec.reason);
  const repo = parseVcsRepoState(rec.repo);
  return {
    files,
    mode: asString(rec.mode) === 'branch' ? 'branch' : 'working',
    ...(base ? { base } : {}),
    ...(repo ? { repo } : {}),
    truncated: asBool(rec.truncated) ?? false,
    vcs,
    ...(files.length === 0 && (reason === 'not_a_repository' || reason === 'no_default_branch')
      ? { reason }
      : {}),
  };
}

/** What `GET …/vcs/file` answered: one file's patch at the context asked for. */
export interface AgentVcsFilePatch extends AgentVcsFileSummary {
  patch: string;
  /** The gateway cut the patch at its cap. */
  truncated: boolean;
}

export function parseAgentVcsFilePatch(value: unknown): AgentVcsFilePatch | null {
  const summary = parseVcsFileSummary(value);
  const rec = asRecord(value);
  if (!summary || !rec) return null;
  return {
    ...summary,
    patch: asString(rec.patch) ?? '',
    truncated: asBool(rec.truncated) ?? false,
  };
}

/** What `POST …/vcs/discard` did: put a tracked file back, or delete an untracked one. */
export interface AgentVcsDiscard {
  path: string;
  action: 'restored' | 'deleted';
}

export function parseAgentVcsDiscard(value: unknown): AgentVcsDiscard | null {
  const rec = asRecord(value);
  const path = rec ? asString(rec.path) : undefined;
  const action = rec ? asString(rec.action) : undefined;
  if (!path || (action !== 'restored' && action !== 'deleted')) return null;
  return { path, action };
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export interface ModelVariantInfo {
  id: string;
  reasoning_effort?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider_id: string;
  family?: string;
  limit?: ContextLimit;
  variants?: ModelVariantInfo[];
  cost?: unknown;
  /** Carried through rather than filtered: grey it out and say why. */
  enabled: boolean;
  status?: string;
}

export interface ProviderInfo {
  id: string;
  /** The display name the gateway gave it; the id when it gave none. */
  name: string;
  activation?: 'auto' | 'enabled' | 'disabled';
  /**
   * Whether a session can start on it now. `false` is listed so the sheet can
   * say what the host needs; absent (an older gateway) means available.
   */
  available?: boolean;
  models: ModelInfo[];
}

export interface ModeInfo {
  id: string;
  name: string;
  model?: ModelRef;
  description?: string;
  mode?: string;
  color?: string;
  /**
   * A picker hides these. Optional because the app ships a hard-coded
   * fallback list for a gateway that answered with no catalog at all, and
   * "absent" and "false" mean the same thing here.
   */
  hidden?: boolean;
}

export interface McpServerInfo {
  name: string;
  status: string;
  error?: string;
}

export interface SkillInfo {
  id: string;
  name: string;
  description: string;
  /**
   * Whether the host offers this skill as `/<id>` in a composer.
   *
   * A skill is not a command: most of them are things the agent reaches for on
   * its own, and listing every one of them under a typed slash would bury the
   * handful that are meant to be asked for. Only the ones the catalog marks
   * appear in the menu, and only those are a `/`-line the app will run.
   */
  slash?: boolean;
  /** Whether the agent may invoke it without being asked. */
  autoinvoke?: boolean;
}

/** Whether a skill is one the reader can type as `/<id>`. */
export function isSlashSkill(skill: SkillInfo): boolean {
  return skill.slash === true;
}

export interface CommandInfo {
  name: string;
  description?: string;
  /** The mode (persona) the command runs under, when it names one. */
  mode?: string;
  template?: string;
}

export interface CatalogDefaults {
  model?: ModelRef;
  mode?: string;
}

export interface AgentCatalog {
  models: ModelInfo[];
  modes: ModeInfo[];
  mcp: McpServerInfo[];
  skills: SkillInfo[];
  providers: ProviderInfo[];
  commands: CommandInfo[];
  defaults: CatalogDefaults;
}

export const EMPTY_CATALOG: AgentCatalog = Object.freeze({
  models: Object.freeze([]) as unknown as ModelInfo[],
  modes: Object.freeze([]) as unknown as ModeInfo[],
  mcp: Object.freeze([]) as unknown as McpServerInfo[],
  skills: Object.freeze([]) as unknown as SkillInfo[],
  providers: Object.freeze([]) as unknown as ProviderInfo[],
  commands: Object.freeze([]) as unknown as CommandInfo[],
  defaults: Object.freeze({}) as CatalogDefaults,
});

function parseModelVariants(value: unknown): ModelVariantInfo[] {
  if (!Array.isArray(value)) return [];
  const out: ModelVariantInfo[] = [];
  for (const entry of value) {
    const rec = asRecord(entry);
    if (!rec) {
      const bare = asString(entry);
      if (bare) out.push({ id: bare });
      continue;
    }
    const id = pickString(rec, ['id']);
    if (!id) continue;
    const effort = pickString(rec, ['reasoning_effort', 'reasoningEffort']);
    out.push({ id, ...(effort ? { reasoning_effort: effort } : {}) });
  }
  return out;
}

export function parseModelInfo(value: unknown, providerId?: string): ModelInfo | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ['id']);
  if (!id) return null;
  const provider = pickString(rec, ['provider_id', 'providerID']) ?? providerId;
  if (!provider) return null;
  const model: ModelInfo = {
    id,
    name: pickString(rec, ['name']) ?? id,
    provider_id: provider,
    enabled: rec.enabled !== false,
  };
  const family = pickString(rec, ['family']);
  if (family) model.family = family;
  const limit = parseContextLimit(rec.limit);
  if (limit) model.limit = limit;
  const variants = parseModelVariants(rec.variants);
  if (variants.length > 0) model.variants = variants;
  if (rec.cost !== undefined) model.cost = rec.cost;
  const status = pickString(rec, ['status']);
  if (status) model.status = status;
  return model;
}

/**
 * A workspace the engine knows about.
 *
 * `missing` is the gateway saying the directory is no longer on disk. It is
 * optional and a gateway that has never sent it is the ordinary case, so
 * absent means present -- see `listableWorkspaces`.
 */
export interface AgentProject {
  id: string;
  canonical: string;
  name: string;
  vcs?: string;
  sandboxes?: string[];
  missing?: boolean;
}

export function parseAgentCatalog(value: unknown): AgentCatalog {
  const rec = asRecord(value) ?? {};

  const models: ModelInfo[] = [];
  if (Array.isArray(rec.models)) {
    for (const entry of rec.models) {
      const model = parseModelInfo(entry);
      if (model) models.push(model);
    }
  }

  const providers: ProviderInfo[] = [];
  if (Array.isArray(rec.providers)) {
    for (const entry of rec.providers) {
      const providerRec = asRecord(entry);
      if (!providerRec) continue;
      const id = pickString(providerRec, ['id']);
      if (!id) continue;
      const activation = asString(providerRec.activation);
      const providerModels: ModelInfo[] = [];
      if (Array.isArray(providerRec.models)) {
        for (const modelEntry of providerRec.models) {
          const model = parseModelInfo(modelEntry, id);
          if (model) providerModels.push(model);
        }
      }
      providers.push({
        id,
        name: pickString(providerRec, ['name']) ?? id,
        ...(activation === 'auto' || activation === 'enabled' || activation === 'disabled'
          ? { activation }
          : {}),
        ...(typeof providerRec.available === 'boolean' ? { available: providerRec.available } : {}),
        models: providerModels,
      });
      // The flat list is what every picker in the app reads; a provider-only
      // catalog must not come back with no models at all.
      //
      // A model listed in both places is one model described twice, and the
      // two descriptions are not always equally complete: OpenCode's flat
      // `models[]` is a summary and the provider's own entry is where the
      // price list, the context window and the variants live. Taking the first
      // one seen and discarding the other is what put a paid model under
      // "Free only" -- the summary had no `cost`, so `isFreeModel` fell back to
      // reading the name. So the flat entry is filled in from the provider's
      // rather than replaced by it: what the summary states wins, what it
      // leaves out is answered here.
      for (const model of providerModels) {
        const known = models.find(
          (entry) => entry.id === model.id && entry.provider_id === model.provider_id
        );
        if (!known) {
          models.push(model);
          continue;
        }
        if (known.cost === undefined && model.cost !== undefined) known.cost = model.cost;
        if (!known.limit && model.limit) known.limit = model.limit;
        if (!known.variants && model.variants) known.variants = model.variants;
        if (!known.family && model.family) known.family = model.family;
        if (!known.status && model.status) known.status = model.status;
      }
    }
  }

  const modes: ModeInfo[] = [];
  if (Array.isArray(rec.modes)) {
    for (const entry of rec.modes) {
      const modeRec = asRecord(entry);
      if (!modeRec) continue;
      const id = pickString(modeRec, ['id']);
      if (!id) continue;
      const description = pickString(modeRec, ['description']);
      const mode = pickString(modeRec, ['mode']);
      const color = pickString(modeRec, ['color']);
      const model = parseModelRef(modeRec.model);
      modes.push({
        id,
        name: pickString(modeRec, ['name']) ?? id,
        ...(model ? { model } : {}),
        ...(description ? { description } : {}),
        ...(mode ? { mode } : {}),
        ...(color ? { color } : {}),
        hidden: modeRec.hidden === true,
      });
    }
  }

  const mcp: McpServerInfo[] = [];
  if (Array.isArray(rec.mcp)) {
    for (const entry of rec.mcp) {
      const mcpRec = asRecord(entry);
      if (!mcpRec) continue;
      const name = pickString(mcpRec, ['name']);
      if (!name) continue;
      const error = pickString(mcpRec, ['error']);
      mcp.push({
        name,
        status: asString(mcpRec.status) ?? 'unknown',
        ...(error ? { error } : {}),
      });
    }
  }

  const skills: SkillInfo[] = [];
  if (Array.isArray(rec.skills)) {
    for (const entry of rec.skills) {
      const skillRec = asRecord(entry);
      if (!skillRec) continue;
      const id = pickString(skillRec, ['id']);
      if (!id) continue;
      const slash = asBool(skillRec.slash);
      const autoinvoke = asBool(skillRec.autoinvoke);
      skills.push({
        id,
        name: pickString(skillRec, ['name']) ?? id,
        description: asString(skillRec.description) ?? '',
        ...(slash === undefined ? {} : { slash }),
        ...(autoinvoke === undefined ? {} : { autoinvoke }),
      });
    }
  }

  const commands: CommandInfo[] = [];
  if (Array.isArray(rec.commands)) {
    for (const entry of rec.commands) {
      const commandRec = asRecord(entry);
      if (!commandRec) continue;
      const name = pickString(commandRec, ['name']);
      if (!name) continue;
      const description = pickString(commandRec, ['description']);
      const mode = pickString(commandRec, ['mode']);
      const template = pickString(commandRec, ['template']);
      commands.push({
        name,
        ...(description ? { description } : {}),
        ...(mode ? { mode } : {}),
        ...(template ? { template } : {}),
      });
    }
  }

  const defaultsRec = asRecord(rec.defaults) ?? {};
  const defaultModel = parseModelRef(defaultsRec.model);
  const defaultMode = pickString(defaultsRec, ['mode']);

  return {
    models,
    modes,
    mcp,
    skills,
    providers,
    commands,
    defaults: {
      ...(defaultModel ? { model: defaultModel } : {}),
      ...(defaultMode ? { mode: defaultMode } : {}),
    },
  };
}

/** A picker hides hidden modes and subagent entries. */
export function selectableModes(modes: readonly ModeInfo[]): ModeInfo[] {
  return modes.filter((mode) => !mode.hidden && mode.mode !== 'subagent');
}

// ---------------------------------------------------------------------------
// Domain events
// ---------------------------------------------------------------------------

export type AgentDomainEvent =
  | { type: 'agent.session.updated'; asid: string; seq: number; info: AgentSessionInfo }
  | {
      type: 'agent.status.changed';
      asid: string;
      seq: number;
      status: AgentRunStatus;
      error?: AgentErrorInfo;
    }
  | {
      type: 'agent.timeline.upsert';
      asid: string;
      seq: number;
      items: TimelineItem[];
      groups?: TimelineItem[];
    }
  | { type: 'agent.timeline.removed'; asid: string; seq: number; ids: string[] }
  | { type: 'agent.permission.pending'; asid: string; seq: number; request: PermissionRequest }
  | { type: 'agent.permission.resolved'; asid: string; seq: number; request_id: string }
  | { type: 'agent.form.pending'; asid: string; seq: number; request: FormRequest }
  | {
      type: 'agent.form.resolved';
      asid: string;
      seq: number;
      form_id: string;
      reason?: 'answered' | 'expired';
    }
  | {
      type: 'agent.compaction.changed';
      asid: string;
      seq: number;
      status: CompactionStatus | 'started';
      reason: CompactionReason;
      delta?: string;
      error?: AgentErrorInfo;
    }
  | { type: 'agent.inbox.changed'; asid: string; seq: number; items: InboxItem[] }
  | {
      type: 'agent.revert.changed';
      asid: string;
      seq: number;
      /** `staged` carries the boundary; the other two carry `null`. */
      state: RevertState;
      revert: AgentSessionRevert | null;
    }
  | { type: 'agent.resync'; asid: string; seq: number; reason?: string }
  | {
      type: 'agent.worktree.changed';
      /**
       * Always empty, and kept only so the union has one shape.
       *
       * A worktree belongs to a project rather than to a session, so this is
       * the one event on the stream that carries no `asid` -- which is how it
       * reaches every reader at once. `seq` is `0` for the same reason: it is
       * not in any session's ring buffer and `…/events?after=` will not replay
       * it. A handler that filters by `asid` must let this one through.
       */
      asid: string;
      seq: number;
      state: WorktreeState;
      /** The project's directory, or the worktree's own where the event names it. */
      directory?: string;
      project_id?: string;
      /** `ready` alone describes what was prepared. */
      name?: string;
      branch?: string;
      /** `failed` alone: OpenCode's own message, already a sentence. */
      error?: string;
    };

/**
 * What happened to a project's worktree inventory.
 *
 * No `creating`: nothing in 2.0.1 announces a creation starting, because the
 * create route blocks until the worktree exists and the inventory change
 * follows it. The spinner on the row is therefore the app's own request, not
 * a state that ever arrives here.
 */
export type WorktreeState = 'updated' | 'resolved' | 'ready' | 'failed';

export function parseWorktreeState(value: unknown): WorktreeState | null {
  const raw = asString(value);
  return raw === 'updated' || raw === 'resolved' || raw === 'ready' || raw === 'failed'
    ? raw
    : null;
}

/** Where a rollback is: staged and previewable, applied, or withdrawn. */
export type RevertState = 'staged' | 'committed' | 'cleared';

export function parseRevertState(value: unknown): RevertState | null {
  const raw = asString(value);
  return raw === 'staged' || raw === 'committed' || raw === 'cleared' ? raw : null;
}

/**
 * One SSE frame, as an event this app understands, or `null`.
 *
 * The SSE `event:` name and the payload's own `type` are the same string, and
 * either may be the one that arrived: a frame with no `event:` name still
 * carries its type inside. `asid` and `session_id` are both accepted for the
 * same field, which is what the contract says about the two newer events.
 */
export function parseAgentDomainEvent(eventName: string, data: unknown): AgentDomainEvent | null {
  // Every documented event carries an object. A frame whose payload is not one
  // -- a body that did not parse as JSON, a keep-alive that grew a comment --
  // is not a domain event, and treating it as one used to synthesise an
  // `agent.status.changed` with an empty `asid` and a status of `unknown`:
  // a malformed frame flipping the open session's state.
  const rec = asRecord(data);
  if (!rec) return null;
  const type = asString(rec.type) ?? eventName;
  const asid = pickString(rec, ['asid', 'session_id', 'sessionID']) ?? '';
  const seq = asFiniteNumber(rec.seq) ?? 0;

  switch (type) {
    case 'agent.session.updated': {
      const info = parseAgentSessionInfo(rec.info ?? rec.update ?? rec.session);
      return info ? { type, asid: asid || info.asid, seq, info } : null;
    }
    case 'agent.status.changed': {
      const error = parseAgentError(rec.error);
      return {
        type,
        asid,
        seq,
        status: parseRunStatus(rec.status),
        ...(error ? { error } : {}),
      };
    }
    case 'agent.timeline.upsert': {
      const items = parseTimelineItems(
        Array.isArray(rec.items) ? rec.items : rec.item !== undefined ? [rec.item] : []
      );
      const groups = Array.isArray(rec.groups) ? parseTimelineItems(rec.groups) : [];
      return items.length > 0 || groups.length > 0
        ? {
            type,
            asid,
            seq,
            items,
            ...(groups.length > 0 ? { groups } : {}),
          }
        : null;
    }
    case 'agent.timeline.removed': {
      const ids = asStringArray(rec.ids);
      return ids.length > 0 ? { type, asid, seq, ids } : null;
    }
    case 'agent.permission.pending': {
      const request = parsePermissionRequest(rec.request);
      return request ? { type, asid, seq, request } : null;
    }
    case 'agent.permission.resolved': {
      const requestId = pickString(rec, ['request_id', 'requestID', 'id']);
      return requestId ? { type, asid, seq, request_id: requestId } : null;
    }
    case 'agent.form.pending': {
      const request = parseFormRequest(rec.request);
      return request ? { type, asid, seq, request } : null;
    }
    case 'agent.form.resolved': {
      const formId = pickString(rec, ['form_id', 'formID', 'id']);
      const reason = rec.reason === 'answered' || rec.reason === 'expired' ? rec.reason : undefined;
      return formId ? { type, asid, seq, form_id: formId, ...(reason ? { reason } : {}) } : null;
    }
    case 'agent.compaction.changed': {
      const delta = asString(rec.delta);
      const error = parseAgentError(rec.error);
      return {
        type,
        asid,
        seq,
        status: parseCompactionStatus(rec.status),
        reason: parseCompactionReason(rec.reason),
        ...(delta ? { delta } : {}),
        ...(error ? { error } : {}),
      };
    }
    case 'agent.inbox.changed':
      return { type, asid, seq, items: parseInboxItems(rec.items) };
    case 'agent.revert.changed': {
      const state = parseRevertState(rec.state);
      if (!state) return null;
      // Only a staged rollback has a boundary; the other two say so by sending
      // `null`, and a `revert` that arrived with them anyway is not a staging.
      return {
        type,
        asid,
        seq,
        state,
        revert: state === 'staged' ? parseAgentSessionRevert(rec.revert) : null,
      };
    }
    case 'agent.resync': {
      const reason = pickString(rec, ['reason']);
      return { type, asid, seq, ...(reason ? { reason } : {}) };
    }
    case 'agent.worktree.changed': {
      const state = parseWorktreeState(rec.state);
      if (!state) return null;
      const directory = pickString(rec, ['directory']);
      const projectId = pickString(rec, ['project_id', 'projectID', 'projectId']);
      const name = pickString(rec, ['name']);
      const wtBranch = pickString(rec, ['branch']);
      // `error` only where the state is one, so a stale string on a `ready`
      // frame cannot put a failure on a row that succeeded.
      const error = state === 'failed' ? pickString(rec, ['error', 'message']) : undefined;
      return {
        type,
        asid,
        seq,
        state,
        ...(directory ? { directory } : {}),
        ...(projectId ? { project_id: projectId } : {}),
        ...(name ? { name } : {}),
        ...(wtBranch ? { branch: wtBranch } : {}),
        ...(error ? { error } : {}),
      };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Presentation helpers with no UI in them
// ---------------------------------------------------------------------------

/**
 * Whether a session has a real title, or is still waiting for the auto-title
 * that lands on its first turn.
 *
 * A raw `ses_…` id is not a title. It is the one string the strip, the header
 * and the sessions list must never show, and the check belongs here rather
 * than in each of the three places that ask.
 */
export function hasRealSessionTitle(
  session:
    | {
        title?: string;
        asid?: string;
      }
    | undefined
    | null
): boolean {
  const raw = session?.title?.trim();
  if (!raw) return false;
  if (session?.asid && raw === session.asid) return false;
  return !/^ses_[A-Za-z0-9]+$/.test(raw);
}

/** A session's title, or `fallback` while it is still untitled. */
export function sessionTitleOr(
  session: { title?: string; asid?: string } | undefined | null,
  fallback: string
): string {
  return hasRealSessionTitle(session) ? (session?.title ?? fallback).trim() : fallback;
}

/** Whether a catalog model sits on the free tier. */
export function isFreeModel(model: {
  id: string;
  name?: string;
  provider_id: string;
  cost?: unknown;
}): boolean {
  // The catalogue's own price list is the truth when it is there: a model is
  // free when every tier charges nothing for input and output. Only without a
  // price list does the name get a say, and a provider's name never does --
  // `opencode` hosts paid models next to its free ones.
  const tiers = readCostTiers(model.cost);
  if (tiers !== null) {
    return tiers.length > 0 && tiers.every((tier) => tier.input === 0 && tier.output === 0);
  }
  const idLower = (model.id || '').toLowerCase();
  const nameLower = (model.name || '').toLowerCase();
  return idLower.includes('free') || nameLower.includes('free');
}

/** `Model.Cost[]` as the catalogue sends it, or null when absent or unreadable. */
function readCostTiers(cost: unknown): { input: number; output: number }[] | null {
  const list = Array.isArray(cost) ? cost : cost && typeof cost === 'object' ? [cost] : null;
  if (!list) return null;
  const tiers: { input: number; output: number }[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const input = typeof rec.input === 'number' ? rec.input : null;
    const output = typeof rec.output === 'number' ? rec.output : null;
    if (input === null || output === null) continue;
    tiers.push({ input, output });
  }
  return tiers.length > 0 ? tiers : null;
}

const KNOWN_MODEL_NAMES: Readonly<Record<string, string>> = {
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
  'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash',
  'deepseek-v4-flash-free': 'DeepSeek V4 Flash',
  'gpt-5.6-sol': 'GPT-5.6 Sol',
  'gpt-5.6-luna': 'GPT-5.6 Luna',
  'gpt-6-astra': 'GPT-6 Astra',
  'gpt-6-astra-fast': 'GPT-6 Astra Fast',
  'muse-spark-1.3-contributor-free': 'Muse Spark 1.3',
  'nemotron-3.5-lightning-free': 'Nemotron 3.5 Lightning',
  'ling-3.0-flash-fin-free': 'Ling 3.0 Flash',
};

/**
 * The name a workspace pill shows. A project the engine has a real name for
 * keeps it; the catch-all project OpenCode files loose directories under
 * (`id: "global"`, canonical `/`) is not a name anyone chose, so a directory
 * that lives there is called by its own last path segment.
 */
export function workspaceDisplayName(
  project: { id?: string; name?: string; canonical?: string } | null | undefined,
  directory: string | null | undefined,
  fallback: string
): string {
  const named =
    project && project.id !== 'global' && project.canonical !== '/' ? project.name?.trim() : '';
  if (named) return named;
  const leaf = directory ? directory.split('/').filter(Boolean).pop() : undefined;
  return leaf || project?.name?.trim() || fallback;
}

/**
 * A catalog id without the bracketed parameters some providers append to it:
 * Cursor reports the model it runs as `default[]` and lists it as `default`.
 */
function bareCatalogId(id: string): string {
  return id.replace(/\[[^\]]*\]$/, '').trim() || id;
}

/**
 * The catalog's entry for a mode or model id: by id, then by the id without
 * its bracketed parameters; an id that only says "default" takes the entry the
 * catalog's `defaults` name. Undefined when the catalog does not list it.
 */
export function catalogEntry<T extends { id: string }>(
  entries: readonly T[] | undefined,
  id: string,
  defaultId?: string
): T | undefined {
  if (!entries?.length) return undefined;
  const find = (wanted: string) =>
    entries.find((entry) => entry.id === wanted) ??
    entries.find((entry) => bareCatalogId(entry.id) === bareCatalogId(wanted));
  const found = find(id);
  if (found || !defaultId || bareCatalogId(id).toLowerCase() !== 'default') return found;
  return find(defaultId);
}

/**
 * The catalog's entry for the model a chip names: the exact provider's first,
 * then whatever `catalogEntry` finds -- a session's model ref and the catalog
 * do not always agree on the provider id.
 */
export function catalogModelInfo(
  models: readonly ModelInfo[] | undefined,
  model: ModelRef | null | undefined,
  defaultModel?: ModelRef
): ModelInfo | undefined {
  if (!model?.model_id) return undefined;
  return (
    models?.find(
      (entry) =>
        entry.id === model.model_id &&
        (!model.provider_id || entry.provider_id === model.provider_id)
    ) ?? catalogEntry(models, model.model_id, defaultModel?.model_id)
  );
}

/**
 * An id the catalog does not name, made readable rather than shown raw:
 * `bypassPermissions` → `Bypass permissions`, `default[]` → `Default`.
 * Words already in capitals keep them.
 */
export function readableCatalogId(id: string): string {
  const words = bareCatalogId(id)
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => (word.length > 1 && word === word.toUpperCase() ? word : word.toLowerCase()));
  const sentence = words.join(' ');
  return sentence ? sentence.charAt(0).toUpperCase() + sentence.slice(1) : id;
}

/** What a mode chip says: the catalog's name for the id, else the id made readable. */
export function catalogChoiceLabel(
  entries: readonly { id: string; name?: string }[] | undefined,
  id: string,
  defaultId?: string
): string {
  return catalogEntry(entries, id, defaultId)?.name?.trim() || readableCatalogId(id);
}

export function formatModelName(
  model?: ModelRef | null,
  fallback = 'Model',
  catalogName?: string
): string {
  if (!model?.model_id) return fallback;
  const modelId = bareCatalogId(model.model_id);
  const baseName =
    catalogName?.trim() ||
    KNOWN_MODEL_NAMES[modelId] ||
    modelId
      .split(/[-_]/)
      .map((word) =>
        word.length <= 3 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)
      )
      .join(' ');

  if (model.variant) {
    const varLabel =
      model.variant === 'xhigh'
        ? 'Max'
        : model.variant.charAt(0).toUpperCase() + model.variant.slice(1);
    // Catalogues occasionally include the active reasoning level in the name.
    // The chip must state it once, whether the name came from that catalogue or
    // from our readable-id fallback.
    const lowerBaseName = baseName.toLowerCase();
    const lowerVariant = varLabel.toLowerCase();
    if (
      [
        ` ${lowerVariant}`,
        ` · ${lowerVariant}`,
        ` • ${lowerVariant}`,
        ` / ${lowerVariant}`,
        ` - ${lowerVariant}`,
      ].some((suffix) => lowerBaseName.endsWith(suffix))
    ) {
      return baseName;
    }
    return `${baseName} · ${varLabel}`;
  }
  return baseName;
}
