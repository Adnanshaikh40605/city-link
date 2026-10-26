import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth, requireAdmin, type AuthedRequest } from '../middleware/auth.js';

const categories = z.enum(['EVENTS', 'PODCAST', 'FILMS', 'EDUCATION']);
const statuses = z.enum(['DRAFT', 'SCHEDULED', 'ACTIVE', 'CLOSED']);

function paramId(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value || '';
}

function effectiveStatus(poll: { status: string; startsAt: Date; endsAt: Date }) {
  const now = Date.now();
  if (poll.status === 'DRAFT') return 'DRAFT';
  if (poll.status === 'CLOSED' || poll.endsAt.getTime() <= now) return 'CLOSED';
  if (poll.startsAt.getTime() > now) return 'SCHEDULED';
  return 'ACTIVE';
}

async function withResults(pollId: string) {
  const poll = await prisma.poll.findUnique({
    where: { id: pollId },
    include: { options: { orderBy: { sortOrder: 'asc' } } },
  });
  if (!poll) return null;
  const grouped = await prisma.vote.groupBy({
    by: ['optionId'],
    where: { pollId },
    _count: { _all: true },
  });
  const counts = new Map(grouped.map((row) => [row.optionId, row._count._all]));
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const status = effectiveStatus(poll);
  const options = poll.options.map((option) => {
    const votes = counts.get(option.id) ?? 0;
    return {
      id: option.id,
      label: option.label,
      imageUrl: option.imageUrl,
      sortOrder: option.sortOrder,
      votes,
      percentage: total === 0 ? 0 : Math.round((votes / total) * 1000) / 10,
    };
  });
  const top = Math.max(0, ...options.map((option) => option.votes));
  const leaders = options.filter((option) => option.votes === top && top > 0);
  let winner: string | null = null;
  if (status === 'CLOSED') {
    if (total === 0) winner = 'No votes received';
    else if (leaders.length > 1) winner = 'Tie';
    else winner = leaders[0]?.label ?? null;
  }
  return {
    id: poll.id,
    question: poll.question,
    description: poll.description,
    category: poll.category,
    banner: poll.banner,
    status,
    storedStatus: poll.status,
    showResultsDuring: poll.showResultsDuring,
    startsAt: poll.startsAt.toISOString(),
    endsAt: poll.endsAt.toISOString(),
    matchId: poll.matchId,
    totalVotes: total,
    winner,
    options,
  };
}

const publicRouter = Router();

publicRouter.get('/', async (req, res) => {
  const category = typeof req.query.category === 'string' ? req.query.category.toUpperCase() : '';
  const matchId = typeof req.query.matchId === 'string' ? req.query.matchId : '';
  const latest = req.query.latest === '1';
  const rows = await prisma.poll.findMany({
    where: {
      status: { not: 'DRAFT' },
      ...(categories.safeParse(category).success ? { category: category as 'EVENTS' } : {}),
      ...(matchId ? { matchId } : { matchId: null }),
    },
    orderBy: { createdAt: 'desc' },
    take: latest ? 5 : 50,
    select: { id: true },
  });
  const data = [];
  for (const row of rows) {
    const poll = await withResults(row.id);
    if (poll) data.push(poll);
  }
  return res.json({ data });
});

publicRouter.get('/:id', async (req, res) => {
  const poll = await withResults(paramId(req.params.id));
  if (!poll || poll.storedStatus === 'DRAFT') {
    return res.status(404).json({ error: 'Poll not found.' });
  }
  return res.json({ poll });
});

publicRouter.post('/:id/vote', requireAuth, async (req: AuthedRequest, res) => {
  const parsed = z.object({ optionId: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Choose an option.' });
  const poll = await prisma.poll.findUnique({
    where: { id: paramId(req.params.id) },
    include: { options: true },
  });
  if (!poll || poll.status === 'DRAFT') return res.status(404).json({ error: 'Poll not found.' });
  if (effectiveStatus(poll) !== 'ACTIVE') {
    return res.status(400).json({ error: 'This poll is not open for voting.' });
  }
  const option = poll.options.find((item) => item.id === parsed.data.optionId);
  if (!option) return res.status(400).json({ error: 'That option is not part of this poll.' });
  try {
    await prisma.vote.create({
      data: { pollId: poll.id, optionId: option.id, userId: req.userId! },
    });
  } catch {
    return res.status(409).json({ error: 'You have already voted in this poll.' });
  }
  return res.status(201).json({ poll: await withResults(poll.id) });
});

const optionSchema = z.object({
  label: z.string().trim().min(1).max(120),
  imageUrl: z.string().optional().default(''),
});

const pollBody = z.object({
  question: z.string().trim().min(3).max(180),
  description: z.string().optional().default(''),
  category: categories,
  banner: z.string().optional().default(''),
  status: statuses.optional().default('DRAFT'),
  showResultsDuring: z.boolean().optional().default(false),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  matchId: z.string().nullable().optional(),
  options: z.array(optionSchema).min(2).max(8),
});

const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);

adminRouter.get('/', async (_req, res) => {
  const rows = await prisma.poll.findMany({ orderBy: { createdAt: 'desc' }, select: { id: true, status: true } });
  const data = [];
  for (const row of rows) {
    const poll = await withResults(row.id);
    if (poll) data.push(poll);
  }
  const summary = {
    total: data.length,
    draft: data.filter((poll) => poll.status === 'DRAFT').length,
    scheduled: data.filter((poll) => poll.status === 'SCHEDULED').length,
    active: data.filter((poll) => poll.status === 'ACTIVE').length,
    closed: data.filter((poll) => poll.status === 'CLOSED').length,
    votes: data.reduce((sum, poll) => sum + poll.totalVotes, 0),
  };
  return res.json({ summary, data });
});

adminRouter.post('/', async (req, res) => {
  const parsed = pollBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid poll.' });
  if (new Date(parsed.data.endsAt) <= new Date(parsed.data.startsAt)) {
    return res.status(400).json({ error: 'End time must be after the start time.' });
  }
  const poll = await prisma.poll.create({
    data: {
      question: parsed.data.question,
      description: parsed.data.description,
      category: parsed.data.category,
      banner: parsed.data.banner,
      status: parsed.data.status,
      showResultsDuring: parsed.data.showResultsDuring,
      startsAt: new Date(parsed.data.startsAt),
      endsAt: new Date(parsed.data.endsAt),
      matchId: parsed.data.matchId || null,
      options: {
        create: parsed.data.options.map((option, index) => ({
          label: option.label,
          imageUrl: option.imageUrl,
          sortOrder: index,
        })),
      },
    },
  });
  return res.status(201).json({ poll: await withResults(poll.id) });
});

adminRouter.patch('/:id', async (req, res) => {
  const parsed = pollBody.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid poll update.' });
  const existing = await prisma.poll.findUnique({ where: { id: paramId(req.params.id) } });
  if (!existing) return res.status(404).json({ error: 'Poll not found.' });
  await prisma.$transaction(async (tx) => {
    await tx.poll.update({
      where: { id: existing.id },
      data: {
        question: parsed.data.question,
        description: parsed.data.description,
        category: parsed.data.category,
        banner: parsed.data.banner,
        status: parsed.data.status,
        showResultsDuring: parsed.data.showResultsDuring,
        startsAt: parsed.data.startsAt ? new Date(parsed.data.startsAt) : undefined,
        endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : undefined,
        matchId: parsed.data.matchId === undefined ? undefined : parsed.data.matchId || null,
      },
    });
    if (parsed.data.options) {
      await tx.pollOption.deleteMany({ where: { pollId: existing.id } });
      await tx.pollOption.createMany({
        data: parsed.data.options.map((option, index) => ({
          pollId: existing.id,
          label: option.label,
          imageUrl: option.imageUrl ?? '',
          sortOrder: index,
        })),
      });
    }
  });
  return res.json({ poll: await withResults(existing.id) });
});

adminRouter.delete('/:id', async (req, res) => {
  try {
    await prisma.poll.delete({ where: { id: paramId(req.params.id) } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: 'Poll not found.' });
  }
});

export { publicRouter as pollsPublicRouter, adminRouter as pollsAdminRouter };
