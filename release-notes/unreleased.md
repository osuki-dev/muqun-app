# Unreleased

- Group Home sessions by project in the Editorial and Classic layouts. Expand a main session's Bot count to see its children, Agent icons, and statuses; show 20 children before More. The Stage layout is unchanged. Project roots and historical Bot counts require a Gateway with `home_session_groups_v1`.
- Move agent permissions to Settings → Agents for each online paired computer. Gateway owns the global preference per agent and defaults to Auto-approve. Remove the per-session YOLO controls; workflow modes and explicit agent questions remain available. Permission settings require `agent_global_permissions_v1`. No native update is required.

- Task update cards show the originating Agent icon when Gateway supplies a local session target. Tap the icon to open that session; the report header separately expands the full Markdown details. Older notices keep their existing display. No native update is required.

- Group Home terminal commands under a collapsed, expandable count so builds do not crowd out agent work. Orchestration settings use Agent icons, compact model rows with visible provider names, and accessible icon controls for ordering and removal. The orchestration computer picker lists online computers and refreshes their connection status while open. Existing pairings and saved model choices are preserved.

- Home Tasks shows only queued, starting, and running work. Waiting, paused, failed, cancelled, and completed tasks remain in Tasks history. Running children remain visible when a parent is hidden. Gateway filters before limiting the feed; App also handles older servers and cached rows. No native or dependency upgrade is required.

- Add Settings → Orchestration for each paired computer's global Lead and Bot model pools. Reuse the provider-aware model picker, support candidate ordering, preserve remote Bot assignments, and revision-check saves. Independent session pools take precedence; older Gateways show an upgrade explanation.
- Show up to 20 sessions and tasks on Home, with the full-list link only when more entries exist. Opening a session or choosing Reply from Home closes its action menu.

- Drafts reconcile quietly across devices without merge prompts. New typing survives late sync replies; the displaced draft is kept locally and can be restored from the session menu. Saves remain debounced, failed sends retain their content, and unchanged drafts do not trigger writes.

- Keep the Android video playback surface stable during initialization so uploaded videos do not fail with a released-surface error.

- Remove stale standalone Bot entries from Home when Gateway reports their Lead relationship, including the live computer overview and ordinary refresh paths. Conversations remain accessible under their Lead; no session data is deleted.

- Tool group disclosure and the failed-call shortcut use separate touch and accessibility targets, preventing an iOS group tap from unexpectedly opening a failed call.

- Align the branch selector with the four Git action buttons at the same control height.
- Save drafts quietly, debounce Gateway writes after typing, and avoid rewriting unchanged local data. Flush once when leaving a conversation or moving the App to the background.

- Show marked Gateway task results as folded system notices, with Markdown details on expansion. The Lead receives the result immediately, independently of whether the notice is expanded.

- Keep unsent session text and attachments when navigating or restarting the App.
  Compatible Gateways synchronize uploaded attachments and text with Desktop
  through `agent_session_draft_attachments_v1`.
  Offline edits remain local; concurrent changes preserve a recovery copy without
  interrupting typing. Pending uploads stay on their original device and resume when reopened.
- Group delegated Bots beneath their Lead in recent sessions. Open the Bot list
  from the existing session chip above the composer, including cross-provider
  task sessions, without an extra top-bar entrance.
- Simplify Changes: one branch selector and four actions for Pull, Push, Commit,
  and Commit & Push. Remove Fetch and the duplicate branch/scope controls. Refresh
  rereads repository state without fetching. Add confirmed Discard all for the
  complete, currently listed changes; partial failures refresh the remaining list.

Older Gateways retain existing session and Git endpoints. Shared drafts require
a Gateway advertising the new capability; otherwise drafts stay on this device.
