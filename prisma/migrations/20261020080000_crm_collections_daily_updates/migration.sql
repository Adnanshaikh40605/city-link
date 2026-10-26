-- CreateEnum
CREATE TYPE "MediaContentType" AS ENUM ('IMAGE', 'VIDEO');

-- AlterTable
ALTER TABLE "User" ADD COLUMN "bio" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "News" ADD COLUMN "contentType" "MediaContentType" NOT NULL DEFAULT 'IMAGE';

UPDATE "News"
SET "contentType" = 'VIDEO'
WHERE "youtubeVideoId" IS NOT NULL AND "youtubeVideoId" <> '';

-- CreateTable
CREATE TABLE "Collection" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "thumbnail" TEXT NOT NULL DEFAULT '',
    "category" "ShowCategory" NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "featured" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Collection_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "Show" ADD COLUMN "collectionId" TEXT;
ALTER TABLE "Show" ADD COLUMN "youtubeViews" INTEGER;

-- CreateTable
CREATE TABLE "VideoView" (
    "id" TEXT NOT NULL,
    "showId" TEXT NOT NULL,
    "viewerKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoView_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyUpdate" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "contentType" "MediaContentType" NOT NULL,
    "imageUrl" TEXT,
    "videoSource" "VideoSource" NOT NULL DEFAULT 'YOUTUBE',
    "youtubeVideoId" TEXT,
    "videoFileUrl" TEXT,
    "thumbnail" TEXT NOT NULL DEFAULT '',
    "published" BOOLEAN NOT NULL DEFAULT false,
    "featured" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyUpdate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Collection_category_published_idx" ON "Collection"("category", "published");

-- CreateIndex
CREATE INDEX "Show_collectionId_idx" ON "Show"("collectionId");

-- CreateIndex
CREATE INDEX "VideoView_showId_createdAt_idx" ON "VideoView"("showId", "createdAt");

-- CreateIndex
CREATE INDEX "VideoView_showId_viewerKey_createdAt_idx" ON "VideoView"("showId", "viewerKey", "createdAt");

-- CreateIndex
CREATE INDEX "DailyUpdate_published_publishedAt_idx" ON "DailyUpdate"("published", "publishedAt");

-- AddForeignKey
ALTER TABLE "Show" ADD CONSTRAINT "Show_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "Collection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoView" ADD CONSTRAINT "VideoView_showId_fkey" FOREIGN KEY ("showId") REFERENCES "Show"("id") ON DELETE CASCADE ON UPDATE CASCADE;
