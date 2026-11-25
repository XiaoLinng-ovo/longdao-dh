import type { ShotRetryPlan } from '../services/generation-shot-retry';

const actions = {reuse:'保留已生成视频',resume:'继续查询原任务',download:'重新获取已生成视频',regenerate:'创建新任务重新生成',submit:'提交尚未生成片段'};
export function ShotRetrySummary({plans}:{plans:ShotRetryPlan[]}) {
  if(!plans.length)return null;
  const total=(key:'reusableShots'|'regenerateShots'|'resumeShots'|'downloadShots'|'newShots')=>plans.reduce((n,p)=>n+p[key],0);
  const paid=total('regenerateShots')+total('newShots');
  return <section aria-label="片段重试范围">
    <p>保留 {total('reusableShots')} 段，重新生成 {total('regenerateShots')} 段，尚未生成 {total('newShots')} 段，继续查询 {total('resumeShots')} 段，重新获取 {total('downloadShots')} 段。</p>
    <ul>{plans.flatMap((p,i)=>p.shots.map(s=><li key={i+'-'+s.variantIndex+'-'+s.shotIndex}>第 {s.variantIndex} 版 · 片段 {s.shotIndex}：{actions[s.action]}{s.reason?'（'+s.reason+'）':''}</li>))}</ul>
    {plans.every(p=>p.localProcessingOnly)?<p role="note">仅处理已保存镜头，不提交新的模型生成请求，不新增模型生成费用。</p>:paid>0?<p role="note">本次将提交 {paid} 段新的生成请求，可能再次产生算力费用，金额以算力平台报价及账单为准。原失败请求的退款单独核对，成功片段不重新生成。</p>:<p>本次不重新生成已有片段；查询及下载是否计费以算力平台规则为准。</p>}
  </section>;
}
