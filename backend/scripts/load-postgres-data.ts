// Second half of the SQLite -> Postgres cutover: loads prisma/sqlite-data-dump.json (produced by
// dump-sqlite-data.ts) into whatever DATABASE_URL now points at, via createMany — preserving
// original ids/timestamps exactly so every foreign key relationship survives the move intact.
// Run once, after `prisma db push` has created the new (empty) Postgres schema.
//
// SQLite never enforced foreign keys on this database, so it silently accumulated orphaned rows
// over time (e.g. AIMemory/LinkedInAccount rows whose userId no longer matches any User — almost
// certainly from deleted accounts, or manual test-data cleanup that didn't cascade). Postgres
// WILL enforce them, correctly refusing those rows — this script filters them out explicitly
// (rather than letting createMany fail) and reports every row it drops, so this pre-existing data
// debt is visible instead of silently vanishing.
import prisma from '../src/db';
import fs from 'fs';
import path from 'path';

function filterByParent<T extends Record<string, any>>(rows: T[], fkField: string, validIds: Set<string>, label: string): T[] {
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const row of rows) {
    const fk = row[fkField];
    if (fk === null || fk === undefined || validIds.has(fk)) {
      kept.push(row);
    } else {
      dropped.push(row);
    }
  }
  if (dropped.length > 0) {
    console.log(`  ⚠ ${label}: dropping ${dropped.length} orphaned row(s) with no matching ${fkField} — ids: ${dropped.map((r) => r.id).join(', ')}`);
  }
  return kept;
}

async function main() {
  const dumpPath = path.join(__dirname, '../prisma/sqlite-data-dump.json');
  const data = JSON.parse(fs.readFileSync(dumpPath, 'utf8'));

  const userIds = new Set<string>(data.User.map((u: any) => u.id));

  // Filter every child-of-User table against the real User set before it's ever attempted.
  for (const [table, fkField] of [
    ['AIMemory', 'userId'],
    ['AutopilotConfig', 'userId'],
    ['ScheduledPost', 'userId'],
    ['SuggestedReply', 'userId'],
    ['CommentSuggestion', 'userId'],
    ['ConnectionRequest', 'userId'],
    ['Prospect', 'userId'],
    ['SessionSummary', 'userId'],
    ['AnalyticsLog', 'userId'],
    ['LinkedInAccount', 'userId'],
    ['AuditLog', 'userId'],
    ['Notification', 'userId'],
    ['Campaign', 'userId']
  ] as const) {
    data[table] = filterByParent(data[table], fkField, userIds, table);
  }

  // Campaign.accountId is a nullable FK into LinkedInAccount — filter after LinkedInAccount
  // itself has already been filtered against User above.
  const accountIds = new Set<string>(data.LinkedInAccount.map((a: any) => a.id));
  data.Campaign = filterByParent(data.Campaign, 'accountId', accountIds, 'Campaign (accountId)');

  const campaignIds = new Set<string>(data.Campaign.map((c: any) => c.id));
  data.CampaignProspect = filterByParent(data.CampaignProspect, 'campaignId', campaignIds, 'CampaignProspect');
  data.OutreachEvent = filterByParent(data.OutreachEvent, 'campaignId', campaignIds, 'OutreachEvent');

  // Same dependency order dump-sqlite-data.ts used to read them: parents before children.
  const loaders: Array<[string, () => Promise<{ count: number }>]> = [
    ['User', () => prisma.user.createMany({ data: data.User })],
    ['AIMemory', () => prisma.aIMemory.createMany({ data: data.AIMemory })],
    ['AutopilotConfig', () => prisma.autopilotConfig.createMany({ data: data.AutopilotConfig })],
    ['ScheduledPost', () => prisma.scheduledPost.createMany({ data: data.ScheduledPost })],
    ['SuggestedReply', () => prisma.suggestedReply.createMany({ data: data.SuggestedReply })],
    ['CommentSuggestion', () => prisma.commentSuggestion.createMany({ data: data.CommentSuggestion })],
    ['ConnectionRequest', () => prisma.connectionRequest.createMany({ data: data.ConnectionRequest })],
    ['Prospect', () => prisma.prospect.createMany({ data: data.Prospect })],
    ['SessionSummary', () => prisma.sessionSummary.createMany({ data: data.SessionSummary })],
    ['AnalyticsLog', () => prisma.analyticsLog.createMany({ data: data.AnalyticsLog })],
    ['Job', () => prisma.job.createMany({ data: data.Job })],
    ['LinkedInAccount', () => prisma.linkedInAccount.createMany({ data: data.LinkedInAccount })],
    ['AuditLog', () => prisma.auditLog.createMany({ data: data.AuditLog })],
    ['Notification', () => prisma.notification.createMany({ data: data.Notification })],
    ['Campaign', () => prisma.campaign.createMany({ data: data.Campaign })],
    ['CampaignProspect', () => prisma.campaignProspect.createMany({ data: data.CampaignProspect })],
    ['OutreachEvent', () => prisma.outreachEvent.createMany({ data: data.OutreachEvent })]
  ];

  console.log('\nLoading...');
  for (const [table, loadFn] of loaders) {
    if (!data[table] || data[table].length === 0) {
      console.log(`  ${table}: 0 rows (skipped)`);
      continue;
    }
    const result = await loadFn();
    console.log(`  ${table}: inserted ${result.count} rows`);
  }

  console.log('\nVerifying row counts (against the FILTERED data, not the raw dump)...');
  let allMatch = true;
  for (const [table] of loaders) {
    const expected = (data[table] || []).length;
    const actual = await (prisma as any)[table.charAt(0).toLowerCase() + table.slice(1)].count();
    const ok = actual === expected;
    allMatch = allMatch && ok;
    console.log(`  ${table}: expected ${expected}, actual ${actual} ${ok ? '✓' : '✗ MISMATCH'}`);
  }

  if (!allMatch) {
    throw new Error('Row count mismatch after load — do not proceed until this is resolved.');
  }
  console.log('\nAll row counts match (after accounting for the pre-existing orphaned rows logged above).');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
