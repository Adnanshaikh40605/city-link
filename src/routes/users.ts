import { Router } from 'express';
import { prisma } from '../lib/prisma.js';

const router = Router();

router.get('/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2) {
    return res.json({ data: [] });
  }
  const rows = await prisma.user.findMany({
    where: {
      status: 'active',
      isPublic: true,
      OR: [
        { username: { contains: q.toLowerCase(), mode: 'insensitive' } },
        { name: { contains: q, mode: 'insensitive' } },
        { nickname: { contains: q, mode: 'insensitive' } },
      ],
    },
    take: 30,
    orderBy: [{ username: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      username: true,
      nickname: true,
      profileImage: true,
      bio: true,
      isPublic: true,
    },
  });
  return res.json({
    data: rows.map((row) => ({
      id: row.id,
      name: row.name,
      displayName: row.nickname || row.name,
      username: row.username,
      handle: row.username ? `@${row.username}` : null,
      photoUrl: row.profileImage,
      profileImage: row.profileImage,
      bio: row.bio,
      isPublic: row.isPublic,
    })),
  });
});

export default router;
