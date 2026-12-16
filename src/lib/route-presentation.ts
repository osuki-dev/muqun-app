import type { NativeStackNavigationOptions } from 'expo-router';

import { appChrome } from '@/constants/appearance';
import type { AppearanceProfile } from '@/lib/appearance-profile';

export type SheetPresentation = 'sheet' | 'fullscreen';

/**
 * How tall a sheet is allowed to be.
 *
 * Named rather than spelled as fractions at every call site: `sheetRouteDetents`
 * below is the only place a detent is chosen, so "make every picker taller" is
 * one edit here instead of a hunt through `_layout.tsx`. An explicit array is
 * still accepted for the sheets whose window is neither of the two shapes.
 *
 * Both platforms cap at three detents and ignore the rest, so none of these is
 * longer than two -- and on Android only the first of them survives, because a
 * multi-detent Android sheet cannot show its own content. `resolveDetents` has
 * the citation, and `sheetRouteContent` decides which one survives.
 */
export type SheetDetents = 'full' | 'expandable' | 'fitToContents' | readonly number[];

/**
 * One setting controls native presentation and the root safe-area frame.
 *
 * Every sheet-shaped route in this app is a native form sheet. The three that
 * were not -- the theme picker, the theme catalogue and pairing -- were
 * `fullScreenModal` frames wearing a hand-drawn X circle, and the owner found
 * the first of them with no way out at all: the X had gone when the sheets were
 * unified, and a full-screen route has no grabber to inherit instead. They are
 * sheets now, so the grabber and the swipe are the close for all of them.
 *
 * One exception, and it is a window size rather than a route: on a Pad the
 * sheets that are work surfaces are shown full-screen (`sheetRouteKinds`), and
 * `SheetScene` draws them the close button a full-screen route needs.
 *
 * Fullscreen entries document why their content needs the whole screen.
 */
export const sheetRoutePresentations: Readonly<Record<string, SheetPresentation>> = {
  // The diagram canvas owns pan/pinch gestures and provides its own close control.
  'diagram-viewer': 'fullscreen',
  // The screen file is parked and not routed. This only records how it presents
  // if the route is registered again; it does not import the map.
  'computer-map': 'fullscreen',
  commands: 'sheet',
  panels: 'sheet',
  // The machines sheet's old address. It renders the same screen as `panels`
  // now -- machines, backends, workspaces and panels are one column -- and
  // stays only so the deep link keeps landing on the sheet it always meant.
  sessions: 'sheet',
  artifacts: 'sheet',
  'pane-history': 'sheet',
  'git-diff': 'sheet',
  'settings-servers': 'sheet',
  'settings-terminal': 'sheet',
  'settings-appearance': 'sheet',
  'settings-alerts': 'sheet',
  'settings-storage': 'sheet',
  'settings-about': 'sheet',
  'settings-stage-diagnostics': 'sheet',
  'settings-language': 'sheet',
  'settings-home-connections': 'sheet',
  'settings-home-layout': 'sheet',
  'web-service': 'sheet',
  'settings-theme': 'sheet',
  'settings-font': 'sheet',
  'settings-theme-browse': 'sheet',
  explore: 'sheet',
  // A whole app screen wearing the theme being judged -- its floor, its
  // wallpaper, its header glass -- which is the one thing a sheet cannot be,
  // because a sheet is a panel over the theme the reader is leaving. Its
  // sliders and its long editor column also pan vertically, which is the
  // gesture a form sheet reads as dismiss.
  'custom-theme': 'fullscreen',
  // The Skia farm: a canvas that takes every touch on it, edge to edge.
  simfarm: 'fullscreen',
  'new-task': 'sheet',
  'voice-input': 'sheet',
  'settings-voice': 'sheet',
  'settings-agents': 'sheet',
  'settings-shepherd': 'sheet',
  'home-target': 'sheet',
  'home-agents': 'sheet',
  'home-agent': 'sheet',
  // The agent's pickers. Every one of them is a destination -- pick a model,
  // pick a workspace, read a diff -- so every one is a route rather than a
  // `<Modal>` the workbench keeps mounted whether it is open or not.
  'agent-sessions': 'sheet',
  'agent-session-tree': 'sheet',
  'agent-subagent-detail': 'sheet',
  'agent-tool-detail': 'sheet',
  'agent-model': 'sheet',
  'agent-mode': 'sheet',
  'agent-workspace': 'sheet',
  'agent-worktree': 'sheet',
  'agent-context': 'sheet',
  'agent-vcs-diff': 'sheet',
  'agent-tasks': 'sheet',
  'server-tasks': 'sheet',
  'agent-shells': 'sheet',
  'agent-guide': 'sheet',
};

/**
 * What a sheet is for, which is what decides its shape on a Pad.
 *
 * A **work surface** is somewhere the reader stays and works: a diff, a file
 * listing and its viewer, a session tree, a transcript, a catalogue, the
 * pairing screen. A **picker** is a question with an answer -- a model, a
 * mode, a workspace, a language -- after which the sheet is gone.
 *
 * On a phone the difference does not show: every sheet is a bottom sheet, and
 * an expandable one already reaches the top of a phone. On a Pad it is the
 * whole difference. iOS presents a form sheet on a regular-width window as a
 * centred card of a fixed width (UIKit's `.formSheet`, which react-native-
 * screens' `formSheet` is), and Android stretches it across the width but not
 * up it -- so the owner's Changes sheet was a diff squeezed into a card in the
 * middle of a 13-inch screen. A work surface takes the window instead; a
 * picker stays a card, because a card is the right size for a question.
 */
export type SheetKind = 'workSurface' | 'picker';

/**
 * Every `sheet` route's kind. A route missing here is a picker, so a new sheet
 * keeps today's shape until someone decides otherwise.
 */
export const sheetRouteKinds: Readonly<Record<string, SheetKind>> = {
  // The diffs, the pane's and the agent's: one row per changed line, and the
  // reason this table exists.
  'git-diff': 'workSurface',
  'agent-vcs-diff': 'workSurface',
  // The files a session produced, and the viewer opened from them.
  artifacts: 'workSurface',
  'pane-history': 'workSurface',
  // A tree of subagents, and the transcript of one of them.
  'agent-session-tree': 'workSurface',
  'agent-subagent-detail': 'workSurface',
  // One tool call's input and output, numbered and panning like a diff.
  'agent-tool-detail': 'workSurface',
  // The catalogue's old address, which forwards to the themes sheet: it takes
  // that sheet's window so the hand-over does not change size.
  'settings-theme-browse': 'picker',
  // Pairing: a viewfinder, two ways in and the install command -- the one
  // screen a new reader has to get through, so it gets the whole window.
  explore: 'workSurface',

  // Switchers. A pick closes them, and the Pad already has the rail for the
  // same question; a card is the right size.
  commands: 'picker',
  panels: 'picker',
  sessions: 'picker',
  'agent-sessions': 'picker',
  'agent-workspace': 'picker',
  'agent-worktree': 'picker',
  // Choices with an answer.
  'agent-model': 'picker',
  'agent-mode': 'picker',
  'settings-theme': 'picker',
  'settings-servers': 'picker',
  'settings-terminal': 'picker',
  'settings-appearance': 'picker',
  'settings-alerts': 'picker',
  'settings-storage': 'picker',
  'settings-about': 'picker',
  'settings-stage-diagnostics': 'picker',
  'settings-font': 'picker',
  'settings-language': 'picker',
  'settings-home-connections': 'picker',
  'settings-home-layout': 'picker',
  'home-target': 'picker',
  'home-agents': 'picker',
  'home-agent': 'picker',
  // Short forms and inspectors: a few fields, a meter, a short list.
  'new-task': 'picker',
  'web-service': 'picker',
  'agent-context': 'picker',
  'voice-input': 'picker',
  'settings-voice': 'picker',
  'settings-agents': 'picker',
  'settings-shepherd': 'picker',
  'agent-tasks': 'picker',
  'server-tasks': 'picker',
  'agent-shells': 'picker',
  'agent-guide': 'picker',
};

/**
 * The one rule: a work surface is full-screen on a Pad, and everything else is
 * exactly what it was. Phones never change.
 */
export function sheetPresentationFor(
  kind: SheetKind,
  { isPad }: { isPad: boolean }
): SheetPresentation {
  return isPad && kind === 'workSurface' ? 'fullscreen' : 'sheet';
}

/**
 * Whether a route is a sheet that is being shown full-screen, which is the
 * case that needs a close button drawn: a form sheet is closed by its grabber
 * and the swipe, and a full-screen modal has neither.
 */
export function isFullscreenSheetRoute(route: string, isPad: boolean): boolean {
  return (
    (sheetRoutePresentations[route] ?? 'sheet') === 'sheet' &&
    sheetPresentationFor(sheetRouteKinds[route] ?? 'picker', { isPad }) === 'fullscreen'
  );
}

/**
 * How tall each sheet opens, and how much taller it drags on iOS.
 *
 * This lived as a literal second argument at every `<Stack.Screen>` in
 * `_layout.tsx`, which made the table above tell half the truth: presentation
 * was chosen in one place and height in another. Both are here now, next to
 * `sheetRouteContent`, which is the other half of what a route's height is --
 * so that reading one route's entry tells the whole story rather than sending
 * the reader to `_layout.tsx` for the rest of it.
 *
 * A route missing from this table gets `'full'`, the same default
 * `sheetPresentationOptions` has always had.
 */
export const sheetRouteDetents: Readonly<Record<string, SheetDetents>> = {
  commands: 'expandable',
  panels: 'expandable',
  // The machines sheet's old deep link renders the same screen as `panels`, so
  // it takes the same window rather than the pair of detents it chose when it
  // was a list of its own.
  sessions: 'expandable',
  artifacts: 'expandable',
  'pane-history': 'expandable',
  'git-diff': 'expandable',
  // Both are lists the reader scrolls -- thirty-two packs, or a catalogue -- so
  // both take the expandable window every other list sheet has rather than the
  // whole screen.
  'settings-theme': 'expandable',
  'settings-theme-browse': 'expandable',
  // A machine's row opens into an edit form: room above the keyboard.
  'settings-servers': 'expandable',
  // Settings groups without text fields are as tall as their rows: three
  // alert switches are a short sheet, not a tall one with a band of ground
  // under them. A group longer than the expandable window stops there and
  // scrolls (`SheetScene`'s `fitsContent`).
  'settings-terminal': 'fitToContents',
  // Its rows are taller than the fitted cap: the tall sheet Computers uses,
  // so it opens with every row showing instead of scrolling.
  'settings-appearance': 'expandable',
  'settings-alerts': 'fitToContents',
  // Storage is a long, asynchronously populated list. A stable detent avoids
  // retaining an undersized native content measurement when it is reopened.
  'settings-storage': 'expandable',
  'settings-about': 'fitToContents',
  'settings-stage-diagnostics': 'fitToContents',
  // Two font groups, including a URL field that needs room above the keyboard.
  'settings-font': 'expandable',
  // One short list of languages: as tall as it is, and no taller.
  'settings-language': 'fitToContents',
  'settings-home-connections': 'fitToContents',
  // Three layout previews and their descriptions, sized to what it holds.
  'settings-home-layout': 'fitToContents',
  // Full height leaves room for the composer and keyboard.
  'new-task': 'expandable',
  'home-target': 'fitToContents',
  'home-agents': 'fitToContents',
  'home-agent': 'fitToContents',
  // Open a web service (card #829). One field with a row of shortcuts over it:
  // a full-height sheet for a port number would be the app implying the task is
  // bigger than typing four digits.
  'web-service': 'fitToContents',
  // Pairing: a viewfinder, two fields and a way in.
  explore: 'expandable',
  'agent-sessions': 'expandable',
  'agent-session-tree': 'full',
  // A contextual transcript above the tree or workbench. It is always the
  // largest sheet and replaces its target in place rather than stacking peers.
  'agent-subagent-detail': 'full',
  // A tool call's input and output: as tall as the screen, like the diff it
  // is drawn as.
  'agent-tool-detail': 'full',
  // A model list is usually browsed and sometimes filtered to two rows. At the
  // expandable detent those two rows sat at the top of a sheet that was 82% of
  // the screen, and the rest was ground. It opens at just over half and drags to
  // full, which is the same two shapes with far less void under a short list.
  'agent-model': [0.6, 1],
  'agent-mode': 'expandable',
  'agent-workspace': 'expandable',
  // The project's checkouts: a short list, a create form under it, and a
  // keyboard over both while the name is being typed. Expandable, so the fields
  // have somewhere to come up to.
  'agent-worktree': 'expandable',
  'agent-context': 'expandable',
  'voice-input': 'fitToContents',
  // Three fields: room above the keyboard, like the font sheet.
  'settings-voice': 'expandable',
  'settings-agents': 'expandable',
  'settings-shepherd': 'expandable',
  'agent-vcs-diff': 'expandable',
  // A short list with its own scroll root, so it takes a bounded viewport rather
  // than circular fit-to-content sizing.
  'agent-tasks': [0.65, 0.9],
  // The selected server's task ledger: grouped rows and one task's detail in
  // place of them, so it reaches nearly the full height for a long summary.
  'server-tasks': [0.65, 0.95],
  // What is still running after the agent moved on: a short list with one
  // expandable output box, so it takes a bounded viewport for the same reason.
  'agent-shells': [0.65, 0.9],
  // One banner, one command and one button: content-sized, for the reason
  // `web-service` is.
  'agent-guide': 'fitToContents',
};

/**
 * Where an expandable sheet opens, as a share of the window -- and the tallest
 * a content-sized settings sheet grows before its rows scroll.
 */
export const EXPANDABLE_DETENT = 0.82;

/** The named windows, spelled out. Ascending, which `highest` relies on. */
const NAMED_DETENTS: Readonly<Record<'full' | 'expandable', readonly number[]>> = {
  full: [1],
  expandable: [EXPANDABLE_DETENT, 1],
};

/**
 * The fractions a sheet may sit at, or `'fitToContents'`, which is not a height
 * at all but an instruction to measure the content.
 */
function detentHeights(detents: SheetDetents): readonly number[] | 'fitToContents' {
  if (detents === 'fitToContents') return 'fitToContents';
  if (detents === 'full' || detents === 'expandable') return NAMED_DETENTS[detents];
  return detents;
}

/** What a sheet holds, which is what decides its one Android height. */
export type SheetContent = 'list' | 'short';

/**
 * The sheets whose content is a list long enough to run past the sheet.
 *
 * This decides one thing, and only on Android: which single detent the sheet
 * gets (see `resolveDetents`). A list sheet opens at its **largest**, so the
 * most rows fit; everything else keeps the height it opens at today.
 *
 * Correctness does not depend on this table -- a single detent is reachable
 * whichever detent it is, because the laid-out height and the visible height
 * become the same number either way. It is a judgement about how tall a sheet
 * should arrive, and the cost of getting an entry wrong is a sheet that opens
 * taller or shorter than it wants, never a row nobody can reach.
 */
export const sheetRouteContent: Readonly<Record<string, SheetContent>> = {
  'settings-appearance': 'list',
  'settings-servers': 'list',
  'settings-voice': 'list',
  'settings-agents': 'list',
  'settings-shepherd': 'list',
  // The quick actions: tiles, then a grouped list that grows with the machine.
  commands: 'list',
  // Machines, backends, workspaces and panels in one column -- "what is
  // running", and the longest list in the app on a busy server. `sessions` is
  // the same screen under its old deep link, so it takes the same height.
  panels: 'list',
  sessions: 'list',
  // The files a session produced.
  artifacts: 'list',
  'pane-history': 'list',
  // A diff: one row per line, so it is a list by definition.
  'git-diff': 'list',
  'agent-vcs-diff': 'list',
  // Thirty-two packs, and a catalogue that is longer.
  'settings-theme': 'list',
  'settings-theme-browse': 'list',
  // The agent's long pickers. The model sheet is the one the owner reported:
  // 126 models, and the last of them has to be reachable.
  'agent-model': 'list',
  'agent-workspace': 'list',
  'agent-sessions': 'list',
  'agent-session-tree': 'list',
  'agent-subagent-detail': 'list',
  'agent-tool-detail': 'list',
  'agent-worktree': 'list',
  // What is still running after the agent moved on.
  'agent-shells': 'list',
  'agent-tasks': 'list',
  'server-tasks': 'list',
  // Pairing is not a list, but it is as tall as one: a camera the size of the
  // sheet's width, two other ways in, and the install command under them. At
  // its first detent the last of those was below the fold with nothing to
  // say it was there, on the one screen a new reader has to get through.
  explore: 'list',

  // Sheets that are not lists by nature but are as tall as one in practice. The
  // owner's rule, after finding the context sheet cut off at "Behaviour": long
  // content opens at the tallest detent. Context is a meter, nine figures and
  // a group of switches; the font sheet is two slots of five rows each; the
  // language sheet is twelve languages; the agent list grows with whatever the
  // reader has defined under `.opencode/agent`; the guide is a page of prose.
  'agent-context': 'list',
  'voice-input': 'short',
  'agent-mode': 'list',
  'settings-font': 'list',
  'settings-language': 'list',
  'settings-home-connections': 'short',
  'agent-guide': 'list',

  // A short form and nothing else, which opens where it always has. A sheet
  // that jumps to full height to ask for two fields is louder than the
  // question.
  'new-task': 'short',
  'home-target': 'short',
  'home-agents': 'short',
  'home-agent': 'short',
  'settings-home-layout': 'short',
  'web-service': 'short',
  // The settings groups are content-sized, capped by `SheetScene`'s `fitsContent`.
  'settings-terminal': 'short',
  'settings-alerts': 'short',
  'settings-storage': 'list',
  'settings-about': 'short',
  'settings-stage-diagnostics': 'short',
};

/**
 * One detent on Android, and why the documentation leaves no alternative.
 *
 * react-native-screens lays an Android form sheet out at its **largest** detent
 * whatever detent it is resting at, and reaches a smaller one by sliding the
 * whole view down the screen. That is not an oversight to be worked around with
 * a better arrangement of children -- it is the design, stated in the library:
 *
 * > For Yoga we require the container height to be "stable" to avoid updating
 * > content size in flight. If left as MATCH_PARENT, BottomSheetDialog
 * > dynamically applies insets as padding when sheet overflows status bar or
 * > display cutout. This causes Yoga to recalculate the layout, resulting in UI
 * > flickering during the drag gesture.
 * >   -- `gamma/modals/formsheet/FormSheetDimensionsCoordinator.kt:75-81`
 *
 * The consequence is that a `flex: 1` scroller inside a multi-detent Android
 * sheet is handed a viewport `(largest - current) / largest` taller than the
 * sheet anyone can see, and that excess hangs below the screen edge where no
 * amount of scrolling reaches it -- a scroller's travel is `content - viewport`
 * and it is the *viewport's* own bottom that is off-screen. The owner found it
 * on the workspace switcher; for the model picker's `[0.6, 1]` it is 40%.
 *
 * Every documented escape was checked against 4.28.0, and this is why the
 * answer is one detent rather than a restructure:
 *
 * - **Nesting is not the problem.** No first-child or direct-child rule exists
 *   for a sheet's scroller. The package states such a rule only for
 *   `scrollEdgeEffects` (`types.tsx:245`, iOS), tab scroll-to-top
 *   (`TabsScreen.types.ts:72-74`), `HeaderConfig` (`ScreenStackItem.tsx:145`)
 *   and `ScreenFooter` (`ScreenFooter.kt:29`). Material's own
 *   `BottomSheetBehavior.findScrollingChild` is an unbounded recursive
 *   depth-first search, re-run on every layout pass, so the scroller is found
 *   at any depth. The heading and the ground above ours cost it nothing.
 * - **`sheetExpandsWhenScrolledToEdge` does not exist on Android.** It is
 *   `@platform ios` (`types.tsx:453-460`); the value is stored at
 *   `Screen.kt:96`, assigned at `ScreenViewManager.kt:378`, and read nowhere.
 *   The newer API says so outright: `// TODO: @t0maboro - implement later`
 *   (`FormSheetHostViewManager.kt:106-111`).
 * - **`sheetInitialDetentIndex` moves the sheet, not the layout.** It seeds the
 *   behaviour's state only (`SheetDelegate.kt:34-42`); `maxAllowedHeight` is
 *   still `heightAt(count - 1)` (`SheetDetents.kt:55`). Opening at `'last'`
 *   would put the dead zone back the moment the reader dragged down.
 * - **`sheetDefaultResizeAnimationEnabled` is unreachable** unless the sheet is
 *   `fitToContents` (`Screen.kt:157-176`), which a list sheet is not.
 * - **`unstable_sheetFooter` cannot size a viewport.** It is an overlay laid
 *   out by hand against the live sheet offset, and React is told nothing about
 *   it ("React has no clue about updates enforced in below method",
 *   `ScreenFooter.kt:239-266`).
 *
 * So: one detent. `useSingleDetent` (`BottomSheetBehaviorExt.kt:19-34`) pins the
 * sheet, the laid-out height and the visible height become the same number, and
 * the overflow is nought -- which is what makes every row reachable, and what
 * makes Expo's own promise for numeric detents true again: "your modal content
 * can use `flex: 1` to fill the available space within the sheet".
 *
 * Which detent is `sheetRouteContent`'s call. A **list** sheet takes its
 * largest, so it arrives tall and the most rows fit; everything else keeps the
 * height it opens at today. What Android still loses is dragging a sheet
 * taller. iOS keeps the whole array, because it resizes the presented view to
 * each detent and has none of this.
 */
export function resolveDetents(
  detents: SheetDetents,
  content: SheetContent = 'short',
  platform: string | undefined = process.env.EXPO_OS
): NativeStackNavigationOptions['sheetAllowedDetents'] {
  const heights = detentHeights(detents);
  if (heights === 'fitToContents') return 'fitToContents';
  if (platform !== 'android' || heights.length <= 1) return [...heights];
  // `Math.max` rather than the last entry, because that is how the native side
  // reads the array too (`SheetDetents.highest()`).
  return [content === 'list' ? Math.max(...heights) : heights[0]!];
}

/** Route presentation is explicit: browsing is a page; short actions are sheets. */
export function sheetPresentationOptions(
  presentation: SheetPresentation,
  detents: SheetDetents = 'full',
  content: SheetContent = 'short'
): NativeStackNavigationOptions {
  if (presentation === 'fullscreen')
    return {
      presentation: 'fullScreenModal',
      animation: 'default',
      gestureEnabled: false,
    };
  return {
    presentation: 'formSheet',
    sheetAllowedDetents: resolveDetents(detents, content),
    sheetGrabberVisible: true,
    // One radius for every sheet, on both platforms. Left unset the prop
    // defaults to -1, which iOS reads as "system default" (~10pt) and Android
    // clamps to 0 -- square top corners. See `appChrome.radius.sheet`.
    sheetCornerRadius: appChrome.radius.sheet,
    contentStyle: { backgroundColor: 'transparent' },
  };
}

/**
 * The options for a sheet route, both halves read from the tables above.
 *
 * Explicit full-screen routes and Pad work surfaces keep their native
 * presentation and gesture policy with the default navigation animation.
 */
export function sheetRouteOptions(
  route: string,
  profile?: AppearanceProfile,
  reduceMotion = false,
  /**
   * Whether the window is a Pad (`responsiveWorkspaceLayout(width).mode`). A
   * work surface is full-screen there; see `sheetRouteKinds`.
   */
  isPad = false,
  platform: string | undefined = process.env.EXPO_OS
): NativeStackNavigationOptions {
  if (isFullscreenSheetRoute(route, isPad))
    return {
      ...sheetPresentationOptions('fullscreen'),
      ...(reduceMotion ? { animation: 'none', animationDuration: 0 } : {}),
    };
  const options = sheetPresentationOptions(
    sheetRoutePresentations[route] ?? 'sheet',
    sheetRouteDetents[route] ?? 'full',
    sheetRouteContent[route] ?? 'short'
  );
  const centeredSettings = isCenteredSettingsSheetRoute(route, isPad, platform);
  return {
    ...options,
    ...(profile ? { sheetCornerRadius: profile.chrome.sheet } : {}),
    ...(centeredSettings
      ? {
          // The transparent native host still spans the window. Its full-width
          // elevation would outline invisible side gutters rather than the card.
          sheetElevation: 0,
          // Keep the content host full-width so SheetRouteFrame can receive
          // side-gutter taps. The frame caps and clips only its painted child.
        }
      : {}),
    // Duration alone does not disable native Android transitions.
    ...(reduceMotion ? { animation: 'none', animationDuration: 0 } : {}),
  };
}

export const PAD_SETTINGS_SHEET_WIDTH = 640;

/** UIKit already owns its card and outside dismissal; Android needs both. */
export function isCenteredSettingsSheetRoute(
  route: string,
  isPad: boolean,
  platform: string | undefined = process.env.EXPO_OS
): boolean {
  return (
    platform === 'android' &&
    isPad &&
    route.startsWith('settings-') &&
    sheetRouteKinds[route] === 'picker'
  );
}

/**
 * Whether a screen with `routesAbove` stacked over it can still be seen.
 *
 * Navigation blurs a screen the moment anything is pushed over it, but every
 * route in `sheetRoutePresentations` that is shown as a sheet is a form sheet
 * that leaves the screen underneath in view -- above its top edge, and through
 * its whole slide down on the way out. Only a full-screen route (or a work
 * surface a Pad shows full-screen) actually takes the screen away.
 */
export function seenThroughRoutes(routesAbove: readonly string[], isPad: boolean): boolean {
  return routesAbove.every(
    (route) => sheetRoutePresentations[route] === 'sheet' && !isFullscreenSheetRoute(route, isPad)
  );
}
