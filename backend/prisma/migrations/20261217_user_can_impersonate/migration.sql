-- "Log in as" is now a permission a user is given (log in as other customers), not a
-- per-account opt-out. The old column had only ever held its default.
ALTER TABLE "User" DROP COLUMN IF EXISTS "allowImpersonation";
ALTER TABLE "User" ADD COLUMN "canImpersonate" BOOLEAN NOT NULL DEFAULT false;
