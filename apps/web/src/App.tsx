import { OperationProgress } from './components/OperationProgress';
import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, useLocation } from 'react-router-dom';
import { AuthSessionProvider, useAuthSession } from './features/auth/auth-session';
import { RoleProvider } from './features/auth/useRole';
import { ServerHealthGate } from './features/system/ServerHealthGate';
import { QueryClientProvider } from './app/providers/query-provider';
import { ServerLogin } from './pages/auth/ServerLogin';
import { BuildUpdateGuard } from './features/system/BuildUpdateGuard';

const AuthenticatedApp = lazy(() => import('./app/AuthenticatedApp'));

function AppContent() {
  const { status } = useAuthSession();
  const location = useLocation();
  if (status === 'checking') return <div className="state-page"><OperationProgress title="正在连接服务" detail="正在校验登录会话…" /></div>;
  if (status === 'anonymous') return location.pathname === '/' ? <ServerLogin /> : <Navigate to="/" replace />;
  return <Suspense fallback={<div className="state-page"><OperationProgress title="正在加载工作台" /></div>}><AuthenticatedApp /></Suspense>;
}

export default function App() {
  return <BrowserRouter><BuildUpdateGuard /><QueryClientProvider><ServerHealthGate><RoleProvider><AuthSessionProvider><AppContent /></AuthSessionProvider></RoleProvider></ServerHealthGate></QueryClientProvider></BrowserRouter>;
}
