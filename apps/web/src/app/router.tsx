import { AccountClosureResult, AccountClosureRequest } from '../pages/enterprise/CloseAccountButton';
import { OperationProgress } from '../components/OperationProgress';
import { advertisingEnabled, isHiddenModulePath } from './module-visibility';
import { lazy, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useRole } from '../features/auth/useRole';
import type { Role } from '../features/auth/roles';
import { can, PERMISSIONS, type Permission } from '../features/auth/permissions';
import { useAuthSession } from '../features/auth/auth-session';
import { ServerLogin } from '../pages/auth/ServerLogin';
import { AppShell } from '../layouts/AppShell/AppShell';
import { Card, Funnel, Stat, Status, TrendChart } from '../components/ui';
const DashboardPage = lazy(() => import('../pages/dashboard/DashboardPage').then(module => ({ default: module.DashboardPage })));
const DataBoundDashboard = lazy(() => import('../pages/dashboard/DataBoundDashboard').then(module => ({ default: module.DataBoundDashboard })));
const QueryBoundDashboard = lazy(() => import('../pages/dashboard/QueryBoundDashboard').then(module => ({ default: module.QueryBoundDashboard })));
const OperationsPage = lazy(() => import('../pages/operations/OperationsPage').then(module => ({ default: module.OperationsPage })));
const FinancePage = lazy(() => import('../pages/finance/FinancePage').then(module => ({ default: module.FinancePage })));
const PlatformConnectionsPage = lazy(() => import('../pages/platform-connections/PlatformConnectionsPage').then(module => ({ default: module.PlatformConnectionsPage })));
const AdAccountsPage = lazy(() => import('../pages/ad-accounts/AdAccountsPage').then(module => ({ default: module.AdAccountsPage })));
const AuditLogsPage = lazy(() => import('../pages/audit/AuditLogsPage').then(module => ({ default: module.AuditLogsPage })));
const PromptManagementPage = lazy(() => import('../pages/prompts/PromptManagementPage').then(module => ({ default: module.PromptManagementPage })));
const GenerationTasksPage = lazy(() => import('../pages/generation-tasks/GenerationTasksPage').then(module => ({ default: module.GenerationTasksPage })));
const AppealsPage=lazy(()=>import('../pages/appeals/AppealPages').then(m=>({default:m.AppealsPage})));
const AppealDetailPage=lazy(()=>import('../pages/appeals/AppealPages').then(m=>({default:m.AppealDetailPage})));
const MessageCenter=lazy(()=>import('../pages/appeals/MessageCenter').then(m=>({default:m.MessageCenter})));
const CreationHistoryPage = lazy(() => import('../pages/creation-history/CreationHistoryPage').then(module => ({ default: module.CreationHistoryPage })));
const CampaignPerformancePage = lazy(() => import('../pages/campaign-performance/CampaignPerformancePage').then(module => ({ default: module.CampaignPerformancePage })));
const WorkflowCenterPage = lazy(() => import('../pages/workflow-center/WorkflowCenterPage').then(module => ({ default: module.WorkflowCenterPage })));
const TaskDiagnostics = lazy(() => import('../pages/platform-admin/TaskDiagnostics').then(module => ({ default: module.TaskDiagnostics })));
const ErrorMonitorPage = lazy(() => import('../pages/platform-admin/ErrorMonitorPage').then(module => ({ default: module.ErrorMonitorPage })));
const ResourceCenterPage = lazy(() => import('../pages/resource-center/ResourceCenterPage').then(module => ({ default: module.ResourceCenterPage })));
const SettingsPage = lazy(() => import('../pages/settings/SettingsPage').then(module => ({ default: module.SettingsPage })));
const SchemaFormTableDemo = lazy(() => import('../pages/settings/SchemaFormTableDemo').then(module => ({ default: module.SchemaFormTableDemo })));
const BrandAccessGrantsPage = lazy(() => import('../pages/brand-access/BrandAccessGrantsPage').then(module => ({ default: module.BrandAccessGrantsPage })));
const BrandsPage = lazy(() => import('../pages/brands/BrandsPage').then(module => ({ default: module.BrandsPage })));
const ModelConfigPage = lazy(() => import('../pages/model-config/ModelConfigPage').then(module => ({ default: module.ModelConfigPage })));
const AdflowPage = lazy(() => import('../pages/adflow/AdflowPage').then(module => ({ default: module.AdflowPage })));
const AnalyticsPage = lazy(() => import('../pages/analytics/AnalyticsPage').then(module => ({ default: module.AnalyticsPage })));
import { usePlatformState } from './usePlatformState';
import { FailureFeedback } from './useFailureFeedback';
import { useGlobalStore } from './providers/global-store';
import { useSnapshotArchiveNotifications } from './useSnapshotArchiveNotifications';
import { useGenerationArchiveNotifications } from './useGenerationArchiveNotifications';
import { ActionProgressOverlay } from '../components/ActionProgressOverlay';
const BillingPage = lazy(() => import('../pages/billing/BillingPage').then(module => ({ default: module.BillingPage })));
const PlatformBillingPage = lazy(() => import('../pages/billing/PlatformBillingPage').then(module => ({ default: module.PlatformBillingPage })));
const PlatformAdminPage = lazy(() => import('../pages/platform-admin/PlatformAdminPage').then(module => ({ default: module.PlatformAdminPage })));
const EnterprisePage = lazy(() => import('../pages/enterprise/EnterprisePage').then(module => ({ default: module.EnterprisePage })));
const EnterprisesPage = lazy(() => import('../pages/enterprise/EnterprisesPage').then(module => ({ default: module.EnterprisesPage })));
const JoinEnterprisePage = lazy(() => import('../pages/enterprise/JoinEnterprisePage').then(module => ({ default: module.JoinEnterprisePage })));
const AccountPage = lazy(() => import('../pages/enterprise/AccountPage').then(module => ({ default: module.AccountPage })));
import { CreditConfirmation } from '../features/billing/CreditConfirmation';
import { ForbiddenPage, FissionRoute, NotFoundPage, PermissionDeniedPage, ProductRecreationRoute, ProductRoute, RecreationFissionRoute, RecreationVideoRoute, VideoRoute } from './routes';

export function PlatformRouter() {
  const { role, setRole } = useRole();
  const { mode, status, session } = useAuthSession();
  const location = useLocation();
  const { state, patch, notify, toast, toastTone, reset, actionProgress, startAction, finishAction } = usePlatformState();
  const workspaceId=useGlobalStore(store=>store.currentWorkspace?.id);
  useSnapshotArchiveNotifications(mode==='server' && status==='authenticated' && session?.workspaceId ? JSON.stringify([session?.id,session?.workspaceId,workspaceId]) : '',notify);
  useGenerationArchiveNotifications(mode==='server' && status==='authenticated' && session?.workspaceId ? JSON.stringify([session?.id,session?.workspaceId,workspaceId]) : '',notify);
  const isServerMode = mode === 'server';
  const accountRole = isServerMode ? session?.role ?? 'brand_operator' : role;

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

  if(location.pathname==='/account-closure/request') return <AccountClosureRequest/>;
  if(location.pathname==='/account-closure') return <AccountClosureResult/>;
  if(location.pathname==='/join-enterprise') return <JoinEnterprisePage/>;
  if (status !== 'authenticated') {
    if (status === 'checking') return <div className="state-page"><OperationProgress title="正在连接服务" detail="正在校验登录会话…" /></div>;
    if (location.pathname !== '/') return <Navigate to="/" replace />;
    return <ServerLogin />;
  }

  if (isServerMode && !session?.workspaceId && accountRole === 'platform_admin' && location.pathname === '/settings') return <Navigate to="/settings/smtp" replace />;
  const platformManagement = accountRole === 'platform_admin' && (/^\/platform-admin(\/|$)/.test(location.pathname) || location.pathname === '/review-center' || location.pathname === '/settings/smtp');
  if (isServerMode && !session?.workspaceId && !platformManagement && !/^\/(appeals|messages|admin\/appeals)(\/|$)/.test(location.pathname) && !['/', '/enterprises', '/platform-billing', '/account', ...(session?.role==='platform_admin'?['/platform-admin']:[])].includes(location.pathname)) {
    return <AppShell role={accountRole} state={state} notify={notify} resetPlatformState={reset}><PermissionDeniedPage /></AppShell>;
  }

  if (isHiddenModulePath(location.pathname)) return <Navigate to="/product-selection" replace />;

  const dataBoundDashboard = <DataBoundDashboard Stat={Stat} />;
  const legacyDashboard = <DashboardPage Card={Card} Stat={Stat} Status={Status} />;
  const dashboardRoute = isServerMode ? dataBoundDashboard : legacyDashboard;

  return <AppShell role={accountRole} state={state} notify={notify} resetPlatformState={reset}>
    <FailureFeedback scope={JSON.stringify([session?.id, session?.workspaceId, workspaceId])} />
    <CreditConfirmation />
    <ActionProgressOverlay open={Boolean(actionProgress)} title={actionProgress?.title ?? ''} detail={actionProgress?.detail} progress={actionProgress?.progress ?? null} />
    {toast && <div className="toast" role={toastTone === 'error' ? 'alert' : 'status'}>{toast}</div>}
    <Routes>
      <Route path="/messages" element={<MessageCenter/>}/>
      <Route path="/appeals" element={<AppealsPage/>}/>
      <Route path="/appeals/:id" element={<AppealDetailPage/>}/>
      <Route path="/admin/appeals" element={accountRole==='platform_admin'?<AppealsPage admin/>:<PermissionDeniedPage/>}/>
      <Route path="/admin/appeals/:id" element={accountRole==='platform_admin'?<AppealDetailPage admin/>:<PermissionDeniedPage/>}/>
      <Route path="/billing" element={<BillingPage />} />
      <Route path="/platform-billing" element={accountRole==='platform_admin'?<PlatformBillingPage />:<PermissionDeniedPage/>} />
      <Route path="/platform-admin" element={accountRole === 'platform_admin' ? <PlatformAdminPage /> : <PermissionDeniedPage />} />
      <Route path="/enterprises" element={accountRole==='platform_admin'?<EnterprisesPage/>:<PermissionDeniedPage/>}/>
      <Route path="/enterprise" element={['tenant_admin','platform_admin'].includes(accountRole)?<EnterprisePage/>:<PermissionDeniedPage/>}/>
      <Route path="/account" element={<AccountPage/>}/>
      <Route path="/" element={isServerMode&&accountRole==='platform_admin'?<Navigate to="/enterprises" replace/>:!advertisingEnabled ? <Navigate to="/product-selection" replace /> : isServerMode ? dataBoundDashboard : <Navigate to="/dashboard" replace />} />
      <Route path="/dashboard" element={dashboardRoute} />
      <Route path="/dashboard/legacy" element={legacyDashboard} />
      <Route path="/dashboard/data" element={<DataBoundDashboard Stat={Stat} />} />
      <Route path="/dashboard/query" element={<QueryBoundDashboard Stat={Stat} />} />
      <Route path="/product-selection" element={<ProductRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/recreation" element={<ProductRecreationRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/recreation/sessions/:recreationSessionId" element={<ProductRecreationRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/recreation/video-materials" element={<RecreationVideoRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/recreation/content-fission" element={<RecreationFissionRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/recreation/content-fission/batches/:batchId" element={<FissionRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/product-recreation" element={<Navigate to="/recreation" replace />} />
      <Route path="/video-materials" element={<VideoRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/content-fission" element={<FissionRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/content-fission/batches/:batchId" element={<FissionRoute state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} />} />
      <Route path="/creation-history" element={<PermissionGate role={role} permission={PERMISSIONS.contentRead}><CreationHistoryPage /></PermissionGate>} />
      <Route path="/adflow" element={<PermissionGate role={role} permission={PERMISSIONS.campaignsRead}><AdflowPage state={state} patch={patch} notify={notify} startAction={startAction} finishAction={finishAction} /></PermissionGate>} />
      <Route path="/analytics" element={<PermissionGate role={role} permission={PERMISSIONS.analyticsRead}><AnalyticsPage state={state} notify={notify} startAction={startAction} finishAction={finishAction} Card={Card} Status={Status} TrendChart={TrendChart} Funnel={Funnel} /></PermissionGate>} />
      <Route path="/operations" element={<PermissionGate role={role} permission={PERMISSIONS.operationsRead}><OperationsPage state={state} Card={Card} Stat={Stat} /></PermissionGate>} />
      <Route path="/finance" element={role === 'brand_operator' ? <ForbiddenPage /> : <PermissionGate role={role} permission={PERMISSIONS.financeRead}><FinancePage state={state} Card={Card} Stat={Stat} /></PermissionGate>} />
      <Route path="/settings/schema-demo" element={accountRole==='platform_admin'?<SchemaFormTableDemo />:<PermissionDeniedPage/>} />
      <Route path="/ad-accounts" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><AdAccountsPage /></PermissionGate>} />
      <Route path="/platform-connections" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><PlatformConnectionsPage /></PermissionGate>} />
      <Route path="/prompts" element={<PermissionGate role={role} permission={PERMISSIONS.contentRead}><PromptManagementPage /></PermissionGate>} />
      <Route path="/campaign-performance" element={<PermissionGate role={role} permission={PERMISSIONS.analyticsRead}><CampaignPerformancePage /></PermissionGate>} />
      <Route path="/generation-tasks" element={<PermissionGate role={role} permission={PERMISSIONS.contentRead}><GenerationTasksPage /></PermissionGate>} />
      <Route path="/workflow-center" element={<PermissionGate role={role} permission={PERMISSIONS.operationsRead}><WorkflowCenterPage /></PermissionGate>} />
      <Route path="/platform-admin/tasks" element={accountRole === 'platform_admin' ? <TaskDiagnostics /> : <PermissionDeniedPage />} />
      <Route path="/platform-admin/error-monitor" element={isServerMode && accountRole === 'platform_admin' ? <ErrorMonitorPage /> : <PermissionDeniedPage />} />
      <Route path="/review-center" element={<Navigate to={accountRole === 'platform_admin' ? '/platform-admin/tasks' : '/generation-tasks'} replace />} />
      <Route path="/resource-center" element={<PermissionGate role={role} permission={PERMISSIONS.operationsRead}><ResourceCenterPage /></PermissionGate>} />
      <Route path="/settings/:section?" element={accountRole==='platform_admin'?<SettingsPage role={accountRole} notify={notify} Card={Card} Status={Status} />:<Navigate to="/account" replace/>} />
      <Route path="/audit" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><AuditLogsPage /></PermissionGate>} />
      <Route path="/model-config" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><ModelConfigPage /></PermissionGate>} />
      <Route path="/brand-access" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><BrandAccessGrantsPage /></PermissionGate>} />
      <Route path="/brands" element={<PermissionGate role={role} permission={PERMISSIONS.settingsManage}><BrandsPage /></PermissionGate>} />
      {/* 兼容旧链接，但不再展示成员管理、权限管理或工作空间切换页面。 */}
      <Route path="/workspace-members" element={<Navigate to="/enterprise" replace />} />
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


