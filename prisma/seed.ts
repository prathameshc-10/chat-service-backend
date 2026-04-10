// prisma/seed.ts
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding database...');

  const passwordHash = await bcrypt.hash('password123', 12);

  const alice = await prisma.user.upsert({
    where: { email: 'alice@example.com' },
    update: {},
    create: {
      username: 'alice',
      email: 'alice@example.com',
      passwordHash,
      displayName: 'Alice',
    },
  });

  const bob = await prisma.user.upsert({
    where: { email: 'bob@example.com' },
    update: {},
    create: {
      username: 'bob',
      email: 'bob@example.com',
      passwordHash,
      displayName: 'Bob',
    },
  });

  const carol = await prisma.user.upsert({
    where: { email: 'carol@example.com' },
    update: {},
    create: {
      username: 'carol',
      email: 'carol@example.com',
      passwordHash,
      displayName: 'Carol',
    },
  });

  const general = await prisma.room.upsert({
    where: { slug: 'general' },
    update: {},
    create: {
      name: 'General',
      slug: 'general',
      description: 'General discussion for everyone',
      isPrivate: false,
      isDirect: false,
      createdById: alice.id,
      members: {
        create: [
          { userId: alice.id, role: 'OWNER' },
          { userId: bob.id, role: 'MEMBER' },
          { userId: carol.id, role: 'MEMBER' },
        ],
      },
    },
  });

  const engineering = await prisma.room.upsert({
    where: { slug: 'engineering' },
    update: {},
    create: {
      name: 'Engineering',
      slug: 'engineering',
      description: 'Engineering team discussion',
      isPrivate: false,
      isDirect: false,
      createdById: alice.id,
      members: {
        create: [
          { userId: alice.id, role: 'OWNER' },
          { userId: bob.id, role: 'MEMBER' },
        ],
      },
    },
  });

  console.log(`✅ Created rooms: #${general.name}, #${engineering.name}`);
  console.log(`✅ Created users: ${alice.username}, ${bob.username}, ${carol.username}`);
  console.log('');
  console.log('Demo credentials (all use password: password123):');
  console.log('  alice@example.com');
  console.log('  bob@example.com');
  console.log('  carol@example.com');
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());