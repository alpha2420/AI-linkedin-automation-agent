import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { apiRequest } from '../../lib/apiClient';
import { activityMeta, activityTypeOptions, groupActivity, peopleText } from './activityCatalog';
import { ActivityPanel } from './ActivityPanel';
import { AdminContext, type AdminContextValue } from './adminContext';
import type { ActivityItem } from './types';

vi.mock('../../lib/apiClient', () => ({ apiRequest: vi.fn(), API_BASE_URL: '' }));

const asha = { id: 'u1', name: 'Asha', email: 'asha@example.com' };
const ben = { id: 'u2', name: 'Ben', email: 'ben@example.com' };
const event = (id: string, createdAt: string, extra: Partial<ActivityItem> = {}): ActivityItem =>
  ({ id, type: 'IMPERSONATION_STARTED', message: 'An administrator started viewing the app as a customer.', createdAt, accountId: null, campaignId: null, ...extra });

const show = (accountScope = 'ALL') => render(
  <AdminContext.Provider value={{ accountScope, activeAccounts: [{ id: 'a1', name: 'Sales' }] } as unknown as AdminContextValue}><ActivityPanel active={false} /></AdminContext.Provider>
);

describe('activity catalogue', () => {
  it('gives unknown types a readable name and flags failures', () => {
    expect(activityMeta('NEW_THING_FAILED')).toMatchObject({ label: 'New thing failed', tone: 'problem' });
    expect(activityMeta('NEW_THING').technical).toBeUndefined();
    expect(activityTypeOptions(['NEW_THING', 'USER_CREATED']).find((group) => group.label === 'Other')?.options).toEqual([{ value: 'NEW_THING', label: 'New thing' }]);
  });

  it('names whoever was recorded, and never invents anyone', () => {
    expect(peopleText(event('1', '', { actor: asha, target: ben }))).toBe('By Asha · User: Ben');
    expect(peopleText(event('1', '', { target: ben }))).toBe('User: Ben');
    expect(peopleText(event('1', ''))).toBe('');
  });

  it('groups by UTC day and folds only identical neighbours', () => {
    const days = groupActivity([
      event('4', '2026-12-02T00:30:00.000Z', { actor: asha }),
      event('3', '2026-12-01T23:30:00.000Z', { actor: asha }),
      event('2', '2026-12-01T23:00:00.000Z', { actor: asha }),
      event('1', '2026-12-01T22:00:00.000Z', { actor: ben })
    ]);
    expect(days.map(({ day, count, runs }) => [day, count, runs.map((run) => run.items.length)])).toEqual([['2026-12-02', 1, [1]], ['2026-12-01', 3, [2, 1]]]);
    expect(days[1].runs[0].key).toBe('2'); // the oldest id, so an open row stays open when a newer repeat arrives
  });
});

describe('ActivityPanel', () => {
  beforeEach(() => {
    vi.mocked(apiRequest).mockResolvedValue([
      event('1', '2026-12-01T10:00:00.000Z', { actor: asha, target: ben }),
      event('2', '2026-12-01T09:00:00.000Z'),
      event('3', '2026-12-01T08:00:00.000Z', { type: 'URL_TRACE', message: 'trace', accountId: 'a1' })
    ] as never);
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('shows names, keeps the sentence for older events, and hides technical steps until asked', async () => {
    show();
    expect(await screen.findByText('By Asha · User: Ben')).toBeInTheDocument();
    expect(screen.getAllByText('An administrator started viewing the app as a customer.')).toHaveLength(1);
    expect(screen.getByText('1 technical step hidden')).toBeInTheDocument();
    expect(screen.queryByText('trace')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show technical steps' }));
    expect(screen.getByText('trace')).toBeInTheDocument();
  });

  it('exports with the applied filters, not the ones still being edited', async () => {
    show();
    await screen.findByText('By Asha · User: Ben');
    const link = screen.getByRole('link', { name: 'Export CSV' });
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: 'USER_CREATED' } });
    expect(link.getAttribute('href')).not.toContain('USER_CREATED');
    fireEvent.submit(screen.getByRole('form', { name: 'Filter activity' }));
    expect(link.getAttribute('href')).toContain('type=USER_CREATED');
    await waitFor(() => expect(apiRequest).toHaveBeenLastCalledWith(expect.stringContaining('type=USER_CREATED')));
  });

  it('explains an account with only technical steps', async () => {
    show('a1');
    expect(await screen.findByText('Only technical steps here')).toBeInTheDocument();
    expect(screen.getByText('1 of 3 loaded events is for Sales.')).toBeInTheDocument();
  });
});
