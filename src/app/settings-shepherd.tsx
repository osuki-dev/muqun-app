import { useLingui } from '@lingui/react/macro';
import { Text, useThemeTokens } from '@osuki-dev/ui';
import { PressableScale } from '@/components/pressable-scale';
import { AgentMark } from '@/components/agent-mark';
import { ComputerIcon, DisclosureDownIcon, MoveUpIcon, MoveDownIcon, DeleteIcon } from '@/icons';
import { agentBrandName } from '@/lib/herdr-entity';
import { useConnectionStatuses } from '@/hooks/use-home-reachability';
import { useServerReachability } from '@/stores/server-reachability';
import { useEffect, useState } from 'react';
import { AppState, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { AgentModelSheet } from '@/components/agent-model-sheet';
import {
  SheetScene,
  SheetSceneAction,
  SheetSceneQuietAction,
  SheetSceneRow,
  SHEET_LADDER,
  sheetSceneStyles,
} from '@/components/sheet-scene';
import { gatewayEndpointFetch, withRecordBaseUrl } from '@/lib/gateway-client';
import { loadGateways, type GatewayRecord } from '@/lib/gateway-storage';
import type { AgentInfo } from '@/lib/agent-protocol';
import { getAgentsDiscovery, type ModelRef } from '@/lib/agent-session';
import {
  readShepherdSettings,
  saveShepherdSettings,
  ShepherdSettingsError,
  type ShepherdMember,
  type ShepherdRequest,
  type ShepherdSettings,
} from '@/lib/shepherd-settings';

type Tier = 'shepherd_pool' | 'agent_pool';
type Pick = { tier: Tier; index: number; kind: 'agent' | 'model' };

function requestFor(record: GatewayRecord): ShepherdRequest {
  return (path, init) =>
    withRecordBaseUrl(record, (url) =>
      gatewayEndpointFetch({ ...record, url }, `${url}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${record.token}`, 'Content-Type': 'application/json' },
      })
    );
}

export default function SettingsShepherdScreen() {
  const { t } = useLingui();
  const [records, setRecords] = useState<GatewayRecord[] | null>(null);
  const [selected, setSelected] = useState<GatewayRecord | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [checking, setChecking] = useState(true);
  const theme = useThemeTokens();
  const statuses = useConnectionStatuses(
    (records ?? []).map((record) => record.serverId),
    undefined
  );
  const online = (records ?? []).filter((record) => statuses[record.serverId] === 'live');
  useEffect(() => {
    if (!records) return;
    let active = true;
    const refresh = () => {
      if (AppState.currentState === 'active')
        void useServerReachability
          .getState()
          .refreshMany(records, { shouldContinue: () => active })
          .finally(() => {
            if (active) setChecking(false);
          });
    };
    refresh();
    const timer = setInterval(refresh, 15_000);
    const subscription = AppState.addEventListener('change', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      subscription.remove();
    };
  }, [records]);
  useEffect(() => {
    let active = true;
    setFailed(false);
    void loadGateways()
      .then((next) => {
        if (!active) return;
        setRecords(next);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [reload]);
  if (selected)
    return (
      <ComputerSettings
        key={selected.serverId}
        record={selected}
        onBack={() => setSelected(null)}
      />
    );
  return (
    <SheetScene title={t`Orchestration`} testID="settings-shepherd-sheet">
      <ScrollView nestedScrollEnabled contentContainerStyle={styles.content}>
        <Text>{t`Choose a computer to configure its global Lead and Bot models.`}</Text>
        {failed ? (
          <SheetSceneQuietAction label={t`Try again`} onPress={() => setReload(reload + 1)} />
        ) : records === null ? (
          <Text>{t`Loading…`}</Text>
        ) : records.length === 0 ? (
          <Text testID="shepherd-no-computers">{t`Pair a computer to configure orchestration.`}</Text>
        ) : online.length === 0 && checking ? (
          <Text variant="bodySmall" color={theme.colors.textMuted}>{t`Loading…`}</Text>
        ) : online.length === 0 ? (
          <Text variant="bodySmall" color={theme.colors.textMuted}>{t`No computers online`}</Text>
        ) : (
          online.map((record) => (
            <SheetSceneRow
              key={record.serverId}
              title={record.label}
              leading={<ComputerIcon size={20} color={theme.colors.primary} />}
              onPress={() => setSelected(record)}
            />
          ))
        )}
      </ScrollView>
    </SheetScene>
  );
}

function ComputerSettings({ record, onBack }: { record: GatewayRecord; onBack: () => void }) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const [draft, setDraft] = useState<ShepherdSettings | null>(null);
  const [saved, setSaved] = useState<ShepherdSettings | null>(null);
  const [profiles, setProfiles] = useState<AgentInfo[]>([]);
  const [pick, setPick] = useState<Pick | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [message, setMessage] = useState('');
  const [conflict, setConflict] = useState(false);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setMessage('');
    void readShepherdSettings(requestFor(record))
      .then((value) => {
        if (!active) return;
        setDraft(value);
        setSaved(value);
        setConflict(false);
      })
      .catch((error: unknown) => {
        if (active)
          setMessage(
            error instanceof ShepherdSettingsError && error.kind === 'unsupported'
              ? t`Update this Gateway to configure orchestration.`
              : t`Could not load orchestration settings. Try again.`
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    void withRecordBaseUrl(record, async (url) => {
      const health = await requestFor(record)('/health');
      if (!health.ok) return [];
      const body = await health.json();
      const discovery = await getAgentsDiscovery({
        endpoint: { ...record, url },
        capabilities: body.capabilities,
        serverId: record.serverId,
      });
      return discovery?.agents?.agents ?? [];
    })
      .then((value) => {
        if (active) setProfiles(value);
      })
      .catch(() => {
        if (active) setProfiles([]);
      });
    return () => {
      active = false;
    };
  }, [record, reload, t]);
  const changePool = (tier: Tier, entries: ShepherdMember[]) => {
    if (draft && !busy) setDraft({ ...draft, [tier]: entries });
  };
  const replace = (target: Pick, value: ShepherdMember) => {
    if (!draft) return;
    const pool = [...draft[target.tier]];
    pool[target.index] = value;
    changePool(target.tier, pool);
    setPick(null);
  };
  async function save() {
    if (!draft || busy || conflict) return;
    setBusy(true);
    setMessage('');
    try {
      const value = await saveShepherdSettings(requestFor(record), draft);
      setDraft(value);
      setSaved(value);
      setMessage(t`Saved`);
    } catch (error) {
      const changed = error instanceof ShepherdSettingsError && error.kind === 'conflict';
      setConflict(true);
      setMessage(
        changed
          ? t`Settings changed on another device. Reload before editing again.`
          : t`Could not confirm the save. Reload to check the current settings.`
      );
    }
    setBusy(false);
  }
  if (pick && draft) {
    const member = draft[pick.tier][pick.index];
    if (pick.kind === 'model' && member) {
      const slash = member.model?.indexOf('/') ?? -1;
      const selectedModel: ModelRef | undefined =
        member.model && slash >= 0
          ? {
              provider_id: member.model.slice(0, slash),
              model_id: member.model.slice(slash + 1),
              variant: member.variant,
            }
          : undefined;
      return (
        <AgentModelSheet
          gateway={record}
          memoryScope={record.serverId}
          agentId={member.agent}
          selectedModel={selectedModel}
          onClose={() => setPick(null)}
          onSelectModel={(model) =>
            replace(pick, {
              ...member,
              model: `${model.provider_id}/${model.model_id}`,
              variant: model.variant,
            })
          }
        />
      );
    }
    return (
      <SheetScene title={t`Choose an agent`}>
        <ScrollView nestedScrollEnabled contentContainerStyle={styles.content}>
          <SheetSceneQuietAction label={t`Back to orchestration`} onPress={() => setPick(null)} />
          {profiles.length === 0 ? (
            <Text>{t`No agents available. Return and refresh to try again.`}</Text>
          ) : (
            profiles.map((agent) => (
              <SheetSceneRow
                key={agent.id}
                title={agent.name}
                leading={<AgentMark kind={agent.kind} size={22} color={theme.colors.primary} />}
                onPress={() =>
                  replace(
                    pick,
                    member?.agent === agent.id
                      ? member
                      : {
                          agent: agent.id,
                          ...(member?.machine ? { machine: member.machine } : {}),
                        }
                  )
                }
              />
            ))
          )}
        </ScrollView>
      </SheetScene>
    );
  }
  const dirty = draft !== saved;
  return (
    <SheetScene title={t`Orchestration`} caption={record.label} testID="settings-shepherd-sheet">
      <ScrollView
        nestedScrollEnabled
        style={sheetSceneStyles.scroller}
        contentContainerStyle={styles.content}>
        <SheetSceneQuietAction
          label={t`Choose another computer`}
          onPress={onBack}
          disabled={busy}
        />
        <Text
          variant="caption"
          color={
            theme.colors.textMuted
          }>{t`Global defaults. Independent session settings take priority. Quota fallback follows only the models listed here, in order.`}</Text>
        {loading ? (
          <Text>{t`Loading…`}</Text>
        ) : (
          draft && (
            <>
              <View style={styles.enabledRow}>
                <Text variant="bodySmall" weight="medium">{t`Orchestration`}</Text>
                <Switch
                  accessibilityLabel={t`Orchestration`}
                  value={draft.enabled}
                  disabled={busy || conflict}
                  trackColor={{ true: theme.colors.primary, false: theme.colors.border }}
                  onValueChange={(enabled) => setDraft({ ...draft, enabled })}
                />
              </View>
              {(['shepherd_pool', 'agent_pool'] as const).map((tier) => (
                <View key={tier} style={styles.group}>
                  <Text variant="bodySmall" weight="semibold">
                    {tier === 'shepherd_pool'
                      ? t`Lead · Plan and review`
                      : t`Bots · Coding and tasks`}
                  </Text>
                  {draft[tier].map((member, index) => {
                    const agent = profiles.find((profile) => profile.id === member.agent);
                    const slash = member.model?.indexOf('/') ?? -1;
                    const provider = slash >= 0 ? member.model?.slice(0, slash) : undefined;
                    const model = slash >= 0 ? member.model?.slice(slash + 1) : member.model;
                    const move = (offset: number) => {
                      const pool = [...draft[tier]];
                      [pool[index + offset], pool[index]] = [pool[index], pool[index + offset]];
                      changePool(tier, pool);
                    };
                    return (
                      <View
                        key={`${index}:${member.agent}`}
                        style={[styles.member, { borderColor: theme.colors.border }]}>
                        <View style={styles.memberHeading}>
                          <Text variant="caption" color={theme.colors.textSubtle}>
                            {index + 1}
                          </Text>
                          <PressableScale
                            accessibilityRole="button"
                            accessibilityLabel={`${t`Choose an agent`}: ${agent?.name ?? agentBrandName(member.agent)}`}
                            disabled={busy || conflict}
                            onPress={() => setPick({ tier, index, kind: 'agent' })}
                            style={styles.agentButton}>
                            <AgentMark
                              kind={agent?.kind ?? member.agent}
                              size={22}
                              color={theme.colors.primary}
                            />
                            <Text
                              variant="bodySmall"
                              weight="semibold"
                              numberOfLines={1}
                              style={styles.agentName}>
                              {agent?.name ?? agentBrandName(member.agent)}
                            </Text>
                            <DisclosureDownIcon size={14} color={theme.colors.textMuted} />
                          </PressableScale>
                          <PoolIconAction
                            label={t`Move up`}
                            disabled={busy || conflict || index === 0}
                            onPress={() => move(-1)}
                            icon="up"
                          />
                          <PoolIconAction
                            label={t`Move down`}
                            disabled={busy || conflict || index === draft[tier].length - 1}
                            onPress={() => move(1)}
                            icon="down"
                          />
                          <PoolIconAction
                            label={t`Remove`}
                            disabled={busy || conflict}
                            onPress={() =>
                              changePool(
                                tier,
                                draft[tier].filter((_, i) => i !== index)
                              )
                            }
                            icon="remove"
                          />
                        </View>
                        <PressableScale
                          accessibilityRole="button"
                          disabled={busy || conflict}
                          onPress={() => setPick({ tier, index, kind: 'model' })}
                          style={styles.modelButton}>
                          <View style={styles.modelText}>
                            <Text variant="bodySmall" numberOfLines={2}>
                              {model ?? t`Use agent default`}
                            </Text>
                            <Text variant="caption" color={theme.colors.textMuted}>
                              {[provider, member.variant, member.machine]
                                .filter(Boolean)
                                .join(' · ')}
                            </Text>
                          </View>
                          <DisclosureDownIcon size={16} color={theme.colors.textMuted} />
                        </PressableScale>
                      </View>
                    );
                  })}
                  <SheetSceneQuietAction
                    label={tier === 'shepherd_pool' ? t`Add Lead` : t`Add Bot`}
                    disabled={busy || conflict || draft[tier].length >= 12}
                    onPress={() => setPick({ tier, index: draft[tier].length, kind: 'agent' })}
                  />
                </View>
              ))}
              <SheetSceneAction
                label={t`Save`}
                busy={busy}
                disabled={!dirty || conflict}
                onPress={() => void save()}
                testID="shepherd-save"
              />
            </>
          )
        )}
        {message ? <Text accessibilityLiveRegion="polite">{message}</Text> : null}
        <SheetSceneQuietAction
          label={conflict ? t`Reload latest settings` : t`Refresh`}
          disabled={busy || loading}
          onPress={() => {
            setDraft(null);
            setSaved(null);
            setReload(reload + 1);
          }}
        />
      </ScrollView>
    </SheetScene>
  );
}

function PoolIconAction({
  label,
  disabled,
  onPress,
  icon,
}: {
  label: string;
  disabled: boolean;
  onPress: () => void;
  icon: 'up' | 'down' | 'remove';
}) {
  const theme = useThemeTokens();
  const Icon = icon === 'up' ? MoveUpIcon : icon === 'down' ? MoveDownIcon : DeleteIcon;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={styles.iconButton}>
      <Icon
        size={18}
        color={
          disabled
            ? theme.colors.textDisabled
            : icon === 'remove'
              ? theme.colors.danger
              : theme.colors.textMuted
        }
      />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: SHEET_LADDER.gutter,
    gap: SHEET_LADDER.gap,
    paddingBottom: SHEET_LADDER.section * 2,
  },
  group: { gap: 8, marginTop: 12 },
  enabledRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  member: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  memberHeading: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  agentButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  agentName: { flexShrink: 1 },
  modelButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
  },
  modelText: { flex: 1, minWidth: 0, gap: 2 },
});
