import { readDraft, recoverDraft } from '@/stores/session-drafts';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AgentSessionsSheet } from '@/components/agent-sessions-sheet';
import { agentFeaturesFor, canMoveSessionToWorktree } from '@/lib/agent-discovery';
import { canMutateAgentSession, type AgentSessionAction } from '@/lib/agent-runtime-controls';
import { listAgentSessionPage, type AgentSessionInfo } from '@/lib/agent-session';
import { useAgentSheetBridge } from '@/stores/agent-sheet-bridge';
import { useAgents } from '@/stores/agents';
import { useServerCapabilities } from '@/stores/server-capabilities';
import {
  createSessionPageLoader,
  mergeSessionPageTree,
  supportsAgentSessionPages,
  type SessionPagesState,
} from '@/lib/agent-session-page';
import { useLatestReader, useStableHandler } from '@/hooks/use-render-refs';
import { SESSION_SEARCH_CAPABILITY } from '@/lib/session-search';
import { useGatewayConnectionStore } from '@/stores/gateway-connection';
import { useSessionReveal } from '@/stores/session-reveal';

const EMPTY_PAGE: SessionPagesState = {
  sessions: [],
  nextCursor: null,
  loading: true,
  failed: false,
};

/**
 * How many of the host's root sessions the sheet asks for.
 *
 * The workbench's own list is scoped to the workspace on screen and capped at
 * what a chip strip can draw. This is the other question -- "everything on
 * this host" -- and a cap that small would cut a busy host's older workspaces
 * out of the one place they can be found.
 */
const HOST_SESSION_LIMIT = 200;

/**
 * The all-sessions sheet route: the state, and nothing else.
 *
 * The frame belongs to the sheet, for the same reason it does in `panels` and
 * `artifacts` -- a percentage-height wrapper collapses inside a native form
 * sheet, and the sheet lays its own two subviews out around the scroller.
 *
 * What it reads comes from `stores/agent-sheet-bridge.ts` rather than from
 * props: the workbench that owns the session list is behind this sheet, not
 * above it. See that store for why.
 */
export default function AgentSessionsScreen() {
  const serverId = useAgentSheetBridge((state) => state.serverId);
  const sessionId = useAgentSheetBridge((state) => state.sessionId);
  const agentId = useAgentSheetBridge((state) => state.listAgentId);
  const directory = useAgentSheetBridge((state) => state.activeDirectory);
  return (
    <OwnedAgentSessionsScreen key={JSON.stringify([serverId, sessionId, agentId, directory])} />
  );
}

function OwnedAgentSessionsScreen() {
  const router = useRouter();
  const sessions = useAgentSheetBridge((state) => state.sessions);
  const childrenByParent = useAgentSheetBridge((state) => state.childrenByParent);
  const activeAsid = useAgentSheetBridge((state) => state.activeAsid);
  const sessionInfo = useAgentSheetBridge((state) => state.sessionInfo);
  const knownProjects = useAgentSheetBridge((state) => state.knownProjects);
  const activeDirectory = useAgentSheetBridge((state) => state.activeDirectory);
  const activeProject = useAgentSheetBridge((state) => state.activeProject);
  const models = useAgentSheetBridge((state) => state.models);
  const actions = useAgentSheetBridge((state) => state.actions);
  const sessionId = useAgentSheetBridge((state) => state.sessionId);
  const serverId = useAgentSheetBridge((state) => state.serverId);
  const agentId = useAgentSheetBridge((state) => state.listAgentId);
  const capabilities = useServerCapabilities((state) =>
    serverId ? state.byServer[serverId] : undefined
  );
  // Each row asks of its own session's agent: the list spans agents, and only
  // one that reports `worktrees` can have a session moved into one.
  const discoveredAgents = useAgents(
    useCallback(
      (state) => (serverId ? state.index.servers[serverId]?.agents?.agents : undefined),
      [serverId]
    )
  );
  const canMoveSession = useCallback(
    (session: AgentSessionInfo) => canMoveSessionToWorktree(discoveredAgents, session.agent_id),
    [discoveredAgents]
  );

  const canMutateSession = useCallback(
    (action: AgentSessionAction, session: AgentSessionInfo) =>
      canMutateAgentSession(
        action,
        sessionInfo?.asid === session.asid ? sessionInfo : session,
        agentFeaturesFor(discoveredAgents, session.agent_id),
        capabilities
      ),
    [sessionInfo, discoveredAgents, capabilities]
  );

  // Content search asks the computer this sheet lists, through its own record.
  const connected = useGatewayConnectionStore((state) => state.record);
  const searchRecord =
    connected &&
    connected.serverId === serverId &&
    capabilities?.includes(SESSION_SEARCH_CAPABILITY)
      ? connected
      : undefined;
  const contentSearch = useMemo(
    () => (searchRecord ? { record: searchRecord, agentId: agentId ?? undefined } : undefined),
    [searchRecord, agentId]
  );

  const features = discoveredAgents?.find((agent) => agent.id === agentId)?.features;
  const paginated = supportsAgentSessionPages(capabilities, features, agentId);
  const readSupport = useLatestReader({ capabilities, features });
  const [search, setSearch] = useState('');
  const [directory, setDirectory] = useState(activeDirectory);
  const queryKey = JSON.stringify([
    serverId,
    sessionId,
    agentId,
    paginated,
    paginated ? search.trim() : '',
    paginated ? directory : '',
  ]);
  const [result, setResult] = useState<{ key: string; page: SessionPagesState }>({
    key: queryKey,
    page: EMPTY_PAGE,
  });
  const loaderRef = useRef<ReturnType<typeof createSessionPageLoader> | null>(null);
  useEffect(() => {
    const support = readSupport();
    const loader = createSessionPageLoader(
      (cursor, signal) =>
        listAgentSessionPage(
          sessionId || undefined,
          {
            roots: true,
            limit: paginated ? 50 : HOST_SESSION_LIMIT,
            order: 'desc',
            ...(agentId ? { agentId } : {}),
            ...(paginated && directory ? { directory } : {}),
            ...(paginated && search.trim() ? { search: search.trim() } : {}),
            ...(cursor ? { cursor } : {}),
          },
          { serverId: serverId ?? '', ...support, signal }
        ),
      (page) => setResult({ key: queryKey, page })
    );
    loaderRef.current = loader;
    setResult({ key: queryKey, page: EMPTY_PAGE });
    // Debounce provider search; changing scope disposes and aborts the previous owner.
    const timer = setTimeout(
      () => {
        void loader.load();
      },
      paginated && search.trim() ? 250 : 0
    );
    return () => {
      clearTimeout(timer);
      loader.dispose();
    };
  }, [serverId, sessionId, agentId, paginated, search, directory, queryKey, readSupport]);
  const page = result.key === queryKey ? result.page : EMPTY_PAGE;
  const loadMore = useStableHandler(() => {
    void loaderRef.current?.load();
  });
  const updateHostSessions = useStableHandler(
    (update: (rows: readonly AgentSessionInfo[]) => readonly AgentSessionInfo[]) => {
      loaderRef.current?.updateSessions(update);
    }
  );
  const merged = useMemo(() => {
    if (paginated) {
      return mergeSessionPageTree(page.sessions, sessions, childrenByParent);
    }
    const others = page.sessions.filter(
      (session) => !activeDirectory || session.directory !== activeDirectory
    );
    return [...sessions, ...others];
  }, [activeDirectory, page.sessions, paginated, sessions, childrenByParent]);

  return (
    <AgentSessionsSheet
      sessions={merged}
      limited={!paginated && page.sessions.length >= HOST_SESSION_LIMIT}
      remoteSearch={paginated}
      preserveOrder={paginated}
      loading={page.loading}
      loadFailed={page.failed}
      hasMore={page.nextCursor !== null}
      onLoadMore={loadMore}
      onSearchQueryChange={paginated ? setSearch : undefined}
      onDirectoryFilterChange={paginated ? setDirectory : undefined}
      activeAsid={activeAsid}
      knownProjects={knownProjects}
      activeDirectory={activeDirectory}
      activeProject={activeProject}
      models={models}
      onSelectSession={actions.selectSession}
      contentSearch={contentSearch}
      onOpenSearchHit={(hit) => {
        useSessionReveal.getState().request({
          serverId: hit.serverId,
          asid: hit.asid,
          itemId: hit.itemId,
          messageId: hit.messageId,
        });
        actions.selectSession(hit.asid);
      }}
      onCreateNewSession={actions.createSession}
      // The host-wide rows are this route's own copy, so what the reader does
      // to one has to land on the copy too: a deleted session from another
      // project stayed on screen until the sheet was reopened, because only
      // the workbench's list heard about it.
      canMutateSession={canMutateSession}
      onForkSession={actions.forkSession}
      canRestoreDraft={(session) =>
        !!serverId &&
        !!readDraft({ serverId, agentId: session.agent_id, asid: session.asid }).recovery
      }
      onRestoreDraft={(session) => {
        if (!serverId) return;
        recoverDraft({ serverId, agentId: session.agent_id, asid: session.asid });
        actions.selectSession(session.asid);
      }}
      onRenameSession={(asid, title) => {
        const session = merged.find((row) => row.asid === asid);
        if (!session || !canMutateSession('rename', session)) return;
        updateHostSessions((rows) =>
          rows.map((row) => (row.asid === asid ? { ...row, title } : row))
        );
        actions.renameSession(asid, title, session);
      }}
      onDeleteSession={async (asid) => {
        const session = merged.find((row) => row.asid === asid);
        if (!session || !canMutateSession('delete', session)) return null;
        const refusal = await actions.deleteSession(asid, session);
        // Only once the gateway agreed; a refused row stays where it was.
        // The session and everything under it: OpenCode removes the children.
        if (refusal === null)
          updateHostSessions((rows) =>
            rows.filter((row) => row.asid !== asid && row.parent_id !== asid)
          );
        return refusal;
      }}
      // Replaces rather than stacks: two form sheets deep is two grabbers and
      // one question, and the reader asked to go from this list to that one.
      onMoveSession={() => router.replace('/agent-worktree')}
      canMoveSession={canMoveSession}
      onOpenProjects={() => router.replace({ pathname: '/agent-workspace', params: { sessionId } })}
      onClose={() => router.back()}
    />
  );
}
