import { useInFlight } from '../../hooks/useInFlight';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { useAdmin } from './adminContext';
import type { Reply } from './types';

/** CRM-only inbox actions shared by the Inbox section and the account workspace. Neither action
 *  sends, edits or deletes anything on LinkedIn, and the copy says so. */
export function useInboxActions({ onReviewed, onDeleted }: {
  onReviewed?: (reply: Reply, status: 'PENDING' | 'REVIEWED') => void;
  onDeleted?: (reply: Reply) => void;
} = {}) {
  const { confirm, reloadInboxBadge } = useAdmin();
  const { run, isBusy } = useInFlight();

  const updateReview = (reply: Reply, crmReviewStatus: 'PENDING' | 'REVIEWED') => run(`reply:${reply.id}:${crmReviewStatus}`, async () => {
    try {
      await apiRequest(`/api/admin/inbox/${reply.id}`, { method: 'PATCH', body: { crmReviewStatus } });
      onReviewed?.(reply, crmReviewStatus);
      showToast(`Inbox record marked ${crmReviewStatus.toLowerCase()} in the CRM. No LinkedIn message was sent.`, 'success');
      void reloadInboxBadge();
    } catch (error: any) { showToast(error.message || 'Could not update the inbox record.', 'error'); }
  });

  const deleteRecord = async (reply: Reply) => {
    const ok = await confirm({
      title: 'Delete CRM record?',
      message: `Delete the CRM copy of ${reply.senderName}'s conversation? The LinkedIn conversation will remain unchanged.`,
      confirmLabel: 'Delete record',
      tone: 'danger'
    });
    if (!ok) return;
    await run(`reply:${reply.id}:delete`, async () => {
      try {
        await apiRequest(`/api/admin/inbox/${reply.id}`, { method: 'DELETE' });
        onDeleted?.(reply);
        showToast('Inbox CRM record deleted. The LinkedIn conversation was not changed.', 'success');
        void reloadInboxBadge();
      } catch (error: any) { showToast(error.message || 'Could not delete the inbox record.', 'error'); }
    });
  };

  return { updateReview, deleteRecord, isBusy };
}
