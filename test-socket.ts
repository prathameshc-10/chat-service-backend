// test-socket.ts
import { io } from 'socket.io-client';

async function run() {
  // Step 1 — get a fresh token from main app
  const loginRes = await fetch('http://localhost:4000/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'girish@primaverse.com',
      password: 'Password@123',   // ← put your actual password
    }),
  });

  const loginData = await loginRes.json() as any;
  console.log('Login response:', loginData);

  const TOKEN = loginData.data?.accessToken;
  if (!TOKEN) {
    console.error('❌ No token received:', loginData);
    return;
  }

  // Decode to confirm
  const decoded = JSON.parse(atob(TOKEN.split('.')[1]));
  console.log('Token payload:', decoded);
  console.log('Token expires at:', new Date(decoded.exp * 1000).toISOString());

  // Step 2 — connect to chat service immediately with fresh token
  const socket = io('http://localhost:3001', {
    auth: { token: `Bearer ${TOKEN}` },
  });

  socket.on('connect', () => {
    console.log('✅ Connected:', socket.id);

    socket.emit('room:create', { name: 'test-room', isPrivate: false }, (res: any) => {
      console.log('room:create →', res);

      if (res.ok) {
        socket.emit('room:send', { roomId: res.room.id, content: 'Hello!' }, (msgRes: any) => {
          console.log('room:send →', msgRes);
          socket.disconnect();
        });
      }
    });
  });

  socket.on('room:message', (msg: any) => console.log('📨 room:message:', msg));
  socket.on('connect_error', (err: any) => console.error('❌ connect_error:', err.message));
}

run();