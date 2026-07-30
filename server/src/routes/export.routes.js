const express = require('express');
const router = express.Router({ mergeParams: true });
const authMiddleware = require('../middleware/auth.middleware');
const { createExport, downloadExport } = require('../controllers/export.controller');

// Authenticated file download route — restricted to the export job owner or project members
router.get('/download/:fileName', authMiddleware, downloadExport);

// Authenticated trigger route
router.post('/projects/:projectId', authMiddleware, createExport);

module.exports = router;
