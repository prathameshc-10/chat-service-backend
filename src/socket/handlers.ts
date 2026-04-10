// src/socket/handlers.ts
import { Server, Socket } from 'socket.io';
import { prisma } from '../lib/prisma';
import type { AuthenticatedSocket as AuthSocket } from './types';

// Online users: userId → socketId
const onlineUsers = new Map<string, string>();

// ─── Rate Limiter ─────────────────────────────────────────────────────────────

const rateLimits = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT = parseInt(process.env.RATE_LIMIT_MESSAGES ?? '60');

function checkRate(socketId: string): boolean {
  const now = Date.now();
  const e   = rateLimits.get(socketId);
  if (!e || now > e.resetAt) {
    rateLimits.set(socketId, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (e.count >= RATE_LIMIT) return false;
  e.count++;
  return true;
}

// ─── Register All Handlers ────────────────────────────────────────────────────

export function registerSocketHandlers(io: Server): void {
  // ↓ removed io.use(socketAuthMiddleware) — auth is handled in server.ts

  io.on('connection', async (rawSocket) => {
    const socket  = rawSocket as AuthSocket;

    // payload now has userId (number) and email — no sub, no username
    const userId   = String(socket.user.userId);
    const username = socket.user.email.split('@')[0];

    console.log(`[socket] connected  uid=${userId} sid=${socket.id}`);

    // Track presence
    onlineUsers.set(userId, socket.id);
    await prisma.user.update({ where: { id: userId }, data: { lastSeenAt: new Date() } });

    // Auto-join all rooms the user is a member of
    const memberships = await prisma.roomMember.findMany({
      where:  { userId },
      select: { roomId: true },
    });
    for (const { roomId } of memberships) socket.join(roomId);

    socket.broadcast.emit('user:online', { userId, username });
    socket.emit('users:online', Array.from(onlineUsers.keys()));

    // ── Direct Message ──────────────────────────────────────────────────────

    socket.on('dm:send', async (
      payload: { toUserId: string; content: string },
      ack?: Function
    ) => {
      if (!checkRate(socket.id)) return ack?.({ error: 'RATE_LIMITED' });

      const { toUserId, content } = payload;
      if (!toUserId || !content?.trim()) return ack?.({ error: 'INVALID_PAYLOAD' });

      const dmRoom = await getOrCreateDmRoom(userId, toUserId);
      if (!dmRoom) return ack?.({ error: 'USER_NOT_FOUND' });

      const message = await prisma.message.create({
        data: { roomId: dmRoom.id, senderId: userId, content: content.trim() },
        include: {
          sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        },
      });

      const recipientSocketId = onlineUsers.get(toUserId);
      if (recipientSocketId) {
        io.to(recipientSocketId).emit('dm:message', { ...message, toUserId });
        const recipientSocket = io.sockets.sockets.get(recipientSocketId);
        recipientSocket?.join(dmRoom.id);
      }

      socket.join(dmRoom.id);
      socket.emit('dm:message', { ...message, toUserId });
      ack?.({ ok: true, message });
    });

    // ── Group Message ───────────────────────────────────────────────────────

    socket.on('room:send', async (
      payload: { roomId: string; content: string },
      ack?: Function
    ) => {
      if (!checkRate(socket.id)) return ack?.({ error: 'RATE_LIMITED' });

      const { roomId, content } = payload;
      if (!roomId || !content?.trim()) return ack?.({ error: 'INVALID_PAYLOAD' });

      const room = await prisma.room.findUnique({ where: { id: roomId } });
      if (!room) return ack?.({ error: 'ROOM_NOT_FOUND' });

      if (!room.isPrivate) {
        await prisma.roomMember.upsert({
          where:  { roomId_userId: { roomId, userId } },
          update: {},
          create: { roomId, userId, role: 'MEMBER' },
        });
        socket.join(roomId);
      } else {
        const member = await prisma.roomMember.findUnique({
          where: { roomId_userId: { roomId, userId } },
        });
        if (!member) return ack?.({ error: 'NOT_A_MEMBER' });
      }

      const message = await prisma.message.create({
        data: { roomId, senderId: userId, content: content.trim() },
        include: {
          sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        },
      });

      io.to(roomId).emit('room:message', message);
      ack?.({ ok: true, message });
    });

    // ── Join Room ───────────────────────────────────────────────────────────

    socket.on('room:join', async (payload: { roomId: string }, ack?: Function) => {
      const { roomId } = payload;
      const room = await prisma.room.findUnique({ where: { id: roomId } });
      if (!room || room.isDirect) return ack?.({ error: 'ROOM_NOT_FOUND' });
      if (room.isPrivate)         return ack?.({ error: 'ROOM_IS_PRIVATE' });

      await prisma.roomMember.upsert({
        where:  { roomId_userId: { roomId, userId } },
        update: {},
        create: { roomId, userId, role: 'MEMBER' },
      });

      socket.join(roomId);
      io.to(roomId).emit('room:user_joined', { roomId, user: { userId, username } });
      ack?.({ ok: true });
    });

    // ── Leave Room ──────────────────────────────────────────────────────────

    socket.on('room:leave', async (payload: { roomId: string }, ack?: Function) => {
      const { roomId } = payload;
      await prisma.roomMember.deleteMany({ where: { roomId, userId } });
      socket.leave(roomId);
      io.to(roomId).emit('room:user_left', { roomId, userId, username });
      ack?.({ ok: true });
    });

    // ── Create Room ─────────────────────────────────────────────────────────

    socket.on('room:create', async (
      payload: { name: string; description?: string; isPrivate?: boolean },
      ack?: Function
    ) => {
      const { name, description, isPrivate } = payload;
      if (!name?.trim()) return ack?.({ error: 'NAME_REQUIRED' });

      const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now();

      try {
        const room = await prisma.room.create({
          data: {
            name:        name.trim(),
            slug,
            description,
            isPrivate:   isPrivate ?? false,
            isDirect:    false,
            createdById: userId,
            members: { create: { userId, role: 'OWNER' } },
          },
        });

        socket.join(room.id);
        if (!room.isPrivate) io.emit('room:created', room);
        ack?.({ ok: true, room });
      } catch {
        ack?.({ error: 'ROOM_EXISTS' });
      }
    });

    // ── Edit Message ────────────────────────────────────────────────────────

    socket.on('message:edit', async (
      payload: { messageId: string; content: string },
      ack?: Function
    ) => {
      const { messageId, content } = payload;
      if (!content?.trim()) return ack?.({ error: 'INVALID_PAYLOAD' });

      const existing = await prisma.message.findUnique({ where: { id: messageId } });
      if (!existing || existing.senderId !== userId || existing.isDeleted) {
        return ack?.({ error: 'NOT_FOUND_OR_FORBIDDEN' });
      }

      const updated = await prisma.message.update({
        where: { id: messageId },
        data:  { content: content.trim(), isEdited: true, editedAt: new Date() },
        include: {
          sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        },
      });

      io.to(existing.roomId).emit('message:edited', updated);
      ack?.({ ok: true, message: updated });
    });

    // ── Delete Message ──────────────────────────────────────────────────────

    socket.on('message:delete', async (payload: { messageId: string }, ack?: Function) => {
      const existing = await prisma.message.findUnique({ where: { id: payload.messageId } });
      if (!existing || existing.senderId !== userId || existing.isDeleted) {
        return ack?.({ error: 'NOT_FOUND_OR_FORBIDDEN' });
      }

      await prisma.message.update({
        where: { id: payload.messageId },
        data:  { isDeleted: true, deletedAt: new Date(), content: '' },
      });

      io.to(existing.roomId).emit('message:deleted', {
        messageId: payload.messageId,
        roomId:    existing.roomId,
        deletedBy: userId,
      });

      ack?.({ ok: true });
    });

    // ── Typing Indicators ───────────────────────────────────────────────────

    socket.on('typing:start', (payload: { roomId?: string; toUserId?: string }) => {
      const event = { fromUserId: userId, fromUsername: username, ...payload };
      if (payload.roomId)      socket.to(payload.roomId).emit('typing:start', event);
      else if (payload.toUserId) {
        const sid = onlineUsers.get(payload.toUserId);
        if (sid) io.to(sid).emit('typing:start', event);
      }
    });

    socket.on('typing:stop', (payload: { roomId?: string; toUserId?: string }) => {
      const event = { fromUserId: userId, ...payload };
      if (payload.roomId)        socket.to(payload.roomId).emit('typing:stop', event);
      else if (payload.toUserId) {
        const sid = onlineUsers.get(payload.toUserId);
        if (sid) io.to(sid).emit('typing:stop', event);
      }
    });

    // ── Mark Room as Read ───────────────────────────────────────────────────

    socket.on('room:mark_read', async (payload: { roomId: string }) => {
      await prisma.roomMember.updateMany({
        where: { roomId: payload.roomId, userId },
        data:  { lastReadAt: new Date() },
      });
    });

    // ── Disconnect ──────────────────────────────────────────────────────────

    socket.on('disconnect', async () => {
      onlineUsers.delete(userId);
      rateLimits.delete(socket.id);
      await prisma.user.update({ where: { id: userId }, data: { lastSeenAt: new Date() } });
      io.emit('user:offline', { userId, username });
      console.log(`[socket] disconnected uid=${userId} sid=${socket.id}`);
    });
  });
}

// ─── DM Room Helper ───────────────────────────────────────────────────────────

async function getOrCreateDmRoom(userAId: string, userBId: string) {
  const userB = await prisma.user.findUnique({ where: { id: userBId } });
  if (!userB) return null;

  const existing = await prisma.room.findFirst({
    where: {
      isDirect: true,
      AND: [
        { members: { some: { userId: userAId } } },
        { members: { some: { userId: userBId } } },
      ],
    },
    include: { _count: { select: { members: true } } },
  });

  if (existing && existing._count.members === 2) return existing;

  const slug = ['dm', ...[userAId, userBId].sort()].join('-');
  return prisma.room.create({
    data: {
      name:        `DM:${userAId}:${userBId}`,
      slug,
      isDirect:    true,
      isPrivate:   true,
      createdById: userAId,
      members: {
        create: [
          { userId: userAId, role: 'MEMBER' },
          { userId: userBId, role: 'MEMBER' },
        ],
      },
    },
  });
}