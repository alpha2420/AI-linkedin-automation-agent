import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { apiRequest } from '../../lib/apiClient';
import { CommandPalette } from './CommandPalette';
import { buildStaticCommands, filterCommands, wrapIndex } from './palette';

vi.mock('../../lib/apiClient', () => ({ apiRequest: vi.fn() }));

describe('command palette helpers', () => {
  it('filters on every token across label, hint and keywords', () => {
    const commands = buildStaticCommands();
    expect(filterCommands(commands, 'import').map((item) => item.id)).toContain('action:import-leads');
    expect(filterCommands(commands, 'emergency halt').map((item) => item.id)).toEqual(['action:emergency-stop']);
    expect(filterCommands(commands, 'zzz')).toEqual([]);
    expect(filterCommands(commands, '  ')).toHaveLength(commands.length);
  });
  it('wraps arrow-key movement', () => {
    expect(wrapIndex(0, -1, 3)).toBe(2);
    expect(wrapIndex(2, 1, 3)).toBe(0);
    expect(wrapIndex(0, 1, 0)).toBe(-1);
  });
});

describe('CommandPalette', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  const setup = () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} onSelect={onSelect} />);
    const input = screen.getByRole('combobox');
    return { input, onSelect, onClose };
  };

  it('is an accessible dialog whose active option follows the arrow keys', async () => {
    const { input, onSelect } = setup();
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
    await waitFor(() => expect(input).toHaveFocus());
    const options = screen.getAllByRole('option');
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input).toHaveAttribute('aria-activedescendant', options[options.length - 1].id);

    fireEvent.keyDown(input, { key: 'Home' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith({ type: 'section', section: 'health' });
  });

  it('filters commands as you type and runs the emergency action', () => {
    const { input, onSelect, onClose } = setup();
    fireEvent.change(input, { target: { value: 'emerg' } });
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('Emergency stop');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onClose).toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith({ type: 'emergency' });
  });

  it('closes on Escape', () => {
    const { input, onClose } = setup();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('shows grouped live results after the debounce and opens the chosen record', async () => {
    vi.mocked(apiRequest).mockResolvedValue({
      users: [{ id: 'u1', name: 'Asha Rao', email: 'asha@example.com' }],
      accounts: [], campaigns: [{ id: 'c1', name: 'Asha outreach', status: 'RUNNING', accountName: 'Main' }], leads: []
    });
    const { input, onSelect } = setup();
    fireEvent.change(input, { target: { value: 'a' } });
    expect(apiRequest).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'asha' } });
    const usersGroup = await screen.findByRole('group', { name: 'Users' });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/search?q=asha', expect.anything());
    expect(within(screen.getByRole('group', { name: 'Campaigns' })).getByText('Asha outreach')).toBeInTheDocument();
    fireEvent.click(within(usersGroup).getByText('Asha Rao'));
    expect(onSelect).toHaveBeenCalledWith({ type: 'section', section: 'users', focus: { userId: 'u1', userQuery: 'asha@example.com' } });
  });
});
