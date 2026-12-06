import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock('../db', () => ({ default: db }));
import { validateWsSession } from '../services/wsAuth';
import { JWT_SECRET } from '../routes/auth';
import { AUTH_COOKIE_NAME } from '../services/authCookies';

describe('browser socket session revocation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects a deactivated or superseded browser session', async () => {
    const token = jwt.sign({ userId: 'customer-a', sessionVersion: 2 }, JWT_SECRET);
    const request = { headers: { cookie: `${AUTH_COOKIE_NAME}=${token}` }, url: '/ws' };
    db.user.findUnique.mockResolvedValueOnce({ sessionVersion: 2, disabledAt: null });
    expect(await validateWsSession(request)).toBe('customer-a');
    db.user.findUnique.mockResolvedValueOnce({ sessionVersion: 3, disabledAt: null });
    expect(await validateWsSession(request)).toBeNull();
    db.user.findUnique.mockResolvedValueOnce({ sessionVersion: 2, disabledAt: new Date() });
    expect(await validateWsSession(request)).toBeNull();
  });
});
