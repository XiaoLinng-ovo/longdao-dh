import { describe, expect, it } from 'vitest';
import { createMockApi } from './mock-api';

const flatten = <T extends { id: string; parentId?: string }>(items: T[]) => new Map(items.map((item) => [item.id, item]));

describe('AI 模型配置 Mock 连接测试', () => {
  it('按配置 ID 返回模型可用状态', async () => {
    const result = await createMockApi().aiModels.testConnection('ai-model-1');

    expect(result).toEqual({
      provider: 'openai-compatible',
      durationMs: 128,
      model: 'deepseek-chat',
      modelAvailable: true,
      modelCount: 4,
    });
  });

  it('配置不存在时返回失败', async () => {
    await expect(createMockApi().aiModels.testConnection('missing')).rejects.toThrow('Mock AI model config not found');
  });
});

describe('商品选品 Mock 类目级联', () => {
  it('返回 20 个行业及四级类目，并且每个下级 parentId 指向真实上级', async () => {
    const result = await createMockApi().productSelection.categories();
    const industries = flatten(result.industries);
    const categories = flatten(result.categories);
    const subcategories = flatten(result.subcategories);

    expect(result.industries).toHaveLength(20);
    expect(result.categories).toHaveLength(20);
    expect(result.subcategories).toHaveLength(20);
    expect(result.leafCategories).toHaveLength(20);

    expect(result.categories.every((item) => item.parentId && industries.has(item.parentId))).toBe(true);
    expect(result.subcategories.every((item) => item.parentId && categories.has(item.parentId))).toBe(true);
    expect(result.leafCategories.every((item) => item.parentId && subcategories.has(item.parentId))).toBe(true);
  });

  it('按行业筛选时只返回该行业分支，不会混入其他行业的下级类目', async () => {
    const api = createMockApi();
    const all = await api.productSelection.categories();
    const beauty = await api.productSelection.categories({ industry: 'industry-1' });
    const beautyCategoryIds = new Set(all.categories.filter((item) => item.parentId === 'industry-1').map((item) => item.id));
    const beautySubcategoryIds = new Set(all.subcategories.filter((item) => item.parentId && beautyCategoryIds.has(item.parentId)).map((item) => item.id));

    expect(beauty.industries.map((item) => item.id)).toEqual(['industry-1']);
    expect(beauty.categories.every((item) => item.parentId === 'industry-1')).toBe(true);
    expect(beauty.subcategories.every((item) => item.parentId && beautyCategoryIds.has(item.parentId))).toBe(true);
    expect(beauty.leafCategories.every((item) => item.parentId && beautySubcategoryIds.has(item.parentId))).toBe(true);
    expect(beauty.categories.map((item) => item.id)).not.toContain('category-5');
  });

  it('按一级类目 parentId 筛选时保留祖先和全部下级，支持继续选择二级、三级类目', async () => {
    const api = createMockApi();
    const all = await api.productSelection.categories();
    const scoped = await api.productSelection.categories({ parentId: 'category-1' });
    const childSubcategoryIds = new Set(all.subcategories.filter((item) => item.parentId === 'category-1').map((item) => item.id));

    expect(scoped.industries.map((item) => item.id)).toEqual(['industry-1']);
    expect(scoped.categories.map((item) => item.id)).toEqual(['category-1']);
    expect(scoped.subcategories.every((item) => item.parentId === 'category-1')).toBe(true);
    expect(scoped.leafCategories.every((item) => item.parentId && childSubcategoryIds.has(item.parentId))).toBe(true);
    expect(scoped.subcategories.length).toBeGreaterThan(0);
    expect(scoped.leafCategories.length).toBeGreaterThan(0);
  });
});
