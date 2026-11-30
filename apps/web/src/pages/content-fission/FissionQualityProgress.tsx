import type { BatchTask } from '../../services/fission-batch-api';

export function FissionQualityProgress({tasks}:{tasks:BatchTask[]}) {
  const visible=tasks.filter(task=>task.audioChunks||task.visualWindows||task.narrativeFusion||task.referenceQuality||task.outputQuality);
  if(!visible.length)return null;
  return <section className="fission-quality-progress" aria-label="解析与交付质量">
    <h4>解析与交付质量</h4>
    {visible.map(task=><div key={task.id} className="fission-quality-row">
      <strong>{task.stage==='generate'?'成片复核':'参考理解'}{task.variant>0?' · 第 '+task.variant+' 版':''}</strong>
      <dl>
        {task.audioChunks&&<div><dt>口播分段</dt><dd>{task.audioChunks.completed}/{task.audioChunks.total} 段 · 已覆盖 {Math.floor(task.audioChunks.completedSeconds)} 秒</dd></div>}
        {task.visualWindows&&<div><dt>画面窗口</dt><dd>{task.visualWindows.completed}/{task.visualWindows.total}</dd></div>}
        {task.narrativeFusion&&<div><dt>全片融合</dt><dd>{task.narrativeFusion.completed}/{task.narrativeFusion.total}</dd></div>}
        {task.referenceQuality&&<div><dt>参考完整度</dt><dd>{task.referenceQuality.status==='passed'?'参考完整':task.referenceQuality.status==='warning'?'参考有限，结合商品资料继续创作':'历史参考不足，可重试继续创作'}</dd></div>}
        {task.outputQuality&&<>
          <div><dt>候选成片</dt><dd>{task.outputQuality.candidates} 条 · 质量通过 {task.outputQuality.qualified} 条</dd></div>
          <div><dt>内容复核</dt><dd>{task.outputQuality.reviewCompleted}/{task.outputQuality.reviewMaxCalls??'—'} 组</dd></div>
          {task.outputQuality.insufficient>0&&<div><dt>未通过交付</dt><dd>{task.outputQuality.insufficient} 条，候选已保留</dd></div>}
          {task.outputQuality.reviewUnknown>0&&<div><dt>执行结果未知</dt><dd>{task.outputQuality.reviewUnknown} 组，未重复请求</dd></div>}
        </>}
      </dl>
    </div>)}
  </section>;
}
