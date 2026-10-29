import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import sharp from 'sharp';
import { extractVideoFrames } from '../apps/server/src/infrastructure/video-frames.ts';
import { generationJobId } from '../apps/server/src/infrastructure/jobs/generation.ts';
import { buildGenerationPrompt } from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';

export function syntheticVideo() {
  return execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    'color=c=red:s=320x240:r=10:d=2', '-vf', 'drawbox=x=0:y=120:w=320:h=120:color=blue:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'],
  { maxBuffer: 4 * 1024 * 1024, windowsHide: true, timeout: 15000 });
}

test('generation job IDs are stable, attempt-specific and BullMQ-compatible', () => {
  assert.equal(generationJobId('task-a'), 'generation-task-task-a-attempt-0');
  assert.equal(generationJobId('task-a', 2), 'generation-task-task-a-attempt-2');
  assert.equal(generationJobId('task-a', 2).includes(':'), false);
});

test('real local video bytes decode into four chronological, bounded JPEG frames', { timeout: 30000 }, async () => {
  const result = await extractVideoFrames(syntheticVideo());
  assert.equal(result.frames.length, 4);
  assert.equal(result.width, 320);
  assert.equal(result.height, 240);
  for (const [index, frame] of result.frames.entries()) {
    assert.ok(frame.buffer.length > 100 && frame.buffer.length < 2 * 1024 * 1024);
    assert.equal((await sharp(frame.buffer).metadata()).format, 'jpeg');
    assert.ok(index === 0 || frame.timestampSeconds > result.frames[index - 1].timestampSeconds);
  }
  await assert.rejects(() => extractVideoFrames(Buffer.from('not a video')), /解码|抽帧/);
  await assert.rejects(() => extractVideoFrames(Buffer.alloc(0)), /为空/);
  await assert.rejects(() => extractVideoFrames(Buffer.from('#EXTM3U\nfile:///private/secret')), /解码|抽帧/);
});

test('vision prompt requires actual frames and prevents audio or unsampled scene claims', () => {
  const prompt = buildGenerationPrompt({ taskType: 'frame-analysis', parameters: {
    analysisBasis: 'video-frames', analysisEvidence: { analysisBasis: 'video-frames' }, visualFrames: [{ dataUrl: 'data:image/jpeg;base64,AA==' }],
  } });
  assert.match(prompt.systemPrompt, /真实图片/);
  assert.match(prompt.systemPrompt, /未提供音频/);
  assert.match(prompt.userPrompt, /"visualInputAvailable": true/);
});

test('visual inputs use image_url content, never disappear behind custom messages, and text stays text', async () => {
  const originalFetch = globalThis.fetch;
  const requests: any[] = [];
  globalThis.fetch = (async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"scene":"red"}' } }] }));
  }) as typeof fetch;
  try {
    const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'vision', maxRetries: 0 });
    const input = { workspaceId: 'w', taskId: 't', taskType: 'frame-analysis', provider: 'openai-compatible', model: 'vision', inputReferences: {} };
    await provider.generate({ ...input, parameters: { systemPrompt: 'Observe frames', userPrompt: 'Inspect',
      messages: [{ role: 'user', content: 'Must not hide frames' }],
      visualFrames: [{ timestampSeconds: 1, dataUrl: 'data:image/jpeg;base64,AA==' }] } });
    assert.equal(requests[0].messages[1].content[2].type, 'image_url');
    assert.equal(requests[0].messages[1].content[2].image_url.url, 'data:image/jpeg;base64,AA==');
    await provider.generate({ ...input, parameters: { userPrompt: 'Text only' } });
    assert.equal(requests[1].messages[1].content, 'Text only');
  } finally { globalThis.fetch = originalFetch; }
});
