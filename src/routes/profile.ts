import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { publicUser } from '../lib/auth.js';
import { isUsernameTaken, normalizeUsername, usernameError } from '../lib/username.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';

const router = Router();

router.get('/', requireAuth, async (req: AuthedRequest, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }
  return res.json({ user: publicUser(user) });
});

router.patch('/', requireAuth, async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80).optional(),
    phone: z.string().trim().max(30).optional(),
    username: z.string().trim().optional(),
    bio: z.string().trim().max(280).optional(),
    profileImage: z.string().url().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid profile update.' });
  }
  if (parsed.data.username) {
    const formatError = usernameError(parsed.data.username);
    if (formatError) return res.status(400).json({ error: formatError });
    if (await isUsernameTaken(parsed.data.username, req.userId)) {
      return res.status(409).json({ error: 'This username is already taken.' });
    }
  }
  const user = await prisma.user.update({
    where: { id: req.userId! },
    data: {
      name: parsed.data.name,
      phone: parsed.data.phone,
      username: parsed.data.username ? normalizeUsername(parsed.data.username) : undefined,
      bio: parsed.data.bio,
      profileImage:
        parsed.data.profileImage === undefined
          ? undefined
          : parsed.data.profileImage,
    },
  });
  return res.json({ user: publicUser(user) });
});

export default router;
