import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { usePolling } from './usePolling';

describe('usePolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires the callback immediately on mount', () => {
    const callback = vi.fn();
    renderHook(() => usePolling(callback, 1000));
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('fires again after intervalMs, repeatedly', () => {
    const callback = vi.fn();
    renderHook(() => usePolling(callback, 1000));

    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(2000);
    expect(callback).toHaveBeenCalledTimes(4);
  });

  it('stops firing after the component unmounts', () => {
    const callback = vi.fn();
    const { unmount } = renderHook(() => usePolling(callback, 1000));
    expect(callback).toHaveBeenCalledTimes(1);

    unmount();
    vi.advanceTimersByTime(5000);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('does not fire at all when enabled is false', () => {
    const callback = vi.fn();
    renderHook(() => usePolling(callback, 1000, false));

    vi.advanceTimersByTime(5000);
    expect(callback).not.toHaveBeenCalled();
  });

  it('starts firing once enabled flips from false to true', () => {
    const callback = vi.fn();
    const { rerender } = renderHook(({ enabled }) => usePolling(callback, 1000, enabled), {
      initialProps: { enabled: false }
    });
    expect(callback).not.toHaveBeenCalled();

    rerender({ enabled: true });
    expect(callback).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it('always invokes the latest callback reference without restarting the interval on every render', () => {
    let renderCount = 0;
    const callbackA = vi.fn();
    const callbackB = vi.fn();

    const { rerender } = renderHook(
      ({ cb }) => {
        renderCount++;
        usePolling(cb, 1000);
      },
      { initialProps: { cb: callbackA } }
    );
    expect(callbackA).toHaveBeenCalledTimes(1);

    // Swap the callback reference (as a real component would on every render with an inline
    // arrow function) without advancing time — the interval itself should not restart/refire.
    rerender({ cb: callbackB });
    expect(callbackB).toHaveBeenCalledTimes(0);

    // But the NEXT tick should call the new callback, not the stale one — proving the ref is
    // kept current rather than closing over the callback from mount time.
    vi.advanceTimersByTime(1000);
    expect(callbackA).toHaveBeenCalledTimes(1);
    expect(callbackB).toHaveBeenCalledTimes(1);
    expect(renderCount).toBe(2);
  });
});
