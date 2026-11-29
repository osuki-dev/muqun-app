import { createElement, memo, useEffect, type Ref } from 'react';
import { StyleSheet, View, useWindowDimensions, type ViewInstance } from 'react-native';
import { Text, useThemeTokens } from '@osuki-dev/ui';
import { useLingui } from '@lingui/react/macro';
import { plural } from '@lingui/core/macro';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { PressableScale } from '@/components/pressable-scale';
import { ThinkingIndicator } from '@/components/agent-thinking-indicator';
import { usePaneChatColors } from '@/components/pane-chat-blocks';
import { TOOL_ICONS } from '@/components/embedded-terminal-tool-block';
import { useTranscriptPlate } from '@/hooks/use-transcript-plate';
import { useMonoFontFamily } from '@/hooks/use-user-fonts';
import {
  DisclosureDownIcon,
  EditFileIcon,
  ReasoningIcon,
  TaskListIcon,
  TerminalIcon,
  ToolIcon,
} from '@/icons';
import type { TimelineItem } from '@/lib/agent-protocol';
import type { ToolGroupSummary } from '@/lib/agent-tool-groups';
import { basename, classifyTool, extractTarget, toolInputRecord } from '@/lib/agent-tool-output';
import { formatToolDuration } from '@/lib/tool-call-detail';
import { timing } from '@/lib/motion';
import { TRANSCRIPT_GRID } from '@/constants/transcript-grid';

/** Wide enough to keep the count and badges on the call's own line. */
const ONE_LINE_MIN_WIDTH = 600;

function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? '';
}

/** The newest item as the folded line names it: icon, verb and target. */
function useLatestLabel(item: TimelineItem | undefined) {
  const { t } = useLingui();
  if (!item) return { icon: ToolIcon, verb: t`Working`, target: '' };
  const part = item.part;
  switch (part.type) {
    case 'tool': {
      const kind = classifyTool(part.name);
      const input = toolInputRecord(part.input) ? part.input : (part.input_partial ?? part.input);
      let target = extractTarget(kind, input);
      if (kind !== 'shell' && (target.startsWith('/') || target.startsWith('~/'))) {
        target = basename(target);
      }
      return {
        icon: TOOL_ICONS[kind],
        verb: part.name,
        target: firstLine(target || part.title || ''),
      };
    }
    case 'shell':
      return { icon: TerminalIcon, verb: t`Run`, target: firstLine(part.command) };
    case 'diff':
      return { icon: EditFileIcon, verb: t`Changed`, target: basename(part.file) };
    case 'todo':
      return { icon: TaskListIcon, verb: t`Tasks`, target: '' };
    case 'reasoning':
      return {
        icon: ReasoningIcon,
        verb: t`Thought`,
        target: firstLine(part.text.replace(/^\*+/, '')),
      };
    default:
      return { icon: ToolIcon, verb: t`Working`, target: '' };
  }
}

/**
 * A folded run of tool calls: the newest call live (a pulse while anything in
 * the run is still under way), how many calls it holds and what they came to.
 * Phones put the count and badges on a second line under the call; a tablet
 * keeps one line.
 */
export const AgentToolGroupLine = memo(function AgentToolGroupLine({
  testID,
  latest,
  summary,
  open,
  awaiting,
  stopped,
  headerRef,
  onToggle,
  onShowFailure,
}: {
  testID?: string;
  latest: TimelineItem | undefined;
  summary: ToolGroupSummary;
  open: boolean;
  awaiting: boolean;
  stopped: boolean;
  headerRef: Ref<ViewInstance>;
  onToggle: () => void;
  onShowFailure: (() => void) | undefined;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const colors = usePaneChatColors();
  const plate = useTranscriptPlate('raised');
  const mono = useMonoFontFamily();
  const { width } = useWindowDimensions();
  const oneLine = width >= ONE_LINE_MIN_WIDTH;
  const label = useLatestLabel(latest);
  const tint = summary.latestFailed ? theme.colors.danger : colors.accent;
  const running = summary.running !== undefined && !stopped;
  const { calls, failed } = summary;
  const count = t`${plural(calls, { one: '# tool call', other: '# tool calls' })}`;
  const failedLabel = t`${failed} failed`;

  const chevron = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    chevron.set(withTiming(open ? 1 : 0, timing()));
  }, [open, chevron]);
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${chevron.get() * 180}deg` }],
  }));

  const meta = (
    <View style={[styles.meta, !oneLine && styles.metaBelow]}>
      {awaiting ? (
        <Text
          testID="agent-tool-group-awaiting"
          variant="caption"
          weight="medium"
          color={theme.colors.warning}
          numberOfLines={1}>
          {t`Waiting for approval`}
        </Text>
      ) : null}
      {summary.failed > 0 ? (
        <PressableScale
          testID="agent-tool-group-failed"
          accessibilityRole="button"
          accessibilityLabel={failedLabel}
          accessibilityHint={t`Show the first failed call`}
          hitSlop={8}
          disabled={!onShowFailure}
          onPress={onShowFailure}
          style={[styles.failedBadge, { backgroundColor: `${theme.colors.danger}1f` }]}>
          <Text variant="caption" weight="medium" color={theme.colors.danger} numberOfLines={1}>
            {failedLabel}
          </Text>
        </PressableScale>
      ) : null}
      {summary.added > 0 ? (
        <Text variant="caption" color={colors.added} numberOfLines={1}>
          {`+${summary.added}`}
        </Text>
      ) : null}
      {summary.removed > 0 ? (
        <Text variant="caption" color={colors.removed} numberOfLines={1}>
          {`−${summary.removed}`}
        </Text>
      ) : null}
      {summary.elapsedMs !== undefined && summary.elapsedMs >= 1000 ? (
        <Text variant="caption" color={theme.colors.textSubtle} numberOfLines={1}>
          {formatToolDuration(summary.elapsedMs)}
        </Text>
      ) : null}
      <Text variant="caption" color={theme.colors.textMuted} numberOfLines={1}>
        {count}
      </Text>
    </View>
  );

  return (
    <PressableScale
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ expanded: open, busy: running }}
      accessibilityLabel={[
        `${label.verb} ${label.target}`.trim(),
        count,
        awaiting ? t`Waiting for approval` : '',
        failed > 0 ? failedLabel : '',
      ]
        .filter(Boolean)
        .join(' · ')}
      onPress={onToggle}
      style={styles.pressable}>
      <View ref={headerRef} collapsable={false} style={[styles.plate, plate]}>
        <View style={styles.row}>
          <Animated.View style={[styles.chevron, chevronStyle]}>
            <DisclosureDownIcon size={12} color={theme.colors.textMuted} />
          </Animated.View>
          <View style={styles.icon}>{createElement(label.icon, { size: 13, color: tint })}</View>
          <Text
            variant="caption"
            weight="medium"
            color={tint}
            numberOfLines={1}
            style={styles.verb}>
            {label.verb}
          </Text>
          <Text
            variant="caption"
            color={theme.colors.text}
            numberOfLines={1}
            style={[styles.target, { fontFamily: mono }]}>
            {label.target}
          </Text>
          {running ? <ThinkingIndicator size={12} color={theme.colors.warning} /> : null}
          {oneLine ? meta : null}
        </View>
        {oneLine ? null : meta}
      </View>
    </PressableScale>
  );
});

const styles = StyleSheet.create({
  pressable: { alignSelf: 'stretch' },
  plate: {
    alignSelf: 'stretch',
    minHeight: 36,
    justifyContent: 'center',
    paddingVertical: 7,
    paddingHorizontal: TRANSCRIPT_GRID.inset,
    borderRadius: 10,
    gap: 4,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  chevron: { width: 12, alignItems: 'center' },
  icon: { width: 14, alignItems: 'center' },
  verb: { flexShrink: 0 },
  target: { flex: 1, minWidth: 0 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  metaBelow: { paddingLeft: 12 + 6 + 14 + 6, flexWrap: 'wrap' },
  failedBadge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6 },
});
