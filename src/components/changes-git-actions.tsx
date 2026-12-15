import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { Dialog, resolveFontStyle, Text, TextField, useThemeTokens, useToast } from '@osuki-dev/ui';

import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { PressableScale } from '@/components/pressable-scale';
import { SHEET_LADDER } from '@/components/sheet-scene';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import { useMonoFontFamily } from '@/hooks/use-user-fonts';
import {
  BranchIcon,
  CloseIcon,
  DisclosureDownIcon,
  DisclosureUpIcon,
  DoneIcon,
  MoveDownIcon,
  MoveUpIcon,
} from '@/icons';
import type { VcsFilesMode, VcsRepoState } from '@/lib/agent-protocol';
import { agentRequestErrorDetail, isAgentOfflineError } from '@/lib/agent-request-error';
import {
  shouldStageAllForCommit,
  type ExecuteAgentVcsCommitResult,
  type VcsCommitPhase,
  type VcsGitRepoOverview,
  type VcsSyncAction,
} from '@/lib/agent-vcs-ops';
import { recoverWith, settleAfter } from '@/lib/compiler-safe-control-flow';
import type { GitFileChange } from '@/lib/git-diff';
import { fadeIn, fadeOut } from '@/lib/motion';

export interface ChangesGitOpsConfig {
  /** Read repository overview (branches, ahead/behind, remote). */
  loadOverview: (signal?: AbortSignal) => Promise<VcsGitRepoOverview>;
  /** Stage one or more paths, or all changes. */
  stage: (input: { paths?: readonly string[]; all?: boolean }) => Promise<void>;
  /** Unstage one or more paths, or all staged changes. */
  unstage: (input: { paths?: readonly string[]; all?: boolean }) => Promise<void>;
  /** Switch to an existing local branch. */
  checkout: (branch: string) => Promise<string>;
  /** Run fetch, pull, or push against the configured remote. */
  sync: (action: VcsSyncAction) => Promise<string>;
  /** Commit (and optionally push), generating an AI message in an ephemeral session when blank. */
  commit: (input: {
    message: string;
    stageAll: boolean;
    push: boolean;
    signal?: AbortSignal;
    onPhase?: (phase: VcsCommitPhase) => void;
  }) => Promise<ExecuteAgentVcsCommitResult>;
}

export interface ChangesGitActionsProps {
  ops: ChangesGitOpsConfig;
  scope: VcsFilesMode;
  changes: readonly GitFileChange[];
  repo?: VcsRepoState;
  indexed: boolean;
  notARepo: boolean;
  truncated: boolean;
  refreshToken: number;
  onMutated: () => void;
  discardAll?: () => Promise<void>;
}

type BusyAction =
  | 'stage_all'
  | 'unstage_all'
  | 'checkout'
  | 'discard_all'
  | 'pull'
  | 'push'
  | 'commit'
  | 'commit_push'
  | null;

function formatOpsError(err: unknown, offlineText: string, fallbackText: string): string {
  if (isAgentOfflineError(err)) return offlineText;
  const detail = agentRequestErrorDetail(err);
  if (detail.message) return detail.message;
  if (detail.code) return detail.code;
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return fallbackText;
}

/**
 * Compact Git workbench controls for `ChangesSheet` when the Gateway advertises
 * `vcs_git_ops_v1`: branch switch, Pull/Push sync, batch stage/unstage,
 * and 1-click Commit / Commit & Push with optional commit message input (auto-
 * generating a convention-matching message in an ephemeral session when blank).
 */
export const ChangesGitActions = memo(function ChangesGitActions({
  ops,
  scope,
  changes,
  repo,
  indexed,
  notARepo,
  truncated,
  refreshToken,
  onMutated,
  discardAll,
}: ChangesGitActionsProps) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const profile = useAppearanceProfile();
  const surfaceBackground = useSurfaceBackground();
  const mono = useMonoFontFamily();
  const { showToast } = useToast();

  const [overview, setOverview] = useState<VcsGitRepoOverview | null>(null);
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [commitPhase, setCommitPhase] = useState<VcsCommitPhase | null>(null);
  const [confirmDiscardAll, setConfirmDiscardAll] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const commitAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      commitAbortRef.current?.abort();
      commitAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (notARepo) {
      setOverview(null);
      setBranchPickerOpen(false);
      return;
    }
    let active = true;
    const controller = new AbortController();
    ops
      .loadOverview(controller.signal)
      .then((next) => {
        if (active) setOverview(next);
      })
      .catch(() => {
        // Keep the last known overview on transient refresh failure.
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [ops, notARepo, refreshToken]);

  const offlineMessage = t`The computer could not be reached.`;
  const fallbackError = t`The Git command did not complete.`;

  const runAction = useCallback(
    (kind: Exclude<BusyAction, null>, task: () => Promise<void>) => {
      if (busyAction !== null) return;
      setActionError(null);
      setBusyAction(kind);
      void settleAfter(
        () =>
          recoverWith(task, (err) => {
            const message = formatOpsError(err, offlineMessage, fallbackError);
            setActionError(message);
            showToast({ variant: 'danger', title: t`Git action failed`, message });
          }),
        () => {
          setBusyAction(null);
          setCommitPhase(null);
        }
      );
    },
    [busyAction, fallbackError, offlineMessage, showToast, t]
  );

  const handleCheckout = useCallback(
    (branch: string) => {
      setBranchPickerOpen(false);
      runAction('checkout', async () => {
        const summary = await ops.checkout(branch);
        showToast({ variant: 'success', title: t`Switched branch`, message: summary });
        onMutated();
      });
    },
    [onMutated, ops, runAction, showToast, t]
  );

  const handleSync = useCallback(
    (action: 'pull' | 'push') => {
      runAction(action, async () => {
        const summary = await ops.sync(action);
        const title = action === 'pull' ? t`Pulled changes` : t`Pushed changes`;
        showToast({ variant: 'success', title, message: summary });
        onMutated();
      });
    },
    [onMutated, ops, runAction, showToast, t]
  );

  const handleStageAll = useCallback(() => {
    runAction('stage_all', async () => {
      await ops.stage({ all: true });
      onMutated();
    });
  }, [onMutated, ops, runAction]);

  const handleUnstageAll = useCallback(() => {
    runAction('unstage_all', async () => {
      await ops.unstage({ all: true });
      onMutated();
    });
  }, [onMutated, ops, runAction]);

  const stageAll = shouldStageAllForCommit(changes);

  const handleCommit = useCallback(
    (push: boolean) => {
      const kind: Exclude<BusyAction, null> = push ? 'commit_push' : 'commit';
      runAction(kind, async () => {
        commitAbortRef.current?.abort();
        const controller = new AbortController();
        commitAbortRef.current = controller;
        const result = await settleAfter(
          () =>
            ops.commit({
              message: commitMessage,
              stageAll,
              push,
              signal: controller.signal,
              onPhase: (phase) => setCommitPhase(phase),
            }),
          () => {
            if (commitAbortRef.current === controller) {
              commitAbortRef.current = null;
            }
          }
        );

        if (result.committed) {
          setCommitMessage('');
          onMutated();
        }

        if (result.pushError) {
          const pushFailure = t`${result.summary}, but push failed: ${result.pushError}`;
          setActionError(pushFailure);
          showToast({ variant: 'danger', title: t`Push failed`, message: pushFailure });
          return;
        }

        const toastTitle = result.pushed ? t`Committed and pushed` : t`Committed changes`;
        const firstLine = result.message.split('\n')[0]?.trim() || result.summary;
        showToast({ variant: 'success', title: toastTitle, message: firstLine });
      });
    },
    [commitMessage, onMutated, ops, runAction, showToast, stageAll, t]
  );

  const toggleBranchPicker = useCallback(() => {
    setBranchPickerOpen((open) => !open);
  }, []);

  const clearError = useCallback(() => setActionError(null), []);

  if (notARepo || overview?.isRepo === false) return null;

  const busy = busyAction !== null;
  const currentBranch = overview?.branch ?? repo?.branch ?? null;
  const detached = overview?.detached ?? repo?.detached ?? false;
  const headShort = (overview?.head ?? repo?.head ?? '')?.slice(0, 7) || null;
  const ahead = overview?.ahead ?? repo?.ahead ?? 0;
  const behind = overview?.behind ?? repo?.behind ?? 0;
  const localBranches = overview?.localBranches ?? [];
  const canPickBranch = localBranches.length > 0;

  let stagedCount = 0;
  let unstagedCount = 0;
  for (const file of changes) {
    if (file.staged) stagedCount += 1;
    if (file.unstaged) unstagedCount += 1;
  }

  const showCommitBox = scope === 'working' && changes.length > 0;
  const chipRadius = profile.chrome.control;
  const neutralFill = surfaceBackground(theme.colors.surfaceRaised);
  const fieldFont = resolveFontStyle(theme.fonts, theme.typeStyles.body.fontFamily, 'regular');

  const branchLabel = currentBranch
    ? currentBranch
    : detached && headShort
      ? t`Detached ${headShort}`
      : t`Branches`;

  const commitButtonLabel =
    busyAction === 'commit'
      ? commitPhase === 'generating'
        ? t`Generating…`
        : t`Committing…`
      : t`Commit`;

  const commitPushButtonLabel =
    busyAction === 'commit_push'
      ? commitPhase === 'generating'
        ? t`Generating…`
        : commitPhase === 'pushing'
          ? t`Pushing…`
          : t`Committing…`
      : t`Commit & Push`;

  const stageSummary =
    indexed && stagedCount > 0
      ? t`${plural(stagedCount, { one: '# staged', other: '# staged' })}`
      : t`Commit all changes`;

  return (
    <Animated.View
      testID="changes-git-actions"
      entering={fadeIn('short')}
      exiting={fadeOut('micro')}
      style={styles.root}>
      <View style={styles.toolbarRow}>
        {
          <PressableScale
            testID="changes-branch-picker-toggle"
            accessibilityRole="button"
            accessibilityLabel={t`Switch branch: ${branchLabel}`}
            accessibilityState={{ expanded: branchPickerOpen, disabled: busy || !canPickBranch }}
            disabled={busy || !canPickBranch}
            onPress={toggleBranchPicker}
            style={[
              styles.chip,
              styles.branchChip,
              { borderRadius: chipRadius, backgroundColor: neutralFill },
            ]}>
            {busyAction === 'checkout' ? (
              <ActivityIndicator size="small" color={theme.colors.primary} />
            ) : (
              <BranchIcon size={13} color={theme.colors.textMuted} />
            )}
            <Text
              variant="caption"
              weight="semibold"
              color={theme.colors.text}
              numberOfLines={1}
              ellipsizeMode="middle"
              style={[styles.branchText, { fontFamily: mono }]}>
              {branchLabel}
            </Text>
            {branchPickerOpen ? (
              <DisclosureUpIcon size={13} color={theme.colors.textMuted} />
            ) : (
              <DisclosureDownIcon size={13} color={theme.colors.textMuted} />
            )}
          </PressableScale>
        }

        <IconAction
          testID="changes-sync-pull"
          label={behind > 0 ? t`Pull ↓${behind}` : t`Pull`}
          busy={busyAction === 'pull'}
          disabled={busy}
          fill={neutralFill}
          radius={chipRadius}
          onPress={() => handleSync('pull')}>
          <MoveDownIcon size={19} color={theme.colors.text} />
        </IconAction>
        <IconAction
          testID="changes-sync-push"
          label={ahead > 0 ? t`Push ↑${ahead}` : t`Push`}
          busy={busyAction === 'push'}
          disabled={busy}
          fill={neutralFill}
          radius={chipRadius}
          onPress={() => handleSync('push')}>
          <MoveUpIcon size={19} color={theme.colors.text} />
        </IconAction>
        <IconAction
          testID="changes-commit-button"
          label={commitButtonLabel}
          busy={busyAction === 'commit'}
          disabled={busy || !showCommitBox}
          fill={neutralFill}
          radius={chipRadius}
          onPress={() => handleCommit(false)}>
          <DoneIcon size={19} color={theme.colors.text} />
        </IconAction>
        <IconAction
          testID="changes-commit-push-button"
          label={commitPushButtonLabel}
          busy={busyAction === 'commit_push'}
          disabled={busy || !showCommitBox}
          fill={neutralFill}
          radius={chipRadius}
          onPress={() => handleCommit(true)}>
          <View style={styles.combinedIcon}>
            <DoneIcon size={14} color={theme.colors.primary} />
            <MoveUpIcon size={14} color={theme.colors.primary} />
          </View>
        </IconAction>
      </View>

      {/* Expandable local branch picker */}
      {branchPickerOpen && canPickBranch ? (
        <Animated.View
          testID="changes-branch-picker-list"
          entering={fadeIn('short')}
          exiting={fadeOut('micro')}
          style={[
            styles.branchListBox,
            {
              borderRadius: chipRadius,
              borderColor: theme.colors.border,
              backgroundColor: neutralFill,
            },
          ]}>
          <ScrollView nestedScrollEnabled style={styles.branchScroll}>
            {localBranches.map((branch) => {
              const selected = branch === currentBranch;
              return (
                <PressableScale
                  key={branch}
                  testID={`changes-branch-option-${branch}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected, disabled: busy || selected }}
                  accessibilityLabel={branch}
                  disabled={busy || selected}
                  onPress={() => handleCheckout(branch)}
                  style={styles.branchOption}>
                  <Text
                    variant="caption"
                    weight={selected ? 'semibold' : undefined}
                    color={selected ? theme.colors.primary : theme.colors.text}
                    numberOfLines={1}
                    ellipsizeMode="middle"
                    style={[styles.branchOptionText, { fontFamily: mono }]}>
                    {branch}
                  </Text>
                  {selected ? <DoneIcon size={14} color={theme.colors.primary} /> : null}
                </PressableScale>
              );
            })}
          </ScrollView>
        </Animated.View>
      ) : null}

      {/* Row 2: Compact commit bar when dirty working-tree changes exist */}
      {showCommitBox ? (
        <View style={[styles.commitBox, { borderTopColor: theme.colors.border }]}>
          <View style={styles.stageRow}>
            <Text
              variant="caption"
              color={theme.colors.textMuted}
              numberOfLines={1}
              style={styles.stageSummary}>
              {stageSummary}
            </Text>
            {!truncated ? (
              <View style={styles.stageActions}>
                {unstagedCount > 0 || !indexed ? (
                  <PressableScale
                    testID="changes-stage-all"
                    accessibilityRole="button"
                    accessibilityLabel={t`Stage all`}
                    accessibilityState={{ busy: busyAction === 'stage_all', disabled: busy }}
                    disabled={busy}
                    hitSlop={6}
                    onPress={handleStageAll}
                    style={styles.stageLink}>
                    {busyAction === 'stage_all' ? (
                      <ActivityIndicator size="small" color={theme.colors.primary} />
                    ) : (
                      <Text variant="caption" weight="semibold" color={theme.colors.primary}>
                        <Trans>Stage all</Trans>
                      </Text>
                    )}
                  </PressableScale>
                ) : null}
                {stagedCount > 0 ? (
                  <PressableScale
                    testID="changes-unstage-all"
                    accessibilityRole="button"
                    accessibilityLabel={t`Unstage all`}
                    accessibilityState={{ busy: busyAction === 'unstage_all', disabled: busy }}
                    disabled={busy}
                    hitSlop={6}
                    onPress={handleUnstageAll}
                    style={styles.stageLink}>
                    {busyAction === 'unstage_all' ? (
                      <ActivityIndicator size="small" color={theme.colors.primary} />
                    ) : (
                      <Text variant="caption" weight="semibold" color={theme.colors.textMuted}>
                        <Trans>Unstage all</Trans>
                      </Text>
                    )}
                  </PressableScale>
                ) : null}
                {discardAll ? (
                  <PressableScale
                    testID="changes-discard-all"
                    accessibilityRole="button"
                    accessibilityLabel={t`Discard all`}
                    disabled={busy}
                    onPress={() => setConfirmDiscardAll(true)}
                    style={styles.stageLink}>
                    {busyAction === 'discard_all' ? (
                      <ActivityIndicator size="small" color={theme.colors.danger} />
                    ) : (
                      <Text variant="caption" color={theme.colors.danger}>
                        <Trans>Discard all</Trans>
                      </Text>
                    )}
                  </PressableScale>
                ) : null}
              </View>
            ) : null}
          </View>

          <View style={[styles.inputRow, { borderBottomColor: theme.colors.border }]}>
            <TextField
              testID="changes-commit-input"
              accessibilityLabel={t`Commit message`}
              value={commitMessage}
              onChangeText={setCommitMessage}
              placeholder={t`Message (optional · AI)`}
              placeholderTextColor={theme.colors.textSubtle}
              editable={!busy}
              returnKeyType="done"
              style={[styles.input, fieldFont, { color: theme.colors.text }]}
            />
            {commitMessage.length > 0 && !busy ? (
              <PressableScale
                testID="changes-commit-input-clear"
                accessibilityRole="button"
                accessibilityLabel={t`Clear commit message`}
                hitSlop={8}
                onPress={() => setCommitMessage('')}
                style={styles.clearButton}>
                <CloseIcon size={14} color={theme.colors.textMuted} />
              </PressableScale>
            ) : null}
          </View>
        </View>
      ) : null}

      {confirmDiscardAll ? (
        <Dialog
          visible
          tone="danger"
          title={t`Discard all changes?`}
          message={t`Discard staged and unstaged changes and delete untracked files. This cannot be undone.`}
          onClose={() => setConfirmDiscardAll(false)}
          actionLayout="row"
          actions={[
            { id: 'cancel', label: t`Cancel`, onPress: () => setConfirmDiscardAll(false) },
            {
              id: 'discard',
              label: t`Discard all`,
              tone: 'destructive',
              onPress: () => {
                setConfirmDiscardAll(false);
                if (discardAll) runAction('discard_all', discardAll);
              },
            },
          ]}
        />
      ) : null}
      {/* Inline error notice */}
      {actionError ? (
        <Animated.View
          testID="changes-git-actions-error"
          entering={fadeIn('short')}
          exiting={fadeOut('micro')}
          style={styles.errorRow}>
          <Text
            variant="caption"
            color={theme.colors.danger}
            accessibilityLiveRegion="polite"
            style={styles.errorText}>
            {actionError}
          </Text>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={t`Dismiss error`}
            hitSlop={8}
            onPress={clearError}>
            <CloseIcon size={14} color={theme.colors.textMuted} />
          </PressableScale>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
});

const IconAction = memo(function IconAction({
  testID,
  label,
  busy,
  disabled,
  fill,
  radius,
  onPress,
  children,
}: {
  testID: string;
  label: string;
  busy: boolean;
  disabled: boolean;
  fill: string;
  radius: number;
  onPress: () => void;
  children: ReactNode;
}) {
  const theme = useThemeTokens();
  const { showToast } = useToast();
  return (
    <PressableScale
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={() => showToast({ message: label })}
      style={[
        styles.iconButton,
        {
          borderRadius: radius,
          backgroundColor: fill,
          opacity: disabled && !busy ? 0.55 : 1,
        },
      ]}>
      {busy ? <ActivityIndicator size="small" color={theme.colors.primary} /> : children}
    </PressableScale>
  );
});

const styles = StyleSheet.create({
  root: { gap: SHEET_LADDER.gap },
  toolbarRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  chip: {
    minHeight: 30,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderCurve: 'continuous',
  },
  branchChip: { flex: 1, minWidth: 0 },
  branchText: { flex: 1, minWidth: 0 },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  combinedIcon: { flexDirection: 'row', alignItems: 'center' },
  branchListBox: {
    borderWidth: StyleSheet.hairlineWidth,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  branchScroll: { maxHeight: 168 },
  branchOption: {
    minHeight: 36,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  branchOptionText: { flex: 1, minWidth: 0 },
  commitBox: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: SHEET_LADDER.gap,
    gap: SHEET_LADDER.gap,
  },
  stageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stageSummary: { flex: 1, minWidth: 0 },
  stageActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  stageLink: { minHeight: 24, justifyContent: 'center' },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 36,
    gap: 6,
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 6,
    fontSize: 14,
  },
  clearButton: { padding: 4 },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  errorText: { flex: 1, minWidth: 0 },
});
