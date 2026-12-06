import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { apiRequest } from '../../lib/apiClient';
import { EmergencyStopModal } from './EmergencyStopModal';

vi.mock('../../lib/apiClient', () => ({ apiRequest: vi.fn() }));
vi.mock('../../toast', () => ({ showToast: vi.fn() }));

describe('emergency stop modal', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('keeps the stop button disabled until a reason and STOP are entered, then shows result counts', async () => {
    vi.mocked(apiRequest).mockResolvedValue({ pausedCampaigns: 4, disabledChatAutomation: 2, stoppedAt: '2026-12-07T10:00:00.000Z' });
    const onStopped = vi.fn();
    render(<EmergencyStopModal open onClose={vi.fn()} onStopped={onStopped} />);
    const stop = screen.getByRole('button', { name: 'Stop all outreach' });
    expect(stop).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Account flagged by LinkedIn' } });
    fireEvent.change(screen.getByLabelText(/Type STOP to confirm/), { target: { value: 'stop' } });
    expect(stop).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Type STOP to confirm/), { target: { value: 'STOP' } });
    expect(stop).toBeEnabled();

    fireEvent.click(stop);
    expect(await screen.findByText('Campaigns paused')).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/emergency-stop', { method: 'POST', body: { reason: 'Account flagged by LinkedIn', confirm: 'STOP' } });
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(onStopped).toHaveBeenCalled();
  });

  it('shows the server error inline and does not report success', async () => {
    vi.mocked(apiRequest).mockRejectedValue(new Error('Request failed (404)'));
    const onStopped = vi.fn();
    render(<EmergencyStopModal open onClose={vi.fn()} onStopped={onStopped} />);
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Testing the stop' } });
    fireEvent.change(screen.getByLabelText(/Type STOP to confirm/), { target: { value: 'STOP' } });
    fireEvent.click(screen.getByRole('button', { name: 'Stop all outreach' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Request failed (404)');
    expect(onStopped).not.toHaveBeenCalled();
  });
});
