import { Router } from 'express';
import { prisma } from '../lib/prisma.js';

const router = Router();

router.get('/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const take = 50;

  // Empty query → recent active accounts so Search & Connect can browse everyone.
  if (q.length === 0) {
    const rows = await prisma.user.findMany({
      where: { status: 'active' },
      take,
      orderBy: { createdAt: 'desc' },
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
    return res.json({ data: rows.map(mapUser) });
  }

  const rows = await prisma.user.findMany({
    where: {
      status: 'active',
      OR: [
        { username: { contains: q, mode: 'insensitive' } },
        { name: { contains: q, mode: 'insensitive' } },
        { nickname: { contains: q, mode: 'insensitive' } },
      ],
    },
    take,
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
  return res.json({ data: rows.map(mapUser) });
});

router.get('/:id', async (req, res) => {
  const id = String(req.params.id || '').trim();
  if (!id) return res.status(400).json({ error: 'User id is required.' });

  const row = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      username: true,
      nickname: true,
      profileImage: true,
      bio: true,
      isPublic: true,
      status: true,
    },
  });

  if (!row) {
    return res.status(404).json({ error: 'Profile not found.', reason: 'missing' });
  }
  if (row.status !== 'active') {
    return res.status(403).json({
      error: 'This account is unavailable.',
      reason: 'suspended',
      status: row.status,
    });
  }

  return res.json({
    user: {
      ...mapUser(row),
      status: row.status,
    },
  });
});

function mapUser(row: {
  id: string;
  name: string;
  username: string | null;
  nickname: string | null;
  profileImage: string | null;
  bio: string;
  isPublic: boolean;
}) {
  return {
    id: row.id,
    name: row.name,
    displayName: row.nickname || row.name,
    username: row.username,
    handle: row.username ? `@${row.username}` : null,
    email: '',
    photoUrl: row.profileImage,
    profileImage: row.profileImage,
    bio: row.bio,
    isPublic: row.isPublic,
  };
}

export default router;
