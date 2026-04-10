// src/lib/jwt.ts
import jwt from 'jsonwebtoken';

const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET!;

if (!ACCESS_SECRET) {
  throw new Error('JWT_ACCESS_SECRET must be set in environment');
}

export interface AccessTokenPayload {
  userId: number;
  email:  string;
  iat?:   number;
  exp?:   number;
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  return jwt.verify(token, ACCESS_SECRET) as AccessTokenPayload;
}