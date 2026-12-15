# Unreleased

- Show marked Gateway task results as folded system notices, with Markdown details on expansion. The Lead receives the result immediately, independently of whether the notice is expanded.

- Keep unsent session text when navigating or restarting the App. Compatible
  Gateways synchronize drafts with Desktop through `agent_session_drafts_v1`.
  Offline edits remain local; concurrent changes preserve both versions for a
  choice. Attachments are not included in draft synchronization.
- Group delegated Bots beneath their Lead in recent sessions. Open the Bot list
  from the existing session chip above the composer, including cross-provider
  task sessions, without an extra top-bar entrance.
- Simplify Changes: one branch selector and four actions for Pull, Push, Commit,
  and Commit & Push. Remove Fetch and the duplicate branch/scope controls. Refresh
  rereads repository state without fetching. Add confirmed Discard all for the
  complete, currently listed changes; partial failures refresh the remaining list.

Older Gateways retain existing session and Git endpoints. Shared drafts require
a Gateway advertising the new capability; otherwise drafts stay on this device.
