import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerLogin } from './ServerLogin';

const auth = vi.hoisted(() => ({
  status: 'anonymous', session: null, error: '', clearError: vi.fn(), login: vi.fn(), sendRegistrationEmailCode: vi.fn(), register: vi.fn(),
}));
vi.mock('../../features/auth/auth-session', () => ({ useAuthSession: () => auth }));

describe('self-service account entry', () => {
  beforeEach(() => { vi.clearAllMocks(); auth.login.mockResolvedValue(undefined); });
  afterEach(() => { vi.useRealTimers(); auth.error = ''; });

  it('auto-dismisses an auth failure toast while retaining the form error', async () => {
    vi.useFakeTimers(); auth.error = '账号或密码不正确'; render(<ServerLogin />);
    expect(screen.getByRole('status')).toHaveTextContent('登录失败');
    await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('账号或密码不正确');
  });

  it('opens with empty credentials and links to public registration', () => {
    render(<ServerLogin />);
    expect(screen.getByTestId('login.email')).toHaveValue('');
    expect(screen.getByTestId('login.password')).toHaveValue('');
    expect(screen.getByRole('link', { name: '注册账号' })).toHaveAttribute('href', '/register');
    expect(screen.queryByRole('tab', { name: '注册' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('register.submit')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '发送验证码' })).not.toBeInTheDocument();
    expect(auth.register).not.toHaveBeenCalled();
    expect(auth.sendRegistrationEmailCode).not.toHaveBeenCalled();
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('places both account entries before the login form and separates password recovery', () => {
    render(<ServerLogin />);
    const entries = screen.getByRole('navigation', { name: '账号入口' });
    expect(within(entries).getByRole('link', { name: '登录账号' })).toHaveAttribute('aria-current', 'page');
    const join = within(entries).getByRole('link', { name: '加入企业' });
    expect(join).toHaveAttribute('href', '/join-enterprise');
    expect(join).not.toHaveAttribute('aria-current');
    expect(entries.compareDocumentPosition(screen.getByTestId('login.email')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const recovery = screen.getByRole('link', { name: '忘记密码？' });
    expect(recovery).toHaveAttribute('href', '/forgot-password');
    expect(screen.getByTestId('login.password').compareDocumentPosition(recovery) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(recovery.compareDocumentPosition(screen.getByTestId('login.submit')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('link', { name: '加入企业' })).toHaveLength(1);
  });

  it('keeps password visibility and login submission working', async () => {
    render(<ServerLogin />);
    const password = screen.getByTestId('login.password');
    fireEvent.change(screen.getByTestId('login.email'), { target: { value: 'person@example.test' } });
    fireEvent.change(password, { target: { value: 'personal-password' } });
    fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
    expect(password).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: '隐藏密码' }));
    expect(password).toHaveAttribute('type', 'password');
    fireEvent.submit(screen.getByTestId('login.submit').closest('form')!);
    await waitFor(() => expect(auth.login).toHaveBeenCalledWith('person@example.test', 'personal-password'));
    expect(auth.register).not.toHaveBeenCalled();
  });

  it('registers a verified account without creating an enterprise in the registration form', async () => {
    auth.register.mockResolvedValue(undefined);
    auth.sendRegistrationEmailCode.mockResolvedValue({retryAfterSeconds:60,expiresInSeconds:600});
    render(<ServerLogin initialMode="register"/>);
    fireEvent.change(screen.getByTestId('register.email'), {target:{value:'founder@example.test'}});
    fireEvent.change(screen.getByTestId('register.displayName'), {target:{value:'企业创办人'}});
    fireEvent.click(screen.getByTestId('register.sendCode'));
    await waitFor(()=>expect(auth.sendRegistrationEmailCode).toHaveBeenCalledWith('founder@example.test'));
    fireEvent.change(screen.getByTestId('register.password'), {target:{value:'Secure-password-123'}});
    fireEvent.change(screen.getByTestId('register.confirmPassword'), {target:{value:'Secure-password-123'}});
    fireEvent.change(screen.getByTestId('register.verificationCode'), {target:{value:'123456'}});
    fireEvent.click(screen.getByTestId('register.submit'));
    await waitFor(()=>expect(auth.register).toHaveBeenCalledWith({email:'founder@example.test',displayName:'企业创办人',password:'Secure-password-123',verificationCode:'123456'}));
    expect(screen.queryByLabelText('企业名称')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('邀请码')).not.toBeInTheDocument();
  });
});
