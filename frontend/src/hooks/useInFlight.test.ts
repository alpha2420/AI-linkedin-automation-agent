import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useInFlight } from './useInFlight';

describe('useInFlight', () => {
  it('runs a key only once while it is in flight and exposes busy state', async () => {
    const { result } = renderHook(() => useInFlight());
    let resolve!: () => void;
    let calls = 0;
    const task = () => { calls++; return new Promise<void>(r => { resolve = r; }); };

    let first!: Promise<unknown>;
    act(() => {
      first = result.current.run('a', task);
      // Second synchronous call (a double click before re-render) is ignored.
      void result.current.run('a', task);
    });
    expect(calls).toBe(1);
    expect(result.current.isBusy('a')).toBe(true);
    expect(result.current.isBusy('b')).toBe(false);

    await act(async () => { resolve(); await first; });
    expect(result.current.isBusy('a')).toBe(false);

    await act(async () => { await result.current.run('a', async () => { calls++; }); });
    expect(calls).toBe(2);
  });
});
