import { Plus,Trash2 } from 'lucide-react';
import type { EditableDirectorPlan } from './director-shot-editor';

export function DirectorShotEditor({plan,onChange}:{plan:EditableDirectorPlan;onChange:(plan:EditableDirectorPlan)=>void}){
  const field=(label:string,value:string,change:(value:string)=>void,maxLength=400)=><label>{label}<textarea maxLength={maxLength} value={value} onChange={event=>change(event.target.value)}/></label>;
  const update=(patch:Partial<EditableDirectorPlan>)=>onChange({...plan,...patch});
  const camera=(patch:Partial<EditableDirectorPlan['cameraPlan']>)=>update({cameraPlan:{...plan.cameraPlan,...patch}});
  return <div className="director-shot-editor">
    {field('镜头目的',plan.purpose,value=>update({purpose:value}),150)}
    {field('主体与商品',plan.subject,value=>update({subject:value}))}
    {field('场景',plan.setting,value=>update({setting:value}))}
    {field('开场状态',plan.openingState,value=>update({openingState:value}),300)}
    <fieldset><legend>动作时间轴</legend>{plan.actionBeats.map((beat,index)=><div className="director-action-beat" key={index}>
      <div className="director-action-timing"><label>开始秒数<input type="number" aria-label={'动作'+(index+1)+'开始秒数'} min={0} max={plan.durationSeconds} step={0.1} value={beat.start} onChange={e=>update({actionBeats:plan.actionBeats.map((item,i)=>i===index?{...item,start:Number(e.target.value)}:item)})}/></label>
      <label>结束秒数<input type="number" aria-label={'动作'+(index+1)+'结束秒数'} min={0} max={plan.durationSeconds} step={0.1} value={beat.end} onChange={e=>update({actionBeats:plan.actionBeats.map((item,i)=>i===index?{...item,end:Number(e.target.value)}:item)})}/></label>
      <button type="button" className="btn outline small icon" title="删除动作" aria-label={'删除动作'+(index+1)} disabled={plan.actionBeats.length===1} onClick={()=>{const beats=plan.actionBeats.filter((_,i)=>i!==index);update({actionBeats:beats.map((item,i)=>({...item,start:i*plan.durationSeconds/beats.length,end:(i+1)*plan.durationSeconds/beats.length}))});}}><Trash2 size={16}/></button></div>
      {field('动作'+(index+1),beat.action,value=>update({actionBeats:plan.actionBeats.map((item,i)=>i===index?{...item,action:value}:item)}),80)}
      {field('动作'+(index+1)+'结束状态',beat.endState,value=>update({actionBeats:plan.actionBeats.map((item,i)=>i===index?{...item,endState:value}:item)}),80)}
    </div>)}<button type="button" className="btn outline small" disabled={plan.actionBeats.length>=4} onClick={()=>{const beats=[...plan.actionBeats,{start:0,end:plan.durationSeconds,action:'',endState:''}];update({actionBeats:beats.map((beat,index)=>({...beat,start:index*plan.durationSeconds/beats.length,end:(index+1)*plan.durationSeconds/beats.length}))});}}><Plus size={16}/>添加动作</button></fieldset>
    <div className="director-camera-fields"><label>景别<select aria-label="景别" value={plan.cameraPlan.framing} onChange={e=>camera({framing:e.target.value as EditableDirectorPlan['cameraPlan']['framing']})}>{[['wide','全景'],['medium','中景'],['close-up','近景'],['macro','微距']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <label>运镜<select aria-label="运镜" value={plan.cameraPlan.movement} onChange={e=>{const movement=e.target.value as EditableDirectorPlan['cameraPlan']['movement'];camera({movement,speed:movement==='static'?'static':plan.cameraPlan.speed==='static'?'slow':plan.cameraPlan.speed});}}>{[['static','固定'],['push-in','推进'],['pull-out','拉远'],['pan-left','左摇'],['pan-right','右摇'],['tilt-up','上摇'],['tilt-down','下摇'],['orbit','环绕'],['track','跟随']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <label>运镜速度<select aria-label="运镜速度" value={plan.cameraPlan.speed} disabled={plan.cameraPlan.movement==='static'} onChange={e=>camera({speed:e.target.value as EditableDirectorPlan['cameraPlan']['speed']})}>{(plan.cameraPlan.movement==='static'?[['static','静止']]:[['slow','慢'],['moderate','中'],['fast','快']]).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label></div>
    {field('运镜目标',plan.cameraPlan.target,value=>camera({target:value}),200)}
    {field('结束状态',plan.endingState,value=>update({endingState:value}),300)}
    {field('人物表演',plan.performance,value=>update({performance:value}))}
    {field('口播情绪',plan.delivery.emotion,value=>update({delivery:{...plan.delivery,emotion:value}}),80)}
    {field('重音词',plan.delivery.emphasis.join('\n'),value=>update({delivery:{...plan.delivery,emphasis:value.split('\n')}}),155)}
    {field('停顿词',plan.delivery.pauseAfter.join('\n'),value=>update({delivery:{...plan.delivery,pauseAfter:value.split('\n')}}),155)}
    {field('音乐方向',plan.soundDesign.music,value=>update({soundDesign:{...plan.soundDesign,music:value}}))}
    {field('音效',plan.soundDesign.effects.join('\n'),value=>update({soundDesign:{...plan.soundDesign,effects:value.split('\n')}}),323)}
    <label>转场<select aria-label="转场" value="cut" disabled><option value="cut">硬切</option></select></label>
    {field('连续性分组',plan.continuityGroup,value=>update({continuityGroup:value}),80)}
  </div>;
}
