import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { BuyinBrowserLogins, registerBuyinBrowserLoginRoutes } from '../apps/server/src/modules/buyin-browser-login.ts';

const id = '11111111-1111-4111-8111-111111111111';

test('real login route validation preserves every command field', async () => {
  const app = Fastify();
  const manager = new BuyinBrowserLogins();
  // Observe the validated payload without invoking authentication or an external browser.
  app.addHook('preHandler', async (request, reply) => { return reply.send(request.body); });
  await registerBuyinBrowserLoginRoutes(app, manager, '/api/v1/video-browser-login');
  try {
    for (const command of [
      ...['down', 'move', 'up', 'cancel'].map(phase => ({ type: 'pointer', phase, x: 110.25, y: 400.5 })),
      { type: 'click', x: 110.25, y: 400.5 },
      { type: 'drag', x: 100, y: 400, endX: 500, endY: 400 },
      { type: 'text', text: 'local test' },
      { type: 'refresh' },
    ]) {
      const payload = { id, ...command };
      const response = await app.inject({ method: 'POST', url: '/api/v1/video-browser-login/command', payload });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(response.json(), payload, `${command.type} ${'phase' in command ? command.phase : ''} lost fields during validation`);
    }
    for (const command of [
      { type: 'pointer', phase: 'down', x: 1440, y: 100 },
      { type: 'pointer', phase: 'down', x: 100, y: -1 },
      { type: 'pointer', phase: 'down', x: 100 },
      { type: 'pointer', phase: 'invalid', x: 100, y: 100 },
      { type: 'pointer', phase: 'down', x: 100, y: 100, extra: true },
      { type: 'refresh', x: 100, y: 100 },
      { type: 'text', text: '' },
    ]) {
      const response = await app.inject({ method: 'POST', url: '/api/v1/video-browser-login/command', payload: { id, ...command } });
      assert.equal(response.statusCode, 400, `invalid command accepted: ${JSON.stringify(command)}`);
    }
  } finally { await app.close(); }
});
