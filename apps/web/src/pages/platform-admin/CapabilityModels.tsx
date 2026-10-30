import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Save } from 'lucide-react';
import { platformDataClient } from '../../services/data/platform-data-client';
import type { PlatformAiCapability, PlatformAiCapabilityConfig } from '../../features/workspace/types';

export const capabilityLabels: Record<PlatformAiCapability, { title: string; protocol: string }> = {
  storyboard: { title: '分镜脚本生成', protocol: 'Chat Completions' },
  video_analysis: { title: '视频 AI 分析', protocol: 'Chat Completions · 需支持图片输入' },
  video_generation: { title: '视频生成', protocol: 'Videos · 异步任务 / 商品参考图' },
  transcription: { title: '口播转写', protocol: 'Audio Transcriptions · 分段时间戳' },
  speech: { title: '配音合成', protocol: 'Audio Speech · WAV' },
  transcript_proofread: { title: '口播文案校对', protocol: 'Chat Completions' },
};

export function CapabilityModelForm({ config, onSaved }: { config: PlatformAiCapabilityConfig; onSaved: (saved: PlatformAiCapabilityConfig) => void | Promise<void> }) {
  const suggested = !config.configured ? config.sources?.find(source => source.id === config.suggestedSourceConfigId) : undefined;
  const [sourceConfigId, setSourceConfigId] = useState(suggested?.id ?? '');
  const source = config.sources?.find(item => item.id === sourceConfigId);
  const [baseUrl, setBaseUrl] = useState(suggested?.baseUrl ?? config.baseUrl);
  const [model, setModel] = useState(suggested?.model ?? config.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(config.enabled);
  const [voice, setVoice] = useState(suggested?.voice ?? config.voice);
  const [message, setMessage] = useState('');
  const label = capabilityLabels[config.capability];
  const save = useMutation({
    mutationFn: () => platformDataClient.admin!.aiCapabilities.save(config.capability, { baseUrl: baseUrl.trim(), model: model.trim(), enabled, ...(sourceConfigId ? { sourceConfigId } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}), ...(config.capability === 'speech' ? { voice: voice.trim() } : {}) }),
    onSuccess: async ({ config: saved }) => {
      await onSaved(saved);
      setApiKey('');
      setMessage(saved.enabled ? '已保存并启用' : '已保存并停用');
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : '保存失败'),
  });
  useEffect(() => {
    setSourceConfigId(suggested?.id ?? '');
    setBaseUrl(suggested?.baseUrl ?? config.baseUrl); setModel(suggested?.model ?? config.model ?? '');
    setEnabled(config.enabled); setVoice(suggested?.voice ?? config.voice); setApiKey('');
  }, [config.baseUrl, config.model, config.enabled, config.voice, config.configured, suggested?.id, suggested?.baseUrl, suggested?.model, suggested?.voice]);
  const selectSource = (id: string) => {
    const selected = config.sources?.find(item => item.id === id);
    setSourceConfigId(id); setBaseUrl(selected?.baseUrl ?? config.baseUrl);
    setModel(selected?.model ?? config.model ?? ''); setVoice(selected?.voice ?? config.voice);
    setApiKey(''); setMessage('');
  };
  const submit = (event: FormEvent) => { event.preventDefault(); setMessage(''); save.mutate(); };

  return <form className="platform-admin-capability" onSubmit={submit} onChange={() => setMessage('')} aria-label={`${label.title}配置`}>
    <header className="platform-admin-capability-heading"><div><h4>{label.title}</h4><span>{config.enabled ? '专用共享已启用' : '专用共享未启用'}{enabled !== config.enabled ? enabled ? '（启用待保存）' : '（停用待保存）' : ''} · {label.protocol}</span></div><label className="platform-admin-capability-toggle"><input type="checkbox" checked={enabled} disabled={save.isPending} onChange={event => { setEnabled(event.target.checked); setMessage(''); }} aria-label={`允许其他用户共用${label.title}`} />允许其他用户共用</label></header>
    <OperationProgress active={save.isPending} title={'正在保存' + label.title + '配置'} />
    <fieldset className="platform-admin-config" disabled={save.isPending}>
      <label className="platform-admin-source"><span>已有模型连接</span><select value={sourceConfigId} onChange={event => selectSource(event.target.value)}>
        <option value="">{config.configured ? '平台已保存配置 / 手动填写' : '手动填写'}</option>
        {(config.sources ?? []).map(item => <option key={item.id} value={item.id} disabled={!item.hasApiKey || !item.baseUrl || !item.model}>{item.name} · {item.model}{item.id === config.suggestedSourceConfigId ? '（当前用途已选）' : ''}{!item.hasApiKey ? '（缺少密钥）' : ''}</option>)}
      </select></label>
      <label><span>Base URL</span><input value={baseUrl} readOnly={Boolean(sourceConfigId)} onChange={event => setBaseUrl(event.target.value)} placeholder="https://服务地址/v1" required={enabled} maxLength={500} /></label>
      <label><span>模型 ID</span><input value={model} onChange={event => setModel(event.target.value)} placeholder="填写服务商模型 ID" required={enabled} maxLength={200} /></label>
      <label><span>API Key <em>{sourceConfigId ? '（使用所选连接密钥）' : '（留空保持不变）'}</em></span><input type="password" value={apiKey} readOnly={Boolean(sourceConfigId)} onChange={event => setApiKey(event.target.value)} placeholder={source ? '已配置 · 服务端同步' : config.hasApiKey ? config.apiKeyMasked : '请输入该用途的 API Key'} autoComplete="new-password" required={enabled && !sourceConfigId && !config.hasApiKey} maxLength={500} /></label>
      {config.capability === 'speech' ? <label><span>音色 ID</span><input value={voice} onChange={event => setVoice(event.target.value)} placeholder="服务商音色 ID" required={enabled} maxLength={100} /></label> : null}
      <div className="platform-admin-config-actions"><button className="btn primary compact" type="submit" aria-label={`保存${label.title}`}><Save size={14} aria-hidden="true" />{save.isPending ? '保存中…' : enabled && !config.enabled ? '保存并启用' : !enabled && config.enabled ? '保存并停用' : '保存'}</button>{message ? <small role="status" className={save.isSuccess ? 'platform-admin-success' : 'platform-admin-error'}>{message}</small> : null}</div>
    </fieldset>
  </form>;
}
