ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN "disabledAt" TIMESTAMP(3);

CREATE INDEX "User_disabledAt_idx" ON "User"("disabledAt");
