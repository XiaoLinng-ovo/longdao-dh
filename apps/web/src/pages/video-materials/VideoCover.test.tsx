import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoCover } from './VideoCover';

describe('persistent video covers', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it('distinguishes missing, loading and failed posters instead of leaving an unexplained black card', () => {
    const { container, rerender } = render(<VideoCover />);
    expect(screen.getByText('暂无封面')).toBeInTheDocument();
    rerender(<VideoCover src="https://storage.example/poster" />);
    expect(screen.getByText('封面加载中')).toBeInTheDocument();
    fireEvent.load(container.querySelector('img')!);
    expect(screen.queryByText('封面加载中')).not.toBeInTheDocument();
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByText('封面暂不可用')).toBeInTheDocument();
  });
  it('clears a failed image when the API supplies a fresh address', () => {
    const { container, rerender } = render(<VideoCover src="https://storage.example/expired" />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    rerender(<VideoCover src="https://storage.example/fresh" />);
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://storage.example/fresh');
    expect(container.querySelector('img')).not.toHaveStyle({ display: 'none' });
  });
  it('does not retry an unapproved direct CDN image', () => {
    vi.useFakeTimers();
    const { container } = render(<VideoCover src="https://p3-sign.douyinpic.com/expired.jpg" />);
    fireEvent.error(container.querySelector('img')!);
    act(() => vi.advanceTimersByTime(10_000));
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('封面暂不可用')).toBeInTheDocument();
  });
  it('retries a stable cover route after a temporary storage failure', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } })));
    const { container } = render(<VideoCover src="http://localhost:4000/api/v1/video-materials/source/cover" />);
    fireEvent.error(container.querySelector('img')!);
    await act(async () => { await Promise.resolve(); });
    act(() => vi.advanceTimersByTime(1000));
    expect(container.querySelector('img')).toHaveAttribute('src', 'http://localhost:4000/api/v1/video-materials/source/cover?retry=1');
    fireEvent.error(container.querySelector('img')!);
    act(() => vi.advanceTimersByTime(2000));
    fireEvent.error(container.querySelector('img')!);
    act(() => vi.advanceTimersByTime(10000));
    expect(container.querySelector('img')).toBeNull();
    fireEvent(window, new Event('online'));
    expect(container.querySelector('img')).toHaveAttribute('src', 'http://localhost:4000/api/v1/video-materials/source/cover?retry=3');
  });
  it.each(['COVER_SOURCE_EXPIRED', 'COVER_SOURCE_REJECTED'])('stops automatic and focus retries for %s', async (code) => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code } }), { status: 409, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetcher);
    const { container } = render(<VideoCover src="/api/v1/video-materials/source/cover" />);
    fireEvent.error(container.querySelector('img')!);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('status')).toHaveTextContent('请重新采集素材');
    act(() => vi.advanceTimersByTime(10_000));
    fireEvent(window, new Event('focus'));
    fireEvent(window, new Event('online'));
    expect(container.querySelector('img')).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/video-materials/source/cover', expect.objectContaining({ credentials: 'include' }));
  });
  it('reloads a stable route after an original video is uploaded and replaces an expired source cover', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'COVER_SOURCE_EXPIRED' } }), { status: 409, headers: { 'content-type': 'application/json' } })));
    const src = '/api/v1/video-materials/source/cover';
    const { container, rerender } = render(<VideoCover src={src} />);
    fireEvent.error(container.querySelector('img')!);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('status')).toHaveTextContent('封面链接已过期');
    expect(container.querySelector('img')).toBeNull();
    rerender(<VideoCover src={src} revision="uploaded-asset" />);
    expect(screen.getByRole('status')).toHaveTextContent('封面加载中');
    expect(container.querySelector('img')).toHaveAttribute('src', src);
    fireEvent.load(container.querySelector('img')!);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
  it('aborts the diagnostic when the source changes and ignores its late result', async () => {
    let complete!: (response: Response) => void;
    const fetcher = vi.fn().mockImplementation(() => new Promise<Response>(resolve => { complete = resolve; }));
    vi.stubGlobal('fetch', fetcher);
    const { container, rerender } = render(<VideoCover src="/api/v1/video-materials/old/cover" />);
    fireEvent.error(container.querySelector('img')!);
    const signal = fetcher.mock.calls[0][1].signal as AbortSignal;
    rerender(<VideoCover src="/api/v1/video-materials/fresh/cover" />);
    expect(signal.aborted).toBe(true);
    await act(async () => complete(new Response(JSON.stringify({ error: { code: 'COVER_SOURCE_EXPIRED' } }), { status: 409, headers: { 'content-type': 'application/json' } })));
    expect(screen.getByRole('status')).toHaveTextContent('封面加载中');
    expect(container.querySelector('img')).toHaveAttribute('src', '/api/v1/video-materials/fresh/cover');
  });
});
