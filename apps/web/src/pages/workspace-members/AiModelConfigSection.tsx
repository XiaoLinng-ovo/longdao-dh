import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, PlugZap, RefreshCw } from 'lucide-react';
import { dataQueryKeys, useAiModelsQuery } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import type {
  AiModelConfig,
  AiModelConnectionTestResult,
  AiModelListResult,
} from '../../features/workspace/types';
import './AiModelConfigSection.css';
import { capabilityLabels } from '../platform-admin/CapabilityModels';

interface FormState {
  id: string | null;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  enabled: boolean;
  isDefault: boolean;
}

const EMPTY_FORM: FormState = {
  id: null,
  name: '',
  baseUrl: '',
  apiKey: '',
  model: '',
  enabled: true,
  isDefault: false,
};

type ConnectionTestState = { signature: string } & (
  | { status: 'testing' }
  | { status: 'success'; result: AiModelConnectionTestResult }
  | { status: 'error'; message: string });

function connectionSignature(config: AiModelConfig) {
  return JSON.stringify([config.id, config.revision, config.updatedAt, config.baseUrl, config.model, config.enabled]);
}

function normalizeBaseUrl(value: string) {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.endsWith('/v1') || trimmed.endsWith('/v1/')) return trimmed.replace(/\/+$/, '');
  return trimmed;
}

export function AiModelConfigSection() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const aiModelsQuery = useAiModelsQuery();
  const configs = aiModelsQuery.data ?? [];

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [models, setModels] = useState<AiModelListResult[]>([]);
  const [manualModel, setManualModel] = useState(false);
  const [message, setMessage] = useState('');
  const [isError, setIsError] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connectionTests, setConnectionTests] = useState<Record<string, ConnectionTestState>>({});

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: dataQueryKeys.aiModels('all') });
    await queryClient.invalidateQueries({ queryKey: ['platform-data'] });
    await queryClient.invalidateQueries({ queryKey: ['platform-admin-ai-capabilities'] });
  };

  const notify = (text: string, error = false) => {
    setMessage(text);
    setIsError(error);
  };

  const saveMutation = useMutation({
    mutationFn: (confirmSharedChange: boolean) => {
      const payload = {
        name: form.name.trim(),
        baseUrl: normalizeBaseUrl(form.baseUrl),
        apiKey: form.apiKey || undefined,
        model: form.model || undefined,
        enabled: form.enabled,
        isDefault: form.isDefault,
      };
      return form.id
        ? client.aiModels.update(form.id, { ...payload, ...(confirmSharedChange ? { confirmSharedChange: true } : {}) })
        : client.aiModels.create(payload);
    },
    onSuccess: async () => {
      notify(form.id ? '已更新模型配置。' : '已创建模型配置。');
      resetForm();
      await invalidate();
    },
    onError: error => notify(error instanceof Error ? error.message : '保存模型配置失败，请检查参数后重试。', true),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => client.aiModels.remove(id),
    onSuccess: async () => {
      notify('已删除模型配置。');
      await invalidate();
    },
    onError: error => notify(error instanceof Error ? error.message : '删除模型配置失败，请稍后重试。', true),
  });

  const defaultMutation = useMutation({
    mutationFn: (id: string) => client.aiModels.update(id, { isDefault: true }),
    onSuccess: async () => {
      notify('已设为默认模型。');
      await invalidate();
    },
    onError: () => notify('设置默认模型失败，请稍后重试。', true),
  });

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 4000);
    return () => window.clearTimeout(timer);
  }, [message]);

  function resetForm() {
    setForm(EMPTY_FORM);
    setModels([]);
    setManualModel(false);
  }

  function startEdit(config: AiModelConfig) {
    setForm({
      id: config.id,
      name: config.name,
      baseUrl: config.baseUrl,
      apiKey: '',
      model: config.model ?? '',
      enabled: config.enabled,
      isDefault: config.isDefault,
    });
    setModels([]);
    setManualModel(false);
  }

  async function handleTestModels() {
    const baseUrl = normalizeBaseUrl(form.baseUrl);
    const apiKey = form.apiKey.trim();
    if (!baseUrl) {
      notify('请先填写 Base URL。', true);
      return;
    }
    // 编辑已有配置时，后端只返回脱敏后的 API Key，不能把原密钥回传到浏览器。
    // 因此测试拉取必须重新输入密钥，避免把“空密钥”误报成网络故障。
    if (!apiKey) {
      notify(form.id ? '当前配置的 API Key 已脱敏，请重新输入 API Key 后再测试。' : '请先填写 API Key。', true);
      return;
    }
    setTesting(true);
    setMessage('');
    try {
      const result = await client.aiModels.testModels({ baseUrl, apiKey });
      const list = result.models ?? [];
      setModels(list);
      setManualModel(false);
      if (list.length === 0) {
        notify('接口已连通，但没有返回可用模型。');
      } else {
        if (!form.model) {
          setForm((current) => ({ ...current, model: list[0].id }));
        }
        notify(`成功拉取 ${list.length} 个模型。`);
      }
    } catch (error) {
      const detail = error instanceof Error && error.message ? `：${error.message}` : '';
      notify(`拉取模型失败${detail}`, true);
    } finally {
      setTesting(false);
    }
  }

  async function handleTestConnection(config: AiModelConfig) {
    const signature = connectionSignature(config);
    setConnectionTests((current) => ({ ...current, [config.id]: { status: 'testing', signature } }));
    try {
      const result = await client.aiModels.testConnection(config.id);
      setConnectionTests((current) => ({ ...current, [config.id]: { status: 'success', result, signature } }));
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : '未知错误，请稍后重试。';
      setConnectionTests((current) => ({ ...current, [config.id]: { status: 'error', message, signature } }));
    }
  }

  const submitting = saveMutation.isPending;
  const editingConfig = form.id ? configs.find((config) => config.id === form.id) : undefined;
  const sharedUses = editingConfig?.boundCapabilities ?? [];
  const sharedChange = Boolean(editingConfig && sharedUses.length && (
    normalizeBaseUrl(form.baseUrl) !== editingConfig.baseUrl || form.apiKey.trim() ||
    (form.model.trim() && form.model.trim() !== editingConfig.model) || form.enabled !== editingConfig.enabled
  ));

  return (
    <section className="card ai-model-config-section" aria-label="AI 大模型配置">
      <OperationProgress active={saveMutation.isPending || removeMutation.isPending || defaultMutation.isPending} title="正在保存模型配置" />
      <div className="card-header">
        <div>
          <h3>{form.id ? '编辑模型配置' : 'AI 大模型配置'}</h3>
          <p>{form.id ? `正在编辑：${form.name || editingConfig?.name || '未命名配置'}` : '配置 OpenAI 兼容接口，保存后可直接在列表中检查连通性。'}</p>
        </div>
      </div>
      <div className="card-body">
        <form className="ai-model-config-form" onSubmit={(event) => {
          event.preventDefault();
          if (sharedChange && !window.confirm(`此修改会影响：${sharedUses.map(item => capabilityLabels[item].title).join('、')}。已提交的视频镜头不会迁移到新连接。确定保存？`)) return;
          saveMutation.mutate(sharedChange);
        }}>
          <div className="ai-model-config-fields">
          <label className="ai-model-config-field">
            <span>配置名称</span>
            <input aria-label="配置名称" value={form.name} onChange={(event) => setForm((c) => ({ ...c, name: event.target.value }))} />
          </label>
          <label className="ai-model-config-field">
            <span>Base URL</span>
            <input aria-label="Base URL" value={form.baseUrl} placeholder="例如 https://api.example.com/v1" onChange={(event) => setForm((c) => ({ ...c, baseUrl: event.target.value }))} />
          </label>
          <label className="ai-model-config-field">
            <span>API Key</span>
            <input
              aria-label="API Key"
              type="password"
              value={form.apiKey}
              placeholder={form.id && editingConfig?.hasApiKey ? `已保存 ${editingConfig.apiKeyMasked}，留空则不修改` : '填写服务商 API Key'}
              onChange={(event) => setForm((c) => ({ ...c, apiKey: event.target.value }))}
            />
          </label>
          <label className="ai-model-config-field">
            <span>模型</span>
            <div className="ai-model-config-model-control">
              {models.length > 0 && !manualModel ? (
                <select
                  aria-label="模型"
                  value={form.model}
                  onChange={(event) => {
                    if (event.target.value === '') {
                      setManualModel(true);
                    } else {
                      setForm((current) => ({ ...current, model: event.target.value }));
                    }
                  }}
                >
                  {form.model && !models.some((item) => item.id === form.model) && (
                    <option value={form.model}>{form.model}（当前模型）</option>
                  )}
                  {models.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
                  <option value="">手动输入模型 ID…</option>
                </select>
              ) : (
                <input aria-label="模型" value={form.model} placeholder="例如 deepseek-chat" onChange={(event) => setForm((current) => ({ ...current, model: event.target.value }))} />
              )}
              {models.length > 0 && manualModel && (
                <button className="btn ghost ai-model-config-inline-action" type="button" onClick={() => setManualModel(false)}>从已拉取模型中选择</button>
              )}
            </div>
          </label>
          </div>

          <div className="ai-model-config-form-footer">
            <div className="ai-model-config-checks">
              <label><input type="checkbox" checked={form.enabled} onChange={(event) => setForm((c) => ({ ...c, enabled: event.target.checked }))} />启用</label>
              <label><input type="checkbox" checked={form.isDefault} onChange={(event) => setForm((c) => ({ ...c, isDefault: event.target.checked }))} />设为默认</label>
              <span>保存前可先拉取模型列表进行选择。</span>
            </div>
            <div className="ai-model-config-form-actions">
              <button className="btn outline" type="button" onClick={handleTestModels} disabled={testing}>
                {testing ? <LoaderCircle className="ai-model-config-spinner" size={15} aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
                {testing ? '拉取中...' : '测试拉取模型'}
              </button>
              <button className="btn primary" type="submit" disabled={submitting || !form.name.trim() || !form.baseUrl.trim()}>
                {submitting ? '保存中...' : form.id ? '保存修改' : '新增配置'}
              </button>
              {form.id && <button className="btn ghost" type="button" onClick={resetForm}>取消编辑</button>}
            </div>
          </div>
        </form>

        {models.length > 0 && (
          <div className="ai-model-config-model-hint" role="status">
            已拉取模型：{models.slice(0, 6).map((item) => item.id).join('、')}
            {models.length > 6 ? ` 等 ${models.length} 个` : ''}
          </div>
        )}

        {message && <div className={`ai-model-config-message${isError ? ' is-error' : ''}`} role={isError ? 'alert' : 'status'}>{message}</div>}
      </div>

      {aiModelsQuery.isLoading && <OperationProgress title="正在加载模型配置..." />}
      {aiModelsQuery.isError && !aiModelsQuery.isLoading && <div className="state-page error" role="alert">模型配置暂时无法加载，请稍后重试。</div>}
      {!aiModelsQuery.isLoading && !aiModelsQuery.isError && configs.length === 0 && <div className="state-page">暂无模型配置</div>}

      {!aiModelsQuery.isLoading && !aiModelsQuery.isError && configs.length > 0 && (
        <div className="table-panel ai-model-config-table-panel">
          <table>
            <thead><tr><th>配置</th><th>模型与状态</th><th>连接检测</th><th>操作</th></tr></thead>
            <tbody>
              {configs.map((config) => {
                const previousTest = connectionTests[config.id];
                const testState = previousTest?.signature === connectionSignature(config) ? previousTest : undefined;
                const isTestingConnection = testState?.status === 'testing';
                return (
                  <tr key={config.id}>
                    <td>
                      <div className="ai-model-config-identity">
                        <strong>{config.name}</strong>
                        <code title={config.baseUrl}>{config.baseUrl}</code>
                        {config.boundCapabilities?.length ? <small>平台引用：{config.boundCapabilities.map(item => capabilityLabels[item].title).join('、')}</small> : null}
                        {config.revision ? <small>v{config.revision} · {new Date(config.updatedAt).toLocaleString()}</small> : null}
                      </div>
                    </td>
                    <td>
                      <div className="ai-model-config-model">
                        <code title={config.model ?? undefined}>{config.model ?? '未指定模型'}</code>
                        <div className="ai-model-config-tags">
                          <span className={config.enabled ? 'is-enabled' : 'is-disabled'}>{config.enabled ? '已启用' : '已停用'}</span>
                          {config.isDefault && <span className="is-default">默认</span>}
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="ai-model-config-connection" role={testState?.status === 'error' ? 'alert' : 'status'}>
                        {!testState && <span className="is-idle">尚未测试</span>}
                        {isTestingConnection && <span className="is-testing"><LoaderCircle className="ai-model-config-spinner" size={14} aria-hidden="true" />正在连接...</span>}
                        {testState?.status === 'error' && <span className="is-error">失败：{testState.message}</span>}
                        {testState?.status === 'success' && testState.result.modelAvailable === false && (
                          <span className="is-warning">连接正常，但目标模型不在列表中（共 {testState.result.modelCount} 个模型）</span>
                        )}
                        {testState?.status === 'success' && testState.result.modelAvailable === true && (
                          <span className="is-success">模型已列出 · {testState.result.durationMs} ms（未验证生成能力）</span>
                        )}
                        {testState?.status === 'success' && testState.result.modelAvailable === null && (
                          <span className="is-success">连接正常 · {testState.result.durationMs} ms（未指定模型）</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="ai-model-config-actions">
                        <button
                          className="btn outline"
                          type="button"
                          aria-label={`测试 ${config.name} 的连接`}
                          onClick={() => void handleTestConnection(config)}
                          disabled={isTestingConnection}
                        >
                          {isTestingConnection
                            ? <LoaderCircle className="ai-model-config-spinner" size={15} aria-hidden="true" />
                            : <PlugZap size={15} aria-hidden="true" />}
                          {isTestingConnection ? '测试中...' : '测试连接'}
                        </button>
                        <button className="btn outline" type="button" onClick={() => startEdit(config)}>编辑</button>
                        {!config.isDefault && (
                          <button className="btn outline" type="button" onClick={() => defaultMutation.mutate(config.id)} disabled={defaultMutation.isPending}>设为默认</button>
                        )}
                        <button className="btn ghost ai-model-config-remove" type="button" onClick={() => removeMutation.mutate(config.id)} disabled={removeMutation.isPending || Boolean(config.boundCapabilities?.length)} title={config.boundCapabilities?.length ? '请先在平台能力中替换或解除绑定' : undefined}>删除</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
