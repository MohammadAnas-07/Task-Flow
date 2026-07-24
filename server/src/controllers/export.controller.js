const path = require('path');
const fs = require('fs');
const prisma = require('../lib/prisma');
const { processExportJob, EXPORTS_DIR } = require('../services/export.service');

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
    console.error('Create export job error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
};

const downloadExport = async (req, res) => {
  try {
    const { fileName } = req.params;
    const filePath = path.join(EXPORTS_DIR, fileName);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Export file not found or expired' });
    }

    res.download(filePath, fileName);
  } catch (err) {
    console.error('Download export error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = {
  createExport,
  downloadExport,
};
