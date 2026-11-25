import type { ReactNode } from 'react';
import { Building2, LogIn, UserPlus } from 'lucide-react';
import './auth-entry.css';

export function AuthEntryLayout({ active, title, description, children, notice }: {
  active: 'login' | 'register' | 'join';
  title: string;
  description: string;
  children: ReactNode;
  notice?: ReactNode;
}) {
  return (
    <main className="login-page auth-entry-page">
      {notice}
      <section className="login-intro" aria-label="龙道智能带货平台">
        <span className="login-intro-eyebrow">SMART COMMERCE PLATFORM</span>
        <h1>龙道智能带货平台</h1>
        <p>商品选品、短视频素材筛选与裂变创作工作台。</p>
      </section>
      <section className="login-card" aria-labelledby="auth-entry-title">
        <div className="login-brand-mark" aria-hidden="true">龙</div>
        <div className="login-heading">
          <span>LONGDAO COMMERCE</span>
          <h2 id="auth-entry-title">{title}</h2>
          <p>{description}</p>
        </div>
        <nav className="auth-entry-nav" aria-label="账号入口">
          <a href="/" aria-current={active === 'login' ? 'page' : undefined}>
            <LogIn size={17} aria-hidden="true" />登录账号
          </a>
          <a href="/register" aria-current={active === 'register' ? 'page' : undefined}>
            <UserPlus size={17} aria-hidden="true" />注册账号
          </a>
          <a href="/join-enterprise" aria-current={active === 'join' ? 'page' : undefined}>
            <Building2 size={17} aria-hidden="true" />加入企业
          </a>
        </nav>
        {children}
        <p className="login-footer">龙道智能带货平台</p>
      </section>
    </main>
  );
}
