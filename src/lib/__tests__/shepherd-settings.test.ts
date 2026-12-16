import { describe, expect, test } from 'bun:test';
import {
  readShepherdSettings,
  saveShepherdSettings,
  type ShepherdSettings,
} from '../shepherd-settings';

const settings: ShepherdSettings = {
  rev: 7,
  enabled: true,
  shepherd_pool: [{ agent: 'codex', model: 'openai/reviewer', variant: 'high' }],
  agent_pool: [{ agent: 'opencode', model: 'opencode-go/worker', variant: 'max', machine: 'mini' }],
};

describe('computer orchestration settings', () => {
  test('writes the read revision and full provider identity, preserving remote Bot placement', async () => {
    const requests: { path: string; init?: RequestInit }[] = [];
    const request = async (path: string, init?: RequestInit) => {
      requests.push({ path, init });
      if (path === '/health')
        return Response.json({ capabilities: ['agent_orchestration_settings_v1'] });
      return Response.json(init?.method === 'PUT' ? { ...settings, rev: 8 } : settings);
    };
    const loaded = await readShepherdSettings(request);
    const saved = await saveShepherdSettings(request, loaded);
    expect(saved.rev).toBe(8);
    expect(JSON.parse(requests[2].init!.body as string)).toEqual({
      base_rev: 7,
      enabled: true,
      shepherd_pool: settings.shepherd_pool,
      agent_pool: settings.agent_pool,
    });
  });

  test('a conflict never retries with the newer revision or erases the local draft', async () => {
    let writes = 0;
    const draft = structuredClone(settings);
    await expect(
      saveShepherdSettings(async () => {
        writes += 1;
        return Response.json({ ...settings, rev: 8, agent_pool: [] }, { status: 409 });
      }, draft)
    ).rejects.toThrow('conflict');
    expect(writes).toBe(1);
    expect(draft).toEqual(settings);
  });

  test('an older Gateway is explained without calling an unsupported settings route', async () => {
    const paths: string[] = [];
    await expect(
      readShepherdSettings(async (path) => {
        paths.push(path);
        return Response.json({ capabilities: [] });
      })
    ).rejects.toThrow('unsupported');
    expect(paths).toEqual(['/health']);
  });

  test('an ambiguous save is sent only once', async () => {
    let writes = 0;
    await expect(
      saveShepherdSettings(async () => {
        writes += 1;
        throw new Error('connection lost after write');
      }, settings)
    ).rejects.toThrow('connection lost');
    expect(writes).toBe(1);
  });
});
