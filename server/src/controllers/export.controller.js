const prisma = require('../lib/prisma');
const logger = require('../lib/logger');
const { isProjectMember } = require('../lib/access');
const { enqueueExport } = require('../modules/exports/index.ts');
const { QueueUnavailableError } = require('../modules/queues/index.ts');

const createExport = async (req, res) => {
  try {
    const { projectId } = req.params;
    const userId = req.user.userId;
    const { format } = req.body; // 'CSV' | 'PDF'

    const exportFormat = (format || 'CSV').toUpperCase();
    if (!['CSV', 'PDF'].includes(exportFormat)) {
      return res.status(400).json({ error: 'Format must be CSV or PDF' });
    }

    const job = await prisma.exportJob.create({
      data: {
        format: exportFormat,
        status: 'PENDING',
        projectId,
        userId,
      },
    });

    try {
      await enqueueExport(job.id);
    } catch (err) {
      if (!(err instanceof QueueUnavailableError)) throw err;
      await prisma.exportJob.update({ where: { id: job.id }, data: { status: 'FAILED', error: 'Export queue unavailable' } });
      return res.status(503).json({ error: 'Exports are temporarily unavailable. Please try again later.' });
    }

    res.status(202).json({
      message: 'Export job initiated. You will receive a notification when ready.',
      job,
    });
  } catch (err) {
    logger.error({ err }, 'Create export job error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

// Only current project members (owner included) can download, the creator too: leaving a project revokes access.
const downloadExport = async (req, res) => {
  try {
    const { fileName } = req.params;
    const userId = req.user.userId;

    const job = await prisma.exportJob.findFirst({ where: { fileName } });

    if (!job) {
      return res.status(404).json({ error: 'Export file not found' });
    }

    if (!(await isProjectMember(userId, job.projectId))) {
      return res.status(403).json({ error: 'You do not have access to this export' });
    }

    const file = await prisma.exportFile.findUnique({
      where: { exportJobId: job.id },
      select: { content: true, contentType: true, expiresAt: true },
    });

    if (!file || file.expiresAt <= new Date()) {
      return res.status(410).json({ error: 'Export has expired. Please create a new one.' });
    }

    res.attachment(job.fileName);
    res.type(file.contentType);
    res.send(Buffer.from(file.content));
  } catch (err) {
    logger.error({ err }, 'Download export error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = {
  createExport,
  downloadExport,
};
