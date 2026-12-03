import React from 'react';
import { createRoot } from 'react-dom/client';
import { FissionResults } from '../../apps/web/src/pages/content-fission/FissionResults';
import type { VideoMaterial } from '../../apps/web/src/features/workspace/types';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/pages/content-fission/fission-batch.css';

const materials: VideoMaterial[] = [{
  id: 'native-result', assetId: 'fixture-native', title: '模特上身展示', creatorName: 'AI', platform: 'Douyin', views: 0, conversionRate: 0, durationSeconds: 5,
  sourceUrl: '/__qa/native-preview.mp4', mediaRendered: true, spokenScript: '圆领条纹，日常轻松搭配。',
  generationBasis: { mediaDuration: { targetSeconds: 15, measuredSeconds: 15.648, adjusted: true }, audioSource: 'model-native', storyboardRevision: 7, confirmedAt: '2026-11-21T01:02:03Z', scriptValidation: 'passed', visualValidation: 'not-assessed' },
}, {
  id: 'legacy-result', assetId: 'fixture-legacy', title: '历史任务保留原执行方式', creatorName: 'AI', platform: 'Douyin', views: 0, conversionRate: 0, durationSeconds: 5,
  sourceUrl: '/__qa/native-preview.mp4', mediaRendered: true,
  generationBasis: { audioSource: 'tts', scriptValidation: 'unknown', visualValidation: 'not-assessed' },
}];
materials.push({...materials[0],id:'warning-result',assetId:'fixture-warning',title:'已完成，口播检查有提示',generationBasis:{audioSource:'model-native',scriptValidation:'warning',visualValidation:'not-assessed',checkWarnings:[{code:'ORIGINAL_NATIVE_SCRIPT_MISMATCH',stage:'transcription',shotIndex:1},{code:'SPEECH_TIMEOUT',stage:'text-inspection',shotIndex:2}]}});
const root = createRoot(document.getElementById('root')!);
root.render(<FissionResults results={[]} generatedMaterials={materials} onExportJson={() => {}} onPush={() => {}} />);

