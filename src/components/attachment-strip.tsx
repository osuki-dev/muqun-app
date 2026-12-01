import { AppIcon } from '@/icons/app-icon';
import { useLingui } from '@lingui/react/macro';
import { Spinner, useThemeTokens, Text } from '@osuki-dev/ui';
import { PressableScale } from '@/components/pressable-scale';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { useIsFocused } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { GatewayImageThumbnail } from '@/components/gateway-image-thumbnail';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import { PhotoFileIcon } from '@/icons';
import {
  describeAttachmentFailure,
  isImageAttachment,
  type PendingAttachment,
} from '@/lib/attachments';
import {
  readUploadImageSource,
  uploadImageSource,
  uploadNameFromPath,
  type AssetImageSource,
} from '@/lib/gateway-client';
import { isPdfFile } from '@/lib/session-assets';
import { videoFileMime } from '@/lib/media-file';
import { useAppActive } from '@/hooks/use-app-active';
import { StagedVideoThumbnail } from '@/components/staged-video-thumbnail';
import { DURATION, fadeIn, listLayout, zoomIn, zoomOut } from '@/lib/motion';

const TILE_SIZE = 62;
/**
 * The files staged for the next message, above the input.
 *
 * Uploading starts when a file is picked, so by the time the user reaches Send
 * these tiles are the only account of what is ready and what is not. Each one
 * therefore carries its own state and its own retry, which is what lets one
 * failed photo be dealt with without disturbing the rest of the strip.
 */
export function AttachmentStrip({
  attachments,
  onRemove,
  onRetry,
  onPreview,
  textColor,
  readOnly = false,
  previewing = false,
}: {
  attachments: PendingAttachment[];
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
  onPreview: (id: string) => void;
  textColor: string;
  /** Submission previews remain inspectable, but cannot mutate the in-flight files. */
  readOnly?: boolean;
  /** The full preview owns decoding while it covers the strip. */
  previewing?: boolean;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  // Above the early return: these tiles are painted over the composer, which is
  // itself above the artwork, so their fills follow the reader's slider.
  const surfaceBackground = useSurfaceBackground();
  const active = useAppActive();
  const focused = useIsFocused();
  const [viewport, setViewport] = useState({ width: 0, first: 0 });
  if (attachments.length === 0) return null;

  /** What the overlay is showing, for anyone who cannot see the overlay. */
  function describeStatus(status: PendingAttachment['status']): string {
    switch (status) {
      case 'pending':
        return t`queued to upload`;
      case 'uploading':
        return t`uploading`;
      case 'done':
        return t`uploaded`;
      case 'error':
        return t`upload failed`;
    }
  }

  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
      onLayout={(event) => {
        const width = event.nativeEvent.layout.width;
        setViewport((previous) => (previous.width === width ? previous : { ...previous, width }));
      }}
      onScroll={(event) => {
        const first = Math.floor(event.nativeEvent.contentOffset.x / (TILE_SIZE + 8));
        setViewport((previous) => (previous.first === first ? previous : { ...previous, first }));
      }}
      scrollEventThrottle={100}
      contentContainerStyle={styles.strip}>
      {attachments.map((attachment, index) => {
        const failed = attachment.status === 'error';
        // A file over the cap has nothing to retry: the tile says so and takes no tap.
        const retryable = failed && attachment.failure !== 'too-large';
        const reason = failed ? describeAttachmentFailure(attachment) : null;
        const isImage = isImageAttachment(attachment.mime);
        const hasLocalUri = Boolean(attachment.localUri);
        const video = hasLocalUri
          ? videoFileMime({ ...attachment, uri: attachment.localUri })
          : undefined;
        const previewable = isImage || Boolean(video) || (hasLocalUri && isPdfFile(attachment));
        const showVideoFrame =
          active &&
          focused &&
          !previewing &&
          index >= viewport.first &&
          index <= viewport.first + Math.ceil(viewport.width / (TILE_SIZE + 8));
        // A tap means retry on a failed tile and preview on anything else worth
        // looking at, so the label has to say which of the two it is.
        const status = describeStatus(attachment.status);
        const label =
          failed && !video
            ? retryable
              ? t`Retry uploading ${attachment.name}: ${reason}`
              : `${attachment.name}: ${reason}`
            : previewable
              ? t`Preview ${attachment.name}, ${status}`
              : `${attachment.name}, ${status}`;

        return (
          // A picked file used to be simply there, and a removed one simply
          // gone, with the tiles to its right jumping into the gap. The tile
          // arrives from small -- it came from a picker that was over this
          // screen a moment ago -- and the rest close the gap rather than
          // teleporting across it.
          <Animated.View
            key={attachment.id}
            entering={zoomIn('short')}
            exiting={zoomOut('micro')}
            layout={listLayout('short')}
            style={styles.tileWrap}>
            <PressableScale
              accessibilityLabel={label}
              disabled={
                !video && ((!failed && !previewable) || (failed && (!retryable || readOnly)))
              }
              pressedScale={0.94}
              onPress={() => (failed && !video ? onRetry(attachment.id) : onPreview(attachment.id))}
              style={[
                styles.tile,
                {
                  backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                },
                failed
                  ? { borderColor: theme.colors.danger, borderWidth: StyleSheet.hairlineWidth }
                  : null,
              ]}>
              {video && showVideoFrame ? (
                <StagedVideoThumbnail
                  key={attachment.localUri}
                  uri={attachment.localUri}
                  name={attachment.name}
                  mime={video}
                />
              ) : isImage && attachment.asset ? (
                <GatewayImageThumbnail
                  asset={attachment.asset}
                  label={attachment.name}
                  compact
                  interactive={false}
                  style={styles.thumbnail}
                />
              ) : isImage && hasLocalUri ? (
                <Image
                  source={{ uri: attachment.localUri }}
                  style={styles.thumbnail}
                  contentFit="contain"
                  // The decode's own fade. It was 100 ms, which is not a step
                  // on any scale this app uses; `micro` is the token for a
                  // state flip you should barely notice, which is what this is.
                  transition={DURATION.micro}
                />
              ) : isImage && attachment.remotePath ? (
                <UploadedImageThumbnail remotePath={attachment.remotePath} />
              ) : (
                <View style={styles.fileTile}>
                  <AppIcon name="document" size={17} color={theme.colors.textMuted} />
                  <Text
                    variant="caption"
                    color={textColor}
                    numberOfLines={2}
                    style={styles.fileName}>
                    {attachment.name}
                  </Text>
                </View>
              )}
              {/* Queued and uploading are separate on purpose: with a pool of
                  three, a nine-photo pick leaves six tiles that are waiting
                  rather than stalled, and a spinner on all nine would say the
                  opposite. */}
              {/* Queued, uploading and failed are three states of one thing;
                  each fades in over the last. They never fade out: a state
                  flips within a frame of the tile, and the tile with the whole
                  strip, being torn down on send, and an exit still running
                  when its parent is gone is a Fabric mount crash on Android
                  ("Unable to find parentView"). */}
              {attachment.status === 'pending' ? (
                <Animated.View
                  entering={fadeIn('micro')}
                  style={[styles.overlay, styles.busyOverlay]}>
                  <AppIcon name="time" size={16} color="#FFFFFF" />
                </Animated.View>
              ) : null}
              {attachment.status === 'uploading' ? (
                <Animated.View
                  entering={fadeIn('micro')}
                  style={[styles.overlay, styles.busyOverlay]}>
                  <Spinner size="sm" color="#FFFFFF" />
                </Animated.View>
              ) : null}
              {failed ? (
                <Animated.View
                  entering={fadeIn('micro')}
                  style={[styles.overlay, styles.failedOverlay]}>
                  {!video ? (
                    <AppIcon name={retryable ? 'undo' : 'blocked'} size={17} color="#FFFFFF" />
                  ) : null}
                </Animated.View>
              ) : null}
            </PressableScale>
            {/* The reason, where the tile is: a red rim and an icon said that
                something was wrong and nothing said what, and a file over the
                cap stayed red with a retry arrow that could not help. */}
            {reason ? (
              <Animated.View entering={fadeIn('micro')}>
                <Text
                  variant="caption"
                  color={theme.colors.danger}
                  numberOfLines={2}
                  style={styles.reason}>
                  {reason}
                </Text>
              </Animated.View>
            ) : null}
            {video && retryable && !readOnly ? (
              <PressableScale
                accessibilityLabel={t`Retry uploading ${attachment.name}: ${reason}`}
                onPress={() => onRetry(attachment.id)}
                style={{ minHeight: 44, justifyContent: 'center', alignItems: 'center' }}>
                <Text variant="caption" color={theme.colors.primary}>{t`Retry`}</Text>
              </PressableScale>
            ) : null}
            {/* Ready is worth its own mark rather than just the absence of an
                overlay, because Send waiting on a tile only makes sense if the
                user can see which tiles it is waiting for. It lands rather than
                appearing: an upload finishing is the one moment in this strip
                worth an arrival beat. */}
            {attachment.status === 'done' ? (
              <Animated.View
                entering={zoomIn('micro')}
                style={[
                  styles.readyBadge,
                  { backgroundColor: surfaceBackground(theme.colors.success) },
                ]}>
                <AppIcon name="done" size={9} color="#FFFFFF" />
              </Animated.View>
            ) : null}
            {!readOnly ? (
              <PressableScale
                accessibilityLabel={t`Remove ${attachment.name}`}
                hitSlop={6}
                pressedScale={0.9}
                onPress={() => onRemove(attachment.id)}
                style={[styles.remove, { backgroundColor: surfaceBackground(theme.colors.text) }]}>
                <AppIcon name="close" size={11} color={theme.colors.background} />
              </PressableScale>
            ) : null}
          </Animated.View>
        );
      })}
    </ScrollView>
  );
}

function UploadedImageThumbnail({ remotePath }: { remotePath: string }) {
  const theme = useThemeTokens();
  const upload = uploadNameFromPath(remotePath);
  const [source, setSource] = useState<AssetImageSource | null>(() =>
    upload ? uploadImageSource(upload) : null
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (source || !upload) return;
    const controller = new AbortController();
    readUploadImageSource(upload, { signal: controller.signal }).then(setSource, () =>
      setFailed(true)
    );
    return () => controller.abort();
  }, [source, upload]);

  if (source && !failed) {
    return (
      <Image
        source={source}
        style={styles.thumbnail}
        contentFit="contain"
        transition={DURATION.micro}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <View style={styles.fileTile}>
      <PhotoFileIcon size={18} color={theme.colors.textMuted} />
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    gap: 8,
    paddingHorizontal: 1,
    // Room for the remove button, which overhangs the top-right corner.
    paddingTop: 6,
    paddingRight: 6,
    paddingBottom: 2,
  },
  tileWrap: {
    width: TILE_SIZE,
    minHeight: TILE_SIZE,
  },
  reason: { fontSize: 9, textAlign: 'center', paddingTop: 2 },
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: 12,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  thumbnail: {
    width: '100%',
    height: '100%',
  },
  fileTile: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    paddingHorizontal: 4,
  },
  fileName: {
    textAlign: 'center',
    /**
     * The optical size stays; the line box goes.
     *
     * 11 over 9 is a ratio of 1.22, tighter than anything on the app's type
     * scale -- the loosest small one, `caption`, is 1.4. An explicit
     * `lineHeight` clamps the line box on Android whether or not font padding
     * is switched off, so a face whose ascent is taller than the one this was
     * measured against has the tops of its second line cut, inside a 62pt
     * tile that also clips its overflow. The kit already computes a line box
     * from the ratio; letting it do that is the fix, and two lines plus the
     * glyph still fit the tile.
     */
    fontSize: 9,
  },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  busyOverlay: {
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  failedOverlay: {
    backgroundColor: 'rgba(190, 40, 40, 0.55)',
  },
  readyBadge: {
    position: 'absolute',
    bottom: 3,
    left: 3,
    width: 14,
    height: 14,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  remove: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 19,
    height: 19,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
