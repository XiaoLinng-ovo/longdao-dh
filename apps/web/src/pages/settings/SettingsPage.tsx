import { Link } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { useAuthSession } from '../../features/auth/auth-session';

const roleLabels: Record<string, string> = {
  brand_operator: '品牌运营',
  creator: '创作者',
  agency_operator: '机构运营',
  platform_admin: '平台管理员',
};

export function SettingsPage({ role, notify, Card, Status }: { role: string; notify: (message: string) => void; Card: React.ComponentType<any>; Status: React.ComponentType<any> }) {
  const { session } = useAuthSession();
  const roleLabel = roleLabels[session?.role ?? role] ?? '当前账号';
  const isPlatformAdmin = (session?.role ?? role) === 'platform_admin';

  return <>
    <PageHeader eyebrow="系统设置" title="账号与平台设置" description="当前账号权限由登录会话决定，如需切换权限请退出当前账号后重新登录" />
    <Card title="当前登录账号" subtitle="平台不提供站内角色切换，所有权限以当前登录账号为准">
      <div className="account-row"><span className="account-logo">龙</span><div><b>{session?.displayName ?? '本地演示账号'}</b><small>{session?.email ?? `${roleLabel} · 本地演示`}</small></div><Status tone="green">{roleLabel}</Status></div>
    </Card>
    {isPlatformAdmin && <Card title="平台能力配置" subtitle="仅超级管理员可配置平台运行所需的大模型服务" className="mt">
      <div className="account-row"><span className="account-logo">AI</span><div><b>AI 大模型配置</b><small>OpenAI 兼容协议 · 模型拉取、选择与默认模型配置</small></div><Link className="btn outline" to="/model-config">进入配置</Link></div>
    </Card>}
    <Card title="平台账号连接" className="mt"><div className="account-row"><span className="account-logo">抖</span><div><b>抖音营销账户</b><small>演示账户 · 已连接 · 余额 ¥100,000</small></div><Status tone="green">已连接</Status><button className="btn outline" onClick={() => notify('账户设置已打开')}>管理</button></div></Card>
  </>;
}
