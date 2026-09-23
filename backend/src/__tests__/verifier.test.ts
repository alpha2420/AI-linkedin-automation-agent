import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkIsNowPending, verifyModalClosedAndLimits } from '../services/linkedin/verifier';
import { analyzeProfileState } from '../services/linkedin/analyzer';

vi.mock('../services/linkedin/analyzer', () => ({ analyzeProfileState: vi.fn() }));
vi.mock('../services/linkedin/logger', () => ({ logOutreachEvent: vi.fn() }));

const page = (toastVisible: boolean) => ({
  evaluate: vi.fn().mockResolvedValue(toastVisible)
});

describe('checkIsNowPending', () => {
  beforeEach(() => vi.resetAllMocks());

  it('accepts Pending from the profile action state without needing a toast', async () => {
    vi.mocked(analyzeProfileState).mockResolvedValue({ availableActions: ['pending'] } as any);
    const currentPage = page(false);
    await expect(checkIsNowPending(currentPage)).resolves.toBe(true);
    expect(currentPage.evaluate).not.toHaveBeenCalled();
  });

  it('accepts LinkedIn’s explicit invitation-sent toast while the action bar is updating', async () => {
    vi.mocked(analyzeProfileState).mockResolvedValue({ availableActions: ['message'] } as any);
    await expect(checkIsNowPending(page(true))).resolves.toBe(true);
  });

  it('does not treat an absent Pending state and absent success toast as sent', async () => {
    vi.mocked(analyzeProfileState).mockResolvedValue({ availableActions: ['message'] } as any);
    await expect(checkIsNowPending(page(false))).resolves.toBe(false);
  });

  it('does not click Send again while an attempted send remains unconfirmed', async () => {
    vi.mocked(analyzeProfileState).mockResolvedValue({
      dialogState: { isOpen: true }, overlayState: { hasWeeklyLimit: false }
    } as any);
    const currentPage = { close: vi.fn(), click: vi.fn(), evaluate: vi.fn() };
    const outcome = await verifyModalClosedAndLimits(currentPage, true, 'user', 'campaign', 'prospect');
    expect(outcome.modalStillOpen).toBe(true);
    expect(currentPage.click).not.toHaveBeenCalled();
    expect(currentPage.close).not.toHaveBeenCalled();
  });
});
