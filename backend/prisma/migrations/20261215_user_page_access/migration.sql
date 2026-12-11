-- Per-user page access: pages an administrator turned off for this user. Empty = all pages.
ALTER TABLE "User" ADD COLUMN "blockedPages" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
