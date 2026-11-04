import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { verifyToken } from '../lib/auth.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';

const router = Router();
const contentType = z.enum(['video', 'photo']);

router.get('/:type/:id/summary', async (req, res) => {
  const type = contentType.safeParse(req.params.type);
  if (!type.success) return res.status(400).json({ error: 'Invalid content type.' });
  const contentId = String(req.params.id);
  const authHeader = req.headers.authorization;
  let userId: string | null = null;
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const payload = verifyToken(authHeader.slice(7));
      userId = payload.sub;
    } catch {
      userId = null;
    }
  }
  const [likeCount, liked, comments] = await Promise.all([
    prisma.contentLike.count({
      where: { contentType: type.data, contentId },
    }),
    userId
      ? prisma.contentLike.findUnique({
          where: {
            userId_contentType_contentId: {
              userId,
              contentType: type.data,
              contentId,
            },
          },
        })
      : Promise.resolve(null),
    prisma.contentComment.findMany({
      where: { contentType: type.data, contentId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { user: { select: { id: true, name: true, username: true, profileImage: true } } },
    }),
  ]);
  return res.json({
    likeCount,
    likedByMe: Boolean(liked),
    comments: comments.map((row) => ({
      id: row.id,
      userId: row.userId,
      contentType: row.contentType,
      contentId: row.contentId,
      text: row.text,
      createdAt: row.createdAt.toISOString(),
      authorName: row.user.name,
      authorUsername: row.user.username,
      authorPhoto: row.user.profileImage,
    })),
  });
});

router.post('/:type/:id/like', requireAuth, async (req: AuthedRequest, res) => {
  const type = contentType.safeParse(req.params.type);
  if (!type.success) return res.status(400).json({ error: 'Invalid content type.' });
  const contentId = String(req.params.id);
  const existing = await prisma.contentLike.findUnique({
    where: {
      userId_contentType_contentId: {
        userId: req.userId!,
        contentType: type.data,
        contentId,
      },
    },
  });
  if (existing) {
    await prisma.contentLike.delete({ where: { id: existing.id } });
  } else {
    await prisma.contentLike.create({
      data: {
        userId: req.userId!,
        contentType: type.data,
        contentId,
      },
    });
  }
  const likeCount = await prisma.contentLike.count({
    where: { contentType: type.data, contentId },
  });
  return res.json({ likedByMe: !existing, likeCount });
});

router.post('/:type/:id/comments', requireAuth, async (req: AuthedRequest, res) => {
  const type = contentType.safeParse(req.params.type);
  if (!type.success) return res.status(400).json({ error: 'Invalid content type.' });
  const parsed = z.object({ text: z.string().trim().min(1).max(500) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Write a comment first.' });
  const row = await prisma.contentComment.create({
    data: {
      userId: req.userId!,
      contentType: type.data,
      contentId: String(req.params.id),
      text: parsed.data.text,
    },
    include: { user: { select: { id: true, name: true, username: true, profileImage: true } } },
  });
  return res.status(201).json({
    comment: {
      id: row.id,
      userId: row.userId,
      contentType: row.contentType,
      contentId: row.contentId,
      text: row.text,
      createdAt: row.createdAt.toISOString(),
      authorName: row.user.name,
      authorUsername: row.user.username,
      authorPhoto: row.user.profileImage,
    },
  });
});

export default router;
