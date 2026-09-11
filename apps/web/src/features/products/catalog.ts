export interface CategoryLeaf { id: string; name: string }
export interface CategoryItem { id: string; name: string; first: string; leaves: CategoryLeaf[] }
export interface CategoryGroup { id: string; label: string; firstOptions: { id: string; name: string }[]; items: CategoryItem[] }

const makeLeaves = (items: string[], prefix: string): CategoryLeaf[] => items.map((name, i) => ({ id: `${prefix}-${i + 1}`, name }));
const group = (id: string, first: string[], items: Array<[string, string, string[]]>): CategoryGroup => ({
  id, label: first.join(' / '), firstOptions: first.map((name, i) => ({ id: `${id}-first-${i + 1}`, name })),
  items: items.map(([name, parent, leaves], i) => ({ id: `${id}-item-${i + 1}`, name, first: parent, leaves: makeLeaves(leaves, `${id}-${i + 1}`) })),
});

export const categoryGroups: readonly CategoryGroup[] = [
  group('promotion', ['超级立减', '抢省钱补贴', '领省钱补贴', '热销榜单'], [['促销爆款', '超级立减', ['限时特价', '满减优惠']], ['补贴商品', '抢省钱补贴', ['百亿补贴', '品牌补贴']], ['热销榜单', '热销榜单', ['实时热销', '新品热销']]]),
  group('digital', ['电脑', '配件', '办公', '文具'], [['电脑整机', '电脑', ['笔记本电脑', '游戏本', '平板电脑', 'DIY电脑']], ['电脑配件', '配件', ['显示器', 'CPU', '显卡', '硬盘', '内存']], ['办公设备', '办公', ['投影机', '打印机', '收银机', '安防监控']], ['书写工具', '文具', ['钢笔', '中性笔', '铅笔', '荧光笔']]]),
  group('industry', ['工业品', '商业', '农业', '定制'], [['工业设备', '工业品', ['机械设备', '五金工具', '仪器仪表']], ['商业服务', '商业', ['商用设备', '酒店用品']], ['农业生产', '农业', ['农资用品', '农机具']], ['个性定制', '定制', ['定制服装', '定制礼品']]]),
  group('appliance', ['家电', '手机', '通信', '数码'], [['大家电', '家电', ['电视', '冰箱', '洗衣机', '空调']], ['手机通讯', '手机', ['手机', '手机配件', '智能穿戴']], ['通信设备', '通信', ['路由器', '交换机', '对讲机']], ['数码产品', '数码', ['相机', '耳机', '音箱']]]),
  group('home', ['家具', '家装', '家居', '厨具'], [['家具', '家具', ['沙发', '床', '餐桌', '衣柜']], ['家居用品', '家居', ['收纳用品', '四件套', '窗帘', '地毯']], ['清洁用品', '家居', ['洗地机', '吸尘器', '清洁工具']], ['厨房厨具', '厨具', ['炒锅', '餐具', '保鲜盒', '空气炸锅']]]),
  group('fashion', ['女装', '男装', '内衣', '配饰'], [['流行女装', '女装', ['连衣裙', 'T恤', '卫衣', '羽绒服']], ['男装', '男装', ['夹克', '衬衫', '牛仔裤', '西装']], ['内衣家居', '内衣', ['文胸', '睡衣', '保暖内衣']], ['配饰', '配饰', ['帽子', '围巾', '腰带', '太阳镜']]]),
  group('beauty', ['美妆', '个护', '娱乐', '图书'], [['面部护肤', '美妆', ['防晒', '面膜', '洁面', '精华', '乳液/面霜']], ['香水彩妆', '美妆', ['粉底', '腮红', '口红/唇膏', '眼影']], ['洗发护发', '个护', ['洗发水', '护发素', '发膜']], ['口腔护理', '个护', ['牙膏', '牙刷', '牙线']]]),
  group('food', ['食品', '鲜花', '酒水', '健康'], [['粮油调味', '食品', ['大米', '食用油', '调味品']], ['休闲食品', '食品', ['坚果炒货', '肉干肉脯', '饼干蛋糕']], ['饮料冲调', '食品', ['牛奶', '茶叶', '咖啡', '饮用水']], ['鲜花园艺', '鲜花', ['鲜花速递', '绿植盆栽']], ['中外名酒', '酒水', ['白酒', '葡萄酒', '啤酒']], ['健康保健', '健康', ['营养保健品', '滋补品']], ['新鲜水果', '生鲜', ['苹果', '芒果', '车厘子', '榴莲']]]),
  group('mother', ['母婴', '童装', '玩具', '宠物'], [['婴儿奶粉', '母婴', ['1段', '2段', '3段']], ['童装童鞋', '童装', ['套装', '卫衣', '运动鞋']], ['玩具潮玩', '童装', ['益智玩具', '积木拼装', '毛绒玩具']], ['宠物食品', '宠物', ['狗粮', '猫粮', '宠物零食']]]),
  group('sports', ['女鞋', '男鞋', '运动', '户外'], [['女休闲鞋', '女鞋', ['老爹鞋', '帆布鞋', '小白鞋']], ['运动鞋包', '运动', ['跑步鞋', '篮球鞋', '运动包']], ['户外装备', '户外', ['帐篷', '登山攀岩', '户外照明']]]),
  group('auto', ['汽车', '珠宝', '文玩', '箱包'], [['汽车装饰', '汽车', ['脚垫', '车载支架', '遮阳挡']], ['珠宝首饰', '珠宝', ['黄金项链', '黄金戒指', '珍珠项链']], ['潮流女包', '箱包', ['单肩包', '手提包', '双肩包']]]),
];

export const findCategoryGroup = (ref: string) => categoryGroups.find(g => g.id === ref || g.label === ref);

export const categoryOptions = ['全部类目', ...categoryGroups.flatMap(group => group.firstOptions.map(item => item.name))];
export function getSubcategoryOptions(first: string): string[] { return ['全部子类目', ...categoryGroups.flatMap(group => group.items.filter(item => item.first === first).map(item => item.name))]; }
export function getLeafOptions(subcategory: string): string[] { const item = categoryGroups.flatMap(group => group.items).find(candidate => candidate.name === subcategory); return ['全部三级类目', ...(item?.leaves.map(leaf => leaf.name) ?? [])]; }
export function matchesCategoryPath(product: { category: string; subcategory: string; leafCategory: string }, path: readonly string[]): boolean {
  const [first, second, leaf] = path.filter(Boolean);
  return (!first || first === '全部类目' || product.category === first) && (!second || second === '全部子类目' || product.subcategory === second) && (!leaf || leaf === '全部三级类目' || product.leafCategory === leaf);
}
