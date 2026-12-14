// Runs against a real Postgres (CI service container). Skipped unless RUN_DB_TESTS=1.
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

describeDb('isProjectMember (real database)', () => {
  const prisma = require('../lib/prisma');
  const { isProjectMember } = require('../lib/access');
  const tag = `dbtest-${Date.now()}`;
  let owner, member, stranger, project;

  beforeAll(async () => {
    [owner, member, stranger] = await Promise.all(
      ['owner', 'member', 'stranger'].map((n) =>
        prisma.user.create({ data: { name: n, email: `${n}-${tag}@example.test` } })
      )
    );
    project = await prisma.project.create({
      data: { name: tag, ownerId: owner.id, members: { create: { userId: member.id } } },
    });
  });

  afterAll(async () => {
    // Cascades remove the project and membership.
    await prisma.user.deleteMany({ where: { email: { endsWith: `-${tag}@example.test` } } });
    await prisma.$disconnect();
  });

  it('allows the owner', async () => {
    expect(await isProjectMember(owner.id, project.id)).toBe(true);
  });

  it('allows a member', async () => {
    expect(await isProjectMember(member.id, project.id)).toBe(true);
  });

  it('rejects a non-member', async () => {
    expect(await isProjectMember(stranger.id, project.id)).toBe(false);
  });

  it('rejects an unknown project', async () => {
    expect(await isProjectMember(owner.id, 'no-such-project')).toBe(false);
  });
});
