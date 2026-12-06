import { describe, expect, it } from 'vitest';
import { validateEmergencyStop } from './emergency';

describe('emergency stop validation', () => {
  it('needs a reason and the exact word STOP', () => {
    expect(validateEmergencyStop('', '').ready).toBe(false);
    expect(validateEmergencyStop('Account flagged', 'stop').ready).toBe(false);
    expect(validateEmergencyStop('ok', 'STOP').reasonError).not.toBe('');
    expect(validateEmergencyStop('Account flagged', ' STOP ').ready).toBe(true);
  });
});
