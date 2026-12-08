import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import EngagementView from './EngagementView';
import { ActivityLog } from './engagement/ActivityLog';
import { DEFAULT_LIMITS, type EngagementSettings, type SettingsResponse } from './engagementModel';

const api = vi.hoisted(() => ({
  getSettings: vi.fn(), saveSettings: vi.fn(), stats: vi.fn(), activity: vi.fn(), run: vi.fn(), resume: vi.fn(), skipContact: vi.fn(),
}));
vi.mock('./engagementApi', () => ({ engagementApi: api, EngagementFieldError: class extends Error { field?: string } }));
vi.mock('../../lib/apiClient', () => ({ apiRequest: vi.fn().mockResolvedValue([]) }));
vi.mock('../../toast', () => ({ showToast: vi.fn() }));
const browser = vi.hoisted(() => ({ value: { status: { status: 'RUNNING', loggedIn: true }, loading: false, error: '', launch: vi.fn(), close: vi.fn(), refetch: vi.fn() } }));
vi.mock('../../hooks/useBrowserAutomationStatus', () => ({ useBrowserAutomationStatus: () => browser.value }));

const settings = (over: Partial<EngagementSettings> = {}): EngagementSettings => ({
  feedEnabled: true, feedLikesEnabled: true, feedCommentMode: 'DRAFT', feedKeywords: ['cold email'], feedUseHomeFeed: true,
  competitors: [], minRelevance: 70, maxPostAgeDays: 7, dailyLikeLimit: 20, dailyCommentLimit: 5,
  reengageEnabled: false, reengageMode: 'DRAFT', reengageSilentDays: 60, reengageCooldownDays: 90, dailyReengageLimit: 5, reengageScanLimit: 40,
  lastFeedRunAt: null, lastReengageRunAt: null, pausedUntil: null, pauseReason: null, ...over,
});
const response = (over: Partial<EngagementSettings> = {}, extra: Partial<SettingsResponse> = {}): SettingsResponse => ({
  settings: settings(over), profileReady: true, missingProfile: [], aiConfigured: true, limits: DEFAULT_LIMITS, ...extra,
});
const stats = {
  today: { likes: { used: 12, limit: 20, warmUp: 3 }, comments: { posted: 1, drafted: 2, limit: 5 }, reengage: { sent: 0, drafted: 1, limit: 5 } },
  last7Days: [], pausedUntil: null, pauseReason: null, lastFeedRunAt: null, lastReengageRunAt: null, browserRunning: true,
};

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.stats.mockResolvedValue(stats);
  api.activity.mockResolvedValue({ items: [], nextCursor: null });
  browser.value = { ...browser.value, status: { status: 'RUNNING', loggedIn: true } };
});
afterEach(cleanup);

describe('EngagementView', () => {
  it('shows the on state, meters and both cards', async () => {
    api.getSettings.mockResolvedValue(response());
    render(<EngagementView token="t" memory={{ products: 'Email verifier' }} />);
    expect(await screen.findByText('Autopilot is on')).toBeInTheDocument();
    expect(screen.getByText('12 / 20')).toBeInTheDocument();
    expect(screen.getByText('3 from campaign warm-up')).toBeInTheDocument();
    expect(screen.getByText('Engage with relevant posts')).toBeInTheDocument();
    expect(screen.getByText('Bring back quiet conversations')).toBeInTheDocument();
    // About you suggestion chip.
    expect(screen.getByRole('button', { name: /Email verifier/ })).toBeInTheDocument();
    expect(await screen.findByText(/Nothing yet/)).toBeInTheDocument();
  });

  it('profile missing: says what to fill and links to About you', async () => {
    api.getSettings.mockResolvedValue(response({}, { profileReady: false, missingProfile: ['products'] }));
    const onOpenProfile = vi.fn();
    render(<EngagementView token="t" memory={null} onOpenProfile={onOpenProfile} />);
    expect(await screen.findByText('Fill in About you first')).toBeInTheDocument();
    expect(screen.getByText(/Add your products/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Open About you/ }));
    expect(onOpenProfile).toHaveBeenCalled();
  });

  it('paused: shows the reason and resumes', async () => {
    api.getSettings.mockResolvedValue(response({ pausedUntil: new Date(Date.now() + 3_600_000).toISOString(), pauseReason: 'CAPTCHA_TRIGGERED' }));
    api.resume.mockResolvedValue(settings());
    render(<EngagementView token="t" memory={null} />);
    expect(await screen.findByText(/Paused until/)).toBeInTheDocument();
    expect(screen.getByText(/security check/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Resume/ }));
    await waitFor(() => expect(api.resume).toHaveBeenCalled());
  });

  it('browser off: offers Start browser and disables Run now', async () => {
    browser.value = { ...browser.value, status: { status: 'CLOSED', loggedIn: false } };
    api.getSettings.mockResolvedValue(response());
    render(<EngagementView token="t" memory={null} />);
    expect(await screen.findByText('Waiting for the LinkedIn browser')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Start browser/ }));
    expect(browser.value.launch).toHaveBeenCalled();
    expect(screen.getAllByRole('button', { name: /Run now/ })[0]).toBeDisabled();
    expect(screen.getAllByText('Start the LinkedIn browser first.').length).toBeGreaterThan(0);
  });

  it('Automatic comments warn and clamp the limit; Save sends only the change', async () => {
    api.getSettings.mockResolvedValue(response({ dailyCommentLimit: 12 }));
    api.saveSettings.mockImplementation(async (p) => settings({ ...p }));
    render(<EngagementView token="t" memory={null} />);
    const group = await screen.findByRole('radiogroup', { name: 'Comments' });
    fireEvent.click(within(group).getByRole('radio', { name: 'Automatic' }));
    expect(screen.getByRole('note')).toHaveTextContent(/without you seeing them first/);
    expect(screen.getByLabelText('Automatic comments a day')).toHaveValue(5);
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ feedCommentMode: 'AUTO', dailyCommentLimit: 5 }));
  });

  it('blocks saving an out-of-range number with a message under the field', async () => {
    api.getSettings.mockResolvedValue(response());
    render(<EngagementView token="t" memory={null} />);
    fireEvent.change(await screen.findByLabelText('Likes a day'), { target: { value: '90' } });
    expect(screen.getByText(/Likes a day must be between 0 and 40/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save changes/ })).toBeDisabled();
  });

  it('load error offers Try again', async () => {
    api.getSettings.mockRejectedValueOnce(new Error('Server down')).mockResolvedValueOnce(response());
    render(<EngagementView token="t" memory={null} />);
    fireEvent.click(await screen.findByRole('button', { name: /Try again/ }));
    expect(await screen.findByText('Autopilot is on')).toBeInTheDocument();
  });
});

describe('ActivityLog', () => {
  it('folds skipped items and links drafts to the Inbox', async () => {
    api.activity.mockResolvedValue({
      nextCursor: null,
      items: [
        { id: '1', at: new Date().toISOString(), action: 'COMMENT_DRAFTED', skipReason: null, postUrl: 'https://x', authorName: 'Asha', authorHeadline: null, excerpt: 'About cold email', relevance: 88, reason: 'Matches your product', source: 'SEARCH:cold email', commentDraftId: 'c1' },
        { id: '2', at: new Date().toISOString(), action: 'SKIPPED', skipReason: 'COMPETITOR', postUrl: 'https://y', authorName: 'Rival Inc', authorHeadline: null, excerpt: 'Buy ours', relevance: 90, reason: null, source: 'HOME_FEED', commentDraftId: null },
      ],
    });
    const onOpenInbox = vi.fn();
    render(<ActivityLog refreshKey={0} onOpenInbox={onOpenInbox} />);
    expect(await screen.findByText('Asha')).toBeInTheDocument();
    expect(screen.queryByText('Rival Inc')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Show skipped \(1\)/ }));
    expect(screen.getByText('Rival Inc')).toBeInTheDocument();
    expect(screen.getByText('Posted by a competitor')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Review the draft in Inbox/ }));
    expect(onOpenInbox).toHaveBeenCalled();
  });

  it('shows an error with Try again', async () => {
    api.activity.mockRejectedValueOnce(new Error('nope')).mockResolvedValueOnce({ items: [], nextCursor: null });
    render(<ActivityLog refreshKey={0} />);
    fireEvent.click(await screen.findByRole('button', { name: /Try again/ }));
    expect(await screen.findByText(/Nothing yet/)).toBeInTheDocument();
  });
});
