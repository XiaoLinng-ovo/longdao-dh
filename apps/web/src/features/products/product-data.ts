import type { Product } from '../workspace/types';

export const catalogProducts: readonly Product[] = [
  { id: 'p1', name: '花知晓小雏菊腮红', category: '美妆', subcategory: '香水彩妆', leafCategory: '腮红', gmv: 486000, growth: 38.4, conversionRate: 7.8, sales: 12600, price: 69, settlement: 388800, commissionRate: 12, score: 92.6 },
  { id: 'p2', name: '珀莱雅双抗精华2.0', category: '美妆', subcategory: '面部护肤', leafCategory: '精华', gmv: 398000, growth: 26.8, conversionRate: 6.9, sales: 8200, price: 299, settlement: 318400, commissionRate: 10, score: 89.8 },
  { id: 'p3', name: '蕉下防晒小黑伞', category: '运动', subcategory: '户外装备', leafCategory: '防晒伞', gmv: 356000, growth: 52.1, conversionRate: 5.6, sales: 9700, price: 119, settlement: 284800, commissionRate: 11, score: 88.1 },
  { id: 'p4', name: '三顿半超即溶咖啡', category: '食品', subcategory: '饮料冲调', leafCategory: '咖啡', gmv: 292000, growth: 18.6, conversionRate: 8.2, sales: 15200, price: 159, settlement: 233600, commissionRate: 9, score: 86.7 },
  { id: 'p5', name: '添可芙万智能洗地机', category: '家居', subcategory: '清洁用品', leafCategory: '洗地机', gmv: 248000, growth: 14.3, conversionRate: 4.8, sales: 2100, price: 2499, settlement: 198400, commissionRate: 8, score: 84.2 },
  { id: 'p6', name: '认养一头牛纯牛奶', category: '食品', subcategory: '饮料冲调', leafCategory: '牛奶', gmv: 186000, growth: 22.7, conversionRate: 6.1, sales: 11800, price: 79, settlement: 148800, commissionRate: 10, score: 82.9 },
];

const additionalProducts: Array<[string, string, string, string, string]> = [
  ['p7', '王小卤虎皮凤爪', '食品', '休闲食品', '肉干肉脯'],
  ['p8', 'Ubras 无尺码内衣', '内衣', '内衣家居', '文胸'],
  ['p9', '华为 MatePad 平板', '电脑', '电脑整机', '平板电脑'],
  ['p10', '徕芬高速吹风机', '个护', '洗发护发', '洗发水'],
  ['p11', '戴森 V12 吸尘器', '家居', '清洁用品', '吸尘器'],
  ['p12', '李宁赤兔跑鞋', '运动', '运动鞋包', '跑步鞋'],
  ['p13', '五粮液浓香型白酒', '酒水', '中外名酒', '白酒'],
  ['p14', '花西子空气蜜粉', '美妆', '香水彩妆', '散粉'],
  ['p15', '喜茶联名茶饮', '食品', '饮料冲调', '茶叶'],
  ['p16', '好奇纸尿裤', '母婴', '婴儿奶粉', '1段'],
  ['p17', '小米智能摄像机', '家居', '家居用品', '智能设备'],
  ['p18', '周大福黄金手链', '珠宝', '珠宝首饰', '黄金手饰'],
  ['p19', '网易严选行李箱', '箱包', '潮流女包', '手提包'],
  ['p20', 'Keep 瑜伽垫', '运动', '运动鞋包', '运动包'],
];

export const top20Products: readonly Product[] = [...catalogProducts, ...additionalProducts.map(([id, name, category, subcategory, leafCategory], i) => ({
  id, name, category, subcategory, leafCategory,
  gmv: 170000 - i * 2300, growth: 12 + (i % 8) * 2.1, conversionRate: 4.5 + (i % 5) * .6,
  sales: 2300 + i * 410, price: 49 + i * 37, settlement: 136000 - i * 1800,
  commissionRate: 7 + i % 6, score: 80 - i * .7,
}))];
