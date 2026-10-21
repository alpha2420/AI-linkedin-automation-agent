import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock('../db', () => ({ default: db }));

import { isAdminEmail, isReservedAdminEmail, requireAdmin } from '../services/adminAccess';

describe('admin email identity', () => {
  const originalAdminEmails = process.env.ADMIN_EMAILS;

  beforeEach(() => {
    process.env.ADMIN_EMAILS = 'owner@example.test';
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (originalAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = originalAdminEmails;
  });

  it('never promotes an account with a case-variant email', async () => {
    expect(isAdminEmail('Owner@example.test')).toBe(false);
    expect(isAdminEmail('owner@example.test')).toBe(true);
    expect(isReservedAdminEmail('Owner@example.test')).toBe(true);

    db.user.findUnique.mockResolvedValue({ email: 'Owner@example.test' });
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await requireAdmin({ userId: 'attacker' } as any, response as any, next);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('allows the exact configured account', async () => {
    db.user.findUnique.mockResolvedValue({ email: 'owner@example.test' });
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await requireAdmin({ userId: 'owner' } as any, response as any, next);
    expect(next).toHaveBeenCalledOnce();
  });
});
