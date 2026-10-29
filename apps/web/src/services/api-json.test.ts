import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchApiJson, ApiResponseError } from './api-json';
import { createServerApi } from './server-api';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const blocked = () => new Response('<html>Private edge challenge</html>', { status: 403, headers: { 'content-type': 'text/html', 'x-request-id': 'edge-id' } });

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('read-only API response recovery', () => {
  it('recovers a non-JSON 403 without dropping request credentials or headers', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValueOnce(blocked()).mockResolvedValueOnce(json({ data: { status: 'succeeded' }, error: null }));
    const init = { credentials: 'include' as const, headers: { 'x-workspace-id': 'workspace' } };
    const pending = fetchApiJson('/api/v1/generation-tasks/task', init, fetchMock);
    await vi.runAllTimersAsync();
    expect((await pending).body).toEqual({ data: { status: 'succeeded' }, error: null });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/v1/generation-tasks/task', init);
  });

  it('retries network failures and temporary JSON server failures', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(json({ error: { message: 'busy' } }, 503)).mockResolvedValueOnce(json({ data: [] }));
    const pending = fetchApiJson('/api/task', {}, fetchMock);
    await vi.runAllTimersAsync();
    expect((await pending).body).toEqual({ data: [] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([401, 403, 404])('does not retry a real JSON %i error or bypass authorization', async status => {
    const fetchMock = vi.fn().mockResolvedValue(json({ data: null, error: { code: 'FORBIDDEN', message: 'No access' } }, status));
    const api = createServerApi({ baseUrl: 'https://fixture.test', fetchImpl: fetchMock });
    await expect(api.generationTasks.get('task')).rejects.toMatchObject({ name: 'ServerApiError', status, code: 'FORBIDDEN' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('bounds repeated proxy failures and hides raw HTML from the user', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation(async () => blocked());
    const pending = fetchApiJson('/api/task', {}, fetchMock);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'ApiResponseError', status: 403, requestId: 'edge-id', message: expect.stringContaining('网关') });
    await vi.runAllTimersAsync();
    await rejected;
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('preserves the final JSON business error after read retries are exhausted', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation(async () => json({ data: null, error: { code: 'SERVICE_UNAVAILABLE', message: '原始服务错误' } }, 503));
    const api = createServerApi({ baseUrl: 'https://fixture.test', fetchImpl: fetchMock });
    const pending = api.generationTasks.get('task');
    const rejected = expect(pending).rejects.toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE', message: '原始服务错误' });
    await vi.runAllTimersAsync();
    await rejected;
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('never resubmits a %s on non-JSON rejection', async method => {
    const fetchMock = vi.fn().mockResolvedValue(blocked());
    await expect(fetchApiJson('/api/task', { method }, fetchMock)).rejects.toBeInstanceOf(ApiResponseError);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('never repeats paid task creation after a dropped connection', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchApiJson('/api/task', { method: 'POST', body: '{}' }, fetchMock)).rejects.toThrow('网络连接');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('abort during backoff prevents more reads', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchMock = vi.fn().mockImplementation(async () => blocked());
    const pending = fetchApiJson('/api/task', { signal: controller.signal }, fetchMock);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await rejected;
    await vi.runAllTimersAsync();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('task progress and versions recover through the actual client without another submission', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ data: { id: 'task', status: 'queued', type: 'frame-analysis', progress: 0, parameters: {} }, error: null }))
      .mockResolvedValueOnce(blocked())
      .mockResolvedValueOnce(json({ data: { id: 'task', status: 'succeeded', type: 'frame-analysis', progress: 100 }, error: null }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json({ data: [], error: null }));
    const api = createServerApi({ baseUrl: 'https://fixture.test', fetchImpl: fetchMock });
    await api.generationTasks.create({ type: 'frame-analysis', parameters: {}, async: true });
    const task = api.generationTasks.get('task');
    await vi.runAllTimersAsync();
    await expect(task).resolves.toMatchObject({ status: 'succeeded' });
    const versions = api.generationTasks.versions('task');
    await vi.runAllTimersAsync();
    await expect(versions).resolves.toEqual([]);
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });
});
