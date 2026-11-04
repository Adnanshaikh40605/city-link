import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { recordShowView, viewerKeyFrom } from '../lib/views.js';

const router = Router();

router.post('/:id/view', async (req, res) => {
  const showId = String(req.params.id);
  const show = await prisma.show.findUnique({ where: { id: showId } });
  if (!show || !show.published) {
    return res.status(404).json({ error: 'Video not found.' });
  }
  const viewerKey = viewerKeyFrom(req);
  const views = await recordShowView(showId, viewerKey);
  return res.json(views);
});

router.get('/', async (req, res) => {
  const category =
    typeof req.query.category === 'string'
      ? req.query.category.toUpperCase()
      : undefined;
  const allowed = new Set(['EVENTS', 'PODCAST', 'FILMS', 'EDUCATION']);
  const rows = await prisma.show.findMany({
    where: {
      published: true,
      ...(category && allowed.has(category)
        ? { category: category as 'EVENTS' | 'PODCAST' | 'FILMS' | 'EDUCATION' }
        : {}),
    },
    include: { collection: true },
    orderBy: [{ featured: 'desc' }, { publishedAt: 'desc' }],
  });
  return res.json({
    data: rows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      category: row.category.toLowerCase(),
      collectionId: row.collectionId,
      series: row.collection?.title ?? '',
      videoSource: row.videoSource,
      youtubeId: row.youtubeVideoId,
      videoFileUrl: row.videoFileUrl,
      thumbnailUrl: row.thumbnail,
      duration: row.duration,
      views: row.views,
      featured: row.featured,
      publishedAt: row.publishedAt.toISOString(),
    })),
  });
});

export default router;
