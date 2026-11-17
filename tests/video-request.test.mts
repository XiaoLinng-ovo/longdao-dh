import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { validateSeedanceReference, videoRequestSpec } from '../apps/server/src/infrastructure/ai-providers/video-request.ts';

test('known Seedance gateway maps supported sizes to matching resolution and ratio', () => {
  const config = { model: 'seedance-2.0-mini', baseUrl: 'https://ai.longdaoec.com/v1', size: '720x1280' };
  assert.deepEqual(videoRequestSpec(config), { resolution: '720p', ratio: '9:16', operation: 'image-to-video', generateAudio: false });
  assert.deepEqual(videoRequestSpec({ ...config, size: '1280x720' }), { resolution: '720p', ratio: '16:9', operation: 'image-to-video', generateAudio: false });
  for (const model of ['seedance-2.0', 'seedance-2.5']) assert.ok(videoRequestSpec({ ...config, model }));
  assert.throws(() => videoRequestSpec({ ...config, size: '1024x1024' }), /supported 720p/);
});

test('gateway-specific parameters never leak to other providers or models', () => {
  const config = { model: 'seedance-2.0-mini', baseUrl: 'https://ai.longdaoec.com', size: '720x1280' };
  for (const baseUrl of ['https://another.example', 'https://ai.longdaoec.com.evil.example', 'http://ai.longdaoec.com', 'https://ai.longdaoec.com:444', 'invalid-url']) {
    assert.equal(videoRequestSpec({ ...config, baseUrl }), null);
  }
  assert.equal(videoRequestSpec({ ...config, model: 'sora-2' }), null);
});

test('Seedance references must be a PNG under 10 MiB with each dimension at most 4096', async () => {
  const image = sharp({ create: { width: 8, height: 8, channels: 3, background: 'white' } });
  await assert.doesNotReject(() => image.png().toBuffer().then(validateSeedanceReference));
  await assert.rejects(() => image.jpeg().toBuffer().then(validateSeedanceReference), /PNG/);
  for (const [width, height] of [[4097, 1], [1, 4097]]) {
    await assert.rejects(() => sharp({ create: { width, height, channels: 3, background: 'white' } }).png().toBuffer().then(validateSeedanceReference), /4096/);
  }
  await assert.rejects(() => validateSeedanceReference(Buffer.alloc(10 * 1024 * 1024 + 1)), /10 MiB/);
});
