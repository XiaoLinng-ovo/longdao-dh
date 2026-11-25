import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {FissionPartialClips} from '../../apps/web/src/pages/content-fission/FissionPartialClips';
import type {FissionBatchItem} from '../../apps/web/src/services/fission-batch-api';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/pages/content-fission/fission-batch.css';
const item={id:'fixture',position:0,tasks:[{id:'partial-task',stage:'generate',variant:1,status:'failed',progress:12}]} as FissionBatchItem;
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><FissionPartialClips item={item} scope="fixture" disabled={false} onRetry={()=>{document.getElementById('retry-result')!.textContent='已进入续跑确认';}}/><output id="retry-result"/></QueryClientProvider>);
