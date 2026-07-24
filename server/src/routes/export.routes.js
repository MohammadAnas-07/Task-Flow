const express = require('express');
const router = express.Router({ mergeParams: true });
const authMiddleware = require('../middleware/auth.middleware');
const { createExport, downloadExport } = require('../controllers/export.controller');

// Public file download route
router.get('/download/:fileName', downloadExport);

// Authenticated trigger route
router.post('/projects/:projectId', authMiddleware, createExport);

module.exports = router;
