const path = require('path');
const fs = require('fs');
const prisma = require('../lib/prisma');
const { processExportJob, EXPORTS_DIR } = require('../services/export.service');
const logger = require('../lib/logger');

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

    // Run non-blocking export generation in background worker thread
    processExportJob(job.id);

    res.status(202).json({
      message: 'Export job initiated. You will receive a notification when ready.',
      job,
    });
  } catch (err) {
    logger.error({ err }, 'Create export job error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const downloadExport = async (req, res) => {
  try {
    const { fileName } = req.params;
    const userId = req.user.userId;

    const job = await prisma.exportJob.findFirst({ where: { fileName } });

    if (!job) {
      return res.status(404).json({ error: 'Export file not found or expired' });
    }

    if (job.userId !== userId) {
      const membership = await prisma.projectMember.findFirst({
        where: { userId, projectId: job.projectId },
      });

      if (!membership) {
        return res.status(403).json({ error: 'You do not have access to this export' });
      }
    }

    const filePath = path.join(EXPORTS_DIR, job.fileName);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Export file not found or expired' });
    }

    res.download(filePath, job.fileName);
  } catch (err) {
    logger.error({ err }, 'Download export error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = {
  createExport,
  downloadExport,
};
