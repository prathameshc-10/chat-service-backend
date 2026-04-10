// src/socket/types.ts
import { Socket } from 'socket.io';
import { AccessTokenPayload } from '../lib/jwt';

export interface AuthenticatedSocket extends Socket {
  user: AccessTokenPayload;
}