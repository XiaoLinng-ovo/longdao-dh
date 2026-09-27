import type {
  ProductDataProvider,
  ProductSelectionCategory,
  ProductSelectionFilterOption,
  ProductSelectionFilterOptions,
  ProductSelectionFilters,
  ProductSelectionProduct,
  ProductSelectionSearchResult,
  ProductSelectionSource,
  ProductSelectionSyncResult,
  ProductSelectionSyncStatus,
} from '../types.js';

/**
 * 稳定的开发数据源。数据按类目确定性生成，不依赖数据库，方便前端联调和后续替换成巨量百应。
 * 每个三级叶子类目按 GMV 区间各生成 20 条商品（合计 80 条），保证任意常用筛选组合都有足够结果可选。
 */
type CategoryDefinition = { name: string; subcategories: Array<{ name: string; leaves: string[] }> };

const CATEGORY_GROUP_ONLY_NAMES = new Set(['超级立减', '抢省钱补贴', '领省钱补贴', '热销榜单']);

const CATEGORY_DEFINITIONS: CategoryDefinition[] = [
  { name: '超级立减', subcategories: [{ name: '促销爆款', leaves: ['限时特价', '满减优惠', '买赠专区'] }, { name: '补贴商品', leaves: ['百亿补贴', '品牌补贴', '政府补贴'] }] },
  { name: '抢省钱补贴', subcategories: [{ name: '补贴爆款', leaves: ['家电补贴', '数码补贴', '日用补贴'] }, { name: '省钱专区', leaves: ['限时补贴', '新人补贴', '回购补贴'] }] },
  { name: '领省钱补贴', subcategories: [{ name: '优惠商品', leaves: ['满减商品', '折扣商品', '券后商品'] }, { name: '福利专区', leaves: ['签到福利', '会员福利', '直播福利'] }] },
  { name: '热销榜单', subcategories: [{ name: '实时热销', leaves: ['实时爆款', '今日热卖', '人气新品'] }, { name: '趋势榜单', leaves: ['增长商品', '潜力商品', '复购商品'] }] },
  { name: '电脑', subcategories: [{ name: '电脑整机', leaves: ['笔记本电脑', '游戏本', '平板电脑', '台式电脑'] }, { name: '办公电脑', leaves: ['商用笔记本', '一体机', '迷你主机'] }] },
  { name: '配件', subcategories: [{ name: '电脑配件', leaves: ['显示器', 'CPU', '显卡', '硬盘', '内存'] }, { name: '数码配件', leaves: ['数据线', '充电器', '拓展坞'] }] },
  { name: '办公', subcategories: [{ name: '办公设备', leaves: ['投影机', '打印机', '收银机', '安防监控'] }, { name: '办公耗材', leaves: ['硒鼓', '墨盒', '碎纸机'] }] },
  { name: '文具', subcategories: [{ name: '书写工具', leaves: ['钢笔', '中性笔', '铅笔', '荧光笔'] }, { name: '学生文具', leaves: ['笔记本', '文件夹', '文具套装'] }] },
  { name: '工业品', subcategories: [{ name: '工业设备', leaves: ['机械设备', '五金工具', '仪器仪表'] }, { name: '安全用品', leaves: ['劳保用品', '消防器材', '防护用品'] }] },
  { name: '商业', subcategories: [{ name: '商业服务', leaves: ['商用设备', '酒店用品', '餐饮设备'] }, { name: '门店用品', leaves: ['货架', '收银设备', '包装耗材'] }] },
  { name: '农业', subcategories: [{ name: '农业生产', leaves: ['农资用品', '农机具', '种子种苗'] }, { name: '园艺用品', leaves: ['花盆花器', '园艺工具', '营养土'] }] },
  { name: '定制', subcategories: [{ name: '个性定制', leaves: ['定制服装', '定制礼品', '定制包装'] }, { name: '商务定制', leaves: ['广告物料', '工牌定制', '奖杯奖牌'] }] },
  { name: '家电', subcategories: [{ name: '大家电', leaves: ['电视', '冰箱', '洗衣机', '空调'] }, { name: '生活电器', leaves: ['空气净化器', '电风扇', '取暖器'] }] },
  { name: '手机', subcategories: [{ name: '手机通讯', leaves: ['手机', '手机配件', '智能穿戴'] }, { name: '手机服务', leaves: ['手机卡', '维修服务', '以旧换新'] }] },
  { name: '通信', subcategories: [{ name: '通信设备', leaves: ['路由器', '交换机', '对讲机'] }, { name: '网络设备', leaves: ['无线网卡', '网线', '信号放大器'] }] },
  { name: '数码', subcategories: [{ name: '数码产品', leaves: ['相机', '耳机', '音箱'] }, { name: '智能设备', leaves: ['智能手表', '智能家居', '无人机'] }] },
  { name: '家具', subcategories: [{ name: '成套家具', leaves: ['沙发', '床', '餐桌', '衣柜'] }, { name: '功能家具', leaves: ['书桌', '办公椅', '鞋柜'] }] },
  { name: '家装', subcategories: [{ name: '装修材料', leaves: ['瓷砖', '地板', '墙纸'] }, { name: '装修服务', leaves: ['设计服务', '安装服务', '全屋定制'] }] },
  { name: '家居', subcategories: [{ name: '家居用品', leaves: ['收纳用品', '四件套', '窗帘', '地毯'] }, { name: '清洁用品', leaves: ['洗地机', '吸尘器', '清洁工具'] }] },
  { name: '厨具', subcategories: [{ name: '厨房厨具', leaves: ['炒锅', '餐具', '保鲜盒', '空气炸锅'] }, { name: '厨房电器', leaves: ['电饭煲', '破壁机', '榨汁机'] }] },
  { name: '女装', subcategories: [{ name: '流行女装', leaves: ['连衣裙', 'T恤', '卫衣', '羽绒服'] }, { name: '通勤女装', leaves: ['针织衫', '西装', '半身裙'] }] },
  { name: '男装', subcategories: [{ name: '男装', leaves: ['夹克', '衬衫', '牛仔裤', '西装'] }, { name: '休闲男装', leaves: ['卫衣', '短裤', 'POLO衫'] }] },
  { name: '内衣', subcategories: [{ name: '内衣家居', leaves: ['文胸', '睡衣', '保暖内衣'] }, { name: '功能内衣', leaves: ['塑身衣', '袜子', '家居服'] }] },
  { name: '配饰', subcategories: [{ name: '时尚配饰', leaves: ['帽子', '围巾', '腰带', '太阳镜'] }, { name: '珠宝配饰', leaves: ['耳饰', '发饰', '手链'] }] },
  { name: '女鞋', subcategories: [{ name: '女休闲鞋', leaves: ['老爹鞋', '帆布鞋', '小白鞋'] }, { name: '女鞋专场', leaves: ['高跟鞋', '凉鞋', '短靴'] }] },
  { name: '男鞋', subcategories: [{ name: '男士鞋靴', leaves: ['休闲鞋', '皮鞋', '靴子'] }, { name: '男运动鞋', leaves: ['跑鞋', '篮球鞋', '板鞋'] }] },
  { name: '运动', subcategories: [{ name: '运动鞋包', leaves: ['跑步鞋', '篮球鞋', '运动包'] }, { name: '运动服饰', leaves: ['运动套装', '瑜伽服', '速干衣'] }] },
  { name: '户外', subcategories: [{ name: '户外装备', leaves: ['帐篷', '登山攀岩', '户外照明'] }, { name: '户外服装', leaves: ['冲锋衣', '登山鞋', '防晒衣'] }] },
  { name: '汽车', subcategories: [{ name: '汽车装饰', leaves: ['脚垫', '车载支架', '遮阳挡'] }, { name: '汽车用品', leaves: ['行车记录仪', '车载充电器', '洗车用品'] }] },
  { name: '珠宝', subcategories: [{ name: '珠宝首饰', leaves: ['黄金项链', '黄金戒指', '珍珠项链'] }, { name: '饰品礼物', leaves: ['银饰', '水晶饰品', '情侣饰品'] }] },
  { name: '文玩', subcategories: [{ name: '文玩收藏', leaves: ['手串', '玉石', '字画'] }, { name: '收藏用品', leaves: ['收藏盒', '鉴定服务', '保养用品'] }] },
  { name: '箱包', subcategories: [{ name: '潮流女包', leaves: ['单肩包', '手提包', '双肩包'] }, { name: '旅行箱包', leaves: ['行李箱', '旅行袋', '电脑包'] }] },
  { name: '美妆', subcategories: [{ name: '面部护肤', leaves: ['防晒', '面膜', '洁面', '精华', '乳液/面霜'] }, { name: '香水彩妆', leaves: ['粉底', '腮红', '口红/唇膏', '眼影'] }] },
  { name: '个护', subcategories: [{ name: '洗发护发', leaves: ['洗发水', '护发素', '发膜'] }, { name: '口腔护理', leaves: ['牙膏', '牙刷', '牙线'] }] },
  { name: '娱乐', subcategories: [{ name: '影音娱乐', leaves: ['耳机', '音箱', '投影'] }, { name: '休闲娱乐', leaves: ['桌游', '乐器', '游戏周边'] }] },
  { name: '图书', subcategories: [{ name: '图书文教', leaves: ['畅销书', '教材教辅', '儿童读物'] }, { name: '阅读用品', leaves: ['电子书阅读器', '书签', '阅读灯'] }] },
  { name: '食品', subcategories: [{ name: '粮油调味', leaves: ['大米', '食用油', '调味品'] }, { name: '休闲食品', leaves: ['坚果炒货', '肉干肉脯', '饼干蛋糕'] }, { name: '饮料冲调', leaves: ['牛奶', '茶叶', '咖啡', '饮用水'] }] },
  { name: '鲜花', subcategories: [{ name: '鲜花园艺', leaves: ['鲜花速递', '绿植盆栽'] }, { name: '节日花礼', leaves: ['生日花束', '节日礼盒', '永生花'] }] },
  { name: '酒水', subcategories: [{ name: '中外名酒', leaves: ['白酒', '葡萄酒', '啤酒'] }, { name: '饮品酒水', leaves: ['果酒', '洋酒', '茶饮'] }] },
  { name: '健康', subcategories: [{ name: '健康保健', leaves: ['营养保健品', '滋补品'] }, { name: '健康器械', leaves: ['按摩仪', '血压计', '体脂秤'] }] },
  { name: '母婴', subcategories: [{ name: '婴儿用品', leaves: ['1段奶粉', '2段奶粉', '3段奶粉'] }, { name: '孕产用品', leaves: ['孕妇装', '待产包', '婴儿车'] }] },
  { name: '童装', subcategories: [{ name: '童装童鞋', leaves: ['套装', '卫衣', '运动鞋'] }, { name: '儿童配饰', leaves: ['儿童帽', '儿童书包', '儿童雨具'] }] },
  { name: '玩具', subcategories: [{ name: '玩具潮玩', leaves: ['益智玩具', '积木拼装', '毛绒玩具'] }, { name: '户外玩具', leaves: ['滑板车', '儿童自行车', '水上玩具'] }] },
  { name: '宠物', subcategories: [{ name: '宠物食品', leaves: ['狗粮', '猫粮', '宠物零食'] }, { name: '宠物用品', leaves: ['猫砂', '宠物窝', '牵引绳'] }] },
];

// 顶部淘宝分类组中的促销/榜单快捷入口不是正式行业，不能参与四级类目和商品索引。
const INDUSTRY_DEFINITIONS = CATEGORY_DEFINITIONS.filter((item) => !CATEGORY_GROUP_ONLY_NAMES.has(item.name));

const now = () => new Date().toISOString();
const round = (value: number, digits = 2) => Number(value.toFixed(digits));
const option = (value: string, count: number, metadata: { id?: string; parentId?: string | null; level?: ProductSelectionCategory['level'] } = {}): ProductSelectionFilterOption => ({ value, label: value, count, ...metadata });
const PRODUCTS_PER_GMV_RANGE = 20;
const PRODUCTS_PER_LEAF = PRODUCTS_PER_GMV_RANGE * 4;

function makeCategories(): ProductSelectionCategory[] {
  return INDUSTRY_DEFINITIONS.map((definition, industryIndex) => {
    const industryId = `mock-industry-${industryIndex + 1}`;
    const industryProducts = definition.subcategories.reduce(
      (total, category) => total + category.leaves.length * PRODUCTS_PER_LEAF,
      0,
    );
    const industry: ProductSelectionCategory = {
      id: industryId,
      name: definition.name,
      parentId: null,
      level: 'industry',
      sortOrder: industryIndex + 1,
      productCount: industryProducts,
    };

    // 统一为四级真实类目：行业 -> 一级类目 -> 二级类目 -> 三级叶子类目。
    // 每个叶子类目都有独立的二级节点，避免使用“某某商品”这类泛化占位名称。
    industry.children = definition.subcategories.map((categoryDefinition, categoryIndex) => {
      const categoryId = `${industryId}-category-${categoryIndex + 1}`;
      const categoryProducts = categoryDefinition.leaves.length * PRODUCTS_PER_LEAF;
      const category: ProductSelectionCategory = {
        id: categoryId,
        name: categoryDefinition.name,
        parentId: industryId,
        level: 'category',
        sortOrder: categoryIndex + 1,
        productCount: categoryProducts,
      };

      category.children = categoryDefinition.leaves.map((leafName, leafIndex) => {
        const subcategoryId = `${categoryId}-subcategory-${leafIndex + 1}`;
        const leafId = `${subcategoryId}-leaf-1`;
        const subcategory: ProductSelectionCategory = {
          id: subcategoryId,
          name: `${leafName}类`,
          parentId: categoryId,
          level: 'subcategory',
          sortOrder: leafIndex + 1,
          productCount: PRODUCTS_PER_LEAF,
          children: [{
            id: leafId,
            name: leafName,
            parentId: subcategoryId,
            level: 'leaf',
            sortOrder: 1,
            productCount: PRODUCTS_PER_LEAF,
          }],
        };
        return subcategory;
      });
      return category;
    });
    return industry;
  });
}

function flattenCategories(nodes: ProductSelectionCategory[]): ProductSelectionCategory[] {
  return nodes.flatMap((node) => [node, ...flattenCategories(node.children ?? [])]);
}

function uniqueCategories(nodes: ProductSelectionCategory[]): ProductSelectionCategory[] {
  const seen = new Set<string>();
  return nodes.filter((node) => !seen.has(node.id) && (seen.add(node.id), true));
}

function findCategory(nodes: ProductSelectionCategory[], id: string): ProductSelectionCategory | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    const match = findCategory(node.children ?? [], id);
    if (match) return match;
  }
  return undefined;
}

function categoryMatchesPath(category: ProductSelectionCategory, path: string[]) {
  const names = nodePathNames(category);
  return names.every((value, index) => !value || path[index] === value);
}

type ResolvedCategorySelection = {
  path: string[];
  industry?: string;
  category?: string;
  subcategory?: string;
  leaf?: string;
};

/**
 * 将前端传入的类目路径解析成真实树上的路径。
 *
 * 新版路径是“行业 -> 一级 -> 二级 -> 三级”，但历史调用还可能传入
 * “行业 -> 一级 -> 三级”。不能简单按数组下标猜测第三段，否则选择二级
 * 类目时会把叶子类目范围错误地算成空集。
 */
function resolveCategorySelection(input: { industry?: string; categoryPath?: string[] }): ResolvedCategorySelection {
  const requested = (input.categoryPath ?? []).map((value) => value.trim()).filter((value) => value && !value.startsWith('全部'));
  const values = input.industry && requested[0] !== input.industry
    ? [input.industry, ...requested]
    : requested;
  if (!values.length) return { path: [] };

  const industry = categoryTree.find((node) => node.name === values[0]);
  if (!industry) return { path: values, industry: values[0] };
  const resolved: ResolvedCategorySelection = { path: [industry.name], industry: industry.name };
  if (values.length < 2) return resolved;

  const category = (industry.children ?? []).find((node) => node.name === values[1]);
  if (!category) return { ...resolved, path: values, category: values[1] };
  resolved.category = category.name;
  resolved.path.push(category.name);
  if (values.length < 3) return resolved;

  const third = values[2];
  const subcategory = (category.children ?? []).find((node) => node.name === third);
  if (subcategory) {
    resolved.subcategory = subcategory.name;
    resolved.path.push(subcategory.name);
    if (values.length >= 4) {
      const leaf = (subcategory.children ?? []).find((node) => node.name === values[3]);
      if (leaf) {
        resolved.leaf = leaf.name;
        resolved.path.push(leaf.name);
      } else {
        resolved.path.push(values[3]);
        resolved.leaf = values[3];
      }
    }
    return resolved;
  }

  // 兼容历史三段路径：第三段直接传三级叶子名称。
  const legacySubcategory = (category.children ?? []).find((node) => (node.children ?? []).some((leaf) => leaf.name === third));
  if (legacySubcategory) {
    resolved.subcategory = legacySubcategory.name;
    resolved.leaf = third;
    resolved.path.push(legacySubcategory.name, third);
    return resolved;
  }

  resolved.path.push(third);
  resolved.subcategory = third;
  return resolved;
}

function makeProducts(categories: ProductSelectionCategory[]): ProductSelectionProduct[] {
  const products: ProductSelectionProduct[] = [];
  for (const [industryIndex, industry] of categories.entries()) {
    const definition = INDUSTRY_DEFINITIONS[industryIndex];
    const leaves = definition.subcategories.flatMap((category, categoryIndex) => category.leaves.map((leaf) => ({
      category: category.name,
      categoryIndex,
      subcategory: `${leaf}类`,
      leaf,
    })));
    let rank = 1;
    for (const selected of leaves) {
      for (let variantIndex = 0; variantIndex < PRODUCTS_PER_LEAF; variantIndex += 1) {
        const index = rank - 1;
        const rangeIndex = Math.floor(variantIndex / PRODUCTS_PER_GMV_RANGE);
        const rangeOffset = variantIndex % PRODUCTS_PER_GMV_RANGE;
        const price = round(19 + ((industryIndex * 37 + index * 23) % 980), 2);
        const gmv = rangeIndex === 0
          ? 25_000 + ((industryIndex * 1_003 + rangeOffset * 701) % 20_000)
          : rangeIndex === 1
            ? 80_000 + ((industryIndex * 1_003 + rangeOffset * 3_101) % 100_000)
            : rangeIndex === 2
              ? 260_000 + ((industryIndex * 1_003 + rangeOffset * 5_101) % 220_000)
              : 650_000 + ((industryIndex * 1_003 + rangeOffset * 7_101) % 300_000);
        const sales = 300 + ((industryIndex * 173 + index * 97) % 19_000);
        const conversionRate = round(2.8 + ((industryIndex * 7 + index * 1.7) % 14), 2);
        const growth = round(4 + ((industryIndex * 5 + index * 2.3) % 62), 2);
        const commissionRate = round(3.5 + ((index + industryIndex) % 9) * 0.6, 2);
        const roi = round(1.4 + ((index + industryIndex) % 17) / 10, 2);
        const score = round(68 + ((industryIndex * 3 + index * 1.9) % 30), 2);
        const categoryId = `${industry.id}-category-${selected.categoryIndex + 1}`;
        const subcategoryIndex = definition.subcategories[selected.categoryIndex]?.leaves.indexOf(selected.leaf) ?? 0;
        const subcategoryId = `${categoryId}-subcategory-${subcategoryIndex + 1}`;
        const leafId = `${subcategoryId}-leaf-1`;
        const id = `mock-product-${industryIndex + 1}-${rank}`;
        products.push({
          id,
          workspaceId: '',
          title: `${industry.name}${selected.leaf}精选款${variantIndex + 1}`,
          categoryPath: [industry.name, selected.category, selected.subcategory, selected.leaf],
          categoryIds: [industry.id, categoryId, subcategoryId, leafId],
          industry: industry.name,
          price,
          gmv,
          sales,
          commissionRate,
          settlement: round(gmv * 0.78),
          conversionRate,
          growth,
          roi,
          score,
          imageUrl: `https://placehold.co/640x640/png?text=${encodeURIComponent(industry.name)}`,
          source: 'mock',
          rank,
          tags: [industry.name, selected.category, selected.subcategory, selected.leaf, variantIndex % 2 ? '高转化' : '高增长'],
          metrics: { price, gmv, sales, commissionRate, settlement: round(gmv * 0.78), conversionRate, growth, roi, score },
          metadata: { dataPeriod: '近30天', sourceName: '稳定 Mock 数据源' },
        });
        rank += 1;
      }
    }
  }
  return products;
}

const categoryTree = makeCategories();
const allProducts = makeProducts(categoryTree);

function sortProducts(products: ProductSelectionProduct[], leaderboard?: string) {
  const key = leaderboard === 'settlement' ? 'settlement' : leaderboard === 'gmv' ? 'gmv' : leaderboard === 'sales' ? 'sales' : leaderboard === 'growth' ? 'growth' : 'score';
  return [...products].sort((left, right) => (right[key] ?? 0) - (left[key] ?? 0) || (left.rank ?? 0) - (right.rank ?? 0));
}

function categoryMatches(product: ProductSelectionProduct, categoryPath: string[] = []) {
  return categoryPath.every((value, index) => {
    if (!value) return true;
    if (product.categoryPath[index] === value) return true;
    // 兼容旧版三段路径：第三段直接传三级叶子名称，而新版数据在第四段。
    return index === 2 && categoryPath.length === 3 && product.categoryPath[3] === value;
  });
}

function gmvMatches(product: ProductSelectionProduct, range?: string) {
  if (!range || range === '全部GMV') return true;
  if (range === '0-50K') return (product.gmv ?? 0) < 50_000;
  if (range === '50-200K') return (product.gmv ?? 0) >= 50_000 && (product.gmv ?? 0) < 200_000;
  if (range === '200-500K') return (product.gmv ?? 0) >= 200_000 && (product.gmv ?? 0) <= 500_000;
  if (range === '500K以上') return (product.gmv ?? 0) > 500_000;
  return true;
}

function levelIndex(level: ProductSelectionCategory['level']) {
  return level === 'industry' ? 0 : level === 'category' ? 1 : level === 'subcategory' ? 2 : 3;
}

function nodePathNames(node: ProductSelectionCategory): string[] {
  const names: string[] = [];
  let current: ProductSelectionCategory | undefined = node;
  while (current) {
    names.unshift(current.name);
    current = findCategory(categoryTree, current.parentId ?? '');
  }
  return names;
}

export class MockProductDataProvider implements ProductDataProvider {
  readonly name: ProductSelectionSource = 'mock';
  private lastSyncedAt = now();

  getCategories(input: { workspaceId: string; parentId?: string; industry?: string }) {
    const copy = structuredClone(categoryTree) as ProductSelectionCategory[];
    const scoped = input.industry ? copy.filter((item) => item.name === input.industry) : copy;
    if (!input.parentId) return Promise.resolve(scoped);
    const parent = findCategory(scoped, input.parentId);
    return Promise.resolve(parent?.children ?? []);
  }

  getFilterOptions(input: { workspaceId: string; industry?: string; categoryPath?: string[] }): Promise<ProductSelectionFilterOptions> {
    const selection = resolveCategorySelection(input);
    const selectedPath = selection.path;
    const selectedIndustry = selection.industry;
    const selectedCategory = selection.category;
    const selectedSubcategory = selection.subcategory;
    const scope = (prefix: string[] = []) => allProducts.filter((product) =>
      (!selectedIndustry || product.industry === selectedIndustry) && categoryMatches(product, prefix));
    const countProductsByPath = (products: ProductSelectionProduct[]) => {
      const counts = new Map<string, number>();
      for (const product of products) {
        for (let depth = 1; depth <= product.categoryPath.length; depth += 1) {
          const key = product.categoryPath.slice(0, depth).join('\u0000');
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
      return counts;
    };
    const allNodes = flattenCategories(categoryTree);
    const candidateNodes = (level: ProductSelectionCategory['level'], products: ProductSelectionProduct[]) => {
      const counts = countProductsByPath(products);
      return uniqueCategories(allNodes.filter((node) => node.level === level && (counts.get(nodePathNames(node).join('\u0000')) ?? 0) > 0));
    };
    const toOptions = (nodes: ProductSelectionCategory[], products: ProductSelectionProduct[]) => {
      const counts = countProductsByPath(products);
      return nodes.map((node) => option(node.name, counts.get(nodePathNames(node).join('\u0000')) ?? 0, { id: node.id, parentId: node.parentId, level: node.level }));
    };

    const industryScope = scope();
    const categoryScope = scope(selectedIndustry ? [selectedIndustry] : []);
    const subcategoryScope = scope(selectedCategory
      ? [selectedIndustry ?? '', selectedCategory]
      : selectedIndustry
        ? [selectedIndustry]
        : []);
    const leafScope = scope(selectedSubcategory
      ? [selectedIndustry ?? '', selectedCategory ?? '', selectedSubcategory]
      : selectedCategory
        ? [selectedIndustry ?? '', selectedCategory]
        : selectedIndustry
          ? [selectedIndustry]
          : []);
    const filtered = scope(selectedPath);

    return Promise.resolve({
      industries: toOptions(candidateNodes('industry', industryScope), industryScope),
      categories: toOptions(candidateNodes('category', categoryScope), categoryScope),
      subcategories: toOptions(candidateNodes('subcategory', subcategoryScope), subcategoryScope),
      leafCategories: toOptions(candidateNodes('leaf', leafScope), leafScope),
      periods: [option('近7天', filtered.length), option('近30天', filtered.length)],
      leaderboards: ['rank', 'settlement', 'gmv', 'sales', 'growth'].map((value) => option(value, filtered.length)),
      gmvRanges: ['全部GMV', '0-50K', '50-200K', '200-500K', '500K以上'].map((value) => option(value, filtered.filter((product) => gmvMatches(product, value)).length)),
      source: 'mock',
      syncedAt: this.lastSyncedAt,
    });
  }

  searchProducts(input: ProductSelectionFilters): Promise<ProductSelectionSearchResult> {
    const categoryPath = (input.categoryPath ?? []).filter(Boolean);
    const keyword = input.keyword?.trim().toLowerCase();
    const exact = allProducts.filter((product) =>
      (!input.industry || product.industry === input.industry)
      && categoryMatches(product, categoryPath)
      && (!keyword || `${product.title} ${product.tags.join(' ')}`.toLowerCase().includes(keyword))
      && gmvMatches(product, input.gmvRange),
    );
    let candidates = exact;
    let fallback = false;
    let fallbackReason: string | undefined;
    if (!candidates.length) {
      // fallback 只放宽关键词，优先保留行业、类目和 GMV 条件，避免把其他类目商品伪装成精确结果。
      const scoped = (product: ProductSelectionProduct) =>
        (!input.industry || product.industry === input.industry) && categoryMatches(product, categoryPath);
      const withGmv = (product: ProductSelectionProduct) => gmvMatches(product, input.gmvRange);
      const sameCategory = allProducts.filter((product) => scoped(product) && withGmv(product));
      const sameIndustry = allProducts.filter((product) => (!input.industry || product.industry === input.industry) && withGmv(product));
      const sameCategoryWithoutGmv = allProducts.filter(scoped);
      const sameIndustryWithoutGmv = allProducts.filter((product) => !input.industry || product.industry === input.industry);
      const platformWithGmv = allProducts.filter(withGmv);
      candidates = sameCategory.length
        ? sameCategory
        : sameIndustry.length
          ? sameIndustry
          : platformWithGmv.length
            ? platformWithGmv
            : sameCategoryWithoutGmv.length
              ? sameCategoryWithoutGmv
              : sameIndustryWithoutGmv.length
                ? sameIndustryWithoutGmv
                : allProducts;
      fallback = true;
      if (sameCategory.length) fallbackReason = '当前关键词暂无精确结果，已保留行业、类目和 GMV 条件展示同类目推荐';
      else if (sameIndustry.length) fallbackReason = '当前关键词暂无精确结果，已保留行业和 GMV 条件展示同行业推荐';
      else if (platformWithGmv.length) fallbackReason = '当前关键词暂无精确结果，已保留 GMV 条件展示平台热门推荐';
      else if (sameCategoryWithoutGmv.length) fallbackReason = '当前关键词暂无精确结果，当前 GMV 区间暂无数据，已展示同类目推荐';
      else if (sameIndustryWithoutGmv.length) fallbackReason = '当前关键词暂无精确结果，当前 GMV 区间暂无数据，已展示同行业推荐';
      else fallbackReason = '当前精确条件暂无数据，已展示平台热门推荐';
    }
    const sorted = sortProducts(candidates, input.leaderboard);
    const start = (input.page - 1) * input.pageSize;
    return Promise.resolve({
      items: sorted.slice(start, start + input.pageSize).map((item) => ({ ...item, workspaceId: input.workspaceId })),
      total: sorted.length,
      page: input.page,
      pageSize: input.pageSize,
      source: 'mock',
      fallback,
      fallbackReason,
      syncedAt: this.lastSyncedAt,
    });
  }

  syncProducts(input: { workspaceId: string }): Promise<ProductSelectionSyncResult> {
    this.lastSyncedAt = now();
    return Promise.resolve({ provider: 'mock', status: 'completed', itemCount: allProducts.length, categoryCount: categoryTree.length, syncedAt: this.lastSyncedAt, message: 'Mock 商品与类目数据已刷新' });
  }

  getSyncStatus(): ProductSelectionSyncStatus {
    return { provider: 'mock', configured: true, status: 'ready', itemCount: allProducts.length, categoryCount: categoryTree.length, lastSyncedAt: this.lastSyncedAt, message: '稳定 Mock 数据源已就绪' };
  }
}
