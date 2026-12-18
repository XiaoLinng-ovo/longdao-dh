import { OperationProgress } from '../../components/OperationProgress';
import { Link } from 'react-router-dom';
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Save, RefreshCw, ShieldAlert } from 'lucide-react';
import { platformDataClient } from '../../services/data/platform-data-client';
import type { PlatformAiCapabilityConfig } from '../../features/workspace/types';
import './platform-admin.css';
import { CapabilityModelForm, capabilityLabels } from './CapabilityModels';
import { UserManagement } from './UserManagement';
import { AccountGovernance } from './AccountGovernance';
import { useOptionalAuthSession } from '../../features/auth/auth-session';

export function PlatformAdminPage() {
  const queryClient = useQueryClient();
  const adminApi = platformDataClient.admin;
  const auth=useOptionalAuthSession();
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [configMessage, setConfigMessage] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const usersQuery = useQuery({
    queryKey: ['platform-admin-users'],
    queryFn: () => adminApi!.users.page ? Promise.resolve([]) : adminApi!.users.list(),
    enabled: Boolean(adminApi),
    refetchInterval: 30_000,
    refetchOnWindowFocus: 'always',
  });
  const configQuery = useQuery({
    queryKey: ['platform-admin-ai-config'],
    queryFn: () => adminApi!.aiConfig.get(),
    enabled: Boolean(adminApi),
  });
  const capabilitiesQuery = useQuery({
    queryKey: ['platform-admin-ai-capabilities'],
    queryFn: () => adminApi!.aiCapabilities.list(),
    enabled: Boolean(adminApi)&&(!auth||auth.mode!=='server'||Boolean(auth.session?.workspaceId)),
  });
  const capabilitySaved = async (saved: PlatformAiCapabilityConfig) => {
    // A refresh started before the save must not overwrite its committed result.
    await queryClient.cancelQueries({ queryKey: ['platform-admin-ai-capabilities'], exact: true });
    queryClient.setQueryData<PlatformAiCapabilityConfig[]>(['platform-admin-ai-capabilities'], current =>
      current?.map(config => config.capability === saved.capability ? { ...config, ...saved } : config));
  };
  const saveConfigMutation = useMutation({
    mutationFn: () => adminApi!.aiConfig.save({ baseUrl: baseUrl.trim(), model: model.trim(), enabled, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }),
    onSuccess: () => {
      setApiKey('');
      setConfigMessage('平台模型配置已保存');
      void configQuery.refetch();
    },
    onError: (error) => setConfigMessage(error instanceof Error ? error.message : '保存失败'),
  });

  useEffect(() => {
    if (!configQuery.data) return;
    setBaseUrl(configQuery.data.baseUrl);
    setModel(configQuery.data.model ?? '');
    setEnabled(configQuery.data.enabled);
  }, [configQuery.data]);

  const submitConfig = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setConfigMessage('');
    saveConfigMutation.mutate();
  };

  if (!adminApi) return <div className="state-page"><ShieldAlert size={42} aria-hidden="true" /><h2>仅服务端模式可用</h2><p>平台管理员控制台需要连接服务端 API。</p></div>;

  return <div className="platform-admin-page">
      <OperationProgress active={saveConfigMutation.isPending} title="正在保存平台配置" />
    <div className="page-header">
      <div><nav aria-label="平台管理"><span aria-current="page">用户与模型</span> · <Link to="/platform-admin/tasks">任务诊断</Link> · <Link to="/platform-admin/error-monitor">错误监控中心</Link></nav><h2>用户与模型控制台</h2></div>
      <button className="btn ghost" type="button" onClick={() => { void usersQuery.refetch(); void configQuery.refetch(); void capabilitiesQuery.refetch(); }} disabled={usersQuery.isFetching || configQuery.isFetching || capabilitiesQuery.isFetching}><RefreshCw size={15} aria-hidden="true" />刷新数据</button>
    </div>

    <section className="platform-admin-section" aria-labelledby="platform-capabilities-title">
      <header className="platform-admin-section-heading"><h3 id="platform-capabilities-title">AI 模型配置</h3><span>{capabilitiesQuery.data?.filter(config => config.enabled).length ?? 0} / {capabilitiesQuery.data?.length ?? 0} 项专用共享已启用</span></header>
      <label className="platform-admin-model-picker"><span>配置用途</span><select value={selectedModel} onChange={event => setSelectedModel(event.target.value)} aria-controls="platform-model-panel">
        <option value="">收起模型配置</option>
        {(capabilitiesQuery.data ?? []).map(config => <option key={config.capability} value={config.capability}>{capabilityLabels[config.capability].title} · {config.enabled ? '已启用' : '未启用'}</option>)}
        <option value="fallback">通用文本模型（备用）</option>
      </select></label>
      {capabilitiesQuery.isLoading ? <OperationProgress title="正在加载模型配置…" /> : capabilitiesQuery.error ? <div className="platform-admin-error-panel" role="alert">{capabilitiesQuery.error instanceof Error ? capabilitiesQuery.error.message : '专用模型加载失败'}</div> : null}
      {configQuery.error && <div className="platform-admin-error-panel" role="alert">{configQuery.error instanceof Error ? configQuery.error.message : '模型配置加载失败'}</div>}
      <div id="platform-model-panel" hidden={!selectedModel}>
        {/* Keep independent model drafts mounted when switching purposes. */}
        {(capabilitiesQuery.data ?? []).map(config => <div key={config.capability} hidden={selectedModel !== config.capability}><CapabilityModelForm config={config} onSaved={capabilitySaved} /></div>)}
        <div hidden={selectedModel !== 'fallback'}>
          <header className="platform-admin-capability-heading"><div><h4>通用文本模型（备用）</h4><span>{configQuery.data?.enabled ? '备用共享已启用' : '备用共享未启用'} · 未启用专用共享的聊天类任务</span></div></header>
      <form className="platform-admin-config" onSubmit={submitConfig} aria-label="通用文本模型配置">
        <label><span>Base URL</span><input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" required /></label>
        <label><span>模型</span><input value={model} onChange={(event) => setModel(event.target.value)} placeholder="模型名称" required /></label>
        <label><span>API Key <em>（留空保持不变）</em></span><input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={configQuery.data?.hasApiKey ? configQuery.data.apiKeyMasked : '请输入平台 API Key'} autoComplete="new-password" /></label>
        <label className="platform-admin-switch"><span>允许其他用户共用备用文本模型</span><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /></label>
        <div className="platform-admin-config-actions"><button className="btn primary" type="submit" disabled={saveConfigMutation.isPending || configQuery.isPending || configQuery.isError}><Save size={15} aria-hidden="true" />保存配置</button>{configMessage && <small className={configMessage.includes('已保存') ? 'platform-admin-success' : 'platform-admin-error'}>{configMessage}</small>}</div>
      </form>
        </div>
      </div>
    </section>

    <section className="platform-admin-section" aria-labelledby="platform-users-title">
      <header className="platform-admin-section-heading"><h3 id="platform-users-title">用户管理</h3>{!adminApi.users.page&&<span>共 {usersQuery.data?.length ?? 0} 个账号</span>}</header>
      {usersQuery.isPending ? <div className="state-page compact-state"><OperationProgress title="正在加载用户…" /></div> : usersQuery.error ? <div className="platform-admin-error-panel" role="alert">{usersQuery.error instanceof Error ? usersQuery.error.message : '用户列表加载失败'}</div> : <UserManagement users={usersQuery.data ?? []} />}
    </section>
    <AccountGovernance/>
  </div>;
}
