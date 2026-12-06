import { describe, it, expect } from 'vitest';
import { MAX_FAILED_CONNECTS, RECONNECT_MAX_MS, reconnectDelay, shouldReconnect } from './wsReconnect';

describe('wsReconnect', () => {
  it('backs off exponentially and caps the delay', () => {
    const max = () => 0.999999;
    expect(reconnectDelay(0, max)).toBeLessThanOrEqual(1000);
    expect(reconnectDelay(3, max)).toBeLessThanOrEqual(8000);
    expect(reconnectDelay(3, max)).toBeGreaterThan(4000);
    expect(reconnectDelay(50, max)).toBeLessThanOrEqual(RECONNECT_MAX_MS);
    expect(reconnectDelay(50, () => 0)).toBe(RECONNECT_MAX_MS / 2);
  });

  it('stops on auth/policy close codes and after repeated failed connects', () => {
    expect(shouldReconnect(4401, 0)).toBe(false);
    expect(shouldReconnect(4403, 0)).toBe(false);
    expect(shouldReconnect(1008, 0)).toBe(false);
    expect(shouldReconnect(1006, 0)).toBe(true);
    expect(shouldReconnect(1006, MAX_FAILED_CONNECTS)).toBe(false);
  });
});
