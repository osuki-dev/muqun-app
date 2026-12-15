import { createElement, memo, type Ref } from 'react';
import { StyleSheet, View, type ViewInstance } from 'react-native';
import { Text, useThemeTokens } from '@osuki-dev/ui';
import { useLingui } from '@lingui/react/macro';
import { plural } from '@lingui/core/macro';

import { PressableScale } from '@/components/pressable-scale';
import { ThinkingIndicator } from '@/components/agent-thinking-indicator';
import { usePaneChatColors } from '@/components/pane-chat-blocks';
import { TOOL_ICONS } from '@/components/embedded-terminal-tool-block';
import { useTranscriptPlate } from '@/hooks/use-transcript-plate';
import { useMonoFontFamily } from '@/hooks/use-user-fonts';
import { EditFileIcon, ReasoningIcon, TaskListIcon, TerminalIcon, ToolIcon } from '@/icons';
import type { TimelineItem } from '@/lib/agent-protocol';
import type { ToolGroupSummary } from '@/lib/agent-tool-groups';
import { basename, classifyTool, extractTarget, toolInputRecord } from '@/lib/agent-tool-output';
import { formatToolDuration } from '@/lib/tool-call-detail';
import { withAlpha } from '@/lib/color';
import { TRANSCRIPT_GRID } from '@/constants/transcript-grid';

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
 * One line, starting where a plain tool row starts. The summary and failure
 * shortcut have distinct hit targets. An open group reads as open from its
 * tinted row and the calls under it rather than from a disclosure arrow.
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
  const label = useLatestLabel(latest);
  const tint = summary.latestFailed ? theme.colors.danger : colors.accent;
  const running = summary.running !== undefined && !stopped;
  const { calls, failed } = summary;
  const count = calls > 0 ? t`${plural(calls, { one: '# tool call', other: '# tool calls' })}` : '';
  const failedLabel = t`${failed} failed`;

  const meta = (
    <View style={styles.meta}>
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
      {count ? (
        <Text variant="caption" color={theme.colors.textMuted} numberOfLines={1}>
          {count}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View
      ref={headerRef}
      collapsable={false}
      style={[
        styles.plate,
        plate,
        open && { backgroundColor: withAlpha(theme.colors.primary, 0.12) },
      ]}>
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
        <View style={styles.row}>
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
          {meta}
        </View>
      </PressableScale>
      {failed > 0 ? (
        <PressableScale
          testID="agent-tool-group-failed"
          accessibilityRole="button"
          accessibilityLabel={failedLabel}
          accessibilityHint={t`Show the first failed call`}
          disabled={!onShowFailure}
          onPress={onShowFailure}
          style={styles.failedAction}>
          <View style={[styles.failedBadge, { backgroundColor: `${theme.colors.danger}1f` }]}>
            <Text variant="caption" weight="medium" color={theme.colors.danger} numberOfLines={1}>
              {failedLabel}
            </Text>
          </View>
        </PressableScale>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  pressable: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' },
  plate: {
    alignSelf: 'stretch',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: TRANSCRIPT_GRID.inset,
    borderRadius: 10,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: TRANSCRIPT_GRID.markerGap },
  icon: { width: TRANSCRIPT_GRID.markerWidth, alignItems: 'center' },
  verb: { flexShrink: 0 },
  target: { flex: 1, minWidth: 0 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  failedAction: { minHeight: 44, justifyContent: 'center' },
  failedBadge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6 },
});
