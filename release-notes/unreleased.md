# Unreleased

- Tool group disclosure and the failed-call shortcut use separate touch and accessibility targets, preventing an iOS group tap from unexpectedly opening a failed call.

- Align the branch selector with the four Git action buttons at the same control height.
- Save drafts quietly, debounce Gateway writes after typing, and avoid rewriting unchanged local data. Flush once when leaving a conversation or moving the App to the background; keep conflict choices available.

- Show marked Gateway task results as folded system notices, with Markdown details on expansion. The Lead receives the result immediately, independently of whether the notice is expanded.

- Keep unsent session text and attachments when navigating or restarting the App.
  Compatible Gateways synchronize uploaded attachments and text with Desktop
  through `agent_session_draft_attachments_v1`.
  Offline edits remain local; concurrent changes preserve both versions for a
  choice. Pending uploads stay on their original device and resume when reopened.
- Group delegated Bots beneath their Lead in recent sessions. Open the Bot list
  from the existing session chip above the composer, including cross-provider
  task sessions, without an extra top-bar entrance.
- Simplify Changes: one branch selector and four actions for Pull, Push, Commit,
  and Commit & Push. Remove Fetch and the duplicate branch/scope controls. Refresh
  rereads repository state without fetching. Add confirmed Discard all for the
  complete, currently listed changes; partial failures refresh the remaining list.

Older Gateways retain existing session and Git endpoints. Shared drafts require
a Gateway advertising the new capability; otherwise drafts stay on this device.
