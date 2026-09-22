import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useRole } from '../features/auth/useRole';
import type { Role } from '../features/auth/roles';
import { can, PERMISSIONS, type Permission } from '../features/auth/permissions';
import { useAuthSession } from '../features/auth/auth-session';
import { ServerLogin } from '../pages/auth/ServerLogin';
import { AppShell } from '../layouts/AppShell/AppShell';
import { Card, Funnel, Stat, Status, TrendChart } from '../components/ui';
import { DashboardPage } from '../pages/dashboard/DashboardPage';
import { DataBoundDashboard } from '../pages/dashboard/DataBoundDashboard';
import { QueryBoundDashboard } from '../pages/dashboard/QueryBoundDashboard';
import { OperationsPage } from '../pages/operations/OperationsPage';
import { FinancePage } from '../pages/finance/FinancePage';
import { PlatformConnectionsPage } from '../pages/platform-connections/PlatformConnectionsPage';
import { AdAccountsPage } from '../pages/ad-accounts/AdAccountsPage';
import { AuditLogsPage } from '../pages/audit/AuditLogsPage';
import { PromptManagementPage } from '../pages/prompts/PromptManagementPage';
import { GenerationTasksPage } from '../pages/generation-tasks/GenerationTasksPage';
import { CampaignPerformancePage } from '../pages/campaign-performance/CampaignPerformancePage';
import { WorkflowCenterPage } from '../pages/workflow-center/WorkflowCenterPage';
import { ReviewCenterPage } from '../pages/review-center/ReviewCenterPage';
import { ResourceCenterPage } from '../pages/resource-center/ResourceCenterPage';
import { SettingsPage } from '../pages/settings/SettingsPage';
import { SchemaFormTableDemo } from '../pages/settings/SchemaFormTableDemo';
import { BrandAccessGrantsPage } from '../pages/brand-access/BrandAccessGrantsPage';
import { BrandsPage } from '../pages/brands/BrandsPage';
import { ModelConfigPage } from '../pages/model-config/ModelConfigPage';
import { AdflowPage } from '../pages/adflow/AdflowPage';
import { AnalyticsPage } from '../pages/analytics/AnalyticsPage';
import { usePlatformState } from './usePlatformState';
import { ActionProgressOverlay } from '../components/ActionProgressOverlay';
import { ForbiddenPage, FissionRoute, NotFoundPage, PermissionDeniedPage, ProductRoute, VideoRoute } from './routes';

export function PlatformRouter() {
  const { role, setRole } = useRole();
  const { mode, status, session } = useAuthSession();
  const location = useLocation();
  const { state, patch, notify, toast, reset, actionProgress, startAction, finishAction } = usePlatformState();
  const isServerMode = mode === 'server';

  useEffect(() => {
    if (!isServerMode) return;
    if (status === 'authenticated') {
      // 权限只来自当前登录账号；账号没有服务端角色时回到最低默认角色，避免继承上一个账号。
      setRole(session?.role ?? 'brand_operator');
    } else if (status === 'anonymous') {
      // 退出后立即清掉旧账号的权限上下文，下一次登录必须重新建立权限。
      setRole('brand_operator');
    }
  }, [isServerMode, session?.role, setRole, status]);

  if (status !== 'authenticated') {
    if (status === 'checking') return <div className="state-page"><span className="state-icon">⌛</span><h2>正在连接服务</h2><p>正在校验登录会话…</p></div>;
    if (location.pathname !== '/') return <Navigate to="/" replace />;
    return <ServerLogin />;
  }

  const dataBoundDashboard = <DataBoundDashboard Stat={Stat} />;
  const legacyDashboard = <DashboardPage Card={Card} Stat={Stat} Status={Status} />;
  const dashboardRoute = isServerMode ? dataBoundDashboard : legacyDashboard;

  return <AppShell role={role} state={state} notify={notify} resetPlatformState={reset}>
    <ActionProgressOverlay open={Boolean(actionProgress)} title={actionProgress?.title ?? ''} detail={actionProgress?.detail} progress={actionProgress?.progress ?? 0} />
    {toast && <div className="toast" role="status">{toast}</div>}
    <Routes>
      <Route path="/" element={isServerMode ? dataBoundDashboard : <Navigate to="/dashboard" replace />} />
      <Route path="/dashboard" element={dashboardRoute} />
      <Route path="/dashboard/legacy" element={legacyDashboard} />
      <Route path="/dashboard/data" element={<DataBoundDashboard Stat={Stat} />} />
      <Route path="/dashboard/query" element={<QueryBoundDashboard Stat={Stat} />} />
      <Route path="/product-selection" element={<ProductRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/video-materials" element={<VideoRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/content-fission" element={<FissionRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/adflow" element={<PermissionGate role={role} permission={PERMISSIONS.campaignsRead}><AdflowPage state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} /></PermissionGate>} />
      <Route path="/analytics" element={<PermissionGate role={role} permission={PERMISSIONS.analyticsRead}><AnalyticsPage state={state} notify={notify} startAction={startAction} finishAction={finishAction} Card={Card} Status={Status} TrendChart={TrendChart} Funnel={Funnel} /></PermissionGate>} />
      <Route path="/operations" element={<PermissionGate role={role} permission={PERMISSIONS.operationsRead}><OperationsPage state={state} Card={Card} Stat={Stat} /></PermissionGate>} />
      <Route path="/finance" element={role === 'brand_operator' ? <ForbiddenPage /> : <PermissionGate role={role} permission={PERMISSIONS.financeRead}><FinancePage state={state} Card={Card} Stat={Stat} /></PermissionGate>} />
      <Route path="/settings/schema-demo" element={<SchemaFormTableDemo />} />
      <Route path="/platform-connections" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><PlatformConnectionsPage /></PermissionGate>} />
      <Route path="/prompts" element={<PermissionGate role={role} permission={PERMISSIONS.contentRead}><PromptManagementPage /></PermissionGate>} />
      <Route path="/campaign-performance" element={<PermissionGate role={role} permission={PERMISSIONS.analyticsRead}><CampaignPerformancePage /></PermissionGate>} />
      <Route path="/generation-tasks" element={<PermissionGate role={role} permission={PERMISSIONS.contentRead}><GenerationTasksPage /></PermissionGate>} />
      <Route path="/workflow-center" element={<PermissionGate role={role} permission={PERMISSIONS.operationsRead}><WorkflowCenterPage /></PermissionGate>} />
      <Route path="/review-center" element={<PermissionGate role={role} permission={PERMISSIONS.analyticsRead}><ReviewCenterPage /></PermissionGate>} />
      <Route path="/resource-center" element={<PermissionGate role={role} permission={PERMISSIONS.operationsRead}><ResourceCenterPage /></PermissionGate>} />
      <Route path="/settings/:section?" element={<SettingsPage role={role} notify={notify} Card={Card} Status={Status} />} />
      <Route path="/audit" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><AuditLogsPage /></PermissionGate>} />
      <Route path="/model-config" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><ModelConfigPage /></PermissionGate>} />
      <Route path="/brand-access" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><BrandAccessGrantsPage /></PermissionGate>} />
      <Route path="/brands" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><BrandsPage /></PermissionGate>} />
      {/* 兼容旧链接，但不再展示成员管理、权限管理或工作空间切换页面。 */}
      <Route path="/workspace-members" element={<Navigate to="/settings" replace />} />
      <Route path="/workspaces" element={<Navigate to="/settings" replace />} />
      <Route path="/workspace-switcher" element={<Navigate to="/settings" replace />} />
      <Route path="/rbac" element={<Navigate to="/settings" replace />} />
      <Route path="/role-management" element={<Navigate to="/settings" replace />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  </AppShell>;
}

function PermissionGate({ role, permission, children }: { role: Role; permission: Permission; children: React.ReactNode }) {
  return can(role, permission) ? children : <PermissionDeniedPage />;
}


