import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import {
  SHELL_WALLPAPER_FALLBACK,
  ThemeArtwork,
  useHasThemeArtwork,
} from '@/components/theme-artwork';
import { useBrandMark } from '@/components/brand-mark';
import { useThemeMode, useThemeTokens, Text } from '@osuki-dev/ui';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import {
  StorageIcon,
  InformationIcon,
  AppearanceIcon,
  NotificationsIcon,
  TerminalIcon,
  NextIcon,
  ComputerIcon,
  MicrophoneIcon,
  SettingsIcon,
} from '@/icons';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Trans, useLingui } from '@lingui/react/macro';

import { NAV_HEADER_CONTROL_SIZE } from '@/components/nav-header';
import { ScreenHeader } from '@/components/screen-header';
import { SettingsRegistration } from '@/components/settings-registration';
import { LADDER, SettingsNavRow, SettingsCard } from '@/components/settings-chrome';
import { SettingsSecurity } from '@/components/settings-security';
import { NAV_HEADER_TOP_GAP } from '@/constants/nav-header';
import { DURATION, ENTRY_BUDGET_MS, entryRise, STAGGER } from '@/lib/motion';
import { staggerDelay } from '@/lib/stagger';
import { RenderTally, useRenderTally } from '@/lib/render-tally';

/**
 * Settings stay comfortably readable when the route fills a tablet window.
 *
 * `width: '100%'` keeps the phone layout unchanged. The cap only takes effect
 * when the scene is wider than the content needs to be.
 */
const SETTINGS_CONTENT_MAX_WIDTH = 760;

/**
 * The height the floating header takes out of the top of the page.
 *
 * The header is laid over the scroll rather than stacked above it, which is how
 * the server page carries its own pills: content passes under the glass instead
 * of stopping at a band. `NAV_HEADER_TOP_GAP` + the header's controls + its own
 * 8 of bottom padding, plus a section gap so the entry list has breathing room
 * below the navigation on both phones and tablets.
 */
const HEADER_INSET = NAV_HEADER_TOP_GAP + NAV_HEADER_CONTROL_SIZE + 8 + LADDER.section;

/** The entry list. Labels are translated in the component, with the hook's `t`. */
const ROWS = [
  { route: '/settings-appearance', icon: AppearanceIcon },
  { route: '/settings-terminal', icon: TerminalIcon },
  { route: '/settings-voice', icon: MicrophoneIcon },
  { route: '/settings-alerts', icon: NotificationsIcon },
  { route: '/settings-servers', icon: ComputerIcon },
  { route: '/settings-agents', icon: SettingsIcon },
  { route: '/settings-shepherd', icon: SettingsIcon },
  { route: '/settings-storage', icon: StorageIcon },
  { route: '/settings-about', icon: InformationIcon },
] as const;

/** Security, then the footer line with the version block: what follows the rows. */
const TAIL_COUNT = 2;

/**
 * When the last row starts rising, which the tail waits out from its own
 * mount. Derived from the row count, and `entryRise` clamps whatever it adds
 * up to inside `ENTRY_BUDGET_MS`.
 */
const ROWS_SETTLED_MS = staggerDelay(
  ROWS.length - 1,
  ROWS.length,
  STAGGER.entry,
  DURATION.short,
  ENTRY_BUDGET_MS
);

/** Settings gathers everyday preferences and app management into one entry list. */
export default function SettingsScreen() {
  const router = useRouter();
  const profile = useAppearanceProfile();
  const surfaceBackground = useSurfaceBackground();
  // Loose text on this page -- the two lines below the last card -- has no card
  // under it, so against a pack's wallpaper it is read on whatever the picture
  // happens to put there. `SettingsSection` already solved this for its
  // instrument labels; these two are the only other bare strings on the page.
  const hasShell = useHasThemeArtwork('shell.wallpaper', SHELL_WALLPAPER_FALLBACK);
  // `t` from the hook, not the global `t` from `@lingui/core/macro`.
  //
  // React Compiler is enabled, and it will memoize a global `t` call whose
  // arguments have not changed -- it has no way to know the result also depends
  // on the active locale. The symptom is a half-translated screen after a
  // language switch: `<Trans>` elements move and everything built from a `t`
  // call keeps the old language. The hook's `t` is bound to the Lingui context,
  // so the compiler sees a dependency that actually changes.
  const { t } = useLingui();
  const labels = {
    '/settings-appearance': t`Appearance`,
    '/settings-terminal': t`Terminal`,
    '/settings-voice': t`Voice to text`,
    '/settings-alerts': t`Alerts`,
    '/settings-servers': t`Computers`,
    '/settings-agents': t`Agents`,
    '/settings-shepherd': t`Orchestration`,
    '/settings-storage': t`Storage`,
    '/settings-about': t`About`,
  } satisfies Record<(typeof ROWS)[number]['route'], string>;
  const theme = useThemeTokens();
  const { resolvedMode } = useThemeMode();
  const brandMark = useBrandMark();
  const insets = useSafeAreaInsets();
  // The hugging plate `SettingsSection` already gives its instrument labels,
  // for the two bare strings at the end of the page that have no card of their
  // own. `null` when no pack supplies a wallpaper: on a flat ground the text is
  // read against `background` either way, and a plate there is a box nobody
  // asked for.
  const plate = hasShell
    ? {
        backgroundColor: surfaceBackground(theme.colors.background),
        paddingHorizontal: LADDER.gap,
        paddingVertical: LADDER.tight,
        borderRadius: profile.radius.sm,
        overflow: 'hidden' as const,
      }
    : null;
  useRenderTally('SettingsScreen');

  // The native security probe runs after the page transition settles.
  const [deep, setDeep] = useState(false);
  useEffect(() => {
    const handle = requestIdleCallback(() => setDeep(true), { timeout: 250 });
    return () => cancelIdleCallback(handle);
  }, []);

  const version = Constants.expoConfig?.version ?? Application.nativeApplicationVersion ?? '—';
  const build = Application.nativeBuildVersion;

  return (
    <View style={[styles.page, { backgroundColor: surfaceBackground(theme.colors.background) }]}>
      <ThemeArtwork
        slot="shell.wallpaper"
        fallbackSlot={SHELL_WALLPAPER_FALLBACK}
        waitForTransition
      />
      <StatusBar animated style={resolvedMode === 'dark' ? 'light' : 'dark'} />

      <RenderTally id="settings">
        <ScrollView
          // Inset from the sides, not padded: the column then centres in the
          // safe area and keeps its measure beside a side status bar (iPhone
          // Duo). The wallpaper above is a sibling and stays full-bleed.
          style={{ marginLeft: insets.left, marginRight: insets.right }}
          contentContainerStyle={[styles.content, { paddingTop: insets.top + HEADER_INSET }]}
          contentInsetAdjustmentBehavior="never"
          onScroll={deep ? undefined : () => setDeep(true)}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}>
          {/* First mount only: `entering` runs when a row mounts, and the page
              stays mounted under its sub-pages, so coming back from one does
              not replay the sequence. `riseIn` carries the system
              reduce-motion check, so with it on the rows are simply there. */}
          <SettingsCard enter={entryRise}>
            {ROWS.map(({ route, icon }) => (
              <SettingsNavRow
                key={route}
                icon={icon}
                trailing={NextIcon}
                label={labels[route]}
                testID={route.slice(1) + '-row'}
                onPress={() => router.push(route)}
              />
            ))}
          </SettingsCard>

          {deep ? (
            <>
              {/* Mounted after the idle callback, so already behind the rows;
                  `after` keeps them behind the last row even when the callback
                  comes early. */}
              <Animated.View entering={entryRise(0, TAIL_COUNT, ROWS_SETTLED_MS)}>
                <SettingsSecurity title={t`Security`} />
              </Animated.View>

              {/* The footer line, the mark, the version and the registration
                  line arrive as one beat: a wrapper with the page's own gap,
                  because the registration link renders nothing outside
                  mainland China and an empty animated box of its own would
                  still take a gap. */}
              <Animated.View
                entering={entryRise(1, TAIL_COUNT, ROWS_SETTLED_MS)}
                style={styles.tail}>
                <View style={[styles.footer, plate ? { ...plate, alignSelf: 'flex-start' } : null]}>
                  <SettingsIcon size={16} color={theme.colors.textMuted} />
                  <Text variant="caption" color={theme.colors.textMuted} style={styles.footerText}>
                    <Trans>Muqun settings stay on this device.</Trans>
                  </Text>
                </View>

                {/* Keep version information easy to find without a second navigation row. */}
                <View style={styles.brand}>
                  <Image
                    // The selected launcher icon's in-app cut, with a real alpha
                    // channel rather than the launcher's opaque plate, which on a
                    // themed page reads as a square nobody asked for.
                    source={brandMark}
                    style={styles.brandMark}
                    contentFit="contain"
                    // Decorative: the version alongside it already names the app,
                    // and the screen is titled `Settings`.
                    accessible={false}
                  />
                  <Text
                    variant="caption"
                    color={theme.colors.textMuted}
                    testID="settings-version"
                    // Hidden on purpose: a long press opens the Stage's art
                    // log, for a bug report about the 3D Home's pictures.
                    onLongPress={() => router.push('/settings-stage-diagnostics')}
                    // Keep the version plate aligned with the mark.
                    style={
                      plate
                        ? { ...styles.brandVersion, ...plate, alignSelf: 'center' }
                        : styles.brandVersion
                    }>
                    <Trans>
                      Version {version}
                      {build ? ` (${build})` : ''}
                    </Trans>
                  </Text>
                </View>
                <SettingsRegistration />
              </Animated.View>
            </>
          ) : null}
        </ScrollView>
      </RenderTally>

      {/* Last, and absolutely positioned, so the page scrolls underneath the
          glass rather than stopping at it -- the same relationship the server
          page's pills have with the terminal behind them. It used to sit in a
          band above the scroll, which is the one thing on this screen that
          could not have come from the same app as the server page. */}
      <View pointerEvents="box-none" style={styles.header}>
        <ScreenHeader title={t`Settings`} contentMaxWidth={SETTINGS_CONTENT_MAX_WIDTH} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: { position: 'absolute', top: 0, left: 0, right: 0 },
  content: {
    width: '100%',
    maxWidth: SETTINGS_CONTENT_MAX_WIDTH,
    alignSelf: 'center',
    paddingHorizontal: LADDER.gutter,
    paddingBottom: LADDER.section + LADDER.gutter,
    gap: LADDER.section,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: LADDER.gap,
    paddingHorizontal: LADDER.tight,
  },
  // A row lays its children out at their intrinsic width, so this line ran past
  // the plate's right edge in any language whose translation is longer than the
  // English -- Japanese renders it as 牧群（ぼくぐん）の設定は…, half again as
  // wide. Shrinking is what lets it wrap instead. `minWidth: 0` goes with it
  // because `flexShrink` alone will not take a box below its content width.
  footerText: { flexShrink: 1, minWidth: 0 },
  // The page's own gap, carried inside the one animated box the footer line,
  // the brand block and the registration line share.
  tail: { gap: LADDER.section },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: LADDER.snug,
    // The page's own `gap: LADDER.section` already sits above this, so the mark
    // is not crowded by the line about settings staying on the device.
    paddingBottom: LADDER.gutter,
  },
  // Larger than the flat mark was: this artwork is rendered with depth and
  // reads as a smudge below about this size.
  brandMark: { width: 64, height: 64 },
  // Centred even when the string wraps, which it does in the locales that spell
  // `Version` out at length.
  brandVersion: { textAlign: 'center' },
});
