import { Button, Text, useThemeTokens } from '@osuki-dev/ui';
import { useLingui } from '@lingui/react/macro';
import { View } from 'react-native';
import type { DraftEntry } from '@/stores/session-drafts';

export function SessionDraftNotice({
  entry,
  choose,
}: {
  entry: DraftEntry;
  choose: (version: 'local' | 'remote') => void;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  if (entry.conflict)
    return (
      <View style={{ gap: 6, padding: 8 }}>
        <Text
          variant="caption"
          accessibilityRole="alert">{t`Another device changed this draft. Both versions are kept until you choose.`}</Text>
        <Text variant="bodySmall" numberOfLines={3} selectable>
          {entry.conflict.text || t`The other device cleared the draft`}
        </Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button variant="secondary" onPress={() => choose('local')}>{t`Keep my draft`}</Button>
          <Button variant="secondary" onPress={() => choose('remote')}>{t`Use other draft`}</Button>
        </View>
      </View>
    );
  if (!entry.text || !['local', 'offline'].includes(entry.status ?? '')) return null;
  return (
    <Text variant="caption" color={theme.colors.textMuted}>
      {entry.status === 'local'
        ? t`Draft saved on this device. Update Gateway to sync across devices.`
        : t`Draft saved on this device. It will sync when connected.`}
    </Text>
  );
}
