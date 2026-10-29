import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerApi } from './server-api';
import { quoteConfirmationStore } from '../features/billing/quote-confirmation';

function response(data: unknown, error: unknown = null, status = 200): Response {
  return { ok: status < 400, status, headers: new Headers(), json: async () => ({ data, error }) } as Response;
}
afterEach(() => quoteConfirmationStore.cancelAll());
describe('billed generation requests', () => {
  it.each([true, false])('requires authorization before a second task submission: %s', async accepted => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response(null, { code: 'BILLING_QUOTE_REQUIRED', message: '确认报价' }, 402))
      .mockResolvedValueOnce(response({ id: 'quote-1', required: true, maxCredits: 10, available: 100 }))
      .mockResolvedValueOnce(response({ id: 'task-1', type: 'storyboard', status: 'queued', parameters: {}, createdAt: new Date().toISOString() }));
    const api = createServerApi({ baseUrl: 'https://billing.invalid', fetchImpl, getWorkspaceId: () => 'workspace-1' });
    const promise = api.generationTasks.create({ type: 'storyboard', parameters: { title: 'test' }, async: true });
    const outcome = accepted ? promise : promise.catch(error => error);
    await vi.waitFor(() => expect(quoteConfirmationStore.snapshot()?.quote.id).toBe('quote-1'));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    quoteConfirmationStore.finish(accepted);
    if (accepted) {
      await expect(outcome).resolves.toMatchObject({ id: 'task-1' });
      const original = JSON.parse(fetchImpl.mock.calls[0][1].body);
      const confirmed = JSON.parse(fetchImpl.mock.calls[2][1].body);
      expect(confirmed).toEqual({ ...original, quoteId: 'quote-1' });
    } else {
      expect(await outcome).toMatchObject({ code: 'BILLING_QUOTE_CANCELLED' });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    }
  });
  it('does not retry non-quote errors or silently start generation', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(null, { code: 'SUBSCRIPTION_EXPIRED', message: '套餐已到期' }, 402));
    const api = createServerApi({ baseUrl: 'https://billing.invalid', fetchImpl });
    await expect(api.generationTasks.create({ type: 'storyboard' })).rejects.toThrow('套餐已到期');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(quoteConfirmationStore.snapshot()).toBeNull();
  });
});
