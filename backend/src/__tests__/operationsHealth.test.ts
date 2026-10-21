import { describe, expect, it } from 'vitest';
import { accountReadiness, classifyWorkerHealth } from '../services/operationsHealth';

describe('admin operations health', () => {
  it('distinguishes a live worker from a stale or missing heartbeat', () => {
    const now = new Date('2026-09-20T10:00:00.000Z');
    expect(classifyWorkerHealth(new Date('2026-09-20T09:59:40.000Z'), now)).toBe('HEALTHY');
    expect(classifyWorkerHealth(new Date('2026-09-20T09:58:00.000Z'), now)).toBe('STALE');
    expect(classifyWorkerHealth(null, now)).toBe('OFFLINE');
  });

  it('makes unsafe account states visible without treating a healthy idle account as failed', () => {
    expect(accountReadiness({ accountStatus: 'CONNECTED', browserStatus: 'CLOSED', loggedIn: false, runningCampaigns: 0, failedProspects: 0 })).toEqual({ status: 'READY', issues: [] });
    expect(accountReadiness({ accountStatus: 'CONNECTED', browserStatus: 'RUNNING', loggedIn: false, loginCheckAvailable: false, runningCampaigns: 0, failedProspects: 0 })).toEqual({ status: 'READY', issues: [] });
    expect(accountReadiness({ accountStatus: 'CONNECTED', browserStatus: 'CLOSED', loggedIn: false, runningCampaigns: 1, failedProspects: 2 })).toMatchObject({ status: 'ATTENTION' });
    expect(accountReadiness({ accountStatus: 'CONNECTED', browserStatus: 'RUNNING', loggedIn: true, companyWorkspaceActive: true, runningCampaigns: 0, failedProspects: 0 })).toMatchObject({ status: 'BLOCKED' });
    expect(accountReadiness({ accountStatus: 'DISCONNECTED', browserStatus: 'RUNNING', loggedIn: false, runningCampaigns: 0, failedProspects: 0 })).toMatchObject({ status: 'ATTENTION' });
    expect(accountReadiness({ accountStatus: 'CONNECTED', browserStatus: 'RUNNING', loggedIn: true, runningCampaigns: 0, failedProspects: 0, reviewRequiredProspects: 1 })).toEqual({ status: 'ATTENTION', issues: ['1 invitation outcome(s) need manual LinkedIn review before retrying.'] });
  });
});
