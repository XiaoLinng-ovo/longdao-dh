import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState, type ReactNode } from 'react';
import { Card } from '../../components/ui';
import { fissionPipelineApi, type SpeechConfiguration, type SpeechSettings, type SpeechGatewayStatus, type SpeechTestResult } from '../../services/fission-pipeline-api';
import { FissionScriptTable, LogicBreakdown } from './FissionScriptTable';
import { sourceScriptRows, type LogicStep, type SourceShot } from './script-presentation';
import type { AnalysisFramePreview } from './FissionAnalysis';

export type Transcript = { model: string; segments: { start: number; end: number; text: string }[] };
export type ShotMatch = SourceShot;

export function FissionPipelinePanel({ transcript, matches, busy, disabled, onAnalyze, reviewPanel, analyzing = busy, status, analysisError, resume = false, retry = false, activity, logicSteps = [], frames = [] }: {
  transcript: Transcript | null; matches: ShotMatch[]; busy: boolean; disabled: boolean; onAnalyze(): void; reviewPanel?: ReactNode;
  analyzing?: boolean; status?: string; analysisError?: string; resume?: boolean; retry?: boolean;
  activity?: ReactNode;
  logicSteps?: LogicStep[]; frames?: AnalysisFramePreview[];
}) {
  const [config, setConfig] = useState<SpeechConfiguration | null>(null);
  const [draft, setDraft] = useState<SpeechSettings | null>(null);
  const [error, setError] = useFailureState('裂变流程操作', true);
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const [gateway, setGateway] = useState<SpeechGatewayStatus | null>(null);
  const [testing, setTesting] = useState(false);
  const [sample, setSample] = useState<SpeechTestResult | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fissionPipelineApi.diagnostic<SpeechGatewayStatus>('speech-status', controller.signal).then(setGateway).catch(() => {
      if (!controller.signal.aborted) setGateway({ ready: false, message: '语音服务未连接，请检查管理员分配的模型连接', models: [], voices: [] });
    });
    return () => controller.abort();
  }, []);
  async function diagnose(runInference: boolean) {
    setTesting(true); setError(''); setSaved(''); setSample(null);
    try {
      const status = await fissionPipelineApi.diagnostic<SpeechGatewayStatus>('speech-status');
      setGateway(status);
      if (!status.ready) throw new Error(status.message || '语音服务未就绪');
      if (runInference) setSample(await fissionPipelineApi.diagnostic<SpeechTestResult>('speech-test'));
    } catch (cause) { setError(cause instanceof Error ? cause.message : '语音测试失败'); }
    finally { setTesting(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    void fissionPipelineApi.request('GET', undefined, controller.signal).then(value => {
      setConfig(value); setDraft({ configId: value.configId, transcriptionModel: value.transcriptionModel, speechModel: value.speechModel, voice: value.voice });
    }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '语音配置读取失败'); });
    return () => controller.abort();
  }, []);
  const dirty = Boolean(config && draft && (Object.keys(draft) as (keyof SpeechSettings)[]).some(key => draft[key] !== config[key]));
  async function save() {
    if (!draft) return;
    setSaving(true); setError(''); setSaved('');
    try { await fissionPipelineApi.request('PUT', draft); setConfig(current => current ? { ...current, ...draft } : current); setSaved('语音配置已保存'); setSample(null); setGateway(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败'); }
    finally { setSaving(false); }
  }
  return <Card title="口播与镜头" subtitle={activity ? undefined : transcript ? '口播转写已完成' : '待转写'} className="mt">
    {activity ?? <OperationProgress active={analyzing} title="正在转写口播与匹配镜头" />}
    <OperationProgress active={saving || testing} title={testing ? '正在检查转写与配音服务' : '正在保存语音配置'} />
    <div className="fission-pipeline">
      {config?.canEdit ? <details>
        <summary>语音模型配置</summary>
        {draft && config ? <fieldset disabled={!config.canEdit || saving || busy || testing} className="fission-audio-fields">
          <label>接口连接<select value={draft.configId} onChange={e => setDraft({ ...draft, configId: e.target.value })}>
            <option value="">工作区默认连接</option>{config.connections.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>转写模型<input value={draft.transcriptionModel} onChange={e => setDraft({ ...draft, transcriptionModel: e.target.value })} /></label>
          <label>配音模型<input value={draft.speechModel} onChange={e => setDraft({ ...draft, speechModel: e.target.value })} /></label>
          <label>中文音色<input list="local-speech-voices" value={draft.voice} onChange={e => setDraft({ ...draft, voice: e.target.value })} /><datalist id="local-speech-voices">{gateway?.voices.map(voice => <option key={voice.id} value={voice.id}>{voice.gender === 'female' ? '中文女声' : '中文男声'}</option>)}</datalist></label>
          {config.canEdit && <button className="btn outline small" disabled={!dirty || !draft.transcriptionModel.trim() || !draft.speechModel.trim() || !draft.voice.trim()} onClick={() => void save()}>{saving ? '保存中…' : '保存语音配置'}</button>}
        </fieldset> : <p>语音配置暂不可用</p>}
        {config?.platformManaged && <p>转写与配音由平台按用途独立分配，在管理员页面修改。</p>}
        <p role="status">{gateway ? gateway.ready ? (gateway.busy ? '语音服务正在处理任务' : gateway.message || '转写与配音已配置') : gateway.message : '语音服务未检查'}</p>
        <div className="inline-actions">
          <button type="button" className="btn outline small" disabled={testing || saving || busy || dirty || !config} onClick={() => void diagnose(false)}>检查连接</button>
          {(config?.canTest ?? config?.canEdit) && <button type="button" className="btn outline small" disabled={testing || saving || busy || dirty} onClick={() => void diagnose(true)}>{testing ? '正在检查语音服务…' : '测试转写与配音试听（可能计费）'}</button>}
        </div>
        {testing && <p>正在运行本机语音测试，请稍候。</p>}
        {sample && <div className="fission-speech-sample">
          <p>试听文案：{sample.sampleText}</p>
          <audio controls preload="none" aria-label="中文配音试听" src={'data:audio/wav;base64,' + sample.audioBase64} />
          <p>实际转写：{sample.transcript.text}</p>
          <p>音频 {sample.durationSeconds.toFixed(1)} 秒 · 测试耗时 {sample.elapsedSeconds.toFixed(1)} 秒 · {sample.transcript.segments.length} 个时间戳分段</p>
        </div>}
      </details> : config && <p className="fission-model-user-status" role="status">转写与配音配置已由平台统一管理，可直接使用。</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {analysisError && <p className="form-error" role="alert">{analysisError}</p>}
      {status && <p role="status" data-testid="content.audio.status">{status}</p>}
      {saved && <p role="status">{saved}</p>}
      <button className="btn primary" data-testid="content.audio.analyze" disabled={busy || disabled || saving || testing || dirty || !config} onClick={onAnalyze}>{analyzing ? '分析中…' : resume ? '继续查看口播分析' : retry ? transcript ? '重试镜头匹配' : '重试口播分析' : transcript ? '重新转写与匹配' : '口播转写与镜头匹配'}</button>
      <LogicBreakdown title="原视频爆款逻辑拆解" steps={logicSteps} />
      {(reviewPanel || transcript || matches.length > 0) && <div className="fission-pipeline-results is-single is-unified" data-testid="content.audio.results">
        {reviewPanel}
        {!reviewPanel && <div data-testid="content.shot.matches"><FissionScriptTable original rows={sourceScriptRows(transcript?.segments ?? [], matches, frames)} testId="content.transcript" /></div>}
      </div>}
    </div>
  </Card>;
}
