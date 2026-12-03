type EditableState = { actionPhase?: string; product?: { usageState?: string } };
export type EditableContinuityContract = { outgoingState?: EditableState; incomingState?: EditableState };

export function ContinuityStateEditor({contracts,onChange}:{
  contracts: EditableContinuityContract[]; onChange:(value:EditableContinuityContract[])=>void;
}) {
  const update=(index:number,side:'outgoingState'|'incomingState',key:'actionPhase'|'usageState',value:string)=>
    onChange(contracts.map((contract,i)=>i!==index?contract:{...contract,[side]:{
      ...contract[side],...(key==='actionPhase'?{actionPhase:value}:{product:{...contract[side]?.product,usageState:value}}),
    }}));
  return contracts.map((contract,index)=><fieldset key={index}>
    <legend>片段 {index+1} / {index+2} 衔接</legend>
    {(['outgoingState','incomingState'] as const).map(side=><div key={side}>
      {(['actionPhase','usageState'] as const).map(key=><label key={key}>
        {side==='outgoingState'?'前段结束':'后段开场'}{key==='actionPhase'?'动作状态':'商品状态'}
        <textarea value={(key==='actionPhase'?contract[side]?.actionPhase:contract[side]?.product?.usageState)??''}
          onChange={e=>update(index,side,key,e.target.value)}/>
      </label>)}
    </div>)}
  </fieldset>);
}
