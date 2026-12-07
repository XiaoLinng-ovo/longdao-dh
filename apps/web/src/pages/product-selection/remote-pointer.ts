import type { BuyinBrowserLoginCommand } from '../../features/workspace/types';

type PointerCommand = Extract<BuyinBrowserLoginCommand, { type: 'pointer' }>;
type Point = { x: number; y: number };

export function remotePoint(box: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, width: number, height: number, clientX: number, clientY: number, clamp = false): Point | undefined {
  const scale = Math.min(box.width / width, box.height / height);
  if (!Number.isFinite(scale) || scale <= 0) return;
  const x = (clientX - box.left - (box.width - width * scale) / 2) / scale;
  const y = (clientY - box.top - (box.height - height * scale) / 2) / scale;
  if (!clamp && (x < 0 || y < 0 || x >= width || y >= height)) return;
  return { x: Math.min(width - 1, Math.max(0, x)), y: Math.min(height - 1, Math.max(0, y)) };
}

// One in-flight input preserves order; only unsent consecutive moves may merge.
export function createPointerRelay(send: (command: PointerCommand) => Promise<void>) {
  const queue: PointerCommand[] = [];
  let running = false;
  let active: Point | undefined;
  const drain = async () => {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        if (queue[0].phase === 'move') await new Promise(resolve => setTimeout(resolve, 40));
        await send(queue.shift()!);
      }
    } catch {
      queue.length = 0;
      active = undefined;
      try { await send({ type: 'pointer', phase: 'cancel', x: 0, y: 0 }); } catch { /* The driver also releases abandoned input. */ }
    } finally {
      running = false;
      if (queue.length) void drain();
    }
  };
  const push = (command: PointerCommand) => {
    if (command.phase === 'move' && queue.at(-1)?.phase === 'move') queue[queue.length - 1] = command;
    else queue.push(command);
    void drain();
  };
  return {
    input(phase: 'down' | 'move' | 'up', point: Point) {
      if (phase !== 'down' && !active) return;
      active = phase === 'up' ? undefined : point;
      push({ type: 'pointer', phase, ...point });
    },
    cancel() {
      if (!active) return;
      const point = active;
      active = undefined;
      for (let index = queue.length - 1; index >= 0; index--) if (queue[index].phase === 'move') queue.splice(index, 1);
      push({ type: 'pointer', phase: 'cancel', ...point });
    },
  };
}
