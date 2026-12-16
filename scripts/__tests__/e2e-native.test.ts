import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  NativeRunner,
  androidDeviceKind,
  withinScrollViewport,
  appViewport,
  exactSelectorMatches,
  NativeCommandError,
  deviceFlags,
  decodeReply,
  interpolate,
  junit,
  matches,
  requirePass,
  selectFlows,
  snapshotNodes,
  tokenize,
  validateTarget,
  isNotificationFixtureCommand,
  runWithCleanup,
  restoreAndroidIme,
  type Suite,
} from '../e2e-native';

const suite: Suite = {
  version: 1,
  flows: [
    { name: 'tour', program: 'tour', tags: ['full', 'smoke'], platforms: ['ios', 'android'] },
    { name: 'capture', program: 'capture', tags: ['capture'], platforms: ['ios'] },
    { name: 'held', program: 'held', tags: ['full'], platforms: ['ios'], disabled: 'not shipped' },
  ],
  programs: {},
};
const node = { index: 1, ref: 'e2', label: 'Done', rect: { x: 0, y: 0, width: 20, height: 20 } };

describe('native CLI device profile selection', () => {
  async function withCli(
    check: (run: (args: string[]) => ReturnType<typeof spawnSync>, reports: string) => Promise<void>
  ) {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-native-profile-'));
    const reports = path.join(directory, 'reports');
    try {
      await writeFile(
        path.join(directory, 'xcrun'),
        '#!/bin/sh\nprintf \'%s\\n\' \'{"devices":{"runtime":[{"udid":"duo-qa","name":"iPhone Duo QA"}]}}\'\n',
        { mode: 0o755 }
      );
      const binary = path.join(directory, 'agent-device');
      await writeFile(
        binary,
        '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 0.21.35; exit 0; fi\necho "test transport refuses device commands" >&2\nexit 78\n',
        { mode: 0o755 }
      );
      const run = (args: string[]) =>
        spawnSync(
          process.execPath,
          [
            fileURLToPath(new URL('../e2e-native-cli.ts', import.meta.url)),
            '--device',
            'duo-qa',
            '--platform',
            'ios',
            ...args,
          ],
          {
            encoding: 'utf8',
            timeout: 10000,
            env: {
              ...process.env,
              PATH: `${directory}${path.delimiter}${process.env.PATH ?? ''}`,
              AGENT_DEVICE_BIN: binary,
              E2E_REPORT_DIR: reports,
            },
          }
        );
      await check(run, reports);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  test('an explicit wide profile survives iPhone Duo identity discovery', async () => {
    await withCli(async (run) => {
      const result = run(['--flow', 'home-stage-progress', '--env', 'DEVICE_KIND=ipad']);
      expect(result.status).toBe(1);
      expect(result.stderr?.toString()).toContain('does not run on ipad');
      expect(result.stdout?.toString()).not.toContain('home-stage-progress on');
    });
  }, 15000);

  test('profile overrides are validated before device discovery', async () => {
    await withCli(async (run) => {
      for (const [profile, message] of [
        ['unknown', 'DEVICE_KIND must be one of'],
        ['android-tablet', 'does not match platform ios'],
      ]) {
        const result = run(['--flow', 'simulator', '--env', `DEVICE_KIND=${profile}`]);
        expect(result.status).toBe(1);
        expect(result.stderr?.toString()).toContain(message);
        expect(result.stdout?.toString()).not.toContain('e2e: agent-device');
      }
    });
  }, 15000);

  test('reports retain the hardware identity beside the selected layout profile', async () => {
    await withCli(async (run, reports) => {
      run(['--flow', 'simulator', '--env', 'DEVICE_KIND=ipad']);
      const [report] = (await readdir(reports)).filter((entry) => entry.startsWith('simulator-'));
      const tooling = JSON.parse(
        await readFile(path.join(reports, report, 'tooling.json'), 'utf8')
      );
      expect(tooling).toMatchObject({
        platform: 'ios',
        device: 'duo-qa',
        deviceName: 'iPhone Duo QA',
        deviceKind: 'ipad',
        deviceKindOverridden: true,
      });
    });
  }, 15000);

  test('without an override the existing model-based profile stays in effect', async () => {
    await withCli(async (run, reports) => {
      run(['--flow', 'simulator']);
      const [report] = (await readdir(reports)).filter((entry) => entry.startsWith('simulator-'));
      const tooling = JSON.parse(
        await readFile(path.join(reports, report, 'tooling.json'), 'utf8')
      );
      expect(tooling).toMatchObject({
        deviceName: 'iPhone Duo QA',
        deviceKind: 'iphone',
        deviceKindOverridden: false,
      });
    });
  }, 15000);
});

// Sanitized UIKit/private-AX capture geometry, including the flattened header.
function coverSheetCapture(subagent: boolean, flat = false) {
  type CaptureNode = Parameters<typeof withinScrollViewport>[0] & {
    rect: { x: number; y: number; width: number; height: number };
  };
  const record = (
    index: number,
    parentIndex: number,
    kind: string,
    rect: CaptureNode['rect'],
    extra: Partial<CaptureNode> = {}
  ): CaptureNode => ({
    index,
    parentIndex,
    ref: `e${index + 1}`,
    kind,
    rect,
    ...extra,
  });
  const sheetRect = { x: 8, y: 8, width: 450, height: 670 };
  const scrollY = subagent ? 139.6666717529297 : 72.66666412353516;
  const scrollRect = { x: 8, y: scrollY, width: 382, height: 678 - scrollY };
  const parent = flat ? 0 : 6;
  const nodes = [
    record(0, -1, 'application', { x: 0, y: 0, width: 466, height: 678 }),
    record(
      5,
      flat ? 0 : 4,
      'button',
      { x: 183, y: 4, width: 100, height: 24 },
      { label: 'Sheet Grabber' }
    ),
    record(7, parent, 'other', sheetRect, {
      identifier: subagent ? 'agent-subagent-detail-sheet' : 'agent-session-tree-sheet',
    }),
    record(
      8,
      parent,
      'text',
      { x: 28, y: 20, width: subagent ? 284 : 342, height: 23.666667938232422 },
      { label: subagent ? 'Subagent' : 'Session tree' }
    ),
    record(
      9,
      parent,
      'text',
      { x: 28, y: 47.66666603088379, width: subagent ? 284 : 342, height: 17 },
      { label: 'Session caption' }
    ),
    record(10, parent, 'other', scrollRect),
    record(11, 10, 'scroll-area', scrollRect, {
      type: 'ScrollView',
      role: flat ? 'RCTEnhancedScrollView' : undefined,
    }),
  ];
  if (!flat)
    nodes.splice(
      1,
      0,
      record(4, 2, 'other', sheetRect, { label: 'Sheet Grabber' }),
      record(6, 4, 'other', sheetRect)
    );
  if (subagent)
    nodes.push(
      record(
        12,
        parent,
        'button',
        { x: 326, y: 20.333333333333336, width: 44, height: 44 },
        { identifier: 'agent-subagent-detail-refresh' }
      ),
      ...[72.66666412353516, 93.66666412353516, 114.66666412353516].map((y, offset) =>
        record(
          13 + offset,
          parent,
          'text',
          { x: 28, y, width: 342, height: 17 },
          { label: 'Session metadata' }
        )
      )
    );
  return {
    name: flat ? 'flattened subagent' : subagent ? 'UIKit subagent' : 'UIKit tree',
    x: 233,
    y: subagent ? 138 : 71,
    nodes,
  };
}

// Git's SheetScene predates the -sheet naming convention. Its first scroller
// is the horizontal checkout switcher, with observed padding above it.
function gitSheetCapture(duo: boolean) {
  const capture = coverSheetCapture(false, true);
  const offset = duo ? 0 : 54;
  const left = duo ? 28 : 20;
  for (const node of capture.nodes) {
    if (node.index === 0)
      node.rect = { x: 0, y: 0, width: duo ? 466 : 402, height: duo ? 678 : 874 };
    if (node.index === 5) node.rect = { x: duo ? 183 : 151, y: 4 + offset, width: 100, height: 24 };
    if (node.index === 7) {
      node.identifier = 'git-diff-view';
      node.rect = duo
        ? { x: 8, y: 8, width: 450, height: 670 }
        : { x: 0, y: 62, width: 402, height: 812 };
    }
    if (node.index === 8 || node.index === 9) {
      node.rect.x = left;
      node.rect.y += offset;
      node.rect.width = duo ? 236 : 256;
    }
    if (node.index === 10 || node.index === 11) {
      node.rect = { x: left, y: 93.66666412353516 + offset, width: duo ? 342 : 362, height: 30 };
    }
  }
  return { ...capture, name: duo ? 'Duo Git' : 'iPhone Git', x: duo ? 233 : 201, y: 92 + offset };
}

function scrollRootSheetCapture() {
  const capture = coverSheetCapture(false, true);
  const bounds = { x: 8, y: 8, width: 450, height: 670 };
  for (const node of capture.nodes) {
    if (node.index === 7) node.identifier = 'new-task-sheet';
    if ([7, 8, 9].includes(node.index)) node.parentIndex = 11;
    if (node.index === 10 || node.index === 11) node.rect = { ...bounds };
  }
  capture.nodes.push(
    {
      index: 12,
      parentIndex: 11,
      ref: 'e13',
      kind: 'text',
      label: 'Agent',
      rect: { x: 28, y: 86.66666412353516, width: 342, height: 17 },
    },
    {
      index: 13,
      parentIndex: 11,
      ref: 'e14',
      kind: 'scroll-area',
      type: 'ScrollView',
      rect: { x: 28, y: 107.66666412353516, width: 410, height: 44 },
    }
  );
  return { ...capture, name: 'scroll-root New task', y: 106 };
}
const coverSheetCaptures: ReturnType<typeof coverSheetCapture>[] = [
  coverSheetCapture(false),
  coverSheetCapture(true),
  coverSheetCapture(true, true),
  gitSheetCapture(false),
  gitSheetCapture(true),
  scrollRootSheetCapture(),
  {
    // Sanitized agent-device 0.21.12 XCTest capture: semantic type plus native class role.
    name: 'iPhone XCTest native-class roles',
    x: 201,
    y: 184,
    nodes: [
      {
        index: 0,
        ref: 'e1',
        type: 'Application',
        role: 'UIApplication',
        rect: { x: 0, y: 0, width: 402, height: 874 },
      },
      {
        index: 1,
        ref: 'e2',
        parentIndex: 0,
        type: 'StaticText',
        role: 'RCTParagraphComponentView',
        label: 'Background Home caption',
        rect: { x: 107, y: 183, width: 275, height: 22 },
      },
      {
        index: 2,
        ref: 'e3',
        parentIndex: 0,
        type: 'Button',
        role: '_UIGrabber',
        label: 'Sheet Grabber',
        rect: { x: 151, y: 58, width: 100, height: 24 },
      },
      {
        index: 3,
        ref: 'e4',
        parentIndex: 0,
        type: 'Other',
        role: 'RCTViewComponentView',
        identifier: 'agent-subagent-detail-sheet',
        rect: { x: 0, y: 62, width: 402, height: 812 },
      },
      {
        index: 4,
        ref: 'e5',
        parentIndex: 0,
        type: 'StaticText',
        role: 'RCTViewComponentView',
        label: 'Subagent',
        rect: { x: 20, y: 66, width: 304, height: 24 },
      },
      {
        index: 5,
        ref: 'e6',
        parentIndex: 0,
        type: 'StaticText',
        role: 'UILabel',
        label: 'Session metadata',
        rect: { x: 20, y: 153, width: 362, height: 17 },
      },
      {
        index: 6,
        ref: 'e7',
        parentIndex: 0,
        type: 'ScrollView',
        role: 'RCTEnhancedScrollView',
        rect: { x: 0, y: 185.66666412353516, width: 402, height: 688.3333333333333 },
      },
    ],
  },
];

describe('native end-to-end gate', () => {
  test('real IME restoration is explicit and rejects other platforms/devices before IO', async () => {
    let calls = 0;
    for (const config of [
      { platform: 'ios', serial: 'emulator-5560', component: 'installed.keyboard/.Ime' },
      ...['emulator-5554', 'emulator-5556', 'emulator-5558', undefined].map((serial) => ({
        platform: 'android',
        serial,
        component: 'installed.keyboard/.Ime',
      })),
      ...[
        undefined,
        '',
        'not installed',
        'com.callstack.agentdevice.imehelper/.TestInputMethodService',
      ].map((component) => ({
        platform: 'android',
        serial: 'emulator-5560',
        component,
      })),
    ]) {
      await expect(
        restoreAndroidIme(config, async () => {
          calls++;
          return '';
        })
      ).rejects.toThrow();
    }
    expect(calls).toBe(0);
  });
  test('real IME restoration verifies actual serial, AVD, installed list and selected component', async () => {
    const config = {
      platform: 'android',
      serial: 'emulator-5560',
      component: 'installed.keyboard/.Ime',
    };
    const expected = [
      ['get-serialno'],
      ['emu', 'avd', 'name'],
      ['shell', 'ime', 'list', '-s'],
      ['shell', 'ime', 'set', config.component],
      ['shell', 'settings', 'get', 'secure', 'default_input_method'],
    ];
    const replies = [
      'emulator-5560\n',
      'muqun_ui_clean_qa_20261015\nOK\n',
      `another.keyboard/.Ime\n${config.component}\n`,
      'Input method selected\n',
      `${config.component}\n`,
    ];
    const calls: string[][] = [];
    const result = await restoreAndroidIme(config, async (args) => {
      calls.push(args);
      return replies[calls.length - 1];
    });
    expect(calls).toEqual(expected);
    expect(result.component).toBe(config.component);
    for (const [at, value, message] of [
      [0, 'emulator-5558', 'serial mismatch'],
      [1, 'muqun_theme_parallel_qa\nOK', 'AVD mismatch'],
      [2, 'another.keyboard/.Ime', 'not installed'],
      [4, 'another.keyboard/.Ime', 'not observed'],
    ] as const) {
      let count = 0;
      await expect(
        restoreAndroidIme(config, async () => {
          const index = count++;
          return index === at ? value : replies[index];
        })
      ).rejects.toThrow(message);
      expect(count).toBe(at + 1);
    }
    let count = 0;
    await expect(
      restoreAndroidIme(config, async () => {
        const index = count++;
        if (index === 3) throw new Error('actual adb exit 1');
        return replies[index];
      })
    ).rejects.toThrow('actual adb exit 1');
    expect(count).toBe(4);
  });
  test('keyboard require-visible uses the actual native status and never passes an absent keyboard', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'muqun-real-keyboard-'));
    try {
      await writeFile(path.join(base, 'keyboard.ad'), 'keyboard require-visible\n');
      for (const visible of [true, false, undefined]) {
        const calls: string[][] = [];
        const runner = new NativeRunner(
          suite,
          base,
          base,
          async (args) => {
            calls.push(args);
            return {
              platform: 'android',
              visible,
              inputOwner: 'app',
              focusedPackage: 'dev.osuki.muqun',
            };
          },
          {}
        );
        if (visible) await runner.runSection('keyboard.ad', { PLATFORM: 'android' });
        else
          await expect(runner.runSection('keyboard.ad', { PLATFORM: 'android' })).rejects.toThrow(
            'not visible'
          );
        expect(calls).toEqual([['keyboard', 'status']]);
      }
      const runner = new NativeRunner(
        suite,
        base,
        base,
        async () => {
          throw new Error('must not invoke');
        },
        {}
      );
      await expect(runner.runSection('keyboard.ad', { PLATFORM: 'ios' })).rejects.toThrow(
        'requires Android'
      );
      for (const status of [
        {
          platform: 'android',
          visible: true,
          inputOwner: 'ime',
          focusedPackage: 'dev.osuki.muqun',
        },
        { platform: 'android', visible: true, inputOwner: 'app', focusedPackage: 'other.app' },
      ]) {
        const wrongOwner = new NativeRunner(suite, base, base, async () => status, {});
        await expect(wrongOwner.runSection('keyboard.ad', { PLATFORM: 'android' })).rejects.toThrow(
          'not visible'
        );
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
  test('sheet list rows must have their tap center inside the visible scroll viewport', () => {
    const app = {
      ref: 'e1',
      index: 0,
      type: 'Application',
      rect: { x: 0, y: 0, width: 1210, height: 834 },
    };
    const list = {
      ref: 'e2',
      index: 1,
      parentIndex: 0,
      type: 'ScrollView',
      rect: { x: 315, y: 368, width: 580, height: 369 },
    };
    const row = {
      ref: 'e3',
      index: 2,
      parentIndex: 1,
      type: 'Button',
      label: 'Open CHANGELOG.md',
      rect: { x: 335, y: 738, width: 540, height: 44 },
    };
    expect(withinScrollViewport(row, [app, list, row])).toBe(false);
    const scrolled = { ...row, rect: { ...row.rect, y: 650 } };
    expect(withinScrollViewport(scrolled, [app, list, scrolled])).toBe(true);
    const above = { ...row, rect: { ...row.rect, y: 330 } };
    expect(withinScrollViewport(above, [app, list, above])).toBe(false);
    // A source row spans the horizontal canvas; its text can be visible even
    // when the row's center is thousands of points outside the viewport.
    const source = {
      ...row,
      type: 'StaticText',
      rect: { x: 335, y: 400, width: 28000, height: 17 },
    };
    expect(withinScrollViewport(source, [app, list, source])).toBe(true);
  });
  test('Android clipped buttons at a scroll edge require more scrolling before a press', () => {
    const app = {
      ref: 'e1',
      index: 0,
      type: 'Application',
      rect: { x: 0, y: 0, width: 2560, height: 1600 },
    };
    const list = {
      ref: 'e2',
      index: 1,
      parentIndex: 0,
      type: 'android.widget.ScrollView',
      kind: 'scroll-area',
      rect: { x: 640, y: 159, width: 1280, height: 1441 },
    };
    // Actual Android AX bounds are already clipped, despite both native flags.
    const row = {
      ref: 'e3',
      index: 2,
      parentIndex: 1,
      type: 'android.widget.Button',
      kind: 'button',
      identifier: 'settings-remove-themes-row',
      visibleToUser: true,
      hittable: true,
      rect: { x: 640, y: 1598, width: 1280, height: 2 },
    };
    expect(withinScrollViewport(row, [app, list, row])).toBe(false);
    const atTop = { ...row, rect: { ...row.rect, y: 159 } };
    expect(withinScrollViewport(atTop, [app, list, atTop])).toBe(false);
    const scrolled = { ...row, rect: { ...row.rect, y: 1400, height: 96 } };
    expect(withinScrollViewport(scrolled, [app, list, scrolled])).toBe(true);
  });
  test('a Home result covered by the native keyboard assistant is not a reachable target', () => {
    const row = {
      ...node,
      type: 'Button',
      kind: 'button',
      role: 'RCTViewComponentView',
      rect: { x: 12, y: 376, width: 358, height: 66 },
    };
    const keyboardPlaceholder = {
      ...node,
      index: 28,
      ref: 'e28',
      type: 'Other',
      role: '_UIRemoteKeyboardPlaceholderView',
      identifier: 'inputView',
      rect: { x: 0, y: 374, width: 466, height: 304 },
    };
    const keyboard = {
      ...node,
      index: 36,
      ref: 'e36',
      type: 'Keyboard',
      role: 'UIKeyboardAutomatic',
      rect: { x: 0, y: 418, width: 466, height: 245 },
    };
    expect(withinScrollViewport(row, [row, keyboard])).toBe(true);
    expect(withinScrollViewport(row, [row, keyboardPlaceholder, keyboard])).toBe(false);
    expect(
      withinScrollViewport({ ...row, rect: { ...row.rect, y: 280 } }, [keyboardPlaceholder])
    ).toBe(true);
    expect(
      withinScrollViewport(row, [{ ...keyboardPlaceholder, visibleToUser: false }, keyboard])
    ).toBe(true);
    expect(withinScrollViewport({ ...row, rect: { ...row.rect, y: 440 } }, [keyboard])).toBe(false);
    const keyboardButton = { ...row, index: 37, parentIndex: 36, rect: { ...row.rect, y: 440 } };
    expect(withinScrollViewport(keyboardButton, [keyboardPlaceholder, keyboard])).toBe(true);
    const assistant = {
      ...keyboardPlaceholder,
      index: 29,
      identifier: 'SystemInputAssistantView',
      role: 'TUISystemInputAssistantView',
      rect: { x: 0, y: 374, width: 466, height: 44 },
    };
    const assistantButton = {
      ...row,
      index: 30,
      parentIndex: 29,
      rect: { ...row.rect, height: 22 },
    };
    expect(withinScrollViewport(assistantButton, [keyboardPlaceholder, assistant, keyboard])).toBe(
      true
    );
    const text = { ...row, type: 'StaticText', kind: 'text', role: 'RCTParagraphComponentView' };
    expect(withinScrollViewport(text, [keyboardPlaceholder])).toBe(false);
    expect(
      withinScrollViewport({ ...text, rect: { ...text.rect, y: 350 } }, [keyboardPlaceholder])
    ).toBe(true);
  });
  test('a keyboard-covered Home result scrolls into reach before its one menu gesture', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-keyboard-scroll-'));
    try {
      await writeFile(
        path.join(directory, 'search.ad'),
        '# section seek\nscroll down 0.2\n# section menu\nlongpress "${TARGET}" 700\n'
      );
      const calls: string[][] = [];
      let scrolled = false;
      const runner = new NativeRunner(
        suite,
        directory,
        directory,
        async (args) => {
          calls.push(args);
          if (args[0] === 'snapshot')
            return {
              nodes: [
                {
                  ...node,
                  type: 'Button',
                  kind: 'button',
                  role: 'RCTViewComponentView',
                  identifier: 'home-result',
                  rect: { x: 12, y: scrolled ? 280 : 376, width: 358, height: 66 },
                },
                {
                  ...node,
                  index: 28,
                  ref: 'e28',
                  type: 'Other',
                  role: '_UIRemoteKeyboardPlaceholderView',
                  identifier: 'inputView',
                  rect: { x: 0, y: 374, width: 466, height: 304 },
                },
              ],
            };
          if (args[0] === 'scroll') scrolled = true;
          return { pass: true };
        },
        {}
      );
      await runner.run([
        { target: { id: 'home-result' }, mode: 'scroll', run: 'search.ad#seek' },
        { target: { id: 'home-result' }, mode: 'press', run: 'search.ad#menu' },
      ]);
      expect(calls.filter((args) => ['scroll', 'longpress'].includes(args[0]))).toEqual([
        ['scroll', 'down', '0.2'],
        ['longpress', 'role="button" id="home-result"', '700'],
      ]);
      expect(calls.findIndex((args) => args[0] === 'is')).toBeGreaterThan(
        calls.findIndex((args) => args[0] === 'scroll')
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('flow cleanup follows failure evidence, always closes, and preserves original failure', async () => {
    const order: string[] = [];
    const failure = await runWithCleanup({
      run: async () => {
        order.push('run');
        throw new Error('assertion failed');
      },
      captureFailure: async () => {
        order.push('evidence');
      },
      cleanup: async () => {
        order.push('cleanup');
        throw new Error('permission restore failed');
      },
      close: async () => {
        order.push('close');
      },
    });
    expect(order).toEqual(['run', 'evidence', 'cleanup', 'close']);
    expect(failure?.includes('assertion failed')).toBe(true);
    expect(failure?.includes('permission restore failed')).toBe(true);
    const cleanupFailure = await runWithCleanup({
      run: async () => {},
      captureFailure: async () => {},
      cleanup: async () => {
        throw new Error('restore');
      },
      close: async () => {},
    });
    expect(cleanupFailure?.includes('Flow cleanup failed')).toBe(true);
  });
  test('local notification cleanup never dismisses an unrelated native alert', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'muqun-notification-alert-'));
    try {
      await writeFile(path.join(base, 'dismiss.ad'), 'alert dismiss\n');
      for (const title of [
        'Notifications are not allowed',
        'Allow notifications in system settings to preview them',
        'Trust this server?',
        'Delete data?',
      ]) {
        let dismissed = 0;
        const runner = new NativeRunner(
          suite,
          base,
          base,
          async (args) => {
            if (args[1] === 'get')
              return {
                kind: 'alertStatus',
                alert: {
                  title,
                  buttons: ['Notifications are not allowed', 'Cancel', 'Open settings'],
                },
              };
            dismissed++;
            return {};
          },
          {}
        );
        const expected =
          title === 'Notifications are not allowed' ||
          title === 'Allow notifications in system settings to preview them';
        if (expected) await runner.runSection('dismiss.ad', {});
        else await expect(runner.runSection('dismiss.ad', {})).rejects.toThrow('Only the expected');
        expect(dismissed).toBe(expected ? 1 : 0);
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
  test('notification fixture permission commands are narrowly bounded', () => {
    expect(isNotificationFixtureCommand(['settings', 'permission', 'grant', 'notifications'])).toBe(
      true
    );
    expect(isNotificationFixtureCommand(['settings', 'permission', 'deny', 'notifications'])).toBe(
      true
    );
    expect(isNotificationFixtureCommand(['alert', 'dismiss'])).toBe(true);
    for (const args of [
      ['settings', 'permission', 'reset', 'notifications'],
      ['settings', 'permission', 'grant', 'camera'],
      ['settings', 'clear-app-state'],
      ['settings', 'permission', 'grant', 'notifications', 'extra'],
      ['alert', 'accept'],
    ])
      expect(isNotificationFixtureCommand(args)).toBe(false);
  });
  test('manifest targets reject unsupported constraints instead of broadening a match', () => {
    expect(() => validateTarget({ text: 'Osuki', role: 'radiobutton' })).toThrow(
      'Unsupported native target key: role'
    );
    for (const invalid of [
      null,
      [],
      {},
      'Osuki',
      { id: '' },
      { checked: 'false' },
      { selected: 0 },
      { checked: true },
    ])
      expect(() => validateTarget(invalid)).toThrow();
    expect(() =>
      validateTarget({ id: 'settings-selection:(on|off):theme-osuki', selected: false })
    ).not.toThrow();
    expect(() => validateTarget({ text: 'Osuki', checked: true })).not.toThrow();
  });
  test('private AX Other settings state requires a unique leaf and preserves native precedence', () => {
    const off = {
      ...node,
      type: 'Other',
      label: 'SYSTEM',
      identifier: 'settings-selection:off:segment-system',
    };
    const on = {
      ...off,
      index: 2,
      label: 'DARK',
      identifier: 'settings-selection:on:segment-dark',
      selected: true,
    };
    const actual = snapshotNodes({ nodes: [off, on] });
    expect(matches(actual[0], { selected: false })).toBe(true);
    expect(matches(actual[0], { selected: true })).toBe(false);
    expect(matches(actual[1], { selected: true })).toBe(true);
    expect(matches({ ...off, selected: true }, { selected: false })).toBe(false);
    for (const sameId of [false, true]) {
      const ancestor = { ...off };
      const leaf = {
        ...off,
        index: 2,
        parentIndex: ancestor.index,
        identifier: sameId ? off.identifier : undefined,
      };
      const ambiguous = snapshotNodes({ nodes: [ancestor, leaf] });
      for (const candidate of ambiguous) {
        if (!candidate.identifier) continue;
        expect(matches(candidate, { selected: false })).toBe(false);
        expect(matches(candidate, { selected: true })).toBe(false);
      }
    }
  });
  test('settings controls retain their exact ID instead of duplicate caption labels', async () => {
    const control = {
      ...node,
      type: 'android.view.ViewGroup',
      label: 'SYSTEM',
      identifier: 'settings-selection:off:segment-system',
    };
    const calls: string[][] = [];
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        return args[0] === 'snapshot'
          ? { nodes: [{ ...node, type: 'android.widget.TextView', label: 'SYSTEM' }, control] }
          : { pass: true };
      },
      {}
    );
    expect(await runner.locate({ text: 'SYSTEM' })).toEqual(control);
    expect(calls[1][2]).toContain('id="settings-selection:off:segment-system"');
  });
  test('native selectors containing spaces remain one quoted argument', () => {
    expect(tokenize('press "label=\\"Theme, Osuki\\""')).toEqual(['press', 'label="Theme, Osuki"']);
  });
  test('settings selected IDs expose only exact control state and native selected wins', () => {
    for (const type of ['Button', 'RadioButton', 'android.view.ViewGroup', 'android.view.View']) {
      for (const selected of [true, false]) {
        const control = {
          ...node,
          type,
          identifier: `settings-selection:${selected ? 'on' : 'off'}:segment-system`,
        };
        expect(matches(control, { selected })).toBe(true);
        expect(matches(control, { selected: !selected })).toBe(false);
        expect(matches({ ...control, selected: !selected }, { selected })).toBe(false);
        expect(matches({ ...control, selected: !selected }, { selected: !selected })).toBe(true);
      }
    }
    for (const identifier of [
      'settings-selection:unknown:segment-system',
      'settings-selection:on:',
      'settings-selection:off:segment system',
      'other:settings-selection:on:segment-system',
    ]) {
      const control = { ...node, type: 'android.view.ViewGroup', identifier };
      expect(matches(control, { selected: false })).toBe(false);
      expect(matches(control, { selected: true })).toBe(false);
    }
    const ancestor = {
      ...node,
      type: 'Other',
      identifier: 'settings-selection:on:segment-system',
    };
    expect(matches(ancestor, { selected: true })).toBe(false);
    expect(matches(ancestor, { selected: false })).toBe(false);
  });
  test('exact compound absence selectors preserve native identity and reject unsupported grammar', () => {
    const button = { ...node, type: 'Button', label: 'Summarize progress' };
    expect(exactSelectorMatches(button, 'role=button label="Summarize progress"')).toBe(true);
    expect(exactSelectorMatches(button, 'role=button label="Other"')).toBe(false);
    expect(exactSelectorMatches(button, 'role=statictext label="Summarize progress"')).toBe(false);
    expect(() => exactSelectorMatches(button, 'role=button || label="Other"')).toThrow();
  });
  test('deferred private AX captures retry only reads and never establish false absence', async () => {
    for (const [recovers, reason] of [
      [false, 'XCTest-backed snapshot tiers deferred'],
      [true, 'XCTest-backed snapshot tiers deferred'],
      [
        false,
        'XCTest-backed snapshot tiers are running with a short recovery probe after recent slow accessibility work on this screen',
      ],
      [
        true,
        'XCTest-backed snapshot tiers are running with a short recovery probe after recent slow accessibility work on this screen',
      ],
    ] as const) {
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        '/unused',
        '/unused',
        async (args) => {
          calls.push(args);
          return {
            nodes: [node],
            ...(recovers && calls.length === 2
              ? {}
              : {
                  snapshotQuality: {
                    state: 'sparse',
                    backend: 'private-ax',
                    reason,
                    reasonCode: 'budget',
                  },
                }),
          };
        },
        {}
      );
      const result = runner.readySnapshot();
      if (recovers) await result;
      else await expect(result).rejects.toThrow('does not establish absence');
      expect(calls).toEqual(Array.from({ length: recovers ? 2 : 3 }, () => ['snapshot']));
    }
  });
  test('recovered private AX sparse-tree captures require a readable recapture', async () => {
    let attempts = 0;
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        expect(args).toEqual(['snapshot']);
        attempts++;
        return attempts === 1
          ? {
              nodes: [node],
              snapshotQuality: {
                state: 'recovered',
                backend: 'private-ax',
                reason: 'snapshot returned no semantic controls or content',
                reasonCode: 'sparse-tree',
              },
            }
          : { nodes: [node] };
      },
      {}
    );
    expect(await runner.readySnapshot()).toEqual([node]);
    expect(attempts).toBe(2);
  });
  test('a recovered private AX tree-preparation timeout requires a fresh readable capture', async () => {
    const calls: string[][] = [];
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        return calls.length === 1
          ? {
              nodes: [node],
              snapshotQuality: {
                state: 'recovered',
                backend: 'private-ax',
                reasonCode: 'capture-failed',
                reason: 'timed out while preparing tree snapshot on the XCTest main thread',
              },
            }
          : { nodes: [node] };
      },
      {}
    );
    expect(await runner.readySnapshot()).toEqual([node]);
    expect(calls).toEqual([['snapshot'], ['snapshot']]);
  });
  test('private AX capture timeouts stay fail-closed for negative and optional targets', async () => {
    for (const targetStep of [
      { target: { id: 'missing' }, mode: 'hidden' as const },
      { target: { id: 'missing' }, mode: 'visible' as const, optional: true },
    ]) {
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        '/unused',
        '/unused',
        async (args) => {
          calls.push(args);
          return {
            nodes: [node],
            snapshotQuality: {
              state: 'recovered',
              backend: 'private-ax',
              reasonCode: 'capture-failed',
              reason: 'timed out while preparing tree snapshot on the XCTest main thread',
            },
          };
        },
        {}
      );
      await expect(runner.run([targetStep])).rejects.toThrow('does not establish absence');
      expect(calls).toEqual([['snapshot'], ['snapshot']]);
    }
  });
  test('post-navigation tree-preparation recovery never repeats the press', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-capture-'));
    try {
      await writeFile(path.join(directory, 'navigate.ad'), 'press id="open-session"\n');
      const calls: string[][] = [];
      let captures = 0;
      const runner = new NativeRunner(
        suite,
        directory,
        '/unused',
        async (args) => {
          calls.push(args);
          if (args[0] !== 'snapshot') return {};
          captures++;
          return captures === 2
            ? {
                nodes: [node],
                snapshotQuality: {
                  state: 'recovered',
                  backend: 'private-ax',
                  reasonCode: 'capture-failed',
                  reason: 'timed out while preparing tree snapshot on the XCTest main thread',
                },
              }
            : { nodes: [node] };
        },
        {}
      );
      await runner.runSection('navigate.ad', {});
      await runner.run([{ target: { id: 'missing' }, mode: 'hidden' }]);
      expect(calls).toEqual([
        ['snapshot'],
        ['press', 'id="open-session"'],
        ['snapshot'],
        ['snapshot'],
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('unrelated capture failures are rejected without reacquisition', async () => {
    for (const quality of [
      { state: 'recovered', backend: 'tree', reasonCode: 'capture-failed' },
      { state: 'recovered', backend: 'private-ax', reasonCode: 'capture-failed' },
    ]) {
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        '/unused',
        '/unused',
        async (args) => {
          calls.push(args);
          return { nodes: [node], snapshotQuality: quality };
        },
        {}
      );
      await expect(runner.readySnapshot()).rejects.toThrow('does not establish absence');
      expect(calls).toEqual([['snapshot']]);
    }
  });
  test('a transient bare iOS tree at launch is recaptured before asserting absence', async () => {
    let attempts = 0;
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        expect(args).toEqual(['snapshot']);
        attempts++;
        return attempts < 3
          ? {
              nodes: [node],
              snapshotQuality: {
                state: 'sparse',
                backend: 'tree',
                reasonCode: 'sparse-tree',
                reason: 'snapshot returned no semantic controls or content',
              },
            }
          : { nodes: [node] };
      },
      {}
    );
    expect(await runner.readySnapshot()).toEqual([node]);
    expect(attempts).toBe(3);
  });
  test('a busy iOS runner retries the snapshot without repeating an input', async () => {
    const calls: string[][] = [];
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        if (calls.length === 1) throw new Error('runnerErrorCode: RUNNER_BUSY');
        return { nodes: [node] };
      },
      {}
    );
    expect(await runner.readySnapshot()).toEqual([node]);
    expect(calls).toEqual([['snapshot'], ['snapshot']]);
  });
  test('canvas gestures use the app viewport, never the first Android SystemUI status bar', () => {
    const appRect = { x: 0, y: 0, width: 1080, height: 2400 };
    expect(
      appViewport([
        {
          ...node,
          bundleId: 'com.android.systemui',
          rect: { x: 0, y: 0, width: 1080, height: 136 },
        },
        { ...node, bundleId: 'dev.osuki.muqun', rect: appRect },
      ])
    ).toEqual(appRect);
    expect(() => appViewport([{ ...node, bundleId: 'com.android.systemui' }])).toThrow(
      'Missing app viewport'
    );
    expect(appViewport([{ ...node, rect: appRect }, node])).toEqual(appRect);
  });
  test('camera denial is permitted only in the explicit pairing flow context', async () => {
    for (const android of [false, true])
      for (const allowCameraDenial of [false, true]) {
        let denied = false;
        const runner = new NativeRunner(
          suite,
          '/unused',
          '/unused',
          async (args) => {
            if (args[0] === 'snapshot')
              return {
                nodes:
                  android || denied
                    ? [node]
                    : [
                        { ...node, type: 'Alert', label: '“Muqun”想访问相机。' },
                        { ...node, type: 'Button', label: '不允许' },
                      ],
                ...(android ? { androidSnapshot: {} } : {}),
              };
            if (args[0] === 'press' || args[1] === 'dismiss') {
              denied = true;
              return {};
            }
            if (args[0] === 'wait') return {};
            return {
              kind: 'alertStatus',
              alert: denied
                ? null
                : {
                    title: 'Allow Muqun to take pictures and record video?',
                    source: 'permission',
                    packageName: 'com.google.android.permissioncontroller',
                    buttons: ['Only this time', 'Don’t allow'],
                  },
            };
          },
          { allowCameraDenial }
        );
        const result = runner.readySnapshot();
        if (allowCameraDenial) await result;
        else await expect(result).rejects.toThrow();
        expect(denied).toBe(allowCameraDenial);
      }
  });
  test('observation reads reuse a fresh Android clear probe within the TTL', async () => {
    const calls: string[][] = [];
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        if (args[0] === 'snapshot') return { nodes: [node], androidSnapshot: {} };
        return { kind: 'alertStatus', alert: null };
      },
      {}
    );
    await runner.readySnapshot();
    await runner.readySnapshot();
    expect(calls.filter((args) => args[0] === 'snapshot')).toHaveLength(2);
    expect(calls.filter((args) => args[0] === 'alert')).toHaveLength(1);
  });
  test('guarded mutations force a fresh Android alert probe', async () => {
    const calls: string[][] = [];
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        if (args[0] === 'snapshot') return { nodes: [node], androidSnapshot: {} };
        return { kind: 'alertStatus', alert: null };
      },
      {}
    );
    await runner.readySnapshot();
    await runner.readySnapshot(true);
    expect(calls.filter((args) => args[0] === 'alert')).toHaveLength(2);
  });
  test('an expired Android clear probe is refreshed on the next read', async () => {
    const calls: string[][] = [];
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        if (args[0] === 'snapshot') return { nodes: [node], androidSnapshot: {} };
        return { kind: 'alertStatus', alert: null };
      },
      {}
    );
    await runner.readySnapshot();
    (runner as unknown as { lastAlertClearMs: number }).lastAlertClearMs = Date.now() - 60_000;
    await runner.readySnapshot();
    expect(calls.filter((args) => args[0] === 'alert')).toHaveLength(2);
  });
  test('hidden selector absence requires a fresh readable unblocked capture', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'muqun-native-predicate-'));
    try {
      await writeFile(path.join(base, 'hidden.ad'), 'is hidden "id=\\"instructions\\""\n');
      for (const scenario of ['absent', 'present', 'blocked', 'capture-error', 'alert']) {
        const runner = new NativeRunner(
          suite,
          base,
          base,
          async (args) => {
            if (args[0] === 'is')
              throw new NativeCommandError({
                code: 'COMMAND_FAILED',
                details: {
                  reason: 'selector_not_found',
                  predicate: 'hidden',
                  ...(scenario === 'blocked' ? { blockedBy: 'android_foreground_surface' } : {}),
                },
              });
            if (scenario === 'capture-error') throw new Error('capture unavailable');
            return {
              nodes: [
                {
                  ...node,
                  ...(scenario === 'present' ? { identifier: 'instructions' } : {}),
                  ...(scenario === 'alert' ? { type: 'Alert', label: 'Unknown permission' } : {}),
                },
              ],
            };
          },
          {}
        );
        const result = runner.runSection('hidden.ad', {});
        if (scenario === 'absent') await result;
        else await expect(result).rejects.toThrow();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
  test('Android notification permission is narrowly dismissed and verified', async () => {
    for (const scenario of ['notification', 'unknown', 'still-visible']) {
      let dismissed = false;
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        '/unused',
        '/unused',
        async (args) => {
          calls.push(args);
          if (args[0] === 'snapshot')
            return { nodes: [node], androidSnapshot: { backend: 'android-helper' } };
          if (args[1] === 'dismiss') {
            dismissed = true;
            return { handled: true };
          }
          return {
            kind: 'alertStatus',
            alert:
              dismissed && scenario !== 'still-visible'
                ? null
                : {
                    title:
                      scenario === 'unknown'
                        ? 'Allow Muqun to access photos?'
                        : 'Allow Muqun to send you notifications?',
                    source: 'permission',
                    packageName: 'com.google.android.permissioncontroller',
                    buttons: ['Allow', 'Don’t allow'],
                  },
          };
        },
        {}
      );
      const result = runner.readySnapshot();
      if (scenario === 'notification') await result;
      else await expect(result).rejects.toThrow();
      expect(calls.filter((args) => args[0] === 'alert' && args[1] === 'dismiss')).toHaveLength(
        scenario === 'unknown' ? 0 : 1
      );
      expect(calls.filter((args) => args[0] === 'press')).toHaveLength(0);
    }
  });
  test('an Android permission race repeats only the read-only predicate after guarded dismissal', async () => {
    let alertVisible = false;
    let probes = 0;
    const calls: string[][] = [];
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        if (args[0] === 'snapshot') return { nodes: [node], androidSnapshot: {} };
        if (args[0] === 'is') {
          if (++probes === 1) {
            alertVisible = true;
            throw new NativeCommandError({
              code: 'COMMAND_FAILED',
              details: {
                blockedBy: 'android_foreground_surface',
                foregroundPackage: 'com.google.android.permissioncontroller',
              },
            });
          }
          return { pass: true };
        }
        if (args[1] === 'dismiss') {
          alertVisible = false;
          return { handled: true };
        }
        return {
          kind: 'alertStatus',
          alert: alertVisible
            ? {
                title: 'Allow Muqun to send you notifications?',
                source: 'permission',
                packageName: 'com.google.android.permissioncontroller',
                buttons: ['Allow', 'Don’t allow'],
              }
            : null,
        };
      },
      {}
    );
    expect(await runner.locate({ text: 'Done' })).toEqual(node);
    expect(probes).toBe(2);
    expect(calls.filter((args) => args[0] === 'press')).toHaveLength(0);
  });
  test('advisory false hittability never retaps and destination assertions decide the result', async () => {
    for (const navigated of [true, false]) {
      const calls: string[][] = [];
      let pressed = false;
      const runner = new NativeRunner(
        suite,
        fileURLToPath(new URL('../../e2e/agent-device', import.meta.url)),
        '/unused',
        async (args) => {
          calls.push(args);
          if (args[0] === 'snapshot')
            return { nodes: [{ ...node, label: pressed && navigated ? 'Destination' : 'Start' }] };
          if (args[0] === 'press') {
            pressed = true;
            return { targetHittable: false };
          }
          return { pass: true };
        },
        {}
      );
      const result = runner.run([
        { target: { text: 'Start' }, mode: 'press', run: 'subflows/open-demo.ad#s1' },
        {
          target: { text: 'Destination' },
          mode: 'visible',
          timeout: 0,
          run: 'subflows/open-demo.ad#s2',
        },
      ]);
      if (navigated) await result;
      else await expect(result).rejects.toThrow('Expected visible: {"text":"Destination"}');
      expect(calls.filter((args) => args[0] === 'press')).toHaveLength(1);
    }
  });
  test('UUIDs and Android serials use their native flags while device names stay names', () => {
    expect(deviceFlags('ios', '3F9A2AF9-AFDC-4B6D-A3B8-523052E29B68')).toEqual([
      '--platform',
      'ios',
      '--udid',
      '3F9A2AF9-AFDC-4B6D-A3B8-523052E29B68',
    ]);
    expect(deviceFlags('ios', 'muqun-collaboration-tests')).toEqual([
      '--platform',
      'ios',
      '--device',
      'muqun-collaboration-tests',
    ]);
    expect(deviceFlags('android', 'emulator-5554')).toEqual([
      '--platform',
      'android',
      '--serial',
      'emulator-5554',
    ]);
    expect(deviceFlags('android', 'emulator-5560')).toEqual([
      '--platform',
      'android',
      '--serial',
      'emulator-5560',
    ]);
    expect(deviceFlags('android', 'R58M123ABC', ['R58M123ABC'])).toEqual([
      '--platform',
      'android',
      '--serial',
      'R58M123ABC',
    ]);
    expect(deviceFlags('android', '127.0.0.1:5555', ['127.0.0.1:5555'])).toEqual([
      '--platform',
      'android',
      '--serial',
      '127.0.0.1:5555',
    ]);
    expect(deviceFlags('android', 'muqun collaboration qa')).toEqual([
      '--platform',
      'android',
      '--device',
      'muqun collaboration qa',
    ]);
  });
  test('keeps capture, disabled and platform scope out of the full gate', () => {
    expect(selectFlows(suite, 'full', 'ios').map((flow) => flow.name)).toEqual(['tour']);
    expect(selectFlows(suite, 'smoke', 'android').map((flow) => flow.name)).toEqual(['tour']);
    expect(selectFlows(suite, 'capture', 'android')).toEqual([]);
    expect(() => selectFlows(suite, 'full', 'ios', 'held')).toThrow('not shipped');
  });
  test('a flow limited to device kinds is left out on the others', () => {
    const phones: Suite = {
      ...suite,
      flows: [
        ...suite.flows,
        {
          name: 'stage',
          program: 'stage',
          tags: ['full'],
          platforms: ['android'],
          devices: ['android-phone'],
        },
      ],
    };
    expect(selectFlows(phones, 'full', 'android', undefined, 'android-phone')).toHaveLength(2);
    expect(selectFlows(phones, 'full', 'android', undefined, 'android-tablet')).toHaveLength(1);
    expect(() => selectFlows(phones, 'full', 'android', 'stage', 'android-tablet')).toThrow(
      'does not run on android-tablet'
    );
  });
  test('an Android device is a tablet from a 600 dp smallest width', () => {
    expect(androidDeviceKind('Physical size: 2560x1600', 'Physical density: 320')).toBe(
      'android-tablet'
    );
    expect(androidDeviceKind('Physical size: 1080x2400', 'Physical density: 420')).toBe(
      'android-phone'
    );
    expect(
      androidDeviceKind(
        'Physical size: 1600x2560\nOverride size: 1080x1920',
        'Physical density: 320\nOverride density: 480'
      )
    ).toBe('android-phone');
  });
  test('every landing flow belongs to a documented domain', async () => {
    const base = path.resolve(fileURLToPath(new URL('../../e2e/agent-device/', import.meta.url)));
    const manifest = JSON.parse(await readFile(path.join(base, 'suite.json'), 'utf8')) as Suite;
    const domains = new Set([
      'themes',
      'settings',
      'terminal',
      'files',
      'agents',
      'workspace',
      'connection',
      'localization',
    ]);
    for (const platform of ['ios', 'android']) {
      expect(
        selectFlows(manifest, 'full', platform).filter(
          (flow) => !flow.tags.some((tag) => domains.has(tag))
        )
      ).toEqual([]);
    }
  });
  test('false predicates fail even when the command succeeds', () => {
    const result = decodeReply('{"success":true,"data":{"pass":false}}', 0);
    expect(() => requirePass(result)).toThrow('UI assertion failed');
    expect(() => requirePass({})).toThrow();
  });
  test('capture failures and invalid payloads cannot establish absence', () => {
    expect(() => decodeReply('{"success":false,"error":{"code":"CAPTURE_FAILED"}}', 1)).toThrow();
    expect(() => decodeReply('not json', 0)).toThrow();
    expect(() => snapshotNodes({ nodes: [] })).toThrow();
    expect(() => snapshotNodes({ nodes: [node], snapshotQuality: 'unavailable' })).toThrow();
    expect(() =>
      snapshotNodes({ nodes: [node], blockedBy: 'android_foreground_surface' })
    ).toThrow();
  });
  test('whole-string regex preserves suffixes, case and trailing spaces', () => {
    expect(matches(node, { text: 'Don.*' })).toBe(true);
    expect(matches(node, { text: 'Don' })).toBe(false);
    expect(matches(node, { text: '(?i)done' })).toBe(true);
    expect(matches({ ...node, label: 'src/theme.ts ' }, { text: 'src/theme\\.ts ' })).toBe(true);
    expect(matches({ ...node, label: 'src/theme.ts' }, { text: 'src/theme\\.ts ' })).toBe(false);
  });
  test('checked assertions require observed state', () => {
    expect(matches(node, { selected: false })).toBe(true);
    expect(matches(node, { selected: true })).toBe(false);
    expect(matches({ ...node, type: 'android.view.View' }, { selected: false })).toBe(false);
    expect(
      matches({ ...node, type: 'android.view.View', selected: false }, { selected: false })
    ).toBe(true);
    expect(matches({ ...node, value: '1' }, { checked: true })).toBe(true);
    expect(matches({ ...node, checked: false }, { checked: false })).toBe(true);
    expect(matches(node, { checked: false })).toBe(false);
    expect(
      matches(
        { ...node, type: 'android.widget.Switch', label: 'Terminal key row, On' },
        { checked: true }
      )
    ).toBe(true);
    expect(
      matches(
        { ...node, type: 'android.widget.Switch', label: 'Terminal key row, Off' },
        { checked: false }
      )
    ).toBe(true);
    expect(
      matches(
        { ...node, type: 'android.widget.TextView', label: 'Terminal key row, Off' },
        { checked: false }
      )
    ).toBe(false);
  });
  test('token rendering preserves values without shell evaluation', () => {
    expect(tokenize('type "$(whoami) `pwd` hello\\nworld"')).toEqual([
      'type',
      '$(whoami) `pwd` hello\nworld',
    ]);
    expect(interpolate('${TARGET}', { TARGET: 'label="Use spaces"' })).toBe('label="Use spaces"');
    expect(() => interpolate('${MISSING}', {})).toThrow('Missing test input');
  });
  test('a landscape form sheet dismisses outside the keyboard-reduced viewport', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-popover-'));
    try {
      await writeFile(path.join(directory, 'dismiss.ad'), '# section close\nback --system\n');
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        directory,
        directory,
        async (args) => {
          calls.push(args);
          if (args[0] === 'snapshot')
            return {
              nodes: [
                { ...node, type: 'Application', rect: { x: 0, y: 0, width: 1210, height: 834 } },
                { ...node, identifier: 'PopoverDismissRegion', type: 'Other' },
                { ...node, label: 'Sheet Grabber', type: 'Button' },
              ],
            };
          return {};
        },
        {}
      );
      await runner.runSection('dismiss.ad#close', {});
      expect(calls.filter((args) => args[0] === 'press')).toEqual([['press', '97', '200']]);
      expect(calls.some((args) => args[0] === 'gesture')).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test.each([
    'theme-browse-list',
    'settings-servers-sheet',
    'settings-shepherd-sheet',
    'settings-appearance-sheet',
    'settings-terminal-sheet',
    'settings-alerts-sheet',
    'settings-storage-sheet',
    'settings-about-sheet',
  ])('%s Back ignores an exposed underlying navigation button', async (identifier) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-catalogue-'));
    try {
      await writeFile(path.join(directory, 'dismiss.ad'), '# section close\nback --system\n');
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        directory,
        directory,
        async (args) => {
          calls.push(args);
          if (args[0] === 'snapshot')
            return {
              nodes: [
                { ...node, identifier, type: 'android.widget.ScrollView' },
                { ...node, label: 'Go back', type: 'android.widget.Button' },
              ],
            };
          return { kind: 'alertStatus', alert: null };
        },
        {}
      );
      await runner.runSection('dismiss.ad#close', { PLATFORM: 'android' });
      expect(calls.filter((args) => args[0] === 'back')).toEqual([['back', '--system']]);
      expect(calls.some((args) => args[0] === 'press')).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test.each(coverSheetCaptures)(
    '$name dismisses from observed header padding exactly once',
    async (capture) => {
      const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-cover-dismiss-'));
      try {
        await writeFile(path.join(directory, 'dismiss.ad'), 'back --system\n');
        for (const gestureFails of [false, true]) {
          const calls: string[][] = [];
          const runner = new NativeRunner(
            suite,
            directory,
            directory,
            async (args) => {
              calls.push(args);
              if (args[0] === 'snapshot') return { nodes: capture.nodes };
              if (gestureFails) throw new Error('Gesture outcome is unknown');
              return {};
            },
            {}
          );
          const result = runner.runSection('dismiss.ad', { PLATFORM: 'ios' });
          if (gestureFails) await expect(result).rejects.toThrow('Gesture outcome is unknown');
          else await result;
          expect(calls).toEqual([
            ['snapshot'],
            ['gesture', 'pan', String(capture.x), String(capture.y), '0', '500', '350'],
          ]);
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  );
  test.each([
    {
      device: 'iPhone expanded Mine (observed after editor return)',
      viewport: { x: 0, y: 0, width: 402, height: 874 },
      grabber: { x: 151, y: 68, width: 100, height: 24 },
      sheet: { x: 0, y: 72, width: 402, height: 802 },
      start: ['201', '80'],
    },
    {
      device: 'iPad',
      viewport: { x: 0, y: 0, width: 834, height: 1210 },
      grabber: { x: 367, y: 253, width: 100, height: 24 },
      sheet: { x: 127, y: 257, width: 580, height: 933 },
      start: ['417', '265'],
    },
    {
      device: 'iPhone',
      viewport: { x: 0, y: 0, width: 402, height: 874 },
      grabber: { x: 152.99005, y: 224.90713, width: 96.0199, height: 23.04478 },
      sheet: { x: 8, y: 228.74793, width: 386, height: 637.25209 },
      start: ['201', '236'],
    },
    {
      device: 'Duo',
      viewport: { x: 0, y: 0, width: 466, height: 678 },
      grabber: { x: 183, y: 118.66667, width: 100, height: 24 },
      sheet: { x: 8, y: 122.66667, width: 450, height: 547.33331 },
      start: ['233', '131'],
    },
  ])(
    '$device lowered theme sheet uses its native grabber without header padding',
    async ({ viewport, grabber, sheet, start }) => {
      const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-floating-dismiss-'));
      try {
        await writeFile(path.join(directory, 'dismiss.ad'), 'back --system\n');
        const calls: string[][] = [];
        const nodes = [
          { index: 0, type: 'Application', rect: viewport },
          {
            index: 1,
            type: 'Button',
            role: '_UIGrabber',
            label: 'Sheet Grabber',
            rect: grabber,
          },
          {
            index: 2,
            type: 'Other',
            identifier: 'settings-theme-sheet',
            rect: sheet,
          },
          {
            index: 3,
            type: 'ScrollView',
            rect: sheet,
          },
        ];
        const runner = new NativeRunner(
          suite,
          directory,
          directory,
          async (args) => {
            calls.push(args);
            return args[0] === 'snapshot' ? { nodes } : {};
          },
          {}
        );
        await runner.runSection('dismiss.ad', { PLATFORM: 'ios' });
        expect(calls).toEqual([['snapshot'], ['gesture', 'pan', ...start, '0', '500', '350']]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  );
  test('sheet dismissal keeps its endpoint fence on a small viewport', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-phone-dismiss-'));
    try {
      await writeFile(path.join(directory, 'dismiss.ad'), 'back --system\n');
      const calls: string[][] = [];
      // The same observed sheet in a shorter viewport must reduce its travel.
      const nodes = coverSheetCaptures[0].nodes.map((node) => ({
        ...node,
        rect: {
          ...node.rect,
          height: node.index === 0 ? 400 : Math.min(node.rect.height, 400 - node.rect.y),
        },
      }));
      const runner = new NativeRunner(
        suite,
        directory,
        directory,
        async (args) => {
          calls.push(args);
          return args[0] === 'snapshot' ? { nodes } : {};
        },
        {}
      );
      await runner.runSection('dismiss.ad', { PLATFORM: 'ios' });
      expect(calls).toEqual([['snapshot'], ['gesture', 'pan', '233', '71', '0', '305', '350']]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test.each([
    'missing header',
    'missing scroller',
    'missing sheet',
    'no padding',
    'covered padding',
    'foreign scroller',
  ])('sheet dismissal refuses %s before any mutation', async (failure) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-unsafe-dismiss-'));
    try {
      await writeFile(path.join(directory, 'dismiss.ad'), 'back --system\n');
      let nodes = coverSheetCaptures[0].nodes.map((node) => ({
        ...node,
        rect: { ...node.rect },
      }));
      if (failure === 'missing header') nodes = nodes.filter((node) => node.kind !== 'text');
      if (failure === 'missing scroller')
        nodes = nodes.filter((node) => node.kind !== 'scroll-area');
      if (failure === 'missing sheet')
        nodes = nodes.filter((node) => node.index !== 4 && node.index !== 7);
      if (failure === 'no padding') nodes.find((node) => node.index === 9)!.rect.height = 25;
      if (failure === 'foreign scroller') nodes.find((node) => node.index === 11)!.parentIndex = 0;
      if (failure === 'covered padding')
        nodes.push({
          index: 30,
          ref: 'e31',
          parentIndex: 6,
          type: 'Button',
          kind: 'button',
          rect: { x: 210, y: 65, width: 44, height: 10 },
        });
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        directory,
        directory,
        async (args) => {
          calls.push(args);
          return { nodes };
        },
        {}
      );
      await expect(runner.runSection('dismiss.ad', { PLATFORM: 'ios' })).rejects.toThrow(
        'Cannot dismiss sheet'
      );
      expect(calls).toEqual([['snapshot']]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('an explicit sheet close button keeps priority over header dismissal', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-sheet-close-'));
    try {
      await writeFile(path.join(directory, 'dismiss.ad'), 'back --system\n');
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        directory,
        directory,
        async (args) => {
          calls.push(args);
          return args[0] === 'snapshot'
            ? {
                nodes: [
                  ...coverSheetCaptures[0].nodes,
                  { ...node, index: 30, ref: 'e31', identifier: 'sheet-close', kind: 'button' },
                ],
              }
            : {};
        },
        {}
      );
      await runner.runSection('dismiss.ad', { PLATFORM: 'ios' });
      expect(calls).toEqual([['snapshot'], ['press', 'id="sheet-close"']]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('iPad sheet scrolling starts inside the form sheet', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-sheet-scroll-'));
    try {
      await writeFile(
        path.join(directory, 'scroll.ad'),
        '# section list\nscroll down 2 --in-sheet\n# section back\nscroll up 0.2 --in-sheet\n'
      );
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        directory,
        directory,
        async (args) => {
          calls.push(args);
          if (args[0] === 'snapshot')
            return {
              nodes: [
                { ...node, type: 'Application', rect: { x: 0, y: 0, width: 1210, height: 834 } },
                {
                  ...node,
                  label: 'Sheet Grabber',
                  rect: { x: 567, y: 205, width: 76, height: 25 },
                },
              ],
            };
          return {};
        },
        {}
      );
      await runner.runSection('scroll.ad#list', { DEVICE_KIND: 'ipad' });
      await runner.runSection('scroll.ad#back', { DEVICE_KIND: 'ipad' });
      expect(calls.filter((args) => args[0] === 'gesture')).toEqual([
        ['gesture', 'pan', '605', '600', '0', '-305', '400'],
        ['gesture', 'pan', '605', '600', '0', '-305', '400'],
        // A fractional amount is one pass, back down the same span.
        ['gesture', 'pan', '605', '505', '0', '305', '400'],
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('Android sheet scrolling stays inside the sheet instead of its background list', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-sheet-bottom-'));
    try {
      await writeFile(path.join(directory, 'bottom.ad'), 'scroll bottom --in-sheet\n');
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        directory,
        directory,
        async (args) => {
          calls.push(args);
          if (args[0] === 'snapshot')
            return {
              nodes: [
                {
                  ...node,
                  identifier: 'home-sheet',
                  rect: { x: 0, y: 0, width: 2560, height: 1600 },
                },
                {
                  ...node,
                  identifier: 'settings-storage-sheet',
                  rect: { x: 640, y: 288, width: 1280, height: 1312 },
                },
              ],
            };
          return {};
        },
        {}
      );
      for (const device of ['android-tablet', 'android-phone']) {
        calls.length = 0;
        await runner.runSection('bottom.ad', { PLATFORM: 'android', DEVICE_KIND: device });
        expect(calls.filter((args) => args[0] === 'gesture')).toEqual(
          Array(3).fill(['gesture', 'pan', '1280', '1403', '0', '-787', '300'])
        );
        expect(calls.some((args) => args[0] === 'scroll')).toBe(false);
      }
      calls.length = 0;
      await runner.runSection('bottom.ad', { PLATFORM: 'ios', DEVICE_KIND: 'iphone' });
      expect(calls.at(-1)).toEqual(['scroll', 'bottom']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('an unconfirmed iOS fill observes its committed value before any retry', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-fill-'));
    try {
      await writeFile(
        path.join(directory, 'fill.ad'),
        '# section input\nfill "id=new-task-prompt" "QA attachment draft"\n'
      );
      const calls: string[][] = [];
      let attempted = false;
      const runner = new NativeRunner(
        suite,
        directory,
        directory,
        async (args) => {
          calls.push(args);
          if (args[0] === 'snapshot')
            return {
              nodes: [
                {
                  ...node,
                  identifier: 'new-task-prompt',
                  type: 'XCUIElementTypeTextField',
                  value: attempted ? 'QA attachment draft' : '',
                },
              ],
            };
          if (args[0] === 'fill') {
            attempted = true;
            throw new NativeCommandError({ code: 'TEXT_INPUT_COMMIT_NOT_OBSERVED' });
          }
          return {};
        },
        {}
      );
      await runner.runSection('fill.ad#input', {});
      expect(calls.filter((args) => args[0] === 'fill')).toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('optional absent targets skip, while capture errors still fail', async () => {
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async () => ({ nodes: [node] }),
      {}
    );
    await runner.run([
      { target: { text: 'Missing' }, mode: 'press', optional: true, run: 'never.ad' },
    ]);
    const broken = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async () => {
        throw new Error('capture stalled');
      },
      {}
    );
    await expect(
      broken.run([{ target: { text: 'Missing' }, mode: 'press', optional: true, run: 'never.ad' }])
    ).rejects.toThrow('capture stalled');
  });
  test('an inherited label resolves to its actionable descendant with the role retained', async () => {
    for (const [type, role] of [
      ['Button', 'button'],
      ['XCUIElementTypeTextField', 'textfield'],
      ['android.widget.Switch', 'switch'],
    ]) {
      const parent = { ...node, type: 'Other', index: 1, ref: 'e2' };
      const child = { ...node, type, index: 2, parentIndex: 1, ref: 'e3' };
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        '/unused',
        '/unused',
        async (args) => {
          calls.push(args);
          return args[0] === 'snapshot' ? { nodes: [parent, child] } : { pass: true };
        },
        {}
      );
      expect((await runner.locate({ text: 'Done' }))?.index).toBe(2);
      expect(calls[1]).toEqual(['is', 'exists', `role="${role}" label="Done" visible=true`]);
      let target = '';
      runner.runSection = async (_reference, env) => {
        target = env.TARGET;
      };
      await runner.run([{ target: { text: 'Done' }, mode: 'press', run: 'unused.ad' }]);
      expect(target).toBe(`role="${role}" label="Done"`);
    }
  });
  test('semantic roles keep priority over a generic native type', async () => {
    const parent = { ...node, type: 'Other', index: 1, ref: 'e2' };
    const button = { ...node, type: 'Other', role: 'button', index: 2, parentIndex: 1, ref: 'e3' };
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => (args[0] === 'snapshot' ? { nodes: [parent, button] } : { pass: true }),
      {}
    );
    expect((await runner.locate({ text: 'Done' }))?.index).toBe(2);
  });
  test('selector roles use native matcher types, not snapshot display aliases', async () => {
    for (const [type, role] of [
      ['StaticText', 'statictext'],
      ['XCUIElementTypeStaticText', 'statictext'],
      ['android.widget.TextView', 'textview'],
      ['TextView', 'textview'],
      ['android.widget.EditText', 'edittext'],
      ['android.widget.ImageButton', 'imagebutton'],
      ['android.view.ViewGroup', 'viewgroup'],
      ['SearchField', 'searchfield'],
    ]) {
      const calls: string[][] = [];
      const runner = new NativeRunner(
        suite,
        '/unused',
        '/unused',
        async (args) => {
          calls.push(args);
          return args[0] === 'snapshot' ? { nodes: [{ ...node, type }] } : { pass: true };
        },
        {}
      );
      await runner.locate({ text: 'Done' });
      expect(calls[1]).toEqual(['is', 'exists', `role="${role}" label="Done" visible=true`]);
    }
  });
  test('native ambiguity errors are not replaced with a coordinate or a second tap', async () => {
    const button = { ...node, type: 'Button' };
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        if (args[0] === 'snapshot') return { nodes: [button] };
        throw new Error('AMBIGUOUS_MATCH');
      },
      {}
    );
    await expect(runner.locate({ text: 'Done' })).rejects.toThrow('AMBIGUOUS_MATCH');
  });
  test('a generic ancestor cannot satisfy a selected-state or visibility check for its control', async () => {
    const parent = { ...node, type: 'Other' };
    const button = { ...node, type: 'Button', index: 2, parentIndex: 1, selected: true };
    const calls: string[][] = [];
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        return args[0] === 'snapshot' ? { nodes: [parent, button] } : { pass: false };
      },
      {}
    );
    expect(await runner.locate({ text: 'Done', selected: false })).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(await runner.locate({ text: 'Done' })).toBeUndefined();
    expect(calls.at(-1)).toEqual(['is', 'exists', 'role="button" label="Done" visible=true']);
    expect(calls).toHaveLength(3);
  });
  test('negative assertions fail if a matching visible node exists', async () => {
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => (args[0] === 'snapshot' ? { nodes: [node] } : { pass: true }),
      {}
    );
    await expect(
      runner.run([{ target: { text: 'Done' }, mode: 'hidden', timeout: 0 }])
    ).rejects.toThrow('Expected hidden');
    await runner.run([{ target: { text: 'Missing' }, mode: 'hidden', timeout: 0 }]);
  });
  test('conditional branches run only on an observed predicate', async () => {
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async () => ({ nodes: [node] }),
      {}
    );
    await runner.run([{ when: { target: { text: 'Missing' } }, steps: [{ include: 'missing' }] }]);
    await expect(
      runner.run([
        { when: { target: { text: 'Missing' }, absent: true }, steps: [{ include: 'missing' }] },
      ])
    ).rejects.toThrow('Missing program');
  });
  test('settings group seeking rechecks arriving rows before swiping but still finds offscreen rows', async () => {
    const base = path.resolve(fileURLToPath(new URL('../../e2e/agent-device/', import.meta.url)));
    const settingsSuite = JSON.parse(
      await readFile(path.join(base, 'suite.json'), 'utf8')
    ) as Suite;
    const seek = settingsSuite.programs['subflows/open-settings-sheet'][0];
    for (const initiallyOffscreen of [false, true]) {
      let settled = false;
      let scrolled = false;
      const calls: string[][] = [];
      const runner = new NativeRunner(
        settingsSuite,
        base,
        '/unused',
        async (args) => {
          calls.push(args);
          if (args[0] === 'wait') settled = true;
          if (args[0] === 'scroll') scrolled = true;
          if (args[0] === 'snapshot') {
            const arrived = settled && (!initiallyOffscreen || scrolled);
            return {
              nodes: [
                {
                  ...node,
                  type: 'Button',
                  identifier: arrived ? 'settings-terminal-row' : 'settings-header',
                },
              ],
              androidSnapshot: {},
            };
          }
          if (args[0] === 'alert') return { kind: 'alertStatus', alert: null };
          return { pass: true };
        },
        {}
      );
      await runner.run([seek], { SETTINGS_GROUP: 'terminal' });
      expect(settled).toBe(true);
      expect(scrolled).toBe(initiallyOffscreen);
      expect(calls.filter((args) => args[0] === 'press')).toHaveLength(0);
      expect(calls.filter((args) => args[0] === 'scroll')).toHaveLength(initiallyOffscreen ? 1 : 0);
    }
  });
  test('explicit voice waits handle a late microphone prompt and already-authorized recording', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'muqun-voice-permission-'));
    await writeFile(
      path.join(base, 'voice.ad'),
      'wait "id=\\"voice-visual-recording\\"" 3000 --allow-microphone-prompt\n'
    );
    try {
      for (const platform of ['android', 'ios'])
        for (const firstUse of [false, true]) {
          let captures = 0;
          let accepted = false;
          const calls: string[][] = [];
          const runner = new NativeRunner(
            suite,
            base,
            '/unused',
            async (args) => {
              calls.push(args);
              if (args[0] === 'snapshot') {
                captures++;
                return {
                  nodes:
                    !firstUse || accepted
                      ? [{ ...node, identifier: 'voice-visual-recording' }]
                      : [node],
                  ...(platform === 'android' ? { androidSnapshot: {} } : {}),
                };
              }
              if (args[0] === 'alert' && args[1] === 'accept') {
                accepted = true;
                return {};
              }
              if (args[0] === 'alert')
                return {
                  kind: 'alertStatus',
                  alert:
                    firstUse && !accepted && captures > 1
                      ? {
                          title:
                            platform === 'android'
                              ? 'Allow Muqun to record audio?'
                              : '“Muqun” Would Like to Access the Microphone',
                          source: 'permission',
                          packageName: 'com.android.permissioncontroller',
                          buttons:
                            platform === 'android'
                              ? ['While using the app', 'Don’t allow']
                              : ['Don’t Allow', 'OK'],
                        }
                      : null,
                };
              return {};
            },
            {}
          );
          await runner.runSection('voice.ad', { PLATFORM: platform });
          expect(accepted).toBe(firstUse);
          expect(calls.filter((args) => args[0] === 'alert' && args[1] === 'accept')).toHaveLength(
            firstUse ? 1 : 0
          );
          expect(calls.filter((args) => args[0] === 'wait' && args[1] !== 'stable')).toEqual([
            ['wait', 'id="voice-visual-recording"', '3000'],
          ]);
        }
    } finally {
      await rm(base, { recursive: true });
    }
  });
  test('voice permission opt-in rejects other apps, permissions, and untrusted Android surfaces', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'muqun-voice-permission-deny-'));
    await writeFile(
      path.join(base, 'voice.ad'),
      'wait "id=\\"voice-visual-error\\"" 3000 --allow-microphone-prompt\n'
    );
    try {
      for (const [title, packageName] of [
        ['Allow AnotherApp to record audio?', 'com.android.permissioncontroller'],
        ['Allow Muqun to take pictures and record video?', 'com.android.permissioncontroller'],
        ['Allow Muqun to access location?', 'com.android.permissioncontroller'],
        ['Allow Muqun to send notifications?', 'com.android.permissioncontroller'],
        ['Allow Muqun to record audio?', 'untrusted.dialog'],
      ]) {
        let accepted = false;
        const runner = new NativeRunner(
          suite,
          base,
          '/unused',
          async (args) => {
            if (args[0] === 'snapshot') return { nodes: [], androidSnapshot: {} };
            if (args[1] === 'accept') accepted = true;
            return {
              kind: 'alertStatus',
              alert: {
                title,
                packageName,
                source: 'permission',
                buttons: ['While using the app', 'Don’t allow'],
              },
            };
          },
          {}
        );
        await expect(runner.runSection('voice.ad', { PLATFORM: 'android' })).rejects.toThrow(
          'Unexpected alert'
        );
        expect(accepted).toBe(false);
      }
    } finally {
      await rm(base, { recursive: true });
    }
  });
  test('reports failures with escaped evidence', () => {
    const report = junit([{ name: 'a&b', seconds: 1, error: '<failed>' }]);
    expect(report).toContain('failures="1"');
    expect(report).toContain('name="a&amp;b"');
    expect(report).toContain('&lt;failed&gt;');
  });
  test('a late Chinese notification request is denied before locating app controls', async () => {
    const alert = { ...node, type: 'Alert', label: '“Muqun”想给你发送通知' };
    const deny = { ...node, type: 'Button', index: 2, label: '不允许' };
    const calls: string[][] = [];
    let denied = false;
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        if (args[0] === 'press') {
          denied = true;
          return {};
        }
        if (args[0] === 'snapshot') return { nodes: denied ? [node] : [alert, deny, node] };
        return { pass: true };
      },
      {}
    );
    expect((await runner.locate({ text: 'Done' }))?.label).toBe('Done');
    // The dialog is let settle and re-read before its button is pressed, so
    // the press never carries the geometry of a frame the dialog has left.
    expect(calls[1]).toEqual(['wait', 'stable', '300', '5000']);
    expect(calls[2]).toEqual(['snapshot']);
    expect(calls[3]).toEqual(['press', 'role="button" label="不允许"']);
    expect(calls[4]).toEqual(['wait', 'stable', '300', '5000']);
    expect(calls[5]).toEqual(['snapshot']);
  });
  test('unknown alerts block even negative and optional app assertions', async () => {
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async () => ({ nodes: [{ ...node, type: 'Alert', label: 'Delete everything?' }] }),
      {}
    );
    await expect(
      runner.run([{ target: { text: 'Missing' }, mode: 'hidden', optional: true }])
    ).rejects.toThrow('Unexpected system alert');
  });
  test('permission denial must actually remove the alert before continuing', async () => {
    const nodes = [
      { ...node, type: 'Alert', label: 'Muqun Would Like to Send You Notifications' },
      { ...node, type: 'Button', label: "Don't Allow" },
    ];
    let presses = 0;
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        if (args[0] === 'press') presses++;
        return { nodes };
      },
      {}
    );
    await expect(runner.readySnapshot()).rejects.toThrow('did not dismiss');
    // Two presses at most: one may race the dialog's last frame, a second
    // that also fails is a real blocker, not a timing accident.
    expect(presses).toBe(2);
  });
  test('scheme confirmation alert is opened before locating controls', async () => {
    const alertNodes = [
      { ...node, type: 'Alert', label: 'Open in “Muqun”?' },
      { ...node, type: 'Button', label: 'Cancel' },
      { ...node, type: 'Button', label: 'Open' },
    ];
    const appNodes = [{ ...node, type: 'Button', label: 'Done' }];
    const calls: string[][] = [];
    let dismissed = false;
    const runner = new NativeRunner(
      suite,
      '/unused',
      '/unused',
      async (args) => {
        calls.push(args);
        if (args[0] === 'press' && args[1].includes('Open')) dismissed = true;
        if (args[0] === 'snapshot') {
          return { nodes: dismissed ? appNodes : alertNodes };
        }
        if (args[0] === 'is') return { pass: true };
        return {};
      },
      {}
    );
    expect((await runner.locate({ text: 'Done' }))?.label).toBe('Done');
    expect(calls.some((call) => call[0] === 'press' && call[1].includes('Open'))).toBe(true);
  });
});

describe('a foreground the app has not filled yet', () => {
  const sections = [
    '# section launch',
    'open "dev.osuki.muqun" --relaunch',
    '',
    '# section probe',
    'wait stable 400 5000',
    '',
    '# section late',
    'open "dev.osuki.muqun" --relaunch',
    'wait stable 400 5000',
    'wait stable 400 5000',
    'wait stable 400 5000',
    'wait stable 400 5000',
    'wait stable 400 5000',
    'wait stable 400 5000',
    'wait stable 400 5000',
    '',
  ].join('\n');
  const blank = () =>
    new NativeCommandError({
      code: 'COMMAND_FAILED',
      message: 'Android snapshot helper returned insufficient foreground app content',
      retriable: true,
      details: { helperApplicationWindowRootCount: 0, helperSystemUiNodeCount: 34 },
    });
  const harness = async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'e2e-retry-'));
    await writeFile(path.join(base, 'probe.ad'), sections);
    return base;
  };

  test('a capture that finds no app yet is repeated until the app arrives', async () => {
    const base = await harness();
    try {
      let attempts = 0;
      const runner = new NativeRunner(
        suite,
        base,
        '/unused',
        async (args) => {
          if (args[0] !== 'wait') return {};
          attempts++;
          if (attempts <= 2) throw blank();
          return {};
        },
        {}
      );
      await runner.runSection('probe.ad#launch', {});
      await runner.runSection('probe.ad#probe', {});
      expect(attempts).toBe(3);
      expect(runner.appContentRetries.map((retry) => retry.attempt)).toEqual([1, 2]);
      expect(runner.appContentRetries.every((retry) => retry.command === 'wait')).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }, 20000);

  test('an app that never arrives fails with the error it actually gave', async () => {
    const base = await harness();
    try {
      let attempts = 0;
      const runner = new NativeRunner(
        suite,
        base,
        '/unused',
        async (args) => {
          if (args[0] !== 'wait') return {};
          attempts++;
          throw blank();
        },
        {}
      );
      await runner.runSection('probe.ad#launch', {});
      const failure = await runner.runSection('probe.ad#probe', {}).catch((error) => error);
      expect(failure instanceof NativeCommandError).toBe(true);
      expect((failure as NativeCommandError).details.message).toContain(
        'insufficient foreground app content'
      );
      // The first try plus the whole backoff, and not one attempt more.
      expect(attempts).toBe(6);
      expect(runner.appContentRetries).toHaveLength(5);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }, 30000);

  test('a COMMAND_FAILED that is not retriable is never repeated', async () => {
    const base = await harness();
    try {
      let attempts = 0;
      const runner = new NativeRunner(
        suite,
        base,
        '/unused',
        async (args) => {
          if (args[0] !== 'wait') return {};
          attempts++;
          throw new NativeCommandError({
            code: 'COMMAND_FAILED',
            message: 'Selector did not match: role="button" id="launch-scene-skip"',
            details: { reason: 'selector_not_found' },
          });
        },
        {}
      );
      await runner.runSection('probe.ad#launch', {});
      const failure = await runner.runSection('probe.ad#probe', {}).catch((error) => error);
      expect(failure instanceof NativeCommandError).toBe(true);
      expect(attempts).toBe(1);
      expect(runner.appContentRetries).toHaveLength(0);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test('a blank foreground past the launch window is the flow failing, not the app arriving', async () => {
    const base = await harness();
    try {
      let attempts = 0;
      const runner = new NativeRunner(
        suite,
        base,
        '/unused',
        async (args) => {
          if (args[0] !== 'wait') return {};
          attempts++;
          // Only the seventh step finds nothing, and by then the window
          // -- six steps -- has closed behind it.
          if (attempts >= 7) throw blank();
          return {};
        },
        {}
      );
      const failure = await runner.runSection('probe.ad#late', {}).catch((error) => error);
      expect(failure instanceof NativeCommandError).toBe(true);
      expect(attempts).toBe(7);
      expect(runner.appContentRetries).toHaveLength(0);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }, 20000);
});

describe('scoped native-ref press host contract (no App render simulation)', () => {
  const identity = 'id=agent-tool-toggle label="read · 71ms · Expand tool call"';
  const command = `press ${JSON.stringify(identity)} --within-id "child-card"\n`;
  const capture = () => ({
    appBundleId: 'dev.osuki.muqun',
    truncated: false,
    refsGeneration: 41,
    androidSnapshot: {},
    nodes: [
      {
        index: 0,
        ref: 'e1',
        bundleId: 'dev.osuki.muqun',
        type: 'android.widget.ScrollView',
        rect: { x: 0, y: 400, width: 1000, height: 1600 },
      },
      { index: 1, ref: 'e2', parentIndex: 0, identifier: 'main-card', bundleId: 'dev.osuki.muqun' },
      {
        index: 2,
        ref: 'e3',
        parentIndex: 1,
        identifier: 'agent-tool-toggle',
        label: 'read · 71ms · Expand tool call',
        type: 'android.widget.Button',
        bundleId: 'dev.osuki.muqun',
        hittable: false,
        visibleToUser: true,
        interactionBlocked: 'covered',
        rect: { x: 20, y: 900, width: 320, height: 118 },
      },
      {
        index: 3,
        ref: 'e4',
        parentIndex: 0,
        identifier: 'child-card',
        bundleId: 'dev.osuki.muqun',
      },
      {
        index: 4,
        ref: 'e5',
        parentIndex: 3,
        identifier: 'agent-tool-toggle',
        label: 'read · 71ms · Expand tool call',
        type: 'android.widget.Button',
        bundleId: 'dev.osuki.muqun',
        hittable: true,
        visibleToUser: true,
        rect: { x: 53, y: 758, width: 320, height: 118 },
      },
    ],
  });
  const run = async (
    text: string,
    invoke: (args: string[]) => Promise<Record<string, unknown>>
  ) => {
    const base = await mkdtemp(path.join(tmpdir(), 'muqun-e2e-scoped-ref-'));
    try {
      await writeFile(path.join(base, 'scope.ad'), text);
      await new NativeRunner(suite, base, '/unused', invoke, {}).runSection('scope.ad', {});
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  };

  test('actual parser uses a fresh guarded capture per press, ancestry and generation pin', async () => {
    const calls: string[][] = [];
    let snapshots = 0;
    await run(command + command, async (args) => {
      calls.push(args);
      if (args[0] === 'snapshot') {
        const data = capture();
        data.refsGeneration += snapshots++;
        data.nodes[4].ref = `e${100 + snapshots}`;
        return data;
      }
      return args[0] === 'alert' ? { kind: 'alertStatus', alert: null } : {};
    });
    expect(calls).toEqual([
      ['snapshot'],
      ['alert', 'get'],
      ['press', '@e101~s41'],
      ['snapshot'],
      ['alert', 'get'],
      ['press', '@e102~s42'],
    ]);
  });

  test('malformed scoped grammar rejects before any IO', async () => {
    for (const text of [
      `scroll up --within-id child-card`,
      `press --within-id child-card ${JSON.stringify(identity)}`,
      `press ${JSON.stringify(identity)} --within-id ""`,
      `press ${JSON.stringify(identity)} --within-id child-card --count 2`,
    ]) {
      let calls = 0;
      await expect(
        run(text, async () => {
          calls++;
          return {};
        })
      ).rejects.toThrow('Scoped press requires');
      expect(calls).toBe(0);
    }
  });

  test('missing, ambiguous, cyclic, stale, covered, offscreen and incomplete captures never press', async () => {
    const bad: ((data: ReturnType<typeof capture>) => void)[] = [
      (d) => {
        d.nodes[3].identifier = 'missing';
      },
      (d) => {
        d.nodes.push({ ...d.nodes[3], index: 5 });
      },
      (d) => {
        d.nodes[4].label = 'Different';
      },
      (d) => {
        d.nodes.push({ ...d.nodes[4], index: 5, ref: 'e6' });
      },
      (d) => {
        d.nodes[4].parentIndex = 99;
      },
      (d) => {
        d.nodes[4].parentIndex = 4;
      },
      (d) => {
        d.nodes[2].index = 4;
      },
      (d) => {
        d.nodes[4].ref = 'e5~s40';
      },
      (d) => {
        d.nodes[4].ref = '';
      },
      (d) => {
        d.nodes[2].ref = d.nodes[4].ref;
      },
      (d) => {
        d.refsGeneration = Number.NaN;
      },
      (d) => {
        d.nodes[4].hittable = false;
      },
      (d) => {
        d.nodes[4].visibleToUser = false;
      },
      (d) => {
        d.nodes[4].interactionBlocked = 'covered';
      },
      (d) => {
        d.nodes[4].rect!.y = 2100;
      },
      (d) => {
        d.truncated = true;
      },
      (d) => {
        d.appBundleId = 'other.app';
      },
      (d) => {
        d.nodes[4].bundleId = 'other.app';
      },
    ];
    for (const change of bad) {
      const data = capture();
      change(data);
      const calls: string[][] = [];
      await expect(
        run(command, async (args) => {
          calls.push(args);
          return args[0] === 'snapshot' ? data : { kind: 'alertStatus', alert: null };
        })
      ).rejects.toThrow('Scoped press');
      expect(calls.some((args) => args[0] === 'press' || args[0] === 'gesture')).toBe(false);
    }
  });

  test('unexpected foreground alert blocks scope resolution and press', async () => {
    const calls: string[][] = [];
    await expect(
      run(command, async (args) => {
        calls.push(args);
        return args[0] === 'snapshot'
          ? capture()
          : { kind: 'alertStatus', alert: { title: 'Trust this computer?', buttons: ['Allow'] } };
      })
    ).rejects.toThrow('Unexpected Android alert');
    expect(calls).toEqual([['snapshot'], ['alert', 'get']]);
  });

  const brokenUpperChains: [string, (data: ReturnType<typeof capture>) => void][] = [
    [
      'scope missing parent',
      (d) => {
        d.nodes[3].parentIndex = 99;
      },
    ],
    [
      'scope self cycle',
      (d) => {
        d.nodes[3].parentIndex = 3;
      },
    ],
    [
      'root missing parent',
      (d) => {
        d.nodes[0].parentIndex = 99;
      },
    ],
    [
      'root self cycle',
      (d) => {
        d.nodes[0].parentIndex = 0;
      },
    ],
    [
      'scope upper missing parent',
      (d) => {
        d.nodes[3].parentIndex = 5;
        d.nodes.push({
          index: 5,
          ref: 'e6',
          parentIndex: 99,
          identifier: 'upper-scope',
          bundleId: 'dev.osuki.muqun',
        });
      },
    ],
    [
      'scope upper cycle',
      (d) => {
        d.nodes[3].parentIndex = 5;
        d.nodes.push({
          index: 5,
          ref: 'e6',
          parentIndex: 3,
          identifier: 'upper-scope',
          bundleId: 'dev.osuki.muqun',
        });
      },
    ],
    [
      'negative scope parent',
      (d) => {
        d.nodes[3].parentIndex = -1;
      },
    ],
    [
      'noninteger scope parent',
      (d) => {
        d.nodes[3].parentIndex = 0.5;
      },
    ],
    [
      'nonfinite scope index',
      (d) => {
        d.nodes[3].index = Number.NaN;
      },
    ],
    [
      'negative target index',
      (d) => {
        d.nodes[4].index = -1;
      },
    ],
    [
      'noninteger root index',
      (d) => {
        d.nodes[0].index = 0.5;
      },
    ],
  ];
  for (const [name, change] of brokenUpperChains) {
    test(`complete chain regression: ${name} fails before mutation`, async () => {
      const data = capture();
      data.nodes[2].label = 'Unrelated parent control';
      change(data);
      const calls: string[][] = [];
      await expect(
        run(command, async (args) => {
          calls.push(args);
          return args[0] === 'snapshot' ? data : { kind: 'alertStatus', alert: null };
        })
      ).rejects.toThrow('Scoped press');
      expect(calls).toEqual([['snapshot'], ['alert', 'get']]);
    });
  }

  test('approved permission dismissal selects from the POST-dismiss capture only', async () => {
    let snapshots = 0,
      alerts = 0;
    const presses: string[][] = [];
    await run(command, async (args) => {
      if (args[0] === 'snapshot') {
        const data = capture();
        data.refsGeneration += snapshots++;
        return data;
      }
      if (args[0] === 'alert' && args[1] === 'get')
        return {
          kind: 'alertStatus',
          alert:
            alerts++ === 0
              ? {
                  title: 'Allow Muqun notifications?',
                  source: 'permission',
                  packageName: 'com.android.permissioncontroller',
                  buttons: ["Don't allow", 'Allow'],
                }
              : null,
        };
      if (args[0] === 'press') presses.push(args);
      return {};
    });
    expect(snapshots).toBe(2);
    expect(presses).toEqual([['press', '@e5~s42']]);
  });

  test('native stale-ref rejection propagates once without selector/coordinate fallback', async () => {
    const stale = new NativeCommandError({
      code: 'STALE_REF',
      message: 'snapshot generation changed',
    });
    const presses: string[][] = [];
    const failure = await run(command, async (args) => {
      if (args[0] === 'snapshot') return capture();
      if (args[0] === 'alert') return { kind: 'alertStatus', alert: null };
      presses.push(args);
      throw stale;
    }).catch((error) => error);
    expect(failure).toBe(stale);
    expect(presses).toEqual([['press', '@e5~s41']]);
  });
});

describe('stable wait capture recovery', () => {
  const stalled = (captures: number) =>
    new NativeCommandError({
      code: 'COMMAND_FAILED',
      details: { reason: 'wait_stable_timeout', captureStalled: true, captures },
    });
  const run = async (
    commands: string,
    invoke: (args: string[]) => Promise<Record<string, unknown>>
  ) => {
    const base = await mkdtemp(path.join(tmpdir(), 'e2e-stable-capture-'));
    try {
      await writeFile(path.join(base, 'probe.ad'), commands);
      const runner = new NativeRunner(suite, base, '/unused', invoke, {});
      await runner.runSection('probe.ad', {});
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  };

  for (const captures of [0, 1, 3]) {
    test(`reacquires a stable verdict after a stalled capture with ${captures} earlier trees`, async () => {
      const calls: string[][] = [];
      let waits = 0;
      await run('open dev.osuki.muqun --relaunch\nwait stable 400 5000\n', async (args) => {
        calls.push(args);
        if (args[0] === 'wait' && ++waits === 1) throw stalled(captures);
        return { waitedMs: 451, captures: 2, nodeCount: 14 };
      });
      expect(calls).toEqual([
        ['open', 'dev.osuki.muqun', '--relaunch'],
        ['wait', 'stable', '400', '5000'],
        ['wait', 'stable', '400', '5000'],
      ]);
    });
  }

  test('the second stalled capture fails without a third attempt', async () => {
    let attempts = 0;
    const second = stalled(2);
    const result = await run('wait stable 400 5000\n', async () => {
      attempts++;
      throw attempts === 1 ? stalled(3) : second;
    }).catch((error) => error);
    expect(result).toBe(second);
    expect(attempts).toBe(2);
  });

  test('ordinary instability and unrelated errors fail without retry', async () => {
    for (const error of [
      new NativeCommandError({
        code: 'COMMAND_FAILED',
        details: { reason: 'wait_stable_timeout', captures: 8 },
      }),
      new NativeCommandError({
        code: 'COMMAND_FAILED',
        details: { reason: 'wait_stable_timeout', captureStalled: false, captures: 3 },
      }),
      new NativeCommandError({
        code: 'COMMAND_FAILED',
        details: { reason: 'predicate_failed', captureStalled: true },
      }),
      new NativeCommandError({
        code: 'INVALID_ARGS',
        details: { reason: 'wait_stable_timeout', captureStalled: true },
      }),
      new Error('captureStalled'),
    ]) {
      let attempts = 0;
      const result = await run('wait stable 400 5000\n', async () => {
        attempts++;
        throw error;
      }).catch((failure) => failure);
      expect(result).toBe(error);
      expect(attempts).toBe(1);
    }
  });

  test('a stable verdict does not bypass the following assertion', async () => {
    let waits = 0;
    await expect(
      run('wait stable 400 5000\nis visible id="required"\n', async (args) => {
        if (args[0] === 'wait') {
          if (++waits === 1) throw stalled(3);
          return { waitedMs: 451, captures: 2, nodeCount: 14 };
        }
        return { pass: false };
      })
    ).rejects.toThrow();
    expect(waits).toBe(2);
  });

  test('capture recovery never repeats a mutation or another observation command', async () => {
    for (const command of ['press id="done"', 'snapshot', 'wait id="done" 5000']) {
      let attempts = 0;
      const error = stalled(3);
      const result = await run(`${command}\n`, async (args) => {
        // A mutation's normal foreground guard is allowed to inspect first.
        if (command.startsWith('press') && args[0] === 'snapshot')
          return { nodes: [{ ...node, type: 'Button', identifier: 'done' }] };
        attempts++;
        throw error;
      }).catch((failure) => failure);
      expect(result).toBe(error);
      expect(attempts).toBe(1);
    }
  });
});
