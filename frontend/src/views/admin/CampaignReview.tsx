import { useCallback, useEffect, useState } from 'react';
import { Monitor, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { useInFlight } from '../../hooks/useInFlight';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { useAdmin } from './adminContext';
import { inputClass } from './format';
import type { Campaign, CampaignReview, CampaignReviewResponse, InvitationDecision } from './types';
import { InlineError, RelativeTime, SkeletonRows } from './ui';

/** Uncertain-invitation review. Each outcome needs an explicit choice plus confirmation that the
 *  admin checked the exact profile in the managed browser; rows are never retried automatically. */
export function CampaignReviewPanel({ campaign, onClose, onSaved }: { campaign: Campaign; onClose: () => void; onSaved: () => Promise<void> }) {
  const { accountForCampaign, openLiveBrowser } = useAdmin();
  const [reviews, setReviews] = useState<CampaignReviewResponse | null>(null);
  const [loadError, setLoadError] = useState('');
  const [decisions, setDecisions] = useState<Record<string, InvitationDecision>>({});
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const { run, isBusy } = useInFlight();

  const load = useCallback(async () => {
    setReviews(null);
    setLoadError('');
    try {
      setReviews(await apiRequest<CampaignReviewResponse>(`/api/admin/campaigns/${campaign.id}/reviews`));
    } catch (error: any) { setLoadError(error.message || 'Could not load invitation reviews.'); }
  }, [campaign.id]);
  useEffect(() => { void load(); }, [load]);

  const save = (review: CampaignReview) => run(`review:${review.id}`, async () => {
    if (!confirmed[review.id] || !decisions[review.id]) return;
    try {
      await apiRequest(`/api/admin/campaigns/${campaign.id}/reviews/${review.id}`, {
        method: 'POST', body: { decision: decisions[review.id], confirmedOnLinkedIn: true }
      });
      showToast('Invitation outcome saved. Resume the campaign when all reviews are resolved.', 'success');
      setConfirmed((current) => ({ ...current, [review.id]: false }));
      await onSaved();
      try {
        setReviews(await apiRequest<CampaignReviewResponse>(`/api/admin/campaigns/${campaign.id}/reviews`));
      } catch (refreshError: any) {
        setReviews(null);
        setLoadError(refreshError.message || 'Outcome saved, but the review list could not be refreshed.');
      }
    } catch (error: any) { showToast(error.message || 'Could not save the invitation outcome.', 'error'); }
  });

  const account = accountForCampaign(campaign);

  return (
    <section id="admin-campaign-review" aria-labelledby="campaign-review-title" className="scroll-mt-36 xl:scroll-mt-24 rounded-2xl border border-warning/30 bg-card p-5 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="campaign-review-title" className="font-bold text-foreground">Review uncertain invitations · {campaign.name}</h3>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">A Send may have happened. Open the managed account browser and inspect each exact LinkedIn profile. Record what LinkedIn shows before resuming; the system will not automatically retry these rows.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {account?.browser.status === 'RUNNING' && <Button size="sm" variant="secondary" onClick={() => openLiveBrowser(account)}><Monitor className="h-3.5 w-3.5" /> View account browser</Button>}
          <Button size="sm" variant="ghost" onClick={onClose}><X className="h-3.5 w-3.5" /> Close</Button>
        </div>
      </div>

      {!reviews ? (
        loadError
          ? <div className="mt-5"><InlineError title="Reviews unavailable" message={loadError} onRetry={() => void load()} /></div>
          : <div className="mt-5"><SkeletonRows rows={2} label="Loading reviews" /></div>
      ) : reviews.total === 0 ? (
        <p className="mt-5 rounded-lg border border-success/30 bg-success/5 p-4 text-sm text-foreground">All uncertain invitations in this campaign are resolved. You may resume it after checking the account status.</p>
      ) : <>
        <p className="mt-4 text-xs font-semibold text-warning">{reviews.total} invitation{reviews.total === 1 ? '' : 's'} need review. Showing up to 100 at a time.</p>
        <ul className="mt-3 space-y-3">
          {reviews.prospects.map((review) => (
            <li key={review.id} className="rounded-xl border border-border bg-muted/20 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-foreground">{[review.firstName, review.lastName].filter(Boolean).join(' ') || 'LinkedIn prospect'}</p>
                  {review.linkedinUrl
                    ? <a href={review.linkedinUrl} target="_blank" rel="noreferrer" className="break-all text-xs text-accent underline">{review.linkedinUrl}</a>
                    : <p className="text-xs text-warning">Profile URL is invalid; find this person in the managed browser before recording an outcome.</p>}
                </div>
                <RelativeTime value={review.lastAttempt} className="text-xs text-muted-foreground" />
              </div>
              {review.errorMessage && <p className="mt-2 text-xs text-muted-foreground">{review.errorMessage}</p>}
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <label className="text-xs font-medium text-muted-foreground">Observed on LinkedIn
                  <select
                    aria-label={'Observed status for ' + (review.linkedinUrl || review.id)}
                    value={decisions[review.id] || ''}
                    onChange={(event) => setDecisions((current) => ({ ...current, [review.id]: event.target.value as InvitationDecision }))}
                    className={`mt-1 block ${inputClass}`}
                  >
                    <option value="">Choose outcome</option>
                    <option value="NOT_SENT">Not sent · can retry later</option>
                    <option value="INVITED">Pending invitation</option>
                    <option value="ACCEPTED">Already connected</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 pb-2 text-xs text-foreground">
                  <input type="checkbox" checked={Boolean(confirmed[review.id])} onChange={(event) => setConfirmed((current) => ({ ...current, [review.id]: event.target.checked }))} />
                  I checked this profile in the managed LinkedIn account
                </label>
                <Button size="sm" disabled={!confirmed[review.id] || !decisions[review.id]} loading={isBusy('review:' + review.id)} onClick={() => void save(review)}>Save outcome</Button>
              </div>
            </li>
          ))}
        </ul>
      </>}
    </section>
  );
}
