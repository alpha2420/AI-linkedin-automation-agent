-- Posts with several pictures: every picture in order (empty = a single image, as before).
ALTER TABLE "ScheduledPost" ADD COLUMN "imageUrls" TEXT[] DEFAULT ARRAY[]::TEXT[];
-- How one destination shows them (LinkedIn: SLIDES or GRID; null = SLIDES).
ALTER TABLE "PostTarget" ADD COLUMN "mediaLayout" TEXT;
