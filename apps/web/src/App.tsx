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
const ForgotPasswordPage = lazy(() => import('./pages/auth/ForgotPasswordPage').then(module => ({default:module.ForgotPasswordPage})));
const JoinEnterprisePage = lazy(() => import('./pages/enterprise/JoinEnterprisePage').then(module=>({default:module.JoinEnterprisePage})));
const EnterpriseOnboardingPage = lazy(() => import('./pages/enterprise/EnterpriseOnboardingPage').then(module=>({default:module.EnterpriseOnboardingPage})));
const AccountClosureResult = lazy(() => import('./pages/enterprise/CloseAccountButton').then(module=>({default:module.AccountClosureResult})));
const AccountClosureRequest = lazy(() => import('./pages/enterprise/CloseAccountButton').then(module=>({default:module.AccountClosureRequest})));

function AppContent() {
  const { status, mode, session } = useAuthSession();
  const location = useLocation();
  if (location.pathname === '/account-closure') return <Suspense fallback={<div className="state-page"><OperationProgress title="正在加载注销申请" /></div>}><AccountClosureResult /></Suspense>;
  if (location.pathname === '/account-closure/request') return <Suspense fallback={<div className="state-page"><OperationProgress title="正在加载账户验证" /></div>}><AccountClosureRequest /></Suspense>;
  if (location.pathname === '/forgot-password') return <Suspense fallback={<div className="state-page"><OperationProgress title="正在加载账户验证" /></div>}><ForgotPasswordPage /></Suspense>;
  if (location.pathname === '/join-enterprise') return <Suspense fallback={<div className="state-page"><OperationProgress title="正在加载邀请" /></div>}><JoinEnterprisePage /></Suspense>;
  if (status === 'checking') return <div className="state-page"><OperationProgress title="正在连接服务" detail="正在校验登录会话…" /></div>;
  if (status === 'anonymous') {
    if (location.pathname === '/register') return <ServerLogin key="register" initialMode="register"/>;
    return location.pathname === '/' ? <ServerLogin key="login"/> : <Navigate to="/" replace />;
  }
  if (mode==='server' && status==='authenticated' && session && !session.workspaceId && session.role!=='platform_admin') {
    return <Suspense fallback={<div className="state-page"><OperationProgress title="正在加载企业入驻"/></div>}><EnterpriseOnboardingPage account={location.pathname==='/account'}/></Suspense>;
  }
  return <Suspense fallback={<div className="state-page"><OperationProgress title="正在加载工作台" /></div>}><AuthenticatedApp /></Suspense>;
}

export default function App() {
  return <BrowserRouter><BuildUpdateGuard /><QueryClientProvider><ServerHealthGate><RoleProvider><AuthSessionProvider><AppContent /></AuthSessionProvider></RoleProvider></ServerHealthGate></QueryClientProvider></BrowserRouter>;
}
