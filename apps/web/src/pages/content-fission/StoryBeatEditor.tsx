export type EditableStoryTimeline = { beats: Array<{
  id: string; range: { startSeconds: number; endSeconds: number };
  visual: string; action: string; openingState: string; endingState: string;
  camera: { framing: string; movement: string; speed: string; target: string };
}> };

export function StoryBeatEditor({timeline,start,duration,onChange}:{
  timeline: EditableStoryTimeline; start:number; duration:number; onChange:(value:EditableStoryTimeline)=>void;
}) {
  const update=(id:string,patch:Partial<EditableStoryTimeline['beats'][number]>)=>
    onChange({...timeline,beats:timeline.beats.map(beat=>beat.id===id?{...beat,...patch}:beat)});
  return <fieldset><legend>故事节拍</legend>
    {timeline.beats.filter(beat=>beat.range.startSeconds<start+duration&&beat.range.endSeconds>start).map(beat=>
      <fieldset key={beat.id}><legend>{beat.range.startSeconds} - {beat.range.endSeconds} 秒</legend>
        {(['visual','action','openingState','endingState'] as const).map((key,index)=>
          <label key={key}>{['节拍画面','节拍动作','节拍开场状态','节拍结束状态'][index]}
            <textarea value={beat[key]} onChange={e=>update(beat.id,{[key]:e.target.value})}/>
          </label>)}
        <label>节拍景别<select value={beat.camera.framing} onChange={e=>update(beat.id,{camera:{...beat.camera,framing:e.target.value}})}>
          {[['wide','全景'],['medium','中景'],['close-up','近景'],['macro','微距']].map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
      </fieldset>)}
  </fieldset>;
}
