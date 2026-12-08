CREATE TABLE "PlatformApp" (
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "clientId" TEXT,
    "secretEnc" TEXT,
    "extra" TEXT NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,
    CONSTRAINT "PlatformApp_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlatformApp_platform_key" ON "PlatformApp"("platform");
