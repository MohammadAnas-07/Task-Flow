const express = require('express');
const router = express.Router({ mergeParams: true });
const validate = require('../middleware/validate.middleware');
const { exportValidator } = require('../validators/misc.validator');
const authMiddleware = require('../middleware/auth.middleware');
const { limits } = require('../middleware/security.middleware');
const { requireRole } = require('../middleware/role.middleware');
const { createExport, downloadExport } = require('../controllers/export.controller');

// Authenticated file download route — restricted to the export job owner or project members
router.get('/download/:fileName', authMiddleware, downloadExport);

// Authenticated trigger route
router.post('/projects/:projectId', limits.export, authMiddleware, requireRole('ADMIN', 'MEMBER'), exportValidator, validate, createExport);

module.exports = router;
