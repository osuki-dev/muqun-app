import { utf8Bytes } from './multipart';

export type TaskNoticeSource = { task_id: string; agent_id: string; asid: string };

// Presentation metadata, never an authorization or an external URL.
export function splitTaskNoticeSource(body: string): {
  source: TaskNoticeSource | null;
  text: string;
} {
  const prefix = '<!-- muqun-task-source ';
  if (!body.startsWith(prefix)) return { source: null, text: body };
  const end = body.indexOf(' -->\n\n', prefix.length);
  if (end < 0) return { source: null, text: body };
  const text = body.slice(end + 6);
  try {
    const value: unknown = JSON.parse(body.slice(prefix.length, end));
    if (value && typeof value === 'object') {
      const v = value as Record<string, unknown>;
      const valid = (item: unknown): item is string =>
        typeof item === 'string' &&
        item.length > 0 &&
        utf8Bytes(item).length <= 512 &&
        !/[\u0000-\u001f\u007f-\u009f<>]/u.test(item);
      if (valid(v.task_id) && valid(v.agent_id) && valid(v.asid)) {
        return { source: { task_id: v.task_id, agent_id: v.agent_id, asid: v.asid }, text };
      }
    }
  } catch {
    /* Invalid metadata cannot create a session link. */
  }
  return { source: null, text };
}
