-- Additive: last successful sign-in, shown in the admin user directory.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lastLoginAt" TIMESTAMP(3);
