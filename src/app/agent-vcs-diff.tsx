import { useLocalSearchParams } from 'expo-router';

import { AgentVcsDiffSheet } from '@/components/agent-vcs-diff-sheet';
import { useAgentFeatures } from '@/hooks/use-agent-features';
import { gatewaySupportsVcsFiles } from '@/lib/agent-protocol';
import { gatewaySupportsVcsGitOps } from '@/lib/agent-vcs-ops';
import { changesSessionDirectory } from '@/lib/changes-worktree-context';
import { demoAgentChangesFixture } from '@/lib/demo-agent-changes';
import { isDemoActive } from '@/lib/demo-gateway';
import { useAgentSheetBridge } from '@/stores/agent-sheet-bridge';
import { useServerCapabilities } from '@/stores/server-capabilities';

/**
 * The agent's working-tree diff route: which session, plus an optional file to
 * open and land on. The patch is fetched by the sheet, the way `git-diff`
 * fetches its own.
 */
export default function AgentVcsDiffScreen() {
  const params = useLocalSearchParams<{ sessionId?: string; asid?: string; path?: string }>();
  const bridgeSessionId = useAgentSheetBridge((state) => state.sessionId);
  const bridgeAsid = useAgentSheetBridge((state) => state.activeAsid);
  const serverId = useAgentSheetBridge((state) => state.serverId);
  const agentId = useAgentSheetBridge((state) => state.agentId);
  const selectedModel = useAgentSheetBridge((state) => state.selectedModel);
  const worktreeRevision = useAgentSheetBridge((state) => state.worktreeRevision);
  const features = useAgentFeatures(serverId, agentId);
  // What `/health` last said this gateway can do: lazy per-file patches and
  // discard (`agent_vcs_files`), Git workbench write ops (`vcs_git_ops_v1`),
  // or the one `…/vcs/diff` answer every gateway has.
  const capabilities = useServerCapabilities((state) =>
    serverId ? state.byServer[serverId] : undefined
  );
  const filesApi = gatewaySupportsVcsFiles(capabilities);
  const gitOpsSupported = gatewaySupportsVcsGitOps(capabilities);

  const sessionId = params.sessionId || bridgeSessionId;
  const asid = params.asid || bridgeAsid;
  const directory = useAgentSheetBridge((state) =>
    changesSessionDirectory(sessionId, asid ?? '', state)
  );
  const demoFixture = isDemoActive() ? demoAgentChangesFixture(sessionId, asid ?? '') : undefined;

  // A session is what this sheet is about; without one there is no diff to
  // fetch and the sheet renders its own empty state rather than throwing.
  return (
    <AgentVcsDiffSheet
      sessionId={sessionId}
      asid={asid ?? ''}
      targetPath={params.path}
      filesApi={demoFixture ? false : filesApi}
      gitOpsSupported={demoFixture ? false : gitOpsSupported}
      capabilities={capabilities}
      agentId={agentId}
      selectedModel={selectedModel}
      directory={demoFixture?.directory ?? directory}
      worktreesSupported={demoFixture ? true : features.worktrees}
      worktreeRevision={worktreeRevision}
      demoFixture={demoFixture}
    />
  );
}
