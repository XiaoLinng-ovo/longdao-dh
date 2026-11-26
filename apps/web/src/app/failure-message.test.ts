import { describe, expect, it } from 'vitest';
import { failureMessage } from './failure-message';

describe('safe SMTP failure messages', () => {
  it('preserves fixed actionable messages instead of echoing transport secrets', () => {
    const error = Object.assign(Error('private password smtp://admin:secret@server'), { status: 503, code: 'SMTP_VERIFY_FAILED', requestId: 'mail-check-1' });
    expect(failureMessage(error, '邮箱操作')).toBe('邮箱操作失败：SMTP 连接测试失败，请检查邮箱配置或稍后重试（问题编号：mail-check-1）');
  });
  it('keeps unknown test outcomes distinct from definite delivery failure', () => {
    const error = Object.assign(Error('technical details'), { status: 503, code: 'SMTP_RESULT_UNRECORDED' });
    expect(failureMessage(error, '邮箱操作')).toContain('结果暂时无法确认');
    expect(failureMessage(error, '邮箱操作')).toContain('不要重复发送');
  });
  it('keeps unrelated server errors generic and authentication errors authoritative', () => {
    expect(failureMessage(Object.assign(Error('private credentials'), { status: 503, code: 'OTHER' }))).toBe('操作失败：服务暂时不可用，请稍后重试');
    expect(failureMessage(Object.assign(Error('private credentials'), { status: 401, code: 'SMTP_VERIFY_FAILED' }))).toBe('操作失败：登录已过期，请重新登录');
  });
  it('does not expose unknown server messages or invalid diagnostic references', () => {
    const error = Object.assign(Error('数据库 password=secret'), { status: 500, code: 'constructor', requestId: 'https://secret.test' });
    expect(failureMessage(error)).toBe('操作失败：服务暂时不可用，请稍后重试');
  });
});
