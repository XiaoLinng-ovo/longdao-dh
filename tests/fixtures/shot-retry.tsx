import React from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {PlatformDataProvider} from '../../apps/web/src/services/data/platform-data-provider';
import type {PlatformDataClient} from '../../apps/web/src/services/data/platform-data-client';
import {GenerationTasksPage} from '../../apps/web/src/pages/generation-tasks/GenerationTasksPage';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/pages/content-fission/fission-batch.css';

const task={id:'retry-fixture',type:'batch-fission',status:'failed',progress:37,productId:'',videoId:'',createdAt:'2026-11-23T06:11:13Z',updatedAt:'2026-11-23T06:17:09Z',parameters:{renderMode:'ai-original'},errorCode:'VIDEO_PROVIDER_JOB_FAILED',errorMessage:'上游执行凭证未激活'};
const client={generationTasks:{list:async()=>[task],versions:async()=>[],get:async()=>task}} as unknown as PlatformDataClient;
createRoot(document.getElementById('root')!).render(<MemoryRouter><QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><PlatformDataProvider client={client}><GenerationTasksPage/></PlatformDataProvider></QueryClientProvider></MemoryRouter>);
