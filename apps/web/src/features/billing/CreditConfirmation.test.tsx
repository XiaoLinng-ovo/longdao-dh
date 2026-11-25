import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CreditConfirmation } from './CreditConfirmation';
import { confirmCreditQuote, quoteConfirmationStore, type CreditQuote } from './quote-confirmation';

const quote: CreditQuote = { id: 'q-1', required: true, serviceName: '视频分析', maxCredits: 0,
  unitCredits: 0, units: 1, available: 0, expiresAt: new Date(Date.now() + 600000).toISOString(), rateVersion: 0 };
afterEach(() => { act(() => quoteConfirmationStore.cancelAll()); });

describe('customer compute authorization', () => {
  it('requires explicit acceptance and restores focus afterwards', async () => {
    render(<><button>发起生成</button><CreditConfirmation /></>);
    const trigger = screen.getByRole('button', { name: '发起生成' }); trigger.focus();
    let result!: Promise<boolean>;
    act(() => { result = confirmCreditQuote(quote); });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '确认并开始' }));
    await expect(result).resolves.toBe(true);
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('allows zero-balance subscription authorization; Escape cancels', async () => {
    render(<CreditConfirmation />);
    let result!: Promise<boolean>;
    act(() => { result = confirmCreditQuote({ ...quote, available: 0 }); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认并开始' })).toBeEnabled();
    expect(screen.getByText('不收费')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await expect(result).resolves.toBe(false);
  });
  it('keeps concurrent authorizations separate and cancels pending requests on logout', async () => {
    const view = render(<CreditConfirmation />);
    let first!: Promise<boolean>, second!: Promise<boolean>;
    act(() => { first = confirmCreditQuote(quote); second = confirmCreditQuote({ ...quote, id: 'q-2', serviceName: '文案分镜' }); });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await expect(first).resolves.toBe(false);
    expect(screen.getByText('文案分镜')).toBeInTheDocument();
    view.unmount();
    await expect(second).resolves.toBe(false);
  });
});
