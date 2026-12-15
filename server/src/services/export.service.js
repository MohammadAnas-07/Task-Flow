const crypto = require('crypto');
const { UnrecoverableError } = require('bullmq');
const { parse: parseCsv } = require('json2csv');
const pdfmake = require('pdfmake');
const prisma = require('../lib/prisma');
const { notifyUser } = require('./notification.service');
const { emitToUser } = require('../lib/socket');
const { escapeCsvCell } = require('../lib/escape');
const logger = require('../lib/logger');

// Output lives in Postgres (Render's disk is ephemeral), so keep it small and short-lived.
const MAX_EXPORT_BYTES = 5 * 1024 * 1024;
const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;
const CONTENT_TYPES = { CSV: 'text/csv; charset=utf-8', PDF: 'application/pdf' };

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
 * BullMQ processor body for one export. Throws to let the queue retry; idempotent, so a retry
 * or duplicate run after completion does nothing.
 */
const processExportJob = async (jobId) => {
  const job = await prisma.exportJob.findUnique({
    where: { id: jobId },
    include: { project: true },
  });

  if (!job || job.status === 'COMPLETED') return;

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

  const content = job.format === 'PDF'
    ? await pdfmake.createPdf(generatePDFDocDefinition(job.project, tasks)).getBuffer()
    : Buffer.from(generateCSV(tasks), 'utf8');

  if (content.length > MAX_EXPORT_BYTES) {
    throw new UnrecoverableError(`Export is ${content.length} bytes, over the ${MAX_EXPORT_BYTES} byte cap`);
  }

  const ext = job.format.toLowerCase();
  const fileName = `export_${job.projectId}_${ext}_${Date.now()}_${crypto.randomUUID()}.${ext}`;
  const fileUrl = `/api/exports/download/${fileName}`;
  const fileData = {
    content,
    size: content.length,
    contentType: CONTENT_TYPES[job.format],
    expiresAt: new Date(Date.now() + EXPORT_TTL_MS),
    ownerId: job.userId,
    projectId: job.projectId,
  };

  // Conditional update: only the run that flips the job to COMPLETED notifies the user.
  const [, completed] = await prisma.$transaction([
    prisma.exportFile.upsert({
      where: { exportJobId: jobId },
      create: { exportJobId: jobId, ...fileData },
      update: fileData,
    }),
    prisma.exportJob.updateMany({
      where: { id: jobId, status: { not: 'COMPLETED' } },
      data: { status: 'COMPLETED', fileName, fileUrl, error: null },
    }),
  ]);
  if (completed.count === 0) return;

  const notif = await notifyUser({
    userId: job.userId,
    type: 'EXPORT_READY',
    title: 'Export Ready',
    message: `Your ${job.format} export for project "${job.project.name}" is ready for download.`,
  });

  emitToUser(job.userId, 'export_ready', {
    notification: notif,
    exportJob: { id: job.id, format: job.format, projectId: job.projectId, userId: job.userId, status: 'COMPLETED', fileName, fileUrl },
  });

  logger.info(`[ExportJob] Completed export ${jobId} -> ${fileName}`);
};

// Called once retries are exhausted; the detail stays in the worker's failure log.
const markExportFailed = (jobId) =>
  prisma.exportJob.updateMany({
    where: { id: jobId, status: { not: 'COMPLETED' } },
    data: { status: 'FAILED', error: 'Export failed' },
  });

const cleanupExpiredExports = async () => {
  const { count } = await prisma.exportFile.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  if (count) logger.info(`[ExportJob] Deleted ${count} expired export files`);
  return count;
};

// A job lives at most ~4 minutes (3 attempts x 60s + backoff). Older PENDING/PROCESSING rows were lost
// (Redis outage, crash, deploy) and would spin in the UI forever: mark them FAILED and tell the owner.
const STUCK_AFTER_MS = 30 * 60 * 1000;

const failStuckExports = async () => {
  // One conditional UPDATE ... RETURNING: a job that finishes concurrently is not matched, so nobody is notified twice.
  const failed = await prisma.exportJob.updateManyAndReturn({
    where: { status: { in: ['PENDING', 'PROCESSING'] }, updatedAt: { lt: new Date(Date.now() - STUCK_AFTER_MS) } },
    data: { status: 'FAILED', error: 'Export timed out' },
    include: { project: { select: { name: true } } },
  });
  if (failed.length === 0) return 0;
  await prisma.notification.createMany({
    data: failed.map((job) => ({
      userId: job.userId,
      type: 'GENERAL',
      title: 'Export Failed',
      message: `Your ${job.format} export for project "${job.project.name}" did not finish. Please try again.`,
    })),
  });
  logger.info(`[ExportJob] Marked ${failed.length} stuck exports as failed`);
  return failed.length;
};

module.exports = {
  processExportJob,
  markExportFailed,
  cleanupExpiredExports,
  failStuckExports,
  generateCSV,
  MAX_EXPORT_BYTES,
};
