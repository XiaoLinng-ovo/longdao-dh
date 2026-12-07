import { expect, it, vi } from 'vitest';
import { createPointerRelay, remotePoint } from './remote-pointer';

it('maps contained image pixels, rejects letterboxing and clamps captured movement', () => {
  const box = { left: 10, top: 20, width: 720, height: 600 };
  expect(remotePoint(box, 1440, 900, 370, 320)).toEqual({ x: 720, y: 450 });
  expect(remotePoint(box, 1440, 900, 100, 30)).toBeUndefined();
  expect(remotePoint(box, 1440, 900, 900, 900, true)).toEqual({ x: 1439, y: 899 });
  expect(remotePoint({ ...box, width: 0 }, 1440, 900, 10, 20)).toBeUndefined();
});

it('sends down immediately, coalesces queued moves and never loses up', async () => {
  const calls: string[] = [];
  let release!: () => void;
  const relay = createPointerRelay(async command => {
    calls.push(command.phase + ':' + command.x);
    if (command.phase === 'down') await new Promise<void>(resolve => { release = resolve; });
  });
  relay.input('down', { x: 10, y: 20 });
  expect(calls).toEqual(['down:10']);
  relay.input('move', { x: 20, y: 20 });
  relay.input('move', { x: 30, y: 20 });
  relay.input('up', { x: 40, y: 20 });
  release();
  await vi.waitFor(() => expect(calls).toEqual(['down:10', 'move:30', 'up:40']));
});

it('releases on cancellation and attempts release when transport fails', async () => {
  const send = vi.fn().mockResolvedValue(undefined);
  const relay = createPointerRelay(send);
  relay.input('down', { x: 10, y: 20 });
  relay.cancel();
  relay.cancel();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1][0].phase).toBe('cancel');
  const broken = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  createPointerRelay(broken).input('down', { x: 1, y: 2 });
  await vi.waitFor(() => expect(broken).toHaveBeenCalledTimes(2));
  expect(broken.mock.calls[1][0].phase).toBe('cancel');
});
