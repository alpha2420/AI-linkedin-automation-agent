export type AccountReviewStatus = 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED';

export const ACCOUNT_REVIEW_STATUSES = new Set<AccountReviewStatus>([
  'DRAFT',
  'PENDING',
  'APPROVED',
  'REJECTED'
]);

/**
 * Saving a managed-account draft stays a draft. Choosing a scheduled time sends it to
 * the review queue first, which prevents a newly generated or imported post going live
 * before an administrator has seen it.
 */
export function accountPostCreateState(requestedStatus: string): { status: 'DRAFT'; reviewStatus: AccountReviewStatus } {
  return requestedStatus === 'SCHEDULED'
    ? { status: 'DRAFT', reviewStatus: 'PENDING' }
    : { status: 'DRAFT', reviewStatus: 'DRAFT' };
}

export function isApprovedAccountPost(reviewStatus: string | null | undefined): boolean {
  return reviewStatus === 'APPROVED';
}

/** A reviewed post must still have a future publishing time. */
export function scheduleAfterApproval(scheduledTime: Date, now = new Date()): Date {
  const minimum = new Date(now.getTime() + 5 * 60 * 1000);
  return scheduledTime.getTime() > now.getTime() ? scheduledTime : minimum;
}
