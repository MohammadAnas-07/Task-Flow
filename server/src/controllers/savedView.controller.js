const prisma = require('../lib/prisma');
const logger = require('../lib/logger');

const getSavedViews = async (req, res) => {
  try {
    const { projectId } = req.params;
    const userId = req.user.userId;

    const views = await prisma.savedView.findMany({
      where: {
        userId,
        OR: [
          { projectId },
          { projectId: null },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ views });
  } catch (err) {
    logger.error({ err }, 'Get saved views error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const createSavedView = async (req, res) => {
  try {
    const { projectId } = req.params;
    const userId = req.user.userId;
    const { name, filters, sort } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'View name is required' });
    }

    const view = await prisma.savedView.create({
      data: {
        name: name.trim(),
        filters: filters || {},
        sort: sort || {},
        projectId: projectId || null,
        userId,
      },
    });

    res.status(201).json({ view });
  } catch (err) {
    logger.error({ err }, 'Create saved view error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const deleteSavedView = async (req, res) => {
  try {
    const { viewId } = req.params;
    const userId = req.user.userId;

    const view = await prisma.savedView.findFirst({
      where: { id: viewId, userId },
    });

    if (!view) {
      return res.status(404).json({ error: 'Saved view not found' });
    }

    await prisma.savedView.delete({ where: { id: viewId } });

    res.json({ message: 'Saved view deleted' });
  } catch (err) {
    logger.error({ err }, 'Delete saved view error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = { getSavedViews, createSavedView, deleteSavedView };
