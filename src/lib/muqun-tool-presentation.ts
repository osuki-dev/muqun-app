import { asRecord, type ToolPart } from './agent-protocol';
import { mcpFileAssets } from './mcp-file-reference';
import type { SessionAsset } from './session-assets';
import { TOOL_OUTPUT_BYTE_CAP, toolInputRecord } from './agent-tool-output';

import { muqunOperation, type MuqunOperation } from './internal-muqun-tools';
export type { MuqunOperation } from './internal-muqun-tools';
export type MuqunToolStatus =
  | 'calling'
  | 'started'
  | 'working'
  | 'queued'
  | 'waiting'
  | 'unconfirmed'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'returned'
  | 'unassigned'
  | 'unknown';

export interface MuqunToolPresentation {
  operation: MuqunOperation;
  files: SessionAsset[];
  status: MuqunToolStatus;
  /** Gateway-reported computer identity where this call ran, when valid. */
  serverId?: string;
  /** Display only. Neither a name nor an unscoped task ID authorizes navigation. */
  machine?: string;
  target?: string;
  taskId?: string;
  cwd?: string;
  command?: string;
  goal?: string;
  output?: string;
  error?: string;
  exitCode?: number;
  note?: string;
  timelineCount?: number;
  agents?: string;
  toolchains?: string;
  gatewayVersion?: string;
  machines: { id: string; label: string; os?: string; online?: boolean; unauthorized: boolean }[];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim()
    ? value.slice(0, TOOL_OUTPUT_BYTE_CAP)
    : undefined;
}

function contentBlockText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const joined = content
    .slice(0, 8)
    .map((block) => text(asRecord(block)?.text))
    .filter(Boolean)
    .join('\n');
  return text(joined);
}

function routeLabel(
  direction: string | undefined,
  localValue: string | undefined,
  remoteValue: string | undefined
): string | undefined {
  const ordered = direction === 'pull' ? [remoteValue, localValue] : [localValue, remoteValue];
  const present = ordered.filter(Boolean);
  return present.length ? present.join(' → ') : undefined;
}

/** Bounded transport unwrapping, never evaluation of tool-provided text. */
function resultRecord(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 5) return null;
  if (typeof value === 'string') {
    if (value.length > TOOL_OUTPUT_BYTE_CAP) return null;
    try {
      return resultRecord(JSON.parse(value), depth + 1);
    } catch {
      return null;
    }
  }
  // Claude Code over ACP reports an MCP result as its bare block list.
  if (Array.isArray(value)) return resultRecord({ content: value }, depth + 1);
  const record = asRecord(value);
  if (!record) return null;
  if (record.isError === true) {
    const upstream = asRecord(record.result);
    const message = contentBlockText(record.content) ?? contentBlockText(upstream?.content);
    const nested = resultRecord({ ...record, isError: false }, depth + 1);
    return { ...nested, error: nested?.error ?? text(nested?.message) ?? (message || true) };
  }
  if ('your_task' in record) {
    const own = resultRecord(record.your_task, depth + 1);
    return own ?? record;
  }
  if (
    'task_id' in record ||
    'state' in record ||
    'machines' in record ||
    'machineId' in record ||
    'error' in record ||
    'tools' in record ||
    'servers' in record ||
    'skills' in record ||
    'commands' in record ||
    'server_id' in record ||
    'files' in record ||
    ('all_settled' in record && Array.isArray(record.tasks)) ||
    (typeof record.uri === 'string' && typeof record.content === 'string') ||
    (typeof record.server === 'string' && typeof record.tool === 'string' && 'result' in record)
  )
    return record;
  if (record.structuredContent) return resultRecord(record.structuredContent, depth + 1);
  if (record.result) return resultRecord(record.result, depth + 1);
  if (Array.isArray(record.content)) {
    for (const item of record.content.slice(0, 8)) {
      const block = asRecord(item);
      if (block?.type === 'text') {
        const result = resultRecord(block.text, depth + 1);
        if (result) return result;
      }
    }
  }
  return null;
}

function structuredOutput(
  operation: MuqunOperation,
  result: Record<string, unknown> | null
): string | undefined {
  if (!result) return undefined;
  if (operation === 'git.sync') {
    const sha = text(result.head_sha)?.slice(0, 12);
    const line = [text(result.branch), sha].filter(Boolean).join(' @ ');
    return text(line);
  }
  if (operation === 'hub.call_tool') {
    const inner = asRecord(result.result);
    return contentBlockText(inner?.content) ?? text(result.result);
  }
  if (operation === 'hub.search_tools') {
    const tools = Array.isArray(result.tools) ? result.tools : [];
    const matched = tools
      .slice(0, 8)
      .flatMap((entry) => {
        const row = asRecord(entry);
        const label = [text(row?.server), text(row?.name)].filter(Boolean).join('/');
        return label ? [label] : [];
      })
      .join('\n');
    if (matched) return text(matched);
    const servers = Array.isArray(result.servers) ? result.servers : [];
    const serverNames = servers
      .slice(0, 8)
      .map((entry) => text(asRecord(entry)?.id))
      .filter(Boolean)
      .join(' · ');
    return text(serverNames);
  }
  if (operation === 'skills.read') {
    if (typeof result.content === 'string') {
      return text(result.title) ?? text(result.content);
    }
    if (Array.isArray(result.skills)) {
      const names = result.skills
        .slice(0, 12)
        .map((entry) => text(asRecord(entry)?.name))
        .filter(Boolean)
        .join('\n');
      return text(names);
    }
  }
  if (operation === 'tasks.read' && Array.isArray(result.commands)) {
    const lines = result.commands
      .slice(0, 8)
      .flatMap((entry) => {
        const row = asRecord(entry);
        const label = [text(row?.name), text(row?.state)].filter(Boolean).join(' · ');
        return label ? [label] : [];
      })
      .join('\n');
    return text(lines);
  }
  return undefined;
}

export function muqunToolPresentation(part: ToolPart): MuqunToolPresentation | null {
  const operation = muqunOperation(part.name);
  if (!operation) return null;
  const input = toolInputRecord(part.input) ?? toolInputRecord(part.input_partial) ?? {};
  const result = resultRecord(part.output) ?? resultRecord({ content: part.content });
  const binding = asRecord(result?.binding);
  const error = asRecord(result?.error);
  const pending =
    part.state === 'pending' || part.state === 'streaming' || part.state === 'running';
  const exitCode =
    typeof result?.exit_code === 'number' && Number.isSafeInteger(result.exit_code)
      ? result.exit_code
      : undefined;
  const errorText = text(part.error?.message) ?? text(error?.message) ?? text(result?.message);
  const batchTasks = Array.isArray(result?.tasks) ? result.tasks : undefined;
  const batchFailed = Boolean(
    batchTasks?.some((entry) => {
      const row = asRecord(entry);
      return Boolean(row?.error) || row?.state === 'failed';
    })
  );
  const failed =
    part.state === 'failed' ||
    Boolean(result?.error) ||
    result?.state === 'failed' ||
    batchFailed ||
    (result?.state !== 'cancelled' && exitCode !== undefined && exitCode !== 0);
  let status: MuqunToolStatus = 'unknown';
  if (failed) status = 'failed';
  else if (pending) status = 'calling';
  else if (result?.state === 'done' || result?.all_settled === true) status = 'done';
  else if (result?.state === 'cancelled') status = 'cancelled';
  else if (result?.state === 'waiting') status = 'waiting';
  else if (result?.state === 'idle_unconfirmed') status = 'unconfirmed';
  else if (result?.state === 'queued' || result?.state === 'dispatching') status = 'queued';
  else if (result?.state === 'working' || result?.all_settled === false)
    status = operation === 'exec.run' || operation === 'tasks.delegate' ? 'started' : 'working';
  else if (result?.your_task === null) status = 'unassigned';
  else if (
    result &&
    ((operation.startsWith('fleet.') &&
      (Array.isArray(result.machines) || Boolean(result.machineId))) ||
      (operation === 'hub.search_tools' &&
        (Array.isArray(result.tools) || Array.isArray(result.servers))) ||
      (operation === 'hub.call_tool' && 'result' in result) ||
      (operation === 'skills.read' &&
        (Array.isArray(result.skills) || typeof result.content === 'string')) ||
      Array.isArray(result.items) ||
      Array.isArray(result.commands))
  )
    status = 'returned';

  const inputCommand = text(input.command);
  const residentName = text(result?.name) ?? text(input.name);
  const command =
    operation === 'exec.run'
      ? (inputCommand ?? residentName)
      : result?.kind === 'command'
        ? text(result.goal)
        : undefined;

  let target: string | undefined;
  if (operation === 'exec.run') {
    target = inputCommand ? residentName : undefined;
  } else if (operation === 'tasks.wait' || operation === 'tasks.cancel') {
    target = text(input.name);
  } else if (operation === 'hub.call_tool') {
    const qualified = [
      text(result?.server) ?? text(input.server),
      text(result?.tool) ?? text(input.tool),
    ]
      .filter(Boolean)
      .join('/');
    target = text(qualified);
  } else if (operation === 'hub.search_tools') {
    target = text(input.query) ?? text(input.server);
  } else if (operation === 'skills.read') {
    target = residentName;
  }

  const direction = text(result?.direction) ?? text(input.direction);
  const transferRoute =
    operation === 'files.transfer'
      ? routeLabel(
          direction,
          text(result?.local_path) ?? text(input.local_path),
          text(result?.remote_path) ?? text(input.remote_path)
        )
      : operation === 'git.sync'
        ? routeLabel(direction, text(input.local_cwd), text(input.remote_cwd))
        : undefined;
  const goal = command
    ? undefined
    : (transferRoute ??
      (operation === 'tasks.send' ? text(input.message) : undefined) ??
      text(result?.goal) ??
      text(input.goal));
  const items = Array.isArray(result?.items) ? result.items : undefined;
  const timelineOutput = items
    ?.slice(-8)
    .map((item) => text(asRecord(item)?.text))
    .filter(Boolean)
    .join('\n');
  const output =
    text(result?.stdout_tail) ??
    text(result?.answer) ??
    text(result?.summary) ??
    text(result?.progress) ??
    structuredOutput(operation, result) ??
    text(timelineOutput);
  const machines: MuqunToolPresentation['machines'] = [];
  const sourceMachines = Array.isArray(result?.machines)
    ? result.machines
    : result?.machineId
      ? [result]
      : [];
  for (const value of sourceMachines.slice(0, 50)) {
    const machine = asRecord(value);
    const id = text(machine?.machineId);
    const label = text(machine?.label);
    if (id && label)
      machines.push({
        id,
        label,
        os: text(machine?.os),
        online: typeof machine?.online === 'boolean' ? machine.online : undefined,
        unauthorized: machine?.state === 'unauthorized',
      });
  }
  return {
    operation,
    files: !pending && !failed ? mcpFileAssets(result) : [],
    status,
    serverId: validServerId(result?.server_id) ?? validServerId(binding?.peer_server_id),
    machine: text(result?.machine) ?? text(binding?.peer_name) ?? text(input.machine),
    target,
    taskId: text(result?.task_id) ?? text(input.task_id),
    cwd: text(input.cwd) ?? text(input.local_cwd),
    command,
    goal,
    output: output === command || output === goal ? undefined : output,
    error: failed ? (errorText ?? text(result?.error)) : undefined,
    exitCode,
    note: text(result?.note),
    timelineCount: items?.length,
    agents: namedVersions(result?.agents),
    toolchains: namedVersions(result?.toolchains),
    gatewayVersion: text(result?.gatewayVersion),
    machines,
  };
}

function validServerId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

function namedVersions(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  const labels = value.slice(0, 16).flatMap((entry) => {
    const row = asRecord(entry);
    const id = text(row?.id);
    return id ? [[id, text(row?.version)].filter(Boolean).join(' ')] : [];
  });
  return labels.length ? labels.join(' · ') : undefined;
}
