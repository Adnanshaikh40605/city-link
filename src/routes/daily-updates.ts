import { Router } from 'express';
import { prisma } from '../lib/prisma.js';

const router = Router();

router.get('/', async (_req, res) => {
  const rows = await prisma.dailyUpdate.findMany({
    where: { published: true },
    orderBy: [{ featured: 'desc' }, { publishedAt: 'desc' }],
  });
  return res.json({
    data: rows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      contentType: row.contentType,
      imageUrl: row.imageUrl,
      youtubeId: row.youtubeVideoId,
      thumbnailUrl: row.thumbnail || row.imageUrl || '',
      featured: row.featured,
      videoFileUrl: row.videoFileUrl,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      publishedAt: row.publishedAt.toISOString(),
    })),
  });
});

export default router;
