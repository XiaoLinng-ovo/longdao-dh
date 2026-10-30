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
  it('ignores legacy estimated percentages', () => {
    render(<GenerationProgress value={46} status="running" />);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(screen.queryByText('46%')).not.toBeInTheDocument();
  });
  it('renders measured work units and completion', () => {
    const view = render(<GenerationProgress value={46} status="running" progressInfo={{kind:'units',stage:'镜头',completed:1,total:4}} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','25');
    expect(screen.getByText('25%')).toBeInTheDocument();
    view.rerender(<GenerationProgress value={46} status="succeeded" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','100');
    expect(document.querySelector('.loading-runner')).not.toBeNull();
    expect(document.querySelector('.loading-progress')).toHaveAttribute('data-active', 'false');
  });
});
