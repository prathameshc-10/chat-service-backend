// src/server.ts
import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';
import { roomsRouter, usersRouter } from './routes/rooms';
import { registerSocketHandlers }   from './socket/handlers';
import { prisma }                   from './lib/prisma';
import { verifyAccessToken }        from './lib/jwt';
import type { AuthenticatedSocket } from './socket/types';

// ─── App Setup ────────────────────────────────────────────────────────────────

const app    = express();
const server = http.createServer(app);

const CORS_ORIGINS = (process.env.CORS_ORIGINS ?? 'http://localhost:3000')
  .split(',')
  .map(s => s.trim());

app.use(cors({ origin: CORS_ORIGINS, credentials: true }));
app.use(express.json({ limit: '1mb' }));

// ─── REST Routes ──────────────────────────────────────────────────────────────

// authRouter removed — auth is owned by the main app
app.use('/rooms', roomsRouter);
app.use('/users', usersRouter);

app.get('/health', (_req, res) =>
  res.json({ ok: true, ts: new Date().toISOString(), env: process.env.NODE_ENV })
);

app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

// ─── Socket.IO ────────────────────────────────────────────────────────────────

const io = new Server(server, {
  cors: { origin: CORS_ORIGINS, credentials: true },
  connectionStateRecovery: { maxDisconnectionDuration: 2 * 60 * 1000 },
});

// Verify main app JWT and auto-provision user on socket connect
io.use(async (socket, next) => {
  const raw =
    socket.handshake.auth?.token ||
    socket.handshake.headers?.authorization;

  if (!raw) return next(new Error('No token'));

  const token = raw.startsWith('Bearer ') ? raw.slice(7) : raw;

  try {
    const payload = verifyAccessToken(token);

    // Auto-provision user from main app
    await prisma.user.upsert({
      where:  { id: String(payload.userId) },
      create: {
        id:           String(payload.userId),
        email:        payload.email,
        username:     payload.email.split('@')[0],
        passwordHash: '',
      },
      update: {
        email: payload.email,
      },
    });

    (socket as AuthenticatedSocket).user = payload;
    next();
  } catch (err: any) {
    next(new Error(err.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token'));
  }
});

registerSocketHandlers(io);

// ─── Startup ──────────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT ?? '3001');
const HOST = process.env.HOST ?? '0.0.0.0';

async function start() {
  await prisma.$connect();
  console.log('[db] Connected to PostgreSQL via Prisma');

  server.listen(PORT, HOST, () => {
    console.log(`\n🚀 Chat service running`);
    console.log(`   REST   → http://localhost:${PORT}`);
    console.log(`   WS     → ws://localhost:${PORT}  (Socket.IO)`);
    console.log(`   Health → http://localhost:${PORT}/health\n`);
  });
}

start().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

process.on('SIGTERM', async () => {
  console.log('SIGTERM received — shutting down gracefully');
  await prisma.$disconnect();
  server.close(() => process.exit(0));
});

process.on('SIGINT', async () => {
  await prisma.$disconnect();
  server.close(() => process.exit(0));
});