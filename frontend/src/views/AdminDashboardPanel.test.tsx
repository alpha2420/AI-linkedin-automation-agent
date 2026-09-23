import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { apiRequest } from '../lib/apiClient';
import { csvCell } from '../lib/csv';
import { AdminDashboardPanel } from './AdminDashboardPanel';

vi.mock('../lib/apiClient', () => ({ apiRequest: vi.fn() }));
vi.mock('recharts', () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const Chart = ({ children }: { children?: ReactNode }) => <svg>{children}</svg>;
  return {
    ResponsiveContainer: Container, AreaChart: Chart, Area: () => null,
    CartesianGrid: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null
  };
});

const report = {
  generatedAt: '2026-09-23T12:00:00.000Z', start: '2026-09-17T00:00:00.000Z', end: '2026-09-24T00:00:00.000Z', days: 7,
  campaignTotal: 1,
  summary: {
    sent: 12, acceptedFromSent: 6, accepted: 7, followUps: 3, queued: 4,
    invited: 6, failed: 1, reviewRequired: 1, running: 1, campaigns: 1, accounts: 1,
    inboxRecords: 5, sentReplies: 2, needsInboxReview: 1
  },
  daily: [{ date: '2026-09-23', sent: 2, accepted: 1 }],
  senders: [{ id: 'account-1', name: 'Account A', username: 'a@example.com', status: 'CONNECTED', campaigns: 1, running: 1, sent: 12, acceptedFromSent: 6, reviewRequired: 1, inboxRecords: 5 }],
  campaigns: [{ id: 'campaign-1', name: 'Campaign A', status: 'RUNNING', accountId: null, effectiveAccountId: 'account-1', createdAt: '2026-09-20T00:00:00.000Z', prospects: 20, queued: 4, invited: 6, failed: 1, reviewRequired: 1, sent: 12, acceptedFromSent: 6, accepted: 7, followUps: 3 }]
};

describe('admin dashboard', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('exports imported campaign names as spreadsheet text, not executable formulas', () => {
    expect(csvCell('=HYPERLINK("https://example.com","open")')).toBe('"\'=HYPERLINK(""https://example.com"",""open"")"');
  });

  it('filters by the chosen account and opens the campaign review workflow', async () => {
    vi.mocked(apiRequest).mockResolvedValue(report);
    const onNavigate = vi.fn();
    render(<AdminDashboardPanel accountScope="account-1" health={null} onNavigate={onNavigate} onOpenAccount={vi.fn()} />);

    await screen.findByText('Workspace dashboard');
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/admin/dashboard?days=30&accountId=account-1'));
    expect(screen.getByText('50% of invitations sent in this period')).toBeInTheDocument();
    expect(within(screen.getByText('Campaign A').closest('tr')!).getByText('Account A')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /1 needs review/i }));
    expect(onNavigate).toHaveBeenCalledWith('campaigns');
  });
});
