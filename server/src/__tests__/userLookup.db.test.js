// Runs against a real Postgres (CI service container). Skipped unless RUN_DB_TESTS=1.
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

describeDb('findUserByEmail (real database, B23)', () => {
  const prisma = require('../lib/prisma');
  const { findUserByEmail, normalizeEmail } = require('../lib/userLookup');
  const tag = `lookup${Date.now()}`;

  beforeAll(async () => {
    await prisma.user.createMany({
      data: [
        { name: 'legacy', email: `legacy${tag}@gmail.com` }, // old Gmail-stripped form
        { name: 'mixed', email: `Mixed.${tag}@Example.test` }, // mixed case from an OAuth provider
        { name: 'dup1', email: `Dup.${tag}@Example.test` },
        { name: 'dup2', email: `DUP.${tag}@example.test` },
      ],
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { contains: tag, mode: 'insensitive' } } });
    await prisma.$disconnect();
  });

  it('finds an account stored in the old Gmail-stripped form', async () => {
    const user = await findUserByEmail(normalizeEmail(`Leg.Acy${tag}+x@gmail.com`));
    expect(user?.name).toBe('legacy');
  });

  it('finds a mixed-case stored account case-insensitively', async () => {
    const user = await findUserByEmail(normalizeEmail(`mixed.${tag}@example.test`));
    expect(user?.name).toBe('mixed');
  });

  it('returns null when two stored accounts normalise to the same email', async () => {
    expect(await findUserByEmail(normalizeEmail(`dup.${tag}@example.test`))).toBeNull();
  });
});
