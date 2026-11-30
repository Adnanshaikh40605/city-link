import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';

const router = Router();

function publicPeer(user: {
  id: string;
  name: string;
  username: string | null;
  nickname: string | null;
  profileImage: string | null;
}) {
  return {
    id: user.id,
    name: user.name,
    displayName: user.nickname || user.name,
    username: user.username,
    handle: user.username ? `@${user.username}` : null,
    photoUrl: user.profileImage,
    profileImage: user.profileImage,
  };
}

async function findActiveUser(id: string) {
  return prisma.user.findFirst({
    where: { id, status: 'active' },
    select: {
      id: true,
      name: true,
      username: true,
      nickname: true,
      profileImage: true,
    },
  });
}

router.post('/follow/:userId', requireAuth, async (req: AuthedRequest, res) => {
  const targetId = String(req.params.userId || '').trim();
  const me = req.userId!;
  if (!targetId) return res.status(400).json({ error: 'User id is required.' });
  if (targetId === me) {
    return res.status(400).json({ error: 'You cannot follow yourself.' });
  }

  const target = await findActiveUser(targetId);
  if (!target) return res.status(404).json({ error: 'User not found.' });

  const existing = await prisma.follow.findUnique({
    where: {
      followerId_followingId: { followerId: me, followingId: targetId },
    },
  });

  if (existing) {
    await prisma.follow.delete({ where: { id: existing.id } });
    return res.json({ following: false, userId: targetId });
  }

  await prisma.follow.create({
    data: { followerId: me, followingId: targetId },
  });
  return res.json({ following: true, userId: targetId });
});

router.delete('/follow/:userId', requireAuth, async (req: AuthedRequest, res) => {
  const targetId = String(req.params.userId || '').trim();
  const me = req.userId!;
  if (!targetId) return res.status(400).json({ error: 'User id is required.' });
  if (targetId === me) {
    return res.status(400).json({ error: 'You cannot unfollow yourself.' });
  }

  await prisma.follow.deleteMany({
    where: { followerId: me, followingId: targetId },
  });
  return res.json({ following: false, userId: targetId });
});

router.get('/follows/me', requireAuth, async (req: AuthedRequest, res) => {
  const me = req.userId!;
  const [followers, following, followerCount, followingCount] = await Promise.all([
    prisma.follow.findMany({
      where: { followingId: me },
      orderBy: { createdAt: 'desc' },
      include: {
        follower: {
          select: {
            id: true,
            name: true,
            username: true,
            nickname: true,
            profileImage: true,
            status: true,
          },
        },
      },
    }),
    prisma.follow.findMany({
      where: { followerId: me },
      orderBy: { createdAt: 'desc' },
      include: {
        following: {
          select: {
            id: true,
            name: true,
            username: true,
            nickname: true,
            profileImage: true,
            status: true,
          },
        },
      },
    }),
    prisma.follow.count({ where: { followingId: me } }),
    prisma.follow.count({ where: { followerId: me } }),
  ]);

  return res.json({
    followers: followers
      .filter((row) => row.follower.status === 'active')
      .map((row) => publicPeer(row.follower)),
    following: following
      .filter((row) => row.following.status === 'active')
      .map((row) => publicPeer(row.following)),
    counts: { followers: followerCount, following: followingCount },
  });
});

router.get('/users/:id/counts', requireAuth, async (req, res) => {
  const userId = String(req.params.id || '').trim();
  if (!userId) return res.status(400).json({ error: 'User id is required.' });

  const user = await findActiveUser(userId);
  if (!user) return res.status(404).json({ error: 'User not found.' });

  const [followers, following] = await Promise.all([
    prisma.follow.count({ where: { followingId: userId } }),
    prisma.follow.count({ where: { followerId: userId } }),
  ]);

  return res.json({ followers, following });
});

router.post('/conversations', requireAuth, async (req: AuthedRequest, res) => {
  const parsed = z.object({ userId: z.string().trim().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'userId is required.' });
  }

  const me = req.userId!;
  const otherId = parsed.data.userId;
  if (otherId === me) {
    return res.status(400).json({ error: 'Cannot start a conversation with yourself.' });
  }

  const other = await findActiveUser(otherId);
  if (!other) return res.status(404).json({ error: 'User not found.' });

  const myMemberships = await prisma.conversationMember.findMany({
    where: { userId: me },
    select: { conversationId: true },
  });
  const myConversationIds = myMemberships.map((m) => m.conversationId);

  let conversation =
    myConversationIds.length === 0
      ? null
      : await prisma.conversation.findFirst({
          where: {
            id: { in: myConversationIds },
            AND: [
              { members: { some: { userId: otherId } } },
              { members: { every: { userId: { in: [me, otherId] } } } },
            ],
          },
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    name: true,
                    username: true,
                    nickname: true,
                    profileImage: true,
                  },
                },
              },
            },
          },
        });

  if (!conversation) {
    conversation = await prisma.conversation.create({
      data: {
        members: {
          create: [{ userId: me }, { userId: otherId }],
        },
      },
      include: {
        members: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                username: true,
                nickname: true,
                profileImage: true,
              },
            },
          },
        },
      },
    });
  }

  const peer = conversation.members.find((m) => m.userId !== me)?.user ?? other;
  return res.json({
    conversation: {
      id: conversation.id,
      createdAt: conversation.createdAt.toISOString(),
      updatedAt: conversation.updatedAt.toISOString(),
      peer: publicPeer(peer),
    },
  });
});

router.get('/conversations', requireAuth, async (req: AuthedRequest, res) => {
  const me = req.userId!;
  const memberships = await prisma.conversationMember.findMany({
    where: { userId: me },
    include: {
      conversation: {
        include: {
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  name: true,
                  username: true,
                  nickname: true,
                  profileImage: true,
                  status: true,
                },
              },
            },
          },
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      },
    },
    orderBy: { conversation: { updatedAt: 'desc' } },
  });

  return res.json({
    data: memberships.map((row) => {
      const peerMember = row.conversation.members.find((m) => m.userId !== me);
      const last = row.conversation.messages[0];
      return {
        id: row.conversation.id,
        createdAt: row.conversation.createdAt.toISOString(),
        updatedAt: row.conversation.updatedAt.toISOString(),
        peer: peerMember ? publicPeer(peerMember.user) : null,
        lastMessage: last
          ? {
              id: last.id,
              text: last.text,
              senderId: last.senderId,
              createdAt: last.createdAt.toISOString(),
            }
          : null,
      };
    }),
  });
});

router.get(
  '/conversations/:id/messages',
  requireAuth,
  async (req: AuthedRequest, res) => {
    const conversationId = String(req.params.id || '').trim();
    const me = req.userId!;
    const membership = await prisma.conversationMember.findUnique({
      where: {
        conversationId_userId: { conversationId, userId: me },
      },
    });
    if (!membership) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }

    const take = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const messages = await prisma.directMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      take,
      include: {
        sender: {
          select: {
            id: true,
            name: true,
            username: true,
            nickname: true,
            profileImage: true,
          },
        },
      },
    });

    return res.json({
      data: messages.map((msg) => ({
        id: msg.id,
        conversationId: msg.conversationId,
        senderId: msg.senderId,
        text: msg.text,
        createdAt: msg.createdAt.toISOString(),
        sender: publicPeer(msg.sender),
      })),
    });
  },
);

router.post(
  '/conversations/:id/messages',
  requireAuth,
  async (req: AuthedRequest, res) => {
    const conversationId = String(req.params.id || '').trim();
    const me = req.userId!;
    const parsed = z
      .object({ text: z.string().trim().min(1).max(2000) })
      .safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Message text is required.' });
    }

    const membership = await prisma.conversationMember.findUnique({
      where: {
        conversationId_userId: { conversationId, userId: me },
      },
    });
    if (!membership) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }

    const meUser = await findActiveUser(me);
    if (!meUser) {
      return res.status(401).json({ error: 'Account not found.' });
    }

    const message = await prisma.$transaction(async (tx) => {
      const created = await tx.directMessage.create({
        data: {
          conversationId,
          senderId: me,
          text: parsed.data.text,
        },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      });
      return created;
    });

    return res.status(201).json({
      message: {
        id: message.id,
        conversationId: message.conversationId,
        senderId: message.senderId,
        text: message.text,
        createdAt: message.createdAt.toISOString(),
        sender: publicPeer(meUser),
      },
    });
  },
);

export default router;
