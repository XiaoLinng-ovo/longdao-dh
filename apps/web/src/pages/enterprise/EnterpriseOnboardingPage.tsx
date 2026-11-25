import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Building2, ChevronDown, LogOut, Plus, UserRound } from 'lucide-react';
import { useAuthSession } from '../../features/auth/auth-session';
import { authRequest } from '../../services/enterprise-api';
import { WORKFLOW_STORAGE_KEY } from '../../app/types';
import { AccountPage } from './AccountPage';
import './enterprise.css';
import './onboarding.css';

export function EnterpriseOnboardingPage({ account = false }: { account?: boolean }) {
  const { session, logout } = useAuthSession();
  const [creating, setCreating] = useState(false), [name, setName] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [menu, setMenu] = useState(false);
  const profile = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent) => { if (event.target instanceof Node && !profile.current?.contains(event.target)) setMenu(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(false); };
    window.addEventListener('pointerdown', close); window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', escape); };
  }, [menu]);
  async function create() {
    if (busy || !name.trim()) return;
    setBusy(true); setError('');
    try {
      await authRequest('enterprise/create', { name: name.trim() });
      try { window.localStorage.removeItem(WORKFLOW_STORAGE_KEY); } catch { /* Storage may be disabled. */ }
      window.location.replace('/');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '创建失败，请稍后重试'); setBusy(false); }
  }
  return <main className="enterprise-onboarding">
    <header className="onboarding-header"><strong>龙道智能带货平台</strong>
      <div className="onboarding-profile" ref={profile}>
        <button type="button" className="onboarding-profile-trigger" aria-label="打开用户信息" aria-expanded={menu} onClick={() => setMenu(value => !value)}><UserRound size={17}/><span>{session?.displayName}</span><ChevronDown size={15}/></button>
        {menu && <section className="onboarding-profile-menu" aria-label="用户信息"><strong>{session?.displayName}</strong><small>{session?.email}</small>
          <a href="/account"><UserRound size={16}/>账户信息</a>
          <button type="button" onClick={() => { void logout().catch(cause => setError(cause instanceof Error ? cause.message : '退出失败')); }}><LogOut size={16}/>退出登录</button>
        </section>}
      </div>
    </header>
    <div className="onboarding-content">
      {account ? <><a className="enterprise-back" href="/"><ArrowLeft size={16}/>返回企业入驻</a><AccountPage/></> : <>
        <h1>{creating ? '创建企业' : '选择企业归属'}</h1>
        {creating ? <form className="enterprise-form onboarding-create" onSubmit={event => { event.preventDefault(); void create(); }}>
          <label className="wide">企业名称<input autoFocus required maxLength={160} autoComplete="organization" value={name} onChange={event => setName(event.target.value)} disabled={busy}/></label>
          <div className="enterprise-actions wide"><button className="btn outline" type="button" disabled={busy} onClick={() => { setCreating(false); setError(''); }}><ArrowLeft size={16}/>返回</button><button className="btn primary" disabled={busy || !name.trim()}><Plus size={16}/>{busy ? '创建中' : '创建并进入企业'}</button></div>
        </form> : <div className="onboarding-options">
          <button type="button" onClick={() => setCreating(true)}><Plus size={23}/><span>创建企业</span><ArrowRight size={18}/></button>
          <a href="/join-enterprise"><Building2 size={23}/><span>加入企业</span><ArrowRight size={18}/></a>
        </div>}
      </>}
      {error && <p className="enterprise-message" role="alert">{error}</p>}
    </div>
  </main>;
}
