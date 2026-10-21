export type WorkerHealth = 'HEALTHY' | 'STALE' | 'OFFLINE';
export type AccountReadiness = 'READY' | 'ATTENTION' | 'BLOCKED';

export function classifyWorkerHealth(updatedAt: Date | null | undefined, now = new Date()): WorkerHealth {
  if (!updatedAt) return 'OFFLINE';
  const ageMs = Math.max(0, now.getTime() - updatedAt.getTime());
  if (ageMs <= 45_000) return 'HEALTHY';
  return 'STALE';
}

export function accountReadiness(input: {
  accountStatus: string;
  browserStatus?: string | null;
  loggedIn?: boolean;
  loginCheckAvailable?: boolean;
  companyWorkspaceActive?: boolean;
  runningCampaigns: number;
  failedProspects: number;
  reviewRequiredProspects?: number;
}): { status: AccountReadiness; issues: string[] } {
  const issues: string[] = [];
  if (input.accountStatus === 'ARCHIVED') issues.push('This account is archived and cannot run automation.');
  else if (input.accountStatus !== 'CONNECTED') issues.push('LinkedIn sign-in needs confirmation before a managed campaign can run.');
  if (input.companyWorkspaceActive) issues.push('Manual Company mode is active; outreach and chat automation stay paused.');
  if (input.runningCampaigns > 0 && input.browserStatus !== 'RUNNING') issues.push('A campaign is running but its browser is closed. Launch the browser or pause the campaign.');
  if (input.browserStatus === 'RUNNING' && input.loginCheckAvailable && !input.loggedIn) issues.push('The browser is open, but LinkedIn sign-in could not be confirmed.');
  if (input.failedProspects > 0) issues.push(`${input.failedProspects} prospect${input.failedProspects === 1 ? '' : 's'} need attention after an outreach failure.`);
  if ((input.reviewRequiredProspects || 0) > 0) issues.push(`${input.reviewRequiredProspects} invitation outcome(s) need manual LinkedIn review before retrying.`);

  if (input.accountStatus === 'ARCHIVED' || input.companyWorkspaceActive) return { status: 'BLOCKED', issues };
  return { status: issues.length ? 'ATTENTION' : 'READY', issues };
}
