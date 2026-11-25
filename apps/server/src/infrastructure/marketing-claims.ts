// Shared by creation and review so ordinary marketing language is not generated then rejected.
export const marketingClaimPolicy = '采用营销友好的三级表达标准，按语境判断，不按单个关键词一刀切。'
  + '第一档直接允许：主观审美、个人偏好、情绪感染、明显修辞和非字面夸张，例如“太好看了”“氛围感拉满”“穿搭直接拿捏”“越看越喜欢”“好看到挪不开眼”，不要求编号事实逐条佐证，也不要为此提醒。'
  + '第二档仅提醒：一般、非量化、非保证性的穿着感受或卖点，如“保暖”“透气”“显瘦”“不挑身材”，已有商品资料依据则直接允许；缺少依据但未与事实冲突时只记录待核实提醒，不拒绝整稿、不要求删除、不自动改写。温和语气不能掩盖具体承诺。'
  + '第三档仍须拒绝：无依据或与已确认资料冲突的材质成分、含量、尺寸容量、型号SKU等客观参数；价格、折扣、库存、销量、排名、促销期限等交易信息；认证、官方背书、测评、医疗功效；量化效果或确定性效果保证，如“保证瘦十斤”“绝对不起球”“永久保温”“百分百防水”。这些不能降为一般卖点提醒，使用“感觉”“据说”等措辞也不能豁免。'
  + '禁止与商品图或已确认事实冲突，品牌身份和明确外观须保持一致；用户明确填写的禁止表述始终有效。普通生活场景不算商品事实。'
  + '编号事实用于追溯客观商品信息，不要求每一句主观赞美、修辞或第二档表达都对应一个事实编号；引用编号本身不构成证据。';

export function claimWarnings(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10 || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 400)) {
    throw new Error('营销表达提醒须为最多 10 条、每条不超过 400 字的文本');
  }
  return [...new Set((value as string[]).map(item => item.trim()))];
}
