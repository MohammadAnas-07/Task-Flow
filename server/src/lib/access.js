const prisma = require('./prisma');

// Project owners and members are authorized; everyone else is rejected
const isProjectMember = async (userId, projectId) => {
  if (!userId || !projectId) return false;

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true },
  });

  if (!project) return false;
  if (project.ownerId === userId) return true;

  const membership = await prisma.projectMember.findUnique({
    where: { userId_projectId: { userId, projectId } },
  });

  return !!membership;
};

module.exports = { isProjectMember };
