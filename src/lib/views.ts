import type { Request } from 'express';
import crypto from 'node:crypto';
import { prisma } from './prisma.js';
import { fetchYoutubeViewCount } from './youtube.js';

const VIEW_WINDOW_MS = 6 * 60 * 60 * 1000;

export function viewerKeyFrom(req: Request, userId?: string) {
  if (userId) return `user:${userId}`;
  const forwarded = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim();
  const ip = forwarded || req.ip || 'anon';
  const ua = req.headers['user-agent'] || 'ua';
  return `anon:${crypto.createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 24)}`;
}

export function serializeShowViews(row: {
  videoSource: string;
  views: number;
  youtubeViews: number | null;
  youtubeVideoId: string | null;
}) {
  const useYoutube =
    row.videoSource === 'YOUTUBE' &&
    row.youtubeVideoId &&
    row.youtubeViews != null;
  return {
    views: useYoutube ? row.youtubeViews! : row.views,
    viewSource: useYoutube ? 'youtube' : 'citylink',
  };
}

export async function recordShowView(showId: string, viewerKey: string) {
  const show = await prisma.show.findUnique({ where: { id: showId } });
  if (!show || !show.published) return null;

  const since = new Date(Date.now() - VIEW_WINDOW_MS);
  const recent = await prisma.videoView.findFirst({
    where: {
      showId,
      viewerKey,
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'desc' },
  });

  let views = show.views;
  if (!recent) {
    await prisma.videoView.create({ data: { showId, viewerKey } });
    const updated = await prisma.show.update({
      where: { id: showId },
      data: { views: { increment: 1 } },
    });
    views = updated.views;
  }

  let youtubeViews = show.youtubeViews;
  if (show.videoSource === 'YOUTUBE' && show.youtubeVideoId) {
    const remote = await fetchYoutubeViewCount(show.youtubeVideoId);
    if (remote != null) {
      const updated = await prisma.show.update({
        where: { id: showId },
        data: { youtubeViews: remote },
      });
      youtubeViews = updated.youtubeViews;
    }
  }

  return serializeShowViews({
    videoSource: show.videoSource,
    views,
    youtubeViews,
    youtubeVideoId: show.youtubeVideoId,
  });
}

type ContentViewKind = 'NEWS' | 'MATCH';

async function recordContentView(
  contentType: ContentViewKind,
  contentId: string,
  viewerKey: string,
) {
  const since = new Date(Date.now() - VIEW_WINDOW_MS);
  const recent = await prisma.contentView.findFirst({
    where: {
      contentType,
      contentId,
      viewerKey,
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!recent) {
    await prisma.contentView.create({
      data: { contentType, contentId, viewerKey },
    });
    return true;
  }
  return false;
}

export async function recordNewsView(newsId: string, viewerKey: string) {
  const item = await prisma.news.findFirst({
    where: { id: newsId, published: true },
  });
  if (!item) return null;

  const shouldIncrement = await recordContentView('NEWS', newsId, viewerKey);
  if (!shouldIncrement) return { views: item.views };

  const updated = await prisma.news.update({
    where: { id: newsId },
    data: { views: { increment: 1 } },
  });
  return { views: updated.views };
}

export async function recordMatchView(matchId: string, viewerKey: string) {
  const item = await prisma.match.findFirst({
    where: { id: matchId, published: true },
  });
  if (!item) return null;

  const shouldIncrement = await recordContentView('MATCH', matchId, viewerKey);
  if (!shouldIncrement) return { views: item.views };

  const updated = await prisma.match.update({
    where: { id: matchId },
    data: { views: { increment: 1 } },
  });
  return { views: updated.views };
}
