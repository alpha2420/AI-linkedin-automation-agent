import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { apiRequest } from '../../lib/apiClient';
import { AdminShell } from './AdminShell';

vi.mock('../../lib/apiClient', () => ({ apiRequest: vi.fn() }));
vi.mock('../../components/BrowserLiveView', () => ({ BrowserLiveView: () => null }));
vi.mock('../CompanyWorkspaceView', () => ({ CompanyWorkspaceView: () => null }));
vi.mock('recharts', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { ResponsiveContainer: Pass, AreaChart: Pass, Area: () => null, CartesianGrid: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null };
});

const attention = {
  generatedAt: new Date().toISOString(),
  counts: { critical: 1, warning: 0, info: 0 },
  items: [{ id: 'x', kind: 'INVITE_REVIEW', severity: 'critical', title: 'Review 3 uncertain invitations', detail: 'Check LinkedIn first.', campaignId: 'c1', campaignName: 'Q4 founders', createdAt: new Date().toISOString(), action: { type: 'OPEN_CAMPAIGN_REVIEW', targetId: 'c1', label: 'Review invitations' } }]
};

function respond(path: string) {
  if (path === '/api/admin/accounts') return Promise.resolve({ users: [], accounts: [], unassignedCampaigns: [] });
  if (path === '/api/admin/campaigns') return Promise.resolve([{ id: 'c1', name: 'Q4 founders', status: 'PAUSED', dailyLimit: 10, counts: { REVIEW_REQUIRED: 3 } }]);
  if (path === '/api/admin/attention') return Promise.resolve(attention);
  if (path.startsWith('/api/admin/campaigns/c1/reviews')) return Promise.resolve({ total: 0, prospects: [] });
  if (path.startsWith('/api/admin/inbox')) return Promise.resolve([]);
  return Promise.reject(new Error('Request failed (404)'));
}

describe('AdminShell', () => {
  beforeEach(() => { window.history.replaceState(null, '', '/'); vi.mocked(apiRequest).mockImplementation((path: string) => respond(path) as Promise<never>); });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('opens the command center by default and routes an attention action to the campaign review', async () => {
    render(<AdminShell token="t" />);
    expect(window.location.hash).toBe('#admin/command');
    expect(screen.getByRole('heading', { level: 1, name: 'Command center' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /Review invitations/ }));
    await waitFor(() => expect(window.location.hash).toBe('#admin/campaigns?review=c1'));
    expect(screen.getByRole('heading', { level: 1, name: 'Campaigns' })).toBeInTheDocument();
    expect(await screen.findByText(/All uncertain invitations in this campaign are resolved/)).toBeInTheDocument();
  });

  it('keeps working when a section endpoint is missing, with an inline retry', async () => {
    window.history.replaceState(null, '', '/#admin/settings');
    render(<AdminShell token="t" />);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Settings status unavailable')).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: /Retry/ })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Admin sections' });
    fireEvent.click(within(nav).getByRole('link', { name: /Activity/ }));
    expect(window.location.hash).toBe('#admin/activity');
  });
});
