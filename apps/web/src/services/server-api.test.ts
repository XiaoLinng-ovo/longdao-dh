import { describe, expect, it, vi } from 'vitest';
import { createServerApi, createServerAuth } from './server-api';

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('createServerAuth', () => {
  it('logs in through /api/auth/login then maps /api/auth/me', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: { user: { id: 'u1', email: 'admin@longdao.local', displayName: 'Admin' }, workspaceId: 'ws-1' },
        error: null,
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: { id: 'u1', email: 'admin@longdao.local', displayName: 'Admin', workspaceId: 'ws-1', role: 'platform_admin' },
        error: null,
      }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test/', fetchImpl: fetchMock as unknown as typeof fetch });

    const session = await auth.login('admin@longdao.local', 'secret');

    expect(session).toEqual({
      id: 'u1',
      email: 'admin@longdao.local',
      displayName: 'Admin',
      workspaceId: 'ws-1',
      role: 'platform_admin',
    });
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://api.longdao.test/api/auth/login', {
      credentials: 'include',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@longdao.local', password: 'secret' }),
    });
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://api.longdao.test/api/auth/me', {
      credentials: 'include',
    });
  });

  it('uses login workspace when /api/auth/me omits it', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: { user: { id: 'u2', email: 'creator@longdao.local', displayName: 'Creator' }, workspaceId: 'ws-9' },
        error: null,
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: { id: 'u2', email: 'creator@longdao.local', displayName: 'Creator', role: 'creator' },
        error: null,
      }));

    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(auth.login('creator@longdao.local', 'secret')).resolves.toMatchObject({
      workspaceId: 'ws-9',
      role: 'creator',
    });
  });

  it('rejects login when the server returns an error envelope', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: null,
      error: { message: '账号已禁用，请联系管理员。' },
    }, 200));

    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(auth.login('admin@longdao.local', 'secret')).rejects.toThrow('账号已禁用，请联系管理员。');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns null from me when the server responds with 401', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: null,
      error: { message: '未登录。' },
    }, 401));

    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(auth.me()).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/auth/me', { credentials: 'include' });
  });
});

describe('createServerApi generation tasks and analytics export', () => {
  function textResponse(body: string, status = 200): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
    } as unknown as Response;
  }

  it('fetches a single generation task by id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        id: 't1', workspaceId: 'ws-1', type: 'batch-fission', status: 'queued', progress: 25,
        idempotencyKey: 'k1', productId: null, videoId: null, parameters: {},
        createdAt: '2026-01-10T00:00:00.000Z', updatedAt: '2026-01-10T00:00:01.000Z',
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const task = await api.generationTasks.get('t1');

    expect(task).toEqual({
      id: 't1', type: 'batch-fission', status: 'queued', progress: 25,
      productId: '', videoId: '', createdAt: '2026-01-10T00:00:00.000Z', updatedAt: '2026-01-10T00:00:01.000Z',
    });
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/generation-tasks/t1', { credentials: 'include' });
  });

  it('posts cancel for a generation task', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: { id: 't1', workspaceId: 'ws-1', type: 'batch-fission', status: 'cancelled', progress: 0, idempotencyKey: 'k1', productId: null, videoId: null, parameters: {}, createdAt: '2026-01-10T00:00:00.000Z', updatedAt: '2026-01-10T00:00:01.000Z' },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const task = await api.generationTasks.cancel('t1');

    expect(task.status).toBe('cancelled');
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/generation-tasks/t1/cancel', expect.objectContaining({ credentials: 'include', method: 'POST' }));
  });

  it('posts retry for a generation task', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: { id: 't1', workspaceId: 'ws-1', type: 'batch-fission', status: 'queued', progress: 0, idempotencyKey: 'k1', productId: null, videoId: null, parameters: {}, createdAt: '2026-01-10T00:00:00.000Z', updatedAt: '2026-01-10T00:00:01.000Z' },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const task = await api.generationTasks.retry('t1');

    expect(task.status).toBe('queued');
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/generation-tasks/t1/retry', expect.objectContaining({ credentials: 'include', method: 'POST' }));
  });

  it('downloads analytics CSV export as raw text', async () => {
    const fetchMock = vi.fn().mockResolvedValue(textResponse('\uFEFF计划名称,状态\n合计,,'));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const csv = await api.analytics.export('7d');

    expect(csv).toBe('\uFEFF计划名称,状态\n合计,,');
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/analytics/export?period=7d', { credentials: 'include' });
  });

  it('maps 30d export period', async () => {
    const fetchMock = vi.fn().mockResolvedValue(textResponse('csv'));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await api.analytics.export('30d');

    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/analytics/export?period=30d', { credentials: 'include' });
  });

  it('returns empty string for empty export option', async () => {
    const fetchMock = vi.fn().mockResolvedValue(textResponse('csv'));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(api.analytics.export('7d', { empty: true })).resolves.toBe('');
  });
});

describe('createServerApi prompts and ai cost', () => {
  it('lists prompt templates', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        items: [
          { id: 'p1', workspaceId: 'ws-1', name: 'A', kind: 'review', description: null, status: 'active', createdBy: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
        ],
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const items = await api.prompts.list({ kind: 'review', status: 'active' });

    expect(items).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/prompts?page=1&pageSize=20&kind=review&status=active', { credentials: 'include' });
  });

  it('creates prompt template', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: { id: 'p2', workspaceId: 'ws-1', name: 'A', kind: 'product-video', description: null, status: 'active', createdBy: 'u1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await api.prompts.create({ name: 'A', kind: 'product-video', systemPrompt: 'sys', userPrompt: 'user', variables: [] });

    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/prompts', expect.objectContaining({
      credentials: 'include',
      method: 'POST',
      body: JSON.stringify({ name: 'A', kind: 'product-video', systemPrompt: 'sys', userPrompt: 'user', variables: [] }),
    }));
  });

  it('fetches ai cost report', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        workspaceId: 'ws-1',
        generatedAt: '2026-01-01T00:00:00.000Z',
        summary: { totalTasks: 2, totalSucceeded: 2, totalFailed: 0, totalCostAmount: 1.5, currency: 'CNY' },
        items: [{ provider: 'openai', model: 'gpt-4o', promptVersion: null, tasks: 2, succeeded: 2, failed: 0, costAmount: 1.5, costCurrency: 'CNY' }],
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const report = await api.analytics.aiCost();

    expect(report.summary.totalTasks).toBe(2);
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/analytics/ai-cost', { credentials: 'include' });
  });
});
