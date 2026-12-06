import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useConfirm } from './useConfirm';

function Harness() {
  const { confirm, confirmDialog } = useConfirm();
  const [answer, setAnswer] = useState('none');
  return <>
    <button type="button" onClick={async () => setAnswer(String(await confirm({ title: 'Delete lead?', message: 'Active campaign work is protected.', confirmLabel: 'Delete lead', tone: 'danger' })))}>Ask</button>
    <p data-testid="answer">{answer}</p>
    {confirmDialog}
  </>;
}

describe('confirm dialog', () => {
  afterEach(cleanup);

  it('resolves true when confirmed', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('Ask'));
    const dialog = await screen.findByRole('dialog', { name: 'Delete lead?' });
    expect(dialog).toHaveTextContent('Active campaign work is protected.');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete lead' })); });
    await waitFor(() => expect(screen.getByTestId('answer')).toHaveTextContent('true'));
  });

  it('resolves false on Cancel and on Escape', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('Ask'));
    await screen.findByRole('dialog');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    await waitFor(() => expect(screen.getByTestId('answer')).toHaveTextContent('false'));

    fireEvent.click(screen.getByText('Ask'));
    await waitFor(() => expect(screen.getByTestId('answer')).toHaveTextContent('false'));
    await screen.findByRole('dialog');
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('answer')).toHaveTextContent('false');
  });
});
