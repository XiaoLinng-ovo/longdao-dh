import React from 'react';
import { createRoot } from 'react-dom/client';
import { FissionStageActivity } from '../../apps/web/src/pages/content-fission/FissionStageActivity';
import '../../apps/web/src/styles.css';

createRoot(document.getElementById('root')!).render(<main style={{padding:16,maxWidth:1100,margin:'auto'}}>
  <FissionStageActivity stage="transcript" displayName="参考视频理解" state={{tasks:[{
    id:'reference',status:'degraded',progress:60,error:'Internal reference error',errorCode:'SHOT_MATCH_INVALID',
    referenceAnalysis:{status:'unavailable',basis:'product-only',warnings:['REFERENCE_OUTPUT_UNAVAILABLE']},
  }]}} />
  <FissionStageActivity stage="storyboard" displayName="新脚本创作" state={{tasks:[{
    id:'storyboard',status:'running',progress:0,progressInfo:{kind:'units',stage:'正在根据商品资料创作',completed:1,total:2},
  }]}} />
</main>);
