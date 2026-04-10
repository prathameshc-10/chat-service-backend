// src/middleware/requireAuth.ts
import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken, AccessTokenPayload } from '../lib/jwt';
import { prisma } from '../lib/prisma';

export interface AuthRequest extends Request {
  user: AccessTokenPayload;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization ?? '';

  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or malformed Authorization header' });
    return;
  }

  const token = authHeader.slice(7);

  try {
    const payload = verifyAccessToken(token);

    // Auto-provision user from main app on first request
    prisma.user.upsert({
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
    }).then(() => {
      (req as AuthRequest).user = payload;
      next();
    }).catch(() => {
      res.status(500).json({ error: 'Failed to provision user' });
    });

  } catch (err: any) {
    if (err.name === 'TokenExpiredError') {
      res.status(401).json({ error: 'Access token expired', code: 'TOKEN_EXPIRED' });
    } else {
      res.status(401).json({ error: 'Invalid access token' });
    }
  }
}