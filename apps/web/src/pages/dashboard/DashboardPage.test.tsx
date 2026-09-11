import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DashboardPage } from './DashboardPage';

const Stat = ({ label, value, trend }: any) => <div data-testid="stat"><span>{label}</span><strong>{value}</strong><small>{trend}</small></div>;

describe('DashboardPage', () => {
  it('renders snapshot metrics once loading resolves', async () => {
    const getDashboard = vi.fn().mockResolvedValue({ gmv: 4820000, orders: 28640, spend: 1260000, roi: 3.85, refundRate: 1.8, productCount: 128, activeCampaignCount: 12, pendingMaterialCount: 5 });
    render(<MemoryRouter><DashboardPage Stat={Stat} getDashboard={getDashboard} /></MemoryRouter>);
    expect(screen.getByText(/正在加载经营数据/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('¥482万')).toBeInTheDocument());
    expect(screen.getByText('3.85')).toBeInTheDocument();
    expect(screen.getByText('128')).toBeInTheDocument();
  });

  it('renders fallback metrics when the service fails', async () => {
    const getDashboard = vi.fn().mockRejectedValue(new Error('down'));
    render(<MemoryRouter><DashboardPage Stat={Stat} getDashboard={getDashboard} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('无法加载'));
    expect(screen.getByText('¥4.82M')).toBeInTheDocument();
  });
});
