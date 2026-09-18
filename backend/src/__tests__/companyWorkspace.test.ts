import { describe, expect, it } from 'vitest';
import { companyWorkspaceBlocker, normalizeCompanyPageUrl } from '../services/companyWorkspace';

describe('Company Page workspace guards', () => {
  it('keeps only a canonical LinkedIn Company Page URL', () => {
    expect(normalizeCompanyPageUrl('linkedin.com/company/Go4-Database/?trk=nav')).toBe('https://www.linkedin.com/company/go4-database/');
    expect(normalizeCompanyPageUrl('https://www.linkedin.com/company/acme-42/admin/')).toBe('https://www.linkedin.com/company/acme-42/');
  });

  it('rejects non-company destinations and non-LinkedIn hosts', () => {
    expect(normalizeCompanyPageUrl('https://www.linkedin.com/in/person/')).toBeNull();
    expect(normalizeCompanyPageUrl('https://evil.example/company/acme/')).toBeNull();
    expect(normalizeCompanyPageUrl('http://www.linkedin.com/company/acme/')).toBeNull();
    expect(normalizeCompanyPageUrl('https://evil.linkedin.com/company/acme/')).toBeNull();
  });

  it('blocks Company mode whenever automation is active', () => {
    expect(companyWorkspaceBlocker({ archived: false, runningCampaigns: 1, chatAutomationEnabled: false })).toMatch(/Pause.*campaign/i);
    expect(companyWorkspaceBlocker({ archived: false, runningCampaigns: 0, chatAutomationEnabled: true })).toMatch(/Pause.*chat/i);
    expect(companyWorkspaceBlocker({ archived: true, runningCampaigns: 0, chatAutomationEnabled: false })).toMatch(/Archived/i);
    expect(companyWorkspaceBlocker({ archived: false, runningCampaigns: 0, chatAutomationEnabled: false })).toBeNull();
  });
});
