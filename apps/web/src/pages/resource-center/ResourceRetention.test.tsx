import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { remainingResourceDays, ResourceRetention, useResourceClock } from './ResourceRetention';

const savedAt = '2026-11-01T08:00:00Z', expiresAt = '2026-11-16T08:00:00Z';
const item = {savedAt, expiresAt};
afterEach(() => vi.useRealTimers());
describe('resource retention', () => {
  it.each([[savedAt, 15], ['2026-11-12T07:59:59Z', 5], ['2026-11-13T08:00:00Z', 3], ['2026-11-16T07:59:59Z', 1], [expiresAt, 0], ['2026-11-17T08:00:00Z', 0]])('counts partial days up at %s', (at, days) => {
    expect(remainingResourceDays(item, Date.parse(at as string))).toBe(days);
  });
  it('only appends the save reminder during the final three days', () => {
    const view = render(<ResourceRetention item={item} now={Date.parse('2026-11-12T08:00:00Z')}/>);
    expect(screen.getByText('剩余 4 天')).toBeInTheDocument();
    expect(screen.queryByText(/请及时下载保存/)).not.toBeInTheDocument();
    view.rerender(<ResourceRetention item={item} now={Date.parse('2026-11-13T08:00:00Z')}/>);
    expect(screen.getByText('剩余 3 天，请及时下载保存')).toHaveClass('rc-retention-urgent');
    view.rerender(<ResourceRetention item={item} now={Date.parse(expiresAt)}/>);
    expect(screen.getByText('已到期')).toBeInTheDocument();
  });
  it('keeps old API responses compatible with the same 15-day policy', () => {
    expect(remainingResourceDays({savedAt}, Date.parse(savedAt))).toBe(15);
  });
  it('updates at the exact expiry boundary and releases timers on unmount', () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.parse(expiresAt) - 500);
    function Clock() { const now = useResourceClock(Date.parse(expiresAt)); return <ResourceRetention item={item} now={now}/>; }
    const view = render(<Clock/>);
    expect(screen.getByText('剩余 1 天，请及时下载保存')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByText('已到期')).toBeInTheDocument();
    view.unmount(); expect(vi.getTimerCount()).toBe(0);
  });
});
