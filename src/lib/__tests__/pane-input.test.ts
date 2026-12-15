import { describe, expect, test } from 'bun:test';

import { createPaneInputQueue } from '@/lib/pane-input';
import { foldPaneRead } from '@/terminal/history';
import { parseTerminalSnapshot } from '@/terminal/terminal-core';

describe('createPaneInputQueue', () => {
  test('serializes rapid virtual-keyboard keystrokes per pane in strict FIFO order', async () => {
    const queue = createPaneInputQueue();
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = queue.enqueue('t1', async () => {
      await firstGate;
      order.push('j');
      return 'j';
    });
    const p2 = queue.enqueue('t1', async () => {
      order.push(' ');
      return ' ';
    });
    const p3 = queue.enqueue('t1', async () => {
      order.push('c');
      return 'c';
    });

    // Another pane is never blocked by t1.
    await queue.enqueue('t2', async () => {
      order.push('t2:x');
    });
    expect(order).toEqual(['t2:x']);

    releaseFirst();
    await Promise.all([p1, p2, p3]);
    expect(order).toEqual(['t2:x', 'j', ' ', 'c']);
    queue.dispose();
  });

  test('notifyDelivered triggers immediate refresh and coalesces one echo-settle refresh', async () => {
    const queue = createPaneInputQueue();
    let calls = 0;
    queue.notifyDelivered(() => {
      calls += 1;
    }, 20);
    queue.notifyDelivered(() => {
      calls += 1;
    }, 20);
    expect(calls).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 45));
    expect(calls).toBe(3);
    queue.dispose();
  });
});

describe('Gateway trailing-space snapshots in foldPaneRead + parseTerminalSnapshot', () => {
  test('advances cursor column on every typed space and repositions on left-arrow cursor escape', () => {
    let window = '\x1b[1m\x1b[38;5;6m…/osuki/erp-wanliniu\x1b[0m × ';
    const baseFrame = parseTerminalSnapshot(window, undefined, 80);
    const baseCol = baseFrame.cursor.column;

    // Press space 3 times: every single frame advances cursor.column by 1.
    for (let step = 1; step <= 3; step += 1) {
      const incoming = `\x1b[1m\x1b[38;5;6m…/osuki/erp-wanliniu\x1b[0m × ${' '.repeat(step)}`;
      window = foldPaneRead(window, incoming, 'frame', 240);
      const frame = parseTerminalSnapshot(window, undefined, 80);
      expect(frame.cursor.column).toBe(baseCol + step);
    }

    // Move cursor left into the middle of typed spaces (`ESC[11G`, 1-based col 11 -> 0-based 10).
    const movedLeft = '\x1b[1m\x1b[38;5;6m…/osuki/erp-wanliniu\x1b[0m ×    j   c\x1b[26G';
    window = foldPaneRead(window, movedLeft, 'frame', 240);
    const leftFrame = parseTerminalSnapshot(window, undefined, 80);
    expect(leftFrame.cursor.column).toBe(25);
  });
});
