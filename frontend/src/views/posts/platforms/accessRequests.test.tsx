import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ access: vi.fn(), requestAccess: vi.fn(), oauthStartUrl: (p: string) => `https://api.example.com/start/${p.toLowerCase()}` }));
const admin = vi.hoisted(() => ({ list: vi.fn(), setStatus: vi.fn(), remove: vi.fn(), setMode: vi.fn() }));
vi.mock('./platformsApi', () => ({ platformsApi: api, platformAccessApi: admin, platformAppsApi: {}, FieldError: class extends Error {} }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../../../toast', () => ({ showToast: toast }));

import { ConnectDrawer } from './ConnectDrawer';
import { ConnectRequests } from '../../admin/ConnectRequests';
import { inviteMessage } from './accessGuide';
import { DEFAULT_CAPABILITIES, type PlatformAccess, type PlatformInfo } from './platformModel';

const access = (status: PlatformAccess['status'], handle: string | null = '100050526406630'): PlatformAccess => ({ status, handle, profileUrl: handle && `https://www.facebook.com/${handle}`, requestedAt: '2026-12-14T09:00:00Z', invitedAt: null });
const facebook = (a: PlatformAccess | null): PlatformInfo => ({
  id: 'FACEBOOK', name: 'Facebook', capabilities: DEFAULT_CAPABILITIES.FACEBOOK, credentialFields: [], connected: false, connections: [],
  connectMethods: ['oauth', 'paste'], appConfigured: true, access: a,
});
const open = (a: PlatformAccess | null) => {
  api.access.mockResolvedValue(a);
  const onAccessChange = vi.fn();
  render(<ConnectDrawer platform={facebook(a)} onClose={vi.fn()} onConnected={vi.fn()} onAccessChange={onAccessChange} />);
  return onAccessChange;
};

const writeText = vi.fn(() => Promise.resolve());
beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(cleanup);

describe('being invited before connecting', () => {
  it('asks for the profile first, sends it, and tells the page behind', async () => {
    const onAccessChange = open(access('NONE', null));
    expect(screen.queryByRole('link', { name: /Connect Facebook/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/use my own keys/i)).not.toBeInTheDocument();
    await waitFor(() => expect(api.access).toHaveBeenCalledWith('FACEBOOK'));
    api.requestAccess.mockResolvedValue(access('PENDING'));
    fireEvent.change(screen.getByLabelText('Your Facebook profile link'), { target: { value: 'facebook.com/profile.php?id=100050526406630' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send my request' }));
    expect(await screen.findByText('Request sent')).toBeInTheDocument();
    expect(api.requestAccess).toHaveBeenCalledWith('FACEBOOK', 'facebook.com/profile.php?id=100050526406630');
    expect(onAccessChange).toHaveBeenLastCalledWith('FACEBOOK', expect.objectContaining({ status: 'PENDING' }));
  });

  it('shows the server’s reason when the link is wrong and keeps what was typed', async () => {
    open(access('NONE', null));
    api.requestAccess.mockRejectedValue(new Error('Share links don’t show who you are.'));
    const input = screen.getByLabelText('Your Facebook profile link');
    fireEvent.change(input, { target: { value: 'facebook.com/share/x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send my request' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Share links');
    expect(input).toHaveValue('facebook.com/share/x');
  });

  it('once invited, gives the accept link and the real connect button', async () => {
    open(access('INVITED'));
    expect(screen.getByRole('link', { name: /Open my invitation/ })).toHaveAttribute('href', 'https://www.facebook.com/settings/?tab=applications');
    expect(screen.getByRole('link', { name: /Connect Facebook/ })).toHaveAttribute('href', 'https://api.example.com/start/facebook');
    await waitFor(() => expect(api.access).toHaveBeenCalled());
  });

  it('moves on by itself when the person comes back to the tab', async () => {
    open(access('PENDING'));
    await waitFor(() => expect(api.access).toHaveBeenCalledTimes(1));
    api.access.mockResolvedValue(access('INVITED'));
    fireEvent(window, new Event('focus'));
    expect(await screen.findByRole('link', { name: /Open my invitation/ })).toBeInTheDocument();
  });

  it('someone already added on Meta can go straight to Connect', async () => {
    open(access('NONE', null));
    fireEvent.click(screen.getByRole('button', { name: 'Connect now' }));
    expect(screen.getByRole('link', { name: /Connect Facebook/ })).toBeInTheDocument();
    await waitFor(() => expect(api.access).toHaveBeenCalled());
  });

  it('without an access step, Connect is one click as before', () => {
    open(null);
    expect(screen.getByRole('link', { name: /Connect Facebook/ })).toBeInTheDocument();
    expect(api.access).not.toHaveBeenCalled();
  });
});

describe('ConnectRequests (admin)', () => {
  const request = (extra = {}) => ({ ...access('PENDING'), id: 'r1', platform: 'FACEBOOK' as const, connected: false, user: { id: 'u1', name: 'Roshan Ara', email: 'roshan@example.test' }, ...extra });
  const report = (...requests: any[]) => ({ requests, testerLimit: 50, apps: [{ platform: 'FACEBOOK', inviteOnly: true, canOpen: true, rolesUrl: 'https://developers.facebook.com/apps/1234567890/roles/roles/' }] });

  it('copies the ID while opening Meta’s roles page, then marks the person invited', async () => {
    admin.list.mockResolvedValue(report(request()));
    admin.setStatus.mockResolvedValue(report(request({ status: 'INVITED' })));
    const onChanged = vi.fn();
    render(<ConnectRequests waiting={1} configured={1} onChanged={onChanged} />);
    const row = await screen.findByRole('listitem', { name: 'Roshan Ara, Facebook' });
    const link = within(row).getByRole('link', { name: /Copy ID and open Meta/ });
    expect(link).toHaveAttribute('href', 'https://developers.facebook.com/apps/1234567890/roles/roles/');
    fireEvent.click(link);
    expect(writeText).toHaveBeenCalledWith('100050526406630');
    fireEvent.click(within(row).getByRole('button', { name: /I added them/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Copy message for them/ }));
    expect(admin.setStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1', handle: '100050526406630' }), 'INVITED');
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('Hi Roshan')));
  });

  it('reloads when a new request arrives', async () => {
    admin.list.mockResolvedValue(report());
    const { rerender } = render(<ConnectRequests waiting={0} configured={1} />);
    expect(await screen.findByText(/No requests yet/)).toBeInTheDocument();
    admin.list.mockResolvedValue(report(request()));
    rerender(<ConnectRequests waiting={1} configured={1} />);
    expect(await screen.findByText('Roshan Ara')).toBeInTheDocument();
  });
});

it('the message has the accept link and where to go next', () => {
  const text = inviteMessage('INSTAGRAM', 'Aditya Kumar', 'https://go4.test/linkedin/');
  expect(text).toContain('Hi Aditya,');
  expect(text).toContain('https://www.instagram.com/accounts/manage_access/');
  expect(text).toContain('https://go4.test/linkedin/');
});
