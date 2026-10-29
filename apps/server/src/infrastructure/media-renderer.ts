import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import sharp from 'sharp';

export type RenderedMedia = {
  buffer: Buffer;
  mimeType: 'image/png' | 'video/mp4';
  byteSize: number;
  width: number;
  height: number;
  durationSeconds: number;
  poster?: Buffer;
  kind: 'image' | 'video';
};

export type VideoScene = {
  headline: string;
  subline: string;
  bullets: string[];
  publishCopy: string;
};

export type RenderVideoOptions = {
  seconds: number;
  fps?: number;
  width?: number;
  height?: number;
};

const FONT_FAMILIES = 'Microsoft YaHei, Noto Sans CJK SC, WenQuanYi Zen Hei, DejaVu Sans, sans-serif';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapText(value: string, maxCharsPerLine: number, maxLines: number): string[] {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const lines: string[] = [];
  let current = '';
  for (const char of Array.from(normalized)) {
    current += char;
    if (current.length >= maxCharsPerLine) {
      lines.push(current);
      current = '';
      if (lines.length >= maxLines) break;
    }
  }
  if (lines.length < maxLines && current) lines.push(current);
  return lines.slice(0, maxLines);
}

function palette(seed: string): { from: string; to: string; accent: string } {
  const palettes = [
    { from: '#12123a', to: '#3d1f6d', accent: '#ffd166' },
    { from: '#0f2a2e', to: '#16594f', accent: '#a7f3d0' },
    { from: '#2a1030', to: '#6d1f47', accent: '#fda4af' },
    { from: '#0b1b3a', to: '#1d4ed8', accent: '#93c5fd' },
  ];
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) % 997;
  return palettes[hash % palettes.length];
}

/** 生成真实的 720x1280 竖版封面帧（PNG）。 */
export async function renderSceneImage(input: {
  scene: VideoScene;
  seed?: string;
  width?: number;
  height?: number;
}): Promise<RenderedMedia> {
  const width = input.width ?? 720;
  const height = input.height ?? 1280;
  const colors = palette(input.seed ?? input.scene.headline);
  const headlineLines = wrapText(input.scene.headline, 12, 3);
  const sublineLines = wrapText(input.scene.subline, 18, 2);
  const bulletLines = input.scene.bullets.flatMap((bullet) => wrapText(`• ${bullet}`, 20, 1)).slice(0, 4);

  const headlineSvg = headlineLines
    .map((line, index) => `<text x="64" y="${360 + index * 84}" font-family="${FONT_FAMILIES}" font-size="66" font-weight="700" fill="#ffffff">${escapeXml(line)}</text>`)
    .join('\n  ');
  const sublineSvg = sublineLines
    .map((line, index) => `<text x="64" y="${660 + index * 52}" font-family="${FONT_FAMILIES}" font-size="38" fill="${colors.accent}">${escapeXml(line)}</text>`)
    .join('\n  ');
  const bulletSvg = bulletLines
    .map((line, index) => `<text x="64" y="${860 + index * 62}" font-family="${FONT_FAMILIES}" font-size="32" fill="#e5e7eb">${escapeXml(line)}</text>`)
    .join('\n  ');

  const svg = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${colors.from}"/>
      <stop offset="100%" stop-color="${colors.to}"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.8" cy="0.15" r="0.7">
      <stop offset="0%" stop-color="${colors.accent}" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="${colors.accent}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <rect width="${width}" height="${height}" fill="url(#glow)"/>
  <rect x="64" y="120" width="180" height="10" rx="5" fill="${colors.accent}"/>
  <text x="64" y="220" font-family="${FONT_FAMILIES}" font-size="30" letter-spacing="6" fill="#c4b5fd">AI 智能带货素材</text>
  ${headlineSvg}
  ${sublineSvg}
  ${bulletSvg}
  <rect x="64" y="1120" width="${width - 128}" height="92" rx="46" fill="#ffffff" fill-opacity="0.12"/>
  <text x="104" y="1178" font-family="${FONT_FAMILIES}" font-size="30" fill="#f9fafb">点击下方商品 · 立即查看同款</text>
</svg>`;

  const buffer = await sharp(Buffer.from(svg, 'utf8')).png({ compressionLevel: 9 }).toBuffer();
  const meta = await sharp(buffer).metadata();
  return {
    buffer,
    mimeType: 'image/png',
    byteSize: buffer.byteLength,
    width: meta.width ?? width,
    height: meta.height ?? height,
    durationSeconds: 0,
    kind: 'image',
  };
}

function runFfmpeg(args: string[], cwd: string): Promise<void> {
  const binary = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('error', (error) => reject(error));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFMPEG_FAILED (${code}): ${stderr.slice(-1200)}`));
    });
  });
}

export async function verifyVideoRenderer(): Promise<void> {
  await runFfmpeg(['-version'], tmpdir());
}

/**
 * 真实视频合成：每个场景先用 sharp 渲染成 PNG，再由 ffmpeg 做轻微推镜并拼接，
 * 输出 H.264 + yuv420p，浏览器可直接播放。
 */
export async function renderProductVideo(input: {
  scenes: VideoScene[];
  options: RenderVideoOptions;
  exactDuration?: boolean;
}): Promise<RenderedMedia> {
  const width = input.options.width ?? 720;
  const height = input.options.height ?? 1280;
  const fps = input.options.fps ?? 24;
  const seconds = Math.max(3, Math.min(Math.round(input.options.seconds), 120));
  const scenes = input.scenes.length > 0 ? input.scenes : [{ headline: 'AI 商品视频', subline: '真实素材渲染', bullets: [], publishCopy: '' }];
  const workDir = await mkdtemp(join(tmpdir(), 'longdao-render-'));
  try {
    const perSceneSeconds = Math.max(1, seconds / scenes.length);
    const framesPerScene = Math.max(1, Math.round(perSceneSeconds * fps));
    const targetFrames = Math.round(seconds * fps);
    const sceneFrames = scenes.map((_, index) => input.exactDuration
      ? Math.floor(targetFrames / scenes.length) + (index < targetFrames % scenes.length ? 1 : 0)
      : framesPerScene);
    const scenePaths: string[] = [];
    for (let index = 0; index < scenes.length; index += 1) {
      const rendered = await renderSceneImage({
        scene: scenes[index],
        seed: `${seconds}-${index}-${scenes[index].headline}`,
        width,
        height,
      });
      const scenePath = join(workDir, `scene-${index + 1}.png`);
      await writeFile(scenePath, rendered.buffer);
      scenePaths.push(scenePath);
    }

    const args = ['-y'];
    for (const scenePath of scenePaths) args.push('-i', scenePath);
    const filters = scenePaths
      .map((_, index) => `[${index}:v]scale=${width}:${height},zoompan=z='min(zoom+0.0012,1.15)':d=${sceneFrames[index]}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=${fps},format=yuv420p[v${index}]`)
      .join(';');
    const concatInputs = scenePaths.map((_, index) => `[v${index}]`).join('');
    const filterComplex = `${filters};${concatInputs}concat=n=${scenePaths.length}:v=1:a=0[out]`;

    const outputPath = join(workDir, 'output.mp4');
    await runFfmpeg([
      ...args,
      '-filter_complex', filterComplex,
      '-map', '[out]',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '26',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-an',
      outputPath,
    ], workDir);

    const buffer = await readFile(outputPath);
    const poster = await renderSceneImage({ scene: scenes[0], seed: `poster-${scenes[0].headline}`, width, height });
    const totalFrames = sceneFrames.reduce((sum, frames) => sum + frames, 0);
    return {
      buffer,
      mimeType: 'video/mp4',
      byteSize: buffer.byteLength,
      width,
      height,
      durationSeconds: Number((totalFrames / fps).toFixed(3)),
      poster: poster.buffer,
      kind: 'video',
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
