import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FissionTasks, type StoryboardDetail } from '../../apps/web/src/pages/content-fission/FissionTasks';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/pages/content-fission/fission-batch.css';
import '../../apps/web/src/pages/content-fission/fission-script.css';

const initial:StoryboardDetail={variants:[
  {title:'日常穿搭',shots:[{durationSeconds:5,visual:'展示圆领针织运动服',voiceover:'太好看了，穿搭直接拿捏',subtitle:'越看越喜欢'}]},
  {title:'冬日穿搭',shots:[{durationSeconds:5,visual:'衣领与袖口特写',voiceover:'保暖又好看',subtitle:'日常穿搭'}]},
]};
const reminder='第1镜头口播“保暖”缺少已确认资料，可补充商品说明核实';
function Fixture(){
  const [bundle,setBundle]=useState(initial),[confirmed,setConfirmed]=useState(false),[error,setError]=useState(''),[toast,setToast]=useState('');
  const [warnings,setWarnings]=useState([{variantIndex:1,message:reminder}]);
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  const notify=(message:string)=>{clearTimeout(timer.current);setToast(message);timer.current=setTimeout(()=>setToast(''),3500);};
  return <>
    {toast&&<div role="status" aria-label="顶部提示" style={{position:'fixed',top:12,left:'50%',transform:'translateX(-50%)',maxWidth:'calc(100% - 24px)',padding:12,background:'#fff',border:'1px solid #adb8b3',borderRadius:6,zIndex:100}}>{toast}</div>}
    <FissionTasks storyboard operatorMode targetCount={2} storyboardDetail={bundle} storyboardWarnings={warnings} storyboardConfirmed={confirmed} confirmationError={error} onNotify={notify}
      onStoryboard={()=>{}} onStoryboardSave={detail=>{setBundle(detail);setConfirmed(false);setError('');setWarnings([]);}}
      onStoryboardConfirm={()=>{
        if(bundle.variants?.some(plan=>plan.shots?.some(shot=>shot.voiceover?.includes('永久保温')))){
          const message='第1镜头口播“永久保温”包含无依据的确定性效果保证';setError(message);notify(message);return;
        }
        setWarnings((bundle.variants??[]).flatMap((plan,variantIndex)=>plan.shots?.some(shot=>shot.voiceover?.includes('保暖'))?[{variantIndex,message:reminder}]:[]));
        setConfirmed(true);setError('');
      }}/>
  </>;
}
const container=document.getElementById('root')!;
const root=import.meta.hot?.data.root??createRoot(container);
if(import.meta.hot)import.meta.hot.data.root=root;
root.render(<Fixture/>);
