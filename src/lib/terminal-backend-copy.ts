import { t } from '@lingui/core/macro';

/**
 * What to tell someone whose terminal backend is not running, in their own
 * language: why the terminal cannot open, and what to do on the computer the
 * gateway runs on. One place, so the workspace's unavailable state and Home's
 * "New terminal" notice say the same thing.
 */
export type TerminalBackendCopy = {
  reason: string;
  hint: string;
  /** A command that starts the backend, when there is one worth showing. */
  command?: string;
};

/** The Gateway's built-in terminal backend: started and kept running by the Gateway itself. */
const BUILT_IN_TERMINAL_KIND = 'herdr-core';

/**
 * A terminal backend as the reader knows it. The built-in backend's wire kind
 * is internal; to the reader it is simply the terminal. Older backends keep
 * their own names, which the reader installed and started themselves.
 */
export function terminalBackendName(kind: string): string {
  if (kind === BUILT_IN_TERMINAL_KIND) return t`Terminal`;
  if (kind === 'herdr') return 'Herdr';
  return kind;
}

/** A terminal session's name for the reader: never the internal backend kind. */
export function terminalSessionLabel(label: string, kind: string): string {
  return label === kind || label === BUILT_IN_TERMINAL_KIND ? terminalBackendName(kind) : label;
}

/** Starts a detached tmux server with one session: the smallest thing that works. */
export const TMUX_START_COMMAND = 'tmux new-session -d';

export function terminalBackendCopy(backend: string): TerminalBackendCopy {
  if (backend === 'tmux') {
    return {
      reason: t`Muqun Gateway is running, but it cannot reach a tmux server on its computer`,
      hint: t`Start one there, then tap Retry:`,
      command: TMUX_START_COMMAND,
    };
  }
  if (backend === 'herdr') {
    return {
      reason: t`Muqun Gateway is running, but it cannot reach Herdr on its computer`,
      hint: t`Start Herdr there, then tap Retry`,
    };
  }
  if (backend === BUILT_IN_TERMINAL_KIND) {
    // Muqun Gateway starts and restarts its own terminal; there is nothing for
    // the reader to start.
    return {
      reason: t`Muqun Gateway is running, but its terminal is not responding yet`,
      hint: t`Wait a moment, then tap Retry`,
    };
  }
  return {
    reason: t`Muqun Gateway is running, but it cannot reach the ${backend} backend on its computer`,
    hint: t`Start it there, then tap Retry`,
  };
}
