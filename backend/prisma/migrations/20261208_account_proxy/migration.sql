-- Additive: optional per-account proxy for the automation browser (password stored encrypted).
ALTER TABLE "LinkedInAccount" ADD COLUMN IF NOT EXISTS "proxyServer" TEXT;
ALTER TABLE "LinkedInAccount" ADD COLUMN IF NOT EXISTS "proxyUsername" TEXT;
ALTER TABLE "LinkedInAccount" ADD COLUMN IF NOT EXISTS "proxySecret" TEXT;
