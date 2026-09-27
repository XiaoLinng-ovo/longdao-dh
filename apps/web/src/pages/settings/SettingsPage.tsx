import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { useAuthSession } from '../../features/auth/auth-session';
import type {
  BackendApiCredentialsSnapshot,
  BackendSettingsSection,
  BackendSettingsSnapshot,
} from '../../features/workspace/types';
import { settingsClient } from '../../services/settings-client';
import { AiModelConfigSection } from '../workspace-members/AiModelConfigSection';
import { PlatformConnectionsPage } from '../platform-connections/PlatformConnectionsPage';

const roleLabels: Record<string, string> = {
  brand_operator: '品牌运营',
  creator: '创作者',
  agency_operator: '机构运营',
  platform_admin: '平台管理员',
};

type SettingsPageKey = 'overview' | 'general' | 'data-sources' | 'api-credentials' | 'ai' | 'platforms' | 'infrastructure' | 'business-rules' | 'security';

const settingsNavigation: Array<{ key: SettingsPageKey; label: string; detail: string; icon: string }> = [
  { key: 'overview', label: '设置总览', detail: '账号与配置状态', icon: '⌂' },
  { key: 'general', label: '基础设置', detail: '平台、时区与刷新周期', icon: '⚙' },
  { key: 'data-sources', label: '数据源设置', detail: '选品与第三方来源', icon: '◇' },
  { key: 'api-credentials', label: '接口凭证', detail: '平台 Token 与密钥', icon: '钥' },
  { key: 'ai', label: 'AI 模型', detail: '文本与生成模型', icon: 'AI' },
  { key: 'platforms', label: '平台连接', detail: '百应、千川与订单', icon: '⇄' },
  { key: 'infrastructure', label: '运行环境', detail: '数据库、队列与存储', icon: '▤' },
  { key: 'business-rules', label: '业务规则', detail: 'ROI、归因与裂变', icon: '▦' },
  { key: 'security', label: '安全与审计', detail: '会话、密码与留痕', icon: '✓' },
];

type FieldOption = { value: string; label: string };
type FieldDefinition = {
  key: string;
  label: string;
  hint?: string;
  type: 'text' | 'number' | 'select' | 'boolean';
  options?: FieldOption[];
  min?: number;
  max?: number;
  suffix?: string;
};

type SettingsPageProps = {
  role: string;
  notify: (message: string) => void;
  Card: React.ComponentType<any>;
  Status: React.ComponentType<any>;
};

function parseSection(value: string | undefined): SettingsPageKey {
  const allowed = new Set(settingsNavigation.map((item) => item.key));
  return value && allowed.has(value as SettingsPageKey) ? value as SettingsPageKey : 'overview';
}

function statusTone(status: string): string {
  if (['connected', 'configured', 'enabled', 'ready'].includes(status)) return 'green';
  if (['disabled', 'not_configured'].includes(status)) return 'orange';
  return 'red';
}

function SettingsEditor({
  title,
  description,
  values,
  fields,
  saving,
  onSave,
  Card,
}: {
  title: string;
  description: string;
  values: object;
  fields: FieldDefinition[];
  saving: boolean;
  onSave(values: Record<string, unknown>): void;
  Card: React.ComponentType<any>;
}) {
  const [draft, setDraft] = useState<Record<string, unknown>>(values as Record<string, unknown>);

  useEffect(() => setDraft(values as Record<string, unknown>), [values]);

  return (
    <Card title={title} subtitle={description}>
      <form
        className="settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSave(draft);
        }}
      >
        <div className="settings-form-grid">
          {fields.map((field) => {
            const id = `settings-${field.key}`;
            const value = draft[field.key];
            return (
              <label key={field.key} htmlFor={id} className={field.type === 'boolean' ? 'settings-switch-field' : undefined}>
                <span>{field.label}</span>
                {field.hint && <small>{field.hint}</small>}
                {field.type === 'select' ? (
                  <select id={id} value={String(value ?? '')} onChange={(event) => setDraft((current) => ({ ...current, [field.key]: event.target.value }))}>
                    {(field.options ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                ) : field.type === 'boolean' ? (
                  <input
                    id={id}
                    type="checkbox"
                    checked={Boolean(value)}
                    onChange={(event) => setDraft((current) => ({ ...current, [field.key]: event.target.checked }))}
                  />
                ) : (
                  <div className="settings-input-wrap">
                    <input
                      id={id}
                      type={field.type}
                      min={field.min}
                      max={field.max}
                      value={value === undefined || value === null ? '' : String(value)}
                      onChange={(event) => setDraft((current) => ({
                        ...current,
                        [field.key]: field.type === 'number' ? Number(event.target.value) : event.target.value,
                      }))}
                    />
                    {field.suffix && <em>{field.suffix}</em>}
                  </div>
                )}
              </label>
            );
          })}
        </div>
        <div className="settings-form-actions">
          <button className="btn primary" type="submit" disabled={saving}>{saving ? '保存中...' : '保存设置'}</button>
        </div>
      </form>
    </Card>
  );
}

function OverviewPanel({
  snapshot,
  Card,
  Status,
  role,
  session,
  canManage,
}: {
  snapshot?: BackendSettingsSnapshot;
  Card: React.ComponentType<any>;
  Status: React.ComponentType<any>;
  role: string;
  session: ReturnType<typeof useAuthSession>['session'];
  canManage: boolean;
}) {
  const roleLabel = roleLabels[session?.role ?? role] ?? '当前账号';
  const cards = snapshot ? [
    { label: 'PostgreSQL', value: snapshot.system.database.status, configured: snapshot.system.database.configured },
    { label: 'Redis / Worker', value: snapshot.system.redis.status, configured: snapshot.system.redis.configured && snapshot.system.workers.enabled },
    { label: '对象存储', value: `${snapshot.system.storage.provider} · ${snapshot.system.storage.bucket}`, configured: snapshot.system.storage.configured },
    { label: '选品数据源', value: snapshot.sections['data-sources'].productSelectionSource === 'mock' ? 'Mock 演示数据' : '巨量百应', configured: true },
  ] : [];

  return <>
    <Card title="当前登录账号" subtitle="设置页只对平台管理员开放写入能力">
      <div className="account-row">
        <span className="account-logo">龙</span>
        <div><b>{session?.displayName ?? '本地演示账号'}</b><small>{session?.email ?? `${roleLabel} · 本地演示`}</small></div>
        <Status tone="green">{roleLabel}</Status>
      </div>
    </Card>
    <div className="settings-status-grid">
      {cards.map((item) => (
        <article className="settings-status-card" key={item.label}>
          <span>{item.label}</span>
          <strong>{item.value}</strong>
          <Status tone={item.configured ? 'green' : 'orange'}>{item.configured ? '已配置' : '待配置'}</Status>
        </article>
      ))}
    </div>
    {canManage ? (
      <Card title="配置快捷入口" subtitle="各能力独立维护，避免把密钥和运行时环境混在同一个表单">
        <div className="settings-link-list">
          <Link to="/settings/ai"><b>AI 模型</b><span>配置 OpenAI 兼容模型与默认模型</span></Link>
          <Link to="/settings/platforms"><b>平台连接</b><span>管理抖音营销、订单和素材同步连接</span></Link>
          <Link to="/settings/infrastructure"><b>运行环境</b><span>检查 PostgreSQL、Redis 和对象存储状态</span></Link>
          <Link to="/audit"><b>审计日志</b><span>查看设置变更和关键业务操作</span></Link>
        </div>
      </Card>
    ) : (
      <Card title="后端配置权限" subtitle="当前账号为只读访问">
        <div className="settings-permission-note">
          <strong>需要平台管理员账号</strong>
          <span>后端设置涉及数据源、模型、投流规则和运行环境，请退出当前账号后使用平台管理员登录。</span>
        </div>
      </Card>
    )}
  </>;
}

function InfrastructurePanel({ snapshot, Card, Status, onTest, testingTarget }: {
  snapshot?: BackendSettingsSnapshot;
  Card: React.ComponentType<any>;
  Status: React.ComponentType<any>;
  onTest(target: 'database' | 'redis' | 'storage'): void;
  testingTarget: string;
}) {
  if (!snapshot) return <Card title="运行环境" subtitle="正在读取服务状态"><div className="state-page" role="status">正在加载运行环境...</div></Card>;
  const items = [
    { key: 'database' as const, label: 'PostgreSQL', status: snapshot.system.database.status, detail: '业务事实数据、设置、审计和任务状态', configured: snapshot.system.database.configured },
    { key: 'redis' as const, label: 'Redis / BullMQ', status: snapshot.system.redis.status, detail: `Worker：${snapshot.system.workers.status}`, configured: snapshot.system.redis.configured },
    { key: 'storage' as const, label: 'S3 / MinIO', status: snapshot.system.storage.configured ? 'configured' : 'not_configured', detail: `${snapshot.system.storage.provider} · ${snapshot.system.storage.bucket}`, configured: snapshot.system.storage.configured },
  ];

  return <>
    <Card title="运行环境" subtitle="连接信息由环境变量和密钥管理，页面只执行健康检查">
      <div className="settings-env-list">
        {items.map((item) => (
          <div className="settings-env-row" key={item.key}>
            <div><b>{item.label}</b><small>{item.detail}</small></div>
            <Status tone={statusTone(item.status)}>{item.status}</Status>
            <button className="btn outline" type="button" onClick={() => onTest(item.key)} disabled={testingTarget === item.key}>
              {testingTarget === item.key ? '测试中...' : '测试连接'}
            </button>
          </div>
        ))}
      </div>
    </Card>
    <Card title="异步队列" subtitle="Redis 可用时由 BullMQ 执行后台任务">
      <div className="settings-queue-grid">
        {snapshot.system.queues.map((queue) => (
          <div key={queue.name}><b>{queue.name}</b><Status tone={queue.configured ? 'green' : 'orange'}>{queue.configured ? '已启用' : '未启用'}</Status></div>
        ))}
      </div>
    </Card>
  </>;
}

function ApiCredentialsPanel({
  credentials,
  saving,
  onSave,
  Card,
  Status,
}: {
  credentials: BackendApiCredentialsSnapshot;
  saving: boolean;
  onSave(
    provider: 'juliang_baiying' | 'doubao_search' | 'douyin_marketing',
    input: { enabled: boolean; publicConfig: Record<string, unknown>; secrets: Record<string, string> },
  ): void;
  Card: React.ComponentType<any>;
  Status: React.ComponentType<any>;
}) {
  const juliang = credentials.providers.juliang_baiying;
  const doubao = credentials.providers.doubao_search;
  const douyin = credentials.providers.douyin_marketing;
  const [juliangEnabled, setJuliangEnabled] = useState(juliang.enabled);
  const [juliangBaseUrl, setJuliangBaseUrl] = useState(String(juliang.publicConfig.baseUrl ?? ''));
  const [juliangToken, setJuliangToken] = useState('');
  const [doubaoEnabled, setDoubaoEnabled] = useState(doubao.enabled);
  const [doubaoBaseUrl, setDoubaoBaseUrl] = useState(String(doubao.publicConfig.baseUrl ?? ''));
  const [doubaoEndpoint, setDoubaoEndpoint] = useState(String(doubao.publicConfig.endpoint ?? '/responses'));
  const [doubaoModel, setDoubaoModel] = useState(String(doubao.publicConfig.model ?? ''));
  const [doubaoApiKey, setDoubaoApiKey] = useState('');
  const [douyinEnabled, setDouyinEnabled] = useState(douyin.enabled);
  const [douyinBaseUrl, setDouyinBaseUrl] = useState(String(douyin.publicConfig.baseUrl ?? ''));
  const [douyinAdvertiserId, setDouyinAdvertiserId] = useState(String(douyin.publicConfig.advertiserId ?? ''));
  const [douyinRedirectUri, setDouyinRedirectUri] = useState(String(douyin.publicConfig.redirectUri ?? ''));
  const [douyinAppId, setDouyinAppId] = useState('');
  const [douyinSecret, setDouyinSecret] = useState('');
  const [douyinToken, setDouyinToken] = useState('');

  useEffect(() => {
    setJuliangEnabled(juliang.enabled);
    setJuliangBaseUrl(String(juliang.publicConfig.baseUrl ?? ''));
    setJuliangToken('');
  }, [juliang]);

  useEffect(() => {
    setDoubaoEnabled(doubao.enabled);
    setDoubaoBaseUrl(String(doubao.publicConfig.baseUrl ?? ''));
    setDoubaoEndpoint(String(doubao.publicConfig.endpoint ?? '/responses'));
    setDoubaoModel(String(doubao.publicConfig.model ?? ''));
    setDoubaoApiKey('');
  }, [doubao]);

  useEffect(() => {
    setDouyinEnabled(douyin.enabled);
    setDouyinBaseUrl(String(douyin.publicConfig.baseUrl ?? ''));
    setDouyinAdvertiserId(String(douyin.publicConfig.advertiserId ?? ''));
    setDouyinRedirectUri(String(douyin.publicConfig.redirectUri ?? ''));
    setDouyinAppId('');
    setDouyinSecret('');
    setDouyinToken('');
  }, [douyin]);

  const secretHint = (provider: BackendApiCredentialsSnapshot['providers']['juliang_baiying'], key: string) =>
    provider.secrets[key]?.configured
      ? `已配置：${provider.secrets[key].maskedValue}，留空则保持不变`
      : '尚未配置';

  return <>
    <Card title="巨量百应接口凭证" subtitle="保存后由选品 Provider 优先读取；未保存时回退到服务端环境变量">
      <form
        className="settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSave('juliang_baiying', {
            enabled: juliangEnabled,
            publicConfig: { baseUrl: juliangBaseUrl.trim() },
            secrets: juliangToken.trim() ? { 'juliang_baiying.access_token': juliangToken.trim() } : {},
          });
        }}
      >
        <div className="settings-form-grid">
          <label className="settings-switch-field" htmlFor="juliang-enabled">
            <span>启用巨量百应</span>
            <small>关闭后不会用于真实选品请求</small>
            <input id="juliang-enabled" type="checkbox" checked={juliangEnabled} onChange={(event) => setJuliangEnabled(event.target.checked)} />
          </label>
          <label htmlFor="juliang-base-url">
            <span>API Base URL</span>
            <input id="juliang-base-url" value={juliangBaseUrl} onChange={(event) => setJuliangBaseUrl(event.target.value)} />
          </label>
          <label htmlFor="juliang-access-token">
            <span>Access Token</span>
            <small>{secretHint(juliang, 'accessToken')}</small>
            <input id="juliang-access-token" type="password" value={juliangToken} onChange={(event) => setJuliangToken(event.target.value)} />
          </label>
          <div className="settings-credential-status">
            <span>凭证状态</span>
            <Status tone={juliangEnabled && juliangBaseUrl.trim() && juliang.secrets.accessToken?.configured ? 'green' : 'orange'}>
              {juliangEnabled && juliangBaseUrl.trim() && juliang.secrets.accessToken?.configured ? '可用于真实请求' : '待补全'}
            </Status>
          </div>
        </div>
        <div className="settings-form-actions">
          <button className="btn primary" type="submit" disabled={saving}>{saving ? '保存中...' : '保存百应凭证'}</button>
        </div>
      </form>
    </Card>

    <Card title="豆包联网采集接口凭证" subtitle="用于联网检索真实商品数据；未配置时直接返回配置错误，不会自动降级为 Mock">
      <form className="settings-form" onSubmit={(event) => {
        event.preventDefault();
        onSave('doubao_search', {
          enabled: doubaoEnabled,
          publicConfig: { baseUrl: doubaoBaseUrl.trim(), endpoint: doubaoEndpoint.trim() || '/responses', model: doubaoModel.trim() },
          secrets: doubaoApiKey.trim() ? { 'doubao_search.api_key': doubaoApiKey.trim() } : {},
        });
      }}>
        <div className="settings-form-grid">
          <label className="settings-switch-field" htmlFor="doubao-search-enabled"><span>启用豆包联网采集</span><small>只接收可核验的真实数据，未知字段显示 -</small><input id="doubao-search-enabled" type="checkbox" checked={doubaoEnabled} onChange={(event) => setDoubaoEnabled(event.target.checked)} /></label>
          <label htmlFor="doubao-search-base-url"><span>Base URL</span><input id="doubao-search-base-url" value={doubaoBaseUrl} onChange={(event) => setDoubaoBaseUrl(event.target.value)} /></label>
          <label htmlFor="doubao-search-endpoint"><span>Endpoint</span><input id="doubao-search-endpoint" value={doubaoEndpoint} onChange={(event) => setDoubaoEndpoint(event.target.value)} /></label>
          <label htmlFor="doubao-search-model"><span>Model</span><input id="doubao-search-model" value={doubaoModel} onChange={(event) => setDoubaoModel(event.target.value)} /></label>
          <label htmlFor="doubao-search-api-key"><span>API Key</span><small>{doubao.secrets.apiKey?.configured ? `已配置：${doubao.secrets.apiKey.maskedValue}，留空则保持不变` : '尚未配置'}</small><input id="doubao-search-api-key" type="password" value={doubaoApiKey} onChange={(event) => setDoubaoApiKey(event.target.value)} /></label>
          <div className="settings-credential-status"><span>凭证状态</span><Status tone={doubaoEnabled && doubaoBaseUrl.trim() && doubaoModel.trim() && doubao.secrets.apiKey?.configured ? 'green' : 'orange'}>{doubaoEnabled && doubaoBaseUrl.trim() && doubaoModel.trim() && doubao.secrets.apiKey?.configured ? '可用于真实请求' : '待补全'}</Status></div>
        </div>
        <div className="settings-form-actions"><button className="btn primary" type="submit" disabled={saving}>{saving ? '保存中...' : '保存豆包配置'}</button></div>
      </form>
    </Card>

    <Card title="巨量千川接口凭证" subtitle="平台连接、投流命令、指标和订单同步会优先使用这里的配置">
      <form
        className="settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSave('douyin_marketing', {
            enabled: douyinEnabled,
            publicConfig: {
              baseUrl: douyinBaseUrl.trim(),
              advertiserId: douyinAdvertiserId.trim(),
              redirectUri: douyinRedirectUri.trim(),
            },
            secrets: {
              ...(douyinAppId.trim() ? { 'douyin_marketing.app_id': douyinAppId.trim() } : {}),
              ...(douyinSecret.trim() ? { 'douyin_marketing.secret': douyinSecret.trim() } : {}),
              ...(douyinToken.trim() ? { 'douyin_marketing.access_token': douyinToken.trim() } : {}),
            },
          });
        }}
      >
        <div className="settings-form-grid">
          <label className="settings-switch-field" htmlFor="douyin-marketing-enabled">
            <span>启用巨量千川</span>
            <small>关闭后投流和订单同步回退环境变量或明确失败</small>
            <input id="douyin-marketing-enabled" type="checkbox" checked={douyinEnabled} onChange={(event) => setDouyinEnabled(event.target.checked)} />
          </label>
          <label htmlFor="douyin-marketing-base-url">
            <span>API Base URL</span>
            <input id="douyin-marketing-base-url" value={douyinBaseUrl} onChange={(event) => setDouyinBaseUrl(event.target.value)} />
          </label>
          <label htmlFor="douyin-marketing-app-id">
            <span>App ID</span>
            <small>{secretHint(douyin, 'appId')}</small>
            <input id="douyin-marketing-app-id" type="password" value={douyinAppId} onChange={(event) => setDouyinAppId(event.target.value)} />
          </label>
          <label htmlFor="douyin-marketing-secret">
            <span>Secret</span>
            <small>{secretHint(douyin, 'secret')}</small>
            <input id="douyin-marketing-secret" type="password" value={douyinSecret} onChange={(event) => setDouyinSecret(event.target.value)} />
          </label>
          <label htmlFor="douyin-marketing-access-token">
            <span>Access Token</span>
            <small>{secretHint(douyin, 'accessToken')}</small>
            <input id="douyin-marketing-access-token" type="password" value={douyinToken} onChange={(event) => setDouyinToken(event.target.value)} />
          </label>
          <label htmlFor="douyin-marketing-advertiser-id">
            <span>Advertiser ID</span>
            <input id="douyin-marketing-advertiser-id" value={douyinAdvertiserId} onChange={(event) => setDouyinAdvertiserId(event.target.value)} />
          </label>
          <label htmlFor="douyin-marketing-redirect-uri">
            <span>Redirect URI</span>
            <input id="douyin-marketing-redirect-uri" value={douyinRedirectUri} onChange={(event) => setDouyinRedirectUri(event.target.value)} />
          </label>
          <div className="settings-credential-status">
            <span>凭证状态</span>
            <Status tone={douyinEnabled && douyinBaseUrl.trim() && douyinAdvertiserId.trim() && douyin.secrets.appId?.configured && douyin.secrets.secret?.configured && douyin.secrets.accessToken?.configured ? 'green' : 'orange'}>
              {douyinEnabled && douyinBaseUrl.trim() && douyinAdvertiserId.trim() && douyin.secrets.appId?.configured && douyin.secrets.secret?.configured && douyin.secrets.accessToken?.configured ? '可用于真实请求' : '待补全'}
            </Status>
          </div>
        </div>
        <div className="settings-form-actions">
          <button className="btn primary" type="submit" disabled={saving}>{saving ? '保存中...' : '保存千川凭证'}</button>
        </div>
      </form>
    </Card>
  </>;
}

function PasswordChangeCard({ Card, onSave, saving, minLength }: {
  Card: React.ComponentType<any>;
  onSave(input: { currentPassword: string; newPassword: string }): void;
  saving: boolean;
  minLength: number;
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  return (
    <Card title="修改当前账号密码" subtitle={`新密码至少 ${minLength} 位，修改后当前会话继续有效`}>
      <form className="settings-form" onSubmit={(event) => {
        event.preventDefault();
        onSave({ currentPassword, newPassword });
      }}>
        <div className="settings-form-grid">
          <label htmlFor="password-current">
            <span>当前密码</span>
            <input id="password-current" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
          </label>
          <label htmlFor="password-new">
            <span>新密码</span>
            <input id="password-new" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
          </label>
        </div>
        <div className="settings-form-actions">
          <button className="btn primary" type="submit" disabled={saving || !currentPassword || newPassword.length < minLength}>
            {saving ? '修改中...' : '修改密码'}
          </button>
        </div>
      </form>
    </Card>
  );
}

export function SettingsPage({ role, notify, Card, Status }: SettingsPageProps) {
  const { section: routeSection } = useParams<{ section?: string }>();
  const section = parseSection(routeSection);
  const { session } = useAuthSession();
  const isPlatformAdmin = (session?.role ?? role) === 'platform_admin';
  const [snapshot, setSnapshot] = useState<BackendSettingsSnapshot>();
  const [apiCredentials, setApiCredentials] = useState<BackendApiCredentialsSnapshot>();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [savingSection, setSavingSection] = useState<BackendSettingsSection | null>(null);
  const [savingCredential, setSavingCredential] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [testingTarget, setTestingTarget] = useState('');

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [nextSettings, nextCredentials] = await Promise.all([
        settingsClient.get(),
        settingsClient.getApiCredentials(),
      ]);
      setSnapshot(nextSettings);
      setApiCredentials(nextCredentials);
    } catch {
      setLoadError('后端设置暂时无法加载，请确认服务端和数据库已启动。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isPlatformAdmin) void loadSettings();
  }, [isPlatformAdmin, loadSettings]);

  const activeItem = useMemo(() => settingsNavigation.find((item) => item.key === section) ?? settingsNavigation[0], [section]);
  const save = async (target: BackendSettingsSection, values: Record<string, unknown>) => {
    setSavingSection(target);
    try {
      await settingsClient.update(target, values as never);
      notify('设置已保存');
      await loadSettings();
    } catch {
      notify('设置保存失败，请检查输入后重试');
    } finally {
      setSavingSection(null);
    }
  };

  const testConnection = async (target: 'database' | 'redis' | 'storage') => {
    setTestingTarget(target);
    try {
      const result = await settingsClient.test(target);
      notify(result.message);
      await loadSettings();
    } catch (error) {
      notify(error instanceof Error ? error.message : '连接测试失败');
    } finally {
      setTestingTarget('');
    }
  };

  const saveApiCredential = async (provider: 'juliang_baiying' | 'doubao_search' | 'douyin_marketing', input: {
    enabled: boolean;
    publicConfig: Record<string, unknown>;
    secrets: Record<string, string>;
  }) => {
    setSavingCredential(true);
    try {
      await settingsClient.updateApiCredential(provider, {
        enabled: input.enabled,
        publicConfig: input.publicConfig,
        secrets: input.secrets,
      });
      notify('接口凭证已保存');
      await loadSettings();
    } catch (error) {
      notify(error instanceof Error ? error.message : '接口凭证保存失败');
    } finally {
      setSavingCredential(false);
    }
  };

  const changePassword = async (input: { currentPassword: string; newPassword: string }) => {
    setChangingPassword(true);
    try {
      await settingsClient.changePassword(input);
      notify('密码已修改');
    } catch (error) {
      notify(error instanceof Error ? error.message : '密码修改失败');
    } finally {
      setChangingPassword(false);
    }
  };

  if (!isPlatformAdmin) {
    if (section !== 'overview') {
      return <>
        <PageHeader eyebrow="系统设置" title="账号与平台设置" description="权限由登录会话决定；当前账号没有访问后端配置的权限。" />
        <Card title="需要平台管理员权限" subtitle="当前操作已被权限策略拦截">
          <div className="settings-permission-note">
            <strong>无法打开 {activeItem.label}</strong>
            <span>请退出当前品牌运营账号，使用平台管理员账号登录后重新进入设置中心。</span>
            <Link className="btn outline" to="/settings">返回设置总览</Link>
          </div>
        </Card>
      </>;
    }
    return <>
      <PageHeader eyebrow="系统设置" title="账号与平台设置" description="权限由登录会话决定；当前账号只能查看自己的登录信息，后端设置仅平台管理员可修改。" />
      <OverviewPanel snapshot={snapshot} Card={Card} Status={Status} role={role} session={session} canManage={false} />
    </>;
  }

  return <>
    <PageHeader eyebrow="系统设置" title="账号与平台设置" description="按模块集中配置平台运行参数，敏感密钥只显示脱敏状态，不通过普通表单回传浏览器。" />
    <div className="settings-shell">
      <aside className="settings-nav" aria-label="设置分页">
        {settingsNavigation.map((item) => (
          <Link key={item.key} className={item.key === section ? 'active' : ''} to={`/settings/${item.key}`}>
            <span>{item.icon}</span>
            <div><strong>{item.label}</strong><small>{item.detail}</small></div>
          </Link>
        ))}
      </aside>
      <main className="settings-main">
        <div className="settings-section-heading">
          <div><span>{activeItem.icon}</span><h3>{activeItem.label}</h3></div>
          <small>{activeItem.detail}</small>
        </div>
        {loading && <div className="state-page" role="status">正在加载后端设置...</div>}
        {loadError && !loading && <div className="state-page error" role="alert">{loadError}</div>}
        {snapshot && section === 'overview' && <OverviewPanel snapshot={snapshot} Card={Card} Status={Status} role={role} session={session} canManage />}
        {snapshot && section === 'general' && (
          <SettingsEditor
            title="基础设置"
            description="平台名称、时区和金额币种会影响页面的默认展示。"
            values={snapshot.sections.general}
            fields={[
              { key: 'platformName', label: '平台名称', type: 'text' },
              { key: 'timezone', label: '默认时区', type: 'text', hint: '例如 Asia/Shanghai' },
              { key: 'currency', label: '默认币种', type: 'select', options: [{ value: 'CNY', label: '人民币 CNY' }, { value: 'USD', label: '美元 USD' }] },
              { key: 'refreshIntervalMinutes', label: '数据刷新间隔', type: 'number', min: 5, max: 1440, suffix: '分钟' },
            ]}
            saving={savingSection === 'general'}
            onSave={(values) => save('general', values)}
            Card={Card}
          />
        )}
        {snapshot && section === 'data-sources' && (
          <>
            <SettingsEditor
              title="数据源设置"
              description="设置选品默认来源，页面不会保存完整 Access Token。"
              values={snapshot.sections['data-sources']}
              fields={[
                { key: 'productSelectionSource', label: '选品数据源', type: 'select', options: [{ value: 'mock', label: 'Mock 演示数据' }, { value: 'juliang_baiying', label: '巨量百应' }, { value: 'doubao_search', label: '豆包联网采集' }] },
                { key: 'thirdPartyEnabled', label: '启用第三方补充源', type: 'boolean', hint: '用于蝉妈妈、飞瓜等后续补充数据源开关' },
              ]}
              saving={savingSection === 'data-sources'}
              onSave={(values) => save('data-sources', values)}
              Card={Card}
            />
            <Card title="巨量百应运行状态" subtitle="优先使用工作区接口凭证，未配置时回退服务端环境变量">
              <div className="settings-env-list">
                <div className="settings-env-row"><div><b>百应开关</b><small>JULIANG_BAIYING_ENABLED</small></div><Status tone={snapshot.dataSourceStatus.juliangBaiying.enabled ? 'green' : 'orange'}>{snapshot.dataSourceStatus.juliangBaiying.enabled ? '已启用' : '未启用'}</Status></div>
                <div className="settings-env-row"><div><b>Base URL</b><small>服务端接口地址</small></div><Status tone={snapshot.dataSourceStatus.juliangBaiying.baseUrlConfigured ? 'green' : 'orange'}>{snapshot.dataSourceStatus.juliangBaiying.baseUrlConfigured ? '已配置' : '未配置'}</Status></div>
                <div className="settings-env-row"><div><b>Access Token</b><small>{snapshot.dataSourceStatus.juliangBaiying.accessToken.masked || '不会显示完整 Token'}</small></div><Status tone={snapshot.dataSourceStatus.juliangBaiying.accessToken.configured ? 'green' : 'orange'}>{snapshot.dataSourceStatus.juliangBaiying.accessToken.configured ? '已配置' : '未配置'}</Status></div>
              </div>
            </Card>
            <Card title="运行策略" subtitle="真实数据严格校验，不自动伪装成 Mock">
              <div className="settings-permission-note">
                <strong>豆包未配置时直接提示配置错误，不自动降级为 Mock</strong>
                <span>商品列表使用豆包联网采集；必须保留来源 URL，缺失字段显示 -，不会用估算值补齐。豆包未配置或请求失败时直接显示错误。</span>
              </div>
            </Card>
          </>
        )}
        {snapshot && apiCredentials && section === 'api-credentials' && (
          <ApiCredentialsPanel
            credentials={apiCredentials}
            saving={savingCredential}
            onSave={(provider, input) => void saveApiCredential(provider, input)}
            Card={Card}
            Status={Status}
          />
        )}
        {section === 'ai' && <AiModelConfigSection />}
        {section === 'platforms' && <PlatformConnectionsPage />}
        {section === 'infrastructure' && (
          <InfrastructurePanel
            snapshot={snapshot}
            Card={Card}
            Status={Status}
            onTest={(target) => void testConnection(target)}
            testingTarget={testingTarget}
          />
        )}
        {snapshot && section === 'business-rules' && (
          <SettingsEditor
            title="业务规则"
            description="这些值作为投流、归因和内容裂变的默认参数，单条计划仍可覆盖规则开关。"
            values={snapshot.sections['business-rules']}
            fields={[
              { key: 'stopLossSpend', label: '止损累计消耗', type: 'number', min: 0, suffix: '元' },
              { key: 'stopLossRoi', label: '止损 ROI 下限', type: 'number', min: 0 },
              { key: 'autoScaleMultiplier', label: '放量 ROI 倍数', type: 'number', min: 1 },
              { key: 'maxBudgetIncreasePercent', label: '单次预算增幅', type: 'number', min: 1, max: 200, suffix: '%' },
              { key: 'maxFissionCount', label: '单次裂变上限', type: 'number', min: 1, max: 5, suffix: '条' },
              { key: 'attributionClickWindowDays', label: '点击归因窗口', type: 'number', min: 0, max: 90, suffix: '天' },
              { key: 'attributionViewWindowDays', label: '曝光归因窗口', type: 'number', min: 0, max: 30, suffix: '天' },
            ]}
            saving={savingSection === 'business-rules'}
            onSave={(values) => save('business-rules', values)}
            Card={Card}
          />
        )}
        {snapshot && section === 'security' && (
          <>
            <SettingsEditor
              title="安全与审计"
              description="设置审计和账号最低安全策略。Cookie、CSRF 与 Origin 校验由服务端强制执行。"
              values={snapshot.sections.security}
              fields={[
                { key: 'auditRetentionDays', label: '审计日志保留', type: 'number', min: 30, max: 3650, suffix: '天' },
                { key: 'passwordMinLength', label: '密码最小长度', type: 'number', min: 8, max: 72, suffix: '位' },
              ]}
              saving={savingSection === 'security'}
              onSave={(values) => save('security', values)}
              Card={Card}
            />
            <Card title="安全能力" subtitle="当前后端已启用的基础保护">
              <div className="settings-link-list compact">
                <Link to="/audit"><b>审计日志</b><span>设置变更会写入不可变审计记录</span></Link>
                <div><b>写请求保护</b><span>Origin/Referer 校验与 CSRF Token 已启用</span></div>
                <div><b>密钥脱敏</b><span>API Key、Token 只返回配置状态和脱敏值</span></div>
              </div>
            </Card>
            <PasswordChangeCard
              Card={Card}
              saving={changingPassword}
              minLength={snapshot.sections.security.passwordMinLength}
              onSave={(input) => void changePassword(input)}
            />
          </>
        )}
      </main>
    </div>
  </>;
}
