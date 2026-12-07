// Operator declarations are usable creative input, not independent verification.
// Use the same interpretation during planning, review and edited-script confirmation.
export const userRequiredClaimsPolicy = '本次是独立复刻资料创作。requiredFacts中明确提供的商品结构、工艺和一般卖点是操作者声明来源，不是模型猜测，也不是系统独立核验结果。'
  + '在不与商品图、已确认资料或prohibitedClaims冲突时，可据此编写创作草稿，不因没有productId、productFactPack或第三方凭证而全部删除；例如用户明确填写的独立包装、EO处理工艺、网眼或后跟结构可按声明原意表达，不添加检测结论或效果数据。'
  + '等级标签须保留用户原始来源和语境，不从7A等标签推导检测认证、杀菌率、官方背书或确定性健康功效。无来源的新增参数、认证、医疗功效、量化效果、动态价格库存、绝对保证以及违反prohibitedClaims的内容仍须阻断；写“用户说”不能豁免这些问题。'
  + '生成时优先把可用卖点落实到实际口播或可观察画面，不能只写在sellingPoint或说明。审核时逐项区分来源、表达覆盖和实际错误：仅缺少独立核验记录在warnings，不作为needs-input或approved:false的唯一原因；未提供的卖点不能凭图或参考片补造。'
  + '用户选择的时长保持不变；时长内优先压缩非核心说明并用自然表达传达核心卖点，不强行超出口播和字幕阅读预算。无法完整容纳的子项如实记录coverage及具体待覆盖提醒，不虚报已表达，不据此要求用户先补资料，也不无限重写整稿。requiredFit检查当前实际成片是否可执行、可读，不用它重复阻断已经明确披露的时长取舍。'
  + '草稿通过不代表商品声明已核实或可直接发布；保存尚未独立核验及未覆盖项提醒，最终仍须用户确认。';

export function userRequiredClaimsContext(enabled: boolean) {
  return enabled ? { source: 'user-recreation-brief', verifiedProductFacts: false,
    independentlyVerified: false, usage: 'creative-draft-only', instruction: userRequiredClaimsPolicy } : {};
}

export function userRequiredClaimsWarnings(required: string[]): string[] {
  return required.map((claim, index) => `商品声明待核实：第${index + 1}项“${claim}”由操作者提供，系统未独立核验；脚本通过不代表该声明已获认证或可直接发布。`);
}
