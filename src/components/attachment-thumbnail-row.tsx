import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { Image } from 'expo-image';
import { Text, useThemeTokens } from '@osuki-dev/ui';
import { DocumentIcon, PhotoFileIcon } from '@/icons';
import { GatewayImageThumbnail } from '@/components/gateway-image-thumbnail';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import type { MessageImageAsset } from '@/lib/message-images';
import { DURATION, fadeIn } from '@/lib/motion';
import {
  readUploadImageSource,
  uploadImageSource,
  uploadNameFromPath,
  type AssetImageSource,
} from '@/lib/gateway-client';

/** One file a sent or queued prompt carries. */
export interface ThumbnailEntry {
  key: string;
  name: string;
  /** A device file, a URL, a `data:` URI, or a host path under the upload folder. */
  uri: string;
  image: boolean;
  /** The Gateway asset that serves it; drawn as a delivered message's image is. */
  asset?: MessageImageAsset;
}

const SIZE = 36;

/**
 * Small thumbnails for a prompt that has left the composer: the inbox card's
 * rows and the acknowledgement of a direct send. An image with a Gateway asset
 * is the same `GatewayImageThumbnail` a delivered message draws; without one
 * (an older Gateway, or this device's own picked files) an upload path is read
 * back through `/api/uploads` and a local or `data:` URI is shown directly.
 * Anything else is a compact file chip.
 */
export function AttachmentThumbnailRow({
  entries,
  size = SIZE,
  maxVisible,
}: {
  entries: readonly ThumbnailEntry[];
  size?: number;
  maxVisible?: number;
}) {
  const theme = useThemeTokens();
  // The same raised fill as the composer's attachment strip, through the slider.
  const surfaceBackground = useSurfaceBackground();
  if (entries.length === 0) return null;
  const shown = maxVisible && entries.length > maxVisible ? entries.slice(0, maxVisible) : entries;
  const overflow = entries.length - shown.length;
  const radius = size <= 28 ? 6 : 8;
  return (
    <View style={[styles.row, maxVisible ? styles.inlineRow : null]}>
      {shown.map((entry) =>
        entry.asset ? (
          <GatewayImageThumbnail
            key={entry.key}
            asset={entry.asset}
            label={entry.name}
            compact
            style={[
              styles.tile,
              {
                width: size,
                height: size,
                borderRadius: radius,
                backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
              },
            ]}
          />
        ) : entry.image ? (
          <ThumbnailImage key={entry.key} entry={entry} size={size} radius={radius} />
        ) : (
          <FileChip key={entry.key} name={entry.name} height={size} radius={radius} />
        )
      )}
      {overflow > 0 ? (
        <View
          style={[
            styles.overflowTile,
            {
              minWidth: size,
              height: size,
              borderRadius: radius,
              backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
            },
          ]}>
          <Text variant="caption" weight="semibold" color={theme.colors.textMuted}>
            {`+${overflow}`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function directSource(uri: string): AssetImageSource | null {
  if (/^(data:|https?:|file:|content:|ph:|assets-library:)/i.test(uri))
    return { uri, cacheKey: uri.length > 512 ? `inline:${uri.length}:${uri.slice(-64)}` : uri };
  const upload = uploadNameFromPath(uri);
  return upload ? uploadImageSource(upload) : null;
}

function ThumbnailImage({
  entry,
  size,
  radius,
}: {
  entry: ThumbnailEntry;
  size: number;
  radius: number;
}) {
  const theme = useThemeTokens();
  const surfaceBackground = useSurfaceBackground();
  const upload = /^[a-z][a-z0-9+.-]*:/i.test(entry.uri) ? null : uploadNameFromPath(entry.uri);
  const [source, setSource] = useState<AssetImageSource | null>(() => directSource(entry.uri));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // The encrypted transport has no direct URL: read and decode the bytes.
    if (source || !upload) return;
    const controller = new AbortController();
    readUploadImageSource(upload, { signal: controller.signal }).then(setSource, () =>
      setFailed(true)
    );
    return () => controller.abort();
  }, [source, upload]);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={entry.name}
      style={[
        styles.tile,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
        },
      ]}>
      {source && !failed ? (
        <Image
          source={source}
          style={styles.image}
          contentFit="cover"
          transition={DURATION.micro}
          onError={() => setFailed(true)}
        />
      ) : (
        <Animated.View entering={fadeIn('micro')}>
          <PhotoFileIcon size={size <= 28 ? 13 : 16} color={theme.colors.textMuted} />
        </Animated.View>
      )}
    </View>
  );
}

function FileChip({ name, height, radius }: { name: string; height: number; radius: number }) {
  const theme = useThemeTokens();
  const surfaceBackground = useSurfaceBackground();
  return (
    <View
      style={[
        styles.chip,
        {
          height,
          borderRadius: radius,
          backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
        },
      ]}>
      <DocumentIcon size={12} color={theme.colors.primary} />
      <Text variant="caption" color={theme.colors.text} numberOfLines={1} style={styles.chipName}>
        {name}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, gap: 6 },
  inlineRow: { flexWrap: 'nowrap', flexShrink: 0, gap: 4 },
  tile: {
    width: SIZE,
    height: SIZE,
    borderRadius: 8,
    borderCurve: 'continuous',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  overflowTile: {
    paddingHorizontal: 5,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  image: { width: '100%', height: '100%' },
  chip: {
    height: SIZE,
    maxWidth: 160,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderCurve: 'continuous',
  },
  chipName: { flexShrink: 1 },
});
