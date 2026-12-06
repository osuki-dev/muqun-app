import { StyleSheet, View } from 'react-native';
import { useLingui } from '@lingui/react/macro';
import { Text, useThemeTokens } from '@osuki-dev/ui';

import { RemoteHostImage } from '@/components/inline-file-link';
import { basename } from '@/lib/agent-tool-output';

/**
 * The picture a read-like tool opened: resolved silently on the session's
 * computer first, then probed on touched linked computers (never prompting
 * while scrolling), and drawn as a capped thumbnail with a computer badge
 * when loaded from another computer.
 */
export function ToolReadImage({ asid, path }: { asid: string; path: string }) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  return (
    <View style={styles.frame}>
      <RemoteHostImage
        asid={asid}
        uri={path}
        label={basename(path)}
        probeLocal
        style={styles.thumb}
        loadingFallback={null}
        fallback={
          <View style={styles.missing}>
            <Text variant="caption" color={theme.colors.textMuted}>
              {t`Image unavailable`}
            </Text>
          </View>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { alignItems: 'flex-start' },
  thumb: { borderRadius: 8 },
  missing: { paddingVertical: 8 },
});
