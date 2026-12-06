import { withAlpha as selectionTint } from '@osuki-dev/ui/theme';
import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { memo, useMemo, useState, type ReactNode } from 'react';
import {
  Linking,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useThemeTokens, useToast, Text } from '@osuki-dev/ui';
import { PressableScale } from '@/components/pressable-scale';
import { useLingui } from '@lingui/react/macro';
import { plural } from '@lingui/core/macro';
import { type MarkdownStyle } from 'react-native-enriched-markdown';
import { DiagramMarkdown } from '@/components/diagram-markdown';

import { usePaneChatColors } from '@/components/pane-chat-blocks';
import { useMonoFontFamily } from '@/hooks/use-user-fonts';
import { isSafeExternalLink } from '@/lib/safe-link';
import { LOCAL_FILE_LINK_PATTERN, localFileLinkReference } from '@/lib/audio-markdown';
import {
  MARKDOWN_CHUNK_CHARS,
  MARKDOWN_NATIVE_CEILING,
  capMarkdown,
  inlineMarkdown,
} from '@/lib/markdown-cap';
import { AGENT_TYPE } from '@/constants/agent-type';

/**
 * Markdown, bounded.
 *
 * One native markdown view measures its whole document in one shadow node, and
 * a document long enough to measure tens of thousands of pixels takes the
 * layout -- and then the process -- down with it. Nothing in the transcript
 * hands a native view an unbounded string any more: this draws the first
 * `MARKDOWN_CHUNK_CHARS` and offers the next chunk, and says plainly that it
 * was the app that cut something.
 *
 * Past `MARKDOWN_NATIVE_CEILING` the native view is not used at all. That is
 * the defensive half: a string that long has already defeated whatever
 * produced it, and plain selectable text in a height-capped scroller is a
 * readable answer that cannot abort the app.
 */

/** The one row both caps end in: what was cut, and how to see more of it. */
export const TruncationFooter = memo(function TruncationFooter({
  note,
  onShowMore,
  showMoreLabel,
  extra,
}: {
  note: string;
  onShowMore?: () => void;
  showMoreLabel: string;
  extra?: ReactNode;
}) {
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const colors = usePaneChatColors();
  const { t } = useLingui();

  return (
    <View style={styles.footerRow}>
      <View
        style={[
          styles.badge,
          { borderRadius: profile.chrome.control },
          { borderColor: theme.colors.warning },
        ]}>
        <Text variant="caption" color={theme.colors.warning} style={styles.badgeText}>
          {t`Truncated`}
        </Text>
      </View>
      <Text variant="caption" color={theme.colors.textSubtle} style={styles.footerNote}>
        {note}
      </Text>
      {onShowMore ? (
        <PressableScale
          testID="bounded-show-more"
          accessibilityRole="button"
          accessibilityLabel={showMoreLabel}
          onPress={onShowMore}
          style={[styles.moreChip, { borderRadius: profile.chrome.control }]}>
          <Text variant="caption" color={colors.accent} style={styles.moreChipText}>
            {showMoreLabel}
          </Text>
        </PressableScale>
      ) : null}
      {extra}
    </View>
  );
});

export interface BoundedMarkdownProps {
  markdown: string;
  markdownStyle: MarkdownStyle;
  /**
   * GitHub by default: tables, task lists and block math, and a code block
   * that scrolls sideways instead of clipping, with its language named and a
   * copy button. Commonmark draws none of that -- a table under it is dropped
   * on the floor with `RendererFactory: No renderer for: Table`.
   */
  flavor?: 'commonmark' | 'github';
  containerStyle?: StyleProp<ViewStyle>;
  /** Links are opened by the caller's rule, never by this component's guess. */
  openLinks?: boolean;
  latexMath?: boolean;
  /** Live assistant output: native measurement and display commit complete table rows together. */
  streaming?: boolean;
  /**
   * The selection tint, when a surface wants its own.
   *
   * The transcript's is the accent at full strength, which is what a bubble on
   * a dark card needs. A full-page document reads better under the subtle one,
   * so the asset viewer keeps the tint it has always drawn rather than the
   * transcript's.
   */
  selectionColor?: string;
  /**
   * Headers for the renderer's own image requests: the device's credentials,
   * when the markdown loads images from the gateway.
   */
  imageRequestHeaders?: Record<string, string>;
  /** A tapped image, by the URL it was loaded from. Images are inert without it. */
  onImagePress?: (url: string) => void;
  /** A tapped link to a host file (absolute, relative, `file://` or `sandbox:`). Inert without it. */
  onFileLinkPress?: (path: string, location?: { line?: number; column?: number }) => void;
  /**
   * The row variant: one inline run (`inlineMarkdown`) clamped to this many
   * lines with a tail ellipsis, not selectable, links drawn as text and
   * touches passed to the row underneath. For a task's title or state line.
   */
  clampLines?: number;
  testID?: string;
}

export const BoundedMarkdown = memo(function BoundedMarkdown({
  markdown,
  markdownStyle,
  flavor = 'github',
  containerStyle,
  openLinks = true,
  latexMath = false,
  streaming = false,
  selectionColor,
  imageRequestHeaders,
  onImagePress,
  onFileLinkPress,
  clampLines,
  testID,
}: BoundedMarkdownProps) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const { showToast } = useToast();
  const mono = useMonoFontFamily();
  const [budget, setBudget] = useState(MARKDOWN_CHUNK_CHARS);
  // A tappable file link is set in the mono face and underlined, so its label
  // cannot pass for a web link in the same sentence: the tap opens a file on
  // the session's computer, not a page.
  const fileLinks = openLinks && onFileLinkPress !== undefined;
  const linkStyle = useMemo(
    () =>
      fileLinks
        ? {
            ...markdownStyle,
            linkVariants: {
              ...markdownStyle.linkVariants,
              [LOCAL_FILE_LINK_PATTERN]: { fontFamily: mono, underline: true },
            },
          }
        : markdownStyle,
    [fileLinks, markdownStyle, mono]
  );

  const capped = useMemo(() => capMarkdown(markdown, budget), [markdown, budget]);
  // The ceiling is measured against what would actually be drawn, not against
  // the whole string: a reader who never taps "Show more" never leaves the
  // first chunk, and the first chunk is always inside the ceiling.
  const plain = capped.text.length > MARKDOWN_NATIVE_CEILING;

  const hiddenKb = Math.round(capped.hidden / 1024);
  const footer =
    capped.hidden > 0 ? (
      <TruncationFooter
        note={
          capped.hidden >= 1024
            ? t`${hiddenKb} KB not shown`
            : t`${plural(capped.hidden, { one: '# character not shown', other: '# characters not shown' })}`
        }
        onShowMore={() => setBudget((prev) => prev + MARKDOWN_CHUNK_CHARS)}
        showMoreLabel={t`Show more`}
      />
    ) : null;

  if (clampLines) {
    return (
      <View pointerEvents="none" style={containerStyle} testID={testID}>
        <DiagramMarkdown
          flavor="commonmark"
          markdown={inlineMarkdown(capped.text)}
          markdownStyle={markdownStyle}
          numberOfLines={clampLines}
          ellipsizeMode="tail"
          selectable={false}
          streamingAnimation={false}
          textBreakStrategy="simple"
        />
      </View>
    );
  }

  if (plain) {
    return (
      <View style={[styles.stretch, containerStyle]} testID={testID}>
        <ScrollView
          style={styles.plainScroll}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}>
          <Text
            selectable
            style={[styles.plainText, { color: theme.colors.text, fontFamily: mono }]}>
            {capped.text}
          </Text>
        </ScrollView>
        {footer}
      </View>
    );
  }

  return (
    <View style={[styles.stretch, containerStyle]} testID={testID}>
      <DiagramMarkdown
        flavor={flavor}
        markdown={capped.text}
        markdownStyle={linkStyle}
        containerStyle={styles.stretch}
        selectable
        selectionColor={selectionColor ?? selectionTint(theme.colors.primary, 0.22)}
        selectionHandleColor={theme.colors.primary}
        // The native renderer fades appended text/new rows only, and checks
        // the platform's Reduce Motion setting itself. Its progressive filter
        // must stay enabled for stable measurement even with motion reduced.
        streamingAnimation={streaming}
        streamingConfig={PROGRESSIVE_STREAMING}
        textBreakStrategy="simple"
        // The copy button belongs to the renderer's own code-block header; all
        // this adds is the confirmation the rest of the app gives.
        onCopyPress={({ language }) =>
          showToast({
            variant: 'info',
            title: t`Copied`,
            message: language
              ? t`${language} code copied to clipboard`
              : t`Code copied to clipboard`,
          })
        }
        {...(latexMath ? { md4cFlags: { latexMath: true } } : {})}
        {...(imageRequestHeaders ? { imageRequestHeaders } : {})}
        {...(onImagePress ? { onImagePress: ({ url }: { url: string }) => onImagePress(url) } : {})}
        {...(openLinks
          ? {
              onLinkPress: ({ url }: { url: string }) => {
                if (isSafeExternalLink(url)) {
                  void Linking.openURL(url);
                  return;
                }
                const ref = onFileLinkPress ? localFileLinkReference(url) : null;
                if (ref)
                  onFileLinkPress?.(
                    ref.path,
                    ref.line !== undefined ? { line: ref.line, column: ref.column } : undefined
                  );
              },
            }
          : {})}
      />
      {footer}
    </View>
  );
});

const PROGRESSIVE_STREAMING = { tableMode: 'progressive', codeBlockMode: 'progressive' } as const;

const styles = StyleSheet.create({
  stretch: {
    alignSelf: 'stretch',
  },
  plainScroll: {
    maxHeight: 420,
  },
  // The escape hatch above the native ceiling: a document this long is drawn
  // as one plain selectable block, and it is still a document, so it is still
  // set in the reader's mono face. The family used to be the literal
  // `'monospace'`, which meant the one path that gives up on the markdown
  // renderer also quietly gave up on the reader's font choice -- the same text
  // changed face as it crossed `MARKDOWN_NATIVE_CEILING`. It is merged in from
  // `useMonoFontFamily()` at the render site, because a `StyleSheet.create`
  // object cannot call a hook.
  plainText: {
    fontSize: AGENT_TYPE.mono.size,
    lineHeight: AGENT_TYPE.mono.lineHeight,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 6,
  },
  badge: {
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  badgeText: {
    fontSize: AGENT_TYPE.micro.size,
    fontWeight: '600',
  },
  footerNote: {
    fontSize: AGENT_TYPE.micro.size,
    flexShrink: 1,
  },
  moreChip: {
    minHeight: 26,
    justifyContent: 'center',
    paddingHorizontal: 10,
    borderCurve: 'continuous',
  },
  moreChipText: {
    fontSize: AGENT_TYPE.micro.size,
    fontWeight: '600',
  },
});
