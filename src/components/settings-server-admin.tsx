import { Trans, useLingui } from '@lingui/react/macro';
import { Dialog, Spinner, Text, useThemeTokens, useToast } from '@osuki-dev/ui';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { PressableScale } from '@/components/pressable-scale';
import { LADDER, SettingsSection, SettingsToggleRow } from '@/components/settings-chrome';
import { SettingsSegmented } from '@/components/settings-segmented';
import { useStableHandler } from '@/hooks/use-render-refs';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import { CopyIcon, DownloadIcon, RefreshIcon, WarningIcon } from '@/icons';
import { recoverWith, settleAfter } from '@/lib/compiler-safe-control-flow';
import { isDemoRecord } from '@/lib/demo-gateway';
import { feedback } from '@/lib/feedback';
import { hasFleetPeers } from '@/lib/fleet-peers';
import { configuredGatewayServerId, effectiveGatewayBaseUrl } from '@/lib/gateway-client';
import type { GatewayRecord } from '@/lib/gateway-storage';
import {
  adminEndpointFromRecord,
  getCachedGatewayInspection,
  hasRemoteGatewayUpdate,
  INITIAL_REMOTE_LIFECYCLE,
  inspectRemoteGateway,
  normalizeAdminError,
  pollGatewayReconnect,
  preflightBusyConflict,
  reduceRemoteGatewayLifecycle,
  REMOTE_GATEWAY_MANUAL_UPGRADE_CMD,
  triggerRemoteGatewayRestart,
  triggerRemoteGatewayUpdate,
  updateRemoteFleetSettings,
  type RemoteAdminAction,
  type RemoteGatewayAdminEndpoint,
  type RemoteGatewayInspection,
  type RemoteUpdateChannel,
} from '@/lib/remote-gateway-admin';
import { useFleetPeers } from '@/stores/fleet-peers';
import { useServerCapabilities } from '@/stores/server-capabilities';
import { useServerReachability } from '@/stores/server-reachability';

/**
 * Remote Gateway administration for one paired computer:
 * version inspection, self-update / restart (gated on `remote_gateway_update_v1`),
 * busy workload confirmation via `Dialog`, post-restart reconnection polling,
 * and `fleet`-gated delegation toggle when `FleetPeersSection` is absent.
 *
 * Never exposes a remote Stop action.
 */
export function SettingsServerAdmin({ server }: { server: GatewayRecord }) {
  const tunnelBaseUrl =
    server.sshTunnel && configuredGatewayServerId() === server.serverId
      ? effectiveGatewayBaseUrl(server)
      : null;
  const endpoint = useMemo(
    () => (isDemoRecord(server) ? null : adminEndpointFromRecord(server, tunnelBaseUrl)),
    [server, tunnelBaseUrl]
  );
  if (!endpoint) return null;
  return <SettingsServerAdminBody server={server} endpoint={endpoint} />;
}

function SettingsServerAdminBody({
  server,
  endpoint,
}: {
  server: GatewayRecord;
  endpoint: RemoteGatewayAdminEndpoint;
}) {
  const { t } = useLingui();
  const profile = useAppearanceProfile();
  const theme = useThemeTokens();
  const surfaceBackground = useSurfaceBackground();
  const { showToast } = useToast();

  const storedCapabilities = useServerCapabilities((state) => state.byServer[server.serverId]);

  const [inspection, setInspection] = useState<RemoteGatewayInspection | null>(() =>
    getCachedGatewayInspection(server.serverId)
  );
  const [inspecting, setInspecting] = useState<boolean>(
    () => getCachedGatewayInspection(server.serverId) === null
  );
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [channel, setChannel] = useState<RemoteUpdateChannel>(() =>
    getCachedGatewayInspection(server.serverId)?.update?.channel === 'preview'
      ? 'preview'
      : 'stable'
  );
  const [togglingDelegations, setTogglingDelegations] = useState(false);
  const [lifecycle, dispatch] = useReducer(reduceRemoteGatewayLifecycle, INITIAL_REMOTE_LIFECYCLE);

  const mountedRef = useRef(true);
  const inspectAbortRef = useRef<AbortController | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inspectAbortRef.current?.abort();
      pollAbortRef.current?.abort();
    };
  }, []);

  const syncInspectionToStores = useStableHandler((next: RemoteGatewayInspection) => {
    if (next.meta.capabilities.length > 0) {
      void useServerCapabilities.getState().record(server.serverId, next.meta.capabilities);
    }
    if (next.acceptDelegations !== null) {
      const existingPeers = useFleetPeers.getState().byServer[server.serverId];
      if (existingPeers && existingPeers.acceptDelegations !== next.acceptDelegations) {
        useFleetPeers.getState().setPeers(server.serverId, {
          ...existingPeers,
          acceptDelegations: next.acceptDelegations,
        });
      }
    }
  });

  const runInspect = useCallback(
    async (options?: { channel?: RemoteUpdateChannel; force?: boolean }) => {
      inspectAbortRef.current?.abort();
      const controller = new AbortController();
      inspectAbortRef.current = controller;

      setInspecting(true);
      setInspectError(null);

      await settleAfter(
        () =>
          recoverWith(
            async () => {
              const result = await inspectRemoteGateway(endpoint, {
                channel: options?.channel,
                force: options?.force,
                signal: controller.signal,
              });
              if (!mountedRef.current || controller.signal.aborted) return;
              setInspection(result);
              if (result.update?.channel === 'preview' || result.update?.channel === 'stable') {
                setChannel(result.update.channel);
              }
              syncInspectionToStores(result);
            },
            (error) => {
              if (!mountedRef.current || controller.signal.aborted) return;
              setInspectError(normalizeAdminError(error).message);
            }
          ),
        () => {
          if (mountedRef.current && inspectAbortRef.current === controller) {
            setInspecting(false);
          }
        }
      );
    },
    [endpoint, syncInspectionToStores]
  );

  useEffect(() => {
    void runInspect({ force: false });
  }, [runInspect]);

  const awaitReconnect = useStableHandler(
    async (
      action: RemoteAdminAction,
      previousGeneration: string | null,
      previousVersion: string | null,
      targetVersion: string | null
    ) => {
      pollAbortRef.current?.abort();
      const controller = new AbortController();
      pollAbortRef.current = controller;

      dispatch({
        type: 'accepted',
        action,
        previousGeneration,
        previousVersion,
        targetVersion,
      });

      const poll = await pollGatewayReconnect(endpoint, {
        action,
        previousGeneration,
        previousVersion,
        signal: controller.signal,
        onProgress: (progress) => {
          if (!mountedRef.current || controller.signal.aborted) return;
          dispatch({
            type: 'poll_progress',
            sawOffline: progress.sawOffline,
            attempts: progress.attempts,
          });
        },
      });

      if (!mountedRef.current || controller.signal.aborted) return;

      if (!poll.ok) {
        const message =
          poll.reason === 'timeout'
            ? t`Gateway did not come back online in time. Check the computer and retry.`
            : poll.message;
        dispatch({ type: 'failed', action, reason: message });
        showToast({
          variant: 'danger',
          title: action === 'update' ? t`Gateway update failed` : t`Gateway restart failed`,
          message,
        });
        return;
      }

      dispatch({
        type: 'reconnected',
        action,
        meta: poll.meta,
        versionChanged: poll.versionChanged,
      });
      await feedback('success');
      const versionLabel = poll.meta.version
        ? t`${server.label} is back online on v${poll.meta.version}.`
        : t`${server.label} is back online.`;
      showToast({
        variant: 'info',
        title: action === 'update' ? t`Gateway updated` : t`Gateway restarted`,
        message: versionLabel,
      });
      void useServerReachability.getState().refresh(server, { force: true });
      await runInspect({ channel, force: true });
      if (mountedRef.current) {
        dispatch({ type: 'reset' });
      }
    }
  );

  const executeAction = useStableHandler(
    async (
      action: RemoteAdminAction,
      confirmBusy: boolean,
      targetChannel?: RemoteUpdateChannel
    ) => {
      const capabilities = inspection?.meta.capabilities ?? storedCapabilities;
      const previousGeneration = inspection?.meta.generation ?? null;
      const previousVersion =
        inspection?.update?.currentVersion ?? inspection?.meta.version ?? null;

      if (!confirmBusy) {
        const busy = preflightBusyConflict(inspection?.update, inspection?.meta);
        if (busy) {
          dispatch({
            type: 'request_busy_confirm',
            action,
            ...(targetChannel ? { channel: targetChannel } : {}),
            conflict: busy,
          });
          return;
        }
      }

      dispatch({ type: 'submit', action });

      await recoverWith(
        async () => {
          const result =
            action === 'update'
              ? await triggerRemoteGatewayUpdate(endpoint, {
                  capabilities,
                  channel: targetChannel ?? channel,
                  confirmBusy,
                })
              : await triggerRemoteGatewayRestart(endpoint, {
                  capabilities,
                  confirmBusy,
                });

          if (!mountedRef.current) return;

          if (result.kind === 'busy') {
            dispatch({
              type: 'request_busy_confirm',
              action,
              ...(targetChannel ? { channel: targetChannel } : {}),
              conflict: result.conflict,
            });
            return;
          }

          if (result.kind === 'up_to_date') {
            dispatch({ type: 'up_to_date' });
            showToast({
              variant: 'info',
              title: t`Gateway is up to date`,
              message: result.currentVersion
                ? t`${server.label} is already on v${result.currentVersion}.`
                : t`${server.label} is already on the latest version.`,
            });
            await runInspect({ channel: targetChannel ?? channel, force: true });
            return;
          }

          if (result.kind === 'blocked') {
            dispatch({ type: 'failed', action, reason: result.reason });
            showToast({
              variant: 'danger',
              title: action === 'update' ? t`Cannot update Gateway` : t`Cannot restart Gateway`,
              message: result.reason,
            });
            return;
          }

          showToast({
            variant: 'info',
            title: action === 'update' ? t`Updating Gateway…` : t`Restarting Gateway…`,
            message: result.targetVersion
              ? t`Updating ${server.label} to v${result.targetVersion}.`
              : t`Waiting for ${server.label} to reconnect.`,
          });
          await awaitReconnect(action, previousGeneration, previousVersion, result.targetVersion);
        },
        (error) => {
          if (!mountedRef.current) return;
          const normalized = normalizeAdminError(error);
          dispatch({ type: 'failed', action, reason: normalized.message });
          showToast({
            variant: 'danger',
            title: action === 'update' ? t`Gateway update failed` : t`Gateway restart failed`,
            message: normalized.message,
          });
        }
      );
    }
  );

  const handleChannelChange = useStableHandler((next: string) => {
    if (lifecycle.kind === 'submitting' || lifecycle.kind === 'reconnecting') return;
    const chosen: RemoteUpdateChannel = next === 'preview' ? 'preview' : 'stable';
    setChannel(chosen);
    void runInspect({ channel: chosen, force: true });
  });

  const handleToggleDelegations = useStableHandler((accept: boolean) => {
    if (!inspection || togglingDelegations) return;
    const previous = inspection.acceptDelegations;
    setTogglingDelegations(true);
    setInspection((current) => (current ? { ...current, acceptDelegations: accept } : current));

    void settleAfter(
      () =>
        recoverWith(
          async () => {
            const saved = await updateRemoteFleetSettings(endpoint, accept);
            if (!mountedRef.current) return;
            setInspection((current) =>
              current ? { ...current, acceptDelegations: saved, fleetSettingsError: null } : current
            );
            const existingPeers = useFleetPeers.getState().byServer[server.serverId];
            if (existingPeers) {
              useFleetPeers.getState().setPeers(server.serverId, {
                ...existingPeers,
                acceptDelegations: saved,
              });
            }
          },
          (error) => {
            if (!mountedRef.current) return;
            setInspection((current) =>
              current ? { ...current, acceptDelegations: previous } : current
            );
            showToast({
              variant: 'danger',
              title: t`Could not update delegation setting`,
              message: normalizeAdminError(error).message,
            });
          }
        ),
      () => {
        if (mountedRef.current) setTogglingDelegations(false);
      }
    );
  });

  const effectiveCapabilities = inspection?.meta.capabilities ?? storedCapabilities;
  const knownUnsupportedFromStore =
    !inspection &&
    storedCapabilities !== undefined &&
    storedCapabilities.length > 0 &&
    !hasRemoteGatewayUpdate(storedCapabilities);
  const supportsRemoteUpdate = inspection
    ? inspection.supportsRemoteUpdate
    : !knownUnsupportedFromStore && hasRemoteGatewayUpdate(storedCapabilities);
  const upgradeRequired = inspection ? inspection.upgradeRequired : knownUnsupportedFromStore;
  const actionInFlight = lifecycle.kind === 'submitting' || lifecycle.kind === 'reconnecting';

  // `FleetPeersSection` already renders the delegation switch whenever
  // `fleet_peers` is advertised. Show it here when `GET /api/fleet/settings`
  // is supported without `fleet_peers` so the switch is never duplicated.
  const showDelegationsToggle =
    inspection !== null &&
    inspection.fleetSettingsSupported &&
    inspection.acceptDelegations !== null &&
    !hasFleetPeers(effectiveCapabilities);

  const updateStatus = inspection?.update ?? null;
  const displayedVersion = updateStatus?.currentVersion ?? inspection?.meta.version ?? null;
  const activeTasks = updateStatus?.activeTasks ?? inspection?.meta.activeTasks ?? 0;
  const activePtySessions =
    updateStatus?.activePtySessions ?? inspection?.meta.activePtySessions ?? 0;

  function statusSummary(): string {
    if (lifecycle.kind === 'reconnecting') {
      if (lifecycle.action === 'update') {
        return lifecycle.sawOffline
          ? t`Updating Gateway… Waiting for it to come back online.`
          : t`Starting Gateway update…`;
      }
      return lifecycle.sawOffline
        ? t`Restarting Gateway… Waiting for it to come back online.`
        : t`Starting Gateway restart…`;
    }
    if (lifecycle.kind === 'submitting') {
      return lifecycle.action === 'update' ? t`Starting update…` : t`Starting restart…`;
    }
    if (!updateStatus) {
      return displayedVersion ? t`Gateway v${displayedVersion}` : t`Gateway status`;
    }
    if (updateStatus.checkError) {
      return t`v${updateStatus.currentVersion} · Update check failed`;
    }
    if (updateStatus.updateAvailable) {
      return updateStatus.latestVersion
        ? t`v${updateStatus.currentVersion} → v${updateStatus.latestVersion} available`
        : t`v${updateStatus.currentVersion} · Update available`;
    }
    return t`v${updateStatus.currentVersion} · Up to date`;
  }

  function busyDialogMessage(action: RemoteAdminAction, tasks: number, terminals: number): string {
    if (action === 'update') {
      return t`This Gateway has ${tasks} active task(s) and ${terminals} open terminal session(s). Updating now will interrupt active work while it restarts.`;
    }
    return t`This Gateway has ${tasks} active task(s) and ${terminals} open terminal session(s). Restarting now will interrupt active work.`;
  }

  return (
    <View testID={`server-admin-${server.serverId}`}>
      <SettingsSection title={t`Gateway`}>
        {!inspection && inspecting ? (
          <View style={styles.block} testID="server-admin-loading">
            <View style={styles.inlineRow}>
              <Spinner size="sm" color={theme.colors.textMuted} />
              <Text variant="caption" color={theme.colors.textMuted}>
                <Trans>Checking Gateway status…</Trans>
              </Text>
            </View>
          </View>
        ) : !inspection && inspectError ? (
          <View style={styles.block} testID="server-admin-error">
            <View style={styles.inlineRow}>
              <WarningIcon size={15} color={theme.colors.warning} />
              <Text variant="caption" color={theme.colors.warning} style={styles.flexOne}>
                {inspectError}
              </Text>
            </View>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t`Retry checking ${server.label}`}
              onPress={() => void runInspect({ force: true })}
              style={[
                styles.button,
                {
                  borderRadius: profile.chrome.control,
                  backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                },
              ]}>
              <RefreshIcon size={15} color={theme.colors.text} />
              <Text variant="caption" color={theme.colors.text}>
                <Trans>Retry</Trans>
              </Text>
            </PressableScale>
          </View>
        ) : upgradeRequired || !supportsRemoteUpdate ? (
          <View style={styles.block} testID="server-admin-upgrade-required">
            {displayedVersion ? (
              <Text variant="bodySmall" weight="semibold">
                {t`Gateway v${displayedVersion}`}
              </Text>
            ) : null}
            <Text variant="caption" color={theme.colors.textMuted}>
              <Trans>
                Upgrade Gateway on this computer to enable remote updates and restarts from the App.
              </Trans>
            </Text>
            <View
              style={[
                styles.commandPanel,
                {
                  borderRadius: profile.chrome.control,
                  backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                },
              ]}>
              <Text selectable variant="caption" style={styles.flexOne}>
                {REMOTE_GATEWAY_MANUAL_UPGRADE_CMD}
              </Text>
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={t`Copy upgrade command`}
                onPress={() => {
                  void Clipboard.setStringAsync(REMOTE_GATEWAY_MANUAL_UPGRADE_CMD).then(() =>
                    showToast({
                      variant: 'info',
                      title: t`Copied`,
                      message: REMOTE_GATEWAY_MANUAL_UPGRADE_CMD,
                    })
                  );
                }}
                style={styles.iconAction}>
                <CopyIcon size={16} color={theme.colors.textMuted} />
              </PressableScale>
            </View>
          </View>
        ) : (
          <View style={styles.block} testID="server-admin-controls">
            <View style={styles.headerRow}>
              <View style={styles.flexOne}>
                <Text variant="bodySmall" weight="semibold">
                  <Trans>Version & updates</Trans>
                </Text>
                <View style={styles.inlineRow}>
                  {actionInFlight ? <Spinner size="sm" color={theme.colors.primary} /> : null}
                  <Text
                    variant="caption"
                    color={
                      updateStatus?.updateAvailable
                        ? theme.colors.primary
                        : updateStatus?.checkError
                          ? theme.colors.warning
                          : theme.colors.textMuted
                    }
                    style={styles.flexOne}>
                    {statusSummary()}
                  </Text>
                </View>
              </View>
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={t`Check for Gateway updates`}
                accessibilityState={{ disabled: inspecting || actionInFlight, busy: inspecting }}
                disabled={inspecting || actionInFlight}
                onPress={() => void runInspect({ channel, force: true })}
                style={[
                  styles.iconAction,
                  {
                    borderRadius: profile.chrome.control,
                    backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                  },
                  (inspecting || actionInFlight) && styles.dimmed,
                ]}>
                {inspecting ? (
                  <Spinner size="sm" color={theme.colors.textMuted} />
                ) : (
                  <RefreshIcon size={16} color={theme.colors.textMuted} />
                )}
              </PressableScale>
            </View>

            {updateStatus?.checkError ? (
              <Text variant="caption" color={theme.colors.warning}>
                {updateStatus.checkError}
              </Text>
            ) : null}

            {updateStatus?.blockerReason ? (
              <Text variant="caption" color={theme.colors.textMuted}>
                {updateStatus.blockerReason}
              </Text>
            ) : null}

            {lifecycle.kind === 'failed' ? (
              <Text variant="caption" color={theme.colors.danger}>
                {lifecycle.reason}
              </Text>
            ) : null}

            {activeTasks > 0 || activePtySessions > 0 ? (
              <Text variant="caption" color={theme.colors.warning}>
                {t`Active work: ${activeTasks} task(s) · ${activePtySessions} terminal session(s)`}
              </Text>
            ) : null}

            <View style={styles.channelRow}>
              <Text variant="caption" color={theme.colors.textMuted}>
                <Trans>Release channel</Trans>
              </Text>
              <SettingsSegmented
                testID={`server-admin-channel-${server.serverId}`}
                options={[
                  { label: t`Stable`, value: 'stable' },
                  { label: t`Preview`, value: 'preview' },
                ]}
                value={channel}
                onChange={handleChannelChange}
              />
            </View>

            <View style={styles.buttonRow}>
              {updateStatus?.updateAvailable ||
              (lifecycle.kind === 'reconnecting' && lifecycle.action === 'update') ||
              (lifecycle.kind === 'submitting' && lifecycle.action === 'update') ? (
                <PressableScale
                  accessibilityRole="button"
                  testID={`server-admin-update-${server.serverId}`}
                  accessibilityLabel={t`Update Gateway on ${server.label}`}
                  accessibilityState={{
                    disabled: actionInFlight || inspecting || !updateStatus?.canSelfUpdate,
                    busy:
                      actionInFlight &&
                      (lifecycle.kind === 'submitting' || lifecycle.kind === 'reconnecting') &&
                      lifecycle.action === 'update',
                  }}
                  disabled={actionInFlight || inspecting || !updateStatus?.canSelfUpdate}
                  feedback="selection"
                  onPress={() => void executeAction('update', false, channel)}
                  style={[
                    styles.button,
                    styles.flexButton,
                    {
                      borderRadius: profile.chrome.control,
                      backgroundColor: surfaceBackground(theme.colors.primary),
                    },
                    (actionInFlight || inspecting || !updateStatus?.canSelfUpdate) && styles.dimmed,
                  ]}>
                  <DownloadIcon size={15} color={theme.colors.onPrimary} />
                  <Text variant="caption" weight="semibold" color={theme.colors.onPrimary}>
                    {(lifecycle.kind === 'submitting' || lifecycle.kind === 'reconnecting') &&
                    lifecycle.action === 'update' ? (
                      <Trans>Updating…</Trans>
                    ) : (
                      <Trans>Update Gateway</Trans>
                    )}
                  </Text>
                </PressableScale>
              ) : null}

              <PressableScale
                accessibilityRole="button"
                testID={`server-admin-restart-${server.serverId}`}
                accessibilityLabel={t`Restart Gateway on ${server.label}`}
                accessibilityState={{
                  disabled: actionInFlight || inspecting || !updateStatus?.canRestart,
                  busy:
                    actionInFlight &&
                    (lifecycle.kind === 'submitting' || lifecycle.kind === 'reconnecting') &&
                    lifecycle.action === 'restart',
                }}
                disabled={actionInFlight || inspecting || !updateStatus?.canRestart}
                feedback="selection"
                onPress={() => void executeAction('restart', false)}
                style={[
                  styles.button,
                  styles.flexButton,
                  {
                    borderRadius: profile.chrome.control,
                    backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
                  },
                  (actionInFlight || inspecting || !updateStatus?.canRestart) && styles.dimmed,
                ]}>
                <RefreshIcon size={15} color={theme.colors.text} />
                <Text variant="caption" color={theme.colors.text}>
                  {(lifecycle.kind === 'submitting' || lifecycle.kind === 'reconnecting') &&
                  lifecycle.action === 'restart' ? (
                    <Trans>Restarting…</Trans>
                  ) : (
                    <Trans>Restart Gateway</Trans>
                  )}
                </Text>
              </PressableScale>
            </View>
          </View>
        )}

        {showDelegationsToggle ? (
          <SettingsToggleRow
            label={t`Accept work from other computers`}
            detail={t`Allow other computers to delegate tasks to this Gateway.`}
            value={inspection.acceptDelegations ?? false}
            disabled={togglingDelegations || actionInFlight}
            onValueChange={handleToggleDelegations}
          />
        ) : null}
      </SettingsSection>

      {lifecycle.kind === 'confirming_busy' ? (
        <Dialog
          visible
          onClose={() => dispatch({ type: 'dismiss_busy_confirm' })}
          tone="warning"
          title={
            lifecycle.action === 'update'
              ? t`Update Gateway while busy?`
              : t`Restart Gateway while busy?`
          }
          message={busyDialogMessage(
            lifecycle.action,
            lifecycle.conflict.activeTasks,
            lifecycle.conflict.activePtySessions
          )}
          actionLayout="row"
          actions={[
            {
              id: 'cancel',
              label: t`Cancel`,
              onPress: () => dispatch({ type: 'dismiss_busy_confirm' }),
            },
            {
              id: 'confirm',
              label: lifecycle.action === 'update' ? t`Update anyway` : t`Restart anyway`,
              tone: 'destructive',
              onPress: () => {
                const chosenChannel =
                  lifecycle.channel === 'preview'
                    ? 'preview'
                    : lifecycle.channel === 'stable'
                      ? 'stable'
                      : channel;
                void executeAction(lifecycle.action, true, chosenChannel);
              },
            },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    padding: LADDER.gutter,
    gap: LADDER.snug,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: LADDER.gap,
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: LADDER.gap,
  },
  channelRow: {
    gap: LADDER.tight,
  },
  commandPanel: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingStart: LADDER.snug,
    paddingVertical: LADDER.gap,
    gap: LADDER.gap,
  },
  iconAction: {
    minWidth: 40,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderCurve: 'continuous',
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: LADDER.gap,
  },
  button: {
    minHeight: 44,
    paddingHorizontal: LADDER.snug,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: LADDER.gap,
  },
  flexButton: {
    flex: 1,
    minWidth: 132,
  },
  flexOne: {
    flex: 1,
    minWidth: 0,
  },
  dimmed: {
    opacity: 0.55,
  },
});
