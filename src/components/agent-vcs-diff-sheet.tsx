import { memo, useEffect, useMemo, useState } from 'react';

import type { ChangesGitOpsConfig } from '@/components/changes-git-actions';
import { ChangesSheet } from '@/components/changes-sheet';
import { getActiveLocale } from '@/i18n/active-locale';
import {
  createAgentSession,
  deleteAgentSession,
  discardAgentVcsFile,
  getAgentCatalog,
  getAgentSessionSnapshot,
  getAgentVcsDiff,
  getAgentVcsFile,
  getAgentVcsFiles,
  listAgentWorktrees,
  readJson,
  replyAgentPermission,
  sendAgentPrompt,
  switchAgentModel,
  writeJson,
} from '@/lib/agent-session';
import {
  createAgentVcsOpsClient,
  executeAgentVcsCommit,
  type EphemeralCommitDriver,
  type VcsGitOpsTransport,
} from '@/lib/agent-vcs-ops';
import { agentChangesApi, type AgentChangesClient } from '@/lib/changes-api';
import type { ModelRef, WorktreeDirectory } from '@/lib/agent-protocol';
import { changesWorktreeContext } from '@/lib/changes-worktree-context';
import type { DemoAgentChangesFixture } from '@/lib/demo-agent-changes';
import { DIFF_CONTEXT_LINES } from '@/lib/git-diff';

/**
 * What the agent changed on disk: the one Changes sheet (`changes-sheet.tsx`),
 * asked of the agent session's routes.
 *
 * With `agent_vcs_files`, `…/vcs/files` lists the files and a file's patch is
 * fetched when it is opened, and one file's uncommitted changes can be
 * discarded. Without it -- or when that route gives no usable answer --
 * `…/vcs/diff` answers every patch at once, drawn as the same tree.
 *
 * When the gateway also advertises `vcs_git_ops_v1`, the sheet gains branch
 * switching, Fetch/Pull/Push sync, file stage/unstage, and 1-click Commit /
 * Commit & Push (with background ephemeral-session AI message generation when
 * the message field is left blank).
 */
export interface AgentVcsDiffSheetProps {
  sessionId: string;
  asid: string;
  targetPath?: string;
  /** The gateway advertised `agent_vcs_files`. */
  filesApi: boolean;
  /** The gateway advertised `vcs_git_ops_v1`. */
  gitOpsSupported?: boolean;
  /** The gateway's advertised capabilities, forwarded to typed clients and snapshot reads. */
  capabilities?: readonly string[];
  agentId?: string;
  selectedModel?: ModelRef;
  directory?: string;
  worktreesSupported?: boolean;
  worktreeRevision?: number;
  /** Reserved offline native QA fixture, supplied only by the demo-gated route. */
  demoFixture?: DemoAgentChangesFixture;
}

const AGENT_CLIENT: AgentChangesClient = {
  files: getAgentVcsFiles,
  file: getAgentVcsFile,
  discard: discardAgentVcsFile,
  diff: getAgentVcsDiff,
};

const VCS_OPS_TRANSPORT: VcsGitOpsTransport = {
  readJson,
  writeJson,
};

export const AgentVcsDiffSheet = memo(function AgentVcsDiffSheet({
  sessionId,
  asid,
  targetPath,
  filesApi,
  gitOpsSupported = false,
  capabilities,
  agentId,
  selectedModel,
  directory,
  worktreesSupported = false,
  worktreeRevision = 0,
  demoFixture,
}: AgentVcsDiffSheetProps) {
  const [inventory, setInventory] = useState<
    | {
        sessionId: string;
        asid: string;
        directory: string;
        entries: readonly WorktreeDirectory[];
        revision: number;
      }
    | undefined
  >();
  useEffect(() => {
    if (!directory || !worktreesSupported) return;
    let active = true;
    const read = demoFixture ? demoFixture.listWorktrees : listAgentWorktrees;
    void read(directory)
      .then((listing) => {
        if (active)
          setInventory({
            sessionId,
            asid,
            directory,
            entries: listing.entries,
            revision: worktreeRevision,
          });
      })
      .catch(() => {
        if (active) setInventory(undefined);
      });
    return () => {
      active = false;
    };
  }, [sessionId, asid, directory, worktreesSupported, worktreeRevision, demoFixture]);
  const worktree =
    worktreesSupported && inventory?.sessionId === sessionId && inventory.asid === asid
      ? changesWorktreeContext(directory, inventory, worktreeRevision)
      : undefined;
  const api = useMemo(
    () => agentChangesApi({ sessionId, asid, filesApi }, demoFixture?.client ?? AGENT_CLIENT),
    [asid, filesApi, sessionId, demoFixture]
  );

  const gitOps = useMemo<ChangesGitOpsConfig | undefined>(() => {
    if (!gitOpsSupported || !asid || demoFixture) return undefined;
    const client = createAgentVcsOpsClient(VCS_OPS_TRANSPORT, { capabilities });
    const driver: EphemeralCommitDriver = {
      vcsOps: client,
      getFiles: (targetAsid, mode) => getAgentVcsFiles(sessionId, targetAsid, mode),
      getFilePatch: (targetAsid, path, mode) =>
        getAgentVcsFile(sessionId, targetAsid, { mode, path, context: DIFF_CONTEXT_LINES }),
      getCatalog: (options) => getAgentCatalog(sessionId, undefined, options),
      createSession: (params) => createAgentSession(sessionId, params),
      switchModel: (targetAsid, model) => switchAgentModel(sessionId, targetAsid, model),
      sendPrompt: (targetAsid, text) => sendAgentPrompt(sessionId, targetAsid, { text }),
      getSnapshot: (targetAsid) =>
        getAgentSessionSnapshot(sessionId, targetAsid, { refresh: true, capabilities }),
      replyPermission: (targetAsid, permissionId, decision) =>
        replyAgentPermission(sessionId, targetAsid, permissionId, decision),
      deleteSession: (targetAsid) => deleteAgentSession(targetAsid),
    };
    return {
      loadOverview: (signal) => client.overview(asid, { signal }),
      stage: (input) => client.stage(asid, input),
      unstage: (input) => client.unstage(asid, input),
      checkout: (branch) => client.checkout(asid, { branch }),
      sync: (action) => client.sync(asid, action),
      commit: ({ message, stageAll, push, signal, onPhase }) =>
        executeAgentVcsCommit(
          {
            asid,
            agentId,
            directory,
            model: selectedModel,
            message,
            stageAll,
            push,
            locale: getActiveLocale(),
            signal,
            onPhase,
          },
          driver
        ),
    };
  }, [
    agentId,
    asid,
    capabilities,
    demoFixture,
    directory,
    gitOpsSupported,
    selectedModel,
    sessionId,
  ]);

  return (
    <ChangesSheet
      key={`${sessionId}:${asid}:${directory ?? ''}`}
      testID="agent-vcs-diff-sheet"
      api={api}
      targetPath={targetPath}
      worktree={worktree}
      gitOps={gitOps}
    />
  );
});
