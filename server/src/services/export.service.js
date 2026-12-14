const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parse: parseCsv } = require('json2csv');
const pdfmake = require('pdfmake');
const prisma = require('../lib/prisma');
const { notifyUser } = require('./notification.service');
const { emitToUser } = require('../lib/socket');
const { escapeCsvCell } = require('../lib/escape');
const logger = require('../lib/logger');

const EXPORTS_DIR = path.join(__dirname, '../../public/exports');

// Ensure export directory exists
if (!fs.existsSync(EXPORTS_DIR)) {
  fs.mkdirSync(EXPORTS_DIR, { recursive: true });
}

// Minimal fonts definition for pdfmake
const fonts = {
  Roboto: {
    normal: 'Helvetica',
    bold: 'Helvetica-Bold',
    italics: 'Helvetica-Oblique',
    bolditalics: 'Helvetica-BoldOblique',
  },
};

pdfmake.setFonts(fonts);
// Reports use only built-in fonts and text, so block all external and local file access
pdfmake.setUrlAccessPolicy(() => false);
const builtInFonts = new Set(Object.values(fonts.Roboto));
pdfmake.setLocalAccessPolicy((p) => builtInFonts.has(p));

/**
 * Generate CSV export content for tasks
 */
const generateCSV = (tasks) => {
  const fields = [
    { label: 'Task ID', value: 'id' },
    { label: 'Title', value: 'title' },
    { label: 'Description', value: 'description' },
    { label: 'Status', value: 'status' },
    { label: 'Priority', value: 'priority' },
    { label: 'Assignee', value: (row) => row.assignee?.name || 'Unassigned' },
    { label: 'Creator', value: (row) => row.creator?.name || 'Unknown' },
    { label: 'Due Date', value: (row) => (row.dueDate ? new Date(row.dueDate).toLocaleDateString() : 'N/A') },
    { label: 'Tags', value: (row) => (Array.isArray(row.tags) ? row.tags.map(escapeCsvCell).join(', ') : '') },
    { label: 'Created At', value: (row) => new Date(row.createdAt).toLocaleDateString() },
  ];

  // Every value goes through escapeCsvCell so user text cannot become a spreadsheet formula.
  const safeFields = fields.map(({ label, value }) => ({
    label,
    value: (row) => escapeCsvCell(typeof value === 'function' ? value(row) : row[value]),
  }));
  return parseCsv(tasks, { fields: safeFields });
};

/**
 * Generate PDF report document definition
 */
const generatePDFDocDefinition = (project, tasks) => {
  const totalTasks = tasks.length;
  const doneTasks = tasks.filter((t) => t.status === 'DONE').length;
  const inProgressTasks = tasks.filter((t) => t.status === 'IN_PROGRESS').length;
  const todoTasks = tasks.filter((t) => t.status === 'TODO').length;
  const completionRate = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;

  const tableBody = [
    [
      { text: 'Title', style: 'tableHeader' },
      { text: 'Status', style: 'tableHeader' },
      { text: 'Priority', style: 'tableHeader' },
      { text: 'Assignee', style: 'tableHeader' },
      { text: 'Due Date', style: 'tableHeader' },
    ],
  ];

  tasks.forEach((t) => {
    tableBody.push([
      t.title,
      t.status,
      t.priority,
      t.assignee?.name || 'Unassigned',
      t.dueDate ? new Date(t.dueDate).toLocaleDateString() : 'N/A',
    ]);
  });

  return {
    content: [
      { text: `Project Report: ${project.name}`, style: 'header' },
      { text: project.description || 'No description provided', style: 'subheader' },
      { text: `Generated on ${new Date().toLocaleDateString()}`, style: 'small' },
      { text: '\n' },

      {
        style: 'summaryBox',
        table: {
          widths: ['*', '*', '*', '*'],
          body: [
            ['Total Tasks', 'Completed', 'In Progress', 'Completion Rate'],
            [`${totalTasks}`, `${doneTasks}`, `${inProgressTasks}`, `${completionRate}%`],
          ],
        },
      },
      { text: '\n' },

      { text: 'Task Breakdown', style: 'sectionHeader' },
      {
        table: {
          headerRows: 1,
          widths: ['*', 'auto', 'auto', 'auto', 'auto'],
          body: tableBody,
        },
        layout: 'LightHorizontalLines',
      },
    ],
    styles: {
      header: { fontSize: 20, bold: true, margin: [0, 0, 0, 5] },
      subheader: { fontSize: 13, italics: true, color: '#555555', margin: [0, 0, 0, 10] },
      sectionHeader: { fontSize: 15, bold: true, margin: [0, 10, 0, 8] },
      small: { fontSize: 9, color: '#888888' },
      tableHeader: { bold: true, fontSize: 11, color: '#1e293b' },
    },
  };
};

/**
 * Process export job in background queue asynchronously
 */
const processExportJob = (jobId) => {
  setImmediate(async () => {
    try {
      const job = await prisma.exportJob.findUnique({
        where: { id: jobId },
        include: { project: true },
      });

      if (!job) return;

      await prisma.exportJob.update({
        where: { id: jobId },
        data: { status: 'PROCESSING' },
      });

      const tasks = await prisma.task.findMany({
        where: { projectId: job.projectId },
        include: {
          assignee: { select: { name: true, email: true } },
          creator: { select: { name: true, email: true } },
        },
        orderBy: { createdAt: 'desc' },
      });

      const fileName = `export_${job.projectId}_${job.format.toLowerCase()}_${Date.now()}_${crypto.randomUUID()}.${job.format.toLowerCase()}`;
      const filePath = path.join(EXPORTS_DIR, fileName);
      const fileUrl = `/api/exports/download/${fileName}`;

      if (job.format === 'CSV') {
        const csvData = generateCSV(tasks);
        fs.writeFileSync(filePath, csvData, 'utf8');
      } else if (job.format === 'PDF') {
        const docDef = generatePDFDocDefinition(job.project, tasks);
        await pdfmake.createPdf(docDef).write(filePath);
      }

      // Update job status
      const completedJob = await prisma.exportJob.update({
        where: { id: jobId },
        data: {
          status: 'COMPLETED',
          fileName,
          fileUrl,
        },
      });

      // Send DB notification & real-time Socket event
      const notif = await notifyUser({
        userId: job.userId,
        type: 'EXPORT_READY',
        title: 'Export Ready',
        message: `Your ${job.format} export for project "${job.project.name}" is ready for download.`,
      });

      emitToUser(job.userId, 'export_ready', {
        notification: notif,
        exportJob: completedJob,
      });

      logger.info(`[ExportJob] Completed export ${jobId} -> ${fileName}`);
    } catch (err) {
      logger.error({ err }, `[ExportJob] Failed export ${jobId}`);
      await prisma.exportJob.update({
        where: { id: jobId },
        data: {
          status: 'FAILED',
          error: 'Export failed', // detail stays in the server log above
        },
      });
    }
  });
};

module.exports = {
  processExportJob,
  generateCSV,
  EXPORTS_DIR,
};
