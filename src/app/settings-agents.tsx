import { useLingui } from '@lingui/react/macro';
import { Text, useThemeTokens } from '@osuki-dev/ui';
import { useEffect, useState } from 'react';
import { ScrollView, Switch, View } from 'react-native';
import { AgentMark } from '@/components/agent-mark';
import {
  SheetScene,
  SheetSceneRow,
  SheetSceneQuietAction,
  SHEET_LADDER,
} from '@/components/sheet-scene';
import { ComputerIcon } from '@/icons';
import { agentBrandName } from '@/lib/herdr-entity';
import {
  gatewayEndpointFetch,
  readGatewayRecordJson,
  withRecordBaseUrl,
} from '@/lib/gateway-client';
import { loadGateways, type GatewayRecord } from '@/lib/gateway-storage';
import { useConnectionStatuses } from '@/hooks/use-home-reachability';
import { useServerReachability } from '@/stores/server-reachability';
import { asRecord } from '@/lib/record';

type AgentPreference = { revision: string; auto_approve: boolean };

export default function SettingsAgentsScreen() {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const [records, setRecords] = useState<GatewayRecord[]>([]);
  const [selected, setSelected] = useState<GatewayRecord | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const statuses = useConnectionStatuses(
    records.map((record) => record.serverId),
    undefined
  );
  useEffect(() => {
    let active = true;
    setFailed(false);
    void loadGateways()
      .then(async (items) => {
        if (!active) return;
        setRecords(items);
        await useServerReachability.getState().refreshMany(items, { shouldContinue: () => active });
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [reload]);
  return selected ? (
    <AgentPreferences key={selected.serverId} record={selected} onBack={() => setSelected(null)} />
  ) : (
    <SheetScene title={t`Agents`} testID="settings-agents-sheet">
      <ScrollView contentContainerStyle={{ padding: SHEET_LADDER.gutter }}>
        {records
          .filter((record) => statuses[record.serverId] === 'live')
          .map((record) => (
            <SheetSceneRow
              key={record.serverId}
              title={record.label}
              leading={<ComputerIcon size={20} color={theme.colors.primary} />}
              onPress={() => setSelected(record)}
            />
          ))}
        {failed ? <Text>{t`Could not load computers`}</Text> : null}
        <SheetSceneQuietAction label={t`Refresh`} onPress={() => setReload(reload + 1)} />
      </ScrollView>
    </SheetScene>
  );
}

function AgentPreferences({ record, onBack }: { record: GatewayRecord; onBack: () => void }) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const [agents, setAgents] = useState<Record<string, AgentPreference>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setMessage('');
    void readGatewayRecordJson(record, '/api/agents/config')
      .then((value) => {
        if (!active) return;
        const rows = asRecord(asRecord(value)?.agents);
        const parsed: Record<string, AgentPreference> = {};
        for (const [kind, value] of Object.entries(rows ?? {})) {
          const row = asRecord(value);
          if (typeof row?.auto_approve === 'boolean' && typeof row.revision === 'string')
            parsed[kind] = { revision: row.revision, auto_approve: row.auto_approve };
        }
        setAgents(parsed);
        if (!Object.keys(parsed).length)
          setMessage(t`Update this Gateway to configure agent permissions.`);
      })
      .catch(() => {
        if (active) setMessage(t`Could not load agent settings. Try again.`);
      });
    return () => {
      active = false;
    };
  }, [record, reload, t]);
  const save = async (kind: string, enabled: boolean) => {
    if (pending) return;
    setPending(kind);
    setMessage('');
    try {
      const response = await withRecordBaseUrl(record, (url) =>
        gatewayEndpointFetch(
          { ...record, url },
          `${url}/api/agents/${encodeURIComponent(kind)}/config`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${record.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ auto_approve: enabled, revision: agents[kind]?.revision }),
          }
        )
      );
      if (response.ok) setReload((value) => value + 1);
      else setMessage(t`Could not save. Refresh and try again.`);
    } catch {
      setMessage(t`Could not save. Refresh and try again.`);
    }
    setPending(null);
  };
  return (
    <SheetScene title={t`Agents`} testID="agent-permission-settings">
      <ScrollView
        contentContainerStyle={{ padding: SHEET_LADDER.gutter, gap: SHEET_LADDER.section }}>
        <SheetSceneQuietAction label={record.label} onPress={onBack} />
        <Text
          variant="bodySmall"
          color={
            theme.colors.textMuted
          }>{t`Permissions apply to this agent on this computer. Auto-approve is the default. Running turns continue; changes apply to subsequent turns or launches.`}</Text>
        <View>
          {Object.entries(agents).map(([kind, settings]) => (
            <SheetSceneRow
              key={kind}
              title={agentBrandName(kind)}
              caption={t`Auto-approve`}
              leading={<AgentMark kind={kind} size={22} color={theme.colors.primary} />}
              meta={
                <Switch
                  testID={`agent-approve-${kind}`}
                  value={settings.auto_approve}
                  disabled={pending !== null}
                  accessibilityLabel={`${agentBrandName(kind)} ${t`Auto-approve`}`}
                  onValueChange={(enabled) => {
                    void save(kind, enabled);
                  }}
                />
              }
            />
          ))}
        </View>
        {message ? <Text color={theme.colors.danger}>{message}</Text> : null}
        <SheetSceneQuietAction label={t`Refresh`} onPress={() => setReload(reload + 1)} />
      </ScrollView>
    </SheetScene>
  );
}
