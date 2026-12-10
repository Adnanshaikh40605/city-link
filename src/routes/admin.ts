import { Router } from 'express';
import { z } from 'zod';
import { MatchStatus, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import {
  serializeMatchAdmin,
  serializeNews,
  serializePhoto,
  serializeTournament,
} from '../lib/serializers.js';
import { publicUser } from '../lib/auth.js';
import { parsePageLimit, pageMeta } from '../lib/pagination.js';
import {
  requireAuth,
  requireAdmin,
  type AuthedRequest,
} from '../middleware/auth.js';
import { filePublicUrl, imageUpload, videoUpload, UPLOAD_DIR } from '../lib/uploads.js';
import { extractYoutubeId } from '../lib/youtube.js';
import { syncLinkedDailyUpdate } from '../lib/daily-update-sync.js';
import { recordAdminAudit } from '../lib/audit.js';

/**
 * Phase 3 Admin APIs - all routes require an active ADMIN role.
 */
const router = Router();
router.use(requireAuth, requireAdmin);

const matchStatusSchema = z.enum(['UPCOMING', 'LIVE', 'COMPLETED', 'HIGHLIGHTS']);
const boolFromQuery = (value: unknown) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return undefined;
};

router.get('/health', (_req, res) => {
  res.json({ ok: true, scope: 'admin', phase: 3 });
});

router.get('/dashboard', async (_req, res) => {
  const [
    totalTournaments,
    upcomingMatches,
    liveMatches,
    completedMatches,
    publishedNews,
    totalUsers,
  ] = await Promise.all([
    prisma.tournament.count(),
    prisma.match.count({ where: { status: 'UPCOMING' } }),
    prisma.match.count({ where: { status: 'LIVE' } }),
    prisma.match.count({ where: { status: 'COMPLETED' } }),
    prisma.news.count({ where: { published: true } }),
    prisma.user.count(),
  ]);

  return res.json({
    totals: {
      tournaments: totalTournaments,
      upcomingMatches,
      liveMatches,
      completedMatches,
      publishedNews,
      users: totalUsers,
    },
  });
});

router.get('/analytics', async (req, res) => {
  const now = new Date();
  const range =
    typeof req.query.range === 'string' ? req.query.range.trim().toLowerCase() : '30d';
  const customFrom =
    typeof req.query.from === 'string' ? Date.parse(req.query.from) : NaN;
  const customTo =
    typeof req.query.to === 'string' ? Date.parse(req.query.to) : NaN;

  let from: Date;
  let to: Date = now;
  if (range === 'today') {
    from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  } else if (range === '7d') {
    from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  } else if (range === '28d') {
    from = new Date(now.getTime() - 28 * 24 * 60 * 60 * 1000);
  } else if (
    range === 'custom' &&
    Number.isFinite(customFrom) &&
    Number.isFinite(customTo)
  ) {
    from = new Date(customFrom);
    to = new Date(customTo);
  } else {
    from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  }

  const day1 = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
  const day7 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const day30 = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const category =
    typeof req.query.category === 'string' && req.query.category.trim()
      ? req.query.category.trim().toUpperCase()
      : undefined;

  const [
    totalUsers,
    users7,
    users30,
    showViewsAgg,
    adAgg,
    dailyUpdatesPublished,
    publishedShows,
    publishedNews,
    dauRows,
    wauRows,
    mauRows,
    eventGroups,
    rangeEvents,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { createdAt: { gte: day7 } } }),
    prisma.user.count({ where: { createdAt: { gte: day30 } } }),
    prisma.show.aggregate({ _sum: { views: true } }),
    prisma.advertisement.aggregate({
      _sum: { impressions: true, clicks: true },
    }),
    prisma.dailyUpdate.count({ where: { published: true } }),
    prisma.show.count({ where: { published: true } }),
    prisma.news.count({ where: { published: true } }),
    prisma.analyticsEvent.findMany({
      where: { createdAt: { gte: day1 }, userId: { not: null } },
      distinct: ['userId'],
      select: { userId: true },
    }),
    prisma.analyticsEvent.findMany({
      where: { createdAt: { gte: day7 }, userId: { not: null } },
      distinct: ['userId'],
      select: { userId: true },
    }),
    prisma.analyticsEvent.findMany({
      where: { createdAt: { gte: day30 }, userId: { not: null } },
      distinct: ['userId'],
      select: { userId: true },
    }),
    prisma.analyticsEvent.groupBy({
      by: ['name'],
      where: { createdAt: { gte: from, lte: to } },
      _count: { _all: true },
      orderBy: { _count: { name: 'desc' } },
      take: 30,
    }),
    prisma.analyticsEvent.count({
      where: { createdAt: { gte: from, lte: to } },
    }),
  ]);

  const topShows = await prisma.show.findMany({
    where: {
      published: true,
      ...(category ? { category: category as never } : {}),
    },
    orderBy: { views: 'desc' },
    take: 10,
    select: {
      id: true,
      title: true,
      category: true,
      views: true,
      youtubeViews: true,
    },
  });

  const impressions = adAgg._sum.impressions ?? 0;
  const clicks = adAgg._sum.clicks ?? 0;
  const eventMap = Object.fromEntries(
    eventGroups.map((row) => [row.name, row._count._all]),
  );

  return res.json({
    generatedAt: now.toISOString(),
    timezone: 'UTC',
    reportingDelay: 'Near real-time for API events; Firebase/GA4 not connected.',
    source: 'city-link-api database + AnalyticsEvent table (not Firebase/GA4)',
    range: {
      key: range === 'custom' ? 'custom' : range === 'today' || range === '7d' || range === '28d' ? range : '30d',
      from: from.toISOString(),
      to: to.toISOString(),
    },
    geography: {
      available: false,
      note:
        'Country/state/city aggregates are unavailable. Precise device location is not collected for analytics.',
    },
    definitions: {
      registeredUsers: 'All User rows in the database.',
      newRegistrations7d: 'Users with createdAt in the last 7 days.',
      newRegistrations30d: 'Users with createdAt in the last 30 days.',
      dau: 'Distinct authenticated userIds with any AnalyticsEvent in the last 24 hours.',
      wau: 'Distinct authenticated userIds with any AnalyticsEvent in the last 7 days.',
      mau: 'Distinct authenticated userIds with any AnalyticsEvent in the last 30 days.',
      contentViews: 'Sum of Show.views (in-app recorded starts). YouTube counts shown separately when present.',
      adCtr: 'clicks / impressions when impressions > 0.',
      sessions: 'Approximate distinct sessionId values in the selected range when present on events.',
    },
    totals: {
      registeredUsers: totalUsers,
      newRegistrations7d: users7,
      newRegistrations30d: users30,
      dau: dauRows.length,
      wau: wauRows.length,
      mau: mauRows.length,
      eventsInRange: rangeEvents,
      contentViews: showViewsAgg._sum.views ?? 0,
      publishedShows,
      publishedNews,
      publishedDailyUpdates: dailyUpdatesPublished,
      adImpressions: impressions,
      adClicks: clicks,
      adCtr: impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0,
      videoStarts: eventMap.video_start ?? 0,
      dailyUpdateOpens: eventMap.daily_update_open ?? 0,
      shares: eventMap.share ?? 0,
      appOpens: eventMap.app_open ?? 0,
      logins: eventMap.login ?? 0,
      signUps: eventMap.sign_up ?? 0,
    },
    events: eventGroups.map((row) => ({
      name: row.name,
      count: row._count._all,
    })),
    topContent: topShows.map((row) => ({
      id: row.id,
      title: row.title,
      category: row.category,
      views: row.views,
      youtubeViews: row.youtubeViews,
    })),
  });
});

// ??? Tournaments ?????????????????????????????????????????????????????????????

router.get('/tournaments', async (req, res) => {
  const { page, limit, skip } = parsePageLimit(req.query as Record<string, unknown>);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const published = boolFromQuery(req.query.published);
  const featured = boolFromQuery(req.query.featured);

  const where: Prisma.TournamentWhereInput = {
    ...(published === undefined ? {} : { published }),
    ...(featured === undefined ? {} : { featured }),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.tournament.count({ where }),
    prisma.tournament.findMany({
      where,
      orderBy: { startDate: 'desc' },
      skip,
      take: limit,
      include: { _count: { select: { matches: true } } },
    }),
  ]);

  return res.json({
    data: rows.map((t) => ({
      ...serializeTournament(t),
      matchCount: t._count.matches,
    })),
    ...pageMeta(total, page, limit),
  });
});

router.get('/tournaments/:id', async (req, res) => {
  const t = await prisma.tournament.findUnique({
    where: { id: String(req.params.id) },
    include: {
      matches: {
        orderBy: { startAt: 'desc' },
        include: { photos: true, tournament: true },
      },
    },
  });
  if (!t) return res.status(404).json({ error: 'Tournament not found.' });
  return res.json({
    tournament: {
      ...serializeTournament(t),
      matches: t.matches.map((m) =>
        serializeMatchAdmin(m),
      ),
    },
  });
});

router.post('/tournaments', async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2),
    description: z.string().optional().default(''),
    thumbnail: z.string().optional().default(''),
    startDate: z.string().datetime(),
    endDate: z.string().datetime(),
    featured: z.boolean().optional().default(false),
    dailyUpdate: z.boolean().optional().default(false),
    published: z.boolean().optional().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid tournament payload.' });
  }
  const t = await prisma.tournament.create({
    data: {
      ...parsed.data,
      startDate: new Date(parsed.data.startDate),
      endDate: new Date(parsed.data.endDate),
    },
  });
  await syncLinkedDailyUpdate({
    sourceType: 'TOURNAMENT',
    sourceId: t.id,
    enabled: t.dailyUpdate && t.published,
    title: t.name,
    description: t.description,
    thumbnail: t.thumbnail,
    contentType: 'IMAGE',
    published: t.published,
  });
  await recordAdminAudit({
    actorId: req.userId!,
    action: 'create',
    entityType: 'tournament',
    entityId: t.id,
    summary: `Created tournament "${t.name}"`,
    meta: { dailyUpdate: t.dailyUpdate, published: t.published },
  });
  return res.status(201).json({ tournament: serializeTournament(t) });
});

router.patch('/tournaments/:id', async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).optional(),
    description: z.string().optional(),
    thumbnail: z.string().optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
    featured: z.boolean().optional(),
    dailyUpdate: z.boolean().optional(),
    published: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid tournament update.' });
  }
  try {
    const t = await prisma.tournament.update({
      where: { id: String(req.params.id) },
      data: {
        ...parsed.data,
        startDate: parsed.data.startDate
          ? new Date(parsed.data.startDate)
          : undefined,
        endDate: parsed.data.endDate ? new Date(parsed.data.endDate) : undefined,
      },
    });
    await syncLinkedDailyUpdate({
      sourceType: 'TOURNAMENT',
      sourceId: t.id,
      enabled: t.dailyUpdate && t.published,
      title: t.name,
      description: t.description,
      thumbnail: t.thumbnail,
      contentType: 'IMAGE',
      published: t.published,
    });
    await recordAdminAudit({
      actorId: req.userId!,
      action:
        parsed.data.published === false
          ? 'unpublish'
          : parsed.data.dailyUpdate === false
            ? 'remove_from_updates'
            : 'edit',
      entityType: 'tournament',
      entityId: t.id,
      summary: `Updated tournament "${t.name}"`,
      meta: { fields: Object.keys(parsed.data) },
    });
    return res.json({ tournament: serializeTournament(t) });
  } catch {
    return res.status(404).json({ error: 'Tournament not found.' });
  }
});

router.delete('/tournaments/:id', async (req: AuthedRequest, res) => {
  try {
    const id = String(req.params.id);
    await syncLinkedDailyUpdate({
      sourceType: 'TOURNAMENT',
      sourceId: id,
      enabled: false,
      title: '',
    });
    await prisma.tournament.delete({ where: { id } });
    await recordAdminAudit({
      actorId: req.userId!,
      action: 'delete',
      entityType: 'tournament',
      entityId: id,
      summary: 'Deleted tournament',
    });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'Tournament not found.' });
  }
});

// ??? Matches ?????????????????????????????????????????????????????????????????

router.get('/matches', async (req, res) => {
  const { page, limit, skip } = parsePageLimit(req.query as Record<string, unknown>);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const published = boolFromQuery(req.query.published);
  const featured = boolFromQuery(req.query.featured);
  const tournamentId =
    typeof req.query.tournamentId === 'string' ? req.query.tournamentId : undefined;
  const statusRaw =
    typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
  const status = matchStatusSchema.safeParse(statusRaw);

  const where: Prisma.MatchWhereInput = {
    ...(published === undefined ? {} : { published }),
    ...(featured === undefined ? {} : { featured }),
    ...(tournamentId ? { tournamentId } : {}),
    ...(status.success ? { status: status.data } : {}),
    ...(q
      ? {
          OR: [
            { teamA: { contains: q, mode: 'insensitive' } },
            { teamB: { contains: q, mode: 'insensitive' } },
            { venue: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.match.count({ where }),
    prisma.match.findMany({
      where,
      orderBy: { startAt: 'desc' },
      skip,
      take: limit,
      include: {
        tournament: true,
        photos: true,
        _count: { select: { photos: true } },
      },
    }),
  ]);

  return res.json({
    data: rows.map((m) => ({
      ...serializeMatchAdmin(m),
      photoCount: m._count.photos,
    })),
    ...pageMeta(total, page, limit),
  });
});

router.get('/matches/:id', async (req, res) => {
  const m = await prisma.match.findUnique({
    where: { id: String(req.params.id) },
    include: { tournament: true, photos: { orderBy: { sortOrder: 'asc' } } },
  });
  if (!m) return res.status(404).json({ error: 'Match not found.' });
  return res.json({
    match: serializeMatchAdmin(m),
  });
});

router.post('/matches', async (req, res) => {
  const schema = z.object({
    tournamentId: z.string().min(1),
    teamA: z.string().min(1),
    teamB: z.string().min(1),
    startAt: z.string().datetime(),
    venue: z.string().optional().default(''),
    thumbnail: z.string().optional().default(''),
    description: z.string().optional().default(''),
    status: matchStatusSchema.optional().default('UPCOMING'),
    videoSource: z.enum(['YOUTUBE', 'UPLOAD']).optional().default('YOUTUBE'),
    youtubeVideoId: z.string().nullable().optional(),
    videoFileUrl: z.string().nullable().optional(),
    featured: z.boolean().optional().default(false),
    dailyUpdate: z.boolean().optional().default(false),
    published: z.boolean().optional().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid match payload.' });
  }
  const tournament = await prisma.tournament.findUnique({
    where: { id: parsed.data.tournamentId },
  });
  if (!tournament) {
    return res.status(400).json({ error: 'Tournament not found.' });
  }
  const m = await prisma.match.create({
    data: {
      ...parsed.data,
      youtubeVideoId: extractYoutubeId(parsed.data.youtubeVideoId),
      startAt: new Date(parsed.data.startAt),
      status: parsed.data.status as MatchStatus,
    },
    include: { tournament: true, photos: true },
  });
  await syncLinkedDailyUpdate({
    sourceType: 'MATCH',
    sourceId: m.id,
    enabled: m.dailyUpdate && m.published,
    title: `${m.teamA} vs ${m.teamB}`,
    description: m.description,
    thumbnail: m.thumbnail,
    youtubeVideoId: m.youtubeVideoId,
    videoFileUrl: m.videoFileUrl,
    videoSource: m.videoSource,
    published: m.published,
  });
  return res.status(201).json({
    match: serializeMatchAdmin(m),
  });
});

router.patch('/matches/:id', async (req, res) => {
  const schema = z.object({
    teamA: z.string().min(1).optional(),
    teamB: z.string().min(1).optional(),
    startAt: z.string().datetime().optional(),
    venue: z.string().optional(),
    thumbnail: z.string().optional(),
    description: z.string().optional(),
    status: matchStatusSchema.optional(),
    videoSource: z.enum(['YOUTUBE', 'UPLOAD']).optional(),
    youtubeVideoId: z.string().nullable().optional(),
    videoFileUrl: z.string().nullable().optional(),
    featured: z.boolean().optional(),
    dailyUpdate: z.boolean().optional(),
    published: z.boolean().optional(),
    tournamentId: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid match update.' });
  }
  if (parsed.data.tournamentId) {
    const tournament = await prisma.tournament.findUnique({
      where: { id: parsed.data.tournamentId },
    });
    if (!tournament) {
      return res.status(400).json({ error: 'Tournament not found.' });
    }
  }
  try {
    const m = await prisma.match.update({
      where: { id: String(req.params.id) },
      data: {
        ...parsed.data,
        youtubeVideoId:
          parsed.data.youtubeVideoId === undefined
            ? undefined
            : extractYoutubeId(parsed.data.youtubeVideoId),
        startAt: parsed.data.startAt ? new Date(parsed.data.startAt) : undefined,
        status: parsed.data.status as MatchStatus | undefined,
      },
      include: { tournament: true, photos: true },
    });
    await syncLinkedDailyUpdate({
      sourceType: 'MATCH',
      sourceId: m.id,
      enabled: m.dailyUpdate && m.published,
      title: `${m.teamA} vs ${m.teamB}`,
      description: m.description,
      thumbnail: m.thumbnail,
      youtubeVideoId: m.youtubeVideoId,
      videoFileUrl: m.videoFileUrl,
      videoSource: m.videoSource,
      published: m.published,
    });
    return res.json({
      match: serializeMatchAdmin(m),
    });
  } catch {
    return res.status(404).json({ error: 'Match not found.' });
  }
});

router.delete('/matches/:id', async (req, res) => {
  await syncLinkedDailyUpdate({
    sourceType: 'MATCH',
    sourceId: String(req.params.id),
    enabled: false,
    title: 'deleted',
  }).catch(() => undefined);
  try {
    await prisma.match.delete({ where: { id: String(req.params.id) } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'Match not found.' });
  }
});

// ??? Photos ??????????????????????????????????????????????????????????????????

router.get('/photos', async (req, res) => {
  const { page, limit, skip } = parsePageLimit(req.query as Record<string, unknown>);
  const matchId =
    typeof req.query.matchId === 'string' ? req.query.matchId : undefined;
  const published = boolFromQuery(req.query.published);

  const where: Prisma.PhotoWhereInput = {
    ...(matchId ? { matchId } : {}),
    ...(published === undefined ? {} : { published }),
  };

  const [total, rows] = await Promise.all([
    prisma.photo.count({ where }),
    prisma.photo.findMany({
      where,
      orderBy: [{ matchId: 'asc' }, { sortOrder: 'asc' }],
      skip,
      take: limit,
      include: {
        match: { select: { id: true, teamA: true, teamB: true, status: true } },
      },
    }),
  ]);

  return res.json({
    data: rows.map((p) => ({
      ...serializePhoto(p),
      matchTitle: `${p.match.teamA} vs ${p.match.teamB}`,
      matchStatus: p.match.status,
    })),
    ...pageMeta(total, page, limit),
  });
});

router.post('/matches/:id/photos', async (req, res) => {
  const schema = z.object({
    imageUrl: z.string().url(),
    caption: z.string().nullable().optional(),
    sortOrder: z.number().int().optional().default(0),
    published: z.boolean().optional().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid photo payload.' });
  }
  const match = await prisma.match.findUnique({ where: { id: String(req.params.id) } });
  if (!match) {
    return res.status(404).json({ error: 'Match not found.' });
  }
  const photo = await prisma.photo.create({
    data: { matchId: match.id, ...parsed.data },
  });
  return res.status(201).json({ photo: serializePhoto(photo) });
});

router.patch('/photos/:id', async (req, res) => {
  const schema = z.object({
    imageUrl: z.string().url().optional(),
    caption: z.string().nullable().optional(),
    sortOrder: z.number().int().optional(),
    published: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid photo update.' });
  }
  try {
    const photo = await prisma.photo.update({
      where: { id: String(req.params.id) },
      data: parsed.data,
    });
    return res.json({ photo: serializePhoto(photo) });
  } catch {
    return res.status(404).json({ error: 'Photo not found.' });
  }
});

router.delete('/photos/:id', async (req, res) => {
  try {
    await prisma.photo.delete({ where: { id: String(req.params.id) } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'Photo not found.' });
  }
});

// ??? News ????????????????????????????????????????????????????????????????????

router.get('/news', async (req, res) => {
  const { page, limit, skip } = parsePageLimit(req.query as Record<string, unknown>);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const published = boolFromQuery(req.query.published);
  const featured = boolFromQuery(req.query.featured);

  const where: Prisma.NewsWhereInput = {
    ...(published === undefined ? {} : { published }),
    ...(featured === undefined ? {} : { featured }),
    ...(q
      ? {
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.news.count({ where }),
    prisma.news.findMany({
      where,
      orderBy: { publishedAt: 'desc' },
      skip,
      take: limit,
    }),
  ]);

  return res.json({
    data: rows.map(serializeNews),
    ...pageMeta(total, page, limit),
  });
});

router.get('/news/:id', async (req, res) => {
  const item = await prisma.news.findUnique({ where: { id: String(req.params.id) } });
  if (!item) return res.status(404).json({ error: 'News not found.' });
  return res.json({ news: serializeNews(item) });
});

router.post('/news', async (req, res) => {
  const schema = z.object({
    title: z.string().min(2),
    description: z.string().optional().default(''),
    contentType: z.enum(['IMAGE', 'VIDEO']).optional().default('IMAGE'),
    videoSource: z.enum(['YOUTUBE', 'UPLOAD']).optional().default('YOUTUBE'),
    thumbnail: z.string().optional().default(''),
    youtubeVideoId: z.string().nullable().optional(),
    videoFileUrl: z.string().nullable().optional(),
    publishedAt: z.string().datetime().optional(),
    featured: z.boolean().optional().default(false),
    dailyUpdate: z.boolean().optional().default(false),
    published: z.boolean().optional().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid news payload.' });
  }
  const item = await prisma.news.create({
    data: {
      ...parsed.data,
      youtubeVideoId: extractYoutubeId(parsed.data.youtubeVideoId),
      publishedAt: parsed.data.publishedAt
        ? new Date(parsed.data.publishedAt)
        : new Date(),
    },
  });
  await syncLinkedDailyUpdate({
    sourceType: 'NEWS',
    sourceId: item.id,
    enabled: item.dailyUpdate && item.published,
    title: item.title,
    description: item.description,
    thumbnail: item.thumbnail,
    youtubeVideoId: item.youtubeVideoId,
    videoFileUrl: item.videoFileUrl,
    videoSource: item.videoSource,
    contentType: item.contentType,
    published: item.published,
  });
  return res.status(201).json({ news: serializeNews(item) });
});

router.patch('/news/:id', async (req, res) => {
  const schema = z.object({
    title: z.string().min(2).optional(),
    description: z.string().optional(),
    contentType: z.enum(['IMAGE', 'VIDEO']).optional(),
    videoSource: z.enum(['YOUTUBE', 'UPLOAD']).optional(),
    thumbnail: z.string().optional(),
    youtubeVideoId: z.string().nullable().optional(),
    videoFileUrl: z.string().nullable().optional(),
    publishedAt: z.string().datetime().optional(),
    featured: z.boolean().optional(),
    dailyUpdate: z.boolean().optional(),
    published: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid news update.' });
  }
  try {
    const item = await prisma.news.update({
      where: { id: String(req.params.id) },
      data: {
        ...parsed.data,
        youtubeVideoId:
          parsed.data.youtubeVideoId === undefined
            ? undefined
            : extractYoutubeId(parsed.data.youtubeVideoId),
        publishedAt: parsed.data.publishedAt
          ? new Date(parsed.data.publishedAt)
          : undefined,
      },
    });
    await syncLinkedDailyUpdate({
      sourceType: 'NEWS',
      sourceId: item.id,
      enabled: item.dailyUpdate && item.published,
      title: item.title,
      description: item.description,
      thumbnail: item.thumbnail,
      youtubeVideoId: item.youtubeVideoId,
      videoFileUrl: item.videoFileUrl,
      videoSource: item.videoSource,
      contentType: item.contentType,
      published: item.published,
    });
    return res.json({ news: serializeNews(item) });
  } catch {
    return res.status(404).json({ error: 'News not found.' });
  }
});

router.delete('/news/:id', async (req, res) => {
  try {
    await syncLinkedDailyUpdate({
      sourceType: 'NEWS',
      sourceId: String(req.params.id),
      enabled: false,
      title: 'deleted',
    });
    await prisma.news.delete({ where: { id: String(req.params.id) } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'News not found.' });
  }
});

// ??? Users ???????????????????????????????????????????????????????????????????

function adminUserSummary(user: {
  id: string;
  name: string;
  nickname: string | null;
  username: string | null;
  bio: string;
  profileImage: string | null;
  isPublic: boolean;
  role: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  _count?: { followers: number; following: number };
}) {
  return {
    id: user.id,
    name: user.name,
    nickname: user.nickname || user.name,
    displayName: user.nickname || user.name,
    username: user.username,
    bio: user.bio,
    profileImage: user.profileImage,
    photoUrl: user.profileImage,
    isPublic: user.isPublic !== false,
    role: user.role,
    status: user.status,
    followers: user._count?.followers ?? 0,
    following: user._count?.following ?? 0,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

router.get('/users', async (req, res) => {
  const { page, limit, skip } = parsePageLimit(req.query as Record<string, unknown>);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const status =
    typeof req.query.status === 'string' && req.query.status
      ? req.query.status
      : undefined;
  const role =
    typeof req.query.role === 'string' &&
    (req.query.role === 'USER' || req.query.role === 'ADMIN')
      ? req.query.role
      : undefined;

  const where: Prisma.UserWhereInput = {
    ...(status ? { status } : {}),
    ...(role ? { role } : {}),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { nickname: { contains: q, mode: 'insensitive' } },
            { username: { contains: q, mode: 'insensitive' } },
            // Admin-only lookup by email/phone is allowed for support, but
            // responses never include those fields.
            { email: { contains: q, mode: 'insensitive' } },
            { phone: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      include: {
        _count: { select: { followers: true, following: true } },
      },
    }),
  ]);

  return res.json({
    data: rows.map(adminUserSummary),
    ...pageMeta(total, page, limit),
  });
});

router.get('/users/:id', async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: String(req.params.id) },
    include: {
      _count: { select: { followers: true, following: true } },
    },
  });
  if (!user) return res.status(404).json({ error: 'User not found.' });
  const watchCount = await prisma.watchHistory.count({
    where: { userId: user.id },
  });
  return res.json({
    user: {
      ...adminUserSummary(user),
      watchHistoryCount: watchCount,
    },
  });
});

/** Diagnose why a user may be missing from app search / profile navigation. */
router.get('/users/:id/diagnostics', async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: String(req.params.id) },
    select: {
      id: true,
      name: true,
      nickname: true,
      username: true,
      status: true,
      isPublic: true,
      role: true,
      createdAt: true,
      profileImage: true,
    },
  });
  if (!user) {
    return res.status(404).json({
      error: 'User not found.',
      reason: 'missing',
      diagnostics: {
        inDatabase: false,
        searchableInApp: false,
        profileReachable: false,
        notes: ['No User row exists for this id.'],
      },
    });
  }

  const notes: string[] = [];
  const active = user.status === 'active';
  if (!active) notes.push(`Account status is "${user.status}" — app search only returns active users.`);
  if (!user.username) notes.push('Username is empty — exact @handle search will not match.');
  if (!user.isPublic) notes.push('Profile is private — other users may be blocked from viewing details.');
  if (!user.profileImage) notes.push('No profile photo uploaded — app shows default avatar.');
  if (active) notes.push('Active accounts are included in GET /users/search for username/name/nickname.');

  return res.json({
    user: {
      id: user.id,
      name: user.name,
      nickname: user.nickname || user.name,
      username: user.username,
      status: user.status,
      isPublic: user.isPublic,
      role: user.role,
      createdAt: user.createdAt.toISOString(),
      hasPhoto: Boolean(user.profileImage),
    },
    diagnostics: {
      inDatabase: true,
      searchableInApp: active,
      profileReachable: active,
      notes,
    },
  });
});

router.patch('/users/:id', async (req: AuthedRequest, res) => {
  const schema = z.object({
    status: z.enum(['active', 'disabled']).optional(),
    role: z.enum(['USER', 'ADMIN']).optional(),
    name: z.string().min(1).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid user update.' });
  }

  const userId = String(req.params.id);
  const existing = await prisma.user.findUnique({ where: { id: userId } });
  if (!existing) return res.status(404).json({ error: 'User not found.' });

  // Prevent locking yourself out of the only admin account via this endpoint.
  if (
    req.userId === existing.id &&
    ((parsed.data.role && parsed.data.role !== 'ADMIN') ||
      parsed.data.status === 'disabled')
  ) {
    return res.status(400).json({
      error: 'You cannot disable your own admin account or remove your admin role.',
    });
  }

  const user = await prisma.user.update({
    where: { id: existing.id },
    data: parsed.data,
  });
  await recordAdminAudit({
    actorId: req.userId!,
    action: parsed.data.status
      ? parsed.data.status === 'disabled'
        ? 'suspend'
        : 'restore'
      : 'edit',
    entityType: 'user',
    entityId: user.id,
    summary: `Updated user ${user.username || user.id}`,
    meta: { fields: Object.keys(parsed.data) },
  });
  return res.json({
    user: adminUserSummary({
      ...user,
      _count: { followers: 0, following: 0 },
    }),
  });
});

router.get('/audit-logs', async (req, res) => {
  const { page, limit, skip } = parsePageLimit(req.query as Record<string, unknown>);
  const [total, rows] = await Promise.all([
    prisma.adminAuditLog.count(),
    prisma.adminAuditLog.findMany({
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
  ]);
  return res.json({
    data: rows.map((row) => ({
      id: row.id,
      actorId: row.actorId,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      summary: row.summary,
      createdAt: row.createdAt.toISOString(),
    })),
    ...pageMeta(total, page, limit),
  });
});

router.get('/storage', async (_req, res) => {
  return res.json({
    uploadDir: UPLOAD_DIR,
    note:
      'Set UPLOAD_DIR to a mounted volume (e.g. /data/uploads on Railway) so media survives redeploys. Database backups: scripts/backup-db.sh',
  });
});

// ??? Uploads ?????????????????????????????????????????????????????????????????

const showCategory = z.enum(['EVENTS', 'PODCAST', 'FILMS', 'EDUCATION']);
const videoSource = z.enum(['YOUTUBE', 'UPLOAD']);

function serializeShow(row: {
  id: string;
  title: string;
  description: string;
  category: string;
  collectionId: string | null;
  videoSource: string;
  youtubeVideoId: string | null;
  videoFileUrl: string | null;
  thumbnail: string;
  duration: string;
  views: number;
  featured: boolean;
  dailyUpdate: boolean;
  published: boolean;
  publishedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    collectionId: row.collectionId,
    videoSource: row.videoSource,
    youtubeVideoId: row.youtubeVideoId,
    youtubeId: row.youtubeVideoId,
    videoFileUrl: row.videoFileUrl,
    thumbnail: row.thumbnail,
    thumbnailUrl: row.thumbnail,
    duration: row.duration,
    views: row.views,
    featured: row.featured,
    dailyUpdate: row.dailyUpdate,
    published: row.published,
    publishedAt: row.publishedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

router.get('/shows', async (req, res) => {
  const { page, limit, skip } = parsePageLimit(req.query as Record<string, unknown>);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const category =
    typeof req.query.category === 'string' ? req.query.category : undefined;
  const published = boolFromQuery(req.query.published);
  const where: Prisma.ShowWhereInput = {
    ...(published === undefined ? {} : { published }),
    ...(category && showCategory.safeParse(category).success
      ? { category: category as Prisma.ShowWhereInput['category'] }
      : {}),
    ...(q
      ? {
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.show.count({ where }),
    prisma.show.findMany({
      where,
      orderBy: { publishedAt: 'desc' },
      skip,
      take: limit,
    }),
  ]);
  return res.json({
    data: rows.map(serializeShow),
    ...pageMeta(total, page, limit),
  });
});

router.post('/shows', async (req, res) => {
  const schema = z.object({
    title: z.string().min(2),
    description: z.string().optional().default(''),
    category: showCategory.optional().default('EVENTS'),
    videoSource: videoSource.optional().default('YOUTUBE'),
    youtubeVideoId: z.string().nullable().optional(),
    videoFileUrl: z.string().nullable().optional(),
    thumbnail: z.string().optional().default(''),
    collectionId: z.string().nullable().optional(),
    duration: z.string().optional().default(''),
    views: z.number().int().nonnegative().optional().default(0),
    featured: z.boolean().optional().default(false),
    dailyUpdate: z.boolean().optional().default(false),
    published: z.boolean().optional().default(false),
    publishedAt: z.string().datetime().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid video payload.' });
  }
  const row = await prisma.show.create({
    data: {
      ...parsed.data,
      youtubeVideoId: extractYoutubeId(parsed.data.youtubeVideoId),
      publishedAt: parsed.data.publishedAt
        ? new Date(parsed.data.publishedAt)
        : new Date(),
    },
  });
  await syncLinkedDailyUpdate({
    sourceType: 'SHOW',
    sourceId: row.id,
    enabled: row.dailyUpdate && row.published,
    title: row.title,
    description: row.description,
    thumbnail: row.thumbnail,
    youtubeVideoId: row.youtubeVideoId,
    videoFileUrl: row.videoFileUrl,
    videoSource: row.videoSource,
    published: row.published,
  });
  return res.status(201).json({ show: serializeShow(row) });
});

router.patch('/shows/:id', async (req, res) => {
  const schema = z.object({
    title: z.string().min(2).optional(),
    description: z.string().optional(),
    category: showCategory.optional(),
    videoSource: videoSource.optional(),
    youtubeVideoId: z.string().nullable().optional(),
    videoFileUrl: z.string().nullable().optional(),
    thumbnail: z.string().optional(),
    collectionId: z.string().nullable().optional(),
    duration: z.string().optional(),
    views: z.number().int().nonnegative().optional(),
    featured: z.boolean().optional(),
    dailyUpdate: z.boolean().optional(),
    published: z.boolean().optional(),
    publishedAt: z.string().datetime().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid video update.' });
  }
  try {
    const row = await prisma.show.update({
      where: { id: String(req.params.id) },
      data: {
        ...parsed.data,
        youtubeVideoId:
          parsed.data.youtubeVideoId === undefined
            ? undefined
            : extractYoutubeId(parsed.data.youtubeVideoId),
        publishedAt: parsed.data.publishedAt
          ? new Date(parsed.data.publishedAt)
          : undefined,
      },
    });
    await syncLinkedDailyUpdate({
      sourceType: 'SHOW',
      sourceId: row.id,
      enabled: row.dailyUpdate && row.published,
      title: row.title,
      description: row.description,
      thumbnail: row.thumbnail,
      youtubeVideoId: row.youtubeVideoId,
      videoFileUrl: row.videoFileUrl,
      videoSource: row.videoSource,
      published: row.published,
    });
    return res.json({ show: serializeShow(row) });
  } catch {
    return res.status(404).json({ error: 'Video not found.' });
  }
});

const collectionBody = z.object({
  title: z.string().trim().min(2).max(120),
  description: z.string().optional().default(''),
  thumbnail: z.string().optional().default(''),
  category: showCategory,
  published: z.boolean().optional().default(false),
  featured: z.boolean().optional().default(false),
});

function serializeCollection(row: {
  id: string;
  title: string;
  description: string;
  thumbnail: string;
  category: string;
  published: boolean;
  featured: boolean;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    thumbnail: row.thumbnail,
    category: row.category,
    published: row.published,
    featured: row.featured,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

router.get('/collections', async (req, res) => {
  const category =
    typeof req.query.category === 'string' ? req.query.category : undefined;
  const rows = await prisma.collection.findMany({
    where:
      category && showCategory.safeParse(category).success
        ? { category: category as Prisma.CollectionWhereInput['category'] }
        : undefined,
    orderBy: { updatedAt: 'desc' },
    include: { _count: { select: { shows: true } } },
  });
  return res.json({
    data: rows.map((row) => ({
      ...serializeCollection(row),
      videoCount: row._count.shows,
    })),
  });
});

router.post('/collections', async (req, res) => {
  const parsed = collectionBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid collection.' });
  }
  const row = await prisma.collection.create({ data: parsed.data });
  return res.status(201).json({ collection: serializeCollection(row) });
});

router.patch('/collections/:id', async (req, res) => {
  const parsed = z
    .object({
      title: z.string().trim().min(2).max(120).optional(),
      description: z.string().optional(),
      thumbnail: z.string().optional(),
      category: showCategory.optional(),
      published: z.boolean().optional(),
      featured: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid collection update.' });
  }
  try {
    const row = await prisma.collection.update({
      where: { id: String(req.params.id) },
      data: parsed.data,
    });
    return res.json({ collection: serializeCollection(row) });
  } catch {
    return res.status(404).json({ error: 'Collection not found.' });
  }
});

router.delete('/collections/:id', async (req, res) => {
  try {
    await prisma.collection.delete({ where: { id: String(req.params.id) } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'Collection not found.' });
  }
});

const dailyUpdateBody = z.object({
  title: z.string().trim().min(2).max(140),
  description: z.string().optional().default(''),
  contentType: z.enum(['IMAGE', 'VIDEO']),
  imageUrl: z.string().nullable().optional(),
  videoSource: videoSource.optional().default('YOUTUBE'),
  youtubeVideoId: z.string().nullable().optional(),
  videoFileUrl: z.string().nullable().optional(),
  thumbnail: z.string().optional().default(''),
  published: z.boolean().optional().default(false),
  featured: z.boolean().optional().default(false),
  sourceType: z
    .enum(['MATCH', 'NEWS', 'SHOW', 'TOURNAMENT', 'PODCAST', 'FILMS', 'EVENTS', 'EDUCATION'])
    .nullable()
    .optional(),
  sourceId: z.string().trim().min(1).nullable().optional(),
});

function serializeDailyUpdate(row: {
  id: string;
  title: string;
  description: string;
  contentType: string;
  imageUrl: string | null;
  videoSource: string;
  youtubeVideoId: string | null;
  videoFileUrl: string | null;
  thumbnail: string;
  published: boolean;
  featured: boolean;
  sourceType: string | null;
  sourceId: string | null;
  publishedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    contentType: row.contentType,
    imageUrl: row.imageUrl,
    videoSource: row.videoSource,
    youtubeVideoId: row.youtubeVideoId,
    youtubeId: row.youtubeVideoId,
    videoFileUrl: row.videoFileUrl,
    thumbnail: row.thumbnail,
    thumbnailUrl: row.thumbnail || row.imageUrl || '',
    published: row.published,
    featured: row.featured,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    publishedAt: row.publishedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

router.get('/daily-updates', async (_req, res) => {
  const rows = await prisma.dailyUpdate.findMany({
    orderBy: { publishedAt: 'desc' },
  });
  return res.json({ data: rows.map(serializeDailyUpdate) });
});

router.post('/daily-updates', async (req: AuthedRequest, res) => {
  const parsed = dailyUpdateBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid daily update.' });
  }
  const row = await prisma.dailyUpdate.create({
    data: {
      ...parsed.data,
      youtubeVideoId: extractYoutubeId(parsed.data.youtubeVideoId),
    },
  });
  await recordAdminAudit({
    actorId: req.userId!,
    action: 'create',
    entityType: 'dailyUpdate',
    entityId: row.id,
    summary: `Created daily update "${row.title}"`,
  });
  return res.status(201).json({ dailyUpdate: serializeDailyUpdate(row) });
});

router.patch('/daily-updates/:id', async (req: AuthedRequest, res) => {
  const parsed = z
    .object({
      title: z.string().trim().min(2).max(140).optional(),
      description: z.string().optional(),
      contentType: z.enum(['IMAGE', 'VIDEO']).optional(),
      imageUrl: z.string().nullable().optional(),
      videoSource: videoSource.optional(),
      youtubeVideoId: z.string().nullable().optional(),
      videoFileUrl: z.string().nullable().optional(),
      thumbnail: z.string().optional(),
      published: z.boolean().optional(),
      featured: z.boolean().optional(),
      sourceType: z
        .enum([
          'MATCH',
          'NEWS',
          'SHOW',
          'TOURNAMENT',
          'PODCAST',
          'FILMS',
          'EVENTS',
          'EDUCATION',
        ])
        .nullable()
        .optional(),
      sourceId: z.string().trim().min(1).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid daily update.' });
  }
  try {
    const row = await prisma.dailyUpdate.update({
      where: { id: String(req.params.id) },
      data: {
        ...parsed.data,
        youtubeVideoId:
          parsed.data.youtubeVideoId === undefined
            ? undefined
            : extractYoutubeId(parsed.data.youtubeVideoId),
      },
    });
    const action =
      parsed.data.published === false
        ? 'unpublish'
        : parsed.data.published === true
          ? 'publish'
          : 'edit';
    await recordAdminAudit({
      actorId: req.userId!,
      action,
      entityType: 'dailyUpdate',
      entityId: row.id,
      summary: `Updated daily update "${row.title}"`,
      meta: { fields: Object.keys(parsed.data) },
    });
    return res.json({ dailyUpdate: serializeDailyUpdate(row) });
  } catch {
    return res.status(404).json({ error: 'Daily update not found.' });
  }
});

router.delete('/daily-updates/:id', async (req: AuthedRequest, res) => {
  try {
    const id = String(req.params.id);
    await prisma.dailyUpdate.delete({ where: { id } });
    await recordAdminAudit({
      actorId: req.userId!,
      action: 'delete',
      entityType: 'dailyUpdate',
      entityId: id,
      summary: 'Deleted daily update',
    });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'Daily update not found.' });
  }
});

router.delete('/shows/:id', async (req, res) => {
  try {
    await syncLinkedDailyUpdate({
      sourceType: 'SHOW',
      sourceId: String(req.params.id),
      enabled: false,
      title: 'deleted',
    });
    await prisma.show.delete({ where: { id: String(req.params.id) } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'Video not found.' });
  }
});

async function dispatchPush(title: string, message: string) {
  const key = process.env.FCM_SERVER_KEY;
  if (!key) {
    return 'skipped_no_fcm_key';
  }
  const response = await fetch('https://fcm.googleapis.com/fcm/send', {
    method: 'POST',
    headers: {
      Authorization: `key=${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      to: '/topics/citylink',
      notification: { title, body: message },
      data: { type: 'update', title, message },
    }),
  });
  return response.ok ? 'sent' : `failed_${response.status}`;
}

router.get('/broadcasts', async (req, res) => {
  const { page, limit, skip } = parsePageLimit(req.query as Record<string, unknown>);
  const [total, rows] = await Promise.all([
    prisma.broadcast.count(),
    prisma.broadcast.findMany({
      orderBy: { publishedAt: 'desc' },
      skip,
      take: limit,
    }),
  ]);
  return res.json({
    data: rows.map((row) => ({
      id: row.id,
      title: row.title,
      message: row.message,
      published: row.published,
      publishedAt: row.publishedAt.toISOString(),
      pushStatus: row.pushStatus,
      createdAt: row.createdAt.toISOString(),
    })),
    ...pageMeta(total, page, limit),
  });
});

router.post('/broadcasts', async (req, res) => {
  const schema = z.object({
    title: z.string().min(2),
    message: z.string().min(2),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Title and message are required.' });
  }
  let pushStatus = 'pending';
  try {
    pushStatus = await dispatchPush(parsed.data.title, parsed.data.message);
  } catch {
    pushStatus = 'failed';
  }
  const row = await prisma.broadcast.create({
    data: {
      title: parsed.data.title,
      message: parsed.data.message,
      published: true,
      pushStatus,
    },
  });
  return res.status(201).json({
    broadcast: {
      id: row.id,
      title: row.title,
      message: row.message,
      published: row.published,
      publishedAt: row.publishedAt.toISOString(),
      pushStatus: row.pushStatus,
    },
  });
});

router.patch('/broadcasts/:id', async (req, res) => {
  const schema = z.object({
    title: z.string().min(2).optional(),
    message: z.string().min(2).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid update payload.' });
  }
  if (!parsed.data.title && !parsed.data.message) {
    return res.status(400).json({ error: 'Provide a title or message to update.' });
  }
  try {
    const row = await prisma.broadcast.update({
      where: { id: String(req.params.id) },
      data: {
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.message !== undefined
          ? { message: parsed.data.message }
          : {}),
      },
    });
    return res.json({
      broadcast: {
        id: row.id,
        title: row.title,
        message: row.message,
        published: row.published,
        publishedAt: row.publishedAt.toISOString(),
        pushStatus: row.pushStatus,
      },
    });
  } catch {
    return res.status(404).json({ error: 'Update not found.' });
  }
});

router.delete('/broadcasts/:id', async (req, res) => {
  try {
    await prisma.broadcast.delete({ where: { id: String(req.params.id) } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'Update not found.' });
  }
});

router.post('/uploads', (req, res) => {
  imageUpload.single('file')(req, res, (err: unknown) => {
    if (err) {
      const message =
        err instanceof Error ? err.message : 'Could not upload image.';
      return res.status(400).json({ error: message });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Choose an image file to upload.' });
    }
    const url = filePublicUrl(req, req.file.filename);
    return res.status(201).json({
      url,
      filename: req.file.filename,
      size: req.file.size,
      mimeType: req.file.mimetype,
    });
  });
});

router.post('/uploads/video', (req, res) => {
  videoUpload.single('file')(req, res, (err: unknown) => {
    if (err) {
      const message =
        err instanceof Error ? err.message : 'Could not upload video.';
      return res.status(400).json({ error: message });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Choose a video file to upload.' });
    }
    return res.status(201).json({
      url: filePublicUrl(req, req.file.filename),
      filename: req.file.filename,
      size: req.file.size,
      mimeType: req.file.mimetype,
    });
  });
});

export default router;
