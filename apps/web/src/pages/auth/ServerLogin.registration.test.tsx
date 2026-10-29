import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerLogin } from './ServerLogin';

const auth = vi.hoisted(() => ({
  status: 'anonymous', session: null, error: '', clearError: vi.fn(), login: vi.fn(), register: vi.fn(),
}));
vi.mock('../../features/auth/auth-session', () => ({ useAuthSession: () => auth }));

describe('login defaults', () => {
  beforeEach(() => { vi.clearAllMocks(); });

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
  beforeEach(() => { vi.clearAllMocks(); });

  function form(password = 'test-password', confirmation = password) {
    render(<ServerLogin />);
    fireEvent.click(screen.getByRole('tab', { name: '注册' }));
    fireEvent.change(screen.getByTestId('register.email'), { target: { value: 'direct@example.test' } });
    fireEvent.change(screen.getByTestId('register.password'), { target: { value: password } });
    fireEvent.change(screen.getByTestId('register.confirmPassword'), { target: { value: confirmation } });
  }

  it('submits without a code or invitation', async () => {
    form();
    expect(screen.queryByText(/验证码|邀请码/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('register.submit'));
    await waitFor(() => expect(auth.register).toHaveBeenCalledWith({ email: 'direct@example.test', password: 'test-password', displayName: undefined, workspaceName: undefined }));
  });

  it('rejects a short password before calling the API', () => {
    form('short');
    fireEvent.click(screen.getByTestId('register.submit'));
    expect(screen.getByRole('alert')).toHaveTextContent('密码至少需要 8 位');
    expect(auth.register).not.toHaveBeenCalled();
  });

  it('rejects a mismatched confirmation before calling the API', () => {
    form('test-password', 'other-password');
    fireEvent.click(screen.getByTestId('register.submit'));
    expect(screen.getByRole('alert')).toHaveTextContent('两次输入的密码不一致');
    expect(auth.register).not.toHaveBeenCalled();
  });
});
