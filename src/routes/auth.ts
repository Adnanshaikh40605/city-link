import { Router } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import {
  hashPassword,
  publicUser,
  signToken,
  verifyPassword,
} from '../lib/auth.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { isUsernameTaken, suggestUsernames, usernameError } from '../lib/username.js';

const router = Router();

const emailSchema = z.string().email();

router.post('/signup', async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80),
    email: emailSchema,
    username: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9._]{3,24}$/, 'Invalid username.'),
    phone: z.string().trim().max(20).optional().default(''),
    password: z.string().min(6).max(128),
    confirmPassword: z.string().min(6).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid signup data.', details: parsed.error.flatten() });
  }
  const { name, email, username, phone, password, confirmPassword } = parsed.data;
  if (password !== confirmPassword) {
    return res.status(400).json({ error: 'Passwords do not match.' });
  }

  const existing = await prisma.user.findUnique({
    where: { email: email.toLowerCase() },
  });
  if (existing) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }
  const taken = await prisma.user.findUnique({ where: { username } });
  if (taken) {
    return res.status(409).json({
      error: `This username is already taken. Try ${username}${username.length}.`,
    });
  }

  const user = await prisma.user.create({
    data: {
      name,
      nickname: name,
      username,
      phone,
      email: email.toLowerCase(),
      passwordHash: await hashPassword(password),
    },
  });

  const token = signToken(user);
  return res.status(201).json({ token, user: publicUser(user) });
});

router.get('/username', async (req, res) => {
  const raw = typeof req.query.q === 'string' ? req.query.q : '';
  const formatError = usernameError(raw);
  if (formatError) return res.json({ available: false, error: formatError, suggestions: [] });
  const taken = await isUsernameTaken(raw);
  const suggestions = taken ? await suggestUsernames(raw) : [];
  return res.json({
    available: !taken,
    error: taken ? 'Username not available.' : null,
    suggestions,
  });
});

router.post('/login', async (req, res) => {
  const schema = z.object({
    email: z.string().optional(),
    identifier: z.string().optional(),
    password: z.string().min(1),
  });
  const parsed = schema.safeParse(req.body);
  const identifier = (parsed.success ? parsed.data.identifier || parsed.data.email || '' : '').trim();
  if (!parsed.success || !identifier) {
    return res.status(400).json({ error: 'Enter your username, email or mobile number.' });
  }

  const user = identifier.includes('@')
    ? await prisma.user.findUnique({ where: { email: identifier.toLowerCase() } })
    : await prisma.user.findFirst({
        where: {
          OR: [
            { username: identifier.toLowerCase() },
            { phone: identifier },
          ],
        },
      });
  if (!user || user.status !== 'active') {
    return res.status(401).json({ error: 'Invalid account or password.' });
  }
  const ok = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!ok) {
    return res.status(401).json({ error: 'Invalid account or password.' });
  }

  return res.json({ token: signToken(user), user: publicUser(user) });
});

router.post('/logout', requireAuth, async (_req, res) => {
  // Stateless JWT - client discards token. Endpoint exists for product flow.
  return res.json({ ok: true });
});

router.post('/password-recovery', async (req, res) => {
  const schema = z.object({ email: emailSchema });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }

  const user = await prisma.user.findUnique({
    where: { email: parsed.data.email.toLowerCase() },
  });

  // Always return success to avoid email enumeration.
  const base = {
    message:
      'If an account exists for that email, a recovery code was sent.',
  };

  if (!user || user.status !== 'active') {
    return res.json(base);
  }

  const since = new Date(Date.now() - 15 * 60 * 1000);
  const recentUnused = await prisma.passwordResetToken.count({
    where: {
      userId: user.id,
      usedAt: null,
      createdAt: { gte: since },
    },
  });
  if (recentUnused > 3) {
    // Same success shape as unknown emails to avoid account enumeration.
    return res.json(base);
  }

  const resetCode = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const tokenHash = crypto.createHash('sha256').update(resetCode).digest('hex');
  await prisma.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    },
  });

  const payload: Record<string, unknown> = { ...base };
  if (process.env.EXPOSE_RESET_TOKEN === 'true') {
    payload.resetCode = resetCode;
    payload.devNote =
      'EXPOSE_RESET_TOKEN=true - use this code with POST /auth/password-reset. Configure email in production.';
  }
  return res.json(payload);
});

router.post('/password-reset', async (req, res) => {
  const schema = z
    .object({
      email: emailSchema,
      code: z.string().regex(/^\d{6}$/).optional(),
      token: z.string().regex(/^\d{6}$/).optional(),
      password: z.string().min(6).max(128),
      confirmPassword: z.string().min(6).max(128),
    })
    .refine((d) => Boolean(d.code || d.token), {
      message: 'Code is required.',
    });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid reset request.' });
  }
  if (parsed.data.password !== parsed.data.confirmPassword) {
    return res.status(400).json({ error: 'Passwords do not match.' });
  }

  const code = parsed.data.code || parsed.data.token!;
  const user = await prisma.user.findUnique({
    where: { email: parsed.data.email.toLowerCase() },
  });
  if (!user || user.status !== 'active') {
    return res.status(400).json({ error: 'Reset code is invalid or expired.' });
  }

  const tokenHash = crypto.createHash('sha256').update(code).digest('hex');
  const record = await prisma.passwordResetToken.findFirst({
    where: {
      userId: user.id,
      tokenHash,
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
  });
  if (!record) {
    return res.status(400).json({ error: 'Reset code is invalid or expired.' });
  }

  const now = new Date();
  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(parsed.data.password) },
    }),
    prisma.passwordResetToken.update({
      where: { id: record.id },
      data: { usedAt: now },
    }),
    prisma.passwordResetToken.updateMany({
      where: {
        userId: user.id,
        usedAt: null,
        id: { not: record.id },
      },
      data: { usedAt: now },
    }),
  ]);

  return res.json({ message: 'Password updated. You can log in now.' });
});

router.get('/me', requireAuth, async (req: AuthedRequest, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  if (!user || user.status !== 'active') {
    return res.status(401).json({ error: 'Account not found.' });
  }
  return res.json({ user: publicUser(user) });
});

router.patch('/me', requireAuth, async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80).optional(),
    phone: z.string().trim().max(30).optional(),
    profileImage: z.string().url().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid profile update.' });
  }
  const user = await prisma.user.update({
    where: { id: req.userId! },
    data: {
      name: parsed.data.name,
      phone: parsed.data.phone,
      profileImage: parsed.data.profileImage === undefined
        ? undefined
        : parsed.data.profileImage,
    },
  });
  return res.json({ user: publicUser(user) });
});

router.delete('/me', requireAuth, async (req: AuthedRequest, res) => {
  await prisma.user.delete({ where: { id: req.userId! } });
  return res.json({ ok: true, message: 'Account deleted.' });
});

export default router;
