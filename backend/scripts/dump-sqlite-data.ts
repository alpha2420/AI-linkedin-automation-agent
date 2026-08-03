// One-off migration helper: dumps every row of every table from the current SQLite database
// (via the still-SQLite-configured Prisma client) into a single JSON file, in FK-safe order,
// so it can be reloaded into Postgres by load-postgres-data.ts after the schema's datasource is
// switched. Not part of the app itself — run manually, once, during the SQLite -> Postgres cutover.
import prisma from '../src/db';
import fs from 'fs';
import path from 'path';

async function main() {
  const data: Record<string, any[]> = {};

  // Parent tables first, then anything with a foreign key into them — matches schema.prisma's
  // @relation dependency graph so the loader can insert in this same order without FK violations.
  data.User = await prisma.user.findMany();
  data.AIMemory = await prisma.aIMemory.findMany();
  data.AutopilotConfig = await prisma.autopilotConfig.findMany();
  data.ScheduledPost = await prisma.scheduledPost.findMany();
  data.SuggestedReply = await prisma.suggestedReply.findMany();
  data.CommentSuggestion = await prisma.commentSuggestion.findMany();
  data.ConnectionRequest = await prisma.connectionRequest.findMany();
  data.Prospect = await prisma.prospect.findMany();
  data.SessionSummary = await prisma.sessionSummary.findMany();
  data.AnalyticsLog = await prisma.analyticsLog.findMany();
  data.Job = await prisma.job.findMany();
  data.LinkedInAccount = await prisma.linkedInAccount.findMany();
  data.AuditLog = await prisma.auditLog.findMany();
  data.Notification = await prisma.notification.findMany();
  // Campaign depends on User + LinkedInAccount; CampaignProspect/OutreachEvent depend on Campaign.
  data.Campaign = await prisma.campaign.findMany();
  data.CampaignProspect = await prisma.campaignProspect.findMany();
  data.OutreachEvent = await prisma.outreachEvent.findMany();

  const outPath = path.join(__dirname, '../prisma/sqlite-data-dump.json');
  fs.writeFileSync(outPath, JSON.stringify(data, null, 2));

  console.log('Row counts dumped:');
  for (const [table, rows] of Object.entries(data)) {
    console.log(`  ${table}: ${rows.length}`);
  }
  console.log(`\nWrote ${outPath}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
