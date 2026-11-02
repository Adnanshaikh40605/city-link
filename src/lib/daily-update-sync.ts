import { prisma } from './prisma.js';
import { extractYoutubeId } from './youtube.js';

type SourceKind = 'MATCH' | 'NEWS' | 'SHOW';

type SyncInput = {
  sourceType: SourceKind;
  sourceId: string;
  enabled: boolean;
  title: string;
  description?: string;
  thumbnail?: string;
  youtubeVideoId?: string | null;
  videoFileUrl?: string | null;
  videoSource?: 'YOUTUBE' | 'UPLOAD';
  contentType?: 'IMAGE' | 'VIDEO';
  published?: boolean;
};

export async function syncLinkedDailyUpdate(input: SyncInput) {
  const existing = await prisma.dailyUpdate.findFirst({
    where: { sourceType: input.sourceType, sourceId: input.sourceId },
  });

  if (!input.enabled) {
    if (existing) {
      await prisma.dailyUpdate.delete({ where: { id: existing.id } });
    }
    return null;
  }

  const hasVideo = Boolean(
    (input.videoSource === 'UPLOAD' && input.videoFileUrl) ||
      (input.youtubeVideoId && extractYoutubeId(input.youtubeVideoId)),
  );
  const contentType = input.contentType ?? (hasVideo ? 'VIDEO' : 'IMAGE');
  const data = {
    title: input.title,
    description: input.description ?? '',
    contentType: contentType as 'IMAGE' | 'VIDEO',
    imageUrl: contentType === 'IMAGE' ? input.thumbnail || null : null,
    videoSource: (input.videoSource ?? 'YOUTUBE') as 'YOUTUBE' | 'UPLOAD',
    youtubeVideoId: extractYoutubeId(input.youtubeVideoId),
    videoFileUrl: input.videoFileUrl ?? null,
    thumbnail: input.thumbnail ?? '',
    published: input.published ?? true,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    publishedAt: new Date(),
  };

  if (existing) {
    return prisma.dailyUpdate.update({ where: { id: existing.id }, data });
  }
  return prisma.dailyUpdate.create({ data });
}
