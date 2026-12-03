export const originalVisualAnchorPolicy =
  '[全局视觉锚点] 在每版分镜提示词头部先定义一个全片共享的环境锚点，并以globalVisualAnchor非空文本返回（最多800字）。'
  + '锚点定义固定场地、主要道具位置和光源方向，例如固定木桌、左下角有笔记本电脑、左侧窗户自然光；按商品和用户要求设计，不机械照搬示例。'
  + '每个镜头的visual、videoPrompt以及结构化shotPlan.setting均须引用同一个[全局视觉锚点]并说明本镜可见部分；不得只写“同上”而省略环境依据。'
  + '锚点约束空间关系和光线，不冻结机位、景别、人物或动作；特写允许道具离开画面，反打时按空间关系理解光向，不强迫始终处于画面同侧。'
  + '允许商品平铺 -> 手部演示 -> 模特上身的连贯剪辑过渡；没有人物的参考图不限制新创作人物，但不得生造商品功效、虚构代言或违反用户明确禁令。';

export function readGlobalVisualAnchor(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > 800) {
    throw new Error('globalVisualAnchor 须为不超过800字的非空文本');
  }
  return value.trim();
}
