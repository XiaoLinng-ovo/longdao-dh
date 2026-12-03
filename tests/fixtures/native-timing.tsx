import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RecreationGenerationSettings } from '../../apps/web/src/pages/content-fission/RecreationGenerationSettings';
import { fallbackRecreationOptions } from '../../apps/web/src/pages/content-fission/recreation-options';
import { FissionStageActivity } from '../../apps/web/src/pages/content-fission/FissionStageActivity';
import { ShotRetrySummary } from '../../apps/web/src/components/ShotRetrySummary';
import '../../apps/web/src/styles.css';

function Fixture(){
  const [value,setValue]=useState(fallbackRecreationOptions);
  return <main style={{padding:16,maxWidth:1100,margin:'auto'}}>
    <RecreationGenerationSettings value={value} onChange={setValue} onDirtyChange={()=>undefined}/>
    <FissionStageActivity stage="generate" state={{tasks:[{id:'native',status:'failed',progress:20,errorCode:'ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT'}]}}/>
    <FissionStageActivity stage="generate" state={{tasks:[{id:'review',status:'failed',progress:40,errorCode:'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED',error:'实际时长超出自动适配范围，原片段已保留，不会自动重新生成'}]}}/>
    <ShotRetrySummary plans={[{reusableShots:2,regenerateShots:0,resumeShots:0,downloadShots:0,newShots:0,legacySnapshot:false,localProcessingOnly:true,shots:[{variantIndex:1,shotIndex:1,providerJobId:'saved-1',action:'reuse'},{variantIndex:1,shotIndex:2,providerJobId:'saved-2',action:'reuse'}]}]}/>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
