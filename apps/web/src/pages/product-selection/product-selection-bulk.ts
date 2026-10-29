import type { Product, ProductFilters, ProductSelectionPage } from '../../features/workspace/types';

export type ProductList = (filters: ProductFilters & { page?: number; pageSize?: number }) => Promise<ProductSelectionPage | Product[]>;

/** Fetch every page with the same filters; never commit a partially loaded leaderboard. */
export async function collectLeaderboardProductIds(
  listProducts: ProductList,
  filters: ProductFilters,
  pageSize: number,
  isCurrent: () => boolean,
): Promise<string[] | null> {
  const first = await listProducts({ ...filters, page: 1, pageSize });
  if (!isCurrent()) return null;
  const ids = new Set<string>();
  const addProducts = (items: Product[]) => {
    for (const product of items) if (product.id) ids.add(product.id);
  };

  // Legacy list services return the entire result array, not a paginated slice.
  if (Array.isArray(first)) {
    addProducts(first);
    return [...ids];
  }
  if (first.page !== 1 || first.pageSize <= 0 || first.total < 0) {
    throw new Error('榜单分页信息异常，请刷新后重试。');
  }
  addProducts(first.items);
  const pages = Math.max(first.totalPages, Math.ceil(first.total / first.pageSize));
  for (let page = 2; page <= pages; page += 1) {
    if (!isCurrent()) return null;
    // Respect the actual page size in case the service caps the requested size.
    const result = await listProducts({ ...filters, page, pageSize: first.pageSize });
    if (!isCurrent()) return null;
    if (Array.isArray(result) || result.page !== page || result.total !== first.total || result.pageSize !== first.pageSize) {
      throw new Error('榜单数据或分页发生变化，请刷新后重新全选。');
    }
    addProducts(result.items);
  }
  if (ids.size !== first.total) {
    throw new Error('榜单未完整加载（应有 ' + first.total + ' 个商品，实际获取 ' + ids.size + ' 个），请重试。');
  }
  return [...ids];
}
