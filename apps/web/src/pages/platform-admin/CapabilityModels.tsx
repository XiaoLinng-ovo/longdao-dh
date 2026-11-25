import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { PlugZap, Save } from 'lucide-react';
import { platformDataClient } from '../../services/data/platform-data-client';
import type { PlatformAiCapability, PlatformAiCapabilityConfig } from '../../features/workspace/types';

export const capabilityLabels: Record<PlatformAiCapability, { title: string; protocol: string }> = {
  storyboard: { title: '分镜脚本生成', protocol: 'Chat Completions' },
  video_analysis: { title: '视频 AI 分析', protocol: 'Chat Completions · 需支持图片输入' },
  video_generation: { title: '视频生成', protocol: 'Videos · 异步任务 / 商品参考图' },
  transcription: { title: '口播转写', protocol: 'Audio Transcriptions · 分段时间戳' },
  speech: { title: '配音合成', protocol: 'Audio Speech · WAV' },
  transcript_proofread: { title: '口播文案校对', protocol: 'Chat Completions' },
  reference_image_edit: { title: '图片优化', protocol: 'Images Edits · 需支持图片编辑及 Base64 输出' },
};

export function CapabilityModelForm({ config, onSaved }: { config: PlatformAiCapabilityConfig; onSaved: (saved: PlatformAiCapabilityConfig) => void | Promise<void> }) {
  const suggested = !config.configured ? config.sources?.find(source => source.id === config.suggestedSourceConfigId) : undefined;
  const savedId = config.sourceConfigId ?? '';
  const initialId = savedId || suggested?.id || '';
  const [sourceConfigId, setSourceConfigId] = useState(initialId);
  const source = config.sources?.find(item => item.id === sourceConfigId);
  const current = sourceConfigId === savedId;
  const usable = Boolean(source && (source.usable ?? (source.hasApiKey && source.baseUrl && source.model)));
  const [enabled, setEnabled] = useState(config.enabled);
  const [voice, setVoice] = useState(suggested?.voice ?? config.voice);
  const [message, setMessage] = useState('');
  const label = capabilityLabels[config.capability];
  const probe = useMutation({ mutationFn: ({ id }: { id: string; revision?: number }) => platformDataClient.aiModels.testConnection(id) });
  const tested = probe.variables?.id === sourceConfigId && probe.variables?.revision === source?.revision;
  const save = useMutation({
    mutationFn: () => platformDataClient.admin!.aiCapabilities.save(config.capability, { enabled,
      ...(sourceConfigId && usable ? { sourceConfigId } : !sourceConfigId && savedId ? { sourceConfigId: null } : {}),
      ...(config.capability === 'speech' ? { voice: voice.trim() } : {}) }),
    onSuccess: async ({ config: saved }) => {
      await onSaved(saved);
      setMessage(saved.enabled ? '已保存并启用' : '已保存并停用');
    },
    onError: (error) => setMessage(error instanceof Error ? error.message : '保存失败'),
  });
  useEffect(() => {
    setSourceConfigId(initialId);
  }, [initialId]);
  useEffect(() => { setEnabled(config.enabled); }, [config.enabled]);
  useEffect(() => { setVoice(config.voice); }, [config.voice]);
  const selectSource = (id: string) => {
    const selected = config.sources?.find(item => item.id === id);
    setSourceConfigId(id);
    if (!config.configured) setVoice(selected?.voice ?? config.voice);
    probe.reset(); setMessage('');
  };
  const canSave = !enabled || usable || (current && (config.sourceStatus === 'bound' || (config.enabled && (config.sourceStatus === 'legacy' || (!config.sourceStatus && config.hasApiKey)))));
  const submit = (event: FormEvent) => { event.preventDefault(); if (canSave && !save.isPending) { setMessage(''); save.mutate(); } };
  const updatedAt = current ? config.configUpdatedAt : source?.updatedAt;
  const revision = current ? config.sourceRevision : source?.revision;

  return <form className="platform-admin-capability" onSubmit={submit} onChange={() => setMessage('')} aria-label={`${label.title}配置`}>
    <header className="platform-admin-capability-heading"><div><h4>{label.title}</h4><span>{config.enabled ? '专用共享已启用' : '专用共享未启用'}{enabled !== config.enabled ? enabled ? '（启用待保存）' : '（停用待保存）' : ''} · {label.protocol}</span></div><label className="platform-admin-capability-toggle"><input type="checkbox" checked={enabled} disabled={save.isPending} onChange={event => { setEnabled(event.target.checked); setMessage(''); }} aria-label={`允许其他用户共用${label.title}`} />允许其他用户共用</label></header>
    <OperationProgress active={save.isPending} title={'正在保存' + label.title + '配置'} />
    <fieldset className="platform-admin-config" disabled={save.isPending}>
      <label className="platform-admin-source"><span>已有模型连接</span><select value={sourceConfigId} onChange={event => selectSource(event.target.value)}>
        <option value="">{savedId ? '停用并解除绑定' : config.configured ? '保留旧版平台配置' : '请选择已配置的连接'}</option>
        {savedId && !config.sources?.some(item => item.id === savedId) ? <option value={savedId}>{config.sourceName ?? '当前连接'}（不可选或不在当前工作区）</option> : null}
        {(config.sources ?? []).map(item => <option key={item.id} value={item.id} disabled={!(item.usable ?? (item.hasApiKey && item.baseUrl && item.model))}>{item.name} · {item.model}{!item.hasApiKey ? '（缺少密钥）' : ''}</option>)}
      </select></label>
      <label><span>Base URL</span><input readOnly value={source?.baseUrl ?? (current ? config.baseUrl : '')} /></label>
      <label><span>模型 ID</span><input readOnly value={source?.model ?? (current ? config.model ?? '' : '')} /></label>
      <label><span>API Key</span><input readOnly value={(source?.hasApiKey ?? (current && config.hasApiKey)) ? '已配置 · 不显示密钥' : '未配置'} /></label>
      {config.capability === 'speech' ? <label><span>音色 ID</span><input value={voice} onChange={event => setVoice(event.target.value)} placeholder="服务商音色 ID" required={enabled} maxLength={100} /></label> : null}
      <div className="platform-admin-source">
        {current && (config.sourceStatus === 'unavailable' || config.sourceStatus === 'incomplete') ? <small className="platform-admin-error">当前连接不可用，请修复或替换连接。</small> : null}
        {current && !savedId && config.configured ? <small>旧版配置未绑定，继续保留原模型；请选择连接后保存以启用同步。</small> : null}
        {!current && source && config.configured ? <small>待替换：{config.model || '未设置'} → {source.model}</small> : null}
        {current && savedId && config.sourceStatus === 'bound' ? <small>已绑定 · 随连接更新{revision ? ` · v${revision}` : ''}{updatedAt ? ` · ${new Date(updatedAt).toLocaleString()}` : ''}</small> : null}
      </div>
      <div className="platform-admin-config-actions"><button className="btn primary compact" type="submit" disabled={!canSave} aria-label={`保存${label.title}`}><Save size={14} aria-hidden="true" />{save.isPending ? '保存中…' : enabled && !config.enabled ? '保存并启用' : !enabled && config.enabled ? '保存并停用' : '保存'}</button>
        {usable && source ? <button className="btn ghost compact" type="button" disabled={probe.isPending} onClick={() => probe.mutate({ id: source.id, revision: source.revision })}><PlugZap size={14} aria-hidden="true" />{probe.isPending ? '检查中…' : '检查模型列表'}</button> : null}
        {message ? <small role="status" className={save.isSuccess ? 'platform-admin-success' : 'platform-admin-error'}>{message}</small> : null}
        {tested && probe.isSuccess ? <small role="status">{probe.data.modelAvailable ? '模型已列出' : '模型未列出（服务商可能支持别名）'}；未验证生成能力</small> : null}
        {tested && probe.isError ? <small role="alert" className="platform-admin-error">{probe.error instanceof Error ? probe.error.message : '检查失败'}</small> : null}
      </div>
    </fieldset>
  </form>;
}
