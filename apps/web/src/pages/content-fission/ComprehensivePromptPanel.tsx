import { useEffect, useState } from 'react';
import { RefreshCw, Save } from 'lucide-react';

type Brief = { version:1; fingerprint:string; prompt:string; advisoryNotes:string[] };
export function ComprehensivePromptPanel({ value, disabled, onSave, onReintegrate, onDirtyChange }: {
  value:Brief; disabled:boolean; onSave:(value:Brief)=>void; onReintegrate:()=>void; onDirtyChange:(dirty:boolean)=>void;
}) {
  const [prompt,setPrompt]=useState(value.prompt);
  const dirty=prompt!==value.prompt;
  useEffect(()=>{setPrompt(value.prompt);},[value.fingerprint,value.prompt]);
  useEffect(()=>{onDirtyChange(dirty);},[dirty,onDirtyChange]);
  useEffect(()=>()=>onDirtyChange(false),[onDirtyChange]);
  return <details className="comprehensive-prompt-panel">
    <summary>综合创作提示词</summary>
    <label>创作任务<textarea aria-label="综合创作提示词" rows={12} maxLength={24000} disabled={disabled} value={prompt} onChange={event=>setPrompt(event.target.value)}/></label>
    {!!value.advisoryNotes.length&&<ul>{value.advisoryNotes.map((note,index)=><li key={index}>{note}</li>)}</ul>}
    <div className="creative-output-actions">
      <button type="button" className="btn outline" disabled={disabled||!dirty||!prompt.trim()} onClick={()=>onSave({...value,prompt})}><Save size={16}/>保存提示词</button>
      <button type="button" className="btn outline" disabled={disabled||dirty} onClick={onReintegrate}><RefreshCw size={16}/>重新整合并创作</button>
    </div>
  </details>;
}
