CREATE TABLE "PlatformAccessRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invitedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PlatformAccessRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlatformAccessRequest_userId_platform_key" ON "PlatformAccessRequest"("userId", "platform");
CREATE INDEX "PlatformAccessRequest_status_idx" ON "PlatformAccessRequest"("status");
ALTER TABLE "PlatformAccessRequest" ADD CONSTRAINT "PlatformAccessRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
