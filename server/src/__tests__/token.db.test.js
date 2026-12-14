// Runs against a real Postgres (CI service container). Skipped unless RUN_DB_TESTS=1.
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

describeDb('token revocation via tokenVersion (real database)', () => {
  const prisma = require('../lib/prisma');
  const { signToken, verifyToken } = require('../lib/token');
  const email = `tv-${Date.now()}@example.test`;
  let user;

  beforeAll(async () => {
    user = await prisma.user.create({ data: { name: 'tv', email } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email } });
    await prisma.$disconnect();
  });

  test('new users start at tokenVersion 0 and their token verifies', async () => {
    expect(user.tokenVersion).toBe(0);
    expect(await verifyToken(signToken(user))).toMatchObject({ userId: user.id, tv: 0 });
  });

  test('bumping tokenVersion revokes tokens issued before it', async () => {
    const token = signToken(user);
    await prisma.user.update({ where: { id: user.id }, data: { tokenVersion: { increment: 1 } } });
    expect(await verifyToken(token)).toBeNull();
    const fresh = await prisma.user.findUnique({ where: { id: user.id } });
    expect(await verifyToken(signToken(fresh))).not.toBeNull();
  });
});
