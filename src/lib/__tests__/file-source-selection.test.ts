import { expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { declaration, transpile } from '../../test-support/production-source';
import {
  isHostPathSource,
  normalizeHostPathSource,
  parseHostPathReference,
  splitHostPathLocation,
} from '../message-images';
import { sessionAssetsFromResponse, type SessionAsset } from '../session-assets';
import { mcpFileAssets } from '../mcp-file-reference';
import { probeTouchedComputers, type TouchedComputersSnapshot } from '../touched-computers';

class Choice extends Error {
  constructor(
    readonly path: string,
    readonly targetLine?: number
  ) {
    super('choose');
  }
}

function resolver(status: number, selection: boolean, changed = false) {
  let owner = 'osk';
  const calls: string[] = [];
  const resolve = runInNewContext(
    transpile(
      `${declaration('src/lib/gateway-client.ts', 'resolveAgentFileAsset')}\nresolveAgentFileAsset`
    ),
    {
      isHostPathSource,
      normalizeHostPathSource,
      sessionAssetsFromResponse,
      FileComputerSelection: Choice,
      configuredGatewayServerId: () => owner,
      assertFileGateway: (expected: string) => {
        if (expected !== owner) throw new Error('changed');
      },
      isDemoActive: () => false,
      assetFromUploadedFile: () => undefined,
      gatewayUrl: (path: string) => path,
      gatewayAuthHeaders: () => ({}),
      gatewayFetch: async (url: string) => {
        calls.push(url);
        if (url === '/health')
          return Response.json({
            capabilities: [
              'agent_file_assets',
              ...(selection ? ['agent_file_source_selection_v1'] : []),
            ],
          });
        if (changed) owner = 'other';
        return Response.json(
          { data: { file_source: { state: 'choose_computer', path: '/Users/me/movie.mp4' } } },
          { status }
        );
      },
    }
  ) as (asid: string, uri: string, signal: AbortSignal, owner: string) => Promise<unknown>;
  return {
    calls,
    resolve,
    run: () => resolve('session', '/Users/me/movie.mp4', new AbortController().signal, 'osk'),
  };
}

test('only a negotiated Gateway decision requests a file source choice', async () => {
  const current = resolver(200, true);
  const result = await current.run().then(
    () => null,
    (error: unknown) => error
  );
  expect(result).toMatchObject({ path: '/Users/me/movie.mp4' });
  expect(current.calls[1]).toContain('/file-source?');
  const legacy = resolver(200, false);
  await expect(legacy.run()).rejects.toThrow('File output unavailable');
  expect(legacy.calls[1]).toContain('/file-asset?');
});

test('authorization failures and ownership changes never become a source choice', async () => {
  for (const status of [401, 403, 404, 500]) {
    await expect(resolver(status, true).run()).rejects.toThrow(`HTTP ${status}`);
  }
  await expect(resolver(200, true, true).run()).rejects.toThrow('changed');
});

test('a chosen computer uses the existing paired-file reader without forwarding credentials', async () => {
  const calls: unknown[] = [];
  const resolve = runInNewContext(
    transpile(
      `${declaration('src/lib/gateway-client.ts', 'resolveComputerFile')}\nresolveComputerFile`
    ),
    {
      mcpFileAssets,
      resolveMcpFileAsset: async (asset: unknown) => {
        calls.push(asset);
        return asset;
      },
    }
  ) as (path: string, serverId: string, signal: AbortSignal) => Promise<unknown>;
  const signal = new AbortController().signal;
  await resolve('/Users/me/document.unknown', 'mini', signal);
  expect(calls[0]).toMatchObject({
    mcpFile: { serverId: 'mini', path: '/Users/me/document.unknown' },
  });
  await expect(resolve('//evil/secret', 'mini', signal)).rejects.toThrow('Invalid file reference');
  await expect(resolve('/tmp/file', 'https://evil', signal)).rejects.toThrow(
    'Invalid file reference'
  );
  expect(calls).toHaveLength(1);
});

test('sandbox: file links strip their scheme before querying the Gateway and reject foreign hosts', async () => {
  const signal = new AbortController().signal;
  for (const [input, expectedPath] of [
    ['sandbox:/home/ryu/Documents/半刻留白/README.md', '/home/ryu/Documents/半刻留白/README.md'],
    ['sandbox:///home/ryu/Documents/README.md', '/home/ryu/Documents/README.md'],
    ['sandbox://localhost/home/ryu/Documents/README.md', '/home/ryu/Documents/README.md'],
    ['sandbox:~/Documents/README.md', '~/Documents/README.md'],
  ] as const) {
    const current = resolver(200, false);
    await expect(current.resolve('session', input, signal, 'osk')).rejects.toThrow(
      'File output unavailable'
    );
    expect(current.calls[1]).toBe(
      `/api/agent-sessions/session/file-asset?uri=${encodeURIComponent(expectedPath)}`
    );
  }
  const blocked = resolver(200, false);
  await expect(
    blocked.resolve('session', 'sandbox://evil.example/etc/passwd', signal, 'osk')
  ).rejects.toThrow('File output unavailable');
  expect(blocked.calls).toEqual([]);
});

test('line-number suffixes are parsed and stripped cleanly before querying the Gateway or remote computer', async () => {
  expect(parseHostPathReference('notes.md:64')).toEqual({ path: 'notes.md', line: 64 });
  expect(parseHostPathReference('/abs/path.rs:120:5')).toEqual({
    path: '/abs/path.rs',
    line: 120,
    column: 5,
  });
  expect(parseHostPathReference('file:///abs/path.rs#L64-L80')).toEqual({
    path: '/abs/path.rs',
    line: 64,
  });
  expect(parseHostPathReference('sandbox:/abs/path.rs#L12C4')).toEqual({
    path: '/abs/path.rs',
    line: 12,
    column: 4,
  });
  expect(parseHostPathReference('file:///project/report%3A10')).toEqual({
    path: '/project/report:10',
  });
  expect(parseHostPathReference('/project/report:latest')).toEqual({
    path: '/project/report:latest',
  });
  expect(splitHostPathLocation('/project/report:0')).toEqual({ path: '/project/report:0' });
  expect(parseHostPathReference('sandbox://evil.example/etc/passwd:64')).toBeNull();
  expect(parseHostPathReference('file://evil.example/etc/passwd#L12')).toBeNull();

  const signal = new AbortController().signal;
  for (const [input, expectedPath, expectedLine] of [
    ['notes.md:64', 'notes.md', 64],
    ['/abs/path.rs:120:5', '/abs/path.rs', 120],
    ['file:///abs/path.rs#L64-L80', '/abs/path.rs', 64],
  ] as const) {
    const current = resolver(200, true);
    const err = await current.resolve('session', input, signal, 'osk').then(
      () => null,
      (error: unknown) => error
    );
    expect(current.calls[1]).toBe(
      `/api/agent-sessions/session/file-source?uri=${encodeURIComponent(expectedPath)}`
    );
    expect(err).toMatchObject({ path: '/Users/me/movie.mp4', targetLine: expectedLine });
  }

  const remoteCalls: unknown[] = [];
  const resolveRemote = runInNewContext(
    transpile(
      `${declaration('src/lib/gateway-client.ts', 'resolveComputerFile')}\nresolveComputerFile`
    ),
    {
      mcpFileAssets,
      resolveMcpFileAsset: async (asset: SessionAsset) => {
        remoteCalls.push(asset);
        return asset;
      },
    }
  ) as (path: string, serverId: string, signal: AbortSignal) => Promise<SessionAsset>;

  const remote = await resolveRemote('/Users/me/notes.md:64', 'mini', signal);
  expect(remote.path).toBe('/Users/me/notes.md');
  expect(remote.line).toBe(64);
  await expect(resolveRemote('/tmp/../etc/passwd', 'mini', signal)).rejects.toThrow(
    'Invalid file reference'
  );
  await expect(resolveRemote('~/../secret', 'mini', signal)).rejects.toThrow(
    'Invalid file reference'
  );
  expect(remoteCalls).toHaveLength(1);
});

test('FileComputerPicker auto-probes touched paired computers before prompting and enforces scope & security', async () => {
  const pickerSource = 'src/components/file-computer-picker.tsx';
  class NotOnComputer extends Error {}

  type PickerChoice = {
    scopeKey: string;
    path: string;
    computers: { serverId: string; label: string; current?: boolean }[];
    otherComputers?: { serverId: string; label: string }[];
    caption?: string;
    finish: (id: string | null) => void;
  };

  function createPickerHarness(options: {
    touched: TouchedComputersSnapshot;
    gateways: { serverId: string; label: string }[];
    path?: string;
    line?: number;
    probe: (path: string, serverId: string, signal: AbortSignal) => Promise<SessionAsset>;
  }) {
    let scope = 'sess-1';
    let choice: PickerChoice | null = null;
    const pending = new Map<() => void, string>();
    const probeCalls: string[] = [];
    let onChoice: ((value: PickerChoice) => void) | null = null;

    const resolve = runInNewContext(
      transpile(`
      ${declaration(pickerSource, 'requireFileSelectionScope')}
      ${declaration(pickerSource, 'cancelFileSelections')}
      (scopeKey) => {
        ${declaration(pickerSource, 'resolve')}
        return resolve;
      }
    `),
      {
        pending,
        readScope: () => scope,
        readTouched: () => options.touched,
        probeTouchedComputers,
        FileComputerSelection: Choice,
        FileNotOnComputer: NotOnComputer,
        notFoundOn: (label: string) => `Not found on ${label}.`,
        t: (strings: TemplateStringsArray, ...values: unknown[]) =>
          strings.reduce((acc, part, index) => acc + part + String(values[index] ?? ''), ''),
        setChoice: (next: typeof choice | ((prev: typeof choice) => typeof choice)) => {
          choice = typeof next === 'function' ? next(choice) : next;
          if (choice && onChoice) {
            const cb = onChoice;
            onChoice = null;
            cb(choice);
          }
        },
        resolveAgentFileAsset: async () => {
          throw new Choice(options.path ?? '/Users/ryu/notes.md', options.line);
        },
        loadGateways: async () => options.gateways,
        resolveComputerFile: async (path: string, serverId: string, signal: AbortSignal) => {
          probeCalls.push(serverId);
          return options.probe(path, serverId, signal);
        },
      }
    )('sess-1') as (
      asid: string,
      uri: string,
      signal: AbortSignal,
      serverId: string
    ) => Promise<SessionAsset>;

    return {
      resolve,
      probeCalls,
      choice: () => choice,
      changeScope: (next: string) => {
        scope = next;
      },
      waitChoice: () =>
        choice
          ? Promise.resolve(choice)
          : new Promise<PickerChoice>((accept) => {
              onChoice = accept;
            }),
    };
  }

  const fakeAsset = (serverId: string, path = '/Users/ryu/notes.md'): SessionAsset => ({
    id: `mcp:${serverId}:${path}`,
    path,
    name: 'notes.md',
    kind: 'markdown',
    mime: 'text/markdown',
    size: 100,
    modified_unix_ms: 0,
    previewable: true,
    mcpFile: { serverId, path },
  });

  // 1. Exactly one touched computer has the file -> opens directly without modal; untouched computer never probed.
  const single = createPickerHarness({
    touched: { serverIds: ['mini'], families: new Map() },
    gateways: [
      { serverId: 'desk', label: 'Desk' },
      { serverId: 'mini', label: 'Mini' },
      { serverId: 'spare', label: 'Spare' },
    ],
    line: 64,
    probe: async (path, serverId) => fakeAsset(serverId, path),
  });
  const directResult = await single.resolve(
    'sess-1',
    '/Users/ryu/notes.md:64',
    new AbortController().signal,
    'desk'
  );
  expect(single.probeCalls).toEqual(['mini']);
  expect(single.choice()).toBeNull();
  expect(directResult.mcpFile?.serverId).toBe('mini');
  expect(directResult.computerLabel).toBe('Mini');
  expect(directResult.line).toBe(64);

  // 2. Multiple touched computers have the file -> prompts only with matches + offers untouched paired computer to widen.
  const multi = createPickerHarness({
    touched: { serverIds: ['mini', 'studio'], families: new Map() },
    gateways: [
      { serverId: 'desk', label: 'Desk' },
      { serverId: 'mini', label: 'Mini' },
      { serverId: 'studio', label: 'Studio' },
      { serverId: 'spare', label: 'Spare' },
    ],
    probe: async (path, serverId) => fakeAsset(serverId, path),
  });
  const multiPromise = multi.resolve(
    'sess-1',
    '/Users/ryu/notes.md',
    new AbortController().signal,
    'desk'
  );
  const multiChoice = await multi.waitChoice();
  expect(multi.probeCalls).toEqual(['mini', 'studio']);
  expect(multiChoice.computers.map((c) => c.serverId)).toEqual(['mini', 'studio']);
  expect(multiChoice.otherComputers?.map((c) => c.serverId)).toEqual(['spare']);
  multiChoice.finish('studio');
  const multiAsset = await multiPromise;
  expect(multiAsset.mcpFile?.serverId).toBe('studio');
  expect(multiAsset.computerLabel).toBe('Studio');
  // Reused the already-probed match without an extra roundtrip.
  expect(multi.probeCalls).toEqual(['mini', 'studio']);

  // 3. Not found on any touched computer and no other paired computer -> throws FileNotOnComputer naming checked computers.
  const none = createPickerHarness({
    touched: { serverIds: ['mini'], families: new Map() },
    gateways: [
      { serverId: 'desk', label: 'Desk' },
      { serverId: 'mini', label: 'Mini' },
    ],
    probe: async () => {
      throw new Error('File unavailable (HTTP 404)');
    },
  });
  await expect(
    none.resolve('sess-1', '/Users/ryu/notes.md', new AbortController().signal, 'desk')
  ).rejects.toThrow('Not found on Desk, Mini.');
  expect(none.choice()).toBeNull();

  // 4. Scope change while probing cancels immediately without opening or prompting.
  const cancelled = createPickerHarness({
    touched: { serverIds: ['mini'], families: new Map() },
    gateways: [
      { serverId: 'desk', label: 'Desk' },
      { serverId: 'mini', label: 'Mini' },
    ],
    probe: async (path, serverId) => {
      cancelled.changeScope('sess-2');
      return fakeAsset(serverId, path);
    },
  });
  await expect(
    cancelled.resolve('sess-1', '/Users/ryu/notes.md', new AbortController().signal, 'desk')
  ).rejects.toThrow('Operation cancelled');
  expect(cancelled.choice()).toBeNull();
});
