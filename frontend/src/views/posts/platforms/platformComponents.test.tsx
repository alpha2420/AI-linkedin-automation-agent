import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  list: vi.fn(), connect: vi.fn(), test: vi.fn(), disconnect: vi.fn(), validate: vi.fn(), bestTimes: vi.fn(),
  rewrite: vi.fn(), uploadVideo: vi.fn(), publishNow: vi.fn(), retry: vi.fn(), cancel: vi.fn(),
}));
const createPost = vi.hoisted(() => vi.fn());
vi.mock('./platformsApi', () => {
  class FieldError extends Error {
    field?: string;
    constructor(m: string, f?: string) { super(m); this.field = f; }
  }
  return { platformsApi: api, createPost, FieldError };
});
vi.mock('../../../lib/apiClient', () => ({ apiRequest: vi.fn(() => Promise.resolve([])) }));

import { PlatformPicker } from './PlatformPicker';
import { TargetCard } from './TargetCard';
import { TargetStatusChips } from './TargetStatusChips';
import { SuggestedTimes } from './SuggestedTimes';
import { ConnectionsView } from './ConnectionsView';
import { PublishPanel } from './PublishPanel';
import { FieldError } from './platformsApi';
import { DEFAULT_CAPABILITIES, retryChoicesFrom, TARGET_STATUS_META, toLocalValue, type PlatformId, type PlatformInfo, type Target } from './platformModel';

const FIELDS: Record<PlatformId, PlatformInfo['credentialFields']> = {
  LINKEDIN: [],
  TELEGRAM: [{ key: 'botToken', label: 'Bot token', secret: true, help: 'From @BotFather' }, { key: 'chatId', label: 'Channel', secret: false, help: '@channel' }],
  DISCORD: [{ key: 'webhookUrl', label: 'Webhook URL', secret: true, help: 'Channel settings' }],
  FACEBOOK: [{ key: 'pageId', label: 'Page ID', secret: false, help: '' }, { key: 'pageAccessToken', label: 'Page token', secret: true, help: '' }],
  INSTAGRAM: [{ key: 'igUserId', label: 'IG user id', secret: false, help: '' }, { key: 'pageAccessToken', label: 'Page token', secret: true, help: '' }],
  X: [{ key: 'apiKey', label: 'API key', secret: true, help: '' }],
};
const info = (id: PlatformId, connected = true, extra: Partial<PlatformInfo> = {}): PlatformInfo => ({
  id, name: id, capabilities: DEFAULT_CAPABILITIES[id], credentialFields: FIELDS[id], connected,
  connections: connected && id !== 'LINKEDIN' ? [{ id: `c-${id}`, platform: id, label: `${id} account`, secretHint: 'a91f', status: 'ACTIVE', lastError: null, lastCheckedAt: null, config: {} }] : [],
  ...extra,
});
const target = (platform: PlatformId, status: Target['status'], over: Partial<Target> = {}): Target => ({
  id: `t-${platform}-${status}`, platform, connectionId: null, contentOverride: null, scheduledTime: '2099-01-01T09:00:00Z', status,
  attempts: 0, lastError: null, externalUrl: null, publishedAt: null, ...over,
});

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  createPost.mockReset();
  api.validate.mockResolvedValue({ results: [] });
  api.bestTimes.mockResolvedValue({ timezone: 'UTC', suggestions: [] });
});
afterEach(cleanup);

describe('PlatformPicker', () => {
  const base = { issues: {}, blocked: {}, onToggle: vi.fn(), onConnect: vi.fn() };

  it('toggles a connected platform as a switch', () => {
    const onToggle = vi.fn();
    render(<PlatformPicker {...base} platforms={[info('LINKEDIN'), info('X')]} selected={['LINKEDIN']} onToggle={onToggle} />);
    expect(screen.getByRole('switch', { name: 'LinkedIn' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('switch', { name: 'X' }));
    expect(onToggle).toHaveBeenCalledWith('X');
  });

  it('asks to connect a platform that is not connected', () => {
    const onConnect = vi.fn();
    render(<PlatformPicker {...base} platforms={[info('TELEGRAM', false)]} selected={[]} onConnect={onConnect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect Telegram' }));
    expect(onConnect).toHaveBeenCalledWith('TELEGRAM');
  });

  it('disables a blocked platform and shows a problem badge on a selected one', () => {
    render(<PlatformPicker {...base} platforms={[info('LINKEDIN'), info('X')]} selected={['X']}
      blocked={{ LINKEDIN: 'Video isn’t supported on LinkedIn in this version.' }}
      issues={{ X: [{ level: 'error', code: 'TOO_LONG', message: 'Too long' }] }} />);
    expect(screen.getByRole('switch', { name: /LinkedIn/ })).toBeDisabled();
    expect(screen.getByLabelText('1 problem')).toBeInTheDocument();
  });
});

describe('TargetCard', () => {
  const props = {
    info: info('X'), content: 'Hello world', mediaType: 'NONE' as const, issues: [], mode: 'schedule' as const, authorName: 'Asha',
  };

  it('turns the character counter red past the limit', () => {
    render(<TargetCard {...props} draft={{ platform: 'X', connectionId: null, contentOverride: 'a'.repeat(300), time: '' }} onChange={vi.fn()} />);
    const count = screen.getByTestId('char-count');
    expect(count).toHaveTextContent('300 / 280');
    expect(count.className).toContain('text-rose-600');
  });

  it('lets the user override the text for one platform and go back', () => {
    const onChange = vi.fn();
    const draft = { platform: 'X' as const, connectionId: null, contentOverride: null, time: '' };
    const { rerender } = render(<TargetCard {...props} draft={draft} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit for X' }));
    expect(onChange).toHaveBeenCalledWith({ ...draft, contentOverride: 'Hello world' });
    rerender(<TargetCard {...props} draft={{ ...draft, contentOverride: 'Mine' }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Use the post text/ }));
    expect(onChange).toHaveBeenLastCalledWith({ ...draft, contentOverride: null });
  });

  it('shows the AI version for review before applying it', async () => {
    api.rewrite.mockResolvedValue({ text: 'Short for X #ai', chars: 15, maxChars: 280 });
    const onChange = vi.fn();
    const draft = { platform: 'X' as const, connectionId: null, contentOverride: null, time: '' };
    render(<TargetCard {...props} draft={draft} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Adapt the text for X with AI' }));
    expect(await screen.findByText('Short for X #ai')).toBeInTheDocument();
    expect(api.rewrite).toHaveBeenCalledWith('Hello world', 'X', 'NONE');
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Use this/ }));
    expect(onChange).toHaveBeenCalledWith({ ...draft, contentOverride: 'Short for X #ai' });
  });
});

describe('SuggestedTimes', () => {
  it('applies a suggested time and shows its reason', () => {
    const at = '2099-01-06T09:10:00Z';
    const onPick = vi.fn();
    render(<SuggestedTimes times={[{ at, score: 0.9, reason: 'Typical peak for LinkedIn' }]} value="" onPick={onPick} />);
    expect(screen.getByText('Typical peak for LinkedIn')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { pressed: false }));
    expect(onPick).toHaveBeenCalledWith(toLocalValue(new Date(at)));
  });
});

describe('TargetStatusChips', () => {
  it('names every status in text, not only colour', () => {
    const all = (Object.keys(TARGET_STATUS_META) as Target['status'][]).map((s) => target('X', s));
    render(<TargetStatusChips targets={all} />);
    for (const s of Object.values(TARGET_STATUS_META)) expect(screen.getAllByText(s.label).length).toBeGreaterThan(0);
  });

  it('keeps the status readable in compact mode', () => {
    render(<TargetStatusChips targets={[target('INSTAGRAM', 'FAILED', { lastError: 'Token expired' })]} compact />);
    expect(screen.getByText('Instagram: Failed (Token expired)')).toBeInTheDocument();
  });

  it('retries a failed destination and links a live one', () => {
    const onRetry = vi.fn();
    const failed = target('X', 'FAILED', { lastError: 'Rate limited' });
    render(<TargetStatusChips targets={[failed, target('TELEGRAM', 'PUBLISHED', { externalUrl: 'https://t.me/c/1' })]} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry X' }));
    expect(onRetry).toHaveBeenCalledWith(failed);
    expect(screen.getByRole('link', { name: /Open/ })).toHaveAttribute('href', 'https://t.me/c/1');
    expect(screen.queryByRole('button', { name: 'Retry Telegram' })).toBeNull();
  });
});

describe('retrying with a new connection', () => {
  it('reads the choices from the server answer', () => {
    const error = Object.assign(new Error('Choose which Facebook Page to post to.'), { data: { choices: [{ id: 'a', label: 'Acme' }] } });
    expect(retryChoicesFrom('t1', error)).toEqual({ targetId: 't1', message: error.message, options: [{ id: 'a', label: 'Acme' }] });
    expect(retryChoicesFrom('t1', new Error('No Facebook Page connected.'))).toBeNull();
  });

  it('lets the user pick the Page', () => {
    const onRetry = vi.fn();
    const failed = target('FACEBOOK', 'FAILED', { lastError: 'Connection removed' });
    render(<TargetStatusChips targets={[failed]} onRetry={onRetry}
      retryChoices={{ targetId: failed.id, message: 'Choose which Facebook Page to post to.', options: [{ id: 'a', label: 'Acme' }, { id: 'b', label: 'Beta' }] }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect(onRetry).toHaveBeenCalledWith(failed, 'b');
  });
});

describe('ConnectionsView', () => {
  const state = (platforms: PlatformInfo[], extra: Partial<{ loading: boolean; error: string | null }> = {}) =>
    ({ platforms, loading: false, error: null, reload: vi.fn(() => Promise.resolve()), setPlatforms: vi.fn(), ...extra });

  it('shows connected, broken and not-connected platforms', () => {
    const broken = info('DISCORD', true);
    broken.connections[0] = { ...broken.connections[0], status: 'ERROR', lastError: 'Webhook was deleted' };
    render(<ConnectionsView state={state([info('LINKEDIN'), info('TELEGRAM'), broken, info('X', false)])} />);
    expect(screen.getByText('TELEGRAM account')).toBeInTheDocument();
    expect(screen.getByText('Webhook was deleted')).toBeInTheDocument();
    expect(screen.getByText('Needs a fix')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Connect X/ })).toBeInTheDocument();
    expect(screen.getByText('3 of 4 connected')).toBeInTheDocument();
  });

  it('shows an error with a retry', () => {
    const s = state([], { error: 'Could not load your platforms.' });
    render(<ConnectionsView state={s} />);
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(s.reload).toHaveBeenCalled();
  });

  it('puts a field error from the server under the right input', async () => {
    api.connect.mockRejectedValue(new FieldError('That bot is not an admin of @acmenews.', 'chatId'));
    render(<ConnectionsView state={state([info('TELEGRAM', false)])} />);
    fireEvent.click(screen.getByRole('button', { name: /Connect Telegram/ }));
    fireEvent.change(screen.getByLabelText(/Bot token/, { selector: 'input' }), { target: { value: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw' } });
    fireEvent.change(screen.getByLabelText(/Channel/, { selector: 'input' }), { target: { value: '@acmenews' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test and connect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That bot is not an admin of @acmenews.');
    expect(screen.getByLabelText(/Channel/, { selector: 'input' })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/Bot token/, { selector: 'input' })).not.toHaveAttribute('aria-invalid');
    expect(api.connect).toHaveBeenCalledWith('TELEGRAM', { botToken: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', chatId: '@acmenews' });
  });
});

describe('PublishPanel', () => {
  const panel = (content: string) => (
    <PublishPanel content={content} title="t" imageUrl="" videoUrl="" mediaType="NONE" aspect={null} videoBytes={null} authorName="Asha"
      platformsState={{ platforms: [info('LINKEDIN'), info('X')], loading: false, error: null, reload: vi.fn(() => Promise.resolve()), setPlatforms: vi.fn() }}
      onSaved={vi.fn()} />
  );

  it('disables publishing while a selected platform has an error, and enables it when that platform is removed', async () => {
    render(panel('a'.repeat(400)));
    fireEvent.click(await screen.findByRole('radio', { name: 'Publish now' }));
    const publish = () => screen.getByRole('button', { name: /^Publish now$/ });
    expect(publish()).not.toBeDisabled(); // LinkedIn only (preselected): 400 chars is fine
    fireEvent.click(screen.getByRole('switch', { name: 'X' }));
    await waitFor(() => expect(publish()).toBeDisabled());
    expect(screen.getByText(/X: Too long by 120/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'X' }));
    await waitFor(() => expect(publish()).not.toBeDisabled());
  });

  it('adapts the text for every feed at once, keeping LinkedIn and the user\'s own words', async () => {
    api.rewrite.mockResolvedValue({ text: 'Short for X', chars: 11, maxChars: 280 });
    render(panel('a'.repeat(400)));
    fireEvent.click(await screen.findByRole('switch', { name: 'X' }));
    fireEvent.click(screen.getByRole('button', { name: 'Adapt text for every feed' }));
    expect(await screen.findByText('Short for X')).toBeInTheDocument();
    expect(api.rewrite.mock.calls.map((c) => c[1])).toEqual(['X']);
    expect(screen.queryByText(/Too long/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Same text everywhere' }));
    expect(screen.queryByText('Short for X')).toBeNull();
  });

  it('saves every picture in order and how LinkedIn shows them', async () => {
    createPost.mockResolvedValue({ id: 'p2' });
    render(<PublishPanel content="Hello" title="" imageUrl="/uploads/u/a.jpg" images={['/uploads/u/a.jpg', '/uploads/u/b.jpg']} videoUrl="" mediaType="IMAGE" aspect={0.8} videoBytes={null} authorName="Asha"
      platformsState={{ platforms: [info('LINKEDIN')], loading: false, error: null, reload: vi.fn(() => Promise.resolve()), setPlatforms: vi.fn() }} onSaved={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit for LinkedIn' }));
    expect(screen.getByRole('group', { name: 'LinkedIn slides' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Photo grid/ }));
    expect(screen.getByRole('group', { name: '2 pictures in a grid' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(createPost).toHaveBeenCalledWith(expect.objectContaining({
      imageUrl: '/uploads/u/a.jpg', imageUrls: ['/uploads/u/a.jpg', '/uploads/u/b.jpg'], mediaType: 'IMAGE', targets: [expect.objectContaining({ platform: 'LINKEDIN', mediaLayout: 'GRID' })],
    })));
  });

  it('waits for the pictures before anything can be posted', async () => {
    render(<PublishPanel content="Hello" title="" imageUrl="" mediaPending="Your pictures are still being prepared." videoUrl="" mediaType="IMAGE" aspect={null} videoBytes={null} authorName="Asha"
      platformsState={{ platforms: [info('LINKEDIN')], loading: false, error: null, reload: vi.fn(() => Promise.resolve()), setPlatforms: vi.fn() }} onSaved={vi.fn()} />);
    expect(await screen.findByText(/Your pictures are still being prepared\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Schedule' })).toBeDisabled();
  });

  it('publishes now and shows each platform\'s status', async () => {
    createPost.mockResolvedValue({ id: 'p1' });
    api.publishNow.mockResolvedValue({ targets: [target('LINKEDIN', 'PUBLISHED', { externalUrl: 'https://linkedin.com/feed/1' })] });
    render(panel('Hello'));
    fireEvent.click(await screen.findByRole('radio', { name: 'Publish now' }));
    fireEvent.click(screen.getByRole('button', { name: /^Publish now$/ }));
    expect(await screen.findByText('Live everywhere you chose')).toBeInTheDocument();
    expect(createPost).toHaveBeenCalledWith(expect.objectContaining({ status: 'DRAFT', targets: [expect.objectContaining({ platform: 'LINKEDIN' })] }));
    expect(api.publishNow).toHaveBeenCalledWith('p1');
  });
});
