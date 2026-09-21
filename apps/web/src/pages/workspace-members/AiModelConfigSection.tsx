import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataQueryKeys, useAiModelsQuery } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import type {
  AiModelConfig,
  AiModelListResult,
} from '../../features/workspace/types';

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
  const [message, setMessage] = useState('');
  const [isError, setIsError] = useState(false);
  const [testing, setTesting] = useState(false);

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: dataQueryKeys.aiModels('all') });
    await queryClient.invalidateQueries({ queryKey: ['platform-data'] });
  };

  const notify = (text: string, error = false) => {
    setMessage(text);
    setIsError(error);
  };

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: form.name.trim(),
        baseUrl: normalizeBaseUrl(form.baseUrl),
        apiKey: form.apiKey || undefined,
        model: form.model || undefined,
        enabled: form.enabled,
        isDefault: form.isDefault,
      };
      return form.id
        ? client.aiModels.update(form.id, payload)
        : client.aiModels.create(payload);
    },
    onSuccess: async () => {
      notify(form.id ? '已更新模型配置。' : '已创建模型配置。');
      resetForm();
      await invalidate();
    },
    onError: () => notify('保存模型配置失败，请检查参数后重试。', true),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => client.aiModels.remove(id),
    onSuccess: async () => {
      notify('已删除模型配置。');
      await invalidate();
    },
    onError: () => notify('删除模型配置失败，请稍后重试。', true),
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
      if (list.length === 0) {
        notify('接口已连通，但没有返回可用模型。');
      } else if (!form.model) {
        setForm((current) => ({ ...current, model: list[0].id }));
      }
      notify(`成功拉取 ${list.length} 个模型。`);
    } catch (error) {
      const detail = error instanceof Error && error.message ? `：${error.message}` : '';
      notify(`拉取模型失败${detail}`, true);
    } finally {
      setTesting(false);
    }
  }

  const submitting = saveMutation.isPending;

  return (
    <section className="card" aria-label="AI 大模型配置">
      <div className="card-header">
        <div>
          <h3>AI 大模型配置</h3>
          <span>使用 OpenAI 兼容协议接入模型，配置后可真正驱动选品、素材与投流内容生成。</span>
        </div>
      </div>
      <div className="card-body">
        <form className="toolbar" onSubmit={(event) => { event.preventDefault(); saveMutation.mutate(); }}>
          <label>
            配置名称
            <input aria-label="配置名称" value={form.name} onChange={(event) => setForm((c) => ({ ...c, name: event.target.value }))} placeholder="例如：DeepSeek 主力模型" />
          </label>
          <label>
            Base URL
            <input aria-label="Base URL" value={form.baseUrl} onChange={(event) => setForm((c) => ({ ...c, baseUrl: event.target.value }))} placeholder="https://api.deepseek.com/v1" />
          </label>
          <label>
            API Key
            <input aria-label="API Key" type="password" value={form.apiKey} onChange={(event) => setForm((c) => ({ ...c, apiKey: event.target.value }))} placeholder={form.id ? '留空则不修改' : 'sk-...'} />
          </label>
          <label>
            模型
            <input aria-label="模型" list="ai-model-options" value={form.model} onChange={(event) => setForm((c) => ({ ...c, model: event.target.value }))} placeholder="选择或输入模型 ID" />
            <datalist id="ai-model-options">
              {models.map((item) => <option key={item.id} value={item.id} />)}
            </datalist>
          </label>
          <button className="btn outline" type="button" onClick={handleTestModels} disabled={testing}>
            {testing ? '拉取中...' : '测试拉取模型'}
          </button>
          <label className="inline-check">
            <input type="checkbox" checked={form.enabled} onChange={(event) => setForm((c) => ({ ...c, enabled: event.target.checked }))} />
            启用
          </label>
          <label className="inline-check">
            <input type="checkbox" checked={form.isDefault} onChange={(event) => setForm((c) => ({ ...c, isDefault: event.target.checked }))} />
            设为默认
          </label>
          <button className="btn primary" type="submit" disabled={submitting || !form.name.trim() || !form.baseUrl.trim()}>
            {submitting ? '保存中...' : form.id ? '保存修改' : '新增配置'}
          </button>
          {form.id && <button className="btn outline" type="button" onClick={resetForm}>取消编辑</button>}
        </form>

        {models.length > 0 && (
          <div className="model-hint" role="status">
            已拉取模型，可直接从上方“模型”输入框下拉选择：{models.slice(0, 6).map((item) => item.id).join('、')}
            {models.length > 6 ? ` 等 ${models.length} 个` : ''}
          </div>
        )}

        {message && <div className={isError ? 'state-page error' : 'state-page'} role={isError ? 'alert' : 'status'}>{message}</div>}
      </div>

      {aiModelsQuery.isLoading && <div className="state-page" role="status">正在加载模型配置...</div>}
      {aiModelsQuery.isError && !aiModelsQuery.isLoading && <div className="state-page error" role="alert">模型配置暂时无法加载，请稍后重试。</div>}
      {!aiModelsQuery.isLoading && !aiModelsQuery.isError && configs.length === 0 && <div className="state-page">暂无模型配置，请先新增并测试拉取模型。</div>}

      {!aiModelsQuery.isLoading && !aiModelsQuery.isError && configs.length > 0 && (
        <div className="table-panel">
          <table>
            <thead><tr><th>名称</th><th>Base URL</th><th>模型</th><th>状态</th><th>默认</th><th>操作</th></tr></thead>
            <tbody>
              {configs.map((config) => (
                <tr key={config.id}>
                  <td>{config.name}</td>
                  <td>{config.baseUrl}</td>
                  <td>{config.model ?? '—'}</td>
                  <td>{config.enabled ? '已启用' : '已停用'}</td>
                  <td>{config.isDefault ? '★ 默认' : '—'}</td>
                  <td>
                    <button className="btn outline" onClick={() => startEdit(config)}>编辑</button>
                    {!config.isDefault && (
                      <button className="btn outline" onClick={() => defaultMutation.mutate(config.id)} disabled={defaultMutation.isPending}>设为默认</button>
                    )}
                    <button className="btn outline" onClick={() => removeMutation.mutate(config.id)} disabled={removeMutation.isPending}>删除</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
