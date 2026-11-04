CREATE TABLE "ContentLike" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "contentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContentLike_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ContentComment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "contentId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContentComment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ContentLike_userId_contentType_contentId_key" ON "ContentLike"("userId", "contentType", "contentId");
CREATE INDEX "ContentLike_contentType_contentId_idx" ON "ContentLike"("contentType", "contentId");
CREATE INDEX "ContentComment_contentType_contentId_createdAt_idx" ON "ContentComment"("contentType", "contentId", "createdAt");

ALTER TABLE "ContentLike" ADD CONSTRAINT "ContentLike_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContentComment" ADD CONSTRAINT "ContentComment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
