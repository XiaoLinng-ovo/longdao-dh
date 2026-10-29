import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoCover } from './VideoCover';

describe('persistent video covers', () => {
  afterEach(() => vi.useRealTimers());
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
  it('retries a stable cover route after a temporary storage failure', () => {
    vi.useFakeTimers();
    const { container } = render(<VideoCover src="http://localhost:4000/api/v1/video-materials/source/cover" />);
    fireEvent.error(container.querySelector('img')!);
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
});
