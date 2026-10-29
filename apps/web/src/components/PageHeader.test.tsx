import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PageHeader } from './PageHeader';
import { Card, Stat } from './ui';

describe('Concise page headings', () => {
  it('keeps the title and actions without an explanatory paragraph', () => {
    const { container } = render(<PageHeader eyebrow="商品" title="数据选品" actions={<button>开始选品</button>} />);
    expect(screen.getByRole('heading', { name: '数据选品' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开始选品' })).toBeInTheDocument();
    expect(container.querySelector('.page-header p')).toBeNull();
  });

  it('omits small text when a metric has no trend', () => {
    const { container } = render(<><Stat label="GMV" value="100" /><Stat label="ROI" value="2.5" trend="" /></>);
    expect(container.querySelector('small')).toBeNull();
    expect(screen.getByText('100')).toBeInTheDocument();
    expect(screen.getByText('2.5')).toBeInTheDocument();
  });

  it('preserves actual metadata, metrics and error feedback', () => {
    render(<Card title="ROI 趋势" subtitle="近30天"><Stat label="ROI" value="2.5" trend="+12%" /><p role="alert">数据加载失败</p></Card>);
    expect(screen.getByText('近30天')).toBeInTheDocument();
    expect(screen.getByText('+12%')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('数据加载失败');
  });
});
