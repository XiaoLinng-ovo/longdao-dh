import { PageHeader } from '../../components/PageHeader';

const roles = [['brand_operator', '品牌运营', '管理商品、素材、投流和分析'], ['creator', '创作者', '查看素材并参与内容生产'], ['agency_operator', '机构运营', '管理多个品牌与财务汇总'], ['platform_admin', '平台管理员', '全局运营、财务和权限管理']] as const;

export function SettingsPage({ role, setRole, notify, Card, Status }: { role: any; setRole: (role: any) => void; notify: (message: string) => void; Card: React.ComponentType<any>; Status: React.ComponentType<any> }) {
  return <><PageHeader eyebrow="系统设置" title="工作空间与角色" description="切换角色查看不同的工作台权限和导航" /><Card title="当前角色" subtitle="角色切换仅影响前端展示权限，后端仍需执行最终鉴权"><div className="role-grid">{roles.map(([value, label, description]) => <button key={value} className={role === value ? 'selected' : ''} onClick={() => { setRole(value); notify(`已切换为${label}`); }}><b>{label}</b><span>{description}</span></button>)}</div></Card><Card title="平台账号连接" className="mt"><div className="account-row"><span className="account-logo">抖</span><div><b>抖音营销账户</b><small>演示账户 · 已连接 · 余额 ¥100,000</small></div><Status tone="green">已连接</Status><button className="btn outline" onClick={() => notify('账户设置已打开')}>管理</button></div></Card></>;
}
