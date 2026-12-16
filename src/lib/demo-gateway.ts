import { demoStagePanes, demoStagePaneOutput, demoStageTasks } from './demo-stage-progress';
import { stopDemoStageProgress } from './demo-stage-progress-native';
import { demoPdfBytes } from './demo-pdf';
import { demoImageGallerySnapshot } from './demo-image-gallery';
import {
  DEMO_COMPACTION_ERROR,
  demoCompactionLogSnapshot,
  isDemoCompactionLogAsid,
  startDemoCompactionLog,
  stopDemoCompactionLogs,
  subscribeDemoCompactionLog,
} from './demo-compaction-log-native';
import {
  demoNoticeSnapshot,
  demoNoticeTasks,
  isDemoNoticeAsid,
  stopDemoNoticeFixture,
  subscribeDemoNotice,
} from './demo-notification-native';
import { DEMO_VIDEO_BASE64, DEMO_VIDEO_POSTER } from '@/lib/demo-video.generated';
import { i18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { Image } from 'react-native';
import { createThemeStarter } from '@/theme/starter';

import { AGENT_SPAWN_CAPABILITY } from '@/lib/agent-spawn';
import { GIT_DIFF_CAPABILITY, PANE_CONTEXT_CAPABILITY } from '@/lib/git-diff';
import { DEMO_REFUSED_LOG_BYTES, demoBundleText, demoChangelogText } from '@/lib/demo-large-files';
import { normalizeGatewayEntities, type GatewayEntity } from '@/lib/gateway-entities';
import type { SessionAsset } from '@/lib/gateway-client';
import type { GatewayRecord } from '@/lib/gateway-storage';
import type {
  AgentDomainEvent,
  AgentSessionInfo,
  AgentSessionSnapshot,
  AgentTimelineGroup,
  TimelineItem,
} from '@/lib/agent-protocol';
import { parseTimelineItems } from '@/lib/agent-protocol';
import { DEMO_PAIRING_SERVER_ID } from '@/lib/pairing';
import { parseTaskList, type TaskView } from '@/lib/task-ledger';
import { PANE_CAPTURED_HISTORY_SEGMENTS_CAPABILITY } from '@/lib/terminal-history-segments';
import {
  buildDemoTerminalRows,
  demoTerminalRange,
  demoTerminalScroll,
  demoTerminalTail,
} from '@/lib/demo-terminal-history';

const DEMO_UPLOADED_VIDEO_NAME = '11111111-2222-4333-8444-555555555555.mp4';

/**
 * A self-contained demo: the whole app driven by data baked into the bundle,
 * with no network and no gateway.
 *
 * It exists for two audiences. App-store reviewers cannot pair to a machine
 * they do not own, so without this the app looks broken to them. And someone
 * deciding whether to install herdr can see exactly what the app does first.
 *
 * The data here is invented -- a fictional "add dark mode" task -- so nothing
 * real is ever shown. This is a distinct code path from the real transport, so
 * demo data can never leak into a live connection and vice versa.
 *
 * **Why this file translates and the live path does not.** Against a real
 * gateway every label, tab name, key description and command blurb below
 * arrives over the wire already in the user's language -- the request carries
 * the active locale and the gateway answers in it, so the app has nothing to
 * translate and must not second-guess what it was sent. Demo mode has no wire
 * and no gateway, so this file *is* the gateway, and its prose is the only copy
 * in the app that would otherwise be hard-coded English. That is not a small
 * corner: this is what an App Store or Play reviewer sees, and it is where the
 * store screenshots come from, so a Traditional Chinese phone showing an English demo is a
 * screenshot in the wrong language on every localized store listing.
 *
 * **Why every one of these is `i18n._(msg`...`)` inside a function.** These are
 * generators called at request time, not React components, so there is no
 * provider to subscribe to and no hook to call -- the global instance plus an
 * inert `msg` descriptor is the same shape the widget layouts and the
 * notification channels use (`src/lib/agent-widget-layout.tsx`,
 * `src/i18n/labels.ts`). The placement matters more than the shape: an
 * `i18n._()` evaluated at module scope resolves once, at import time, in
 * whatever locale happened to be active then -- which is usually none at all --
 * and never changes again when the user switches language. So the fixtures that
 * carry prose are built inside the function that answers the request rather
 * than hoisted into a `const`, and the ones that carry no prose are left as
 * module-scope constants.
 */
/**
 * Re-exported rather than declared, so the demo's identity has one home.
 *
 * It moved to `pairing.ts` when the scanner learned to recognise it: those
 * rules are pure and unit-tested, and this module reaches for React Native's
 * asset resolver, which a pure module must not have to import to know one
 * string.
 */
export const DEMO_SERVER_ID = DEMO_PAIRING_SERVER_ID;
export const DEMO_STREAMING_ASID = 'demo-streaming-markdown';
export const DEMO_COMPACTION_ASID = 'demo-compaction-layout';
export const DEMO_NATIVE_PREVIEW_ASID = 'demo-native-preview';
export const DEMO_NATIVE_PREVIEW_CHILD_ASID = 'demo-native-preview-child';
export const DEMO_ITALIC_BOUNDARY_ASID = 'demo-italic-boundary';

/** Finite, fictional native transcript coverage; never part of a live gateway. */
export const DEMO_STREAMING_MARKDOWN =
  'Streaming output keeps **earlier paragraphs** readable while the answer grows.\n\n' +
  '| 项目 / Item | 型号 / Configuration |\n| --- | --- |\n' +
  Array.from(
    { length: 36 },
    (_, index) =>
      `| 部件 ${String(index + 1).padStart(2, '0')} | Fictional component ${index + 1}: **24 cores / 24 threads**, 64 GB memory; a long wrapped description arriving progressively. |\n`
  ).join('') +
  '\nTable complete.\n\n```diff\n-old value\n+new value\n```\n\nDEMO_STREAM_COMPLETE';

const DEMO_STREAMING_HISTORY: TimelineItem[] = Array.from({ length: 12 }, (_, index) => ({
  id: `demo-stream-history-${index}`,
  message_id: `demo-stream-history-${index}`,
  order: String(index).padStart(3, '0'),
  role: 'assistant',
  ordinal: 0,
  seq: index + 1,
  updated_ms: 1,
  part: {
    type: 'text',
    text: `History anchor ${String(index + 1).padStart(2, '0')}. This previously read paragraph must remain still while new output arrives below it.`,
  },
}));
const DEMO_STREAMING_PROMPT: TimelineItem = {
  id: 'demo-stream-prompt',
  message_id: 'demo-stream-prompt',
  order: '100',
  role: 'user',
  ordinal: 0,
  seq: 13,
  updated_ms: 1,
  part: { type: 'text', text: 'Show a long table of fictional computer components.' },
};
export function demoStreamingTimeline(characters: number): TimelineItem[] {
  return [
    ...DEMO_STREAMING_HISTORY,
    DEMO_STREAMING_PROMPT,
    {
      id: 'demo-stream-answer',
      message_id: 'demo-stream-answer',
      order: '101',
      role: 'assistant',
      ordinal: 0,
      seq: 14 + characters,
      updated_ms: 1,
      part: { type: 'text', text: DEMO_STREAMING_MARKDOWN.slice(0, characters) },
      ...(characters >= DEMO_STREAMING_MARKDOWN.length
        ? { generation: { scope: 'message' as const, tokens_per_second: 123.4 } }
        : {}),
    },
  ];
}

export const demoRecord: GatewayRecord = {
  serverId: DEMO_SERVER_ID,
  // A getter, not a string: this record is a module-scope constant that outlives
  // any one locale, and the screens that show it (`enterDemo`, the server header,
  // `demoHealth`) read it long after this module was imported. Resolving on read
  // is what makes a language switch reach the demo's own name.
  get label(): string {
    return i18n._(msg`Demo workspace`);
  },
  // Not a reachable address on purpose: nothing in demo mode makes a request.
  url: 'https://demo.invalid',
  token: 'demo',
  pairedAt: 0,
};

let active = false;
let demoSessionRecovered = false;

/** A transport failure at the normal snapshot boundary, recovered by explicit Refresh. */
export function demoSessionRecoverySnapshot(
  asid: string,
  refresh = false
): AgentSessionSnapshot | null {
  if (!active || asid !== 'demo-session-recovery') return null;
  if (refresh) demoSessionRecovered = true;
  if (!demoSessionRecovered)
    throw new Error(
      'java.lang.RuntimeException: Cronet failed: net::ERR_NAME_NOT_RESOLVED\n at native.transport.Request.run(Request.java:1)'
    );
  return {
    info: {
      asid,
      backend_session_id: asid,
      agent_id: 'opencode',
      title: 'Session recovery sample',
      directory: '/demo/muqun',
      status: 'idle',
      updated_ms: 1,
      model: null,
    },
    timeline: [
      {
        id: 'demo-recovery-answer',
        message_id: 'demo-recovery-answer',
        role: 'assistant',
        ordinal: 0,
        seq: 1,
        updated_ms: 1,
        part: { type: 'text', text: 'DEMO_SESSION_RECOVERED' },
      },
    ],
    permissions: [],
    forms: [],
    inbox: [],
    seq: 1,
  };
}
let demoLazygit = false;
let demoLazygitCwd = '~/code/muqun';

export function demoLaunchLazygit(worktree?: string): string {
  demoLazygit = true;
  demoLazygitCwd = worktree ?? '~/code/muqun';
  return 'pane-lazygit';
}
let demoAssistant: { kind: string; prompt: string; startedAt: number; instanceId: string } | null =
  null;

function demoAssistantStatus() {
  return demoAssistant && Date.now() - demoAssistant.startedAt < 8000 ? 'working' : 'idle';
}

export function demoSendAgentText(target: string, text: string): void {
  if (target === 'pane-assistant' && demoAssistant) {
    demoAssistant = { ...demoAssistant, prompt: text, startedAt: Date.now() };
  }
}

export function setDemoActive(value: boolean): void {
  if (!value) {
    demoSessionRecovered = false;
    demoAssistant = null;
    demoLazygit = false;
    demoCompactionListeners.clear();
    demoCompactionStep = 0;
    stopDemoNoticeFixture();
    stopDemoStageProgress();
    stopDemoCompactionLogs();
  }
  active = value;
}

export function isDemoActive(): boolean {
  return active;
}

export function demoNotificationSnapshot(asid: string): AgentSessionSnapshot | null {
  return active && isDemoNoticeAsid(asid) ? demoNoticeSnapshot(asid) : null;
}

export function demoCompactionLogsSnapshot(asid: string): AgentSessionSnapshot | null {
  return active && isDemoCompactionLogAsid(asid)
    ? demoCompactionLogSnapshot(asid, demoCompactionSnapshot())
    : null;
}

export function advanceDemoCompactionLogs(asid: string) {
  if (!active || !isDemoCompactionLogAsid(asid))
    throw new Error('Not an exact offline compaction log fixture');
  startDemoCompactionLog(asid);
}

export function subscribeDemoCompactionLogs(
  asid: string,
  onEvent: (event: AgentDomainEvent) => void
) {
  if (!active || !isDemoCompactionLogAsid(asid))
    throw new Error('Not an exact offline compaction log fixture');
  return subscribeDemoCompactionLog(asid, onEvent);
}

export function subscribeDemoNotification(
  asid: string,
  onEvent: (event: AgentDomainEvent) => void
) {
  if (!active || !isDemoNoticeAsid(asid))
    throw new Error('Not an exact offline notification fixture');
  return subscribeDemoNotice(asid, onEvent);
}

export function isDemoRecord(record: GatewayRecord | null): boolean {
  return record?.serverId === DEMO_SERVER_ID;
}

// The real Workbench consumes these snapshots/events. No alternate composer,
// timer, provider, or direct UI state setter participates in this fixture.
const demoCompactionListeners = new Set<(event: AgentDomainEvent) => void>();
let demoCompactionStep = 0;

export function demoCompactionSnapshot(): AgentSessionSnapshot {
  const timeline: TimelineItem[] = Array.from({ length: 32 }, (_, index) => ({
    id: `demo-compaction-history-${index}`,
    message_id: `demo-compaction-history-${index}`,
    // Explicit chronological keys survive the normal live-boundary merge.
    order: `demo-compaction-${String(index + 1).padStart(3, '0')}`,
    role: 'assistant',
    ordinal: 0,
    part: {
      type: 'text',
      text:
        index === 31
          ? 'DEMO_COMPACTION_TAIL — keep this final paragraph and the real Thinking footer above the dock.'
          : `History ${index + 1}. An offline layout sample keeps the transcript longer than the viewport. This paragraph is fixed while the dock changes height.`,
    },
    seq: index + 1,
    updated_ms: index + 1,
  }));
  return {
    info: {
      asid: DEMO_COMPACTION_ASID,
      backend_session_id: DEMO_COMPACTION_ASID,
      agent_id: 'opencode',
      title: 'Compaction layout sample',
      directory: '/demo/muqun',
      status: 'busy',
      updated_ms: 1,
      mode: 'build',
      model: { provider_id: 'openai', model_id: 'gpt-5.4' },
      tokens: { input: 1200, output: 100, reasoning: 0, cache_read: 0, cache_write: 0 },
    },
    timeline,
    permissions: [],
    forms: [],
    inbox: [],
    seq: 32 + demoCompactionStep,
  };
}

function demoCompactionEvent(): AgentDomainEvent {
  const phase = (demoCompactionStep - 1) % 4;
  return {
    type: 'agent.compaction.changed',
    asid: DEMO_COMPACTION_ASID,
    seq: 32 + demoCompactionStep,
    status: phase === 1 ? 'completed' : phase === 3 ? 'failed' : 'running',
    reason: phase >= 2 ? 'auto' : 'manual',
    ...(phase === 3 ? { error: DEMO_COMPACTION_ERROR } : {}),
  };
}

/** Each existing Context → Compact action advances one held phase, never a clock. */
export function advanceDemoCompaction(): void {
  if (!active || demoCompactionListeners.size === 0)
    throw new Error('The offline compaction session is not open');
  demoCompactionStep += 1;
  const event = demoCompactionEvent();
  for (const listener of [...demoCompactionListeners]) {
    if (active && demoCompactionListeners.has(listener)) listener(event);
  }
}

/** Closing the last owner resets the sample; cancelling cannot leave a timer/event behind. */
export function subscribeDemoCompaction(onEvent: (event: AgentDomainEvent) => void): () => void {
  if (!active) return () => {};
  demoCompactionListeners.add(onEvent);
  if (demoCompactionStep > 0) onEvent(demoCompactionEvent());
  return () => {
    if (demoCompactionListeners.delete(onEvent) && demoCompactionListeners.size === 0)
      demoCompactionStep = 0;
  };
}

/** Saved command tails whose remote or reused terminal bindings must never open. */
export function demoTasks(): TaskView[] {
  return (
    parseTaskList({
      tasks: [
        {
          task_id: 'demo-command-peer',
          kind: 'command',
          origin: 'peer',
          state: 'done',
          goal: 'date -u',
          title: i18n._(msg`Command`),
          summary: '2030-04-12 08:30:00 UTC',
          exit_code: 0,
          updated_ms: 1,
          peer_reachable: false,
          binding: {
            kind: 'peer',
            peer_id: 'demo-offline-peer',
            remote_task_id: 'closed-command',
          },
        },
        {
          task_id: 'demo-command-pane',
          kind: 'command',
          origin: 'peer',
          state: 'done',
          goal: 'date -u',
          title: i18n._(msg`Command`),
          summary: '2030-04-12 08:31:00 UTC',
          exit_code: 0,
          updated_ms: 0,
          // pane-1 exists in the demo but belongs to another shell now.
          binding: { kind: 'pane', session_id: SESSION_ID, pane_id: 'pane-1', shell_pid: -1 },
        },
      ],
    }) ?? []
  ).concat(demoNoticeTasks(), demoStageTasks());
}

/** Native E2E fixture for the recursive session-tree sheet; never used by live gateways. */
export function demoAgentSessionTree(): {
  root: AgentSessionInfo;
  childrenByParent: Readonly<Record<string, readonly AgentSessionInfo[]>>;
} {
  const session = (asid: string, parent_id?: string, title = ''): AgentSessionInfo => ({
    asid,
    backend_session_id: asid,
    agent_id: 'opencode',
    title,
    mode: 'build',
    model: { provider_id: 'openai', model_id: 'gpt-5.4' },
    tokens: { input: 1000, output: 200, reasoning: 100, cache_read: 500, cache_write: 200 },
    status: 'idle',
    directory: '/demo/muqun',
    ...(parent_id ? { parent_id } : {}),
    updated_ms: 1,
  });
  const root = session('demo-tree-root', undefined, 'Root session');
  const branch = session('demo-tree-branch', root.asid, 'Research branch');
  const nested = {
    ...session('demo-tree-nested', branch.asid, 'Nested investigation'),
    agent_name: 'Demo researcher',
    agent_role: 'research',
  };
  const leaves = Array.from({ length: 27 }, (_, index) =>
    session(
      `demo-tree-leaf-${index + 1}`,
      nested.asid,
      index === 24
        ? 'Uploaded video preview'
        : index === 23
          ? 'Diagram examples'
          : index === 22
            ? 'Diagram stress test'
            : index === 21
              ? 'Audio output preview'
              : `Leaf ${index + 1}`
    )
  );
  return {
    root,
    childrenByParent: {
      [root.asid]: [branch],
      [branch.asid]: [nested],
      [nested.asid]: leaves,
    },
  };
}

/** Independent native-preview session: never replace compaction history or old tool fixtures. */
export function demoNativePreviewSnapshot(asid: string): AgentSessionSnapshot | null {
  const gallery = demoImageGallerySnapshot(asid);
  if (gallery) return gallery;
  if (asid === DEMO_ITALIC_BOUNDARY_ASID) {
    return {
      info: {
        asid,
        backend_session_id: asid,
        agent_id: 'opencode',
        title: 'System italic boundary sample',
        mode: 'build',
        model: { provider_id: 'openai', model_id: 'gpt-5.4' },
        tokens: { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 },
        status: 'idle',
        directory: '/demo/muqun',
        updated_ms: 1,
      },
      timeline: [
        {
          id: 'demo-italic-plain',
          message_id: 'demo-italic-plain',
          role: 'user',
          ordinal: 0,
          part: { type: 'text', text: 'Synthetic ending 末字测' },
          seq: 1,
          updated_ms: 1,
        },
        {
          id: 'demo-italic-emphasis',
          message_id: 'demo-italic-emphasis',
          role: 'user',
          ordinal: 0,
          part: { type: 'text', text: '*Synthetic ending 末字测*' },
          seq: 2,
          updated_ms: 2,
        },
      ],
      permissions: [],
      forms: [],
      inbox: [],
      seq: 2,
    };
  }
  if (asid !== DEMO_NATIVE_PREVIEW_ASID && asid !== DEMO_NATIVE_PREVIEW_CHILD_ASID) return null;
  const child = asid === DEMO_NATIVE_PREVIEW_CHILD_ASID;
  const prefix = child ? 'demo-preview-child' : 'demo-preview-main';
  const timeline: TimelineItem[] = [
    {
      id: `${prefix}-request`,
      message_id: `${prefix}-request`,
      role: 'user',
      ordinal: 0,
      part: { type: 'text', text: 'Inspect the synthetic offline native previews.' },
      seq: 1,
      updated_ms: 1,
    },
  ];
  if (!child) {
    timeline.push(
      {
        id: `${prefix}-question`,
        message_id: `${prefix}-question`,
        role: 'assistant',
        ordinal: 0,
        part: {
          type: 'tool',
          id: `${prefix}-question-call`,
          name: 'question',
          title: 'QA_EMPTY_QUESTION',
          input: { questions: [] },
          output: '',
          content: [],
          metadata: {},
          state: 'completed',
          time: { ran: 1000, completed: 1011 },
        },
        seq: 2,
        updated_ms: 2,
      },
      {
        id: `${prefix}-task`,
        message_id: `${prefix}-task`,
        role: 'assistant',
        ordinal: 0,
        part: {
          type: 'tool',
          id: `${prefix}-task-call`,
          name: 'subagent',
          input: {
            description:
              'Inspect the synthetic offline title wrapping fixture across a narrow viewport and large system font while preserving the child session status and disclosure action',
            agent: 'QA synthetic reader',
          },
          output: '',
          content: [],
          metadata: { status: 'idle' },
          state: 'completed',
          child_session_id: DEMO_NATIVE_PREVIEW_CHILD_ASID,
          time: { ran: 2000, completed: 2031 },
        },
        seq: 3,
        updated_ms: 3,
      }
    );
  }
  const cases = [
    {
      suffix: 'markdown',
      path: '/demo/read-preview/guide.md',
      content: [
        '# QA_READ_DOCUMENT',
        '',
        '- First sample item',
        '- Second sample item',
        '',
        '```ts',
        'const sample = 1;',
        '```',
        '',
        '| Key | Value |',
        '| --- | --- |',
        '| QA_TABLE_END | 1 |',
      ].join('\n'),
      truncated: false,
      duration: 71,
    },
    {
      suffix: 'code',
      path: '/demo/read-preview/sample.ts',
      content:
        'const example = "# literal code";\n// QA_READ_CODE_COPY\nconst wide = "' +
        'sample '.repeat(180) +
        '";',
      truncated: false,
      duration: 73,
    },
    {
      suffix: 'large',
      path: '/demo/read-preview/large.txt',
      content: Array.from({ length: 600 }, (_, index) =>
        index === 599 ? 'QA_READ_LAST_AVAILABLE' : `available row ${index + 1}`
      ).join('\n'),
      truncated: true,
      duration: 79,
    },
    {
      suffix: 'small',
      path: '/demo/read-preview/small.ts',
      content: 'const small = "# QA_SMALL_CODE_END";',
      truncated: false,
      duration: 83,
    },
    {
      suffix: 'small-document',
      path: '/demo/read-preview/small.md',
      content: [
        '# QA_SHORT_HEADING',
        '',
        '| Key | Value |',
        '| --- | --- |',
        '| QA_SHORT_TABLE | 1 |',
        '```ts',
        'const inline = 1;',
        '```',
      ].join('\n'),
      truncated: false,
      duration: 89,
    },
  ];
  for (const [index, sample] of cases.entries()) {
    const id = `${prefix}-${sample.suffix}`;
    const lines = sample.content.split('\n');
    const output =
      `Read file ${sample.path}, lines 1-${lines.length}\n` +
      lines.map((line, row) => `${row + 1}: ${line}`).join('\n');
    const seq = timeline.length + 1;
    timeline.push({
      id,
      message_id: id,
      role: 'assistant',
      ordinal: 0,
      part: {
        type: 'tool',
        id: `${id}-call`,
        name: 'read',
        input: { filePath: sample.path },
        output,
        content: [{ type: 'text', text: output }],
        metadata: {},
        state: 'completed',
        truncated: sample.truncated,
        time: { ran: 4000 + index * 100, completed: 4000 + index * 100 + sample.duration },
      },
      seq,
      updated_ms: seq,
    });
  }
  const seq = timeline.length + 1;
  timeline.push({
    id: `${prefix}-tail`,
    message_id: `${prefix}-tail`,
    role: 'assistant',
    ordinal: 0,
    part: { type: 'text', text: 'QA_PREVIEW_TRANSCRIPT_TAIL' },
    seq,
    updated_ms: seq,
  });
  return {
    info: {
      asid,
      backend_session_id: asid,
      agent_id: 'opencode',
      title: child ? 'Native preview child' : 'Native preview acceptance',
      mode: 'build',
      model: { provider_id: 'openai', model_id: 'gpt-5.4' },
      tokens: { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 },
      status: 'idle',
      directory: '/demo/muqun',
      ...(child
        ? {
            parent_id: DEMO_NATIVE_PREVIEW_ASID,
            agent_name: 'QA synthetic reader',
            agent_role: 'reader',
          }
        : {}),
      updated_ms: 1,
    },
    timeline,
    permissions: [],
    forms: [],
    inbox: [],
    seq,
  };
}

/** One long assistant message exercises diagram-row virtualization. */
const DEMO_DIAGRAM_STRESS_OUTPUT = Array.from({ length: 31 }, (_, index) =>
  [
    `### Diagram ${index + 1}`,
    '```mermaid',
    `flowchart ${index % 2 === 0 ? 'TD' : 'LR'}`,
    `  A[Request ${index + 1}] --> B{Valid?}`,
    '  B -->|Yes| C[Process request]',
    '  B -->|No| D[Return error]',
    '  C --> E[Send response]',
    '```',
  ].join('\n')
).join('\n\n');

/** Diagram examples travel through the same message renderer as agent output. */
const DEMO_DIAGRAM_OUTPUT = [
  '```mermaid',
  'flowchart LR',
  '  A[Receive request] --> B{Valid?}',
  '  B -->|Yes| C[Process request]',
  '  B -->|No| D[Return error]',
  '  C --> E[Send response]',
  '```',
  '',
  'The request flow stays interactive inside this conversation.',
  '',
  '```mermaid',
  'pie title Request outcomes',
  '  "Completed": 75',
  '  "Retried": 20',
  '  "Failed": 5',
  '```',
  '',
  'An invalid diagram keeps its source available:',
  '',
  '```mermaid',
  'not-a-diagram',
  '```',
].join('\n');

/** Read-only transcript fixture for the detail sheet reached from the tree above. */
export function demoAgentSessionSnapshot(asid: string): AgentSessionSnapshot | null {
  const preview = demoNativePreviewSnapshot(asid);
  if (preview) return preview;
  const tree = demoAgentSessionTree();
  const sessions = [tree.root, ...Object.values(tree.childrenByParent).flat()];
  const info = sessions.find((session) => session.asid === asid);
  if (!info) return null;
  if (asid === 'demo-tree-leaf-7') {
    return {
      info,
      permissions: [],
      forms: [],
      inbox: [],
      seq: 1,
      timeline: [
        {
          id: 'demo-task-notice',
          message_id: 'demo-task-notice',
          role: 'user',
          ordinal: 0,
          seq: 1,
          updated_ms: 1,
          part: {
            type: 'text',
            text: '[Muqun task update]\n\n<!-- muqun-task-source {"task_id":"demo-notice","agent_id":"claude","asid":"demo-tree-leaf-8"} -->\n\nThe task "Catalog" finished:\n\n## Verification\n\n- **QA_NOTICE_RESULT**\n- Tests passed\n\n```text\nQA_NOTICE_CODE\n```',
          },
        },
      ],
    };
  }
  if (asid === 'demo-tree-leaf-8') {
    return {
      info: { ...info, agent_id: 'claude' },
      permissions: [],
      forms: [],
      inbox: [],
      seq: 1,
      timeline: [
        {
          id: 'demo-answered-question',
          message_id: 'demo-answered-question',
          role: 'assistant',
          ordinal: 0,
          seq: 1,
          updated_ms: 1,
          part: {
            type: 'tool',
            id: 'demo-question-call',
            name: 'AskUserQuestion',
            input: {
              questions: [
                {
                  header: 'Review',
                  question: 'Which checks ran?',
                  multiSelect: true,
                  options: [{ label: 'Unit' }, { label: 'Device' }, { label: 'Browser' }],
                },
                {
                  header: 'Result',
                  question: 'What did you observe?',
                  options: [{ label: 'No change' }],
                },
              ],
            },
            output:
              'Your questions have been answered: "Which checks ran?"="Unit, Device", "What did you observe?"="History survived relaunch". You can now continue with these answers in mind.',
            content: [],
            metadata: {},
            state: 'completed',
            time: { ran: 2000, completed: 2042 },
          },
        },
      ],
    };
  }
  const muqunFixtures: Record<
    string,
    {
      name: string;
      input: Record<string, unknown>;
      result: unknown;
      running?: boolean;
      toolName?: string;
    }
  > = {
    'demo-tree-leaf-26': {
      name: 'files.present',
      input: { path: '~/Desktop/Screenshot.jpg', machine: 'mini' },
      result: {
        state: 'done',
        server_id: 'demo-unpaired-mini',
        machine: 'mini',
        files: [
          {
            upload_name: '11111111-2222-4333-8444-555555555555.jpg',
            name: 'Screenshot.jpg',
            mime: 'image/jpeg',
            size: 1234,
            expires_at_ms: 4102444800000,
          },
        ],
      },
    },
    'demo-tree-leaf-27': {
      name: 'files.present',
      input: { path: '~/Desktop/Expired.jpg', machine: 'mini' },
      result: {
        state: 'done',
        server_id: 'demo-unpaired-mini',
        machine: 'mini',
        files: [
          {
            upload_name: '11111111-2222-4333-8444-555555555555.jpg',
            name: 'Expired.jpg',
            mime: 'image/jpeg',
            size: 1234,
            expires_at_ms: 1,
          },
        ],
      },
    },
    'demo-tree-leaf-9': {
      name: 'exec.run',
      input: {
        command: Array.from({ length: 9 }, (_, index) => `printf 'step ${index + 1}\\n'`).join(
          '\n'
        ),
        cwd: '~/Work/sample',
        machine: 'mini',
      },
      result: {
        task_id: 'demo-long-build',
        state: 'done',
        exit_code: 0,
        machine: 'mini',
        stdout_tail: Array.from(
          { length: 24 },
          (_, index) => `Build step ${index + 1} completed`
        ).join('\n'),
      },
    },
    'demo-tree-leaf-10': {
      name: 'exec.run',
      input: { command: 'bun run build', cwd: '~/Work/sample', machine: 'mini' },
      result: undefined,
      running: true,
    },
    'demo-tree-leaf-11': {
      name: 'exec.run',
      toolName: 'muqun_exec_run',
      input: { command: 'bun run build', cwd: '~/Work/sample', machine: 'mini' },
      result: {
        task_id: 'demo-build',
        state: 'working',
        machine: 'mini',
        stdout_tail: 'Building the app…',
      },
    },
    'demo-tree-leaf-12': {
      name: 'tasks.delegate',
      toolName: 'muqun__tasks.delegate',
      input: { goal: 'Review the build output', machine: 'mini' },
      result: {
        task_id: 'demo-review',
        state: 'working',
        goal: 'Review the build output',
        binding: { peer_name: 'mini' },
      },
    },
    'demo-tree-leaf-13': {
      name: 'tasks.wait',
      toolName: 'mcp__muqun__tasks.wait',
      input: { task_id: 'demo-build' },
      result: {
        task_id: 'demo-build',
        state: 'done',
        kind: 'command',
        goal: 'bun run build',
        binding: { peer_name: 'mini' },
        exit_code: 0,
        stdout_tail: 'Build complete\nAll checks passed',
      },
    },
    'demo-tree-leaf-14': {
      name: 'tasks.read',
      input: { task_id: 'demo-review' },
      result: {
        task_id: 'demo-review',
        state: 'working',
        goal: 'Review the build output',
        progress: 'Checking the generated bundle',
        binding: { peer_name: 'mini' },
      },
    },
    'demo-tree-leaf-15': {
      name: 'tasks.cancel',
      input: { task_id: 'demo-review' },
      result: {
        task_id: 'demo-review',
        state: 'cancelled',
        goal: 'Review the build output',
        binding: { peer_name: 'mini' },
        exit_code: 130,
      },
    },
    'demo-tree-leaf-16': {
      name: 'tasks.complete',
      input: { task_id: 'demo-review', summary: 'Build reviewed' },
      result: {
        task_id: 'demo-review',
        state: 'done',
        summary: 'Build reviewed',
        binding: { peer_name: 'mini' },
      },
    },
    'demo-tree-leaf-17': {
      name: 'fleet.list',
      input: {},
      result: {
        machines: [
          { machineId: 'demo-mini', label: 'mini', os: 'macos', online: true },
          { machineId: 'demo-workstation', label: 'workstation', os: 'linux', online: false },
        ],
      },
    },
    'demo-tree-leaf-18': {
      name: 'fleet.describe',
      input: { machine: 'mini' },
      result: {
        machineId: 'demo-mini',
        label: 'mini',
        os: 'macos',
        arch: 'aarch64',
        gatewayVersion: '4.0.0',
        agents: [
          { id: 'codex', version: '1.0' },
          { id: 'opencode', version: '1.0' },
        ],
        toolchains: [{ id: 'bun', version: '1.3' }],
      },
    },
    'demo-tree-leaf-19': {
      name: 'exec.run',
      input: { command: 'bun run verify', cwd: '~/Work/sample', machine: 'mini' },
      result: {
        task_id: 'demo-failure',
        state: 'failed',
        machine: 'mini',
        exit_code: 1,
        stdout_tail: 'Verification failed\nMissing required fixture',
      },
    },
  };
  const muqunFixture = muqunFixtures[asid];
  if (muqunFixture) {
    const timeline: TimelineItem[] = [
      {
        id: 'demo-muqun-tool',
        message_id: 'demo-muqun-tool',
        role: 'assistant',
        ordinal: 0,
        part: {
          type: 'tool',
          id: 'demo-muqun-call',
          name: muqunFixture.toolName ?? `muqun:${muqunFixture.name}`,
          input: muqunFixture.input,
          output: muqunFixture.running
            ? undefined
            : { content: [{ type: 'text', text: JSON.stringify(muqunFixture.result) }] },
          content: [],
          metadata: {},
          state: muqunFixture.running ? 'running' : 'completed',
          time: muqunFixture.running ? { ran: 1000 } : { ran: 1000, completed: 2500 },
        },
        seq: 1,
        updated_ms: 1,
      },
    ];
    return { info, timeline, permissions: [], forms: [], inbox: [], seq: 1 };
  }
  if (asid === 'demo-tree-leaf-20') {
    // Distinct messages keep these calls out of routine-tool grouping. They
    // exercise the real disclosure, detail and image renderer without a host.
    const timeline: TimelineItem[] = [
      {
        id: 'demo-tool-request',
        message_id: 'demo-tool-request',
        role: 'user',
        ordinal: 0,
        part: { type: 'text', text: 'Inspect the offline tool disclosures.' },
        seq: 1,
        updated_ms: 1,
      },
      {
        id: 'demo-tool-shell',
        message_id: 'demo-tool-shell',
        role: 'assistant',
        ordinal: 0,
        part: {
          type: 'tool',
          id: 'demo-tool-shell-call',
          name: 'bash',
          input: { command: 'printf QA_TOOL_OUTPUT', workdir: 'fixtures' },
          output: 'QA_TOOL_OUTPUT',
          content: [{ type: 'text', text: 'QA_TOOL_OUTPUT' }],
          metadata: { exit: 0 },
          state: 'completed',
          time: { ran: 1000, completed: 1042 },
        },
        seq: 2,
        updated_ms: 2,
      },
      {
        id: 'demo-tool-read',
        message_id: 'demo-tool-read',
        role: 'assistant',
        ordinal: 0,
        part: {
          type: 'tool',
          id: 'demo-tool-read-call',
          name: 'read',
          input: { filePath: 'fixtures/qa-image.webp' },
          output: 'QA_READ_IMAGE_OUTPUT',
          content: [
            { type: 'text', text: 'QA_READ_IMAGE_OUTPUT' },
            {
              type: 'file',
              uri: demoAssetContentUri('as-demo-shot'),
              mime: 'image/webp',
              name: 'QA read image',
            },
          ],
          metadata: {},
          state: 'completed',
          time: { ran: 2000, completed: 2053 },
        },
        seq: 3,
        updated_ms: 3,
      },
      {
        id: 'demo-tool-failure',
        message_id: 'demo-tool-failure',
        role: 'assistant',
        ordinal: 0,
        part: {
          type: 'tool',
          id: 'demo-tool-failure-call',
          name: 'bash',
          input: { command: 'false', workdir: 'fixtures' },
          output: 'QA_FAILURE_OUTPUT',
          content: [{ type: 'text', text: 'QA_FAILURE_OUTPUT' }],
          metadata: { exit: 1 },
          state: 'failed',
          error: { name: 'DemoToolError', message: 'QA_TOOL_FAILURE' },
          time: { ran: 3000, completed: 3061 },
        },
        seq: 4,
        updated_ms: 4,
      },
    ];
    return { info, timeline, permissions: [], forms: [], inbox: [], seq: timeline.length };
  }
  if (asid === 'demo-tree-leaf-21') {
    const timeline: TimelineItem[] = [
      {
        id: 'demo-pdf-attachment',
        message_id: 'pdf-request',
        role: 'user',
        ordinal: 0,
        part: { type: 'text', text: 'Review the attached PDF.' },
        attachments: ['/demo/muqun-gateway/uploads/design-spec.pdf'],
        seq: 1,
        updated_ms: 1,
      },
      {
        id: 'demo-pdf-link',
        message_id: 'pdf-result',
        role: 'assistant',
        ordinal: 0,
        part: { type: 'text', text: '[PDF output](./docs/design-spec.pdf)' },
        seq: 2,
        updated_ms: 2,
      },
      {
        id: 'demo-pdf-tool',
        message_id: 'pdf-tool',
        role: 'assistant',
        ordinal: 0,
        part: {
          type: 'tool',
          id: 'demo-pdf-call',
          name: 'document',
          input: {},
          output: '',
          content: [
            {
              type: 'file',
              uri: './docs/design-spec.pdf',
              mime: 'application/pdf',
              name: 'Tool PDF',
            },
          ],
          metadata: { status: 'completed' },
          state: 'completed',
        },
        seq: 3,
        updated_ms: 3,
      },
    ];
    return { info, timeline, permissions: [], forms: [], inbox: [], seq: timeline.length };
  }
  if (asid === 'demo-tree-leaf-22') {
    const timeline: TimelineItem[] = [
      {
        id: 'demo-audio-request',
        message_id: 'audio-request',
        role: 'user',
        ordinal: 0,
        part: { type: 'text', text: 'Create a short audio sample for playback.' },
        seq: 1,
        updated_ms: 1,
      },
      {
        id: 'demo-audio-result',
        message_id: 'audio-result',
        role: 'assistant',
        ordinal: 0,
        part: { type: 'text', text: '[sample-tone.wav](./out/sample-tone.wav)' },
        seq: 2,
        updated_ms: 2,
      },
      {
        id: 'demo-video-result',
        message_id: 'video-result',
        role: 'assistant',
        ordinal: 0,
        part: {
          type: 'text',
          text: `![Video cover](${DEMO_VIDEO_POSTER})\n\n[sample-video.mp4](./out/sample-video.mp4)`,
        },
        seq: 3,
        updated_ms: 3,
      },
      ...Array.from({ length: 40 }, (_, index): TimelineItem => ({
        id: `audio-note-${index}`,
        message_id: `audio-note-${index}`,
        role: index % 2 ? 'assistant' : 'user',
        ordinal: 0,
        part: {
          type: 'text',
          text: `Playback note ${index + 1}: scroll away from the audio output to stop playback. Returning to it requires pressing Play again.`,
        },
        seq: index + 4,
        updated_ms: index + 4,
      })),
    ];
    return { info, timeline, permissions: [], forms: [], inbox: [], seq: timeline.length };
  }
  if (asid === 'demo-tree-leaf-25') {
    // The persisted ByPath text comes through the real wire parser, without an
    // optimistic row or an attachments field, just like older session history.
    const timeline = parseTimelineItems([
      {
        id: 'demo-uploaded-video',
        message_id: 'demo-uploaded-video',
        role: 'user',
        ordinal: 0,
        part: {
          type: 'text',
          text: `Review this uploaded recording.\n\nAttached files (on this host):\n- /demo/muqun-gateway/uploads/${DEMO_UPLOADED_VIDEO_NAME}`,
        },
        seq: 1,
        updated_ms: 1,
      },
    ]);
    return { info, timeline, permissions: [], forms: [], inbox: [], seq: 1 };
  }
  const child = tree.childrenByParent[asid]?.[0];
  const timeline: TimelineItem[] = [
    {
      id: `${asid}-user`,
      message_id: `${asid}-message-user`,
      role: 'user',
      ordinal: 0,
      part: { type: 'text', text: `Inspect ${asid}.` },
      seq: 1,
      updated_ms: 1,
    },
    {
      id: `${asid}-assistant`,
      message_id: `${asid}-message-assistant`,
      role: 'assistant',
      ordinal: 0,
      part: {
        type: 'text',
        text:
          asid === 'demo-tree-leaf-23'
            ? DEMO_DIAGRAM_STRESS_OUTPUT
            : asid === 'demo-tree-leaf-24'
              ? DEMO_DIAGRAM_OUTPUT
              : `Snapshot output for ${asid}.`,
      },
      seq: 2,
      updated_ms: 2,
    },
  ];
  if (child) {
    timeline.push({
      id: `${asid}-child-tool`,
      message_id: `${asid}-message-assistant`,
      role: 'assistant',
      ordinal: 1,
      part: {
        type: 'tool',
        id: `${asid}-child-call`,
        name: 'subagent',
        // Preserve the legacy Codex activity shape seen by existing Apps;
        // a sibling OpenCode result proves that real output still renders.
        input:
          asid === 'demo-tree-branch'
            ? { model: null, operation: null, prompt: null, reasoningEffort: null }
            : { description: `Continue in ${child.asid}` },
        output:
          asid === 'demo-tree-nested'
            ? `<subagent sessionID="${child.asid}" state="completed">QA_SUBAGENT_RESULT: The parser review found an ordering issue.</subagent>`
            : '',
        content: [],
        metadata: { status: 'completed' },
        state: 'completed',
        child_session_id: child.asid,
        time: { ran: 1000, completed: 1031 },
      },
      seq: 3,
      updated_ms: 3,
    });
  }
  return { info, timeline, permissions: [], forms: [], inbox: [], seq: timeline.length };
}

const SESSION_ID = 'demo';

type RawEntity = Record<string, unknown>;

/**
 * No `pane_count` and no `status`, deliberately (card #830).
 *
 * Both used to be set here, and setting them is what hid a bug for as long as
 * this fixture has existed: the panels sheet read the workspace's count and
 * status straight off this record, offline it got `5` and `working` and looked
 * right, whereas backends that omit per-workspace counts left every chip in the
 * rail saying `0` beside a grey dot. A fixture that answers a question the wire
 * does not answer is not a demo, it is a test that can only pass.
 *
 * The sheet counts the panes below instead, so the rail still reads `5 panels`
 * against a working dot here -- but it reads it the way it reads it on a real
 * gateway, which is the only way this fixture is worth running.
 */
const workspacesRaw: RawEntity[] = [
  { id: 'ws-1', workspace_id: 'ws-1', label: 'muqun', cwd: '~/code/muqun', focused: true },
];

/**
 * Three tabs rather than one, so the two-finger tab swipe has somewhere to go
 * offline -- and three rather than two, because with two the ring is a toggle
 * and wrapping past the end cannot be told apart from stepping back.
 *
 * A function rather than a constant because the three names are prose a person
 * reads off the tab bar: hoisting them would freeze the language they were
 * imported in.
 */
function tabsRaw(): RawEntity[] {
  return [
    ...(demoLazygit
      ? [{ id: 'tab-lazygit', tab_id: 'tab-lazygit', workspace_id: 'ws-1', label: 'lazygit' }]
      : []),
    {
      id: 'tab-1',
      tab_id: 'tab-1',
      workspace_id: 'ws-1',
      label: i18n._(msg`Development`),
      focused: true,
    },
    { id: 'tab-2', tab_id: 'tab-2', workspace_id: 'ws-1', label: i18n._(msg`Review`) },
    { id: 'tab-3', tab_id: 'tab-3', workspace_id: 'ws-1', label: i18n._(msg`Logs`) },
  ];
}

const panesRaw: RawEntity[] = [
  {
    id: 'pane-1',
    pane_id: 'pane-1',
    tab_id: 'tab-1',
    workspace_id: 'ws-1',
    label: 'Claude Code',
    agent: 'claude',
    agent_status: 'working',
    cwd: '~/code/muqun',
    focused: true,
    revision: 1,
    scroll: demoTerminalScroll(),
  },
  {
    id: 'pane-2',
    pane_id: 'pane-2',
    tab_id: 'tab-1',
    workspace_id: 'ws-1',
    label: 'nvim',
    terminal_title_stripped: 'nvim src/theme.ts',
    cwd: '~/code/muqun/src',
    revision: 1,
  },
  {
    id: 'pane-3',
    pane_id: 'pane-3',
    tab_id: 'tab-1',
    workspace_id: 'ws-1',
    label: 'zsh',
    terminal_title_stripped: 'you@mac:~/code/muqun',
    cwd: '~/code/muqun',
    revision: 1,
  },
  {
    id: 'pane-4',
    pane_id: 'pane-4',
    tab_id: 'tab-2',
    workspace_id: 'ws-1',
    label: 'git',
    terminal_title_stripped: 'git diff --stat',
    cwd: '~/code/muqun',
    focused: true,
    revision: 1,
  },
  {
    id: 'pane-5',
    pane_id: 'pane-5',
    tab_id: 'tab-3',
    workspace_id: 'ws-1',
    label: 'tail',
    terminal_title_stripped: 'tail -f gateway.log',
    cwd: '~/code/muqun-gateway',
    focused: true,
    revision: 1,
  },
];

const agentsRaw: RawEntity[] = [
  {
    id: 'pane-1',
    pane_id: 'pane-1',
    target: 'pane-1',
    agent: 'claude',
    label: 'Claude Code',
    status: 'working',
  },
];

/** A fictional agent transcript that exercises tables, diffs, colour and chrome. */
const CLAUDE_OUTPUT = [
  '[2m⏺[0m [1mAdd a dark mode toggle to Settings[0m',
  '',
  '  I looked at how the theme is resolved and wired a toggle into the',
  '  settings store. Two files changed.',
  '',
  '[1mUpdate(src/theme.ts)[0m  [2mAdded 4 lines[0m',
  '[48;2;20;60;20m[38;2;120;220;120m  12 +  export type ColorMode = "system" | "light" | "dark";[0m',
  '[48;2;20;60;20m[38;2;120;220;120m  13 +  export function resolveMode(mode: ColorMode) {[0m',
  '[48;2;80;20;20m[38;2;235;130;130m  14 -    return "light";[0m',
  '[48;2;20;60;20m[38;2;120;220;120m  14 +    return mode === "system" ? systemMode() : mode;[0m',
  '     15    }',
  '',
  '[1mThe three modes:[0m',
  '┌────────────┬──────────────────────────────┐',
  '│ [36mmode[0m       │ result                       │',
  '├────────────┼──────────────────────────────┤',
  '│ [35msystem[0m     │ follows the device setting   │',
  '│ [35mlight[0m      │ always light                 │',
  '│ [35mdark[0m       │ always dark                  │',
  '└────────────┴──────────────────────────────┘',
  '',
  '[32m✓[0m Type check passed',
  '[32m✓[0m 24 tests passed',
  '',
  '[2m✻[0m Want me to add a matching toggle to the onboarding screen too?',
  '',
  '[2m▶▶ auto mode on (shift+tab to cycle)[0m',
];

const NVIM_OUTPUT = [
  '[38;2;130;170;255m  1[0m [38;2;200;120;255mexport[0m [38;2;120;220;180mtype[0m ColorMode = [38;2;220;180;120m"system"[0m | [38;2;220;180;120m"light"[0m | [38;2;220;180;120m"dark"[0m;',
  '[38;2;130;170;255m  2[0m',
  '[38;2;130;170;255m  3[0m [38;2;200;120;255mexport[0m [38;2;200;120;255mfunction[0m [38;2;120;220;255mresolveMode[0m(mode: ColorMode) {',
  '[38;2;130;170;255m  4[0m   [38;2;200;120;255mreturn[0m mode === [38;2;220;180;120m"system"[0m ? systemMode() : mode;',
  '[38;2;130;170;255m  5[0m }',
  '[38;2;90;90;90m~[0m',
  '[38;2;90;90;90m~[0m',
  '[48;2;30;32;48m[38;2;200;211;245m src/theme.ts                                    1,1    Top [0m',
];

const ZSH_OUTPUT = [
  '[38;2;120;220;180myou@mac[0m [38;2;130;170;255m~/code/muqun[0m $ git status --short',
  ' [38;2;120;220;120mM[0m src/theme.ts',
  ' [38;2;120;220;120mM[0m src/app/settings.tsx',
  '[38;2;120;220;180myou@mac[0m [38;2;130;170;255m~/code/muqun[0m $ ',
];

/** The Review tab: a diff, so a tab switch is unmistakable at a glance. */
const GIT_OUTPUT = [
  '[38;2;120;220;180myou@mac[0m [38;2;130;170;255m~/code/muqun[0m $ git diff --stat',
  ' src/lib/tab-swipe.ts            [38;2;120;220;120m| 118 ++++++++++++++[0m',
  ' src/hooks/use-tab-swipe.ts      [38;2;120;220;120m|  96 +++++++++++[0m',
  ' src/components/skia-terminal.ts [38;2;120;220;120m|   4 ++[0m[38;2;220;120;120m--[0m',
  ' 3 files changed, [38;2;120;220;120m214 insertions(+)[0m, [38;2;220;120;120m2 deletions(-)[0m',
  '[38;2;120;220;180myou@mac[0m [38;2;130;170;255m~/code/muqun[0m $ ',
];

/** The Logs tab: a tail, in a different cwd again. */
const TAIL_OUTPUT = [
  '[2m12:04:18[0m [38;2;120;220;180mINFO [0m muqun_gateway::sse client connected id=ios-7f2a',
  '[2m12:04:18[0m [38;2;120;220;180mINFO [0m muqun_gateway::panes subscribe session=default',
  '[2m12:04:21[0m [38;2;130;170;255mDEBUG[0m muqun_gateway::panes revision bump pane=pane-1 rev=482',
  '[2m12:04:23[0m [38;2;220;180;120mWARN [0m muqun_gateway::poll compensation tick ran long (168ms)',
  '[2m12:04:24[0m [38;2;130;170;255mDEBUG[0m muqun_gateway::panes revision bump pane=pane-1 rev=483',
  '[2m12:04:26[0m [38;2;120;220;180mINFO [0m muqun_gateway::uploads accepted 1 file (412 KB)',
];

let tick = 0;

function demoPaneRows(paneId: string, advance: boolean): string[] {
  if (advance) tick += 1;
  if (paneId === 'pane-assistant' && demoAssistant) {
    return [
      demoAssistant.prompt,
      '',
      demoAssistantStatus() === 'working'
        ? i18n._(msg`Reviewing the changes and checking the tests…`)
        : i18n._(msg`Review finished. The theme fallback has test coverage. No changes were made.`),
    ].flatMap((line) => line.split('\n'));
  }
  if (paneId === 'pane-lazygit')
    return [
      'lazygit · offline demo',
      'Branch: fix/settings',
      'Files                         Diff',
      ' M src/app/settings.tsx       + Unified settings entries',
      ' M src/components/composer.tsx',
      '',
      'Tab: next panel   Enter: open   ?: help   q: quit',
    ];
  if (paneId === 'pane-2') return NVIM_OUTPUT;
  if (paneId === 'pane-3') return ZSH_OUTPUT;
  if (paneId === 'pane-4') return GIT_OUTPUT;
  if (paneId === 'pane-5') return TAIL_OUTPUT;
  const spinner = ['·', '✢', '✳', '∗'][tick % 4];
  return buildDemoTerminalRows([...CLAUDE_OUTPUT, `\u001b[2m${spinner} Working…\u001b[0m`]);
}

/** A little life on each read, so demo mode does not look frozen. */
export function demoPaneOutput(paneId: string, lines: number): string {
  const stage = demoStagePaneOutput(paneId);
  if (stage !== undefined) return stage;
  return demoTerminalTail(demoPaneRows(paneId, true), lines);
}

/** A stable, disjoint page: historical reads do not advance the live spinner. */
export function demoPaneRange(
  paneId: string,
  start: number,
  end: number
): ReturnType<typeof demoTerminalRange> {
  return demoTerminalRange(demoPaneRows(paneId, false), start, end);
}

/**
 * The key row the demo's panes advertise.
 *
 * These `description`s become the caps' `accessibilityLabel` by way of
 * `terminalKeysFromGateway`, so they are read aloud and they have to be in the
 * user's language -- but they are deliberately *not* macro calls. They are
 * lookup keys into `terminalKeyDescription` in `src/i18n/labels.ts`, which is
 * keyed by the English text and already translated into all eight catalogs;
 * that is the same table, and the same plain-string convention, that the
 * offline fallback rows in `src/lib/terminal-keys.ts` use. So the wording here
 * is chosen to match an existing entry exactly ("Interrupt" became "Control C",
 * "Left" became "Left arrow") and the demo gets translated captions for free,
 * with no message ids of its own. Anything reworded away from a key in that
 * table silently falls back to English.
 *
 * The `label` caps stay as they are: a glyph is not language.
 */
const BASE_KEYS = [
  { label: '↵', key: 'enter', description: 'Enter' },
  { label: '⇧↵', key: 'shift+enter', description: 'Shift Enter, newline without sending' },
  { label: 'ESC', key: 'esc', description: 'Escape' },
];
const TAIL_KEYS = [
  { label: 'TAB', key: 'tab', description: 'Tab' },
  { label: '⌃C', key: 'ctrl+c', description: 'Control C' },
  { label: '⌫', key: 'backspace', description: 'Backspace' },
];
const NAV_KEYS = [
  { label: '←', key: 'left', description: 'Left arrow' },
  { label: '↓', key: 'down', description: 'Down arrow' },
  { label: '↑', key: 'up', description: 'Up arrow' },
  { label: '→', key: 'right', description: 'Right arrow' },
];

const CLAUDE_KEYS = [
  { label: '⇧TAB', key: 'shift+tab', description: 'Shift Tab, cycle mode' },
  { label: '⌃O', key: 'ctrl+o', description: 'Control O, expand' },
  { label: '⌃T', key: 'ctrl+t', description: 'Control T, toggle tasks' },
  { label: '⌃R', key: 'ctrl+r', description: 'Control R, transcript' },
];
const EDITOR_KEYS = [
  { label: '⌃W', key: 'ctrl+w', description: 'Control W, window prefix' },
  { label: '⌃D', key: 'ctrl+d', description: 'Control D, half page down' },
  { label: '⌃U', key: 'ctrl+u', description: 'Control U, half page up' },
];

/**
 * The demo pane's composer catalog: a short version of what the gateway reads
 * off a real Claude install, carrying one workspace-sourced entry so the source
 * tag can be seen offline, and both kinds of `args_hint` -- present and absent
 * -- so the hint's placeholder styling has something to draw.
 *
 * Six entries rather than the thirty-odd a real agent has. What the demo has to
 * show is that the panel opens, filters and inserts; a short list makes a flow's
 * assertions unambiguous and keeps the whole catalog one scroll away.
 *
 * Built per call rather than held in a `const` because the descriptions and the
 * argument hints are the sentences the panel actually shows. The `name`s are
 * not: `/clear` is what gets typed into the pane, so it is wire vocabulary and
 * stays English, as do `table`, `captured_from` and `source`.
 */
function claudeComposer() {
  return {
    version: 1,
    table: 'claude',
    captured_from: 'demo',
    file_mentions: true,
    slash_commands: [
      {
        name: '/clear',
        description: i18n._(msg`Start a new session with empty context`),
        args_hint: null,
        source: 'builtin',
      },
      {
        name: '/compact',
        description: i18n._(msg`Free up context by summarizing the conversation so far`),
        // A placeholder standing in for what the user would type, brackets and
        // all -- prose, not syntax, so it is translated like the sentence above.
        args_hint: i18n._(msg`[instructions]`),
        source: 'builtin',
      },
      {
        name: '/context',
        description: i18n._(msg`Visualise current context usage as a coloured grid`),
        args_hint: null,
        source: 'builtin',
      },
      {
        name: '/model',
        description: i18n._(msg`Set the AI model for Claude Code`),
        args_hint: i18n._(msg`[model]`),
        source: 'builtin',
      },
      {
        name: '/review',
        description: i18n._(msg`Review a GitHub pull request`),
        args_hint: i18n._(msg`[pr number]`),
        source: 'builtin',
      },
      {
        name: '/release-notes',
        description: i18n._(msg`Draft the notes for the next build`),
        args_hint: null,
        source: 'workspace',
      },
    ],
  };
}

/**
 * The same catalog under the shortcuts endpoint's older field names.
 *
 * Derived rather than written twice on purpose: a real gateway serves one table
 * through both surfaces, and a demo whose two answers disagreed would show the
 * list flickering from one to the other as the parts probe lands -- a bug the
 * app cannot have and the demo should not invent.
 */
function claudeCommands() {
  return claudeComposer().slash_commands.map((entry) => ({
    command: entry.name,
    description: entry.description,
    ...(entry.args_hint ? { argument_hint: entry.args_hint } : {}),
    source: entry.source,
  }));
}
/** The `command` strings are what nvim is sent; only the blurbs are read. */
function editorCommands() {
  return [
    { command: ':w', description: i18n._(msg`Write the file`), source: 'builtin' },
    { command: ':q', description: i18n._(msg`Quit`), source: 'builtin' },
    { command: ':wq', description: i18n._(msg`Write and quit`), source: 'builtin' },
  ];
}

export function demoShortcuts(paneId: string) {
  if (paneId === 'pane-lazygit')
    return {
      version: 8,
      profile: 'lazygit',
      configured: false,
      keys: [...BASE_KEYS, { label: 'q', key: 'q', description: 'Quit' }, ...NAV_KEYS],
      keyActions: [],
      commands: [],
    };
  if (paneId === 'pane-1') {
    return {
      version: 3,
      profile: 'claude',
      configured: false,
      keys: [...BASE_KEYS, ...CLAUDE_KEYS, ...TAIL_KEYS, ...NAV_KEYS],
      commands: claudeCommands(),
    };
  }
  if (paneId === 'pane-2') {
    return {
      version: 3,
      profile: 'editor',
      configured: false,
      keys: [...BASE_KEYS, ...EDITOR_KEYS, ...TAIL_KEYS, ...NAV_KEYS],
      commands: editorCommands(),
    };
  }
  return {
    version: 3,
    profile: 'shell',
    configured: false,
    keys: [...BASE_KEYS, ...TAIL_KEYS, ...NAV_KEYS],
    commands: [],
  };
}

/**
 * How long the demo pretends you were away, so "while you were away" can be
 * seen with no gateway and no waiting.
 *
 * Forty-seven minutes: comfortably past the fifteen-minute threshold, an
 * awkward enough number to read as a real absence rather than a round fixture,
 * and short enough that the card still says it in minutes.
 */
const DEMO_AWAY_MS = 47 * 60 * 1000;

/**
 * Handed out once per launch and never again.
 *
 * The digest is built from a real stored "last viewed" mark, and in the demo
 * that mark is always a few seconds old -- so without this the surface would be
 * unreachable offline, which is precisely what the demo exists to prevent. But
 * synthesizing the window on every visit would raise the same card every time
 * the server screen mounted, which is nagging rather than demonstrating. Once
 * per launch is the honest middle: a reviewer sees it, and a reviewer who then
 * taps around the demo for ten minutes is left alone.
 */
let demoAwayOffered = false;
/** The window handed out this launch, so the events can be laid out inside it. */
let demoAwayStartMs: number | null = null;

export function demoAwayWindowStart(nowMs: number = Date.now()): number | null {
  if (demoAwayOffered) return null;
  demoAwayOffered = true;
  demoAwayStartMs = nowMs - DEMO_AWAY_MS;
  return demoAwayStartMs;
}

/**
 * The status transitions the demo's agents made during that window: Claude
 * stopped to ask twice and then finished, the editor pane settled, and a third
 * agent is still going. Enough shape that the digest shows a finished row, a
 * "stopped to ask" count and a still-running row without being a wall.
 *
 * Returned in the ring's own wire shape -- `seq` and `unix_ms`, not `at` -- so
 * demo mode runs exactly the parser a real answer runs. Spaced forward from the
 * window this launch handed out, so the relative times on the card read like a
 * real afternoon rather than like a fixture.
 *
 * Takes no `since`: neither does the request. The ring answers with everything
 * it holds and the window is applied by `summariseAwayEvents`, so a demo that
 * filtered here would be testing a code path the real one does not have.
 */
export function demoAgentEvents(): Record<string, unknown> {
  const start = demoAwayStartMs ?? Date.now() - DEMO_AWAY_MS;
  const at = (minutesAfter: number) => start + minutesAfter * 60_000;
  const events = [
    { pane_id: 'pane-1', agent: 'claude', from: 'idle', to: 'working', unix_ms: at(2) },
    { pane_id: 'pane-3', agent: 'codex', from: 'idle', to: 'working', unix_ms: at(4) },
    { pane_id: 'pane-1', agent: 'claude', from: 'working', to: 'blocked', unix_ms: at(9) },
    { pane_id: 'pane-1', agent: 'claude', from: 'blocked', to: 'working', unix_ms: at(11) },
    { pane_id: 'pane-2', agent: 'nvim', from: 'idle', to: 'working', unix_ms: at(14) },
    { pane_id: 'pane-1', agent: 'claude', from: 'working', to: 'blocked', unix_ms: at(23) },
    { pane_id: 'pane-1', agent: 'claude', from: 'blocked', to: 'working', unix_ms: at(26) },
    { pane_id: 'pane-2', agent: 'nvim', from: 'working', to: 'idle', unix_ms: at(31) },
    { pane_id: 'pane-1', agent: 'claude', from: 'working', to: 'done', unix_ms: at(38) },
  ];
  return {
    session_id: SESSION_ID,
    events: events.map((event, index) => ({ seq: index + 1, ...event })),
    next_since: events.length,
    missed: false,
    capacity: 200,
  };
}

/**
 * Artifacts for the same fictional "add dark mode" task. One of each kind the
 * viewer knows, so the Artifacts list and every viewer branch can be seen
 * without a gateway -- including the "no preview" one.
 */
const DEMO_ASSET_TEXT: Record<string, string> = {
  'as-demo-report': [
    '# Dark mode — change summary',
    '',
    'Wired a `ColorMode` union through the theme resolver and added a toggle to',
    'Settings. The system option follows the device. Contrast stays above',
    '$L = \\frac{Y_1 + 0.05}{Y_2 + 0.05} \\geq 4.5$ in both modes:',
    '',
    '$$\\int_0^1 x^2 \\, dx = \\tfrac{1}{3}$$',
    '',
    '## Files touched',
    '',
    '| file | change |',
    '| --- | --- |',
    '| `src/theme.ts` | resolver takes a mode |',
    '| `src/app/settings.tsx` | new toggle row |',
    '',
    '## Checks',
    '',
    '- [x] Type check',
    '- [x] 24 tests',
    '- [ ] Screenshot review',
    '',
    '> Onboarding still hardcodes the light palette — worth a follow-up.',
  ].join('\n'),
  'as-demo-diff': [
    'diff --git a/src/theme.ts b/src/theme.ts',
    '@@ -9,6 +9,9 @@',
    '-  return "light";',
    '+  return mode === "system" ? systemMode() : mode;',
  ].join('\n'),
  'as-demo-coverage': [
    '{',
    '  "statements": 91.4,',
    '  "branches": 84.2,',
    '  "functions": 93.0,',
    '  "lines": 91.8',
    '}',
  ].join('\n'),
};

/**
 * The three files the demo carries so that a viewer which no longer refuses
 * anything can be seen not refusing it.
 *
 * The two that have contents are built in `demo-large-files`, which holds the
 * builders and the reason they are builders. The third has no contents at all:
 * its size is the whole fixture, because the viewer refuses it before asking.
 */
/** Minutes ago, so the list always reads as "just happened". */
const DEMO_ASSET_AGE_MINUTES: Record<string, number> = {
  'as-demo-report': 2,
  'as-demo-shot': 11,
  'as-demo-diff': 26,
  'as-demo-coverage': 74,
  'as-demo-spec': 1_500,
  'as-demo-changelog': 1_800,
  'as-demo-bundle': 2_100,
  'as-demo-session-log': 2_400,
};

function demoAssetModifiedAt(id: string): number {
  return Date.now() - (DEMO_ASSET_AGE_MINUTES[id] ?? 0) * 60_000;
}

export function demoSessionAssets(): SessionAsset[] {
  const origin = { session_id: SESSION_ID, pane_id: 'pane-1', workspace_id: 'ws-1' };
  return [
    {
      id: 'as-demo-uploaded-video',
      path: `/demo/muqun-gateway/uploads/${DEMO_UPLOADED_VIDEO_NAME}`,
      name: DEMO_UPLOADED_VIDEO_NAME,
      kind: 'video',
      mime: 'video/mp4',
      size: 94150,
      modified_unix_ms: Date.now(),
      previewable: true,
      ...origin,
    },
    {
      id: 'as-demo-video',
      path: '~/code/muqun/out/sample-video.mp4',
      name: 'sample-video.mp4',
      kind: 'video',
      mime: 'video/mp4',
      size: 94150,
      modified_unix_ms: Date.now(),
      previewable: true,
      ...origin,
    },
    {
      id: 'as-demo-audio',
      path: '~/code/muqun/out/sample-tone.wav',
      name: 'sample-tone.wav',
      kind: 'audio',
      mime: 'audio/wav',
      size: 256_044,
      modified_unix_ms: demoAssetModifiedAt('as-demo-audio'),
      origin,
      previewable: true,
    },
    {
      id: 'as-demo-report',
      path: '~/code/muqun/notes/dark-mode.md',
      name: 'dark-mode.md',
      kind: 'markdown',
      mime: 'text/markdown',
      size: DEMO_ASSET_TEXT['as-demo-report'].length,
      modified_unix_ms: demoAssetModifiedAt('as-demo-report'),
      origin,
      previewable: true,
    },
    {
      // The name, mime and size describe the file the fictional agent wrote.
      // The bytes behind it are `assets/images/demo-artifact-shot.webp`, a
      // 1.3 KB stand-in: the demo only needs a picture to appear in the row's
      // thumbnail and in the viewer, and the artifacts flow asserts this name.
      id: 'as-demo-shot',
      path: '~/code/muqun/out/settings-dark.png',
      name: 'settings-dark.png',
      kind: 'image',
      mime: 'image/png',
      size: 184_320,
      modified_unix_ms: demoAssetModifiedAt('as-demo-shot'),
      origin,
      previewable: true,
    },
    {
      id: 'as-demo-diff',
      path: '~/code/muqun/out/theme.diff',
      name: 'theme.diff',
      kind: 'text',
      mime: 'text/x-diff',
      size: DEMO_ASSET_TEXT['as-demo-diff'].length,
      modified_unix_ms: demoAssetModifiedAt('as-demo-diff'),
      origin,
      previewable: true,
    },
    {
      id: 'as-demo-coverage',
      path: '~/code/muqun/out/coverage.json',
      name: 'coverage.json',
      kind: 'text',
      mime: 'application/json',
      size: DEMO_ASSET_TEXT['as-demo-coverage'].length,
      modified_unix_ms: demoAssetModifiedAt('as-demo-coverage'),
      origin,
      previewable: true,
    },
    {
      id: 'as-demo-spec',
      path: '~/code/muqun/docs/design-spec.pdf',
      name: 'design-spec.pdf',
      kind: 'pdf',
      mime: 'application/pdf',
      size: demoPdfBytes().length,
      modified_unix_ms: demoAssetModifiedAt('as-demo-spec'),
      origin,
      previewable: false,
    },
    {
      // Markdown well past what one native view was ever handed: the document
      // viewer cuts it on block boundaries and draws a cell at a time.
      id: 'as-demo-changelog',
      path: '~/code/muqun/CHANGELOG.md',
      name: 'CHANGELOG.md',
      kind: 'markdown',
      mime: 'text/markdown',
      size: demoAssetText('as-demo-changelog').length,
      modified_unix_ms: demoAssetModifiedAt('as-demo-changelog'),
      origin,
      previewable: true,
    },
    {
      // Code past the highlight ceiling: rows, numbered, and one line of six
      // thousand characters to pan along.
      id: 'as-demo-bundle',
      path: '~/code/muqun/dist/app.bundle.js',
      name: 'app.bundle.js',
      kind: 'text',
      mime: 'text/javascript',
      size: demoAssetText('as-demo-bundle').length,
      modified_unix_ms: demoAssetModifiedAt('as-demo-bundle'),
      origin,
      previewable: true,
    },
    {
      // The one file that is still refused, and the only reason the refusal has
      // a screen left to appear on. Nothing generates its bytes: the size is the
      // whole fixture, because the viewer never asks for the rest.
      id: 'as-demo-session-log',
      path: '~/code/muqun/out/session.log',
      name: 'session.log',
      kind: 'text',
      mime: 'text/plain',
      size: DEMO_REFUSED_LOG_BYTES,
      modified_unix_ms: demoAssetModifiedAt('as-demo-session-log'),
      origin,
      previewable: true,
    },
    {
      id: 'as-demo-theme',
      path: '~/code/muqun/out/muqun.muqun-theme.json',
      name: 'muqun.muqun-theme.json',
      kind: 'text',
      mime: 'application/json',
      size: new TextEncoder().encode(demoAssetText('as-demo-theme')).length,
      modified_unix_ms: demoAssetModifiedAt('as-demo-theme'),
      origin,
      previewable: true,
    },
  ];
}

/**
 * The same fictional task as the transcript above, but as the gateway's
 * normalized content model rather than as terminal output.
 *
 * Every part type the app renders appears here, plus one -- `future-thing` --
 * that it deliberately does not know. That last entry is the demo's proof of
 * the model's central rule: a client meets an unfamiliar type by showing its
 * `fallback_text`, so a gateway that learns a new part type never blanks a
 * screen on a phone that has not been updated yet.
 *
 * Returned raw, in wire shape, so demo mode exercises the real envelope parser
 * instead of a hand-built object that could drift away from the contract.
 */
export function demoPaneParts(paneId: string): Record<string, unknown> {
  const capabilities = {
    parts: paneId === 'pane-1',
    assets: true,
    image_upload: true,
    composer: true,
  };
  if (paneId !== 'pane-1') {
    // No composer descriptor at all, the way the gateway answers for a pane it
    // has no command table for -- which is what makes `@` an ordinary character
    // in the editor pane, and gives the demo both sides of the capability gate.
    return {
      schema_version: '1.3.0',
      capabilities,
      data: { parts: [], pane: { pane_id: paneId } },
    };
  }
  return {
    schema_version: '1.3.0',
    capabilities,
    data: {
      pane: { pane_id: paneId, agent: 'claude', parts: 'dictionary', composer: claudeComposer() },
      parts: [
        {
          type: 'prompt',
          text: 'add a dark mode toggle to Settings',
          range: { start: 0, end: 0 },
          fallback_text: '› add a dark mode toggle to Settings',
        },
        {
          type: 'text',
          markdown: [
            'I looked at how the theme is resolved and wired a toggle into the settings',
            'store. Two files changed, and `resolveMode` now takes the mode instead of',
            'assuming `light`. Contrast stays above $L = \\frac{Y_1 + 0.05}{Y_2 + 0.05} \\geq 4.5$:',
            '',
            '$$\\int_0^1 x^2 \\, dx = \\tfrac{1}{3}$$',
          ].join('\n'),
          range: { start: 2, end: 5 },
          fallback_text:
            'I looked at how the theme is resolved and wired a toggle into the settings store.',
        },
        {
          type: 'todo',
          items: [
            { text: 'Add a ColorMode union to the theme', done: true },
            { text: 'Resolve the system mode from the device', done: true },
            { text: 'Add the Settings toggle row', done: true },
            { text: 'Match the onboarding screen', done: false },
          ],
          range: { start: 7, end: 11 },
          fallback_text:
            '☒ Add a ColorMode union to the theme\n☒ Resolve the system mode from the device\n☒ Add the Settings toggle row\n☐ Match the onboarding screen',
        },
        {
          type: 'tool-block',
          tool: 'Read',
          input: 'src/theme.ts',
          result: ['   1  export type ColorMode = "system" | "light" | "dark";'],
          status: 'ok',
          truncated: false,
          range: { start: 13, end: 15 },
          fallback_text: '⏺ Read(src/theme.ts)\n  ⎿ read 42 lines',
        },
        {
          type: 'diff',
          file: 'src/theme.ts',
          hunks: [
            '@@ -9,6 +9,9 @@',
            ' export function resolveMode(mode: ColorMode) {',
            '-  return "light";',
            '+  return mode === "system" ? systemMode() : mode;',
            ' }',
          ],
          range: { start: 17, end: 22 },
          fallback_text:
            'Update(src/theme.ts)\n-  return "light";\n+  return mode === "system" ? systemMode() : mode;',
        },
        {
          type: 'table',
          rows: [
            ['mode', 'result'],
            ['system', 'follows the device setting'],
            ['light', 'always light'],
            ['dark', 'always dark'],
          ],
          range: { start: 24, end: 29 },
          fallback_text: 'mode | result\nsystem | follows the device setting',
        },
        {
          type: 'tool-block',
          tool: 'Bash',
          input: 'bun test src/theme',
          result: [
            'bun test v1.2.4',
            '',
            'src/theme.test.ts:',
            '✓ resolveMode returns the device mode for "system"',
            '✓ resolveMode returns the mode it was given',
            '',
            ' 24 pass',
            ' 0 fail',
          ],
          status: 'ok',
          truncated: true,
          range: { start: 31, end: 36 },
          fallback_text: '⏺ Bash(bun test src/theme)\n  ⎿ 24 pass, 0 fail',
        },
        {
          type: 'tool-block',
          tool: 'Bash',
          input: 'npx tsc --noEmit',
          result: [
            'src/app/onboarding.tsx(48,7): error TS2322: Type "light" is not assignable',
            '  to type ColorMode | undefined.',
          ],
          status: 'error',
          truncated: false,
          range: { start: 38, end: 41 },
          fallback_text: '⏺ Bash(npx tsc --noEmit)\n  ⎿ 1 error in src/app/onboarding.tsx',
        },
        {
          type: 'asset-ref',
          asset_id: 'as-demo-report',
          range: { start: 43, end: 43 },
          fallback_text: 'Wrote ~/code/muqun/notes/dark-mode.md',
        },
        {
          type: 'tool-block',
          tool: 'Edit',
          input: 'src/app/onboarding.tsx',
          result: [],
          status: 'running',
          truncated: false,
          range: { start: 45, end: 45 },
          fallback_text: '⏺ Edit(src/app/onboarding.tsx)',
        },
        {
          // No renderer for this type in this build, on purpose.
          type: 'future-thing',
          approval: { question: 'Apply the onboarding fix?', choices: ['yes', 'no'] },
          range: { start: 47, end: 48 },
          fallback_text: 'Apply the onboarding fix? (yes / no)',
        },
        {
          type: 'status',
          text: 'Working…',
          spinner: true,
          range: { start: 50, end: 50 },
          fallback_text: '✻ Working…',
        },
      ],
    },
  };
}

export function demoAssetText(assetId: string): string {
  if (assetId === 'as-demo-bundle') return demoBundleText();
  if (assetId === 'as-demo-changelog') return demoChangelogText();
  if (assetId === 'as-demo-theme') {
    const theme = createThemeStarter();
    theme.name = i18n._(msg`Theme`);
    return JSON.stringify(theme, null, 2);
  }
  return DEMO_ASSET_TEXT[assetId] ?? '';
}

/**
 * The demo image is a bundled asset, so opening it stays entirely offline --
 * demo mode never makes a request.
 *
 * `Image.resolveAssetSource` rather than `Asset.fromModule(...).uri`, because
 * Android release assets may be drawable resources rather than files. A
 * `file:///android_res/...` URI is not a filesystem path, and resource shrinking
 * may rename the packaged file independently of its resource-table entry.
 *
 * The resolver instead yields the bare drawable identifier
 * (`resourceIdentifierWithoutScale`), which `expo-image` resolves through
 * `Resources.getIdentifier` (`ResourceIdHelper.kt`) -- an entry name the
 * shrinker keeps even as it renames the file behind it. That is the same
 * detour `expo-asset`'s own `Asset.fx` transformer makes React Native's
 * `<Image source={require(...)}>` take for exactly this case.
 */
/** A quiet eight-second tone sequence for offline playback, with real WAV bytes. */
export function demoAudioBytes(assetId: string): Uint8Array | null {
  if (assetId === 'as-demo-spec') return demoPdfBytes();
  if (assetId === 'as-demo-video' || assetId === 'as-demo-uploaded-video')
    return Uint8Array.from(atob(DEMO_VIDEO_BASE64), (char) => char.charCodeAt(0));
  if (assetId !== 'as-demo-audio') return null;
  const rate = 16_000;
  const samples = rate * 8;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let index = 0; index < tag.length; index++) bytes[offset + index] = tag.charCodeAt(index);
  };
  writeTag(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  writeTag(8, 'WAVE');
  writeTag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let index = 0; index < samples; index++) {
    const time = index / rate;
    const beat = time % 2;
    const envelope = Math.max(0, Math.min(1, beat / 0.05, (1.5 - beat) / 0.15));
    const frequency = [261.63, 329.63, 392, 523.25][Math.floor(time / 2)];
    view.setInt16(
      44 + index * 2,
      Math.round(Math.sin(time * frequency * Math.PI * 2) * envelope * 2000),
      true
    );
  }
  return bytes;
}

export function demoAssetContentUri(assetId: string): string {
  if (assetId !== 'as-demo-shot') return '';
  // The `?.` is not belt-and-braces: React Native's `.d.ts` declares a
  // non-nullable return, but the implementation returns `null` for a module id
  // the asset registry does not know, and `assetImageSource` wants a string.
  return (
    Image.resolveAssetSource(require('../../assets/images/demo-artifact-shot.webp'))?.uri ?? ''
  );
}

export const demoSessionId = SESSION_ID;

export function demoHealth() {
  return {
    ok: true,
    gatewayVersion: 'demo',
    apiVersion: '1.1.0',
    apiMajor: 1,
    // Exactly what the demo can actually do offline, and nothing else. It is
    // tempting to list every capability a current gateway declares, but a
    // capability here is a promise the fixtures have to keep: `pane_approvals`
    // would put a banner on screen that no bundled answer can resolve. Spawning
    // is listed because `demoSpawnedAgent` really does hand back a pane the
    // demo session has; agent_events because the away fixture answers it, and
    // the two diff capabilities because `demoPaneContext`, `demoGitStatus` and
    // `demoGitDiff` answer all three routes -- including the paging one, which
    // is the whole reason the large fixture exists.
    capabilities: [
      'agent_events',
      AGENT_SPAWN_CAPABILITY,
      'agent_collaboration',
      PANE_CONTEXT_CAPABILITY,
      GIT_DIFF_CAPABILITY,
      'git_worktrees',
      'pane_lazygit',
      'pane_lazygit_worktree',
      'agent_audio_assets',
      PANE_CAPTURED_HISTORY_SEGMENTS_CAPABILITY,
    ],
    // The per-session capability list a current gateway answers with. The demo
    // session is a Herdr 0.9.0, so it carries collaboration; a demo that only
    // set the gateway-wide array would exercise the fallback path rather than
    // the one every real gateway now takes.
    backends: [
      {
        sessionId: SESSION_ID,
        kind: 'herdr',
        connected: true,
        version: '0.9.0',
        capabilities: ['agent_collaboration'],
      },
    ],
    serverId: DEMO_SERVER_ID,
    label: demoRecord.label,
    herdr: {
      connected: true,
      version: '0.9.0',
      protocol: 17,
      compatible: true,
      supportedProtocolMin: 17,
      supportedProtocolMax: null,
    },
  };
}

export function demoSessions() {
  return { sessions: [{ id: SESSION_ID, label: demoRecord.label }] };
}

export function demoWorkspaces(): GatewayEntity[] {
  return normalizeGatewayEntities(workspacesRaw, []);
}
export function demoTabs(): GatewayEntity[] {
  return normalizeGatewayEntities(tabsRaw(), []);
}
export function demoPanes(): GatewayEntity[] {
  const stage = demoStagePanes();
  if (stage) return normalizeGatewayEntities(stage, []);
  return normalizeGatewayEntities(
    [
      ...(demoLazygit
        ? [
            {
              id: 'pane-lazygit',
              pane_id: 'pane-lazygit',
              tab_id: 'tab-lazygit',
              workspace_id: 'ws-1',
              label: 'lazygit',
              foreground_command: 'lazygit',
              cwd: demoLazygitCwd,
            },
          ]
        : []),
      ...(demoAssistant
        ? [
            ...panesRaw,
            {
              id: 'pane-assistant',
              pane_id: 'pane-assistant',
              tab_id: 'tab-1',
              workspace_id: 'ws-1',
              label: i18n._(msg`Review assistant`),
              agent: demoAssistant.kind,
              agent_status: demoAssistantStatus(),
              cwd: '~/code/muqun',
            },
          ]
        : panesRaw),
    ],
    []
  );
}
export function demoAgents(): GatewayEntity[] {
  const stage = demoStagePanes();
  if (stage) return normalizeGatewayEntities(stage, []);
  return normalizeGatewayEntities(
    demoAssistant
      ? [
          ...agentsRaw,
          {
            id: 'pane-assistant',
            pane_id: 'pane-assistant',
            target: 'pane-assistant',
            instance_id: demoAssistant.instanceId,
            agent: demoAssistant.kind,
            label: i18n._(msg`Review assistant`),
            status: demoAssistantStatus(),
          },
        ]
      : agentsRaw,
    []
  );
}

/**
 * The agent catalog the New Task picker draws.
 *
 * Raw wire shape, so demo mode runs the real parser -- including the
 * `available: false` row, which is there on purpose: the picker has to show a
 * kind this host could not find on `PATH` as a hint rather than hide it, and a
 * demo where every option is identical never exercises that.
 */
export function demoAgentProfiles(): Record<string, unknown> {
  return {
    agents: [
      { kind: 'claude', command: 'claude', available: true, source: 'builtin' },
      { kind: 'codex', command: 'codex', available: true, source: 'builtin' },
      { kind: 'opencode', command: 'opencode', available: true, source: 'builtin' },
      { kind: 'gemini', command: 'gemini', available: false, source: 'builtin' },
    ],
    default_startup_timeout_ms: 30_000,
  };
}

/**
 * Where this session has worked lately. The two workspaces the demo panes sit
 * in, plus one the phone would otherwise have to type out, so the recent list
 * is visibly a shortcut rather than a mirror of what is already on screen.
 */
export function demoRecentCwds(): Record<string, unknown> {
  return {
    cwds: ['~/code/muqun', '~/code/muqun/src', '~/code/muqun-gateway'],
  };
}

/**
 * An assistant appears in subsequent agent/pane snapshots and moves from
 * working to ready. Leaving demo mode removes this transient fixture.
 */
export function demoSpawnedAgent(request: {
  agent: string;
  prompt?: string;
}): Record<string, unknown> {
  demoAssistant = {
    kind: request.agent,
    prompt: request.prompt ?? '',
    startedAt: Date.now(),
    instanceId: `demo-${Date.now()}-${Math.random()}`,
  };
  return {
    agent_started: true,
    prompt_submitted: Boolean(request.prompt),
    agent_instance_id: demoAssistant.instanceId,
    pane: {
      pane_id: 'pane-assistant',
      tab_id: 'tab-1',
      workspace_id: 'ws-1',
      agent: request.agent,
    },
  };
}

/**
 * A workspace for `@` mentions to search. Shallow files first, the way the
 * gateway's own empty-query answer is ordered, so the demo's first screen looks
 * like a real one.
 */
const DEMO_FILES: readonly { path: string; kind: string }[] = [
  { path: 'app.json', kind: 'text' },
  { path: 'package.json', kind: 'text' },
  { path: 'README.md', kind: 'markdown' },
  { path: 'tsconfig.json', kind: 'text' },
  { path: 'src/theme.ts', kind: 'text' },
  { path: 'src/app/settings.tsx', kind: 'text' },
  { path: 'src/app/onboarding.tsx', kind: 'text' },
  { path: 'src/components/toggle-row.tsx', kind: 'text' },
  { path: 'src/stores/app-settings.ts', kind: 'text' },
  { path: 'src/lib/color-mode.ts', kind: 'text' },
  { path: 'docs/theming.md', kind: 'markdown' },
  { path: 'docs/architecture.md', kind: 'markdown' },
  { path: 'assets/icon.png', kind: 'image' },
  { path: 'assets/splash.png', kind: 'image' },
];

/**
 * The demo's answer to the file-search endpoint, in wire shape so demo mode runs
 * the same envelope parser the gateway's answer does.
 *
 * The ranking is a plain subsequence match with the name weighted over the
 * directories above it -- a small echo of what the gateway does properly, which
 * is enough for the demo to behave like the real thing while typing.
 */
export function demoPaneFiles(
  paneId: string,
  query: string,
  limit: number
): Record<string, unknown> {
  const capped = Math.max(1, Math.min(50, Math.round(limit)));
  // Same fence as the real endpoint: a pane the gateway has no workspace for
  // answers with an empty list and a null root rather than with an error.
  const searchable = paneId === 'pane-1';
  const needle = query.trim().toLowerCase();

  const matches = !searchable
    ? []
    : DEMO_FILES.map((file, index) => {
        const name = file.path.slice(file.path.lastIndexOf('/') + 1);
        if (!needle) return { file, name, score: -index };
        const inName = name.toLowerCase().indexOf(needle);
        const inPath = file.path.toLowerCase().indexOf(needle);
        if (inName < 0 && inPath < 0) return null;
        return { file, name, score: (inName >= 0 ? 100 - inName : 0) + (inPath >= 0 ? 10 : 0) };
      })
        .filter(
          (entry): entry is { file: (typeof DEMO_FILES)[number]; name: string; score: number } =>
            entry !== null
        )
        .sort((a, b) => b.score - a.score || a.file.path.length - b.file.path.length)
        .slice(0, capped);

  return {
    schema_version: '1.3.0',
    capabilities: { parts: true, assets: true, image_upload: true, composer: true },
    data: {
      session_id: SESSION_ID,
      pane_id: paneId,
      query: needle,
      limit: capped,
      root: searchable ? '/Users/demo/projects/aurora' : null,
      files: matches.map((entry) => ({
        path: entry.file.path,
        name: entry.name,
        kind: entry.file.kind,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// The diff viewer
// ---------------------------------------------------------------------------

/**
 * The demo's checkout: one branch, one repository, and the pane that is working
 * in it.
 *
 * Only `pane-1` is in a repository. That is not an oversight -- the entry point
 * is gated on the pane's own context saying `git` is non-null, so a demo where
 * every pane answered the same way would never exercise the gate that keeps the
 * icon off an `nvim` pane in a directory nobody has checked out.
 *
 * Nothing here is translated, and that is the one exception to the rule at the
 * top of this file. A branch name, a path and a line of TypeScript are not
 * prose: `git` would hand back exactly these bytes in any language, and a
 * localized diff would be a lie about what the tool does.
 */
const DEMO_GIT_PANE = 'pane-1';

const DEMO_GIT_REPO = {
  toplevel: '/Users/demo/code/muqun',
  branch: 'feat/git-diff',
  upstream: 'origin/main',
  ahead: 2,
  behind: 0,
  detached: false,
  head: '70c8c85',
};

/**
 * The changed files, in the order `git status --porcelain=v2` reports them.
 *
 * Deliberately mixed: a modification, a new file, a deletion, a rename, a
 * binary, an untracked file and one very large change. Every row in the sheet
 * has a fixture behind it, including the ones that draw a note instead of a
 * patch.
 */
const DEMO_GIT_FILES = [
  {
    path: 'src/components/git-diff-view.tsx',
    old_path: null,
    status: 'modified',
    staged: false,
    unstaged: true,
    binary: false,
    added: 34,
    removed: 8,
  },
  {
    path: 'src/lib/git-diff.ts',
    old_path: null,
    status: 'added',
    staged: true,
    unstaged: false,
    binary: false,
    added: 12,
    removed: 0,
  },
  {
    path: 'src/lib/demo-terminal-history.ts',
    old_path: null,
    status: 'modified',
    staged: false,
    unstaged: true,
    binary: false,
    added: 2790,
    removed: 2790,
  },
  {
    path: 'docs/git-diff-viewer.md',
    old_path: 'docs/diffs.md',
    status: 'renamed',
    staged: true,
    unstaged: true,
    binary: false,
    added: 6,
    removed: 2,
  },
  {
    path: 'src/lib/legacy-diff.ts',
    old_path: null,
    status: 'deleted',
    staged: false,
    unstaged: true,
    binary: false,
    added: 0,
    removed: 5,
  },
  {
    path: 'assets/screenshots/changes.png',
    old_path: null,
    status: 'modified',
    staged: false,
    unstaged: true,
    binary: true,
    added: null,
    removed: null,
  },
  {
    path: 'scratch/notes.md',
    old_path: null,
    status: 'untracked',
    staged: false,
    unstaged: true,
    binary: false,
    added: 4,
    removed: 0,
  },
];

/** The small patches, written out as `git` would print them. */
const DEMO_GIT_PATCHES: Record<string, string[]> = {
  'src/components/git-diff-view.tsx': [
    'diff --git a/src/components/git-diff-view.tsx b/src/components/git-diff-view.tsx',
    'index 3f8a1c2..9d41b07 100644',
    '--- a/src/components/git-diff-view.tsx',
    '+++ b/src/components/git-diff-view.tsx',
    '@@ -18,7 +18,9 @@ export function GitDiffView({ sessionId, paneId }: Props) {',
    '   const { t } = useLingui();',
    '   const theme = useThemeTokens();',
    '-  const [rows, setRows] = useState<GitDiffRow[]>([]);',
    '+  const [status, setStatus] = useState<GitStatus | null>(null);',
    '+  const [expanded, setExpanded] = useState<string[]>([]);',
    '+  const pages = useRef(new Map<string, GitFilePatchState>());',
    '   const inFlight = useRef<AbortController | null>(null);',
    ' ',
    '@@ -44,6 +46,7 @@ export function GitDiffView({ sessionId, paneId }: Props) {',
    '   return (',
    '     <LegendList',
    '       data={rows}',
    '+      recycleItems',
    '       keyExtractor={keyOfRow}',
    '       getItemType={rowTypeOf}',
    '     />',
  ],
  'src/lib/git-diff.ts': [
    'diff --git a/src/lib/git-diff.ts b/src/lib/git-diff.ts',
    'new file mode 100644',
    'index 0000000..1a2b3c4',
    '--- /dev/null',
    '+++ b/src/lib/git-diff.ts',
    '@@ -0,0 +1,6 @@',
    "+export const GIT_DIFF_CAPABILITY = 'git_diff';",
    '+',
    '+export function gatewaySupportsGitDiff(capabilities?: readonly string[] | null) {',
    '+  return Array.isArray(capabilities) && capabilities.includes(GIT_DIFF_CAPABILITY);',
    '+}',
    '+',
  ],
  'docs/git-diff-viewer.md': [
    'diff --git a/docs/diffs.md b/docs/git-diff-viewer.md',
    'similarity index 82%',
    'rename from docs/diffs.md',
    'rename to docs/git-diff-viewer.md',
    'index 55c0d19..77ae3b1 100644',
    '--- a/docs/diffs.md',
    '+++ b/docs/git-diff-viewer.md',
    '@@ -1,5 +1,7 @@',
    '-# Diffs',
    '+# A git diff viewer for a pane',
    ' ',
    '-The gateway could run git.',
    '+**The Gateway runs `git`, the App renders rows.** A pane whose working',
    '+directory is a checkout gets one more icon beside the keyboard controls.',
    '+It opens a full-height sheet listing the changed files.',
    ' ',
    ' ## Where the diff comes from',
  ],
  'src/lib/legacy-diff.ts': [
    'diff --git a/src/lib/legacy-diff.ts b/src/lib/legacy-diff.ts',
    'deleted file mode 100644',
    'index 6fd2e10..0000000',
    '--- a/src/lib/legacy-diff.ts',
    '+++ /dev/null',
    '@@ -1,5 +0,0 @@',
    '-// Superseded by src/lib/git-diff.ts.',
    '-export function splitPatch(patch: string) {',
    '-  return patch.split(/^@@/m);',
    '-}',
    '-',
  ],
  'assets/screenshots/changes.png': [
    'diff --git a/assets/screenshots/changes.png b/assets/screenshots/changes.png',
    'index a1b2c3d..e4f5a6b 100644',
    'Binary files a/assets/screenshots/changes.png and b/assets/screenshots/changes.png differ',
  ],
  'scratch/notes.md': [
    'diff --git a/scratch/notes.md b/scratch/notes.md',
    'new file mode 100644',
    'index 0000000..9c8b7a6',
    '--- /dev/null',
    '+++ b/scratch/notes.md',
    '@@ -0,0 +1,4 @@',
    '+- one outer horizontal scroller, never one per row',
    '+- fixed row heights, so the list never re-measures',
    '+- the raw patch is dropped as soon as it is parsed',
    '+- refresh is a tap, never a surprise',
    '\\ No newline at end of file',
  ],
};

/** Where the big file's patch is cached once it has been generated. */
let demoLargePatchLines: string[] | null = null;

/**
 * One deliberately enormous patch, about six thousand lines of it.
 *
 * Built rather than written out, and built lazily: it exists so the paging
 * path, the "show more" row and the scroll budget are exercised offline, and a
 * six-thousand-line string literal in the bundle would cost every launch of the
 * app to serve one fixture. Generated on first request and kept, so a refresh
 * of the sheet is answered from memory.
 *
 * Sixty-two hunks of fifty-one lines each. The hunk count is what matters: the
 * gateway cuts a page at a hunk boundary, so a fixture with one huge hunk would
 * page in exactly one step and prove nothing.
 */
function demoLargePatch(): string[] {
  if (demoLargePatchLines) return demoLargePatchLines;
  const lines: string[] = [
    'diff --git a/src/lib/demo-terminal-history.ts b/src/lib/demo-terminal-history.ts',
    'index 9f1c0a2..4b7e551 100644',
    '--- a/src/lib/demo-terminal-history.ts',
    '+++ b/src/lib/demo-terminal-history.ts',
  ];
  for (let hunk = 0; hunk < 62; hunk += 1) {
    const start = hunk * 120 + 1;
    lines.push(`@@ -${start},51 +${start},51 @@ function frame${hunk}(): TerminalRow[] {`);
    lines.push('   const rows: TerminalRow[] = [];');
    lines.push(`   const seed = ${hunk * 7919};`);
    lines.push(`   // frame ${hunk}`);
    for (let row = 0; row < 45; row += 1) {
      lines.push(`-  rows.push(row(seed + ${row}, 'legacy', ${row % 8}));`);
    }
    for (let row = 0; row < 45; row += 1) {
      lines.push(`+  rows.push(row(seed + ${row}, 'replayed', ${(row % 8) + 1}));`);
    }
    lines.push('   return rows;');
    lines.push(' }');
    lines.push(' ');
  }
  demoLargePatchLines = lines;
  return lines;
}

function demoPatchLines(path: string): string[] {
  if (path === 'src/lib/demo-terminal-history.ts') return demoLargePatch();
  return DEMO_GIT_PATCHES[path] ?? [''];
}

/**
 * Where a page may stop, by the gateway's own rule.
 *
 * A page is cut at the last hunk boundary inside it -- but only if that
 * boundary lies past the middle of the page. A single hunk longer than the page
 * is cut raw instead, because backing up to the previous boundary would send a
 * page that made almost no progress. The fixture has to follow the same rule or
 * the demo would exercise a parser path the wire never produces, and miss the
 * one it does.
 */
const DEMO_DIFF_PAGE_LINES = 240;

function demoPageEnd(lines: string[], from: number, count: number): number {
  const end = Math.min(lines.length, from + count);
  if (end >= lines.length) return lines.length;
  const middle = from + Math.floor(count / 2);
  let snapped = -1;
  for (let index = from + 1; index <= end; index += 1) {
    const line = lines[index];
    if (line.startsWith('@@') || line.startsWith('diff --git ')) snapped = index;
  }
  return snapped > middle ? snapped : end;
}

function demoContentEnvelope(data: Record<string, unknown>): Record<string, unknown> {
  return {
    schema_version: '1.5.0',
    capabilities: { parts: true, assets: true, pane_context: true, git_diff: true },
    data,
  };
}

/**
 * `GET …/panes/{pane_id}/context`, as the demo answers it.
 *
 * The badge's whole source: `changed_files` here is what the toolbar shows, so
 * the icon can carry a count without the file list ever being asked for.
 */
export function demoPaneContext(paneId: string): Record<string, unknown> {
  const inRepo = paneId === DEMO_GIT_PANE;
  return demoContentEnvelope({
    session_id: SESSION_ID,
    pane_id: paneId,
    cwd: inRepo ? '/Users/demo/code/muqun' : null,
    cwd_in_fence: inRepo,
    git: inRepo ? { ...DEMO_GIT_REPO, changed_files: DEMO_GIT_FILES.length } : null,
    agent: inRepo
      ? { kind: 'claude', status: 'working', foreground_command: 'claude', profile: true }
      : null,
  });
}

const DEMO_LINKED_WORKTREE = '/Users/demo/code/muqun-worktrees/linked-checkout';

export function demoGitWorktrees(paneId: string): Record<string, unknown> {
  return demoContentEnvelope({
    current: paneId === DEMO_GIT_PANE ? DEMO_GIT_REPO.toplevel : null,
    worktrees:
      paneId === DEMO_GIT_PANE
        ? [
            {
              path: DEMO_GIT_REPO.toplevel,
              branch: DEMO_GIT_REPO.branch,
              head: DEMO_GIT_REPO.head,
              detached: false,
            },
            {
              path: DEMO_LINKED_WORKTREE,
              branch: 'feat/linked-checkout',
              head: DEMO_GIT_REPO.head,
              detached: false,
            },
          ]
        : [],
  });
}

/** `GET …/panes/{pane_id}/git/status`. */
export function demoGitStatus(paneId: string, worktree?: string): Record<string, unknown> {
  const inRepo = paneId === DEMO_GIT_PANE;
  if (inRepo && worktree === DEMO_LINKED_WORKTREE) {
    return demoContentEnvelope({
      repo: {
        ...DEMO_GIT_REPO,
        toplevel: worktree,
        branch: 'feat/linked-checkout',
        changed_files: 1,
      },
      truncated: false,
      files: [
        {
          path: 'linked-worktree.txt',
          status: 'untracked',
          staged: false,
          unstaged: true,
          binary: false,
          added: 1,
          removed: 0,
        },
      ],
    });
  }
  return demoContentEnvelope({
    session_id: SESSION_ID,
    pane_id: paneId,
    repo: inRepo ? { ...DEMO_GIT_REPO, changed_files: DEMO_GIT_FILES.length } : null,
    truncated: false,
    files: inRepo ? DEMO_GIT_FILES : [],
  });
}

/** `GET …/panes/{pane_id}/git/diff`, paged exactly as the route pages. */
export function demoGitDiff(
  paneId: string,
  path: string,
  from: number,
  lines: number,
  worktree?: string
): Record<string, unknown> {
  if (
    paneId === DEMO_GIT_PANE &&
    worktree === DEMO_LINKED_WORKTREE &&
    path === 'linked-worktree.txt'
  ) {
    return demoContentEnvelope({
      path,
      binary: false,
      from: 0,
      end: 5,
      total_lines: 5,
      truncated: false,
      patch:
        'diff --git a/linked-worktree.txt b/linked-worktree.txt\n--- /dev/null\n+++ b/linked-worktree.txt\n@@ -0,0 +1 @@\n+Written in the linked checkout.\n',
    });
  }
  if (paneId !== DEMO_GIT_PANE) {
    return demoContentEnvelope({
      session_id: SESSION_ID,
      pane_id: paneId,
      path,
      binary: false,
      from: 0,
      end: 0,
      total_lines: 0,
      truncated: false,
      patch: '',
    });
  }

  const all = demoPatchLines(path);
  const start = Math.max(0, Math.min(from, all.length));
  // The demo pages shorter than the Gateway's 4000 lines. A page is allowed to
  // end early -- the Gateway cuts on hunk boundaries -- so the App handles it,
  // and it is what makes the "show more" row reachable by a bounded scroll in
  // the offline suite: agent-device cannot see the edge of a recycled list.
  const end = demoPageEnd(all, start, Math.max(1, Math.min(lines, DEMO_DIFF_PAGE_LINES)));
  return demoContentEnvelope({
    session_id: SESSION_ID,
    pane_id: paneId,
    path,
    binary: path.endsWith('.png'),
    from: start,
    end,
    total_lines: all.length,
    truncated: end < all.length,
    // Every line is newline-terminated, as git writes them.
    patch: end > start ? `${all.slice(start, end).join('\n')}\n` : '',
  });
}

/** Lazy tool-group expansion fallback for Demo Mode snapshots. */
export function demoAgentTimelineGroup(asid: string, groupId: string): AgentTimelineGroup | null {
  const snapshot =
    demoSessionRecoverySnapshot(asid) ??
    (asid === DEMO_COMPACTION_ASID ? demoCompactionSnapshot() : null) ??
    demoCompactionLogsSnapshot(asid) ??
    demoNotificationSnapshot(asid) ??
    demoNativePreviewSnapshot(asid) ??
    demoAgentSessionSnapshot(asid);
  if (!snapshot) return null;
  const firstId = groupId.startsWith('grp_') ? groupId.slice(4) : groupId;
  const start = snapshot.timeline.findIndex((item) => item.id === firstId || item.id === groupId);
  if (start < 0) return null;
  const first = snapshot.timeline[start]!;
  if (first.part.type === 'tool_group') {
    return {
      group_id: groupId,
      items: first.part.single_item ? [first.part.single_item] : (first.part.surfaced ?? []),
    };
  }
  const items: TimelineItem[] = [];
  for (let i = start; i < snapshot.timeline.length; i++) {
    const candidate = snapshot.timeline[i]!;
    if (
      candidate.role === 'user' ||
      candidate.part.type === 'text' ||
      candidate.part.type === 'compaction' ||
      candidate.part.type === 'status'
    )
      break;
    items.push(candidate);
  }
  return { group_id: groupId, items };
}
