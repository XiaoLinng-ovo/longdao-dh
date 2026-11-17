import { describe, expect, it, vi } from 'vitest';
import { createServerAuth } from './server-auth';
describe('localized auth failures', () => {
  it.each([['INVALID_CREDENTIALS', 401, '邮箱或密码错误'], ['INVALID_REQUEST', 400, '格式是否正确'], ['UNKNOWN', 429, '操作过于频繁']])('localizes %s', async (code, status, message) => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code, message: 'English error' } }), { status: Number(status) }));
    const auth = createServerAuth({ baseUrl: '', fetchImpl });
    await expect(auth.login('a@example.com', 'bad')).rejects.toThrow(String(message));
  });
  it('localizes transport and invalid-response failures', async () => {
    const fetchImpl = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 502 }));
    const auth = createServerAuth({ baseUrl: '', fetchImpl });
    await expect(auth.login('a@example.com', 'bad')).rejects.toThrow('网络连接失败');
    await expect(auth.login('a@example.com', 'bad')).rejects.toThrow('登录服务暂时不可用');
  });
});
