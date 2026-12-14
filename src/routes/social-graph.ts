import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { sendPushToUser } from '../lib/push.js';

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

function conversationPairKey(a: string, b: string): string {
  return [a, b].sort().join(':');
}

function messageContent(msg: {
  contentType: string | null;
  contentId: string | null;
  contentTitle: string | null;
  contentThumb: string | null;
}) {
  if (!msg.contentType || !msg.contentId) return null;
  return {
    type: msg.contentType,
    id: msg.contentId,
    title: msg.contentTitle ?? '',
    thumbnailUrl: msg.contentThumb ?? '',
  };
}

const memberUserSelect = {
  id: true,
  name: true,
  username: true,
  nickname: true,
  profileImage: true,
} as const;

async function isBlockedEitherWay(a: string, b: string): Promise<boolean> {
  const row = await prisma.userBlock.findFirst({
    where: {
      OR: [
        { blockerId: a, blockedId: b },
        { blockerId: b, blockedId: a },
      ],
    },
    select: { id: true },
  });
  return Boolean(row);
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
  if (await isBlockedEitherWay(me, targetId)) {
    return res.status(403).json({ error: 'Follow is not available for this account.' });
  }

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
  const follower = await findActiveUser(me);
  if (follower) {
    void sendPushToUser(targetId, {
      title: 'New follower',
      body: `${follower.nickname || follower.name} started following you`,
      data: { type: 'follow', userId: me },
    });
  }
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
  if (await isBlockedEitherWay(me, otherId)) {
    return res.status(403).json({ error: 'Messaging is blocked with this account.' });
  }

  const pairKey = conversationPairKey(me, otherId);
  const includeMembers = {
    members: {
      include: {
        user: { select: memberUserSelect },
      },
    },
  } as const;

  let conversation = await prisma.conversation.findUnique({
    where: { pairKey },
    include: includeMembers,
  });

  if (!conversation) {
    // Legacy rows may lack pairKey — fall back to membership scan once.
    const myMemberships = await prisma.conversationMember.findMany({
      where: { userId: me },
      select: { conversationId: true },
    });
    const myConversationIds = myMemberships.map((m) => m.conversationId);
    conversation =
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
            include: includeMembers,
          });
    if (conversation && !conversation.pairKey) {
      await prisma.conversation.update({
        where: { id: conversation.id },
        data: { pairKey },
      });
    }
  }

  if (!conversation) {
    conversation = await prisma.conversation.create({
      data: {
        pairKey,
        members: {
          create: [{ userId: me }, { userId: otherId }],
        },
      },
      include: includeMembers,
    });
  } else {
    // Re-opening a chat unhides it for the requester.
    await prisma.conversationMember.updateMany({
      where: { conversationId: conversation.id, userId: me },
      data: { hiddenAt: null },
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
    where: { userId: me, hiddenAt: null },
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

  const data = await Promise.all(
    memberships.map(async (row) => {
      const peerMember = row.conversation.members.find((m) => m.userId !== me);
      const last = row.conversation.messages[0];
      const unread = await prisma.directMessage.count({
        where: {
          conversationId: row.conversation.id,
          senderId: { not: me },
          ...(row.lastReadAt ? { createdAt: { gt: row.lastReadAt } } : {}),
        },
      });
      return {
        id: row.conversation.id,
        createdAt: row.conversation.createdAt.toISOString(),
        updatedAt: row.conversation.updatedAt.toISOString(),
        unreadCount: unread,
        peer: peerMember ? publicPeer(peerMember.user) : null,
        lastMessage: last
          ? {
              id: last.id,
              text: last.text,
              senderId: last.senderId,
              content: messageContent(last),
              createdAt: last.createdAt.toISOString(),
            }
          : null,
      };
    }),
  );

  return res.json({ data });
});

router.post(
  '/conversations/:id/read',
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
    await prisma.conversationMember.update({
      where: { id: membership.id },
      data: { lastReadAt: new Date(), hiddenAt: null },
    });
    return res.json({ ok: true });
  },
);

router.delete(
  '/conversations/:id',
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
    // Delete for me only — peer keeps their copy and all messages remain.
    await prisma.conversationMember.update({
      where: { id: membership.id },
      data: { hiddenAt: new Date() },
    });
    return res.json({ ok: true, scope: 'me' });
  },
);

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

    const take = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const peerMembership = await prisma.conversationMember.findFirst({
      where: { conversationId, userId: { not: me } },
      select: { lastReadAt: true },
    });
    const peerLastReadAt = peerMembership?.lastReadAt ?? null;
    // Newest N messages (re-sorted oldest → newest for the client).
    const latestFirst = await prisma.directMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'desc' },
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

    const messages = latestFirst.reverse();
    return res.json({
      data: messages.map((msg) => ({
        id: msg.id,
        conversationId: msg.conversationId,
        senderId: msg.senderId,
        text: msg.text,
        content: messageContent(msg),
        createdAt: msg.createdAt.toISOString(),
        // "Read" receipt: my message is read once the peer opened the chat after it.
        readAt:
          msg.senderId === me && peerLastReadAt && peerLastReadAt >= msg.createdAt
            ? peerLastReadAt.toISOString()
            : null,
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
      .object({
        text: z.string().trim().max(2000).default(''),
        content: z
          .object({
            type: z.enum(['video', 'photo']),
            id: z.string().trim().min(1).max(200),
            title: z.string().trim().max(300).default(''),
            thumbnailUrl: z.string().trim().max(1000).default(''),
          })
          .optional(),
      })
      .safeParse(req.body);
    if (!parsed.success || (!parsed.data.text && !parsed.data.content)) {
      return res.status(400).json({ error: 'Message text is required.' });
    }
    const content = parsed.data.content;

    const membership = await prisma.conversationMember.findUnique({
      where: {
        conversationId_userId: { conversationId, userId: me },
      },
    });
    if (!membership) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }

    const peer = await prisma.conversationMember.findFirst({
      where: { conversationId, userId: { not: me } },
      select: { userId: true },
    });
    if (peer && (await isBlockedEitherWay(me, peer.userId))) {
      return res.status(403).json({ error: 'Messaging is blocked with this account.' });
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
          text: parsed.data.text || content?.title || 'Shared content',
          contentType: content?.type ?? null,
          contentId: content?.id ?? null,
          contentTitle: content?.title || null,
          contentThumb: content?.thumbnailUrl || null,
        },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      });
      // A new message resurfaces the thread for every participant.
      await tx.conversationMember.updateMany({
        where: { conversationId },
        data: { hiddenAt: null },
      });
      await tx.conversationMember.updateMany({
        where: { conversationId, userId: me },
        data: { lastReadAt: new Date() },
      });
      return created;
    });

    if (peer) {
      const preview = content
        ? `shared ${content.title || 'a ' + content.type}`
        : message.text.length > 120
          ? `${message.text.slice(0, 117)}...`
          : message.text;
      void sendPushToUser(peer.userId, {
        title: meUser.nickname || meUser.name,
        body: content ? `${meUser.nickname || meUser.name} ${preview}` : preview,
        data: { type: 'message', conversationId, senderId: me },
      });
    }

    return res.status(201).json({
      message: {
        id: message.id,
        conversationId: message.conversationId,
        senderId: message.senderId,
        text: message.text,
        content: messageContent(message),
        createdAt: message.createdAt.toISOString(),
        sender: publicPeer(meUser),
      },
    });
  },
);

router.post('/devices', requireAuth, async (req: AuthedRequest, res) => {
  const parsed = z
    .object({
      token: z.string().trim().min(20).max(4096),
      platform: z.string().trim().max(20).default('android'),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'A valid device token is required.' });
  }
  await prisma.deviceToken.upsert({
    where: { token: parsed.data.token },
    update: { userId: req.userId!, platform: parsed.data.platform },
    create: {
      userId: req.userId!,
      token: parsed.data.token,
      platform: parsed.data.platform,
    },
  });
  return res.json({ ok: true });
});

router.delete('/devices', requireAuth, async (req: AuthedRequest, res) => {
  const token = String(req.body?.token || req.query.token || '').trim();
  if (token) {
    await prisma.deviceToken.deleteMany({
      where: { token, userId: req.userId! },
    });
  }
  return res.json({ ok: true });
});

router.post('/block/:userId', requireAuth, async (req: AuthedRequest, res) => {
  const targetId = String(req.params.userId || '').trim();
  const me = req.userId!;
  if (!targetId) return res.status(400).json({ error: 'User id is required.' });
  if (targetId === me) {
    return res.status(400).json({ error: 'You cannot block yourself.' });
  }
  const target = await findActiveUser(targetId);
  if (!target) return res.status(404).json({ error: 'User not found.' });

  await prisma.userBlock.upsert({
    where: {
      blockerId_blockedId: { blockerId: me, blockedId: targetId },
    },
    create: { blockerId: me, blockedId: targetId },
    update: {},
  });
  await prisma.follow.deleteMany({
    where: {
      OR: [
        { followerId: me, followingId: targetId },
        { followerId: targetId, followingId: me },
      ],
    },
  });
  return res.json({ blocked: true, userId: targetId });
});

router.delete('/block/:userId', requireAuth, async (req: AuthedRequest, res) => {
  const targetId = String(req.params.userId || '').trim();
  const me = req.userId!;
  if (!targetId) return res.status(400).json({ error: 'User id is required.' });
  await prisma.userBlock.deleteMany({
    where: { blockerId: me, blockedId: targetId },
  });
  return res.json({ blocked: false, userId: targetId });
});

router.get('/blocks/me', requireAuth, async (req: AuthedRequest, res) => {
  const me = req.userId!;
  const rows = await prisma.userBlock.findMany({
    where: { blockerId: me },
    select: { blockedId: true },
  });
  return res.json({ data: rows.map((r) => r.blockedId) });
});

router.post('/report', requireAuth, async (req: AuthedRequest, res) => {
  const parsed = z
    .object({
      targetUserId: z.string().trim().min(1).optional(),
      conversationId: z.string().trim().min(1).optional(),
      messageId: z.string().trim().min(1).optional(),
      reason: z.string().trim().min(3).max(500),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Provide a reason (min 3 characters).' });
  }
  if (!parsed.data.targetUserId && !parsed.data.messageId) {
    return res.status(400).json({ error: 'targetUserId or messageId is required.' });
  }

  // Never persist message body — metadata only.
  const report = await prisma.userReport.create({
    data: {
      reporterId: req.userId!,
      targetUserId: parsed.data.targetUserId,
      conversationId: parsed.data.conversationId,
      messageId: parsed.data.messageId,
      reason: parsed.data.reason,
    },
  });
  return res.status(201).json({
    report: {
      id: report.id,
      createdAt: report.createdAt.toISOString(),
      status: 'received',
    },
  });
});

export default router;
