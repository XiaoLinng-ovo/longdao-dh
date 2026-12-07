import type { ReactNode } from 'react';
import { Lightbulb } from 'lucide-react';
import type { LogicStep, ProductionTip, ScriptRow } from './script-presentation';
import { scriptTimestamp } from './script-presentation';
import './fission-script.css';
import { parseCaptionContent } from '../../../../../packages/contracts/caption-content.mjs';

function CaptionContent({ value }: { value: string }) {
  const { cues, notes } = parseCaptionContent(value);
  return <>{cues.length>0&&<div className="fission-script-subtitle"><b>花字 / 字幕：</b>{cues.map((cue,index)=><p key={index}>
    {cue.startSeconds!==undefined&&<time className="fission-caption-time">{cue.startSeconds} - {cue.endSeconds} 秒</time>}<span>{cue.text}</span>
  </p>)}</div>}{notes.length>0&&<details className="fission-caption-notes"><summary>制作备注（不上屏）</summary>{notes.map((note,index)=><p key={index}>{note}</p>)}</details>}</>;
}

export function LogicBreakdown({ title, steps }: { title: string; steps: LogicStep[] }) {
  return <section className="fission-logic" aria-label={title}><h4>{title}</h4>
    {steps.length ? <ol>{steps.map((step, index) => <li key={index}><span className="fission-logic-number">{index + 1}</span><div><strong>{step.title}</strong>{step.timeRange && <time>{step.timeRange}</time>}<p>{step.description}</p></div></li>)}</ol> : <p className="fission-script-empty">待完成原视频逻辑分析</p>}
  </section>;
}
export function ProductionTips({ tips }: { tips: ProductionTip[] }) {
  return <section className="fission-production-tips" aria-label="拍摄与剪辑 Tips（加分项）"><h4><Lightbulb size={17} aria-hidden="true" />拍摄与剪辑 Tips（加分项）</h4>
    {tips.length ? <ol>{tips.map((tip, index) => <li key={index}><span>{tip.category}</span><div><strong>{tip.title}</strong><p>{tip.detail}</p></div></li>)}</ol> : <p className="fission-script-empty">该历史脚本未包含拍摄剪辑建议，重新生成后补充。</p>}
  </section>;
}
export function FissionScriptTable({ rows, original = false, showAnalysis=true, testId, renderTiming, renderVoiceover, renderExtra }: {
  rows: ScriptRow[]; original?: boolean; showAnalysis?: boolean; testId?: string;
  renderTiming?: (row: ScriptRow) => ReactNode; renderVoiceover?: (row: ScriptRow) => ReactNode; renderExtra?: (row: ScriptRow) => ReactNode;
}) {
  return <div className="fission-script-table" role="region" aria-label={original ? '原视频统一拆解表' : '仿写脚本统一分镜表'} tabIndex={0} data-testid={testId}>
    <table><colgroup><col className="script-time-column" />{showAnalysis&&<col className="script-analysis-column" />}<col className="script-visual-column" /><col className="script-voice-column" /></colgroup>
      <thead><tr><th scope="col">时间 / 结构</th>{showAnalysis&&<th scope="col">{original ? '原视频分析' : '仿写脚本分析'}</th>}<th scope="col">画面 / 镜头分配（分镜）</th><th scope="col">{original ? '口播转录（原音轨）' : '旁白 / 文案（配音 + 字幕）'}</th></tr></thead>
      <tbody>{rows.map((row, index) => <tr key={row.id}>
        <td><span className="fission-script-index">{String(index + 1).padStart(2, '0')}</span>{renderTiming ? renderTiming(row) : <time>{row.timeRange || (row.start !== undefined && row.end !== undefined ? `${scriptTimestamp(row.start)} - ${scriptTimestamp(row.end)}` : '时长待补充')}</time>}{row.logicStage && <strong className="fission-script-stage">{row.logicStage}</strong>}</td>
        {showAnalysis&&<td>{row.analysis && <p>{row.analysis}</p>}{row.sellingPoint && <p><b>卖点：</b>{row.sellingPoint}</p>}{!row.analysis && !row.sellingPoint && <span className="fission-script-empty">{original ? '该时段分析待匹配' : '分析待补充'}</span>}</td>}
        <td>{row.frame?.url && <figure><img src={row.frame.url} loading="lazy" alt={`原片采样帧 ${row.frame.timestampSeconds.toFixed(1)} 秒`} /><figcaption>采样帧 {row.frame.timestampSeconds.toFixed(1)} 秒</figcaption></figure>}<p>{row.visual || (original ? '该时段画面未采样确认' : '画面待补充')}</p>{row.camera && <p><b>运镜：</b>{row.camera}</p>}{row.transition && <p><b>转场：</b>{row.transition}</p>}{row.soundEffect && <p><b>音效：</b>{row.soundEffect}</p>}{renderExtra?.(row)}</td>
        <td>{renderVoiceover ? renderVoiceover(row) : <><p className="fission-script-voice">{row.voiceover || (original ? '该时段无已确认转录' : '口播待补充')}</p>{row.subtitle && <CaptionContent value={row.subtitle} />}</>}</td>
      </tr>)}</tbody>
    </table>{!rows.length && <p className="fission-script-empty">{original ? '待完成口播转写与镜头匹配' : '暂无分镜内容'}</p>}
  </div>;
}
