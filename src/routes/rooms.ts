// src/routes/rooms.ts
import { Router, Response } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth, AuthRequest } from '../middleware/requireAuth';

export const roomsRouter = Router();
export const usersRouter = Router();

// ─── Rooms ────────────────────────────────────────────────────────────────────

// GET /rooms — list all public rooms + rooms the user is a member of
roomsRouter.get('/', requireAuth, async (req, res) => {
  const userId = String((req as AuthRequest).user.userId);

  const rooms = await prisma.room.findMany({
    where: {
      isDirect: false,
      OR: [{ isPrivate: false }, { members: { some: { userId } } }],
    },
    include: {
      _count: { select: { members: true } },
      members: { where: { userId }, select: { role: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  return res.json(
    rooms.map(r => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      description: r.description,
      isPrivate: r.isPrivate,
      memberCount: r._count.members,
      isMember: r.members.length > 0,
      myRole: r.members[0]?.role ?? null,
      createdAt: r.createdAt,
    }))
  );
});

// POST /rooms — create a group room
roomsRouter.post('/', requireAuth, async (req, res) => {
  const userId = String((req as AuthRequest).user.userId);
  const { name, description, isPrivate } = req.body as {
    name: string;
    description?: string;
    isPrivate?: boolean;
  };

  if (!name?.trim()) return res.status(400).json({ error: 'name is required' });

  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now();

  try {
    const room = await prisma.room.create({
      data: {
        name: name.trim(),
        slug,
        description,
        isPrivate: isPrivate ?? false,
        isDirect: false,
        createdById: userId,
        members: { create: { userId, role: 'OWNER' } },
      },
      include: { _count: { select: { members: true } } },
    });

    return res.status(201).json({
      id: room.id,
      name: room.name,
      slug: room.slug,
      description: room.description,
      isPrivate: room.isPrivate,
      memberCount: room._count.members,
      isMember: true,
      myRole: 'OWNER',
      createdAt: room.createdAt,
    });
  } catch (err: any) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Room name already exists' });
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /rooms/dms — get direct message conversations
roomsRouter.get('/dms', requireAuth, async (req, res) => {
  const userId = String((req as AuthRequest).user.userId);

  const dmRooms = await prisma.room.findMany({
    where: {
      isDirect: true,
      members: { some: { userId } },
    },
    include: {
      members: {
        where: { userId: { not: userId } },
        include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } } },
      },
      messages: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { content: true, createdAt: true },
      },
    },
  });

  const dms = dmRooms.map(room => {
    const peerMember = room.members[0];
    const lastMsg = room.messages[0];
    if (!peerMember) return null;
    return {
      peer: peerMember.user,
      roomId: room.id,
      lastMessage: lastMsg?.content || '',
      lastTime: lastMsg?.createdAt || room.createdAt,
      unread: 0,
    };
  }).filter(Boolean);

  // Sort DMs so the most recently active ones appear first
  dms.sort((a, b) => new Date(b!.lastTime).getTime() - new Date(a!.lastTime).getTime());

  return res.json(dms);
});

// GET /rooms/:roomId — get a single room
roomsRouter.get('/:roomId', requireAuth, async (req, res) => {
  const userId = String((req as AuthRequest).user.userId);
  const { roomId } = req.params;

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    include: {
      _count: { select: { members: true } },
      members: { where: { userId }, select: { role: true } },
    },
  });

  if (!room) return res.status(404).json({ error: 'Room not found' });
  if (room.isPrivate && room.members.length === 0) {
    return res.status(403).json({ error: 'Not a member of this room' });
  }

  return res.json({
    id: room.id,
    name: room.name,
    slug: room.slug,
    description: room.description,
    isPrivate: room.isPrivate,
    memberCount: room._count.members,
    isMember: room.members.length > 0,
    myRole: room.members[0]?.role ?? null,
    createdAt: room.createdAt,
  });
});

// GET /rooms/:roomId/messages — paginated message history
roomsRouter.get('/:roomId/messages', requireAuth, async (req, res) => {
  const userId = String((req as AuthRequest).user.userId);
  const { roomId } = req.params;
  const limit  = Math.min(parseInt(req.query.limit as string) || 50, 100);
  const before = req.query.before ? new Date(req.query.before as string) : undefined;

  const member = await prisma.roomMember.findUnique({
    where: { roomId_userId: { roomId, userId } },
  });
  const room = await prisma.room.findUnique({ where: { id: roomId } });

  if (!room) return res.status(404).json({ error: 'Room not found' });
  if (room.isPrivate && !member) return res.status(403).json({ error: 'Not a member of this room' });

  // Auto-join public rooms when fetching history
  if (!room.isPrivate && !member) {
    await prisma.roomMember.upsert({
      where:  { roomId_userId: { roomId, userId } },
      update: {},
      create: { roomId, userId, role: 'MEMBER' },
    });
  }

  const messages = await prisma.message.findMany({
    where: {
      roomId,
      isDeleted: false,
      ...(before ? { createdAt: { lt: before } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
    },
  });

  return res.json(messages.reverse());
});

// GET /rooms/:roomId/members — list members
roomsRouter.get('/:roomId/members', requireAuth, async (req, res) => {
  const userId = String((req as AuthRequest).user.userId);
  const { roomId } = req.params;

  const room = await prisma.room.findUnique({ where: { id: roomId } });
  if (!room) return res.status(404).json({ error: 'Room not found' });

  const member = await prisma.roomMember.findUnique({
    where: { roomId_userId: { roomId, userId } },
  });
  if (room.isPrivate && !member) return res.status(403).json({ error: 'Not a member' });

  const members = await prisma.roomMember.findMany({
    where: { roomId },
    include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } } },
    orderBy: { joinedAt: 'asc' },
  });

  return res.json(members.map(m => ({ ...m.user, role: m.role, joinedAt: m.joinedAt })));
});

// DELETE /rooms/:roomId/members/:memberId — kick member (owner/admin only)
roomsRouter.delete('/:roomId/members/:memberId', requireAuth, async (req, res) => {
  const userId = String((req as AuthRequest).user.userId);
  const { roomId, memberId } = req.params;

  const myMembership = await prisma.roomMember.findUnique({
    where: { roomId_userId: { roomId, userId } },
  });
  if (!myMembership || !['OWNER', 'ADMIN'].includes(myMembership.role)) {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }

  await prisma.roomMember.deleteMany({ where: { roomId, userId: memberId } });
  return res.json({ ok: true });
});

// ─── Users ────────────────────────────────────────────────────────────────────

// GET /users/me
usersRouter.get('/me', requireAuth, async (req, res) => {
  const userId = String((req as AuthRequest).user.userId);
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, username: true, email: true, displayName: true, avatarUrl: true, createdAt: true },
  });
  if (!user) return res.status(404).json({ error: 'User not found' });
  return res.json(user);
});

// PATCH /users/me — update profile
usersRouter.patch('/me', requireAuth, async (req, res) => {
  const userId = String((req as AuthRequest).user.userId);
  const { displayName, avatarUrl } = req.body as { displayName?: string; avatarUrl?: string };

  const user = await prisma.user.update({
    where: { id: userId },
    data: { displayName, avatarUrl },
    select: { id: true, username: true, email: true, displayName: true, avatarUrl: true },
  });
  return res.json(user);
});

// GET /users/search?q=alice
usersRouter.get('/search', requireAuth, async (req, res) => {
  const q = (req.query.q as string)?.trim();
  if (!q || q.length < 2) return res.status(400).json({ error: 'Query too short (min 2 chars)' });

  const users = await prisma.user.findMany({
    where: {
      OR: [
        { username:    { contains: q, mode: 'insensitive' } },
        { displayName: { contains: q, mode: 'insensitive' } },
      ],
      isActive: true,
    },
    select: { id: true, username: true, displayName: true, avatarUrl: true },
    take: 20,
  });
  return res.json(users);
});

// GET /users/:userId — get public profile
usersRouter.get('/:userId', requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.params.userId },
    select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true },
  });
  if (!user) return res.status(404).json({ error: 'User not found' });
  return res.json(user);
});