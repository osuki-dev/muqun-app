import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Modal, ScrollView, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Text, useThemeTokens } from '@osuki-dev/ui';
import { useLingui } from '@lingui/react/macro';
import { ComputerIcon, CloseIcon } from '@/icons';
import { AgentActionMenu } from './agent-action-menu';
import { loadGateways } from '@/lib/gateway-storage';
import { useLatestReader } from '@/hooks/use-render-refs';
import {
  FileComputerSelection,
  readAssetImageSource,
  resolveAgentFileAsset,
  resolveComputerFile,
  resolveMcpFileAsset,
  type AssetImageSource,
} from '@/lib/gateway-client';
import { normalizeHostPathSource } from '@/lib/message-images';
import type { SessionAsset } from '@/lib/session-assets';
import {
  AUTO_REMOTE_IMAGES,
  AUTO_REMOTE_IMAGE_MAX_BYTES,
  isRemoteImagePath,
  probeTouchedComputers,
  resolvesInPlace,
  type TouchedComputersSnapshot,
} from '@/lib/touched-computers';

/** The file is not on the session's computer and no other computer can be asked. */
export class FileNotOnComputer extends Error {}

const EMPTY_TOUCHED: TouchedComputersSnapshot = Object.freeze({
  serverIds: Object.freeze([]),
  families: new Map(),
});

const FileResolver = createContext<typeof resolveAgentFileAsset>(resolveAgentFileAsset);
const TouchedComputers = createContext<TouchedComputersSnapshot>(EMPTY_TOUCHED);

export type RemoteHostImageResult =
  | { kind: 'local'; asset: SessionAsset }
  | {
      kind: 'remote';
      asset: SessionAsset;
      source: AssetImageSource;
      serverId: string;
      computerLabel: string;
    }
  | { kind: 'missing' };

export interface RemoteHostImageLoader {
  loadHostImage: (
    asid: string,
    rawUri: string,
    signal: AbortSignal,
    serverId: string | null
  ) => Promise<RemoteHostImageResult>;
  loadPresentedImage: (asset: SessionAsset, signal: AbortSignal) => Promise<RemoteHostImageResult>;
}

const NOOP_IMAGE_LOADER: RemoteHostImageLoader = {
  loadHostImage: async () => ({ kind: 'missing' }),
  loadPresentedImage: async () => ({ kind: 'missing' }),
};

const RemoteImageLoaderContext = createContext<RemoteHostImageLoader>(NOOP_IMAGE_LOADER);

interface ComputerOption {
  serverId: string;
  label: string;
  current?: boolean;
}

type Choice = {
  scopeKey: string;
  path: string;
  /** The computers initially offered in the picker modal. */
  computers: ComputerOption[];
  /** Paired computers not yet asked, revealed if the user taps "Look on other computers". */
  otherComputers?: ComputerOption[];
  /** Override caption explaining why the picker is shown. */
  caption?: string;
  finish: (serverId: string | null) => void;
};

function requireFileSelectionScope(scopeKey: string, readScope: () => string, signal: AbortSignal) {
  if (signal.aborted || readScope() !== scopeKey) throw new Error('Operation cancelled');
}

function cancelFileSelections(pending: Map<() => void, string>, scopeKey: string) {
  for (const [cancel, owner] of pending) if (owner === scopeKey) cancel();
}

const REMOTE_IMAGE_CACHE_LIMIT = 64;

function createRemoteHostImageLoader(options: {
  scopeKey: string;
  readScope: () => string;
  readTouched: () => TouchedComputersSnapshot;
  imageCache: Map<string, RemoteHostImageResult>;
  imageInflight: Map<string, Promise<RemoteHostImageResult>>;
  autoImageCounts: Map<string, number>;
}): RemoteHostImageLoader {
  const { scopeKey, readScope, readTouched, imageCache, imageInflight, autoImageCounts } = options;

  const storeCache = (key: string, value: RemoteHostImageResult) => {
    if (imageCache.size >= REMOTE_IMAGE_CACHE_LIMIT) {
      const oldest = imageCache.keys().next().value;
      if (oldest !== undefined) imageCache.delete(oldest);
    }
    imageCache.set(key, value);
    return value;
  };

  const loadHostImage: RemoteHostImageLoader['loadHostImage'] = async (
    asid,
    rawUri,
    signal,
    serverId
  ) => {
    const bare = normalizeHostPathSource(rawUri);
    if (!bare || !isRemoteImagePath(bare)) return { kind: 'missing' };
    const touched = readTouched();
    const cacheKey = `${scopeKey}:host:${bare}:${touched.serverIds.join(',')}`;
    const hit = imageCache.get(cacheKey);
    if (hit) return hit;
    const existing = imageInflight.get(cacheKey);
    if (existing) return existing;

    const task = (async (): Promise<RemoteHostImageResult> => {
      try {
        requireFileSelectionScope(scopeKey, readScope, signal);
        try {
          const localAsset = await resolveAgentFileAsset(asid, bare, signal, serverId);
          requireFileSelectionScope(scopeKey, readScope, signal);
          if (localAsset.kind === 'image' && localAsset.mime.startsWith('image/')) {
            return storeCache(cacheKey, { kind: 'local', asset: localAsset });
          }
          return storeCache(cacheKey, { kind: 'missing' });
        } catch (error) {
          if (signal.aborted || readScope() !== scopeKey) return { kind: 'missing' };
          if (!(error instanceof FileComputerSelection)) return { kind: 'missing' };
          const currentTouched = readTouched();
          if (currentTouched.serverIds.length === 0) return { kind: 'missing' };
          const used = autoImageCounts.get(scopeKey) ?? 0;
          if (used >= AUTO_REMOTE_IMAGES) {
            return { kind: 'missing' };
          }
          autoImageCounts.set(scopeKey, used + 1);

          const gateways = await loadGateways();
          if (signal.aborted || readScope() !== scopeKey) return { kind: 'missing' };
          const pairedOthers = gateways
            .filter((record) => record.serverId !== serverId)
            .map((record) => record.serverId);
          if (pairedOthers.length === 0) return storeCache(cacheKey, { kind: 'missing' });

          const targetPath = error.path;
          if (!isRemoteImagePath(targetPath)) return storeCache(cacheKey, { kind: 'missing' });
          const probe = await probeTouchedComputers({
            path: targetPath,
            touched: currentTouched.serverIds,
            paired: pairedOthers,
            families: currentTouched.families,
            signal,
            probe: resolveComputerFile,
            checkScope: () => requireFileSelectionScope(scopeKey, readScope, signal),
            verifyResolvedPath: (asset) => asset.path,
          });
          if (signal.aborted || readScope() !== scopeKey) return { kind: 'missing' };
          const match = probe.matches.find(
            ({ asset }) =>
              asset.kind === 'image' &&
              asset.mime.startsWith('image/') &&
              asset.size <= AUTO_REMOTE_IMAGE_MAX_BYTES &&
              resolvesInPlace(targetPath, asset.path)
          );
          if (!match) {
            return probe.retryable
              ? { kind: 'missing' }
              : storeCache(cacheKey, { kind: 'missing' });
          }
          const source = await readAssetImageSource(match.asset, { signal });
          if (signal.aborted || readScope() !== scopeKey) return { kind: 'missing' };
          const computerLabel =
            gateways.find((record) => record.serverId === match.serverId)?.label ?? match.serverId;
          return storeCache(cacheKey, {
            kind: 'remote',
            asset: { ...match.asset, computerLabel },
            source,
            serverId: match.serverId,
            computerLabel,
          });
        }
      } catch {
        return { kind: 'missing' };
      } finally {
        imageInflight.delete(cacheKey);
      }
    })();

    imageInflight.set(cacheKey, task);
    return task;
  };

  const loadPresentedImage: RemoteHostImageLoader['loadPresentedImage'] = async (asset, signal) => {
    const ref = asset.mcpFile;
    if (!ref || asset.kind !== 'image' || !asset.mime.startsWith('image/')) {
      return { kind: 'missing' };
    }
    if (asset.size > AUTO_REMOTE_IMAGE_MAX_BYTES) return { kind: 'missing' };
    const cacheKey = `${scopeKey}:presented:${ref.serverId}:${ref.path ?? ref.uploadName ?? asset.id}`;
    const hit = imageCache.get(cacheKey);
    if (hit) return hit;
    const existing = imageInflight.get(cacheKey);
    if (existing) return existing;

    const task = (async (): Promise<RemoteHostImageResult> => {
      try {
        requireFileSelectionScope(scopeKey, readScope, signal);
        const resolved = ref.path ? await resolveMcpFileAsset(asset, signal) : asset;
        if (signal.aborted || readScope() !== scopeKey) return { kind: 'missing' };
        if (
          resolved.kind !== 'image' ||
          !resolved.mime.startsWith('image/') ||
          resolved.size > AUTO_REMOTE_IMAGE_MAX_BYTES
        ) {
          return storeCache(cacheKey, { kind: 'missing' });
        }
        const source = await readAssetImageSource(resolved, { signal });
        if (signal.aborted || readScope() !== scopeKey) return { kind: 'missing' };
        const gateways = await loadGateways();
        const computerLabel =
          gateways.find((record) => record.serverId === ref.serverId)?.label ?? ref.serverId;
        return storeCache(cacheKey, {
          kind: 'remote',
          asset: { ...resolved, computerLabel },
          source,
          serverId: ref.serverId,
          computerLabel,
        });
      } catch {
        return { kind: 'missing' };
      } finally {
        imageInflight.delete(cacheKey);
      }
    })();

    imageInflight.set(cacheKey, task);
    return task;
  };

  return { loadHostImage, loadPresentedImage };
}

/**
 * Displays a Gateway-requested choice; path resolution and authorization stay on the host.
 * When `touchedComputers` is provided, automatically probes ONLY the paired computers this
 * session worked on before falling back to a manual computer prompt.
 */
export function FileComputerPicker({
  children,
  scopeKey = '',
  touchedComputers = EMPTY_TOUCHED,
}: {
  children: ReactNode;
  scopeKey?: string;
  touchedComputers?: TouchedComputersSnapshot;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [widened, setWidened] = useState(false);
  const [pending] = useState(() => new Map<() => void, string>());
  const [imageCache] = useState(() => new Map<string, RemoteHostImageResult>());
  const [imageInflight] = useState(() => new Map<string, Promise<RemoteHostImageResult>>());
  const [autoImageCounts] = useState(() => new Map<string, number>());
  const readScope = useLatestReader(scopeKey);
  const readTouched = useLatestReader(touchedComputers);
  const activeChoice = choice?.scopeKey === scopeKey ? choice : null;
  const currentLabel = activeChoice?.computers.find((computer) => computer.current)?.label;
  const notFoundOn = (label: string) => t`Not found on ${label}.`;
  useEffect(() => () => cancelFileSelections(pending, scopeKey), [pending, scopeKey]);
  useEffect(() => {
    setWidened(false);
  }, [activeChoice]);
  useEffect(() => {
    imageCache.clear();
    imageInflight.clear();
    autoImageCounts.clear();
  }, [scopeKey, imageCache, imageInflight, autoImageCounts]);

  async function resolve(
    ...[asid, uri, signal, serverId]: Parameters<typeof resolveAgentFileAsset>
  ): ReturnType<typeof resolveAgentFileAsset> {
    requireFileSelectionScope(scopeKey, readScope, signal);
    try {
      const asset = await resolveAgentFileAsset(asid, uri, signal, serverId);
      requireFileSelectionScope(scopeKey, readScope, signal);
      return asset;
    } catch (error) {
      requireFileSelectionScope(scopeKey, readScope, signal);
      if (!(error instanceof FileComputerSelection) || signal.aborted) throw error;
      const gateways = await loadGateways();
      requireFileSelectionScope(scopeKey, readScope, signal);
      const others = gateways
        .filter((record) => record.serverId !== serverId)
        .map(({ serverId: id, label }) => ({ serverId: id, label }));
      // The Gateway asks only when the file is not on the session's computer;
      // that computer stays in the list (a retry) so the choice reads as
      // "not here -- which one?" rather than hiding where the session lives.
      const here = gateways.find((record) => record.serverId === serverId);
      if (!others.length)
        throw new FileNotOnComputer(
          here ? notFoundOn(here.label) : t`No other paired computer is available.`
        );
      const path = error.path;
      const line = error.targetLine;
      const labelOf = (id: string) =>
        gateways.find((record) => record.serverId === id)?.label ?? id;
      const withMeta = (asset: SessionAsset, sourceId: string): SessionAsset => {
        const computerLabel =
          asset.mcpFile && sourceId !== serverId ? labelOf(sourceId) : undefined;
        const nextLine = line !== undefined && asset.line === undefined ? line : undefined;
        if (!computerLabel && nextLine === undefined) return asset;
        return {
          ...asset,
          ...(computerLabel ? { computerLabel } : {}),
          ...(nextLine !== undefined ? { line: nextLine } : {}),
        };
      };

      const touched = typeof readTouched === 'function' ? readTouched() : null;
      let computers: ComputerOption[] = [
        ...(serverId ? [{ serverId, label: here?.label ?? t`This computer`, current: true }] : []),
        ...others,
      ];
      let otherComputers: ComputerOption[] | undefined;
      let caption: string | undefined;
      let matchedAssets: Map<string, SessionAsset> | null = null;

      if (touched && touched.serverIds.length > 0 && typeof probeTouchedComputers === 'function') {
        const probe = await probeTouchedComputers({
          path,
          touched: touched.serverIds,
          paired: others.map((option) => option.serverId),
          families: touched.families,
          signal,
          probe: resolveComputerFile,
          checkScope: () => requireFileSelectionScope(scopeKey, readScope, signal),
          verifyResolvedPath: (asset) => asset.path,
        });
        requireFileSelectionScope(scopeKey, readScope, signal);

        if (probe.matches.length === 1) {
          const single = probe.matches[0]!;
          return withMeta(single.asset, single.serverId);
        }

        if (probe.matches.length > 1) {
          matchedAssets = new Map(probe.matches.map((match) => [match.serverId, match.asset]));
          computers = probe.matches.map((match) => ({
            serverId: match.serverId,
            label: labelOf(match.serverId),
          }));
          if (probe.others.length > 0) {
            otherComputers = probe.others.map((id) => ({ serverId: id, label: labelOf(id) }));
          }
          caption = t`This file is on more than one computer.`;
        } else if (probe.probed.length > 0) {
          const checkedNames = [here?.label, ...probe.probed.map(labelOf)]
            .filter(Boolean)
            .join(', ');
          if (probe.others.length === 0 && !probe.retryable) {
            throw new FileNotOnComputer(
              checkedNames ? notFoundOn(checkedNames) : t`No other paired computer is available.`
            );
          }
          caption = checkedNames ? notFoundOn(checkedNames) : undefined;
          const remaining = probe.others.map((id) => ({ serverId: id, label: labelOf(id) }));
          const retryableChecked = probe.probed.map((id) => ({
            serverId: id,
            label: labelOf(id),
          }));
          computers = [
            ...remaining,
            ...(probe.retryable ? retryableChecked : []),
            ...(serverId
              ? [{ serverId, label: here?.label ?? t`This computer`, current: true }]
              : []),
          ];
        }
      }

      if (signal.aborted) throw new Error('Operation cancelled');
      const selected = await new Promise<string>((accept, reject) => {
        for (const previous of pending.keys()) previous();
        const finish = (id: string | null) => {
          signal.removeEventListener('abort', cancel);
          pending.delete(cancel);
          setChoice((current) => (current?.finish === finish ? null : current));
          if (id && !signal.aborted && readScope() === scopeKey) accept(id);
          else reject(new Error('Operation cancelled'));
        };
        const cancel = () => finish(null);
        pending.set(cancel, scopeKey);
        signal.addEventListener('abort', cancel, { once: true });
        setChoice({
          scopeKey,
          path,
          computers,
          ...(otherComputers ? { otherComputers } : {}),
          ...(caption ? { caption } : {}),
          finish,
        });
      });
      requireFileSelectionScope(scopeKey, readScope, signal);
      const cachedMatch = matchedAssets?.get(selected);
      if (cachedMatch) return withMeta(cachedMatch, selected);
      const asset = await resolveComputerFile(path, selected, signal);
      requireFileSelectionScope(scopeKey, readScope, signal);
      return withMeta(asset, selected);
    }
  }

  const remoteImageLoader = useMemo<RemoteHostImageLoader>(
    () =>
      createRemoteHostImageLoader({
        scopeKey,
        readScope,
        readTouched,
        imageCache,
        imageInflight,
        autoImageCounts,
      }),
    [scopeKey, readScope, readTouched, imageCache, imageInflight, autoImageCounts]
  );

  const displayedComputers = activeChoice
    ? widened && activeChoice.otherComputers
      ? [...activeChoice.computers, ...activeChoice.otherComputers]
      : activeChoice.computers
    : [];
  const canWiden = Boolean(
    activeChoice &&
    !widened &&
    activeChoice.otherComputers &&
    activeChoice.otherComputers.length > 0
  );
  const modalCaption =
    activeChoice?.caption ?? (currentLabel ? notFoundOn(currentLabel) : undefined);

  return (
    <TouchedComputers.Provider value={touchedComputers}>
      <RemoteImageLoaderContext.Provider value={remoteImageLoader}>
        <FileResolver.Provider value={resolve}>
          {children}
          <Modal
            visible={activeChoice !== null}
            transparent
            animationType="fade"
            statusBarTranslucent
            onRequestClose={() => activeChoice?.finish(null)}>
            {/* Android presses are gesture-handler presses, and a native Modal is
                outside the app's gesture root: without its own root no row in
                here, Cancel included, receives a tap. */}
            <GestureHandlerRootView
              style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: '#0008' }}>
              <View
                testID="file-computer-picker"
                style={{
                  padding: 20,
                  borderRadius: 20,
                  backgroundColor: theme.colors.background,
                  maxWidth: 520,
                  width: '100%',
                  alignSelf: 'center',
                }}>
                <Text style={{ fontSize: 20 }}>{t`Open from computer`}</Text>
                <Text numberOfLines={3} style={{ marginTop: 12 }}>
                  {activeChoice?.path}
                </Text>
                <Text variant="caption" color={theme.colors.textMuted} style={{ marginBottom: 12 }}>
                  {modalCaption ?? null}
                </Text>
                <ScrollView style={{ maxHeight: 360 }}>
                  <AgentActionMenu
                    surface="ground"
                    items={[
                      ...displayedComputers.map((computer) => ({
                        id: computer.serverId,
                        label: computer.current ? t`${computer.label} (current)` : computer.label,
                        Icon: ComputerIcon,
                        onPress: () => activeChoice?.finish(computer.serverId),
                      })),
                      ...(canWiden
                        ? [
                            {
                              id: 'widen-computers',
                              label: t`Look on other computers`,
                              Icon: ComputerIcon,
                              onPress: () => setWidened(true),
                            },
                          ]
                        : []),
                      {
                        id: 'cancel',
                        label: t`Cancel`,
                        Icon: CloseIcon,
                        onPress: () => activeChoice?.finish(null),
                      },
                    ]}
                  />
                </ScrollView>
              </View>
            </GestureHandlerRootView>
          </Modal>
        </FileResolver.Provider>
      </RemoteImageLoaderContext.Provider>
    </TouchedComputers.Provider>
  );
}

export function useFileResolver() {
  return useContext(FileResolver);
}

export function useTouchedComputers() {
  return useContext(TouchedComputers);
}

export function useRemoteHostImageLoader() {
  return useContext(RemoteImageLoaderContext);
}
