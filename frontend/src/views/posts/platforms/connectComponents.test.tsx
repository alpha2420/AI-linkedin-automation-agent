import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  list: vi.fn(), connect: vi.fn(), connectSharedBot: vi.fn(), test: vi.fn(), disconnect: vi.fn(), disconnectLinkedIn: vi.fn(),
  oauthStartUrl: vi.fn((p: string) => `https://api.example.com/start/${p.toLowerCase()}`),
  access: vi.fn(), requestAccess: vi.fn(),
  telegramSharedCode: vi.fn(() => Promise.resolve({ code: 'GO4-ABCD2345', botUsername: 'go4_publisher_bot' })),
}));
const appsApi = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), test: vi.fn(), remove: vi.fn() }));
const accessApi = vi.hoisted(() => ({ list: vi.fn(), setStatus: vi.fn(), remove: vi.fn(), setMode: vi.fn() }));
vi.mock('./platformsApi', () => {
  class FieldError extends Error {
    field?: string;
    constructor(m: string, f?: string) { super(m); this.field = f; }
  }
  return { platformsApi: api, platformAppsApi: appsApi, platformAccessApi: accessApi, FieldError };
});
vi.mock('../../../lib/apiClient', () => ({ apiRequest: vi.fn(() => Promise.resolve([])) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../../../toast', () => ({ showToast: toast }));

import { ConnectDrawer } from './ConnectDrawer';
import { ConnectionsView } from './ConnectionsView';
import { PlatformAppsPanel } from '../../admin/PlatformAppsPanel';
import { DEFAULT_CAPABILITIES, type PlatformId, type PlatformInfo } from './platformModel';

const FIELDS: Partial<Record<PlatformId, PlatformInfo['credentialFields']>> = {
  TELEGRAM: [{ key: 'botToken', label: 'Bot token', secret: true, help: '' }, { key: 'chatId', label: 'Channel or chat', secret: false, help: '' }],
  INSTAGRAM: [{ key: 'igUserId', label: 'Instagram account ID', secret: false, help: '' }, { key: 'pageAccessToken', label: 'Page access token', secret: true, help: '' }],
};
const info = (id: PlatformId, extra: Partial<PlatformInfo> = {}): PlatformInfo => ({
  id, name: id, capabilities: DEFAULT_CAPABILITIES[id], credentialFields: FIELDS[id] || [], connected: false, connections: [], ...extra,
});
const state = (platforms: PlatformInfo[]) => ({ platforms, loading: false, error: null, reload: vi.fn(() => Promise.resolve()), setPlatforms: vi.fn() });

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockClear());
  Object.values(appsApi).forEach((f) => f.mockReset());
  Object.values(accessApi).forEach((f) => f.mockReset());
  accessApi.list.mockResolvedValue({ requests: [], apps: [], testerLimit: 50 });
  toast.mockReset();
});
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

describe('ConnectDrawer', () => {
  it('shows a big sign-in button, the prerequisite, and keys under Advanced', () => {
    render(<ConnectDrawer platform={info('INSTAGRAM', { connectMethods: ['oauth', 'paste'], appConfigured: true })} onClose={vi.fn()} onConnected={vi.fn()} />);
    expect(screen.getByRole('link', { name: /Connect Instagram/ })).toHaveAttribute('href', 'https://api.example.com/start/instagram');
    expect(screen.getByText(/must be a Professional account/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Instagram account ID/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Advanced: use my own keys/ }));
    expect(screen.getByLabelText(/Instagram account ID/, { selector: 'input' })).toBeInTheDocument();
  });

  it('never shows a dead button: a user is told to ask the admin', () => {
    render(<ConnectDrawer platform={info('LINKEDIN', { connectMethods: ['oauth'], appConfigured: false })} onClose={vi.fn()} onConnected={vi.fn()} />);
    expect(screen.queryByRole('link', { name: /Connect LinkedIn/ })).not.toBeInTheDocument();
    expect(screen.getByText(/one-time setup by your admin/)).toBeInTheDocument();
  });

  it('lets an admin jump to the setup page', () => {
    const onOpenAdmin = vi.fn();
    render(<ConnectDrawer platform={info('LINKEDIN', { connectMethods: ['oauth'], appConfigured: false })} isAdmin onOpenAdmin={onOpenAdmin} onClose={vi.fn()} onConnected={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Set up LinkedIn for everyone/ }));
    expect(onOpenAdmin).toHaveBeenCalled();
  });

  it('connects Telegram through the shared bot with only the channel', async () => {
    const onConnected = vi.fn();
    api.connectSharedBot.mockResolvedValue({ id: 'c1', platform: 'TELEGRAM', label: 'Go4 Updates' });
    render(<ConnectDrawer platform={info('TELEGRAM', { connectMethods: ['shared_bot', 'paste'], appConfigured: true, sharedBotUsername: 'go4_bot' })} onClose={vi.fn()} onConnected={onConnected} />);
    expect(screen.getByRole('tab', { name: /Use our bot/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByText(/@go4_bot/).length).toBeGreaterThan(0);
    const submit = screen.getByRole('button', { name: 'Check and connect' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Your channel/, { selector: 'input' }), { target: { value: 'https://t.me/go4updates' } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    expect(api.connectSharedBot).toHaveBeenCalledWith('@go4updates');
  });

  it('switches Telegram to an own bot with live token checks', () => {
    render(<ConnectDrawer platform={info('TELEGRAM', { connectMethods: ['shared_bot', 'paste'], appConfigured: true, sharedBotUsername: 'go4_bot' })} onClose={vi.fn()} onConnected={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /Use my own bot/ }));
    fireEvent.change(screen.getByLabelText(/Bot token/, { selector: 'input' }), { target: { value: '123:abc' } });
    expect(screen.getByText(/A bot token looks like/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test and connect' })).toBeDisabled();
  });
});

describe('ConnectionsView after a sign-in', () => {
  it('shows the result, refreshes, and cleans the address', async () => {
    window.history.replaceState(null, '', '/#content?platforms=error&p=instagram&error=not_business');
    const s = state([info('INSTAGRAM', { connectMethods: ['oauth'], appConfigured: true })]);
    render(<ConnectionsView state={s} />);
    expect(await screen.findByText('Instagram wasn’t connected')).toBeInTheDocument();
    expect(screen.getByText(/Switch it to a Professional account/)).toBeInTheDocument();
    expect(s.reload).toHaveBeenCalled();
    expect(window.location.hash).toBe('#content');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('link', { name: /Connect Instagram/ })).toBeInTheDocument();
  });

  it('shows an admin the setup banner, and a user the "ask your admin" state', () => {
    const platforms = [info('LINKEDIN', { connectMethods: ['oauth'], appConfigured: false })];
    const { unmount } = render(<ConnectionsView state={state(platforms)} isAdmin onOpenAdmin={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Set up platform apps/ })).toBeInTheDocument();
    unmount();
    render(<ConnectionsView state={state(platforms)} />);
    expect(screen.getByText(/Ask your admin to set it up/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Set up platform apps/ })).not.toBeInTheDocument();
  });
});

describe('PlatformAppsPanel', () => {
  it('guides the admin, offers the redirect URL to copy, and saves checked keys', async () => {
    appsApi.list.mockResolvedValue([
      { platform: 'LINKEDIN', configured: true, source: 'env', clientIdMasked: '86ab••••', redirectUris: ['https://go4database.in/linkedin-api/api/auth/linkedin/callback'] },
      { platform: 'META', configured: false, source: null, clientIdMasked: null, redirectUris: ['https://x.test/api/platforms/oauth/facebook/callback'] },
      { platform: 'INSTAGRAM', configured: false, source: null, clientIdMasked: null, redirectUris: ['https://x.test/api/platforms/oauth/instagram/callback'] },
    ]);
    appsApi.save.mockResolvedValue({});
    appsApi.test.mockResolvedValue({ ok: true, message: 'Meta accepted the App ID and secret.' });
    render(<PlatformAppsPanel />);
    expect(await screen.findByText('Meta app (Facebook Pages)')).toBeInTheDocument();
    expect(screen.getByText('Set up (server file)')).toBeInTheDocument();
    expect(screen.getByText('1 of 5 set up')).toBeInTheDocument();
    expect(screen.getByText('https://x.test/api/platforms/oauth/instagram/callback')).toBeInTheDocument();

    const appId = screen.getByLabelText('App ID', { selector: 'input' });
    const secret = screen.getByLabelText('App Secret', { selector: 'input' });
    const save = screen.getAllByRole('button', { name: 'Save and test' })[0];
    fireEvent.change(appId, { target: { value: 'abc' } });
    expect(screen.getByText(/app ID is a number/)).toBeInTheDocument();
    fireEvent.change(appId, { target: { value: '1234567890123456' } });
    fireEvent.change(secret, { target: { value: 'f'.repeat(32) } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(appsApi.save).toHaveBeenCalledWith('META', { clientId: '1234567890123456', secret: 'f'.repeat(32) }));
    expect(await screen.findByText('Meta accepted the App ID and secret.')).toBeInTheDocument();
  });
});

describe('Disconnect LinkedIn', () => {
  it('asks first, then signs out and says scheduled posts are kept', async () => {
    api.disconnectLinkedIn.mockResolvedValue({ disconnected: true, scheduledPosts: 2 });
    const s = state([info('LINKEDIN', { connected: true, connectMethods: ['oauth'], appConfigured: true })]);
    render(<ConnectionsView state={s} />);
    fireEvent.click(screen.getByRole('button', { name: /disconnect/i }));
    expect(api.disconnectLinkedIn).not.toHaveBeenCalled();
    expect(screen.getByText('Disconnect LinkedIn?')).toBeTruthy();
    const buttons = screen.getAllByRole('button', { name: /^disconnect$/i });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(api.disconnectLinkedIn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('2 scheduled LinkedIn posts are kept'), 'success'));
    expect(s.reload).toHaveBeenCalled();
  });
});
