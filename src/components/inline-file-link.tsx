import {
  FileNotOnComputer,
  useFileResolver,
  useRemoteHostImageLoader,
  useTouchedComputers,
  type RemoteHostImageResult,
} from './file-computer-picker';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { ComputerIcon, PhotoFileIcon, DocumentIcon } from '@/icons';
import { useThemeTokens, useToast, Text } from '@osuki-dev/ui';
import { PressableScale } from '@/components/pressable-scale';
import { useLingui } from '@lingui/react/macro';
import { AssetViewer } from '@/components/asset-viewer';
import { ContentImage } from '@/components/content-image';
import { GatewayImageThumbnail } from '@/components/gateway-image-thumbnail';
import { ImagePreviewModal } from '@/components/image-preview-modal';
import {
  assetMessageImage,
  configuredGatewayServerId,
  resolveMcpFileAsset,
} from '@/lib/gateway-client';
import { savePreviewImage, saveSessionAsset } from '@/lib/save-file';
import { useFileActions } from '@/hooks/use-file-actions';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import type { SessionAsset } from '@/lib/session-assets';
import { AudioPlaybackError } from '@/lib/audio-playback-session';
import { normalizeHostPathSource, type MessageImageAsset } from '@/lib/message-images';
import { isRemoteImagePath } from '@/lib/touched-computers';
import {
  saveOriginalPreview,
  type PreviewImageDescriptor,
  type PreviewImageSource,
} from '@/lib/gateway-image-previews';
import { useStableHandler } from '@/hooks/use-render-refs';

/**
 * Loads a host-path image from the session's touched linked computers (or an
 * explicit `files.present` remote image) and renders it inline with a badge
 * naming the computer it came from. Falls back to `fallback` when unavailable.
 */
export function RemoteHostImage({
  asid,
  uri,
  label,
  remoteFile,
  probeLocal = false,
  block = false,
  style,
  fallback,
  loadingFallback,
}: {
  asid?: string;
  uri: string;
  label: string;
  remoteFile?: SessionAsset;
  /** Also try the session's own computer when `touchedComputers` is empty (e.g. `ToolReadImage`). */
  probeLocal?: boolean;
  block?: boolean;
  style?: StyleProp<ViewStyle>;
  fallback: ReactNode;
  /** Optional placeholder while a probe is in flight (defaults to `fallback`). */
  loadingFallback?: ReactNode;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const loader = useRemoteHostImageLoader();
  const touched = useTouchedComputers();
  const [serverId] = useState(configuredGatewayServerId);
  const [result, setResult] = useState<RemoteHostImageResult | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const normalized = normalizeHostPathSource(uri) ?? '';
  const hasPresentedImage = Boolean(
    remoteFile?.mcpFile && remoteFile.kind === 'image' && remoteFile.mime.startsWith('image/')
  );
  const canProbeHost = Boolean(
    asid && isRemoteImagePath(normalized) && (touched.serverIds.length > 0 || probeLocal)
  );
  const touchedKey = touched.serverIds.join(',');

  useEffect(() => {
    if (!hasPresentedImage && !canProbeHost) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const request =
      hasPresentedImage && remoteFile
        ? loader.loadPresentedImage(remoteFile, controller.signal)
        : loader.loadHostImage(asid ?? '', normalized, controller.signal, serverId);
    void request.then(
      (next) => {
        if (!controller.signal.aborted) setResult(next);
      },
      () => {
        if (!controller.signal.aborted) setResult({ kind: 'missing' });
      }
    );
    return () => controller.abort();
  }, [hasPresentedImage, canProbeHost, remoteFile, loader, asid, normalized, serverId, touchedKey]);

  const remoteAsset = result?.kind === 'remote' ? result.asset : null;
  const actions = useFileActions(
    label || t`Image`,
    async () => {
      if (!remoteAsset) throw new Error('Image unavailable');
      await saveSessionAsset(remoteAsset);
    },
    true
  );

  if (result?.kind === 'local') {
    const localImage = assetMessageImage(result.asset);
    if (localImage) {
      return <GatewayImageThumbnail asset={localImage} label={label} block={block} style={style} />;
    }
  }

  if (result?.kind === 'remote') {
    return (
      <View style={[styles.remoteContainer, block ? styles.blockSpacing : null]}>
        <PressableScale
          accessibilityRole="imagebutton"
          accessibilityLabel={label}
          onPress={() => setPreviewOpen(true)}
          onLongPress={actions.show}
          style={[styles.remoteFrame, style]}>
          <ContentImage
            source={result.source}
            previewable
            placeholder={<PhotoFileIcon size={20} color={theme.colors.textMuted} />}
          />
        </PressableScale>
        <View testID="remote-image-computer-badge" style={styles.computerBadge}>
          <ComputerIcon size={11} color={theme.colors.textMuted} />
          <Text variant="caption" color={theme.colors.textMuted} numberOfLines={1}>
            {result.computerLabel}
          </Text>
        </View>
        {actions.menu}
        {previewOpen ? (
          <ImagePreviewModal
            images={[
              {
                id: result.asset.id,
                uri: result.source.uri,
                cacheKey: result.source.cacheKey,
              },
            ]}
            initialIndex={0}
            onClose={() => setPreviewOpen(false)}
          />
        ) : null}
      </View>
    );
  }

  if (result === null && (hasPresentedImage || canProbeHost) && loadingFallback !== undefined) {
    return <>{loadingFallback}</>;
  }

  return <>{fallback}</>;
}

export function InlineFileLink({
  file,
  asid,
  imageAsset,
  imageSource,
  remoteFile,
}: {
  file: { uri: string; name: string; line?: number };
  asid: string;
  remoteFile?: SessionAsset;
  imageAsset?: MessageImageAsset;
  /** Already authorized by the message's thumbnail reader; never resolved here. */
  imageSource?: PreviewImageSource | null;
}) {
  if (imageAsset?.src === file.uri && imageAsset.mime.startsWith('image/'))
    return (
      <MappedImageFileLink
        key={JSON.stringify(imageAsset)}
        file={file}
        imageAsset={imageAsset}
        imageSource={imageSource ?? null}
      />
    );
  const rawLink = <RawFileLink file={file} asid={asid} remoteFile={remoteFile} />;
  const isPresentedImage = Boolean(
    remoteFile?.mcpFile && remoteFile.kind === 'image' && remoteFile.mime.startsWith('image/')
  );
  const normalized = normalizeHostPathSource(file.uri) ?? '';
  if (isPresentedImage || (asid && isRemoteImagePath(normalized))) {
    return (
      <RemoteHostImage
        asid={asid}
        uri={file.uri}
        label={file.name}
        remoteFile={remoteFile}
        fallback={rawLink}
      />
    );
  }
  return rawLink;
}

/** A mapped thumbnail, open and save all use the same Gateway descriptor. */
function MappedImageFileLink({
  file,
  imageAsset,
  imageSource,
}: {
  file: { uri: string; name: string };
  imageAsset: MessageImageAsset;
  imageSource: PreviewImageSource | null;
}) {
  const [selected, setSelected] = useState<PreviewImageDescriptor | null>(null);
  const [pending] = useState(() => new Set<AbortController>());
  useEffect(
    () => () => {
      for (const controller of pending) controller.abort();
      pending.clear();
    },
    [pending]
  );
  const actions = useFileActions(
    file.name,
    async () => {
      if (!selected) throw new Error('Image unavailable');
      const controller = new AbortController();
      pending.add(controller);
      await saveOriginalPreview(selected, savePreviewImage, controller.signal).finally(() =>
        pending.delete(controller)
      );
    },
    true
  );
  const showActions = useStableHandler((image: PreviewImageDescriptor) => {
    setSelected(image);
    actions.show();
  });
  return (
    <View style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
      <GatewayImageThumbnail
        asset={imageAsset}
        label={file.name}
        sourceOverride={imageSource}
        onLongPress={showActions}
      />
      <Text variant="caption" style={{ maxWidth: 280 }}>
        {file.name}
      </Text>
      {actions.menu}
    </View>
  );
}

/**
 * Opens one session file at a time: resolves it on the session's computer
 * (the resolver may ask which computer holds it), then shows the viewer.
 * Shared by file chips and file links drawn inline in a message's text.
 */
export function useSessionFileOpener() {
  const { t } = useLingui();
  const { showToast } = useToast();
  const [asset, setAsset] = useState<SessionAsset | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(new Set<AbortController>());
  useEffect(() => {
    const requests = pending.current;
    return () => {
      for (const controller of requests) controller.abort();
      requests.clear();
    };
  }, []);
  const load = (resolve: (signal: AbortSignal) => Promise<SessionAsset>) => {
    const controller = new AbortController();
    pending.current.add(controller);
    return resolve(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) throw new Error('Operation cancelled');
        return result;
      })
      .finally(() => pending.current.delete(controller));
  };
  const open = (resolve: (signal: AbortSignal) => Promise<SessionAsset>) => {
    if (busy) return;
    setBusy(true);
    void load(resolve)
      .then(setAsset)
      .catch((error: unknown) => {
        if (error instanceof Error && /cancel/i.test(error.message)) return;
        showToast({
          variant: 'danger',
          title: t`Could not open file`,
          message:
            error instanceof AudioPlaybackError
              ? t`Update the Gateway to open or save this file.`
              : error instanceof FileNotOnComputer
                ? error.message
                : t`Try again`,
        });
      })
      .then(() => setBusy(false));
  };
  const viewer = asset ? <AssetViewer asset={asset} onClose={() => setAsset(null)} /> : null;
  return { busy, load, open, viewer };
}

function RawFileLink({
  file,
  asid,
  remoteFile,
}: {
  file: { uri: string; name: string; line?: number };
  asid: string;
  remoteFile?: SessionAsset;
}) {
  const resolveFile = useFileResolver();
  const surfaceBackground = useSurfaceBackground();
  const { t } = useLingui();
  const theme = useThemeTokens();
  const [serverId] = useState(configuredGatewayServerId);
  const isImage = /\.(png|jpe?g|gif|webp)$/i.test(normalizeHostPathSource(file.uri) ?? file.uri);
  const opener = useSessionFileOpener();
  const resolve = async (signal: AbortSignal) => {
    const resolved = remoteFile
      ? await resolveMcpFileAsset(remoteFile, signal)
      : await resolveFile(asid, file.uri, signal, serverId);
    return file.line !== undefined && resolved.line === undefined
      ? { ...resolved, line: file.line }
      : resolved;
  };
  const actions = useFileActions(
    file.name,
    async () => saveSessionAsset(await opener.load(resolve)),
    isImage
  );
  return (
    <View style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={t`Open ${file.name}`}
        disabled={opener.busy}
        onLongPress={actions.show}
        onPress={() => opener.open(resolve)}
        style={{
          alignSelf: 'flex-start',
          maxWidth: '100%',
          minHeight: 44,
          minWidth: 44,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          paddingHorizontal: 8,
          paddingVertical: 6,
          backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
          borderRadius: 12,
        }}>
        {/* Finding the file on the computer can take seconds; the link says it
            heard the tap rather than looking dead until the viewer opens. */}
        {opener.busy ? (
          <ActivityIndicator size={14} color={theme.colors.primary} />
        ) : isImage ? (
          <PhotoFileIcon size={14} color={theme.colors.primary} />
        ) : (
          <DocumentIcon size={14} color={theme.colors.primary} />
        )}
        <Text variant="caption" style={{ flexShrink: 1 }}>
          {file.name}
        </Text>
      </PressableScale>
      {actions.menu}
      {opener.viewer}
    </View>
  );
}

const styles = StyleSheet.create({
  remoteContainer: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: 4,
  },
  blockSpacing: {
    marginVertical: 8,
  },
  remoteFrame: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    minWidth: 44,
    minHeight: 44,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  computerBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    maxWidth: 240,
  },
});
