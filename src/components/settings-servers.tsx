import { SettingsHomeSummary } from '@/components/settings-home-summary';
import { useAppearanceProfile } from '@/components/appearance-profile-provider';
import { Input, Spinner, useThemeTokens, useToast, Text } from '@osuki-dev/ui';
import { PressableScale } from '@/components/pressable-scale';
import { useSurfaceBackground } from '@/hooks/use-surface-background';
import { Trans, useLingui } from '@lingui/react/macro';
import { useLingui as useLinguiRuntime } from '@lingui/react';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import {
  AgentIcon,
  DisclosureDownIcon,
  NextIcon,
  CopyIcon,
  ComputerIcon,
  EditIcon,
  PairScanIcon,
  TerminalIcon,
  DeleteIcon,
} from '@/icons';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { PairAgainNotice } from '@/components/pair-again-notice';
import {
  LADDER,
  SettingsBlock,
  SettingsCard,
  SettingsNavRow,
  SettingsSeparator,
  SectionLabel,
} from '@/components/settings-chrome';
import { FleetPeersSection } from '@/components/settings-fleet-peers';
import { SettingsServerAdmin } from '@/components/settings-server-admin';
import { ServerCapabilities } from '@/components/settings-server-capabilities';
import { SettingsSegmented } from '@/components/settings-segmented';
import { GatewayTunnelBadge } from '@/components/gateway-tunnel-badge';
import { StatusDot } from '@/components/status-dot';
import { reconcileFleet } from '@/hooks/use-fleet-link';
import { useGatewayRecord } from '@/hooks/use-gateway-record';
import { useMonoFontFamily } from '@/hooks/use-user-fonts';
import { GatewayStorageError } from '@/components/gateway-storage-error';
import { connectionStatusDescription, connectionStatusLabel } from '@/i18n/labels';
import { DEMO_SERVER_ID, isDemoRecord } from '@/lib/demo-gateway';
import { feedback } from '@/lib/feedback';
import {
  configuredGatewayServerId,
  effectiveGatewayBaseUrl,
  loadPairedDevices,
  revokePairedDevice,
  type PairedDevice,
} from '@/lib/gateway-client';
import type { GatewayRecord } from '@/lib/gateway-storage';
import {
  adminEndpointFromRecord,
  invalidateGatewayInspectionCache,
  patchRemoteGatewayLabel,
} from '@/lib/remote-gateway-admin';
import { fadeIn, fadeOut, listLayout, timing } from '@/lib/motion';
import { acceptsCancel, acceptsConfirm, unpairView } from '@/lib/unpair-action';
import { useRenderTally } from '@/lib/render-tally';
import { describeGatewayFailure } from '@/lib/network-error';
import { normalizeGatewayUrl } from '@/lib/pairing';
import {
  serversToProbe,
  statusNeedsPairing,
  type ConnectionStatus,
} from '@/lib/server-reachability';
import { useAppSettings, type ServerCardPanes } from '@/stores/app-settings';
import { useServerAgents } from '@/stores/server-agents';
import { retryHomeRefresh } from '@/lib/home-refresh-schedule';
import { useConnectionStatuses } from '@/hooks/use-home-reachability';
import { useServerLastViewed } from '@/stores/server-last-viewed';
import { useServerReachability } from '@/stores/server-reachability';
import type { ServerAgentsSnapshot } from '@/lib/server-agents';
import { settleAfter } from '@/lib/compiler-safe-control-flow';
import { useAgents } from '@/stores/agents';
import { useHomeAgentChoice } from '@/stores/home-agent-choice';
import { useServerCapabilities } from '@/stores/server-capabilities';
import { useTerminalAgentCatalog } from '@/hooks/use-terminal-agent-catalog';
import {
  gatewaySupportsTerminalAgents,
  homeAgentOptions,
  resolveHomeAgent,
} from '@/lib/home-agent-choice';

/** Server management is mounted only when its settings sheet opens. */
export function SettingsServers({ initialOpenId }: { initialOpenId?: string } = {}) {
  // `t` from the hook, not the global `t` from `@lingui/core/macro` -- see the
  // note at the top of the settings screen for why.
  const { t } = useLingui();
  useRenderTally('SettingsServers');
  const router = useRouter();

  const theme = useThemeTokens();
  const { showToast } = useToast();
  const { record, records, loading, hydrationError, retryHydration, removeRecord } =
    useGatewayRecord();
  // Every row's status, re-rendering this page only when one changes (a
  // probe landing or going stale), not on every probe write.
  const recordIds = useMemo(() => records.map((server) => server.serverId), [records]);
  const statuses = useConnectionStatuses(recordIds, record?.serverId);
  const refreshReachabilityMany = useServerReachability((state) => state.refreshMany);
  const serverCardPanes = useAppSettings((state) => state.serverCardPanes);
  const update = useAppSettings((state) => state.update);
  // Connection history remains useful when any paired computer is offline:
  // the last time `/servers/[serverId]` actually heard back from it, mirrored
  // to disk for the home screen's agent chips (`stores/server-agents.ts`).
  // "Unknown" and "never once answered" read as the same hollow dot on this
  // screen otherwise, and they are not the same fact -- a dead pairing from a
  // gateway that no longer exists deserves to look different from a real
  // machine that is simply asleep right now.
  const agentsByServer = useServerAgents((state) => state.byServer);
  const hydrateServerAgents = useServerAgents((state) => state.hydrate);
  useEffect(() => {
    void hydrateServerAgents();
  }, [hydrateServerAgents]);
  // One row is open at a time. Two open rows on a settings screen is a list of
  // panels rather than a list of servers, and only one of them can ever be the
  // one in use anyway.
  const [openId, setOpenId] = useState<string | null>(initialOpenId ?? null);
  // Opening a computer's settings is the reader asking about it: Home stops
  // waiting out its backoff and asks again.
  useEffect(() => {
    if (openId) retryHomeRefresh(openId);
  }, [openId]);

  // The same question the home screen asks, of the same computers it asks
  // (the configured one first, at most four): a list that says "Not
  // connected" beside a computer Home heard a minute ago is only a stale
  // answer, and this screen is where the reader looks for the real one.
  useFocusEffect(
    useCallback(() => {
      // Opening Settings › Computers is a reconciler trigger (spec §4.1),
      // run on the capabilities the reachability probe just refreshed.
      const eligible = records.filter(
        (server) => server.serverId !== DEMO_SERVER_ID && !server.sshTunnel
      );
      void refreshReachabilityMany(
        // The same computers Home asks, in Home's order; read once per focus,
        // so a last-viewed write does not run the probe and reconcile again.
        serversToProbe(eligible, useServerLastViewed.getState().byServer, record?.serverId)
      ).finally(() => {
        void reconcileFleet({ reason: 'settings' });
      });
    }, [record?.serverId, records, refreshReachabilityMany])
  );

  async function unpair(server: GatewayRecord) {
    try {
      await removeRecord(server.serverId);
      setOpenId(null);
      await feedback('success');
    } catch (error) {
      showToast({
        variant: 'danger',
        title: t`Could not unpair computer`,
        message: describeGatewayFailure(
          error,
          t`The computer was kept on this device. Make sure its Gateway is running, then try again.`
        ).message,
      });
    }
  }

  return (
    <SettingsCard flush reflow>
      {hydrationError ? (
        <GatewayStorageError busy={loading} onRetry={retryHydration} />
      ) : loading ? (
        <View style={styles.note}>
          <Text variant="caption" color={theme.colors.textMuted}>
            <Trans>Loading computers</Trans>
          </Text>
        </View>
      ) : records.length === 0 ? (
        <View style={styles.note}>
          <Text variant="bodySmall">
            <Trans>No computers paired yet</Trans>
          </Text>
          <Text variant="caption" color={theme.colors.textMuted}>
            <Trans>Pair one below.</Trans>
          </Text>
        </View>
      ) : (
        <View>
          {records.map((server, index) => {
            const current = server.serverId === record?.serverId;
            return (
              <Fragment key={server.serverId}>
                {/* On the rows' own layout transition, or it would stay where
                    it was while the row above it opened. */}
                {index > 0 ? (
                  <Animated.View layout={listLayout()}>
                    <SettingsSeparator />
                  </Animated.View>
                ) : null}
                <ServerRow
                  server={server}
                  current={current}
                  // Every computer from the same evidence Home uses: its own
                  // channels and the fresh probe this screen just asked for.
                  // One nobody asked recently is `unknown` -- "never asked" is
                  // not "offline" -- but one that answered is online.
                  reachability={statuses[server.serverId] ?? 'unknown'}
                  lastConnected={agentsByServer[server.serverId]}
                  open={openId === server.serverId}
                  onToggle={() =>
                    setOpenId((id) => (id === server.serverId ? null : server.serverId))
                  }
                  onUnpair={() => unpair(server)}
                />
              </Fragment>
            );
          })}
        </View>
      )}

      <View style={styles.managementGroup}>
        <SectionLabel title={t`Connections`} />
        {records.filter((entry) => !isDemoRecord(entry)).length > 1 ? (
          <SettingsHomeSummary records={records.filter((entry) => !isDemoRecord(entry))} />
        ) : null}
        <SettingsNavRow
          icon={PairScanIcon}
          label={t`Pair a computer`}
          trailing={NextIcon}
          testID="settings-pair-row"
          onPress={() => router.push('/explore')}
        />
        <SettingsNavRow
          icon={TerminalIcon}
          label={t`SSH hosts`}
          trailing={NextIcon}
          testID="settings-ssh-row"
          onPress={() => router.push('/ssh')}
        />
      </View>

      <SettingsBlock
        label={t`Panes on computer cards`}
        caption={
          <Text variant="caption" color={theme.colors.textSubtle}>
            {serverCardPanes === 'all'
              ? t`List every pane, agent or not.`
              : t`List only the panes running a recognised agent.`}
          </Text>
        }>
        <SettingsSegmented
          options={[
            { label: t`Agents`, value: 'agents' },
            { label: t`All panes`, value: 'all' },
          ]}
          value={serverCardPanes}
          onChange={(value) => void update({ serverCardPanes: value as ServerCardPanes })}
        />
      </SettingsBlock>
    </SettingsCard>
  );
}

/**
 * One paired machine, and the drawer of things that can be done to it.
 *
 * A component rather than an inline block, which is what makes opening one row
 * cost one row: `openId` lives on the list, but the only rows that re-render
 * when it moves are the one closing and the one opening.
 *
 * Two things animate, and both of them are the same state change seen twice.
 * The chevron turns over on the `short` token instead of jumping 180 degrees
 * between frames, and the drawer fades as it grows and fades as it goes -- it
 * used to appear and vanish outright, which is the one thing the app's motion
 * rules forbid outright ("every entrance has an exit").
 */
function ServerRow({
  server,
  current,
  reachability,
  lastConnected,
  open,
  onToggle,
  onUnpair,
}: {
  server: GatewayRecord;
  /** The server the app is attached to, which is the one with a device list. */
  current: boolean;
  reachability: ConnectionStatus;
  /**
   * The last successful response mirrored for this record. Only shown while
   * offline or unknown; live status already tells the reader it is reachable.
   */
  lastConnected: ServerAgentsSnapshot | undefined;
  open: boolean;
  onToggle: () => void;
  onUnpair: () => Promise<void>;
}) {
  const { t } = useLingui();
  const { _ } = useLinguiRuntime();
  const profile = useAppearanceProfile();
  const theme = useThemeTokens();
  const surfaceBackground = useSurfaceBackground();
  useRenderTally('SettingsServerRow');
  const { showToast } = useToast();

  /**
   * The rough bucket a record's last confirmed answer falls into.
   *
   * Deliberately as rough as `PairedDevices`' own `lastSeen` further down, and
   * for the same reason: nobody acts on the exact second, and a precise
   * timestamp invites reading it as one. A sibling function rather than a
   * shared one, because the two open on a different word -- "Last seen" is a
   * device asking the gateway about itself, "Last connected" is this app
   * asking about the gateway -- and forcing one template to serve both would
   * be fixing an accidental collision, not a real one.
   *
   * Nested inside the component on purpose, exactly like `lastSeen`: the
   * `useLingui` macro only rewrites a `t` template in the scope that declared
   * it, and a `t` arriving as a parameter is a different binding the macro
   * leaves untouched -- see `i18n/__tests__/macro-expansion.test.ts`.
   */
  function lastConnectedText(checkedAtMs: number, nowMs: number): string {
    const seconds = Math.max(0, Math.round((nowMs - checkedAtMs) / 1000));
    if (seconds < 60) return t`Last connected just now`;
    const minutes = Math.floor(seconds / 60);
    if (seconds < 3600) return t`Last connected ${minutes}m ago`;
    const hours = Math.floor(seconds / 3600);
    if (seconds < 86400) return t`Last connected ${hours}h ago`;
    const days = Math.floor(seconds / 86400);
    return t`Last connected ${days}d ago`;
  }

  const turn = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    turn.set(withTiming(open ? 1 : 0, timing('short')));
  }, [open, turn]);
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${turn.get() * 180}deg` }],
  }));

  // A refused pairing needs the reader to act, so it is not the same quiet
  // grey as "not asked".
  const statusColor =
    reachability === 'live'
      ? theme.colors.success
      : statusNeedsPairing(reachability)
        ? theme.colors.warning
        : theme.colors.textSubtle;
  // Read at render, like `PairedDevices`' own `nowMs` below: "last connected"
  // is relative to *now*, and a value captured once in state would go stale
  // the moment the row sat open for a minute.
  // oxlint-disable-next-line react/purity -- deliberate: see above.
  const nowMs = Date.now();

  return (
    <Animated.View layout={listLayout()} style={styles.row}>
      <PressableScale
        accessibilityRole="button"
        testID={`settings-server-row-${server.serverId}`}
        accessibilityLabel={t`Options for ${server.label}`}
        accessibilityState={{ expanded: open, selected: current }}
        onPress={onToggle}
        style={[styles.rowHeader, { paddingVertical: profile.settingsRowPaddingVertical }]}>
        <View
          style={[
            styles.computerGlyph,
            {
              borderRadius: profile.chrome.control,
              backgroundColor: surfaceBackground(
                current ? theme.colors.primarySubtle : theme.colors.surfaceRaised
              ),
            },
          ]}>
          <ComputerIcon size={20} color={current ? theme.colors.primary : theme.colors.textMuted} />
        </View>
        <View style={styles.rowCopy}>
          <View style={styles.nameLine}>
            <Text variant="bodySmall" weight="semibold" numberOfLines={1} style={styles.name}>
              {server.label}
            </Text>
            {current ? (
              <Text variant="caption" weight="semibold" color={theme.colors.primary}>
                <Trans>Selected</Trans>
              </Text>
            ) : null}
          </View>
          <View
            accessibilityLabel={_(connectionStatusDescription[reachability])}
            style={styles.statusLine}>
            <StatusDot
              color={statusColor}
              filled={reachability !== 'unknown' && reachability !== 'reconnecting'}
            />
            <Text variant="caption" color={statusColor}>
              {_(connectionStatusLabel[reachability])}
            </Text>
            {reachability === 'offline' || reachability === 'unknown' ? (
              <Text variant="caption" color={theme.colors.textSubtle} style={styles.historyText}>
                {lastConnected
                  ? lastConnectedText(lastConnected.checkedAtMs, nowMs)
                  : t`Never connected`}
              </Text>
            ) : null}
          </View>
          <GatewayTunnelBadge record={server} />
        </View>
        <Animated.View style={chevronStyle}>
          <DisclosureDownIcon size={18} color={theme.colors.textMuted} />
        </Animated.View>
      </PressableScale>
      <PairAgainNotice
        testID={`settings-server-pair-again-${server.serverId}`}
        status={reachability}
        server={server}
      />

      {open ? (
        <Animated.View
          entering={fadeIn('micro')}
          exiting={fadeOut('micro')}
          layout={listLayout()}
          style={styles.actions}>
          <View
            style={[
              styles.addressPanel,
              {
                borderRadius: profile.chrome.control,
                backgroundColor: surfaceBackground(theme.colors.surfaceRaised),
              },
            ]}>
            <View style={styles.flexOne}>
              <Text variant="caption" color={theme.colors.textMuted}>
                <Trans>Gateway URL</Trans>
              </Text>
              <Text selectable variant="caption">
                {server.url}
              </Text>
            </View>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t`Copy`}
              onPress={() => {
                void Clipboard.setStringAsync(server.url).then(() =>
                  showToast({ variant: 'info', title: t`Copied`, message: server.url })
                );
              }}
              style={styles.copyAction}>
              <CopyIcon size={18} color={theme.colors.textMuted} />
            </PressableScale>
          </View>
          <HomeAgentNavRow serverId={server.serverId} />
          <SettingsServerAdmin server={server} />
          <FleetPeersSection server={server} />
          {current ? (
            <>
              <PairedDevices server={server} />
              <ServerCapabilities serverId={server.serverId} />
            </>
          ) : null}
          <ServerRowEditor server={server} onUnpair={onUnpair} />
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

/**
 * Which agent Home's dock starts work with on this computer. The reader's
 * choice, or the first agent the computer says is ready.
 */
function HomeAgentNavRow({ serverId }: { serverId: string }) {
  const { t } = useLingui();
  const router = useRouter();
  const discovery = useAgents((state) => state.index.servers[serverId]);
  const supportsTerminalAgents = useServerCapabilities((state) =>
    gatewaySupportsTerminalAgents(state.byServer[serverId])
  );
  const terminal = useTerminalAgentCatalog(serverId, supportsTerminalAgents !== false);
  const chosenKey = useHomeAgentChoice((state) => state.byServer[serverId]);
  const agent = resolveHomeAgent(
    homeAgentOptions(discovery, terminal),
    chosenKey,
    terminal !== undefined,
    supportsTerminalAgents
  );
  return (
    <SettingsNavRow
      testID="settings-server-home-agent"
      icon={AgentIcon}
      label={t`Home agent`}
      detail={agent?.name}
      trailing={NextIcon}
      onPress={() => router.push({ pathname: '/home-agent', params: { serverId } })}
    />
  );
}

/**
 * Edit and unpair, the two things a paired record's own row offers below the
 * device list or the "use this server" pill.
 *
 * `editing` lives here rather than on `ServerRow`, which is what makes it
 * reset for free: this component exists only inside `{open ? ... : null}`, so
 * closing the row unmounts it, and opening it again mounts a fresh one with
 * `editing` back at `false` -- the same trick `UnpairAction`'s `armed` uses,
 * stated once instead of twice.
 */
function ServerRowEditor({
  server,
  onUnpair,
}: {
  server: GatewayRecord;
  onUnpair: () => Promise<void>;
}) {
  const { t } = useLingui();
  const profile = useAppearanceProfile();
  const theme = useThemeTokens();
  const surfaceBackground = useSurfaceBackground();
  const [editing, setEditing] = useState(false);

  if (editing) {
    return <ServerEditForm server={server} onDone={() => setEditing(false)} />;
  }

  return (
    <>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={t`Edit ${server.label}`}
        onPress={() => setEditing(true)}
        style={[
          styles.action,
          { borderRadius: profile.chrome.control },
          { backgroundColor: surfaceBackground(theme.colors.surfaceRaised) },
        ]}>
        <EditIcon size={15} color={theme.colors.text} />
        <Text variant="caption" color={theme.colors.text}>
          <Trans>Edit this computer</Trans>
        </Text>
      </PressableScale>
      <UnpairAction label={server.label} onUnpair={onUnpair} />
    </>
  );
}

/**
 * The name and address, editable in place.
 *
 * One field per fact the record actually has -- `label` and `url` -- rather
 * than splitting the address into host and port. The app already asks for a
 * gateway address exactly this way, as one field, on the pairing screen's own
 * manual-entry card (`app/explore.tsx`), and this reaches for the very same
 * `normalizeGatewayUrl` that validates it there. A second vocabulary for the
 * same fact would only be a second thing to keep in step with the first.
 *
 * Changing the address is safe -- see the note on `updateGateway` in
 * `gateway-storage.ts`. The pairing keys on `serverId` and the token the
 * gateway issued for it, not on where the app reaches it, so this writes the
 * two facts a record states about itself and nothing about what proves it is
 * the same server. That is worth saying on the form itself: an address field
 * on something already paired is exactly the place a reader stops to wonder
 * whether typing in it starts the pairing over.
 */
function syncRemoteGatewayLabelAfterEdit(
  server: GatewayRecord,
  activeServerId: string | undefined,
  trimmedLabel: string,
  normalizedUrl: string
): void {
  if (trimmedLabel !== server.label || normalizedUrl !== server.url) {
    invalidateGatewayInspectionCache(server.serverId);
  }
  // `editRecord` already pushes `PATCH /api/meta` for the currently active
  // server; push it directly for any other paired computer as well.
  if (trimmedLabel === server.label || isDemoRecord(server) || activeServerId === server.serverId) {
    return;
  }
  const updatedRecord: GatewayRecord = {
    ...server,
    label: trimmedLabel,
    url: normalizedUrl,
  };
  const tunnelBaseUrl =
    updatedRecord.sshTunnel && configuredGatewayServerId() === updatedRecord.serverId
      ? effectiveGatewayBaseUrl(updatedRecord)
      : null;
  const endpoint = adminEndpointFromRecord(updatedRecord, tunnelBaseUrl);
  if (!endpoint) return;
  void patchRemoteGatewayLabel(endpoint, trimmedLabel).catch(() => {
    // Local save already succeeded; an offline or older Gateway keeps
    // its old label until the next reachable rename.
  });
}

function ServerEditForm({ server, onDone }: { server: GatewayRecord; onDone: () => void }) {
  const { t } = useLingui();
  const profile = useAppearanceProfile();
  const theme = useThemeTokens();
  const surfaceBackground = useSurfaceBackground();
  const { showToast } = useToast();
  const { record: activeRecord, editRecord } = useGatewayRecord();
  /**
   * The address field is monospaced; the name field above it is not.
   *
   * Both are the app's `Input`, which already resolves the reader's interface
   * face out of the theme registry and hands it to the `TextInput` -- so the
   * name, which is prose the reader made up, needs nothing said about it here.
   * The address is the other kind of value: `http://100.x.x.x:23847` is read
   * back digit by digit against whatever the machine is actually showing, and
   * a proportional face is where a Tailscale address stops being checkable at
   * a glance. It is also the one field on this screen where a single wrong
   * character means the server is simply unreachable with no clue as to why.
   *
   * Only the family is overridden. `Input` composes `style` after its own
   * resolved text style, so the size, the colour and the compact metrics all
   * stay exactly as the rest of the form has them.
   */
  const monoFontFamily = useMonoFontFamily();
  // react-doctor-disable-next-line react-doctor/no-derived-useState -- intentional initial form state for server editing.
  const [label, setLabel] = useState(server.label);
  // react-doctor-disable-next-line react-doctor/no-derived-useState -- intentional initial form state for server editing.
  const [url, setUrl] = useState(server.url);
  const [labelError, setLabelError] = useState<string | undefined>(undefined);
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);

  async function save() {
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setLabelError(t`Enter a name.`);
      return;
    }
    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeGatewayUrl(url);
    } catch (error) {
      setUrlError(error instanceof Error ? error.message : t`Gateway URL is not valid.`);
      return;
    }
    if (!normalizedUrl) {
      setUrlError(t`Enter a gateway URL.`);
      return;
    }
    const activeServerId = activeRecord?.serverId;
    setLabelError(undefined);
    setUrlError(undefined);
    setSaving(true);
    try {
      await editRecord(server.serverId, { label: trimmedLabel, url: normalizedUrl });
      syncRemoteGatewayLabelAfterEdit(server, activeServerId, trimmedLabel, normalizedUrl);
      await feedback('success');
      onDone();
    } catch (error) {
      setSaving(false);
      showToast({
        variant: 'danger',
        title: t`Could not save changes`,
        message: describeGatewayFailure(
          error,
          t`Its details are stored securely on this device; try again.`
        ).message,
      });
    }
  }

  return (
    <View style={styles.editForm}>
      <Input
        label={t`Computer name`}
        value={label}
        onChangeText={(value) => {
          setLabel(value);
          if (labelError) setLabelError(undefined);
        }}
        autoCapitalize="words"
        autoCorrect={false}
        returnKeyType="next"
        error={labelError}
        variant="outline"
        size="compact"
      />
      <Input
        label={t`Gateway URL`}
        value={url}
        onChangeText={(value) => {
          setUrl(value);
          if (urlError) setUrlError(undefined);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        placeholder="http://100.x.x.x:23847"
        error={urlError}
        variant="outline"
        size="compact"
        style={{ fontFamily: monoFontFamily }}
      />
      <Text variant="caption" color={theme.colors.textMuted}>
        <Trans>
          The address is where this paired computer is reached. Changing it does not unpair the
          device.
        </Trans>
      </Text>
      <View style={styles.editButtons}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t`Cancel editing ${server.label}`}
          accessibilityState={{ disabled: saving }}
          disabled={saving}
          onPress={onDone}
          style={[
            styles.action,
            { borderRadius: profile.chrome.control },
            styles.editButton,
            { backgroundColor: surfaceBackground(theme.colors.surfaceRaised) },
          ]}>
          <Text variant="caption" color={theme.colors.textMuted}>
            <Trans>Cancel</Trans>
          </Text>
        </PressableScale>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t`Save changes to ${server.label}`}
          accessibilityState={{ disabled: saving, busy: saving }}
          feedback="selection"
          disabled={saving}
          onPress={() => void save()}
          style={[
            styles.action,
            { borderRadius: profile.chrome.control },
            styles.editButton,
            { backgroundColor: surfaceBackground(theme.colors.primary) },
          ]}>
          <Text variant="caption" color={theme.colors.onPrimary}>
            {saving ? t`Saving…` : t`Save`}
          </Text>
        </PressableScale>
      </View>
    </View>
  );
}

/**
 * Two taps, never one. Unpairing drops a gateway token this device cannot get
 * back without the machine in front of it, so the destructive tap arms first
 * rather than firing on the first press.
 */
function UnpairAction({ label, onUnpair }: { label: string; onUnpair: () => Promise<void> }) {
  const { t } = useLingui();
  const profile = useAppearanceProfile();
  const theme = useThemeTokens();
  const surfaceBackground = useSurfaceBackground();
  const [armed, setArmed] = useState(false);
  const [pending, setPending] = useState(false);
  const view = unpairView({ armed, pending });

  // Collapsing the row and coming back must not leave a primed destructive
  // button waiting.
  useEffect(() => () => setArmed(false), []);

  // Unpairing asks the gateway to drop this device's token first, and a
  // gateway that is gone takes seconds to say nothing at all. Without this the
  // tap looks ignored -- the row sits there, unchanged, until the record
  // vanishes on its own. Say what is happening instead.
  async function confirm() {
    if (!acceptsConfirm({ armed, pending })) return;
    setPending(true);
    return settleAfter(
      async () => {
        await onUnpair();
      },
      () => {
        setPending(false);
      }
    );
  }

  return view.showArmedPair ? (
    <View style={styles.armedRow}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={view.confirm.busy ? t`Unpairing ${label}` : t`Confirm unpair ${label}`}
        accessibilityState={{ disabled: view.confirm.disabled, busy: view.confirm.busy }}
        disabled={view.confirm.disabled}
        feedback="selection"
        onPress={() => void confirm()}
        style={[
          styles.action,
          { borderRadius: profile.chrome.control },
          styles.armedButton,
          { backgroundColor: surfaceBackground(theme.colors.danger) },
          view.confirm.dimmed && styles.pendingAction,
        ]}>
        {view.confirm.icon === 'spinner' ? (
          <Spinner size="sm" color={theme.colors.onPrimary} />
        ) : (
          <DeleteIcon size={15} color={theme.colors.onPrimary} />
        )}
        {/* Semibold through the prop rather than a stylesheet `fontWeight: '700'`,
            which on Android rounds past the only style `expo-font` registered and
            lands on the system face. Use the kit weight prop. */}
        <Text variant="caption" weight="semibold" color={theme.colors.onPrimary}>
          {view.confirm.phase === 'working' ? <Trans>Unpairing…</Trans> : <Trans>Unpair</Trans>}
        </Text>
      </PressableScale>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={t`Keep ${label}`}
        accessibilityState={{ disabled: view.cancel.disabled }}
        disabled={view.cancel.disabled}
        onPress={() => {
          if (acceptsCancel({ armed, pending })) setArmed(false);
        }}
        style={[
          styles.action,
          { borderRadius: profile.chrome.control },
          styles.armedButton,
          { backgroundColor: surfaceBackground(theme.colors.surfaceRaised) },
          view.cancel.dimmed && styles.pendingAction,
        ]}>
        <Text variant="caption" color={theme.colors.textMuted}>
          <Trans>Cancel</Trans>
        </Text>
      </PressableScale>
    </View>
  ) : (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={t`Unpair ${label}`}
      onPress={() => setArmed(true)}
      style={[
        styles.action,
        { borderRadius: profile.chrome.control },
        { backgroundColor: surfaceBackground(theme.colors.dangerSubtle) },
      ]}>
      <DeleteIcon size={15} color={theme.colors.danger} />
      <Text variant="caption" color={theme.colors.danger}>
        <Trans>Unpair this computer</Trans>
      </Text>
    </PressableScale>
  );
}

/**
 * Every device holding a token for this gateway, and the revoke that cuts one
 * off without disturbing the others.
 *
 * This block used to sit under Security, in English only, describing a server
 * that was named nowhere near it. It is the same code; it now sits inside the
 * row for the server it is talking about, which is also the only server it
 * *can* talk about -- the gateway answers `/api/pairings` for whichever record
 * the app is currently attached to.
 */
function PairedDevices({ server }: { server: GatewayRecord }) {
  const { t } = useLingui();
  const profile = useAppearanceProfile();
  const theme = useThemeTokens();
  const surfaceBackground = useSurfaceBackground();
  const { showToast } = useToast();
  const [devices, setDevices] = useState<PairedDevice[] | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setDevices(await loadPairedDevices());
    } catch {
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /**
   * Rough, and deliberately so: the exact second a device last spoke is not a
   * fact anyone acts on, and a precise timestamp invites reading it as one.
   *
   * The whole sentence is one message rather than "Last seen" with a duration
   * glued on, because word order is a language's business and a translator
   * handed two fragments cannot fix one that arrives in the wrong place.
   *
   * Inside the component on purpose: the `useLingui` macro only rewrites `t`
   * templates in the scope that called the hook, so the same function at module
   * level compiles to a bare template literal that never reaches the catalog --
   * which is exactly what `i18n/__tests__/macro-expansion.test.ts` exists to
   * catch.
   */
  function lastSeen(unixMs: number, nowMs: number): string {
    if (!unixMs) return t`Never seen`;
    const seconds = Math.max(0, Math.round((nowMs - unixMs) / 1000));
    if (seconds < 60) return t`Last seen just now`;
    const minutes = Math.floor(seconds / 60);
    if (seconds < 3600) return t`Last seen ${minutes}m ago`;
    const hours = Math.floor(seconds / 3600);
    if (seconds < 86400) return t`Last seen ${hours}h ago`;
    const days = Math.floor(seconds / 86400);
    return t`Last seen ${days}d ago`;
  }

  async function revoke(device: PairedDevice) {
    setConfirming(null);
    setRevoking(device.id);
    return settleAfter(
      async () => {
        try {
          await revokePairedDevice(device.id);
          await feedback('success');
          await refresh();
        } catch (error) {
          showToast({
            variant: 'danger',
            title: t`Could not revoke device`,
            message: describeGatewayFailure(error, t`Try again once the computer responds.`)
              .message,
          });
        }
      },
      () => {
        setRevoking(null);
      }
    );
  }

  if (devices === null) {
    return (
      <Text variant="caption" color={theme.colors.textMuted}>
        <Trans>Loading paired devices…</Trans>
      </Text>
    );
  }

  if (devices.length === 0) {
    return (
      <Text variant="caption" color={theme.colors.textMuted}>
        <Trans>This computer has not listed any paired devices.</Trans>
      </Text>
    );
  }

  // Read at render because "last seen" is relative to *now*, not to whenever
  // the list last changed: an open row has to keep telling the truth about a
  // timestamp ageing under it. The alternative is a ticking clock in state,
  // which re-renders the list to change one caption. Same call and same reason
  // as the home card's freshness read.
  // oxlint-disable-next-line react/purity -- deliberate: see above.
  const nowMs = Date.now();

  return (
    <View style={styles.devices}>
      <Text variant="caption" color={theme.colors.textMuted}>
        <Trans>Each device holds its own token for {server.label}.</Trans>
      </Text>
      {devices.map((device) => (
        <View key={device.id} style={styles.deviceRow}>
          <View style={styles.flexOne}>
            <Text variant="caption" numberOfLines={1}>
              {device.current
                ? t`${device.name} (this device)`
                : device.kind === 'gateway'
                  ? t`${device.name} (gateway)`
                  : device.name}
            </Text>
            <Text variant="caption" color={theme.colors.textSubtle}>
              {lastSeen(device.last_seen_unix_ms, nowMs)}
            </Text>
          </View>
          {/* The gateway marks the requesting device, and it is the one device
              that must not be revoked from here: doing so would cut this phone
              off mid-request. */}
          {device.current ? null : confirming === device.id ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t`Confirm revoke ${device.name}`}
              accessibilityState={{ disabled: revoking !== null, busy: revoking === device.id }}
              feedback="selection"
              disabled={revoking !== null}
              onPress={() => void revoke(device)}
              style={[
                styles.revoke,
                { borderRadius: profile.radius.sm },
                { backgroundColor: surfaceBackground(theme.colors.danger) },
              ]}>
              {/* Semibold through the prop, for the Android reason described above. */}
              <Text variant="caption" weight="semibold" color={theme.colors.onPrimary}>
                <Trans>Revoke</Trans>
              </Text>
            </PressableScale>
          ) : (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t`Revoke ${device.name}`}
              accessibilityState={{ disabled: revoking !== null, busy: revoking === device.id }}
              disabled={revoking !== null}
              onPress={() => setConfirming(device.id)}
              style={[styles.revoke, { borderRadius: profile.radius.sm }]}>
              <Text variant="caption" color={theme.colors.danger}>
                {revoking === device.id ? t`Revoking…` : t`Revoke`}
              </Text>
            </PressableScale>
          )}
        </View>
      ))}
    </View>
  );
}

// Every number here is `LADDER`, so a server row's text starts on the same x as
// a switch row's four sections down. It used to be inset 14 against everything
// else's 12, which is invisible on its own and unmissable in a column.
const styles = StyleSheet.create({
  note: { padding: LADDER.gutter, gap: LADDER.tight },
  row: { paddingHorizontal: LADDER.gutter },
  rowHeader: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: LADDER.snug,
  },
  computerGlyph: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderCurve: 'continuous',
  },
  rowCopy: { flex: 1, minWidth: 0, gap: LADDER.tight },
  nameLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: LADDER.gap },
  name: { flexShrink: 1 },
  statusLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: LADDER.gap,
    rowGap: LADDER.tight,
  },
  historyText: { flexShrink: 1 },
  managementGroup: { paddingTop: LADDER.gutter, paddingBottom: LADDER.gap },
  addressPanel: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingStart: LADDER.snug,
    paddingVertical: LADDER.gap,
    gap: LADDER.gap,
  },
  copyAction: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  actions: { paddingBottom: LADDER.gutter, gap: LADDER.gap },
  editForm: { gap: LADDER.snug },
  editButtons: { flexDirection: 'row', gap: LADDER.gap },
  editButton: { flex: 1 },
  action: {
    minHeight: 44,
    paddingHorizontal: LADDER.snug,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: LADDER.gap,
  },
  armedRow: { flexDirection: 'row', gap: LADDER.gap },
  pendingAction: { opacity: 0.7 },
  armedButton: { flex: 1 },
  devices: { gap: LADDER.gap },
  deviceRow: { flexDirection: 'row', alignItems: 'center', gap: LADDER.snug },
  revoke: {
    minHeight: 44,
    paddingHorizontal: LADDER.snug,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  flexOne: { flex: 1, minWidth: 0, gap: 2 },
});
