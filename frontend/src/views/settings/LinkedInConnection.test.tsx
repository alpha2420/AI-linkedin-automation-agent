import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const browser = vi.hoisted(() => ({ value: {} as any }));
vi.mock('../../hooks/useBrowserAutomationStatus', () => ({ useBrowserAutomationStatus: () => browser.value }));
vi.mock('../../components/BrowserLiveView', () => ({ BrowserLiveView: () => <div>live view</div> }));
vi.mock('../../lib/apiClient', () => ({ apiRequest: vi.fn(() => new Promise(() => {})) }));

import { LinkedInConnection } from './LinkedInConnection';

const show = (status: Record<string, unknown>, extra: Record<string, unknown> = {}, user: any = {}) => {
  browser.value = { status: { status: 'CLOSED', loggedIn: false, ...status }, loading: false, error: '', launch: vi.fn(), close: vi.fn(), refetch: vi.fn(), ...extra };
  render(<LinkedInConnection token="t" user={user} />);
};
beforeEach(() => { browser.value = {}; });
afterEach(cleanup);

describe('LinkedIn account page', () => {
  it('browser off: one clear start button, no live view', () => {
    show({});
    expect(screen.getByRole('status')).toHaveTextContent('Not started');
    fireEvent.click(screen.getByRole('button', { name: 'Start browser' }));
    expect(browser.value.launch).toHaveBeenCalled();
    expect(screen.queryByText('live view')).toBeNull();
  });

  it('starting: says so and blocks a second click', () => {
    show({}, { loading: true });
    expect(screen.getByRole('status')).toHaveTextContent('Starting');
    expect(screen.getByRole('button', { name: /Starting/ })).toBeDisabled();
  });

  it('asks for sign-in only when the server could really check', () => {
    show({ status: 'RUNNING', loginCheckAvailable: true });
    expect(screen.getByRole('status')).toHaveTextContent('Sign in needed');
    cleanup();
    show({ status: 'RUNNING', loginCheckAvailable: false });
    expect(screen.getByRole('status')).toHaveTextContent('Browser running');
    expect(screen.queryByText('You’re connected.')).toBeNull();
  });

  it('connected: every step is done', () => {
    show({ status: 'RUNNING', loggedIn: true, loginCheckAvailable: true });
    expect(screen.getByRole('status')).toHaveTextContent('Connected');
    expect(screen.getAllByText('(completed)')).toHaveLength(3);
    expect(screen.getByText('live view')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop browser' }));
    expect(browser.value.close).toHaveBeenCalled();
  });

  it('error: shows the reason and lets the user try again', () => {
    show({}, { error: 'No free browser' });
    expect(screen.getByRole('alert')).toHaveTextContent('No free browser');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(browser.value.launch).toHaveBeenCalled();
  });

  it('sign-out still asks for confirmation first', () => {
    show({});
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(screen.getByText('Sign out of LinkedIn?')).toBeInTheDocument();
  });
});
