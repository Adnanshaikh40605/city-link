import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { hashPassword, publicUser, verifyPassword } from '../lib/auth.js';
import { isUsernameTaken, normalizeUsername, usernameError } from '../lib/username.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { filePublicUrl, imageUpload } from '../lib/uploads.js';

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
    isPublic: z.boolean().optional(),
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
      isPublic: parsed.data.isPublic,
    },
  });
  return res.json({ user: publicUser(user) });
});

router.post('/password', requireAuth, async (req: AuthedRequest, res) => {
  const schema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(6).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Enter your current password and a new password (min 6 characters).' });
  }
  const user = await prisma.user.findUnique({ where: { id: req.userId! } });
  if (!user) return res.status(404).json({ error: 'User not found.' });
  const ok = await verifyPassword(parsed.data.currentPassword, user.passwordHash);
  if (!ok) return res.status(401).json({ error: 'Current password is incorrect.' });
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(parsed.data.newPassword) },
  });
  return res.json({ ok: true });
});

router.post(
  '/photo',
  requireAuth,
  (req, res, next) => {
    // Accept either "file" (app) or "photo" (common clients).
    imageUpload.fields([
      { name: 'file', maxCount: 1 },
      { name: 'photo', maxCount: 1 },
    ])(req, res, (err: unknown) => {
      if (err) {
        return res.status(400).json({
          error: err instanceof Error ? err.message : 'Photo upload failed.',
        });
      }
      return next();
    });
  },
  async (req: AuthedRequest, res) => {
    const files = req.files as
      | { [field: string]: Express.Multer.File[] }
      | undefined;
    const uploaded = files?.file?.[0] || files?.photo?.[0] || req.file;
    if (!uploaded) {
      return res.status(400).json({ error: 'Choose a photo file.' });
    }
    const url = filePublicUrl(req, uploaded.filename);
    const user = await prisma.user.update({
      where: { id: req.userId! },
      data: { profileImage: url },
    });
    return res.json({ user: publicUser(user), url });
  },
);

export default router;
