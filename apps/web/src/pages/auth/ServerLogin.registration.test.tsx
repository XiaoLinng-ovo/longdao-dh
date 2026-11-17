import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerLogin } from './ServerLogin';

const auth = vi.hoisted(() => ({
  status: 'anonymous', session: null, error: '', clearError: vi.fn(), login: vi.fn(), sendRegistrationEmailCode: vi.fn(), register: vi.fn(),
}));
vi.mock('../../features/auth/auth-session', () => ({ useAuthSession: () => auth }));

function resetAuthMocks() {
  vi.clearAllMocks();
  auth.sendRegistrationEmailCode.mockResolvedValue({ sent: true, expiresInSeconds: 600, retryAfterSeconds: 60 });
  auth.login.mockResolvedValue(undefined);
  auth.register.mockResolvedValue(undefined);
}

describe('login defaults', () => {
  beforeEach(resetAuthMocks);

  it('opens with empty email and password even in development mode', () => {
    render(<ServerLogin />);
    expect(screen.getByTestId('login.email')).toHaveValue('');
    expect(screen.getByTestId('login.password')).toHaveValue('');
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('does not insert administrator credentials when switching back from registration', () => {
    render(<ServerLogin />);
    fireEvent.click(screen.getByRole('tab', { name: '注册' }));
    fireEvent.change(screen.getByTestId('register.email'), { target: { value: 'person@example.test' } });
    fireEvent.change(screen.getByTestId('register.password'), { target: { value: 'personal-password' } });
    fireEvent.click(screen.getByRole('tab', { name: '登录' }));
    expect(screen.getByTestId('login.email')).toHaveValue('');
    expect(screen.getByTestId('login.password')).toHaveValue('');
  });

  it('keeps password visibility and form submission working for manually entered credentials', async () => {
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
  });
});

describe('direct registration', () => {
  beforeEach(resetAuthMocks);

  function form(password = 'test-password', confirmation = password, verificationCode = '', invitationCode = '') {
    render(<ServerLogin />);
    fireEvent.click(screen.getByRole('tab', { name: '注册' }));
    fireEvent.change(screen.getByTestId('register.email'), { target: { value: 'direct@example.test' } });
    fireEvent.change(screen.getByTestId('register.password'), { target: { value: password } });
    fireEvent.change(screen.getByTestId('register.confirmPassword'), { target: { value: confirmation } });
    if (invitationCode) {
      fireEvent.change(screen.getByTestId('register.invitationCode'), { target: { value: invitationCode } });
    }
    if (verificationCode) {
      fireEvent.change(screen.getByTestId('register.verificationCode'), { target: { value: verificationCode } });
    }
  }

  function submitForm() {
    fireEvent.submit(screen.getByTestId('register.submit').closest('form')!);
  }

  it('requires an email verification code before registration', () => {
    form();
    submitForm();
    expect(screen.getByRole('alert')).toHaveTextContent('请输入 6 位邮箱验证码');
    expect(auth.register).not.toHaveBeenCalled();
  });

  it('sends a code and starts the resend cooldown', async () => {
    form();
    fireEvent.click(screen.getByRole('button', { name: '发送验证码' }));
    await waitFor(() => expect(auth.sendRegistrationEmailCode).toHaveBeenCalledWith('direct@example.test', undefined));
    expect(screen.getByTestId('register.codeNotice')).toHaveTextContent('验证码已发送，10 分钟内有效');
    expect(await screen.findByRole('button', { name: /60 秒后重发/ })).toBeDisabled();
  });

  it('submits the verification code with the registration payload', async () => {
    form('test-password', 'test-password', '123456', 'INVITE-2026');
    fireEvent.click(screen.getByTestId('register.submit'));
    await waitFor(() => expect(auth.register).toHaveBeenCalledWith({
      email: 'direct@example.test',
      password: 'test-password',
      verificationCode: '123456',
      invitationCode: 'INVITE-2026',
      displayName: undefined,
      workspaceName: undefined,
    }));
  });

  it('sends the invitation code when requesting an email code', async () => {
    form('test-password', 'test-password', '', 'INVITE-2026');
    fireEvent.click(screen.getByRole('button', { name: '发送验证码' }));
    await waitFor(() => expect(auth.sendRegistrationEmailCode).toHaveBeenCalledWith('direct@example.test', 'INVITE-2026'));
  });

  it('rejects a short password before calling the API', () => {
    form('short');
    submitForm();
    expect(screen.getByRole('alert')).toHaveTextContent('密码至少需要 8 位');
    expect(auth.register).not.toHaveBeenCalled();
  });

  it('rejects a mismatched confirmation before calling the API', () => {
    form('test-password', 'other-password');
    submitForm();
    expect(screen.getByRole('alert')).toHaveTextContent('两次输入的密码不一致');
    expect(auth.register).not.toHaveBeenCalled();
  });
});
