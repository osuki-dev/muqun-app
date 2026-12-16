/** Global defaults belong to a computer; a run's independent pools take precedence. */
export interface ShepherdMember {
  agent: string;
  model?: string;
  variant?: string;
  machine?: string;
}

export interface ShepherdSettings {
  rev: number;
  enabled: boolean;
  shepherd_pool: ShepherdMember[];
  agent_pool: ShepherdMember[];
}

export type ShepherdRequest = (path: string, init?: RequestInit) => Promise<Response>;

export class ShepherdSettingsError extends Error {
  constructor(public readonly kind: 'unsupported' | 'conflict' | 'request' | 'invalid') {
    super(kind);
  }
}

function settingsBody(value: unknown): ShepherdSettings {
  if (!value || typeof value !== 'object') throw new ShepherdSettingsError('invalid');
  const row = value as Record<string, unknown>;
  const pool = (entries: unknown): ShepherdMember[] => {
    if (!Array.isArray(entries) || entries.length > 12) throw new ShepherdSettingsError('invalid');
    return entries.map((entry: unknown) => {
      if (!entry || typeof entry !== 'object') throw new ShepherdSettingsError('invalid');
      const item = entry as Record<string, unknown>;
      if (typeof item.agent !== 'string' || !item.agent.trim())
        throw new ShepherdSettingsError('invalid');
      const next: ShepherdMember = { agent: item.agent };
      for (const key of ['model', 'variant', 'machine'] as const) {
        if (item[key] === undefined || item[key] === null) continue;
        if (typeof item[key] !== 'string' || !item[key].trim())
          throw new ShepherdSettingsError('invalid');
        next[key] = item[key];
      }
      return next;
    });
  };
  if (!Number.isSafeInteger(row.rev) || (row.rev as number) < 0 || typeof row.enabled !== 'boolean')
    throw new ShepherdSettingsError('invalid');
  return {
    rev: row.rev as number,
    enabled: row.enabled,
    shepherd_pool: pool(row.shepherd_pool),
    agent_pool: pool(row.agent_pool),
  };
}

export async function readShepherdSettings(request: ShepherdRequest): Promise<ShepherdSettings> {
  const health = await request('/health');
  if (!health.ok) throw new ShepherdSettingsError('request');
  const body = await health.json();
  if (
    !Array.isArray(body?.capabilities) ||
    !body.capabilities.includes('agent_orchestration_settings_v1')
  )
    throw new ShepherdSettingsError('unsupported');
  const response = await request('/api/orchestrations/settings');
  if (!response.ok) throw new ShepherdSettingsError('request');
  return settingsBody(await response.json());
}

/** One revision-checked write. Never retry a timed-out or conflicting save automatically. */
export async function saveShepherdSettings(
  request: ShepherdRequest,
  draft: ShepherdSettings
): Promise<ShepherdSettings> {
  const { rev, ...settings } = settingsBody(draft);
  const response = await request('/api/orchestrations/settings', {
    method: 'PUT',
    body: JSON.stringify({ base_rev: rev, ...settings }),
  });
  if (response.status === 409) throw new ShepherdSettingsError('conflict');
  if (!response.ok) throw new ShepherdSettingsError('request');
  return settingsBody(await response.json());
}
