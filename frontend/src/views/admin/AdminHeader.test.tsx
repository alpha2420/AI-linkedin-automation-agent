import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AdminHeader, type AdminHeaderProps } from './AdminHeader';

function setup(props: Partial<AdminHeaderProps> = {}) {
  const all: AdminHeaderProps = {
    section: 'activity', accounts: [{ id: 'a1', name: 'Asha', username: 'asha@example.com' } as AdminHeaderProps['accounts'][number]],
    accountScope: 'ALL', onScopeChange: vi.fn(), onSearch: vi.fn(), workerStatus: 'HEALTHY', onOpenHealth: vi.fn(),
    attentionCount: 0, criticalCount: 0, onOpenAttention: vi.fn(), onEmergencyStop: vi.fn(), ...props
  };
  render(<AdminHeader {...all} />);
  return all;
}

describe('AdminHeader', () => {
  afterEach(cleanup);

  it('names the section and wires every control', () => {
    const props = setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Account context'), { target: { value: 'a1' } });
    expect(props.onScopeChange).toHaveBeenCalledWith('a1');
    fireEvent.click(screen.getByRole('button', { name: /Search and commands/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Worker healthy. Open Health.' }));
    fireEvent.click(screen.getByRole('button', { name: /Nothing needs attention/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Emergency stop' }));
    for (const fn of [props.onSearch, props.onOpenHealth, props.onOpenAttention, props.onEmergencyStop]) expect(fn).toHaveBeenCalledTimes(1);
  });

  it.each([['STALE', 'stale'], ['OFFLINE', 'offline'], [null, 'checking']] as const)('says the worker status in words (%s)', (status, word) => {
    setup({ workerStatus: status });
    expect(screen.getByRole('button', { name: `Worker ${word}. Open Health.` })).toBeInTheDocument();
  });

  it('speaks the number and severity of alerts', () => {
    setup({ attentionCount: 1, criticalCount: 1 });
    expect(screen.getByRole('button', { name: '1 item needs attention, 1 critical. Open Command center.' })).toBeInTheDocument();
  });
});
