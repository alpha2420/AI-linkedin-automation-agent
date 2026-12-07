import { useEffect, useState } from 'react';
import { Rocket, UserPlus } from 'lucide-react';
import CampaignWizard from './CampaignWizard';
import CampaignDashboard from './CampaignDashboard';
import { CampaignList } from './campaigns/CampaignList';
import { SingleInvites } from './campaigns/SingleInvites';
import type { CampaignSummary } from './campaigns/campaignModel';
import { apiRequest } from '../lib/apiClient';
import { cn } from '../lib/cn';
import { LinkedInStatusBar } from '../components/LinkedInStatusBar';

interface ConnectionsViewProps {
  token: string;
  onNavigate?: (target: string) => void;
}

/**
 * Outreach. Two separate systems with their own tables: Campaigns (bulk, scheduled, with
 * follow-ups) and Single invites (one-off connection requests sent by hand).
 */
export default function ConnectionsView({ token, onNavigate }: ConnectionsViewProps) {
  const [viewMode, setViewMode] = useState<'bulk' | 'quick'>('bulk');
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [showWizard, setShowWizard] = useState(false);

  const fetchCampaigns = async () => {
    setLoading(true);
    try {
      setCampaigns(await apiRequest<CampaignSummary[]>('/api/linkedin/campaigns'));
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (viewMode === 'bulk') void fetchCampaigns();
  }, [viewMode, showWizard, selectedCampaignId]);

  const inside = !!selectedCampaignId || showWizard;

  return (
    <div className="space-y-6">
      {!inside && <LinkedInStatusBar token={token} onManage={onNavigate ? () => onNavigate('settings/linkedin') : undefined} />}

      {!inside && (
        <div className="inline-flex rounded-xl border border-border bg-card p-1 shadow-sm" role="tablist" aria-label="Outreach type">
          {([['bulk', 'Campaigns', Rocket, campaigns.length], ['quick', 'Single invites', UserPlus, null]] as const).map(([v, label, Icon, n]) => (
            <button key={v} type="button" role="tab" aria-selected={viewMode === v} onClick={() => setViewMode(v)}
              className={cn('inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition',
                viewMode === v ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
              <Icon className="h-4 w-4" /> {label}
              {n ? <span className={cn('rounded-full px-1.5 text-xs tabular-nums', viewMode === v ? 'bg-white/20' : 'bg-muted')}>{n}</span> : null}
            </button>
          ))}
        </div>
      )}

      {viewMode === 'quick' && !inside && <SingleInvites token={token} />}

      {viewMode === 'bulk' && (
        selectedCampaignId ? (
          <CampaignDashboard campaignId={selectedCampaignId} token={token} onBackToList={() => setSelectedCampaignId(null)} />
        ) : showWizard ? (
          <CampaignWizard
            token={token}
            onCampaignLaunched={(id) => { setShowWizard(false); setSelectedCampaignId(id); }}
            onCancel={() => setShowWizard(false)}
          />
        ) : (
          <CampaignList campaigns={campaigns} loading={loading} onOpen={setSelectedCampaignId} onCreate={() => setShowWizard(true)} onChanged={() => void fetchCampaigns()} />
        )
      )}
    </div>
  );
}
