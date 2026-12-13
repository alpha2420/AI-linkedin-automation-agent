import { useEffect, useState } from 'react';
import { Tabs } from '../components/ui/Tabs';
import type { SettingsTab } from '../components/layout/navConfig';
import AIWorkspaceView from './AIWorkspaceView';
import AutomationView from './AutomationView';
import EngagementView from './settings/EngagementView';
import { LinkedInConnection } from './settings/LinkedInConnection';

const TABS: { value: SettingsTab; label: string }[] = [
  { value: 'linkedin', label: 'LinkedIn account' },
  { value: 'profile', label: 'About you (AI)' },
  { value: 'automation', label: 'Automation' },
  { value: 'engagement', label: 'Autopilot' },
];

export default function SettingsView({ token, user, memory, onSaveMemory, initialTab, navNonce, onNavigate }: {
  token: string;
  user: any;
  memory: any;
  onSaveMemory: (memory: any) => void;
  initialTab?: string;
  navNonce?: number;
  /** App-level navigation (e.g. 'inbox'), used by Autopilot's "Review in Inbox" links. */
  onNavigate?: (target: string) => void;
}) {
  const valid = (t?: string): t is SettingsTab => TABS.some((tab) => tab.value === t);
  const [tab, setTab] = useState<SettingsTab>(valid(initialTab) ? initialTab : 'linkedin');
  useEffect(() => { if (valid(initialTab)) setTab(initialTab); }, [initialTab, navNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-6">
      <Tabs value={tab} onChange={(v) => setTab(v as SettingsTab)} items={TABS} className="mb-0" />
      {tab === 'linkedin' && <LinkedInConnection token={token} user={user} />}
      {tab === 'profile' && <AIWorkspaceView memory={memory || {}} token={token} onSave={onSaveMemory} />}
      {tab === 'automation' && <AutomationView token={token} onOpenLinkedIn={() => setTab('linkedin')} />}
      {tab === 'engagement' && (
        <EngagementView token={token} memory={memory} onOpenProfile={() => setTab('profile')} onOpenLinkedIn={() => setTab('linkedin')}
          onOpenInbox={onNavigate ? () => onNavigate('inbox') : undefined} />
      )}
    </div>
  );
}
