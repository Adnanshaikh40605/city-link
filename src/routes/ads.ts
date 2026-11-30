import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { parsePageLimit, pageMeta } from '../lib/pagination.js';
import { recordAdminAudit } from '../lib/audit.js';
import type { AuthedRequest } from '../middleware/auth.js';

const placements = z.enum(['home', 'live', 'news', 'match', 'profile']);
const statuses = z.enum(['DRAFT', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'EXPIRED']);

function paramId(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value || '';
}

function serializeAd(ad: {
  id: string;
  name: string;
  advertiser: string;
  imageUrl: string;
  headline: string;
  description: string;
  destinationUrl: string;
  placement: string;
  status: string;
  priority: number;
  startsAt: Date | null;
  endsAt: Date | null;
  impressions: number;
  clicks: number;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: ad.id,
    name: ad.name,
    advertiser: ad.advertiser,
    imageUrl: ad.imageUrl,
    headline: ad.headline,
    description: ad.description,
    destinationUrl: ad.destinationUrl,
    placement: ad.placement,
    status: ad.status,
    priority: ad.priority,
    startsAt: ad.startsAt ? ad.startsAt.toISOString() : null,
    endsAt: ad.endsAt ? ad.endsAt.toISOString() : null,
    impressions: ad.impressions,
    clicks: ad.clicks,
    createdAt: ad.createdAt.toISOString(),
    updatedAt: ad.updatedAt.toISOString(),
  };
}

function parseOptionalDate(value: string | null | undefined) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date;
}

const adBody = z.object({
  name: z.string().trim().min(1).max(160),
  advertiser: z.string().optional().default(''),
  imageUrl: z.string().trim().min(1),
  headline: z.string().optional().default(''),
  description: z.string().optional().default(''),
  destinationUrl: z.string().optional().default(''),
  placement: placements,
  status: statuses.optional().default('DRAFT'),
  priority: z.number().int().optional().default(0),
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
});

const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  const placementRaw =
    typeof req.query.placement === 'string' ? req.query.placement.trim().toLowerCase() : '';
  const parsedPlacement = placements.safeParse(placementRaw);
  if (!parsedPlacement.success) {
    return res.status(400).json({ error: 'Invalid or missing placement.' });
  }

  const now = new Date();
  const ad = await prisma.advertisement.findFirst({
    where: {
      placement: parsedPlacement.data,
      status: 'ACTIVE',
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
      ],
    },
    orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
  });

  if (!ad) return res.json({ ad: null });
  return res.json({ ad: serializeAd(ad) });
});

publicRouter.post('/:id/impression', async (req, res) => {
  const id = paramId(req.params.id);
  try {
    const ad = await prisma.advertisement.update({
      where: { id },
      data: { impressions: { increment: 1 } },
    });
    return res.json({ ok: true, impressions: ad.impressions });
  } catch {
    return res.status(404).json({ error: 'Advertisement not found.' });
  }
});

publicRouter.post('/:id/click', async (req, res) => {
  const id = paramId(req.params.id);
  try {
    const ad = await prisma.advertisement.update({
      where: { id },
      data: { clicks: { increment: 1 } },
    });
    return res.json({ ok: true, clicks: ad.clicks });
  } catch {
    return res.status(404).json({ error: 'Advertisement not found.' });
  }
});

const adminRouter = Router();

adminRouter.get('/', async (req, res) => {
  const { page, limit, skip } = parsePageLimit(req.query as Record<string, unknown>);
  const placement =
    typeof req.query.placement === 'string' ? req.query.placement.trim().toLowerCase() : '';
  const status =
    typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  const where = {
    ...(placements.safeParse(placement).success ? { placement } : {}),
    ...(statuses.safeParse(status).success ? { status } : {}),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' as const } },
            { advertiser: { contains: q, mode: 'insensitive' as const } },
            { headline: { contains: q, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.advertisement.count({ where }),
    prisma.advertisement.findMany({
      where,
      orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
      skip,
      take: limit,
    }),
  ]);

  return res.json({
    data: rows.map(serializeAd),
    ...pageMeta(total, page, limit),
  });
});

adminRouter.get('/:id', async (req, res) => {
  const ad = await prisma.advertisement.findUnique({
    where: { id: paramId(req.params.id) },
  });
  if (!ad) return res.status(404).json({ error: 'Advertisement not found.' });
  return res.json({ ad: serializeAd(ad) });
});

adminRouter.post('/', async (req: AuthedRequest, res) => {
  const parsed = adBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid advertisement.' });

  const startsAt = parseOptionalDate(parsed.data.startsAt ?? null);
  const endsAt = parseOptionalDate(parsed.data.endsAt ?? null);
  if (startsAt === undefined || endsAt === undefined) {
    return res.status(400).json({ error: 'Invalid start or end date.' });
  }
  if (startsAt && endsAt && endsAt <= startsAt) {
    return res.status(400).json({ error: 'End time must be after the start time.' });
  }

  const ad = await prisma.advertisement.create({
    data: {
      name: parsed.data.name,
      advertiser: parsed.data.advertiser,
      imageUrl: parsed.data.imageUrl,
      headline: parsed.data.headline,
      description: parsed.data.description,
      destinationUrl: parsed.data.destinationUrl,
      placement: parsed.data.placement,
      status: parsed.data.status,
      priority: parsed.data.priority,
      startsAt,
      endsAt,
    },
  });
  if (req.userId) {
    await recordAdminAudit({
      actorId: req.userId,
      action: 'create',
      entityType: 'advertisement',
      entityId: ad.id,
      summary: `Created ad "${ad.name}" (${ad.placement}/${ad.status})`,
    });
  }
  return res.status(201).json({ ad: serializeAd(ad) });
});

adminRouter.patch('/:id', async (req: AuthedRequest, res) => {
  const parsed = adBody.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid advertisement update.' });

  const existing = await prisma.advertisement.findUnique({
    where: { id: paramId(req.params.id) },
  });
  if (!existing) return res.status(404).json({ error: 'Advertisement not found.' });

  const startsAt =
    parsed.data.startsAt === undefined
      ? undefined
      : parseOptionalDate(parsed.data.startsAt);
  const endsAt =
    parsed.data.endsAt === undefined ? undefined : parseOptionalDate(parsed.data.endsAt);
  if (startsAt === undefined && parsed.data.startsAt !== undefined) {
    return res.status(400).json({ error: 'Invalid start date.' });
  }
  if (endsAt === undefined && parsed.data.endsAt !== undefined) {
    return res.status(400).json({ error: 'Invalid end date.' });
  }

  const nextStarts = startsAt === undefined ? existing.startsAt : startsAt;
  const nextEnds = endsAt === undefined ? existing.endsAt : endsAt;
  if (nextStarts && nextEnds && nextEnds <= nextStarts) {
    return res.status(400).json({ error: 'End time must be after the start time.' });
  }

  const ad = await prisma.advertisement.update({
    where: { id: existing.id },
    data: {
      name: parsed.data.name,
      advertiser: parsed.data.advertiser,
      imageUrl: parsed.data.imageUrl,
      headline: parsed.data.headline,
      description: parsed.data.description,
      destinationUrl: parsed.data.destinationUrl,
      placement: parsed.data.placement,
      status: parsed.data.status,
      priority: parsed.data.priority,
      startsAt,
      endsAt,
    },
  });
  if (req.userId) {
    const action =
      parsed.data.status === 'PAUSED'
        ? 'pause'
        : parsed.data.status === 'ACTIVE'
          ? 'publish'
          : 'edit';
    await recordAdminAudit({
      actorId: req.userId,
      action,
      entityType: 'advertisement',
      entityId: ad.id,
      summary: `Updated ad "${ad.name}"`,
      meta: { fields: Object.keys(parsed.data) },
    });
  }
  return res.json({ ad: serializeAd(ad) });
});

adminRouter.delete('/:id', async (req: AuthedRequest, res) => {
  try {
    const id = paramId(req.params.id);
    await prisma.advertisement.delete({ where: { id } });
    if (req.userId) {
      await recordAdminAudit({
        actorId: req.userId,
        action: 'delete',
        entityType: 'advertisement',
        entityId: id,
        summary: 'Deleted advertisement',
      });
    }
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'Advertisement not found.' });
  }
});

export { publicRouter as adsPublicRouter, adminRouter as adsAdminRouter };
