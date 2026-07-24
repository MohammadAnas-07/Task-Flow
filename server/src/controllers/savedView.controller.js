const prisma = require('../lib/prisma');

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
    console.error('Get saved views error:', err);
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
    console.error('Create saved view error:', err);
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
    console.error('Delete saved view error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = { getSavedViews, createSavedView, deleteSavedView };
