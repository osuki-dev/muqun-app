import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Trans, useLingui } from '@lingui/react/macro';
import { plural } from '@lingui/core/macro';
import { Text, useThemeTokens } from '@osuki-dev/ui';

import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { AttachmentThumbnailRow, type ThumbnailEntry } from '@/components/attachment-thumbnail-row';
import { PressableScale } from '@/components/pressable-scale';
import { AGENT_TYPE } from '@/constants/agent-type';
import { TRANSCRIPT_GRID } from '@/constants/transcript-grid';
import { useRelativeTime } from '@/hooks/use-relative-time';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import { useTranscriptPlate } from '@/hooks/use-transcript-plate';
import {
  DeleteIcon,
  DisclosureDownIcon,
  EditIcon,
  InboxIcon,
  NextIcon,
  QuickActionIcon,
  StackIcon,
  TimeIcon,
} from '@/icons';
import type { TimelineItem } from '@/lib/agent-session';
import type { TimelineRenderGroup } from '@/lib/agent-timeline-groups';
import { withAlpha } from '@/lib/color';
import { messageImageForSource } from '@/lib/gateway-image-previews';
import { riseIn } from '@/lib/motion';
import { queueItemKey, resolveQueueActiveIndex } from '@/stores/agent-transcript';

const IMAGE_DATA_URI_PREFIX = 'data:image/';
const STACK_STEP = 6;
const STACK_INSET = 8;

export interface AgentQueuedDeckControls {
  open: boolean;
  activeId: string | undefined;
  toggle: () => void;
  cycle: () => void;
  select: (id: string, collapse?: boolean) => void;
}

function isImageAttachment(uri: string): boolean {
  return uri.startsWith(IMAGE_DATA_URI_PREFIX) || /\.(png|jpg|jpeg|gif|webp)(\?.*)?$/i.test(uri);
}

function itemText(item: TimelineItem): string {
  return item.part.type === 'text' ? item.part.text : '';
}

function singleLinePreview(text: string, hasThumbnails = false): string {
  const cleaned = hasThumbnails ? text.trimStart().replace(/^(?:\[Image #\d+\]\s*)+/i, '') : text;
  return cleaned.trim().replace(/\s+/g, ' ');
}

function itemThumbnails(item: TimelineItem): ThumbnailEntry[] {
  const attachments = item.attachments ?? [];
  return attachments.map((uri, index) => {
    const file = item.attachment_files?.[index];
    const asset = messageImageForSource(item.image_assets, uri);
    const image = Boolean(
      asset?.mime.startsWith('image/') || (!asset && (file ? file.image : isImageAttachment(uri)))
    );
    return {
      key: `${index}:${uri.slice(0, 256)}`,
      name: file?.name ?? uri.split('/').at(-1) ?? uri,
      uri,
      image,
      ...(asset ? { asset } : {}),
    };
  });
}

function QueuedItemActions({
  item,
  text,
  hasAttachments,
  readOnly,
  onEditQueued,
  onCancelQueued,
  onSendQueued,
}: {
  item: TimelineItem;
  text: string;
  hasAttachments: boolean;
  readOnly: boolean;
  onEditQueued: (itemId: string, text: string) => void;
  onCancelQueued: (itemId: string) => void;
  onSendQueued?: (itemId: string) => void;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  if (readOnly) return null;
  const steering = item.inbox?.delivery === 'steer';
  return (
    <View style={styles.actionRow}>
      {onSendQueued && !steering ? (
        <PressableScale
          testID={`queued-send-${item.id}`}
          accessibilityRole="button"
          accessibilityLabel={t`Send now`}
          hitSlop={6}
          onPress={() => onSendQueued(item.id)}
          style={styles.actionBtn}>
          <QuickActionIcon size={13} color={theme.colors.primary} />
        </PressableScale>
      ) : null}
      {!hasAttachments ? (
        <PressableScale
          testID={`queued-edit-${item.id}`}
          accessibilityRole="button"
          accessibilityLabel={t`Edit queued message`}
          hitSlop={6}
          onPress={() => onEditQueued(item.id, text)}
          style={styles.actionBtn}>
          <EditIcon size={13} color={theme.colors.primary} />
        </PressableScale>
      ) : null}
      <PressableScale
        testID={`queued-cancel-${item.id}`}
        accessibilityRole="button"
        accessibilityLabel={t`Cancel queued message`}
        hitSlop={6}
        onPress={() => onCancelQueued(item.id)}
        style={styles.actionBtn}>
        <DeleteIcon size={13} color={theme.colors.danger} />
      </PressableScale>
    </View>
  );
}

/**
 * Prompts waiting behind the current turn, folded into a Desktop-style card
 * deck so queued follow-ups and screenshots never stack over the mobile
 * viewport. Tapping the folded card switches through the stack (`count > 1`)
 * or unfolds a single queued message; the deck toggle expands all items.
 */
export const AgentQueuedDeck = memo(function AgentQueuedDeck({
  group,
  deck,
  onEditQueued,
  onCancelQueued,
  onSendQueued,
  readOnly = false,
}: {
  group: TimelineRenderGroup;
  deck: AgentQueuedDeckControls;
  onEditQueued: (itemId: string, text: string) => void;
  onCancelQueued: (itemId: string) => void;
  onSendQueued?: (itemId: string) => void;
  readOnly?: boolean;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const plate = useTranscriptPlate();
  const raised = useTranscriptPlate('raised');
  const surfaceBackground = useSurfaceBackground();
  const relativeTime = useRelativeTime();

  const items = group.items;
  if (items.length === 0) return null;

  const multiple = items.length > 1;
  const activeIndex = resolveQueueActiveIndex(items, deck.activeId);
  const activeItem = items[activeIndex] ?? items[items.length - 1];
  const activeText = itemText(activeItem);
  const activeThumbs = itemThumbnails(activeItem);
  const activeSteering = activeItem.inbox?.delivery === 'steer';
  const accentColor = activeSteering ? theme.colors.warning : theme.colors.primary;
  const stamp = activeItem.updated_ms ? relativeTime(activeItem.updated_ms) : '';
  const summary =
    singleLinePreview(activeText, activeThumbs.length > 0) ||
    (activeThumbs.length > 0
      ? t`${plural(activeThumbs.length, { one: '# attachment', other: '# attachments' })}`
      : '');

  const handlePrimaryTap = () => {
    if (multiple) {
      void Haptics.selectionAsync();
      deck.cycle();
    } else {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      deck.toggle();
    }
  };

  const handleToggleExpand = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    deck.toggle();
  };

  if (deck.open && multiple) {
    return (
      <Animated.View testID="agent-queued-deck" entering={riseIn()} style={styles.outer}>
        <View style={styles.expandedWrap}>
          <PressableScale
            testID="agent-queued-deck-toggle"
            accessibilityRole="button"
            accessibilityState={{ expanded: true }}
            accessibilityLabel={t`Collapse queued messages`}
            onPress={handleToggleExpand}
            style={[
              styles.expandedHeader,
              raised,
              { borderColor: withAlpha(theme.colors.border, 0.7) },
            ]}>
            <StackIcon size={13} color={theme.colors.primary} />
            <Text
              variant="caption"
              weight="semibold"
              color={theme.colors.text}
              style={styles.expandedTitle}>
              <Trans>Waiting to send</Trans>
              {` · ${items.length}`}
            </Text>
            <DisclosureDownIcon
              size={13}
              color={theme.colors.textMuted}
              style={styles.chevronOpen}
            />
          </PressableScale>

          {items.map((entry, idx) => {
            const entryText = itemText(entry);
            const entryThumbs = itemThumbnails(entry);
            const steering = entry.inbox?.delivery === 'steer';
            const entryAccent = steering ? theme.colors.warning : theme.colors.primary;
            const entryStamp = entry.updated_ms ? relativeTime(entry.updated_ms) : '';
            const summary = singleLinePreview(entryText);
            const selected = idx === activeIndex;
            const idKey = queueItemKey(entry);
            return (
              <View
                key={entry.id}
                style={[
                  styles.card,
                  plate,
                  {
                    borderColor: withAlpha(
                      selected ? entryAccent : theme.colors.border,
                      selected ? 0.55 : 0.65
                    ),
                    borderLeftColor: entryAccent,
                  },
                ]}>
                <View style={styles.topRow}>
                  <PressableScale
                    testID={`agent-queued-deck-item-${entry.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={
                      steering ? t`Sending next: ${summary}` : t`Queued: ${summary}`
                    }
                    onPress={() => {
                      void Haptics.selectionAsync();
                      deck.select(idKey, true);
                    }}
                    style={styles.headerTap}>
                    <View
                      style={[
                        styles.statusBadge,
                        {
                          borderRadius: profile.chrome.roundControl,
                          backgroundColor: surfaceBackground(withAlpha(entryAccent, 0.14)),
                        },
                      ]}>
                      {steering ? (
                        <TimeIcon size={11} color={entryAccent} />
                      ) : (
                        <InboxIcon size={11} color={entryAccent} />
                      )}
                      <Text variant="caption" weight="semibold" color={entryAccent}>
                        {steering ? <Trans>Next</Trans> : <Trans>Queued</Trans>}
                        {` · ${idx + 1}/${items.length}`}
                      </Text>
                    </View>
                    {entryStamp ? (
                      <Text
                        variant="caption"
                        color={theme.colors.textSubtle}
                        numberOfLines={1}
                        style={styles.stamp}>
                        {entryStamp}
                      </Text>
                    ) : null}
                  </PressableScale>
                  <QueuedItemActions
                    item={entry}
                    text={entryText}
                    hasAttachments={entryThumbs.length > 0}
                    readOnly={readOnly}
                    onEditQueued={onEditQueued}
                    onCancelQueued={onCancelQueued}
                    onSendQueued={onSendQueued}
                  />
                </View>

                <PressableScale
                  onPress={() => {
                    void Haptics.selectionAsync();
                    deck.select(idKey, true);
                  }}
                  style={styles.expandedBodyTap}>
                  {entryText.trim() ? (
                    <Text
                      variant="bodySmall"
                      color={theme.colors.text}
                      numberOfLines={4}
                      style={styles.expandedText}>
                      {entryText.trim()}
                    </Text>
                  ) : null}
                  {entryThumbs.length > 0 ? (
                    <AttachmentThumbnailRow entries={entryThumbs} size={34} />
                  ) : null}
                </PressableScale>
              </View>
            );
          })}
        </View>
      </Animated.View>
    );
  }

  const stackDepth = multiple ? Math.min(items.length - 1, 2) : 0;
  const backLayers: number[] = [];
  for (let n = stackDepth; n >= 1; n--) backLayers.push(n);

  return (
    <Animated.View testID="agent-queued-deck" entering={riseIn()} style={styles.outer}>
      <View
        style={[styles.stackContainer, stackDepth > 0 && { paddingTop: stackDepth * STACK_STEP }]}>
        {backLayers.map((layer) => (
          <View
            key={`deck-layer-${layer}`}
            pointerEvents="none"
            importantForAccessibility="no"
            style={[
              styles.stackBackCard,
              {
                top: (stackDepth - layer) * STACK_STEP,
                left: layer * STACK_INSET,
                right: layer * STACK_INSET,
                borderRadius: plate.borderRadius,
                backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                borderColor: withAlpha(theme.colors.border, layer === 1 ? 0.85 : 0.55),
              },
            ]}
          />
        ))}

        <View
          style={[
            styles.card,
            plate,
            {
              borderColor: withAlpha(theme.colors.border, multiple ? 0.8 : 0.55),
              borderLeftColor: accentColor,
            },
          ]}>
          <View style={styles.topRow}>
            <PressableScale
              testID="agent-queued-deck-switch"
              accessibilityRole="button"
              accessibilityState={multiple ? undefined : { expanded: deck.open }}
              accessibilityLabel={
                multiple
                  ? t`Switch queued message (${activeIndex + 1} of ${items.length})`
                  : deck.open
                    ? t`Collapse queued messages`
                    : t`Expand queued messages`
              }
              onPress={handlePrimaryTap}
              style={styles.headerTap}>
              <View
                style={[
                  styles.statusBadge,
                  {
                    borderRadius: profile.chrome.roundControl,
                    backgroundColor: surfaceBackground(withAlpha(accentColor, 0.14)),
                  },
                ]}>
                {activeSteering ? (
                  <TimeIcon size={11} color={accentColor} />
                ) : (
                  <InboxIcon size={11} color={accentColor} />
                )}
                <Text variant="caption" weight="semibold" color={accentColor}>
                  {activeSteering ? <Trans>Next</Trans> : <Trans>Queued</Trans>}
                  {multiple ? ` · ${activeIndex + 1}/${items.length}` : ''}
                </Text>
                {multiple ? <NextIcon size={11} color={accentColor} /> : null}
              </View>

              {multiple && items.length <= 6 ? (
                <View style={styles.dots} pointerEvents="none">
                  {items.map((dotItem, idx) => (
                    <View
                      key={dotItem.id}
                      style={[
                        styles.dot,
                        {
                          backgroundColor:
                            idx === activeIndex
                              ? accentColor
                              : withAlpha(theme.colors.textMuted, 0.28),
                          width: idx === activeIndex ? 10 : 5,
                        },
                      ]}
                    />
                  ))}
                </View>
              ) : null}

              {stamp ? (
                <Text
                  variant="caption"
                  color={theme.colors.textSubtle}
                  numberOfLines={1}
                  style={styles.stamp}>
                  {stamp}
                </Text>
              ) : null}
            </PressableScale>

            <View style={styles.trailingControls}>
              <QueuedItemActions
                item={activeItem}
                text={activeText}
                hasAttachments={activeThumbs.length > 0}
                readOnly={readOnly}
                onEditQueued={onEditQueued}
                onCancelQueued={onCancelQueued}
                onSendQueued={onSendQueued}
              />
              <PressableScale
                testID="agent-queued-deck-toggle"
                accessibilityRole="button"
                accessibilityState={{ expanded: deck.open }}
                accessibilityLabel={
                  deck.open ? t`Collapse queued messages` : t`Expand queued messages`
                }
                hitSlop={6}
                onPress={handleToggleExpand}
                style={[
                  styles.expandBtn,
                  {
                    borderRadius: profile.chrome.roundControl,
                    backgroundColor: surfaceBackground(withAlpha(theme.colors.text, 0.06)),
                  },
                ]}>
                {multiple ? <StackIcon size={11} color={theme.colors.textMuted} /> : null}
                <DisclosureDownIcon
                  size={12}
                  color={theme.colors.textMuted}
                  style={!multiple && deck.open ? styles.chevronOpen : undefined}
                />
              </PressableScale>
            </View>
          </View>

          {!multiple && deck.open ? (
            <PressableScale onPress={handleToggleExpand} style={styles.expandedBodyTap}>
              {activeText.trim() ? (
                <Text variant="bodySmall" color={theme.colors.text} style={styles.expandedText}>
                  {activeText.trim()}
                </Text>
              ) : null}
              {activeThumbs.length > 0 ? (
                <AttachmentThumbnailRow entries={activeThumbs} size={44} />
              ) : null}
            </PressableScale>
          ) : (
            <PressableScale
              testID="agent-queued-deck-card"
              accessibilityRole="button"
              accessibilityLabel={
                activeSteering ? t`Sending next: ${summary}` : t`Queued: ${summary}`
              }
              onPress={handlePrimaryTap}
              style={styles.summaryTap}>
              {activeThumbs.length > 0 ? (
                <AttachmentThumbnailRow entries={activeThumbs} size={28} maxVisible={3} />
              ) : null}
              {summary ? (
                <Text
                  variant="bodySmall"
                  color={theme.colors.text}
                  numberOfLines={1}
                  style={styles.summaryText}>
                  {summary}
                </Text>
              ) : null}
            </PressableScale>
          )}
        </View>
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  outer: {
    alignSelf: 'stretch',
    width: '100%',
    marginVertical: TRANSCRIPT_GRID.rowGap / 2,
  },
  stackContainer: {
    position: 'relative',
    alignSelf: 'stretch',
  },
  stackBackCard: {
    position: 'absolute',
    height: 22,
    borderWidth: StyleSheet.hairlineWidth,
    borderCurve: 'continuous',
  },
  card: {
    alignSelf: 'stretch',
    width: '100%',
    borderWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 2,
    paddingHorizontal: TRANSCRIPT_GRID.inset - 1,
    paddingVertical: 8,
    gap: 6,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 28,
  },
  headerTap: {
    flex: 1,
    minWidth: 0,
    minHeight: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    flexShrink: 0,
  },
  dots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    flexShrink: 0,
  },
  dot: {
    height: 5,
    borderRadius: 999,
  },
  stamp: {
    fontSize: AGENT_TYPE.micro.size,
    flexShrink: 0,
  },
  trailingControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
    marginLeft: 'auto',
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 0,
  },
  actionBtn: {
    minWidth: 32,
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expandBtn: {
    minHeight: 26,
    paddingHorizontal: 7,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  summaryTap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 28,
  },
  summaryText: {
    flex: 1,
    minWidth: 0,
  },
  expandedWrap: {
    alignSelf: 'stretch',
    gap: 6,
  },
  expandedHeader: {
    alignSelf: 'stretch',
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: TRANSCRIPT_GRID.inset,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  expandedTitle: {
    flex: 1,
    minWidth: 0,
  },
  expandedBodyTap: {
    alignSelf: 'stretch',
    gap: 6,
    paddingTop: 2,
  },
  expandedText: {
    alignSelf: 'stretch',
  },
  chevronOpen: {
    transform: [{ rotate: '180deg' }],
  },
});
