import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FissionTasks, type StoryboardDetail } from '../../apps/web/src/pages/content-fission/FissionTasks';
import { validateStoryboardText, type StoryboardSaveResult, type StoryboardValidation } from '../../apps/web/src/services/storyboard-validation';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/pages/content-fission/fission-batch.css';
import '../../apps/web/src/pages/content-fission/fission-script.css';

const qa = { saves: 0, generated: 0, confirmed: 0, fail: () => {}, succeed: () => {} };
Object.assign(window, { __qa: qa });
const initial: StoryboardDetail = { variants: [
  { title: '商品展示', creativeConcept: '展示杯身与杯盖', shots: [{ durationSeconds: 5, visual: '白色杯身近景', voiceover: '轻巧杯身，随手携带', subtitle: '轻巧便携' }] },
  { title: '细节展示', creativeConcept: '突出商品细节', shots: [{ durationSeconds: 5, visual: '杯盖细节特写', voiceover: '字'.repeat(30), subtitle: '字'.repeat(29) }] },
] };
const constraints: StoryboardValidation['constraints'] = [0, 1].map(variantIndex => ({ variantIndex, shotIndex: 0, durationSeconds: 5, policyVersion: 'adaptation-v1', fields:
  (['voiceover', 'subtitle'] as const).map(field => ({ field, unit: 'characters', counting: 'codepoints-no-whitespace', limit: 25, recommended: 20 })) }));

function Fixture() {
  const [bundle, setBundle] = useState(initial), [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const validation: StoryboardValidation = { constraints, issues: [] };
  validation.issues = validateStoryboardText(bundle, validation);
  const save = (detail: StoryboardDetail) => new Promise<StoryboardSaveResult>((resolve, reject) => {
    qa.saves++;
    qa.fail = () => reject(Object.assign(new Error('该脚本已被其他页面更新'), { code: 'FISSION_DRAFT_CONFLICT', status: 409 }));
    qa.succeed = () => { setBundle(detail); resolve({ validation: { ...validation, issues: validateStoryboardText(detail, validation) }, readiness: '' }); };
  });
  return <>
    {toast && <div role="status" aria-label="顶部提示" style={{ position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)', maxWidth: 'calc(100% - 24px)', padding: 12, background: '#fff', border: '1px solid #adb8b3', borderRadius: 6, zIndex: 100 }}>{toast}</div>}
    <FissionTasks storyboard operatorMode targetCount={2} storyboardDetail={bundle} validation={validation}
      onStoryboard={() => qa.generated++} onStoryboardConfirm={() => qa.confirmed++} onStoryboardSave={save}
      onNotify={message => { clearTimeout(toastTimer.current); setToast(message); toastTimer.current = setTimeout(() => setToast(''), 3500); }} />
  </>;
}
const container = document.getElementById('root')!;
const root = import.meta.hot?.data.root ?? createRoot(container);
if (import.meta.hot) import.meta.hot.data.root = root;
root.render(<Fixture />);
