import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SmtpSettingsPanel } from './SmtpSettingsPanel';
import { settingsClient, type SmtpSettingsSnapshot } from '../../services/settings-client';
const { failureNotify } = vi.hoisted(() => ({ failureNotify: vi.fn() }));
vi.mock('../../app/usePlatformState', () => ({ useOptionalPlatformState: () => ({ notify: failureNotify }) }));

const saved: SmtpSettingsSnapshot = { host: 'smtp.example.com', port: 465, secure: true, username: 'sender@example.com', sender: 'sender@example.com', senderName: 'Longdao', replyTo: 'reply@example.com', password: { configured: true, masked: 'never-render-this' }, source: 'settings' };
function setup() {
  vi.spyOn(settingsClient, 'getSmtp').mockResolvedValue(structuredClone(saved));
  const notify = vi.fn();
  render(<SmtpSettingsPanel notify={notify} />);
  return notify;
}

describe('SmtpSettingsPanel', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });
  it('matches the reference sections and hides the saved secret', async () => {
    setup();
    expect(await screen.findByRole('heading', { name: 'SMTP 设置' })).toBeInTheDocument();
    expect(screen.getByText('配置用于发送验证码的邮件服务')).toBeInTheDocument();
    expect(screen.getByLabelText('SMTP 密码')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('SMTP 密码')).toHaveValue('');
    expect(screen.getByText('密码已配置，留空以保留当前值。')).toBeInTheDocument();
    expect(screen.queryByText('never-render-this')).not.toBeInTheDocument();
    expect(screen.getByLabelText('发件人名称')).toHaveValue('Longdao');
    expect(screen.getByRole('switch', { name: /使用 TLS/ })).toBeChecked();
    expect(screen.getByRole('button', { name: '发送测试邮件' })).toBeDisabled();
  });
  it('saves sender name without resubmitting a masked or empty password, and preserves reply-to', async () => {
    const save = vi.spyOn(settingsClient, 'saveSmtp').mockResolvedValue({ ...saved, senderName: 'New sender' });
    const notify = setup();
    fireEvent.change(await screen.findByLabelText('发件人名称'), { target: { value: 'New sender' } });
    expect(screen.getByRole('button', { name: '测试连接' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '保存邮箱配置' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ senderName: 'New sender', replyTo: saved.replyTo, password: undefined })));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('邮箱配置已保存'));
    expect(screen.getByLabelText('SMTP 密码')).toHaveValue('');
  });
  it('tests the connection independently without sending an email', async () => {
    const verify = vi.spyOn(settingsClient, 'verifySmtp').mockResolvedValue({ ok: true, message: 'connection ok' });
    const send = vi.spyOn(settingsClient, 'testSmtp');
    const notify = setup();
    fireEvent.click(await screen.findByRole('button', { name: '测试连接' }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('connection ok'));
    expect(verify).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
  it('sends the test email to the entered recipient and reports errors', async () => {
    const send = vi.spyOn(settingsClient, 'testSmtp').mockRejectedValue(new Error('connection refused'));
    const notify = setup();
    fireEvent.change(await screen.findByLabelText('收件人邮箱'), { target: { value: 'test@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: '发送测试邮件' }));
    await waitFor(() => expect(failureNotify).toHaveBeenCalledWith('邮箱操作失败：服务或网络暂时不可用，请稍后重试', expect.objectContaining({ tone: 'error', duration: 3500 })));
    expect(notify).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('邮箱操作失败');
    expect(screen.getByLabelText('收件人邮箱')).toHaveValue('test@example.com');
    expect(send).toHaveBeenCalledWith('test@example.com');
    expect(screen.getByRole('button', { name: '发送测试邮件' })).toBeEnabled();
  });
  it('does not allow saving defaults after a failed initial load and supports retry', async () => {
    vi.spyOn(settingsClient, 'getSmtp').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(saved);
    render(<SmtpSettingsPanel notify={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('邮箱配置加载失败');
    expect(failureNotify).toHaveBeenCalledWith(expect.stringContaining('邮箱操作失败'), expect.objectContaining({ tone: 'error', duration: 3500 }));
    expect(screen.queryByRole('button', { name: '保存邮箱配置' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByLabelText('SMTP 主机')).toHaveValue(saved.host);
  });
  it('keeps unsaved values and redacts technical details after saving fails', async () => {
    vi.spyOn(settingsClient, 'saveSmtp').mockRejectedValue(Error('postgres://user:password@host SELECT * FROM settings'));
    setup();fireEvent.change(await screen.findByLabelText('发件人名称'), { target: { value: '未保存的名称' } });
    fireEvent.click(screen.getByRole('button', { name: '保存邮箱配置' }));
    expect(await screen.findByRole('alert')).not.toHaveTextContent('password');
    expect(screen.getByLabelText('发件人名称')).toHaveValue('未保存的名称');
    expect(screen.getByRole('button', { name: '保存邮箱配置' })).toBeEnabled();
  });
  it('does not emit a late load failure after leaving the page', async () => {
    let reject!: (error: Error) => void;
    vi.spyOn(settingsClient, 'getSmtp').mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
    const view = render(<SmtpSettingsPanel notify={vi.fn()} />);view.unmount();
    await act(async () => reject(Error('late failure')));expect(failureNotify).not.toHaveBeenCalled();
  });
  it('separates complete configuration from untested connection and email submission', async () => {
    vi.spyOn(settingsClient, 'getSmtp').mockResolvedValue({ ...saved, configuration: { complete: true, passwordReadable: true, issues: [] }, checks: { available: true, connection: null, testEmail: null } });
    render(<SmtpSettingsPanel notify={vi.fn()} />);
    expect(await screen.findByText('已完整')).toBeInTheDocument();
    expect(screen.getAllByText('未测试')).toHaveLength(2);
  });
  it('shows a persisted test timestamp but hides old results while editing', async () => {
    vi.spyOn(settingsClient, 'getSmtp').mockResolvedValue({ ...saved, configuration: { complete: true, passwordReadable: true, issues: [] }, checks: { available: true, connection: { status: 'passed', checkedAt: '2026-11-26T01:02:03.000Z', errorCode: null }, testEmail: null } });
    render(<SmtpSettingsPanel notify={vi.fn()} />);
    expect(await screen.findByText('已通过')).toBeInTheDocument();
    expect(screen.getByText(/2026.*11.*26/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('SMTP 主机'), { target: { value: 'new.example.com' } });
    expect(screen.queryByText('已通过')).not.toBeInTheDocument();
    expect(screen.getAllByText('待保存后测试')).toHaveLength(2);
  });
  it('updates only the tested status after a successful connection check', async () => {
    const checks = { available: true, connection: { status: 'passed' as const, checkedAt: '2026-11-26T01:02:03.000Z', errorCode: null }, testEmail: null };
    vi.spyOn(settingsClient, 'verifySmtp').mockResolvedValue({ ok: true, message: '连接测试通过', checks });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: '测试连接' }));
    expect(await screen.findByText('已通过')).toBeInTheDocument();
    expect(screen.getByText('未测试')).toBeInTheDocument();
  });
});
