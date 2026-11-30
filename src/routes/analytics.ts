import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { optionalAuth, type AuthedRequest } from '../middleware/auth.js';

const router = Router();

const SENSITIVE_KEYS = new Set([
  'password',
  'confirmpassword',
  'otp',
  'code',
  'token',
  'resetcode',
  'resettoken',
  'email',
  'phone',
]);

function stripSensitiveProps(
  props: Record<string, unknown> | undefined,
): Prisma.InputJsonValue | undefined {
  if (!props) return undefined;
  const cleaned: Record<string, Prisma.InputJsonValue> = {};
  for (const [key, value] of Object.entries(props)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) continue;
    cleaned[key] = value as Prisma.InputJsonValue;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

router.post('/events', optionalAuth, async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().trim().min(1).max(120),
    sessionId: z.string().trim().max(120).optional(),
    props: z.record(z.string(), z.unknown()).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid analytics event.' });
  }

  const props = stripSensitiveProps(parsed.data.props);

  await prisma.analyticsEvent.create({
    data: {
      name: parsed.data.name,
      userId: req.userId ?? null,
      sessionId: parsed.data.sessionId ?? null,
      ...(props !== undefined ? { props } : {}),
    },
  });

  return res.status(201).json({ ok: true });
});

export default router;
