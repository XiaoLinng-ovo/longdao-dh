import { originalVisualAnchorPolicy } from './original-visual-anchor.js';

export const originalPacingPolicy =
  '短视频不能站桩，禁止慢动作，必须使用干脆利落的连贯动作，每2-3秒必须有景别变化（特写/中景/全景交替）。'
  + '一个8秒片段必须包含2-3个不同的动作或视角切换，用明确时间段写出动作、景别和结束状态，不用缓慢转动、长时间站定或重复同一画面凑时长。'
  + '支持2秒、3秒的模型优先分段生成并在后期硬切；每段仍须使用videoGeneration.allowedShotDurations的真实档位，总时长必须准确。'
  + '模型最低档位较长时，在合法片段内按2-3秒安排动作和景别推进，不伪造不支持的短时长，不生成更长视频再拉伸或变速。'
  + '短片可用多个快剪镜头围绕同一个核心表达，动作与视角变化不等于新增卖点；商品身份、用户限制、可执行性和口播阅读预算仍须遵守。';

export function originalPacingBeats(durationSeconds: number) {
  const frames = ['特写', '中景', '全景', '特写'];
  const count = Math.ceil(durationSeconds / 3);
  let cursor = 0;
  return Array.from({ length: count }, (_, index) => {
    const start = cursor;
    cursor += Math.ceil((durationSeconds - cursor) / (count - index));
    return { start, end: cursor, action: frames[index % frames.length] + '，干脆利落地完成当前展示动作', endState: '本段动作完成，准备切换景别' };
  });
}

export const originalStagingPolicy = originalVisualAnchorPolicy + originalPacingPolicy +
  '分镜展示方式按镜头独立设计和核对，不要求所有镜头都有人物或都没有人物。允许第1镜头用平铺、挂拍或隐藏支撑展示商品，第2镜头切到新创作的模特穿着同一商品；人物、姿态、景别和场景可在切镜处合理变化，这本身不是商品事实冲突或内容适配阻断问题。'
  + '商品参考图用于约束商品身份、颜色、版型、纹理及细节；参考图没有人物、经过移除真人或采用隐藏支撑，不等于用户禁止在后续视频镜头安排模特。不得复制原片人物身份或虚构代言。'
  + '每个镜头的visual和videoPrompt必须对齐：明确本镜头是模特上身、手部展示还是无出镜人物的商品展示；不能同一镜头一边要求穿在模特身上，一边又要求无人物或用隐藏支撑撑起空衣。performanceDirection须按镜头说明人物安排，或只描述配音；不能把某一镜头的无人物安排扩展成全片禁令。明确适用于全片的无人物设定仍须与所有镜头一致。用户明确提供的全片禁止人物、禁止模特或其他限制始终有效，不得以镜头独立为由绕过。'
  + '相邻镜头以同款商品的颜色、版型和细节一致为前提，协调主体位置、景别、光线和运动方向；通过商品细节或相近构图的自然切镜衔接商品展示与模特上身，不要求在同一镜头内瞬间穿衣、人物凭空出现或商品变形。每个videoPrompt须写清本镜头的开场、主要动作和结束状态，transition仅给出可执行的剪辑衔接建议，不声称分段生成可严格锁帧或保证无缝。'
  + '审核时不得仅因不同镜头展示主体不同、参考图没有人物或未保证无缝转场而判不通过；同一镜头真实的互斥指令、与用户明确限制相悖或无法在时长内完成的动作仍须指出具体位置和修改方向，不能静默改写已确认分镜。';
