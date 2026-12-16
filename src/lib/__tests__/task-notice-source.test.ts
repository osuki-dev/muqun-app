import { describe, expect, test } from 'bun:test';
import { splitTaskNoticeSource } from '../task-notice-source';

describe('task notice source contract', () => {
  test('links remain available in Hermes without a global TextEncoder', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'TextEncoder');
    Reflect.deleteProperty(globalThis, 'TextEncoder');
    try {
      const source = { task_id: 't_1', agent_id: 'claude', asid: 'session-1' };
      expect(
        splitTaskNoticeSource(`<!-- muqun-task-source ${JSON.stringify(source)} -->\n\nReport`)
      ).toEqual({ source, text: 'Report' });
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'TextEncoder', descriptor);
    }
  });
  test('preserves the complete report and exposes a session target separately', () => {
    const source = { task_id: 't_1', agent_id: 'codex', asid: 'session-1' };
    const text = 'The task finished:\n\n## Verification\n- Passed\n- Details retained';
    expect(
      splitTaskNoticeSource(`<!-- muqun-task-source ${JSON.stringify(source)} -->\n\n${text}`)
    ).toEqual({ source, text });
    expect(splitTaskNoticeSource(text)).toEqual({ source: null, text });
  });
  test('invalid metadata cannot create a session target or hide the report', () => {
    for (const meta of [
      'broken',
      '{}',
      '{"task_id":"t","agent_id":"codex","asid":""}',
      JSON.stringify({ task_id: 't', agent_id: 'codex', asid: 'bad\nidentifier' }),
    ]) {
      expect(splitTaskNoticeSource(`<!-- muqun-task-source ${meta} -->\n\nReport`)).toEqual({
        source: null,
        text: 'Report',
      });
    }
  });
});
