import { useFailureState } from '../../app/useFailureFeedback';
import { SmtpSettingsPanel } from './SmtpSettingsPanel';
import { OperationProgress } from '../../components/OperationProgress';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { advertisingEnabled } from '../../app/module-visibility';
import { PageHeader } from '../../components/PageHeader';
import { useAuthSession } from '../../features/auth/auth-session';
import type {
  BackendSettingsSection,
  BackendSettingsSnapshot,
} from '../../features/workspace/types';
import { settingsClient } from '../../services/settings-client';
import { AiModelConfigSection } from '../workspace-members/AiModelConfigSection';
import { PlatformConnectionsPage } from '../platform-connections/PlatformConnectionsPage';

const roleLabels: Record<string, string> = {
  brand_operator: '品牌运营',
  agency_operator: '机构运营',
  platform_admin: '平台管理员',
};

type SettingsPageKey = 'overview' | 'general' | 'ai' | 'platforms' | 'infrastructure' | 'smtp' | 'business-rules' | 'security';

const settingsNavigation = ([
  { key: 'overview', label: '设置总览', icon: '⌂' },
  { key: 'general', label: '基础设置', icon: '⚙' },
  { key: 'ai', label: 'AI 模型', icon: 'AI' },
  { key: 'platforms', label: '平台连接', icon: '⇄' },
  { key: 'infrastructure', label: '运行环境', icon: '▤' },
  { key: 'smtp', label: '邮箱配置', icon: '@' },
  { key: 'business-rules', label: '业务规则', icon: '▦' },
  { key: 'security', label: '安全与审计', icon: '✓' },
] satisfies Array<{ key: SettingsPageKey; label: string; icon: string }>).filter(
  (item) => advertisingEnabled || item.key !== 'platforms',
);

type FieldOption = { value: string; label: string };
type FieldDefinition = {
  key: string;
  label: string;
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
  values,
  fields,
  saving,
  onSave,
  Card,
}: {
  title: string;
  values: object;
  fields: FieldDefinition[];
  saving: boolean;
  onSave(values: Record<string, unknown>): void;
  Card: React.ComponentType<any>;
}) {
  const [draft, setDraft] = useState<Record<string, unknown>>(values as Record<string, unknown>);

  useEffect(() => setDraft(values as Record<string, unknown>), [values]);

  return (
    <Card title={title}>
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
  ] : [];

  return <>
    <Card title="当前登录账号">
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
      <Card title="配置快捷入口">
        <div className="settings-link-list">
          <Link to="/settings/ai"><b>AI 模型</b></Link>
          {advertisingEnabled && <Link to="/settings/platforms"><b>平台连接</b></Link>}
          <Link to="/settings/infrastructure"><b>运行环境</b></Link>
          <Link to="/audit"><b>审计日志</b></Link>
        </div>
      </Card>
    ) : (
      <Card title="后端配置权限">
        <div className="settings-permission-note">
          <strong>需要平台管理员账号</strong>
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
  if (!snapshot) return <Card title="运行环境"><OperationProgress title="正在加载运行环境..." /></Card>;
  const items = [
    { key: 'database' as const, label: 'PostgreSQL', status: snapshot.system.database.status, detail: '', configured: snapshot.system.database.configured },
    { key: 'redis' as const, label: 'Redis / BullMQ', status: snapshot.system.redis.status, detail: `Worker：${snapshot.system.workers.status}`, configured: snapshot.system.redis.configured },
    { key: 'storage' as const, label: 'S3 / MinIO', status: snapshot.system.storage.configured ? 'configured' : 'not_configured', detail: `${snapshot.system.storage.provider} · ${snapshot.system.storage.bucket}`, configured: snapshot.system.storage.configured },
  ];

  return <>
    <Card title="运行环境">
      <div className="settings-env-list">
        {items.map((item) => (
          <div className="settings-env-row" key={item.key}>
            <div><b>{item.label}</b>{item.detail && <small>{item.detail}</small>}</div>
            <Status tone={statusTone(item.status)}>{item.status}</Status>
            <button className="btn outline" type="button" onClick={() => onTest(item.key)} disabled={testingTarget === item.key}>
              {testingTarget === item.key ? '测试中...' : '测试连接'}
            </button>
          </div>
        ))}
      </div>
    </Card>
    <Card title="异步队列">
      <div className="settings-queue-grid">
        {snapshot.system.queues.filter((queue) => advertisingEnabled || !['campaign-sync', 'order-sync'].includes(queue.name)).map((queue) => (
          <div key={queue.name}><b>{queue.name}</b><Status tone={queue.configured ? 'green' : 'orange'}>{queue.configured ? '已启用' : '未启用'}</Status></div>
        ))}
      </div>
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
    <Card title="修改当前账号密码">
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
  const needsWorkspaceSettings = section !== 'smtp';
  const { session, mode } = useAuthSession();
  const visibleNavigation = mode === 'server' && !session?.workspaceId ? settingsNavigation.filter(item => item.key === 'smtp') : settingsNavigation;
  const isPlatformAdmin = (session?.role ?? role) === 'platform_admin';
  const [snapshot, setSnapshot] = useState<BackendSettingsSnapshot>();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useFailureState('设置加载', true);
  const [actionError, reportActionError] = useFailureState('设置操作');
  const [savingSection, setSavingSection] = useState<BackendSettingsSection | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const [testingTarget, setTestingTarget] = useState('');

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const nextSettings = await settingsClient.get();
      setSnapshot(nextSettings);
    } catch {
      setLoadError('后端设置暂时无法加载，请确认服务端和数据库已启动。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isPlatformAdmin && needsWorkspaceSettings) void loadSettings();
  }, [isPlatformAdmin, loadSettings, needsWorkspaceSettings]);

  const activeItem = useMemo(() => settingsNavigation.find((item) => item.key === section) ?? settingsNavigation[0], [section]);
  const save = async (target: BackendSettingsSection, values: Record<string, unknown>) => {
    reportActionError('');
    setSavingSection(target);
    try {
      await settingsClient.update(target, values as never);
      notify('设置已保存');
      await loadSettings();
    } catch (cause) {
      reportActionError(cause);
    } finally {
      setSavingSection(null);
    }
  };

  const testConnection = async (target: 'database' | 'redis' | 'storage') => {
    reportActionError('');
    setTestingTarget(target);
    try {
      const result = await settingsClient.test(target);
      notify(result.message);
      await loadSettings();
    } catch (error) {
      reportActionError(error);
    } finally {
      setTestingTarget('');
    }
  };


  const changePassword = async (input: { currentPassword: string; newPassword: string }) => {
    reportActionError('');
    setChangingPassword(true);
    try {
      await settingsClient.changePassword(input);
      notify('密码已修改');
    } catch (error) {
      reportActionError(error);
    } finally {
      setChangingPassword(false);
    }
  };

  if (!isPlatformAdmin) {
    if (section !== 'overview') {
      return <>
        <PageHeader eyebrow="系统设置" title="账号与平台设置" />
        <Card title="需要平台管理员权限">
          <div className="settings-permission-note">
            <strong>无法打开 {activeItem.label}</strong>
            <span>请退出当前品牌运营账号，使用平台管理员账号登录后重新进入设置中心。</span>
            <Link className="btn outline" to="/settings">返回设置总览</Link>
          </div>
        </Card>
      </>;
    }
    return <>
      <PageHeader eyebrow="系统设置" title="账号与平台设置" />
      <OverviewPanel snapshot={snapshot} Card={Card} Status={Status} role={role} session={session} canManage={false} />
    </>;
  }

  return <>
    <PageHeader eyebrow="系统设置" title="账号与平台设置" />
    <div className="settings-shell">
      <aside className="settings-nav" aria-label="设置分页">
        {visibleNavigation.map((item) => (
          <Link key={item.key} className={item.key === section ? 'active' : ''} to={`/settings/${item.key}`}>
            <span>{item.icon}</span>
            <div><strong>{item.label}</strong></div>
          </Link>
        ))}
      </aside>
      <main className="settings-main">
        <div className="settings-section-heading">
          <div><span>{activeItem.icon}</span><h3>{activeItem.label}</h3></div>

        </div>
        <OperationProgress active={Boolean(savingSection || changingPassword || testingTarget)} title={testingTarget ? '正在测试服务连接' : changingPassword ? '正在修改密码' : '正在保存设置'} />
        {needsWorkspaceSettings && loading && <OperationProgress title="正在加载后端设置..." />}
        {needsWorkspaceSettings && loadError && !loading && <div className="state-page error" role="alert">{loadError}</div>}
        {actionError && <p className="form-error" role="alert">{actionError}</p>}
        {snapshot && section === 'overview' && <OverviewPanel snapshot={snapshot} Card={Card} Status={Status} role={role} session={session} canManage />}
        {snapshot && section === 'general' && (
          <SettingsEditor
            title="基础设置"

            values={snapshot.sections.general}
            fields={[
              { key: 'platformName', label: '平台名称', type: 'text' },
              { key: 'timezone', label: '默认时区', type: 'text' },
              { key: 'currency', label: '默认币种', type: 'select', options: [{ value: 'CNY', label: '人民币 CNY' }, { value: 'USD', label: '美元 USD' }] },
              { key: 'refreshIntervalMinutes', label: '数据刷新间隔', type: 'number', min: 5, max: 1440, suffix: '分钟' },
            ]}
            saving={savingSection === 'general'}
            onSave={(values) => save('general', values)}
            Card={Card}
          />
        )}
        {section === 'smtp' && <SmtpSettingsPanel notify={notify} />}
        {section === 'ai' && <AiModelConfigSection />}
        {advertisingEnabled && section === 'platforms' && <PlatformConnectionsPage />}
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

            values={snapshot.sections['business-rules']}
            fields={([
              { key: 'stopLossSpend', label: '止损累计消耗', type: 'number', min: 0, suffix: '元' },
              { key: 'stopLossRoi', label: '止损 ROI 下限', type: 'number', min: 0 },
              { key: 'autoScaleMultiplier', label: '放量 ROI 倍数', type: 'number', min: 1 },
              { key: 'maxBudgetIncreasePercent', label: '单次预算增幅', type: 'number', min: 1, max: 200, suffix: '%' },
              { key: 'maxFissionCount', label: '单次裂变上限', type: 'number', min: 1, max: 5, suffix: '条' },
              { key: 'attributionClickWindowDays', label: '点击归因窗口', type: 'number', min: 0, max: 90, suffix: '天' },
              { key: 'attributionViewWindowDays', label: '曝光归因窗口', type: 'number', min: 0, max: 30, suffix: '天' },
            ] satisfies FieldDefinition[]).filter((field) => advertisingEnabled || field.key === 'maxFissionCount')}
            saving={savingSection === 'business-rules'}
            onSave={(values) => save('business-rules', values)}
            Card={Card}
          />
        )}
        {snapshot && section === 'security' && (
          <>
            <SettingsEditor
              title="安全与审计"

              values={snapshot.sections.security}
              fields={[
                { key: 'auditRetentionDays', label: '审计日志保留', type: 'number', min: 30, max: 3650, suffix: '天' },
                { key: 'passwordMinLength', label: '密码最小长度', type: 'number', min: 8, max: 72, suffix: '位' },
              ]}
              saving={savingSection === 'security'}
              onSave={(values) => save('security', values)}
              Card={Card}
            />
            <Card title="安全能力">
              <div className="settings-link-list compact">
                <Link to="/audit"><b>审计日志</b></Link>
                <div><b>写请求保护</b></div>
                <div><b>密钥脱敏</b></div>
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
