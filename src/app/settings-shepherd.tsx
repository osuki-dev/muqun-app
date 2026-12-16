import { useLingui } from '@lingui/react/macro';
import { Text } from '@osuki-dev/ui';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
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
  useEffect(() => {
    let active = true;
    setFailed(false);
    void loadGateways()
      .then((next) => {
        if (!active) return;
        setRecords(next);
        if (next.length === 1) setSelected(next[0]);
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
        ) : (
          records.map((record) => (
            <SheetSceneRow
              key={record.serverId}
              title={record.label}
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
        <Text>{t`Global defaults. Independent session settings take priority. Quota fallback follows only the models listed here, in order.`}</Text>
        {loading ? (
          <Text>{t`Loading…`}</Text>
        ) : (
          draft && (
            <>
              <SheetSceneRow
                title={t`Orchestration`}
                caption={draft.enabled ? t`Enabled` : t`Disabled`}
                disabled={busy || conflict}
                onPress={() => setDraft({ ...draft, enabled: !draft.enabled })}
              />
              {(['shepherd_pool', 'agent_pool'] as const).map((tier) => (
                <View key={tier} style={styles.group}>
                  <Text weight="semibold">
                    {tier === 'shepherd_pool'
                      ? t`Lead · Plan and review`
                      : t`Bots · Coding and tasks`}
                  </Text>
                  {draft[tier].map((member, index) => (
                    <View key={`${index}:${member.agent}`}>
                      <SheetSceneRow
                        title={`#${index + 1} · ${member.agent}`}
                        disabled={busy || conflict}
                        onPress={() => setPick({ tier, index, kind: 'agent' })}
                      />
                      <SheetSceneRow
                        title={member.model ?? t`Use agent default`}
                        caption={[member.variant, member.machine].filter(Boolean).join(' · ')}
                        disabled={busy || conflict}
                        onPress={() => setPick({ tier, index, kind: 'model' })}
                      />
                      <View style={styles.actions}>
                        <SheetSceneQuietAction
                          label={t`Move up`}
                          disabled={busy || conflict || index === 0}
                          onPress={() => {
                            const pool = [...draft[tier]];
                            [pool[index - 1], pool[index]] = [pool[index], pool[index - 1]];
                            changePool(tier, pool);
                          }}
                        />
                        <SheetSceneQuietAction
                          label={t`Move down`}
                          disabled={busy || conflict || index === draft[tier].length - 1}
                          onPress={() => {
                            const pool = [...draft[tier]];
                            [pool[index + 1], pool[index]] = [pool[index], pool[index + 1]];
                            changePool(tier, pool);
                          }}
                        />
                        <SheetSceneQuietAction
                          label={t`Remove`}
                          disabled={busy || conflict}
                          tone="danger"
                          onPress={() =>
                            changePool(
                              tier,
                              draft[tier].filter((_, i) => i !== index)
                            )
                          }
                        />
                      </View>
                    </View>
                  ))}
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

const styles = StyleSheet.create({
  content: {
    padding: SHEET_LADDER.gutter,
    gap: SHEET_LADDER.gap,
    paddingBottom: SHEET_LADDER.section * 2,
  },
  group: { gap: SHEET_LADDER.gap, marginTop: SHEET_LADDER.section },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: SHEET_LADDER.gap },
});
