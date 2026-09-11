import { useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useRole } from '../features/auth/useRole';
import type { Role } from '../features/auth/roles';
import { can, PERMISSIONS, type Permission } from '../features/auth/permissions';
import { useAuthSession } from '../features/auth/auth-session';
import { ServerLogin } from '../pages/auth/ServerLogin';
import { AppShell } from '../layouts/AppShell/AppShell';
import { Card, Funnel, Stat, Status, TrendChart } from '../components/ui';
import { DashboardPage } from '../pages/dashboard/DashboardPage';
import { OperationsPage } from '../pages/operations/OperationsPage';
import { FinancePage } from '../pages/finance/FinancePage';
import { SettingsPage } from '../pages/settings/SettingsPage';
import { AdflowPage } from '../pages/adflow/AdflowPage';
import { AnalyticsPage } from '../pages/analytics/AnalyticsPage';
import { usePlatformState } from './usePlatformState';
import { ForbiddenPage, FissionRoute, NotFoundPage, PermissionDeniedPage, ProductRoute, VideoRoute } from './routes';
import { logOperation } from '../services/operation-log';

export function PlatformRouter() {
  const { role, setRole } = useRole();
  const { mode, status, session } = useAuthSession();
  const { state, patch, notify, toast } = usePlatformState();
  const changeRole = (next: typeof role) => { setRole(next); logOperation('role.switch', next); };

  useEffect(() => {
    if (mode === 'server' && session?.role) setRole(session.role);
  }, [mode, session?.role, setRole]);

  if (mode === 'server' && status !== 'authenticated') {
    if (status === 'checking') return <div className="state-page"><span className="state-icon">⌛</span><h2>正在连接服务</h2><p>正在校验登录会话…</p></div>;
    return <ServerLogin />;
  }

  return <AppShell role={role} setRole={changeRole} state={state} notify={notify}>
    {toast && <div className="toast" role="status">{toast}</div>}
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="/dashboard" element={<DashboardPage Card={Card} Stat={Stat} Status={Status} />} />
      <Route path="/product-selection" element={<ProductRoute state={state} patch={patch} notify={notify} />} />
      <Route path="/video-materials" element={<VideoRoute state={state} patch={patch} notify={notify} />} />
      <Route path="/content-fission" element={<FissionRoute state={state} patch={patch} notify={notify} />} />
      <Route path="/adflow" element={<PermissionGate role={role} permission={PERMISSIONS.campaignsRead}><AdflowPage state={state} patch={patch} notify={notify} /></PermissionGate>} />
      <Route path="/analytics" element={<PermissionGate role={role} permission={PERMISSIONS.analyticsRead}><AnalyticsPage state={state} notify={notify} Card={Card} Status={Status} TrendChart={TrendChart} Funnel={Funnel} /></PermissionGate>} />
      <Route path="/operations" element={<PermissionGate role={role} permission={PERMISSIONS.operationsRead}><OperationsPage state={state} Card={Card} Stat={Stat} /></PermissionGate>} />
      <Route path="/finance" element={role === 'brand_operator' ? <ForbiddenPage /> : <PermissionGate role={role} permission={PERMISSIONS.financeRead}><FinancePage state={state} Card={Card} Stat={Stat} /></PermissionGate>} />
      <Route path="/settings" element={<SettingsPage role={role} setRole={changeRole} notify={notify} Card={Card} Status={Status} />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  </AppShell>;
}

function PermissionGate({ role, permission, children }: { role: Role; permission: Permission; children: React.ReactNode }) {
  return can(role, permission) ? children : <PermissionDeniedPage />;
}
