const express = require('express');
const router = express.Router({ mergeParams: true });
const authMiddleware = require('../middleware/auth.middleware');
const { requireRole } = require('../middleware/role.middleware');
const { createExport, downloadExport } = require('../controllers/export.controller');

// Authenticated file download route — restricted to the export job owner or project members
router.get('/download/:fileName', authMiddleware, downloadExport);

// Authenticated trigger route
router.post('/projects/:projectId', authMiddleware, requireRole('ADMIN', 'MEMBER'), createExport);

module.exports = router;
