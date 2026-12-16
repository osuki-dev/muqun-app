import { useLingui } from '@lingui/react/macro';
import { Text, PressableScale, useThemeTokens } from '@osuki-dev/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { FolderIcon, DisclosureDownIcon, DisclosureUpIcon } from '@/icons';
import { AgentMark } from '@/components/agent-mark';
import { demoAgentSessionTree, isDemoRecord } from '@/lib/demo-gateway';
import { useHomeAgentSessions } from '@/stores/home-agent-sessions';
import { useFrozenValue } from '@/hooks/use-frozen-value';
import { useHomeSortHold } from '@/stores/home-sort-hold';
import { useAppActive } from '@/hooks/use-app-active';
import { readGatewayRecordJson } from '@/lib/gateway-client';
import type { GatewayRecord } from '@/lib/gateway-storage';
import { parseAgentSessionList, type AgentSessionInfo } from '@/lib/agent-protocol';
import { asRecord } from '@/lib/record';
import { groupHomeSessions } from '@/lib/home-session-groups';
import {
  agentSessionStatusPresentation,
  homeContinueCommand,
  homeContinueTarget,
  type HomeContinueEntry,
} from '@/lib/home-continue';
import type { HomeCommand } from '@/lib/home-commands';
import { homePathLabel } from '@/lib/home-continue-row';
import { agentSessionStatusWord } from '@/i18n/labels';
import { useLingui as useLinguiRuntime } from '@lingui/react';

export function HomeSessionGroups({
  entries,
  servers,
  renderRow,
  onOpen,
  searching,
}: {
  entries: readonly HomeContinueEntry[];
  servers: readonly GatewayRecord[];
  renderRow: (entry: HomeContinueEntry, index: number) => ReactNode;
  onOpen: (command: HomeCommand) => void;
  searching: boolean;
}) {
  const { t } = useLingui();
  const theme = useThemeTokens();
  const snapshots = useHomeAgentSessions((state) => state.byServer);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const groups = groupHomeSessions(entries, snapshots);
  return groups.map((group) => {
    const open = searching || !folded.has(group.key);
    const Icon = open ? DisclosureUpIcon : DisclosureDownIcon;
    return (
      <View key={group.key} style={styles.group}>
        <PressableScale
          testID={`home-project-${group.directory}`}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() =>
            setFolded((previous) => {
              const next = new Set(previous);
              if (next.has(group.key)) next.delete(group.key);
              else next.add(group.key);
              return next;
            })
          }
          style={styles.heading}>
          <FolderIcon size={18} color={theme.colors.textMuted} />
          <Text variant="bodySmall" weight="semibold" numberOfLines={1} style={styles.title}>
            {group.directory ? homePathLabel(group.directory) : t`Other sessions`}
          </Text>
          <Text variant="caption" color={theme.colors.textMuted}>
            {group.entries.length}
          </Text>
          {group.branch ? (
            <Text
              variant="caption"
              numberOfLines={1}
              style={styles.branch}
              color={theme.colors.textMuted}>
              {group.branch}
            </Text>
          ) : null}
          <Icon size={14} color={theme.colors.textMuted} />
        </PressableScale>
        {open
          ? group.entries.map((entry, index) => {
              const target = homeContinueTarget(entry.destination);
              const metadata =
                target?.kind === 'agent-session'
                  ? snapshots[target.serverId]?.sessions.find((row) => row.asid === target.asid)
                  : undefined;
              const record = servers.find((server) => server.serverId === group.serverId);
              const count =
                record && isDemoRecord(record) && target?.kind === 'agent-session'
                  ? (demoAgentSessionTree().childrenByParent[target.asid]?.length ?? 0)
                  : (metadata?.childCount ?? 0);
              return (
                <View key={entry.key}>
                  {renderRow(entry, index)}
                  {target?.kind === 'agent-session' && record && count > 0 ? (
                    <HomeSessionChildren
                      key={`${record.serverId}:${target.asid}`}
                      record={record}
                      root={target}
                      count={count}
                      onOpen={onOpen}
                    />
                  ) : null}
                </View>
              );
            })
          : null}
      </View>
    );
  });
}

async function readChildren(record: GatewayRecord, parent: string, signal: AbortSignal) {
  if (isDemoRecord(record)) return demoAgentSessionTree().childrenByParent[parent] ?? [];
  return readGatewayRecordJson(
    record,
    `/api/agent-sessions/${encodeURIComponent(parent)}/children`,
    signal
  );
}

function parseChildren(value: unknown, parent: string) {
  const rows = parseAgentSessionList(asRecord(value)?.data ?? value).filter(
    (row) => !row.deleted && row.parent_id === parent && row.asid !== parent
  );
  return [...new Map(rows.map((row) => [JSON.stringify([row.agent_id, row.asid]), row])).values()];
}

function HomeSessionChildren({
  record,
  root,
  count,
  onOpen,
}: {
  record: GatewayRecord;
  root: Extract<NonNullable<ReturnType<typeof homeContinueTarget>>, { kind: 'agent-session' }>;
  count: number;
  onOpen: (command: HomeCommand) => void;
}) {
  const { t } = useLingui();
  const { _ } = useLinguiRuntime();
  const theme = useThemeTokens();
  const active = useAppActive();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [children, setChildren] = useState<AgentSessionInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!open || !active) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await readChildren(record, root.asid, controller.signal);
        if (controller.signal.aborted) return;
        setChildren(parseChildren(value, root.asid));
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
      pending = false;
    };
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 30_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [open, active, record, root.asid, reload]);
  const held = useHomeSortHold((state) => state.held);
  const shown = useFrozenValue(children, held, root.asid);
  const Icon = open ? DisclosureUpIcon : DisclosureDownIcon;
  return (
    <View style={styles.children}>
      <PressableScale
        testID={`home-bots-${root.asid}`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={styles.childrenToggle}>
        <Text variant="caption" color={theme.colors.primary}>
          {t`Bots`} · {Math.max(children?.length ?? 0, count)}
        </Text>
        <Icon size={14} color={theme.colors.primary} />
      </PressableScale>
      {open ? (
        <View style={[styles.tree, { borderLeftColor: theme.colors.border }]}>
          {children === null && !failed ? <Text variant="caption">{t`Loading…`}</Text> : null}
          {(all ? shown : shown?.slice(0, 20))?.map((child) => (
            <PressableScale
              key={JSON.stringify([child.agent_id, child.asid])}
              testID={`home-bot-${child.asid}`}
              style={styles.child}
              accessibilityRole="button"
              onPress={() =>
                onOpen(
                  homeContinueCommand({
                    type: 'agent-session',
                    target: {
                      ...root,
                      asid: child.asid,
                      agentId: child.agent_id,
                      directory: child.directory ?? root.directory,
                    },
                  })
                )
              }>
              <AgentMark kind={child.agent_id} size={18} color={theme.colors.primary} />
              <Text variant="bodySmall" numberOfLines={1} style={styles.title}>
                {child.title || t`Untitled`}
              </Text>
              <Text variant="caption" color={theme.colors.textMuted}>
                {_(agentSessionStatusWord[agentSessionStatusPresentation(child.status).word])}
              </Text>
            </PressableScale>
          ))}
          {children !== null && children.length < count ? (
            <Text
              variant="caption"
              color={
                theme.colors.textMuted
              }>{t`Some Bots are temporarily unavailable. Their group is preserved.`}</Text>
          ) : null}
          {failed ? (
            <PressableScale onPress={() => setReload(reload + 1)} style={styles.childrenToggle}>
              <Text
                variant="caption"
                color={theme.colors.danger}>{t`Could not load. Try again.`}</Text>
            </PressableScale>
          ) : null}
          {!all && (children?.length ?? 0) > 20 ? (
            <PressableScale onPress={() => setAll(true)} style={styles.childrenToggle}>
              <Text variant="caption">
                {t`More`} ({(children?.length ?? 0) - 20})
              </Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { paddingVertical: 8 },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 8,
  },
  title: { flex: 1, minWidth: 0 },
  branch: { maxWidth: 90 },
  children: { paddingLeft: 24, paddingBottom: 8 },
  childrenToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40 },
  tree: { borderLeftWidth: 1, paddingLeft: 14 },
  child: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingVertical: 8 },
});
