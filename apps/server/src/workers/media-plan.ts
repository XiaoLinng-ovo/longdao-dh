/**
 * 媒体产物计划层（纯逻辑，可单测）：
 * 把 AI 结构化结果转换为渲染器需要的场景内容，并生成对象键。
 * 不含数据库与对象存储依赖。
 */

import type { FissionVariant, ProductVideoContent } from './generation-output.js';
import type { VideoScene } from '../infrastructure/media-renderer.js';

export function sanitizeObjectSegment(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 120) || 'item';
}

export function buildObjectKey(input: {
  kind: 'batch-fission' | 'product-video';
  taskId: string;
  sequence?: number;
  extension: 'png' | 'mp4';
}): string {
  const task = sanitizeObjectSegment(input.taskId);
  if (input.kind === 'product-video') return `generated/product-video/${task}/output.${input.extension}`;
  const sequence = String(input.sequence ?? 1).padStart(2, '0');
  return `generated/batch-fission/${task}/${sequence}.${input.extension}`;
}

function shorten(value: string, max: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

export function fissionVariantToScene(variant: FissionVariant, index: number, productTitle?: string): VideoScene {
  const headline = shorten(variant.title ?? variant.scriptHooks[0] ?? `裂变素材 ${index + 1}`, 26);
  const subline = shorten(productTitle ?? variant.publishCopy, 34);
  const bullets = [
    ...variant.scriptHooks,
    variant.copyrightHint,
  ].map((item) => shorten(item, 22)).filter(Boolean).slice(0, 4);
  return { headline, subline, bullets, publishCopy: variant.publishCopy };
}

export function productVideoToScenes(content: ProductVideoContent, productTitle?: string): VideoScene[] {
  const shots = content.shots.length > 0 ? content.shots : [];
  const scenes: VideoScene[] = [];
  const hook = content.scriptHooks[0] ?? '真人实测开场';
  scenes.push({
    headline: shorten(content.title, 26),
    subline: shorten(productTitle ?? hook, 34),
    bullets: content.scriptHooks.slice(0, 3).map((item) => shorten(item, 22)),
    publishCopy: content.publishCopy,
  });
  scenes.push({
    headline: shorten(hook, 26),
    subline: shorten(productTitle ?? '真实场景演示', 34),
    bullets: [
      shorten(content.spokenScript, 22),
      '展示真实使用过程',
      '结尾引导点击商品',
    ],
    publishCopy: content.publishCopy,
  });
  for (const shot of shots) {
    if (scenes.length >= 4) break;
    if (!shot || typeof shot !== 'object') continue;
    const record = shot as Record<string, unknown>;
    const visual = typeof record.visual === 'string' ? record.visual : '';
    const timeRange = typeof record.timeRange === 'string' ? record.timeRange : '';
    if (!visual && !timeRange) continue;
    scenes.push({
      headline: shorten(visual || content.title, 26),
      subline: shorten(`${timeRange} ${content.publishCopy}`.trim(), 34),
      bullets: content.scriptHooks.slice(0, 3).map((item) => shorten(item, 22)),
      publishCopy: content.publishCopy,
    });
  }
  return scenes.slice(0, 4);
}

/** 媒体产物落库元数据：记录真实渲染来源，便于前端与排障。 */
export function buildMediaMetadata(input: {
  source: 'batch-fission' | 'product-video';
  generationTaskId: string;
  provider: string;
  model: string;
  sequence?: number;
  recreationSessionId?: string;
  renderedBy: string;
}): Record<string, unknown> {
  return {
    source: input.source,
    generationTaskId: input.generationTaskId,
    provider: input.provider,
    model: input.model,
    mediaKind: 'rendered',
    renderedBy: input.renderedBy,
    renderedAt: new Date().toISOString(),
    ...(input.sequence ? { sequence: input.sequence } : {}),
    ...(input.recreationSessionId ? { recreationSessionId: input.recreationSessionId } : {}),
  };
}
