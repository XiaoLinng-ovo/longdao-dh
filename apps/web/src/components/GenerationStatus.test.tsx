import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GenerationProgress, GenerationStatus } from './GenerationStatus';

describe('GenerationStatus', () => {
  it.each(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'pending', 'pending-review', 'pending_review', 'approved', 'rejected', 'ready', 'idle'])('preserves the original status text: %s', status => {
    render(<GenerationStatus status={status} />);
    expect(screen.getByText(status).closest('.run-status')).toHaveAttribute('data-run-state', status);
  });

  it('preserves supplied labels and exposes a localized status description', () => {
    render(<GenerationStatus status="running">生成中…</GenerationStatus>);
    expect(screen.getByTitle('执行中')).toHaveTextContent('生成中…');
    expect(screen.queryByText('running')).not.toBeInTheDocument();
  });

  it.each(['future-state', '__proto__'])('renders unknown statuses without losing information: %s', status => {
    render(<GenerationStatus status={status} />);
    expect(screen.getByText(status).closest('.run-status')).toHaveAttribute('data-run-state', 'unknown');
  });
});

describe('GenerationProgress', () => {
  it.each([[0, 0], [46, 46], [100, 100], [125, 100], [-10, 0]])('keeps the source value %s and bounds only the visual width', (value, width) => {
    render(<GenerationProgress value={value} status="running" />);
    expect(screen.getByText(`${value}%`)).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: '生成进度' });
    expect(bar).toHaveAttribute('aria-valuenow', String(width));
    expect(bar.firstElementChild).toHaveStyle({ width: `${width}%` });
  });
});
